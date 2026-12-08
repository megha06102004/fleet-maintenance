import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { argon2id, hash } from 'argon2';
import { Int32, Long, ObjectId } from 'mongodb';
import { createApp } from '../src/app.ts';
import { createAuthRuntime } from '../src/auth/runtime.ts';
import { closeHttp, listen } from '../src/http.ts';

const exec = promisify(execFile);
const origin = 'http://127.0.0.1:5173';
const base = '/api/v1/service-records';
const mutation = { 'X-Fleet-Request': '1', Origin: origin };
const at = new Date('2026-01-01T00:00:00.000Z');
const date = (day) => new Date(`2026-02-${day}T00:00:00.000Z`);

async function fixture(t) {
  const uri = process.env.MONGODB_TEST_URI;
  assert.match(uri ?? '', /^mongodb:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/\?replicaSet=rs0&directConnection=true$/);
  const env = { MONGODB_URI: uri, MONGODB_DATABASE: `fleet_search_${randomUUID().replaceAll('-', '')}`, APP_ORIGIN: origin };
  const runtime = createAuthRuntime(env);
  const { db } = runtime.deps;
  let listener;
  let disposable = false;
  t.after(async () => {
    try {
      if (listener) await closeHttp(listener.server);
      if (disposable) await db.dropDatabase();
    } finally { await runtime.close(); }
  });
  assert.equal((await db.admin().command({ hello: 1 })).isWritablePrimary, true);
  assert.equal((await db.admin().command({ buildInfo: 1 })).version, '8.0.38');
  disposable = true;
  await exec(process.execPath, ['src/db/migrate.ts'], {
    cwd: new URL('../', import.meta.url), env: { ...process.env, ...env }, timeout: 20000,
  });
  const password = 'Synthetic FM-016 test password';
  const passwordHash = await hash(password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
  await db.collection('users').insertMany(['manager', 'tech-a', 'tech-b'].map((name) => ({
    emailNormalized: `${name}@example.test`, role: name === 'manager' ? 'manager' : 'technician', passwordHash,
  })));
  listener = await listen(createApp(undefined, runtime.deps), '127.0.0.1', 0);
  const call = (path, who, options = {}) => fetch(`http://127.0.0.1:${listener.port}${path}`, {
    ...options, signal: AbortSignal.timeout(8000),
    headers: { ...(who ? { Cookie: who.cookie } : {}), ...options.headers },
  });
  const login = async (name) => {
    const response = await call('/api/v1/auth/login', undefined, {
      method: 'POST', headers: { ...mutation, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `${name}@example.test`, password }),
    });
    assert.equal(response.status, 200);
    return { id: (await response.json()).id, cookie: response.headers.get('set-cookie').split(';')[0] };
  };
  const [manager, techA, techB] = await Promise.all(['manager', 'tech-a', 'tech-b'].map(login));
  const vehicle = async (registrationNormalized, archivedAt = null) => (await db.collection('vehicles').insertOne({
    registrationNormalized, make: 'Make', model: 'Model', odometer: Long.fromNumber(1), intervalDays: new Int32(30),
    intervalDistance: Long.fromNumber(100), archivedAt, createdAt: at, updatedAt: at,
  })).insertedId;
  const active = await vehicle('ACTIVE 1');
  const archived = await vehicle('ARCHIVED 2', at);
  const record = async (fields) => (await db.collection('serviceRecords').insertOne({
    vehicleId: active, description: 'Routine', status: 'due', version: new Int32(1), createdAt: at, updatedAt: at, ...fields,
  })).insertedId.toHexString();
  const assign = (recordId, ...techs) => db.collection('assignments').insertMany(techs.map(({ id }) => ({
    serviceRecordId: new ObjectId(recordId), technicianId: new ObjectId(id), assignedAt: at,
  })));
  const query = async (who, qs, status = 200, path = base) => {
    const response = await call(`${path}${qs ? `?${qs}` : ''}`, who);
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return body;
  };
  return { db, active, archived, manager, techA, techB, record, assign, query, call };
}

const ids = (result) => result.items.map(({ id }) => id);

test('search totals and intersecting filters are scoped to the signed-in technician', { timeout: 45000 }, async (t) => {
  const { active, archived, manager, techA, techB, record, assign, query, call } = await fixture(t);
  const shared = await record({ description: 'Inspect [Hub].* 75% + pump', status: 'booked' });
  const hidden = await record({ description: 'Inspect [Hub].* 75% + valve', status: 'booked' });
  const elsewhere = await record({ vehicleId: archived, description: 'Inspect [Hub].* 75% + lights', status: 'booked' });
  const wrongStatus = await record({ description: 'Inspect [Hub].* 75% + exhaust' });
  const decoy = await record({ description: 'Inspect Hubsuffix 75% + fitting', status: 'booked' });
  await assign(shared, techA, techB);
  await assign(hidden, techB);
  await assign(elsewhere, techA, techB);
  await assign(wrongStatus, techA, techB);
  await assign(decoy, techA, techB);
  await assign(new ObjectId().toHexString(), techA, techB);
  const missingTechnician = new ObjectId().toHexString();
  await assign(shared, { id: missingTechnician });
  await assert.rejects(assign(shared, techB), { code: 11000 });
  const text = `q=${encodeURIComponent('  [hUb].* 75% +  ')}`;
  const filters = `${text}&vehicleId=${active}&status=booked&technicianId=${techB.id}`;
  const whole = await query(manager, filters);
  assert.deepEqual(ids(whole), [hidden, shared]);
  assert.equal(whole.total, 2);
  const limited = await query(techA, `${filters}&limit=1`);
  assert.deepEqual(limited, { items: [whole.items[1]], total: 1, page: 1, limit: 1 });
  assert.equal('assignments' in limited.items[0] || 'technicianId' in limited.items[0], false);
  assert.deepEqual(await query(techA, `${filters}&page=2&limit=1`), { items: [], total: 1, page: 2, limit: 1 });
  assert.deepEqual(ids(await query(techB, filters)), [hidden, shared]);
  assert.deepEqual(ids(await query(manager, `vehicleId=${archived}`)), [elsewhere]);
  assert.deepEqual(ids(await query(techA, text)), [wrongStatus, elsewhere, shared]);
  for (const key of ['vehicleId', 'technicianId']) {
    assert.deepEqual(await query(techA, `${key}=${new ObjectId()}`), { items: [], total: 0, page: 1, limit: 25 });
  }
  assert.deepEqual(await query(techA, `technicianId=${missingTechnician}`), { items: [], total: 0, page: 1, limit: 25 });
  assert.deepEqual(ids(await query(techA, `technicianId=${techA.id}`)), [decoy, wrongStatus, elsewhere, shared]);
  const legacy = await query(techA, 'limit=2');
  assert.deepEqual(ids(legacy), [decoy, wrongStatus]);
  assert.equal(legacy.nextCursor, wrongStatus);
  assert.deepEqual(await query(techA, `after=${legacy.nextCursor}&limit=2`), {
    items: (await query(techA, `${text}&sort=updatedAt`)).items.slice(1), nextCursor: null,
  });
  assert.deepEqual(Object.keys(await query(manager, '', 200, `/api/v1/vehicles/${archived}/service-records`)), ['items', 'nextCursor']);
  assert.deepEqual(Object.keys(await query(manager, '', 200, `${base}/${shared}/assignments`)), ['items', 'nextCursor']);
  assert.equal((await query(manager, 'q=oil', 400, `${base}/${shared}/assignments`)).code, 'INVALID_SERVICE_QUERY');
  assert.equal((await query(manager, 'page=1', 400, `/api/v1/vehicles/${archived}/service-records`)).code, 'INVALID_SERVICE_QUERY');
  assert.equal((await call(`${base}/${shared}/assignments/${techA.id}`, manager, { method: 'DELETE', headers: mutation })).status, 204);
  assert.deepEqual(await query(techA, filters), { items: [], total: 0, page: 1, limit: 25 });
  assert.equal((await query(techB, filters)).total, 2);
});

test('all sort directions use stable descending ID ties and absent schedules always sort last', { timeout: 45000 }, async (t) => {
  const { db, manager, record, query } = await fixture(t);
  const a = await record({ status: 'due', updatedAt: date('02') });
  const b = await record({ status: 'completed', scheduledAt: date('03'), updatedAt: date('02') });
  const c = await record({ status: 'in_service', scheduledAt: date('02'), updatedAt: date('01') });
  const d = await record({ status: 'booked', scheduledAt: date('02'), updatedAt: date('03') });
  const e = await record({ status: 'due', updatedAt: date('02') });
  // Historical rows can predate the strict schedule validator.
  await db.collection('serviceRecords').updateOne({ _id: new ObjectId(a) }, { $set: { scheduledAt: null } }, { bypassDocumentValidation: true });
  const orders = [
    ['scheduledAt', 'asc', [d, c, b, e, a]], ['scheduledAt', 'desc', [b, d, c, e, a]],
    ['status', 'asc', [e, a, d, c, b]], ['status', 'desc', [b, c, d, e, a]],
    ['updatedAt', 'asc', [c, e, b, a, d]], ['updatedAt', 'desc', [d, e, b, a, c]],
  ];
  for (const [sort, direction, expected] of orders) {
    const prefix = `sort=${sort}&direction=${direction}&limit=2`;
    for (let page = 1; page <= 3; page++) {
      const q = `${prefix}&page=${page}`;
      const result = await query(manager, q);
      assert.equal(result.total, 5);
      assert.equal(result.page, page);
      assert.deepEqual(ids(result), expected.slice((page - 1) * 2, page * 2));
      assert.deepEqual(await query(manager, q), result);
    }
  }
  assert.deepEqual(ids(await query(manager, 'page=1')), [d, e, b, a, c]);
  assert.deepEqual(await query(manager, 'page=1000&limit=100'), { items: [], total: 5, page: 1000, limit: 100 });
  assert.deepEqual(ids(await query(manager, '')), [e, d, c, b, a]);
});

test('query validation follows authentication and checks syntax before storage access', { timeout: 45000 }, async (t) => {
  const { manager, query } = await fixture(t);
  assert.equal((await query(undefined, 'q=%ZZ', 401)).code, 'INVALID_SESSION');
  for (const invalid of [
    'q=', 'q=+%20', 'q=%00', 'q=%', 'q=%FF', 'q=%ED%A0%80', 'q=%A9', '%GG=x', 'page=%00',
    'page=0', 'page=1001', 'page=01', 'page=%2B1', 'page=1.0', 'page=1%0A', 'page=1e2', 'limit=101&page=1',
    'unknown=v', '?q=x', 'q=x&%71=y', 'limit=1&limit=2', 'status=wrong', 'direction=up', 'sort=description',
    'vehicleId=none', 'technicianId=none', `page=1&after=${new ObjectId()}`, 'after=bad', `q=${'😀'.repeat(101)}`,
  ]) {
    assert.equal((await query(manager, invalid, 400)).code, 'INVALID_SERVICE_QUERY', invalid);
  }
  assert.deepEqual(await query(manager, `q=${'😀'.repeat(100)}`), { items: [], total: 0, page: 1, limit: 25 });
  assert.deepEqual(await query(manager, 'q=%2525'), { items: [], total: 0, page: 1, limit: 25 });
});
