import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { Long, MongoClient, ObjectId } from 'mongodb';
import { SeedRefusal, demoManagerEmail, seedDemo } from '../src/db/seed-demo.ts';

const exec = promisify(execFile);
const asOf = new Date('2026-06-15T12:00:00.000Z');
const owned = /^fleet_demo_[a-f0-9]{32}$/;

function loopbackUri() {
  const uri = process.env.MONGODB_TEST_URI;
  assert.match(uri ?? '', /^mongodb:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/\?replicaSet=rs0&directConnection=true$/,
    'Set MONGODB_TEST_URI to a disposable loopback rs0 fixture');
  return uri;
}

async function withDemo(run) {
  const uri = loopbackUri();
  const name = `fleet_demo_${randomUUID().replaceAll('-', '')}`;
  assert.match(name, owned);
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  let disposable = false;
  try {
    await client.connect();
    const db = client.db(name);
    assert.equal(await db.listCollections({}, { nameOnly: true }).hasNext(), false);
    disposable = true;
    await exec(process.execPath, ['src/db/migrate.ts'], {
      cwd: new URL('../', import.meta.url),
      env: { ...process.env, MONGODB_URI: uri, MONGODB_DATABASE: name },
      timeout: 20000,
    });
    await run(db, name, uri);
  } finally {
    try {
      if (disposable && owned.test(name)) await client.db(name).dropDatabase();
    } finally {
      await client.close();
    }
  }
}

test('demo seed refuses a non-demo database before writing', async () => {
  const uri = loopbackUri();
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  const name = `fleet_e2e_${randomUUID().replaceAll('-', '')}`;
  try {
    await client.connect();
    await assert.rejects(seedDemo(client.db(name), {
      managerPassword: 'manager-secret', technicianPassword: 'technician-secret', asOf,
    }), (error) => error instanceof SeedRefusal && error.code === 'target');
    assert.equal(await client.db(name).listCollections({}, { nameOnly: true }).hasNext(), false);
  } finally {
    await client.close();
  }
});

test('demo seed is idempotent, consistent, and atomic', async () => {
  await withDemo(async (db) => {
    const input = { managerPassword: 'manager-secret', technicianPassword: 'technician-secret', asOf };
    const first = await seedDemo(db, input);
    assert.ok(first.inserted > 0);
    const vehicles = await db.collection('vehicles').find().toArray();
    assert.equal(vehicles.length, 3);
    for (const vehicle of vehicles) {
      const readings = await db.collection('odometerReadings').find({ vehicleId: vehicle._id }).sort({ recordedAt: 1, _id: 1 }).toArray();
      const latest = readings.at(-1);
      assert.ok(latest);
      assert.equal(Long.isLong(vehicle.odometer) ? vehicle.odometer.toString() : String(vehicle.odometer), latest.value.toString());
    }
    for (const description of ['Replace starter battery and test charging system', 'Replace rear tyres and check alignment']) {
      const record = await db.collection('serviceRecords').findOne({ description });
      const events = await db.collection('serviceEvents').find({ serviceRecordId: record._id }).sort({ sequence: 1 }).toArray();
      assert.deepEqual(events.map((event) => event.type), ['created', 'technicianAssigned', 'statusChanged', 'statusChanged', 'statusChanged']);
      assert.deepEqual(events.slice(2).map((event) => event.details.to), ['booked', 'in_service', 'completed']);
      assert.ok(events.every((event, index) => index === 0 || events[index - 1].occurredAt <= event.occurredAt));
      const ids = events.map((event) => event._id.toHexString());
      assert.equal(new Set(ids).size, ids.length);
    }
    const allEvents = await db.collection('serviceEvents').find().toArray();
    assert.equal(new Set(allEvents.map((event) => event._id.toHexString())).size, allEvents.length);

    const exercised = await db.collection('serviceRecords').findOne({ description: 'Inspect sliding cargo door latch' });
    await db.collection('serviceRecords').updateOne({ _id: exercised._id }, { $set: { description: 'Exercised inspection' } });
    await db.collection('vehicles').updateOne({ registrationNormalized: 'DEMO 1' }, { $set: { odometer: Long.fromNumber(67420) } });
    const hashBefore = (await db.collection('users').findOne({ emailNormalized: demoManagerEmail })).passwordHash;
    const second = await seedDemo(db, { ...input, managerPassword: 'replacement-secret' });
    assert.equal(second.inserted, 0);
    assert.equal((await db.collection('serviceRecords').findOne({ _id: exercised._id })).description, 'Exercised inspection');
    assert.equal((await db.collection('users').findOne({ emailNormalized: demoManagerEmail })).passwordHash, hashBefore);

    await db.collection('serviceRecords').updateOne({ description: 'Engine oil and filter replacement' }, { $set: { vehicleId: new ObjectId() } });
    await assert.rejects(seedDemo(db, input), (error) => error instanceof SeedRefusal && error.code === 'conflict');
    assert.equal((await db.collection('serviceRecords').findOne({ _id: exercised._id })).description, 'Exercised inspection');
  });
});

test('a failed demo event insert leaves no partial seed', async () => {
  await withDemo(async (db) => {
    await db.command({
      collMod: 'serviceEvents',
      validator: { $jsonSchema: { bsonType: 'object', required: ['notASeedField'], properties: { notASeedField: { bsonType: 'string' } } } },
      validationLevel: 'strict', validationAction: 'error',
    });
    await assert.rejects(seedDemo(db, { managerPassword: 'manager-secret', technicianPassword: 'technician-secret', asOf }));
    assert.equal(await db.collection('users').countDocuments(), 0);
    assert.equal(await db.collection('vehicles').countDocuments(), 0);
    assert.equal(await db.collection('serviceRecords').countDocuments(), 0);
  });
});

test('demo seed commands do not expose secrets or malformed URIs', async () => {
  const token = `seed-secret-${randomBytes(8).toString('hex')}`;
  const runs = [
    { MONGODB_URI: `mongodb://${token}@127.0.0.1:1/?directConnection=true`, MONGODB_DATABASE: 'fleet_demo', FLEET_DEMO_MANAGER_PASSWORD: token, FLEET_DEMO_TECHNICIAN_PASSWORD: `${token}-other` },
    { MONGODB_URI: token, MONGODB_DATABASE: 'fleet_demo', FLEET_DEMO_MANAGER_PASSWORD: 'one-secret', FLEET_DEMO_TECHNICIAN_PASSWORD: 'other-secret' },
    { MONGODB_URI: 'mongodb://127.0.0.1:1/?directConnection=true', MONGODB_DATABASE: 'admin', FLEET_DEMO_MANAGER_PASSWORD: token, FLEET_DEMO_TECHNICIAN_PASSWORD: `${token}-other` },
  ];
  for (const env of runs) {
    const result = await exec(process.execPath, ['src/db/seed-demo.ts'], {
      cwd: new URL('../', import.meta.url), env: { ...process.env, ...env }, timeout: 15000,
    }).then(() => ({ stderr: '', code: 0 }), (error) => ({ stderr: `${error.stderr ?? ''}${error.stdout ?? ''}`, code: error.code }));
    assert.notEqual(result.code, 0);
    assert.equal(result.stderr.includes(token), false);
    assert.equal(result.stderr.includes('mongodb://'), false);
  }
});
