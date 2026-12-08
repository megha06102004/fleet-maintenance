import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { argon2id, hash } from 'argon2';
import { Long, ObjectId } from 'mongodb';
import { createApp } from '../src/app.ts';
import { createAuthRuntime } from '../src/auth/runtime.ts';
import { closeHttp, listen } from '../src/http.ts';

const exec = promisify(execFile);

test('odometer edits stay monotonic and history rolls back with the vehicle', { timeout: 45000 }, async () => {
  const uri = process.env.MONGODB_TEST_URI;
  assert.match(uri ?? '', /^mongodb:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/\?replicaSet=rs0&directConnection=true$/);
  const env = { MONGODB_URI: uri, MONGODB_DATABASE: `fleet_odometer_test_${randomUUID().replaceAll('-', '')}`, APP_ORIGIN: 'http://127.0.0.1:5173' };
  const runtime = createAuthRuntime(env);
  const { db } = runtime.deps;
  let server;
  let disposable = false;
  try {
    assert.equal((await db.admin().command({ hello: 1 })).isWritablePrimary, true);
    assert.equal((await db.admin().command({ buildInfo: 1 })).version, '8.0.38');
    disposable = true;
    await exec(process.execPath, ['src/db/migrate.ts'], {
      cwd: new URL('../', import.meta.url), env: { ...process.env, ...env }, timeout: 10000,
    });
    const password = 'Synthetic FM-009 test password';
    const passwordHash = await hash(password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
    await db.collection('users').insertMany(['manager', 'technician'].map((role) => ({
      emailNormalized: `${role}@example.test`, role, passwordHash,
    })));
    const listener = await listen(createApp(undefined, runtime.deps), '127.0.0.1', 0);
    server = listener.server;
    const csrf = { 'X-Fleet-Request': '1', Origin: env.APP_ORIGIN };
    const call = (path, { method = 'GET', cookie, data, headers = {} } = {}) => fetch(`http://127.0.0.1:${listener.port}${path}`, {
      method, signal: AbortSignal.timeout(8000),
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: data ? JSON.stringify(data) : undefined,
    });
    const login = async (role) => {
      const response = await call('/api/v1/auth/login', {
        method: 'POST', headers: csrf, data: { email: `${role}@example.test`, password },
      });
      const body = await response.json();
      assert.equal(response.status, 200);
      return { cookie: response.headers.get('set-cookie').split(';')[0], id: body.id };
    };
    const manager = await login('manager');
    const tech = await login('technician');
    const vehicle = {
      registration: 'ODO 1', make: 'Make', model: 'Model', odometer: 10, intervalDays: 30, intervalDistance: Number.MAX_SAFE_INTEGER - 10,
    };
    const createdResponse = await call('/api/v1/vehicles', { method: 'POST', cookie: manager.cookie, headers: csrf, data: vehicle });
    const created = await createdResponse.json();
    assert.equal(createdResponse.status, 201);
    const readings = db.collection('odometerReadings');
    const storedType = async (id, source) => db.collection('odometerReadings').aggregate([
      { $match: { vehicleId: new ObjectId(id), source } },
      { $project: { _id: 0, value: { $type: '$value' }, actorId: 1, recordedAt: 1, effectiveAt: 1 } },
    ]).next();
    const initial = await storedType(created.id, 'initial');
    assert.equal(initial.value, 'long');
    assert.equal(String(initial.actorId), manager.id);
    assert.deepEqual(initial.recordedAt, initial.effectiveAt);
    assert.equal(initial.recordedAt.toISOString(), created.createdAt);

    const patch = (data, cookie = manager.cookie, headers = csrf) => call(`/api/v1/vehicles/${created.id}`, {
      method: 'PATCH', cookie, headers, data,
    });
    const equal = await patch({ odometer: 10 });
    assert.equal(equal.status, 200);
    assert.equal((await equal.json()).updatedAt, created.updatedAt);
    assert.equal(await readings.countDocuments({ vehicleId: new ObjectId(created.id) }), 1);
    const metadata = await patch({ odometer: 10, make: ' Equal make ' });
    const edited = await metadata.json();
    assert.equal(metadata.status, 200);
    assert.equal(edited.make, 'Equal make');
    assert.equal(edited.odometer, 10);
    assert.equal(await readings.countDocuments({ source: 'manual' }), 0);

    const denied = await patch({ odometer: 11 }, tech.cookie);
    assert.equal(denied.status, 403);
    assert.equal((await patch({ odometer: 11 }, manager.cookie, {})).status, 403);
    assert.equal((await db.collection('vehicles').findOne({ _id: new ObjectId(created.id) })).odometer.valueOf(), 10);

    const raised = await patch({ odometer: Number.MAX_SAFE_INTEGER, model: 'Raised' });
    const high = await raised.json();
    assert.equal(raised.status, 200);
    assert.equal(high.odometer, Number.MAX_SAFE_INTEGER);
    assert.equal(high.model, 'Raised');
    const manual = await storedType(created.id, 'manual');
    assert.equal(String(manual.actorId), manager.id);
    assert.equal(manual.value, 'long');
    assert.equal((await readings.findOne({ vehicleId: new ObjectId(created.id), source: 'manual' })).value.valueOf(), Number.MAX_SAFE_INTEGER);
    assert.deepEqual(manual.recordedAt, manual.effectiveAt);
    assert.equal(manual.recordedAt.toISOString(), high.updatedAt);
    const due = await db.collection('serviceRecords').findOne({ vehicleId: new ObjectId(created.id), kind: 'preventive' });
    assert.ok(due, 'the mounted manual increase reaches mileage equality');
    assert.deepEqual(due.dueAt, manual.recordedAt);
    assert.equal(due.cycleKey, 'initial');
    const audit = await db.collection('serviceEvents').findOne({ serviceRecordId: due._id });
    assert.equal(audit.type, 'created');
    assert.equal(audit.actorId, null);
    const history = await call(`/api/v1/vehicles/${created.id}/service-records`, { cookie: manager.cookie });
    assert.equal(history.status, 200);
    const [preventive] = (await history.json()).items;
    assert.equal(preventive.kind, 'preventive');
    assert.equal(preventive.cycleKey, due.cycleKey);
    assert.equal(preventive.dueAt, due.dueAt.toISOString());

    const legacyId = new ObjectId();
    await db.collection('vehicles').insertOne({
      _id: legacyId, registrationNormalized: 'LEGACY 1', make: 'Old', model: 'Old',
      odometer: Long.fromNumber(3), intervalDays: 1, intervalDistance: Long.fromNumber(1),
      archivedAt: null, createdAt: new Date('2026-01-01T00:00:00.000Z'), updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    const legacyMeta = await call(`/api/v1/vehicles/${legacyId.toHexString()}`, {
      method: 'PATCH', cookie: manager.cookie, headers: csrf, data: { make: 'Still no history' },
    });
    assert.equal(legacyMeta.status, 200);
    assert.equal(await readings.countDocuments({ vehicleId: legacyId }), 0);
    const legacyRaise = await call(`/api/v1/vehicles/${legacyId.toHexString()}`, {
      method: 'PATCH', cookie: manager.cookie, headers: csrf, data: { odometer: 4 },
    });
    assert.equal((await legacyRaise.json()).odometer, 4);
    assert.deepEqual(await readings.distinct('source', { vehicleId: legacyId }), ['manual']);
    assert.equal((await db.collection('vehicles').findOne({ _id: legacyId })).initialOdometerSnapshot, 3);

    const concurrentVehicle = await call('/api/v1/vehicles', {
      method: 'POST', cookie: manager.cookie, headers: csrf,
      data: { ...vehicle, registration: 'RACE 9', odometer: 10 },
    });
    const raceId = (await concurrentVehicle.json()).id;
    const races = await Promise.all([40, 25, 40].map((odometer) => call(`/api/v1/vehicles/${raceId}`, {
      method: 'PATCH', cookie: manager.cookie, headers: csrf, data: { odometer },
    })));
    const statuses = races.map((response) => response.status).sort();
    assert.ok(statuses.includes(200));
    assert.ok(statuses.every((status) => status === 200 || status === 409));
    const finalRace = await call(`/api/v1/vehicles/${raceId}`, { cookie: manager.cookie });
    assert.equal((await finalRace.json()).odometer, 40);
    const committed = (await readings.find({ vehicleId: new ObjectId(raceId), source: 'manual' }).sort({ value: 1 }).toArray())
      .map((row) => row.value.valueOf());
    assert.deepEqual(committed, [...new Set(committed)].sort((a, b) => a - b));
    assert.equal(committed.at(-1), 40);
    assert.ok(committed.every((value) => value === 25 || value === 40));

    const rollbackResponse = await call('/api/v1/vehicles', {
      method: 'POST', cookie: manager.cookie, headers: csrf,
      data: { ...vehicle, registration: 'ROLLBACK 2', odometer: 5 },
    });
    const rollbackVehicle = await rollbackResponse.json();
    assert.equal(rollbackResponse.status, 201);
    const beforeRollback = await db.collection('vehicles').findOne({ _id: new ObjectId(rollbackVehicle.id) });
    const beforeEvents = await db.collection('serviceEvents').countDocuments();
    await db.command({ collMod: 'serviceEvents', validator: { $jsonSchema: { required: ['rollbackProbe'] } } });
    const failedDue = await call(`/api/v1/vehicles/${rollbackVehicle.id}`, {
      method: 'PATCH', cookie: manager.cookie, headers: csrf, data: { odometer: Number.MAX_SAFE_INTEGER },
    });
    assert.equal(failedDue.status, 500);
    assert.deepEqual(await db.collection('vehicles').findOne({ _id: beforeRollback._id }), beforeRollback);
    assert.equal(await readings.countDocuments({ vehicleId: beforeRollback._id, source: 'manual' }), 0);
    assert.equal(await db.collection('serviceRecords').countDocuments({ vehicleId: beforeRollback._id }), 0);
    assert.equal(await db.collection('serviceEvents').countDocuments(), beforeEvents);
    await db.command({
      collMod: 'odometerReadings',
      validator: { $jsonSchema: { bsonType: 'object', required: ['rollbackProbe'], properties: { rollbackProbe: { bsonType: 'string' } } } },
      validationAction: 'error',
    });
    const failedPatch = await call(`/api/v1/vehicles/${rollbackVehicle.id}`, {
      method: 'PATCH', cookie: manager.cookie, headers: csrf, data: { odometer: 6, make: 'Must roll back' },
    });
    assert.equal(failedPatch.status, 500);
    assert.equal(beforeRollback.odometer.valueOf(), 5);
    assert.deepEqual(await db.collection('vehicles').findOne({ _id: beforeRollback._id }), beforeRollback);
    assert.equal(await readings.countDocuments({ vehicleId: beforeRollback._id, source: 'manual' }), 0);
    const beforeCount = await db.collection('vehicles').countDocuments();
    const failedCreate = await call('/api/v1/vehicles', {
      method: 'POST', cookie: manager.cookie, headers: csrf, data: { ...vehicle, registration: 'ROLLBACK 1', odometer: 1 },
    });
    assert.equal(failedCreate.status, 500);
    assert.equal(await db.collection('vehicles').countDocuments(), beforeCount);
  } finally {
    try {
      if (server) await closeHttp(server);
      if (disposable) await db.dropDatabase();
    } finally {
      await runtime.close();
    }
  }
});
