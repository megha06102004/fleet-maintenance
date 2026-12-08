import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { Long, MongoClient, MongoServerError, ObjectId } from 'mongodb';
import { appendServiceEvent, readServiceEvents } from '../src/timeline/events.ts';

const exec = promisify(execFile);
const statuses = ['due', 'booked', 'in_service', 'completed'];

test('service timeline keeps caller-supplied order and rejects edits outside an append', { timeout: 30000 }, async () => {
  const uri = process.env.MONGODB_TEST_URI;
  assert.match(uri ?? '', /^mongodb:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/\?replicaSet=rs0&directConnection=true$/);
  const name = `fleet_timeline_${randomUUID().replaceAll('-', '')}`;
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000, socketTimeoutMS: 15000 });
  const recordId = new ObjectId();
  const otherId = new ObjectId();
  const actorId = new ObjectId();
  const technicianId = new ObjectId();
  const occurredAt = new Date('2026-12-08T00:00:00.000Z');
  try {
    await client.connect();
    const db = client.db(name);
    assert.equal((await db.admin().command({ hello: 1 })).isWritablePrimary, true);
    assert.equal((await db.admin().command({ buildInfo: 1 })).version, '8.0.38');
    const migrate = () => exec(process.execPath, ['src/db/migrate.ts'], {
      cwd: new URL('../', import.meta.url),
      env: { ...process.env, MONGODB_URI: uri, MONGODB_DATABASE: name },
      timeout: 20000,
    });
    await migrate();
    const idle = client.startSession();
    try {
      await assert.rejects(appendServiceEvent(db, idle, {
        serviceRecordId: recordId, sequence: 1, actorId: null, occurredAt, type: 'created', details: {},
      }), /active transaction/);
    } finally {
      await idle.endSession();
    }
    assert.equal(await db.collection('serviceEvents').countDocuments({}), 0);
    const source = await readFile(new URL('../src/timeline/events.ts', import.meta.url), 'utf8');
    assert.equal(source.includes('countDocuments') || source.includes('.count(') || source.includes('$max'), false);
    assert.equal(typeof appendServiceEvent, 'function');
    assert.equal(source.includes('updateOne') || source.includes('deleteOne') || source.includes('findOneAndUpdate'), false);

    const append = (input, session) => appendServiceEvent(db, session, {
      serviceRecordId: recordId, actorId, occurredAt, ...input,
    });
    const session = client.startSession();
    try {
      await session.withTransaction(async () => {
        await append({ sequence: 3, type: 'noteAdded', details: { text: ' later ' } }, session);
        await append({ sequence: 1, actorId: null, type: 'created', details: {} }, session);
        const visible = await readServiceEvents(db, { serviceRecordId: recordId, limit: 100 }, session);
        assert.deepEqual(visible.map((row) => row.sequence), [1, 3]);
      });
    } finally {
      await session.endSession();
    }
    await appendInTransaction(client, (active) => appendServiceEvent(db, active, {
      serviceRecordId: recordId, sequence: 2, actorId, occurredAt,
      type: 'statusChanged', details: { from: 'due', to: 'booked' },
    }));
    const ordered = await readServiceEvents(db, { serviceRecordId: recordId, limit: 100 });
    assert.deepEqual(ordered.map((row) => row.sequence), [1, 2, 3]);
    assert.equal(ordered[0].actorId, null);
    assert.deepEqual(ordered[0].details, {});
    assert.deepEqual(ordered[1].details, { from: 'due', to: 'booked' });
    assert.equal(ordered[2].details.text, 'later');
    assert.equal(ordered[2].type, 'noteAdded');
    const page = await readServiceEvents(db, { serviceRecordId: recordId, after: 1, limit: 1 });
    assert.deepEqual(page.map((row) => row.sequence), [2]);
    assert.deepEqual(await readServiceEvents(db, { serviceRecordId: otherId, limit: 100 }), []);
    const stored = await db.collection('serviceEvents').aggregate([
      { $match: { serviceRecordId: recordId, sequence: Long.fromNumber(1) } },
      { $project: { _id: 0, sequence: { $type: '$sequence' }, actorId: { $type: '$actorId' } } },
    ]).next();
    assert.deepEqual(stored, { sequence: 'long', actorId: 'null' });

    const beforeDuplicate = await db.collection('serviceEvents').countDocuments({ serviceRecordId: recordId });
    await assert.rejects(appendInTransaction(client, (active) => append({ sequence: 1, type: 'noteAdded', details: { text: 'dup' } }, active)),
      (error) => error instanceof MongoServerError && error.code === 11000);
    assert.equal(await db.collection('serviceEvents').countDocuments({ serviceRecordId: recordId }), beforeDuplicate);

    await assert.rejects(appendInTransaction(client, async (active) => {
      await append({ sequence: 9, type: 'technicianAssigned', details: { technicianId } }, active);
      throw new Error('abort timeline write');
    }), /abort timeline write/);
    assert.equal(await db.collection('serviceEvents').countDocuments({ sequence: Long.fromNumber(9) }), 0);

    await migrate();
    assert.equal(await db.collection('serviceEvents').countDocuments({ serviceRecordId: recordId }), beforeDuplicate);
    const indexes = await db.collection('serviceEvents').indexes();
    assert.deepEqual(indexes.map((index) => index.name).sort(), ['_id_', 'serviceEvents_record_sequence_unique']);
    assert.equal(indexes.find((index) => index.name.endsWith('unique')).unique, true);

    const note = 'é'.repeat(2000);
    await appendInTransaction(client, (active) => append({ sequence: 4, type: 'noteAdded', details: { text: `  ${note}  ` } }, active));
    assert.equal((await readServiceEvents(db, { serviceRecordId: recordId, after: 3, limit: 1 }))[0].details.text, note);
    for (const input of [
      { sequence: 0, type: 'created', details: {} },
      { sequence: 1.5, type: 'created', details: {} },
      { sequence: Number.MAX_SAFE_INTEGER + 1, type: 'created', details: {} },
      { sequence: 5, type: 'noteAdded', actorId: null, details: { text: 'system note' } },
      { sequence: 5, type: 'noteAdded', details: { text: '   ' } },
      { sequence: 5, type: 'noteAdded', details: { text: `${note}x` } },
      { sequence: 5, type: 'noteAdded', details: { text: 'ok', extra: true } },
      { sequence: 5, type: 'created', details: { text: 'no' } },
      { sequence: 5, type: 'statusChanged', details: { from: 'due' } },
      { sequence: 5, type: 'statusChanged', details: { from: 'open', to: 'due' } },
      { sequence: 5, type: 'unknown', details: {} },
      { sequence: 5, serviceRecordId: 'not-an-id', type: 'created', details: {} },
      { sequence: 5, type: 'technicianUnassigned', details: { technicianId: 'tech' } },
    ]) {
      await assert.rejects(appendInTransaction(client, (active) => appendServiceEvent(db, active, {
        serviceRecordId: recordId, actorId, occurredAt, ...input,
      })), TypeError);
    }
    await assert.rejects(readServiceEvents(db, { serviceRecordId: recordId, limit: 0 }), TypeError);
    await assert.rejects(readServiceEvents(db, { serviceRecordId: recordId, limit: 101 }), TypeError);
    await assert.rejects(readServiceEvents(db, { serviceRecordId: recordId, after: -1, limit: 1 }), TypeError);
    await assert.rejects(readServiceEvents(db, { serviceRecordId: 'record', limit: 1 }), TypeError);
    assert.equal(await db.collection('serviceEvents').countDocuments({ serviceRecordId: recordId, sequence: { $gt: Long.fromNumber(4) } }), 0);

    await assert.rejects(db.collection('serviceEvents').insertOne({
      serviceRecordId: recordId, sequence: Long.fromNumber(8), actorId: null, occurredAt,
      type: 'noteAdded', details: { text: 'missing actor' },
    }), (error) => error instanceof MongoServerError && error.code === 121);
    await assert.rejects(db.collection('serviceEvents').insertOne({
      serviceRecordId: recordId, sequence: Long.fromNumber(8), actorId, occurredAt,
      type: 'noteAdded', details: { text: '   ' },
    }), (error) => error instanceof MongoServerError && error.code === 121);
    for (const status of statuses) assert.equal(typeof status, 'string');
  } finally {
    try {
      await client.db(name).dropDatabase();
    } finally {
      await client.close();
    }
  }
});

async function appendInTransaction(client, run) {
  const session = client.startSession();
  try {
    return await session.withTransaction(() => run(session));
  } finally {
    await session.endSession();
  }
}
