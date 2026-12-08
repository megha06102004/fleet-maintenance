import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { argon2id, hash } from 'argon2';
import { Int32, ObjectId } from 'mongodb';
import { createApp } from '../src/app.ts';
import { createAuthRuntime } from '../src/auth/runtime.ts';
import { closeHttp, listen } from '../src/http.ts';

const exec = promisify(execFile);
const base = '/api/v1/vehicles';
const origin = 'http://127.0.0.1:5173';
const example = {
  registration: '  Abc   123-X  ', make: '  Example Make ', model: ' Example Model ',
  odometer: Number.MAX_SAFE_INTEGER, intervalDays: 36500, intervalDistance: Number.MAX_SAFE_INTEGER,
};

function requester(port) {
  return (path, { method = 'GET', cookie, data, raw, headers = {} } = {}) => fetch(`http://127.0.0.1:${port}${path}`, {
    method, signal: AbortSignal.timeout(5000),
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(data !== undefined || raw !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: data === undefined ? raw : JSON.stringify(data),
  });
}

async function expectProblem(response, status, code) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('content-type').split(';')[0], 'application/problem+json');
  const body = await response.json();
  assert.deepEqual(Object.keys(body).sort(), ['code', 'detail', 'status', 'title', 'type']);
  assert.equal(body.type, 'about:blank');
  assert.equal(body.status, status);
  assert.equal(body.code, code);
}

async function expectJson(response, status = 200) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('content-type').split(';')[0], 'application/json');
  return response.json();
}

test('vehicle endpoints fail closed when auth is not configured', async () => {
  const { server, port } = await listen(createApp(), '127.0.0.1', 0);
  try {
    await expectProblem(await requester(port)(base), 503, 'AUTH_UNAVAILABLE');
  } finally {
    await closeHttp(server);
  }
});

test('manager vehicle endpoints preserve scope and archive state on MongoDB', { timeout: 45000 }, async () => {
  const uri = process.env.MONGODB_TEST_URI;
  assert.match(uri ?? '', /^mongodb:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/\?replicaSet=rs0&directConnection=true$/);
  const env = { MONGODB_URI: uri, MONGODB_DATABASE: `fleet_vehicles_test_${randomUUID().replaceAll('-', '')}`, APP_ORIGIN: origin };
  const runtime = createAuthRuntime(env);
  const { db } = runtime.deps;
  let server;
  let disposable = false;
  try {
    const hello = await db.admin().command({ hello: 1 });
    assert.equal(hello.setName, 'rs0');
    assert.equal(hello.isWritablePrimary, true);
    assert.equal((await db.admin().command({ buildInfo: 1 })).version, '8.0.38');
    assert.equal(await db.listCollections().hasNext(), false);
    disposable = true;
    const migrate = () => exec(process.execPath, ['src/db/migrate.ts'], {
      cwd: new URL('../', import.meta.url), env: { ...process.env, ...env }, timeout: 10000,
    });
    await migrate();

    const password = 'Synthetic FM-008 test password';
    const passwordHash = await hash(password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
    await db.collection('users').insertMany(['manager', 'technician'].map((role) => ({
      emailNormalized: `${role}@example.test`, role, passwordHash,
    })));
    const vehicles = db.collection('vehicles');
    const listener = await listen(createApp(undefined, runtime.deps), '127.0.0.1', 0);
    server = listener.server;
    const call = requester(listener.port);
    const csrf = { 'X-Fleet-Request': '1', Origin: origin };
    const login = async (role) => {
      const response = await call('/api/v1/auth/login', {
        method: 'POST', headers: csrf, data: { email: `${role}@example.test`, password },
      });
      assert.equal((await expectJson(response)).role, role);
      return response.headers.get('set-cookie').split(';')[0];
    };
    const manager = await login('manager');
    const tech = await login('technician');
    const revoked = await login('manager');
    assert.equal((await call('/api/v1/auth/logout', { method: 'POST', cookie: revoked, headers: csrf })).status, 204);
    const get = (suffix = '') => call(`${base}${suffix}`, { cookie: manager });
    const write = (method, suffix, data) => call(`${base}${suffix}`, { method, cookie: manager, data, headers: csrf });
    const createdResponse = await write('POST', '', example);
    const created = await expectJson(createdResponse, 201);
    const id = created.id;
    assert.match(id, /^[a-f0-9]{24}$/);
    assert.equal(createdResponse.headers.get('location'), `${base}/${id}`);
    assert.deepEqual(created, {
      id, registration: 'ABC 123-X', make: 'Example Make', model: 'Example Model',
      odometer: example.odometer, intervalDays: example.intervalDays, intervalDistance: example.intervalDistance,
      createdAt: new Date(created.createdAt).toISOString(), updatedAt: created.createdAt, archivedAt: null,
    });
    assert.deepEqual(await expectJson(await get(`/${id.toUpperCase()}`)), created);
    await migrate();
    assert.deepEqual(await expectJson(await get(`/${id}`)), created);
    const indexes = await vehicles.indexes();
    assert.ok(indexes.some(({ key, unique }) => key.registrationNormalized === 1 && unique));
    assert.ok(indexes.some(({ key }) => key.archivedAt === 1 && key._id === 1));
    const bson = await vehicles.aggregate([{ $project: {
      _id: 0, odometer: { $type: '$odometer' }, intervalDistance: { $type: '$intervalDistance' },
      intervalDays: { $type: '$intervalDays' }, archivedAt: { $type: '$archivedAt' },
      createdAt: { $type: '$createdAt' }, updatedAt: { $type: '$updatedAt' },
    } }]).next();
    assert.deepEqual(bson, { odometer: 'long', intervalDistance: 'long', intervalDays: 'int', archivedAt: 'null', createdAt: 'date', updatedAt: 'date' });
    await assert.rejects(vehicles.updateOne({ _id: new ObjectId(id) }, { $set: { intervalDistance: 1 } }), { code: 121 });

    const state = () => vehicles.find().sort({ _id: 1 }).toArray();
    const before = await state();
    const operations = [
      ['GET', '', undefined], ['GET', `/${id}`, undefined], ['POST', '', { ...example, registration: 'NO WRITE' }],
      ['PATCH', `/${id}`, { make: 'No write' }], ['POST', `/${id}/archive`, undefined], ['POST', `/${id}/restore`, undefined],
    ];
    for (const [method, suffix, data] of operations) {
      const headers = { ...csrf, 'X-Role': 'manager', 'X-User-Id': id };
      for (const [cookie, status, code] of [[undefined, 401, 'INVALID_SESSION'], [revoked, 401, 'INVALID_SESSION'], [tech, 403, 'FORBIDDEN']]) {
        await expectProblem(await call(`${base}${suffix}`, { method, cookie, data, headers }), status, code);
      }
      if (method !== 'GET') {
        await expectProblem(await call(`${base}${suffix}`, { method, cookie: manager, data }), 403, 'CSRF_REJECTED');
        await expectProblem(await call(`${base}${suffix}`, { method, cookie: manager, data, headers: { ...csrf, Origin: 'null' } }), 403, 'CSRF_REJECTED');
      }
    }
    assert.deepEqual(await state(), before);

    for (const suffix of ['?limit=0', '?limit=101', '?limit=1.5', '?limit=1%0A', '?limit=1&limit=2', '?after=no',
      '?includeArchived=1', '?includeArchived=true&includeArchived=false', '?unknown=1', '?__proto__=1', '?limit=1&%6cimit=2']) {
      await expectProblem(await get(suffix), 400, 'INVALID_QUERY');
    }
    for (const invalid of [{ odometer: -1 }, { odometer: Number.MAX_SAFE_INTEGER + 1 }, { intervalDistance: 0 },
      { intervalDays: 36501 }, { intervalDays: 2.5 }, { make: ' ' }, { model: 'x'.repeat(81) },
      { registration: 'ABC--123' }, { registration: 'Straße' }, { registration: 'x'.repeat(33) }, { role: 'manager' }]) {
      await expectProblem(await write('POST', '', { ...example, ...invalid }), 400, 'INVALID_VEHICLE');
    }
    for (const patch of [{}, { archivedAt: null }, { registration: null }]) {
      await expectProblem(await write('PATCH', `/${id}`, patch), 400, 'INVALID_VEHICLE');
    }
    const beforeRegression = await state();
    await expectProblem(await write('PATCH', `/${id}`, { odometer: 7, make: 'Must not apply' }), 409, 'ODOMETER_REGRESSION');
    assert.deepEqual(await state(), beforeRegression);
    for (const method of ['POST', 'PATCH']) {
      const suffix = method === 'POST' ? '' : `/${id}`;
      const send = (raw, headers = csrf) => call(`${base}${suffix}`, { method, cookie: manager, raw, headers });
      await expectProblem(await send('{'), 400, 'INVALID_VEHICLE');
      await expectProblem(await send(JSON.stringify({ make: 'x'.repeat(4096) })), 413, 'BODY_TOO_LARGE');
      await expectProblem(await send('{}', { ...csrf, 'Content-Type': 'text/plain' }), 415, 'UNSUPPORTED_MEDIA_TYPE');
    }
    await expectProblem(await get('/not-an-id'), 400, 'INVALID_VEHICLE_ID');
    await expectProblem(await get('/%ZZ'), 400, 'INVALID_VEHICLE_ID');
    const missing = new ObjectId();
    await expectProblem(await get(`/${missing}`), 404, 'VEHICLE_NOT_FOUND');
    await expectProblem(await write('PATCH', `/${missing}`, { make: 'Missing' }), 404, 'VEHICLE_NOT_FOUND');
    await expectProblem(await write('POST', `/${missing}/archive`), 404, 'VEHICLE_NOT_FOUND');
    await expectProblem(await write('POST', `/${missing}/restore`), 404, 'VEHICLE_NOT_FOUND');
    await expectProblem(await write('POST', '', { ...example, registration: 'abc 123-x' }), 409, 'REGISTRATION_CONFLICT');
    assert.deepEqual(await state(), before);

    const other = await expectJson(await write('POST', '', { ...example, registration: 'ABC 123 X', odometer: 0, intervalDistance: 1 }), 201);
    const racers = await Promise.all(['RACE 1', 'race   1'].map((registration) => write('POST', '', { ...example, registration })));
    assert.deepEqual(racers.map((response) => response.status).sort(), [201, 409]);
    const racingWinner = await expectJson(racers.find(({ status }) => status === 201), 201);
    await expectProblem(racers.find(({ status }) => status === 409), 409, 'REGISTRATION_CONFLICT');
    await expectProblem(await write('PATCH', `/${other.id}`, { registration: ' abc  123-x ' }), 409, 'REGISTRATION_CONFLICT');

    const edited = await expectJson(await write('PATCH', `/${id}`, { make: ' New make ', intervalDays: 20, intervalDistance: 1 }));
    assert.equal(edited.id, id);
    assert.equal(edited.make, 'New make');
    assert.equal(edited.intervalDays, 20);
    assert.equal(edited.intervalDistance, 1);
    assert.equal(edited.odometer, example.odometer);
    assert.equal(edited.createdAt, created.createdAt);
    const vehicleId = new ObjectId(id);
    const synthetic = {
      _id: new ObjectId(), vehicleId, description: 'synthetic linked fixture, not service history',
      status: 'due', version: new Int32(1), createdAt: new Date('2026-01-01T00:00:00.000Z'), updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    };
    const serviceFixture = db.collection('serviceRecords');
    await serviceFixture.insertOne(synthetic);
    const archived = await expectJson(await write('POST', `/${id}/archive`));
    assert.equal(archived.id, id);
    assert.equal(archived.createdAt, created.createdAt);
    assert.equal(archived.archivedAt, new Date(archived.archivedAt).toISOString());
    assert.equal(archived.updatedAt, archived.archivedAt);
    assert.deepEqual(await expectJson(await write('POST', `/${id}/archive`)), archived);
    assert.deepEqual(await expectJson(await get(`/${id}`)), archived);
    assert.ok(!(await expectJson(await get())).items.some((item) => item.id === id));
    assert.ok((await expectJson(await get('?includeArchived=true'))).items.some((item) => item.id === id));
    await expectProblem(await write('POST', '', { ...example, registration: 'ABC 123-X' }), 409, 'REGISTRATION_CONFLICT');
    const archivedEdit = await expectJson(await write('PATCH', `/${id}`, { model: 'Edited while archived' }));
    assert.equal(archivedEdit.archivedAt, archived.archivedAt);
    assert.deepEqual(await expectJson(await write('POST', `/${id}/archive`)), archivedEdit);
    const restored = await expectJson(await write('POST', `/${id}/restore`));
    assert.equal(restored.archivedAt, null);
    assert.equal(restored.id, id);
    assert.equal(restored.createdAt, created.createdAt);
    assert.equal(restored.model, 'Edited while archived');
    assert.equal(restored.odometer, Number.MAX_SAFE_INTEGER);
    assert.ok(restored.updatedAt >= archivedEdit.updatedAt);
    assert.deepEqual(await expectJson(await write('POST', `/${id}/restore`)), restored);
    const kept = await serviceFixture.findOne({ _id: synthetic._id });
    assert.equal(String(kept.vehicleId), String(vehicleId));
    assert.equal(kept.description, synthetic.description);
    assert.equal(kept.status, 'due');
    assert.equal(kept.version.valueOf(), 1);
    const unsupported = await call(`${base}/${id}`, { method: 'DELETE', cookie: manager, headers: csrf });
    assert.equal(unsupported.status, 404);
    assert.deepEqual(await unsupported.json(), { error: 'API route not found' });
    assert.deepEqual(await expectJson(await get(`/${id}`)), restored);

    const ids = [id, other.id, racingWinner.id].sort();
    const first = await expectJson(await get('?limit=1&includeArchived=false'));
    assert.deepEqual(first.items.map((item) => item.id), ids.slice(0, 1));
    assert.equal(first.nextCursor, ids[0]);
    const next = await expectJson(await get(`?limit=2&after=${first.nextCursor}`));
    assert.deepEqual(next.items.map((item) => item.id), ids.slice(1));
    assert.equal(next.nextCursor, null);
    assert.deepEqual(await expectJson(await get(`?after=${ids.at(-1)}`)), { items: [], nextCursor: null });

    const spec = JSON.parse(await readFile(new URL('../../../docs/openapi-v1.json', import.meta.url), 'utf8'));
    assert.deepEqual(Object.keys(restored).sort(), [...spec.components.schemas.Vehicle.required].sort());
  } finally {
    try {
      if (server) await closeHttp(server);
      if (disposable) await db.dropDatabase();
    } finally {
      await runtime.close();
    }
  }
});
