import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { argon2id, hash } from 'argon2';
import { ObjectId } from 'mongodb';
import { createApp } from '../src/app.ts';
import { createAuthRuntime } from '../src/auth/runtime.ts';
import { closeHttp, listen } from '../src/http.ts';

const exec = promisify(execFile);
const origin = 'http://127.0.0.1:5173';
const csrf = { Origin: origin, 'X-Fleet-Request': '1' };
const base = '/api/v1/service-records';
const scheduledAt = '2028-02-29T12:34:56.123Z';

function requester(port) {
  return (path, { method = 'GET', cookie, data, headers = csrf } = {}) => fetch(`http://127.0.0.1:${port}${path}`, {
    method, signal: AbortSignal.timeout(10000),
    headers: { ...headers, ...(cookie ? { Cookie: cookie } : {}), ...(data !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
}

async function reject(response, status, code) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal((await response.json()).code, code);
}

test('booking and start commit only legal, authorized transitions', { timeout: 45000 }, async () => {
  const uri = process.env.MONGODB_TEST_URI;
  assert.match(uri ?? '', /^mongodb:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/\?replicaSet=rs0&directConnection=true$/);
  const env = { MONGODB_URI: uri, MONGODB_DATABASE: `fleet_lifecycle_${randomUUID().replaceAll('-', '')}`, APP_ORIGIN: origin };
  const runtime = createAuthRuntime(env);
  const { db } = runtime.deps;
  let listener;
  let disposable = false;
  try {
    assert.equal((await db.admin().command({ hello: 1 })).isWritablePrimary, true);
    assert.equal((await db.admin().command({ buildInfo: 1 })).version, '8.0.38');
    disposable = true;
    const migrate = () => exec(process.execPath, ['src/db/migrate.ts'], {
      cwd: new URL('../', import.meta.url), env: { ...process.env, ...env }, timeout: 20000,
    });
    await migrate();
    const password = 'Synthetic lifecycle test password';
    const passwordHash = await hash(password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
    await db.collection('users').insertMany(['manager', 'assigned', 'another'].map((name) => ({
      emailNormalized: `${name}@example.test`, passwordHash, role: name === 'manager' ? 'manager' : 'technician',
    })));
    await reject(await requester((listener = await listen(createApp(), '127.0.0.1', 0)).port)(`${base}/${new ObjectId()}/start`, { method: 'POST' }), 503, 'AUTH_UNAVAILABLE');
    await closeHttp(listener.server);
    listener = await listen(createApp(undefined, runtime.deps), '127.0.0.1', 0);
    const call = requester(listener.port);
    const login = async (name) => {
      const response = await call('/api/v1/auth/login', { method: 'POST', data: { email: `${name}@example.test`, password } });
      assert.equal(response.status, 200);
      return { id: (await response.json()).id, cookie: response.headers.get('set-cookie').split(';')[0] };
    };
    const manager = await login('manager');
    const tech = await login('assigned');
    const other = await login('another');
    const revoked = await login('assigned');
    assert.equal((await call('/api/v1/auth/logout', { method: 'POST', cookie: revoked.cookie })).status, 204);
    const vehicle = await call('/api/v1/vehicles', { method: 'POST', cookie: manager.cookie, data: {
      registration: 'LIFE 1', make: 'Make', model: 'Model', odometer: 1, intervalDays: 1, intervalDistance: 1,
    } });
    assert.equal(vehicle.status, 201);
    const { id: vehicleId } = await vehicle.json();
    const create = async () => {
      const response = await call(base, { method: 'POST', cookie: manager.cookie, data: { vehicleId, description: 'Test service' } });
      assert.equal(response.status, 201);
      const body = await response.json();
      assert.equal(body.status, 'due');
      assert.equal(Object.hasOwn(body, 'scheduledAt'), false);
      return body.id;
    };
    const valid = { technicianId: tech.id, scheduledAt };
    const malformed = (path, method, cookie) => fetch(`http://127.0.0.1:${listener.port}${path}`, {
      method, signal: AbortSignal.timeout(5000),
      headers: { ...csrf, Cookie: cookie, 'Content-Type': 'application/json' }, body: '{',
    });
    const book = (id, opts = {}) => call(`${base}/${id}/book`, { method: 'POST', cookie: manager.cookie, data: valid, ...opts });
    const start = (id, opts = {}, client = call) => client(`${base}/${id}/start`, { method: 'POST', cookie: tech.cookie, ...opts });
    const assignment = (id, technicianId, method = 'PUT') => call(`${base}/${id}/assignments/${technicianId}`, { method, cookie: manager.cookie });
    const stored = (id) => db.collection('serviceRecords').findOne({ _id: new ObjectId(id) });
    const pairs = (id) => db.collection('assignments').find({ serviceRecordId: new ObjectId(id) }).toArray();
    const timeline = (id) => db.collection('serviceEvents').find({ serviceRecordId: new ObjectId(id) }).sort({ sequence: 1 }).toArray();

    const id = await create();
    await reject(await malformed(`${base}/${id}/book`, 'POST', manager.cookie), 400, 'INVALID_BOOKING');
    await reject(await malformed(base, 'POST', manager.cookie), 400, 'INVALID_SERVICE');
    await reject(await malformed(`${base}/${id}`, 'PATCH', tech.cookie), 400, 'INVALID_SERVICE');
    await reject(await book(id, { cookie: tech.cookie }), 403, 'FORBIDDEN');
    await reject(await start(id, { cookie: manager.cookie }), 403, 'FORBIDDEN');
    await reject(await book(id, { headers: {} }), 403, 'CSRF_REJECTED');
    await reject(await start(id, { headers: {} }), 403, 'CSRF_REJECTED');
    await reject(await start(id, { cookie: revoked.cookie }), 401, 'INVALID_SESSION');
    await reject(await book(id, { cookie: undefined }), 401, 'INVALID_SESSION');
    await reject(await book('invalid'), 400, 'INVALID_SERVICE_ID');
    await reject(await start(id, { data: {} }), 400, 'INVALID_START');
    await reject(await book(String(new ObjectId())), 404, 'SERVICE_NOT_FOUND');
    await reject(await start(String(new ObjectId())), 404, 'SERVICE_NOT_FOUND');
    await reject(await book(id, { data: { ...valid, technicianId: manager.id } }), 404, 'TECHNICIAN_NOT_FOUND');
    for (const bad of ['2027-02-29T12:00:00Z', '2028-02-30T12:00:00Z', '2028-02-29T12:00:00+00:00',
      '2028-02-29T12:00Z', '2028-02-29T12:00:00.1234Z', '2028-02-29T24:00:00Z', 123, null]) {
      await reject(await book(id, { data: { ...valid, scheduledAt: bad } }), 400, 'INVALID_BOOKING');
    }
    await reject(await book(id, { data: { ...valid, status: 'in_service' } }), 400, 'INVALID_BOOKING');
    assert.equal((await stored(id)).version, 1);
    assert.equal((await pairs(id)).length, 0);
    assert.equal((await timeline(id)).length, 1);

    assert.equal((await assignment(id, other.id)).status, 204);
    await reject(await start(id, { cookie: other.cookie }), 409, 'START_STATE_CONFLICT');
    await reject(await start(id), 404, 'SERVICE_NOT_FOUND');
    const bookings = await Promise.all([book(id), book(id)]);
    assert.deepEqual(bookings.map((response) => response.status).sort(), [200, 409]);
    await reject(bookings.find((r) => r.status === 409), 409, 'BOOKING_STATE_CONFLICT');
    const booked = await bookings.find((r) => r.status === 200).json();
    assert.equal(booked.status, 'booked');
    assert.equal(booked.scheduledAt, scheduledAt);
    const bookedDoc = await stored(id);
    assert.equal(bookedDoc.version, 4);
    assert.deepEqual(bookedDoc.scheduledAt, new Date(scheduledAt));
    const assignments = await pairs(id);
    assert.deepEqual(assignments.map((row) => String(row.technicianId)).sort(), [tech.id, other.id].sort());
    assert.deepEqual(assignments.find((row) => String(row.technicianId) === tech.id).assignedAt, bookedDoc.updatedAt);
    const events = await timeline(id);
    assert.deepEqual(events.map(({ sequence, type }) => [sequence, type]), [
      [1, 'created'], [2, 'technicianAssigned'], [3, 'technicianAssigned'], [4, 'statusChanged'],
    ]);
    for (const event of events.slice(-2)) {
      assert.equal(String(event.actorId), manager.id);
      assert.deepEqual(event.occurredAt, bookedDoc.updatedAt);
    }
    assert.deepEqual(events[3].details, { from: 'due', to: 'booked' });
    const starts = await Promise.all([start(id), start(id)]);
    assert.deepEqual(starts.map((response) => response.status).sort(), [200, 409]);
    await reject(starts.find((r) => r.status === 409), 409, 'START_STATE_CONFLICT');
    assert.equal((await starts.find((r) => r.status === 200).json()).status, 'in_service');
    await reject(await book(id), 409, 'BOOKING_STATE_CONFLICT');
    const finalEvents = await timeline(id);
    assert.equal(finalEvents.length, 5);
    assert.deepEqual(finalEvents[4].details, { from: 'booked', to: 'in_service' });
    assert.equal(String(finalEvents[4].actorId), tech.id);
    assert.equal(finalEvents[4].sequence, 5);
    await migrate();
    const history = await call(`/api/v1/vehicles/${vehicleId}/service-records`, { cookie: manager.cookie });
    assert.equal(history.status, 200);
    assert.equal((await history.json()).items[0].scheduledAt, scheduledAt);

    const preassigned = await create();
    assert.equal((await assignment(preassigned, tech.id)).status, 204);
    const [original] = await pairs(preassigned);
    assert.equal((await book(preassigned)).status, 200);
    assert.deepEqual(await pairs(preassigned), [original]);
    assert.deepEqual((await timeline(preassigned)).map((row) => row.sequence), [1, 2, 3]);
    const observed = Promise.withResolvers();
    const resume = Promise.withResolvers();
    let reads = 0;
    const pairedDb = { client: db.client, collection(name) {
      const collection = db.collection(name);
      if (name !== 'assignments') return collection;
      return { async findOne(filter, options) {
        const row = await collection.findOne(filter, options);
        if (++reads === 1) { observed.resolve(row); await resume.promise; }
        return row;
      } };
    } };
    const paired = await listen(createApp(undefined, { ...runtime.deps, db: pairedDb }), '127.0.0.1', 0);
    const pending = start(preassigned, {}, requester(paired.port));
    try {
      assert.ok(await Promise.race([observed.promise, pending.then(() => null)]));
      assert.equal((await assignment(preassigned, tech.id, 'DELETE')).status, 204);
      resume.resolve();
      await reject(await pending, 404, 'SERVICE_NOT_FOUND');
      assert.equal(reads, 2);
      assert.equal((await stored(preassigned)).status, 'booked');
      assert.equal((await timeline(preassigned)).at(-1).type, 'technicianUnassigned');
    } finally {
      resume.resolve();
      await pending.catch(() => undefined);
      await closeHttp(paired.server);
    }
    assert.equal((await assignment(preassigned, tech.id)).status, 204);
    assert.equal((await start(preassigned)).status, 200);

    const legacy = await create();
    assert.equal((await assignment(legacy, tech.id)).status, 204);
    await db.collection('serviceRecords').updateOne({ _id: new ObjectId(legacy) }, { $set: { status: 'booked' } });
    const legacyBefore = await stored(legacy);
    await reject(await start(legacy), 409, 'START_SCHEDULE_REQUIRED');
    assert.deepEqual(await stored(legacy), legacyBefore);

    const rollback = await create();
    const before = await stored(rollback);
    const beforeEvents = await timeline(rollback);
    // Allow the assignment event but reject the subsequent status event inside the same transaction.
    await db.command({ collMod: 'serviceEvents', validator: { type: { $ne: 'statusChanged' } }, validationAction: 'error' });
    await reject(await book(rollback), 500, 'INTERNAL_ERROR');
    assert.deepEqual(await stored(rollback), before);
    assert.deepEqual(await timeline(rollback), beforeEvents);
    assert.deepEqual(await pairs(rollback), []);
  } finally {
    try {
      if (listener) await closeHttp(listener.server);
      if (disposable) await db.dropDatabase();
    } finally {
      await runtime.close();
    }
  }
});
