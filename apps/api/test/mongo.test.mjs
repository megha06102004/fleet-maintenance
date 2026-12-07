import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { MongoClient } from 'mongodb';

const exec = promisify(execFile);

test('users migration and atomic writes on MongoDB 8.0.34 rs0', async (t) => {
  const uri = process.env.MONGODB_TEST_URI;
  assert.match(uri ?? '', /^mongodb:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/\?replicaSet=rs0&directConnection=true$/,
    'Set MONGODB_TEST_URI to a disposable loopback rs0 fixture (see docs/architecture.md)');

  const name = `fleet_test_${randomUUID().replaceAll('-', '')}`;
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000, socketTimeoutMS: 15000 });
  try {
    await client.connect();
    const db = client.db(name);
    const hello = await db.admin().command({ hello: 1 });
    assert.equal(hello.setName, 'rs0');
    assert.equal(hello.isWritablePrimary, true);
    const { version } = await db.admin().command({ buildInfo: 1 });
    assert.equal(version, '8.0.34');
    t.diagnostic(`MongoDB ${version}, writable primary of ${hello.setName}`);

    const migrate = () => exec(process.execPath, ['src/db/migrate.ts'], {
      cwd: new URL('../', import.meta.url),
      env: { ...process.env, MONGODB_URI: uri, MONGODB_DATABASE: name },
      timeout: 20000,
    });

    assert.equal(await db.listCollections({}, { nameOnly: true }).hasNext(), false);
    try {
      const users = await db.createCollection('users');
      const manager = { emailNormalized: 'manager@example.test', passwordHash: 'synthetic', role: 'manager' };
      const technician = { emailNormalized: 'tech@example.test', passwordHash: 'synthetic', role: 'technician' };
      await users.insertOne({ ...manager });

      await t.test('migrate an existing unvalidated collection and rerun without data loss', async () => {
        const before = await db.listCollections({ name: 'users' }).next();
        assert.equal(before.options.validator, undefined);
        const duplicate = await users.insertOne({ ...manager });
        await assert.rejects(migrate(), { stderr: /Migration failed at 001-users \(MongoDB code 11000\)/ });
        await assert.rejects(users.insertOne({ ...technician, role: 'admin' }), { code: 121 });
        await users.deleteOne({ _id: duplicate.insertedId });
        await migrate();
        await migrate();
        const index = (await users.indexes()).find(({ name }) => name === 'users_emailNormalized_unique');
        assert.deepEqual(index?.key, { emailNormalized: 1 });
        assert.equal(index?.unique, true);
        assert.equal(await users.countDocuments(manager), 1);
        await assert.rejects(users.insertOne({ ...technician, role: 'admin' }), { code: 121 });
        await assert.rejects(users.insertOne({ ...technician, passwordHash: 42 }), { code: 121 });
        await assert.rejects(users.insertOne({ ...technician, emailNormalized: 42 }), { code: 121 });
        await assert.rejects(users.insertOne({ passwordHash: 'synthetic', role: 'technician' }), { code: 121 });
        await assert.rejects(users.insertOne({ ...manager }), { code: 11000 });
        await users.insertOne({ ...technician });
      });

      await t.test('commit both writes, then roll back both writes on intentional abort', async () => {
        const left = await db.createCollection('transaction_left');
        const right = await db.createCollection('transaction_right');
        const abort = new Error('intentional abort after both writes');
        await client.withSession(async (session) => {
          await session.withTransaction(async () => {
            await left.insertOne({ outcome: 'committed' }, { session });
            await right.insertOne({ outcome: 'committed' }, { session });
          });
          await assert.rejects(session.withTransaction(async () => {
            await left.insertOne({ outcome: 'aborted' }, { session });
            await right.insertOne({ outcome: 'aborted' }, { session });
            throw abort;
          }), (error) => error === abort);
        });
        for (const collection of [left, right]) {
          assert.deepEqual(await collection.distinct('outcome'), ['committed']);
          assert.equal(await collection.countDocuments(), 1);
        }
      });

      await t.test('create the users collection from scratch', async () => {
        await users.drop();
        await migrate();
        const fresh = db.collection('users');
        await assert.rejects(fresh.insertOne({ role: 'admin' }), { code: 121 });
        await fresh.insertOne({ ...manager });
        await assert.rejects(fresh.insertOne({ ...manager }), { code: 11000 });
      });
    } finally {
      await db.dropDatabase();
      assert.equal(await db.listCollections().hasNext(), false);
    }
  } finally {
    await client.close();
  }
});