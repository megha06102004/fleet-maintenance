import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { argon2id, hash } from 'argon2';
import { Long, ObjectId } from 'mongodb';
import { createApp } from '../src/app.ts';
import { createAuthRuntime } from '../src/auth/runtime.ts';
import { closeHttp, listen } from '../src/http.ts';

const exec = promisify(execFile);
const origin = 'http://127.0.0.1:5173';
const csrf = { 'X-Fleet-Request': '1', Origin: origin };
const vehicle = {
  registration: 'SVC 1', make: 'Make', model: 'Model', odometer: 1, intervalDays: 30, intervalDistance: 10,
};

test('service record routes fail closed when auth is not configured', async () => {
  const listener = await listen(createApp(), '127.0.0.1', 0);
  try {
    const response = await fetch(`http://127.0.0.1:${listener.port}/api/v1/service-records`, {
      method: 'POST', signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json', ...csrf },
      body: JSON.stringify({ vehicleId: new ObjectId().toHexString(), description: 'x' }),
    });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal((await response.json()).code, 'AUTH_UNAVAILABLE');
  } finally {
    await closeHttp(listener.server);
  }
});

test('manager service records keep history scoped and roll back with the audit event', { timeout: 45000 }, async () => {
  const uri = process.env.MONGODB_TEST_URI;
  assert.match(uri ?? '', /^mongodb:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/\?replicaSet=rs0&directConnection=true$/);
  const env = { MONGODB_URI: uri, MONGODB_DATABASE: `fleet_services_${randomUUID().replaceAll('-', '')}`, APP_ORIGIN: origin };
  const runtime = createAuthRuntime(env);
  const { db } = runtime.deps;
  let server;
  let disposable = false;
  try {
    assert.equal((await db.admin().command({ hello: 1 })).isWritablePrimary, true);
    assert.equal((await db.admin().command({ buildInfo: 1 })).version, '8.0.38');
    disposable = true;
    const migrate = () => exec(process.execPath, ['src/db/migrate.ts'], {
      cwd: new URL('../', import.meta.url), env: { ...process.env, ...env }, timeout: 20000,
    });
    await migrate();
    const source = await readFile(new URL('../src/services/records.ts', import.meta.url), 'utf8');
    assert.equal(source.includes('countDocuments') || source.includes('.skip(') || source.includes('$max'), false);
    const password = 'Synthetic FM-011 test password';
    const passwordHash = await hash(password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
    await db.collection('users').insertMany(['manager', 'technician'].map((role) => ({
      emailNormalized: `${role}@example.test`, role, passwordHash,
    })));
    const listener = await listen(createApp(undefined, runtime.deps), '127.0.0.1', 0);
    server = listener.server;
    const call = (path, { method = 'GET', cookie, data, raw, headers = {} } = {}) => fetch(`http://127.0.0.1:${listener.port}${path}`, {
      method, signal: AbortSignal.timeout(8000),
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(data !== undefined || raw !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: data === undefined ? raw : JSON.stringify(data),
    });
    const login = async (role) => {
      const response = await call('/api/v1/auth/login', { method: 'POST', headers: csrf, data: { email: `${role}@example.test`, password } });
      const body = await response.json();
      assert.equal(response.status, 200);
      return { cookie: response.headers.get('set-cookie').split(';')[0], id: body.id };
    };
    const manager = await login('manager');
    const tech = await login('technician');
    const createdVehicle = await call('/api/v1/vehicles', { method: 'POST', cookie: manager.cookie, headers: csrf, data: vehicle });
    const fleet = await createdVehicle.json();
    assert.equal(createdVehicle.status, 201);
    const otherVehicle = await call('/api/v1/vehicles', {
      method: 'POST', cookie: manager.cookie, headers: csrf, data: { ...vehicle, registration: 'SVC 2' },
    });
    const other = await otherVehicle.json();
    const missing = new ObjectId().toHexString();
    const create = (data, cookie = manager.cookie, headers = csrf) => call('/api/v1/service-records', { method: 'POST', cookie, headers, data });
    assert.equal((await create({ vehicleId: fleet.id, description: 'x' }, tech.cookie)).status, 403);
    assert.equal((await call('/api/v1/service-records', { method: 'POST', headers: csrf, data: { vehicleId: fleet.id, description: 'x' } })).status, 401);
    assert.equal((await create({ vehicleId: fleet.id, description: 'x' }, manager.cookie, {})).status, 403);
    for (const body of [
      {}, { vehicleId: fleet.id }, { vehicleId: 'nope', description: 'x' }, { vehicleId: fleet.id, description: '   ' },
      { vehicleId: fleet.id, description: 'é'.repeat(2001) }, { vehicleId: fleet.id, description: 'x', kind: 'preventive' },
      { vehicleId: fleet.id, description: 'x', dueAt: null },
    ]) {
      const rejected = await create(body);
      assert.equal(rejected.status, 400);
      assert.equal((await rejected.json()).code, 'INVALID_SERVICE');
    }
    const absent = await create({ vehicleId: missing, description: 'missing vehicle' });
    assert.equal(absent.status, 404);
    assert.equal(await db.collection('serviceRecords').countDocuments(), 0);
    assert.equal(await db.collection('serviceEvents').countDocuments({ type: 'created' }), 0);

    const note = `  ${'é'.repeat(2000)}  `;
    const created = await create({ vehicleId: fleet.id, description: note });
    const record = await created.json();
    assert.equal(created.status, 201);
    assert.equal(created.headers.get('cache-control'), 'no-store');
    assert.equal(created.headers.get('location'), `/api/v1/service-records/${record.id}`);
    assert.deepEqual(Object.keys(record).sort(), ['createdAt', 'description', 'id', 'status', 'updatedAt', 'vehicleId']);
    assert.equal(record.vehicleId, fleet.id);
    assert.equal(record.description, 'é'.repeat(2000));
    assert.equal(record.status, 'due');
    assert.equal(record.createdAt, record.updatedAt);
    const stored = await db.collection('serviceRecords').aggregate([
      { $match: { _id: new ObjectId(record.id) } },
      { $project: { _id: 0, version: { $type: '$version' }, status: 1, description: 1 } },
    ]).next();
    assert.deepEqual(stored, { version: 'int', status: 'due', description: record.description });
    const event = await db.collection('serviceEvents').findOne({ serviceRecordId: new ObjectId(record.id) });
    assert.equal(event.type, 'created');
    assert.equal(event.sequence.valueOf(), 1);
    assert.equal(String(event.actorId), manager.id);
    assert.equal(event.occurredAt.toISOString(), record.createdAt);
    assert.deepEqual(event.details, {});
    assert.equal((await db.collection('vehicles').findOne({ _id: new ObjectId(fleet.id) })).updatedAt.toISOString(), fleet.updatedAt);

    const detail = await call(`/api/v1/service-records/${record.id}`, { cookie: manager.cookie });
    assert.equal(detail.status, 200);
    assert.deepEqual(await detail.json(), { ...record, vehicleRegistration: fleet.registration });
    assert.equal((await call(`/api/v1/service-records/${record.id}`, { cookie: tech.cookie })).status, 404);
    const extra = await login('manager');
    assert.equal((await call('/api/v1/auth/logout', { method: 'POST', cookie: extra.cookie, headers: csrf })).status, 204);
    assert.equal((await create({ vehicleId: fleet.id, description: 'revoked' }, extra.cookie)).status, 401);
    const badServiceId = await call('/api/v1/service-records/not-an-id', { cookie: manager.cookie });
    assert.equal(badServiceId.status, 400);
    assert.equal((await badServiceId.json()).code, 'INVALID_SERVICE_ID');
    const badServicePath = await call('/api/v1/service-records/%ZZ', { cookie: manager.cookie });
    assert.equal(badServicePath.status, 400);
    assert.equal((await badServicePath.json()).code, 'INVALID_SERVICE_ID');
    const badHistoryPath = await call(`/api/v1/vehicles/%ZZ/service-records`, { cookie: manager.cookie });
    assert.equal(badHistoryPath.status, 400);
    assert.equal((await badHistoryPath.json()).code, 'INVALID_VEHICLE_ID');
    const badVehiclePath = await call('/api/v1/vehicles/%ZZ', { cookie: manager.cookie });
    assert.equal(badVehiclePath.status, 400);
    assert.equal((await badVehiclePath.json()).code, 'INVALID_VEHICLE_ID');
    assert.equal((await call(`/api/v1/service-records/${missing}`, { cookie: manager.cookie })).status, 404);
    const stillThere = await call(`/api/v1/vehicles/${fleet.id}`, { cookie: manager.cookie });
    assert.equal(stillThere.status, 200);

    await call(`/api/v1/vehicles/${fleet.id}/archive`, { method: 'POST', cookie: manager.cookie, headers: csrf });
    const archived = await create({ vehicleId: fleet.id, description: 'after archive' });
    assert.equal(archived.status, 201);
    const second = await create({ vehicleId: other.id, description: 'other vehicle' });
    const secondBody = await second.json();
    const third = await create({ vehicleId: fleet.id, description: 'newest' });
    const thirdBody = await third.json();
    const history = await call(`/api/v1/vehicles/${fleet.id}/service-records?limit=2`, { cookie: manager.cookie });
    const page = await history.json();
    assert.equal(history.status, 200);
    assert.deepEqual(page.items.map((item) => item.id), [thirdBody.id, (await archived.json()).id]);
    assert.equal(page.nextCursor, page.items.at(-1).id);
    assert.equal(page.items.every((item) => item.vehicleId === fleet.id), true);
    const next = await call(`/api/v1/vehicles/${fleet.id}/service-records?limit=2&after=${page.nextCursor}`, { cookie: manager.cookie });
    const rest = await next.json();
    assert.deepEqual(rest.items.map((item) => item.id), [record.id]);
    assert.equal(rest.nextCursor, null);
    const otherHistory = await call(`/api/v1/vehicles/${other.id}/service-records`, { cookie: manager.cookie });
    assert.deepEqual((await otherHistory.json()).items.map((item) => item.id), [secondBody.id]);
    assert.equal((await call(`/api/v1/vehicles/${fleet.id}/service-records`, { cookie: tech.cookie })).status, 403);
    assert.equal((await call(`/api/v1/vehicles/${missing}/service-records`, { cookie: manager.cookie })).status, 404);
    for (const suffix of ['?limit=0', '?limit=101', '?limit=2&limit=1', '?includeArchived=true', '?unknown=1']) {
      assert.equal((await call(`/api/v1/vehicles/${fleet.id}/service-records${suffix}`, { cookie: manager.cookie })).status, 400);
    }
    await migrate();
    assert.equal(await db.collection('serviceRecords').countDocuments({ vehicleId: new ObjectId(fleet.id) }), 3);

    await db.command({
      collMod: 'serviceEvents',
      validator: { $jsonSchema: { bsonType: 'object', required: ['rollbackProbe'], properties: { rollbackProbe: { bsonType: 'string' } } } },
      validationAction: 'error',
    });
    const beforeRecords = await db.collection('serviceRecords').countDocuments();
    const beforeEvents = await db.collection('serviceEvents').countDocuments();
    const failed = await create({ vehicleId: other.id, description: 'must roll back' });
    assert.equal(failed.status, 500);
    assert.equal(await db.collection('serviceRecords').countDocuments(), beforeRecords);
    assert.equal(await db.collection('serviceEvents').countDocuments(), beforeEvents);
    void Long;
  } finally {
    try {
      if (server) await closeHttp(server);
      if (disposable) await db.dropDatabase();
    } finally {
      await runtime.close();
    }
  }
});
