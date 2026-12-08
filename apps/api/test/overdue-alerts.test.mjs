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
import { reconcileDueVehicle } from '../src/services/due.ts';

const exec = promisify(execFile);
const origin = 'http://127.0.0.1:5173';
const csrf = { Origin: origin, 'X-Fleet-Request': '1' };
const base = '/api/v1/alerts/overdue';
const start = new Date('2025-01-01T00:00:00.000Z');
const boundary = new Date('2025-01-08T00:00:00.000Z');
const past = new Date('2024-12-01T00:00:00.000Z');
const id = (n) => new ObjectId(n.toString(16).padStart(24, '0'));

async function fixture(t) {
  const uri = process.env.MONGODB_TEST_URI;
  assert.match(uri ?? '', /^mongodb:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/\?replicaSet=rs0&directConnection=true$/);
  const env = { MONGODB_URI: uri, MONGODB_DATABASE: `fleet_alert_${randomUUID().replaceAll('-', '')}`, APP_ORIGIN: origin };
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
  const migrate = () => exec(process.execPath, ['src/db/migrate.ts'], {
    cwd: new URL('../', import.meta.url), env: { ...process.env, ...env }, timeout: 20000,
  });
  await migrate();
  const password = 'Synthetic FM-019 test password';
  const passwordHash = await hash(password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
  await db.collection('users').insertMany(['manager', 'second', 'tech'].map((name) => ({
    emailNormalized: `${name}@example.test`, role: name === 'tech' ? 'technician' : 'manager', passwordHash,
  })));
  let time = boundary;
  listener = await listen(createApp(undefined, { ...runtime.deps, overdue: { graceDays: 7, now: () => time } }), '127.0.0.1', 0);
  const call = (path, principal, options = {}) => fetch(`http://127.0.0.1:${listener.port}${path}`, {
    signal: AbortSignal.timeout(8000), ...options, headers: { ...(principal ? { Cookie: principal.cookie } : {}), ...options.headers },
  });
  const login = async (name) => {
    const response = await call('/api/v1/auth/login', null, {
      method: 'POST', headers: { ...csrf, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `${name}@example.test`, password }),
    });
    assert.equal(response.status, 200);
    return { id: (await response.json()).id, cookie: response.headers.get('set-cookie').split(';')[0] };
  };
  const [manager, second, tech] = await Promise.all(['manager', 'second', 'tech'].map(login));
  const vehicles = db.collection('vehicles');
  const records = db.collection('serviceRecords');
  const vehicle = async (n, archivedAt = null) => (await vehicles.insertOne({
    registrationNormalized: `ALERT ${n}`, archivedAt, make: 'Make', model: 'Model', odometer: Long.fromNumber(10),
    intervalDays: new Int32(1), intervalDistance: Long.fromNumber(100), createdAt: past, updatedAt: past,
  })).insertedId;
  const record = (n, vehicleId, changes = {}, preventive = true) => records.insertOne({
    _id: id(n), vehicleId, description: 'Inspection', status: 'due', version: new Int32(1),
    createdAt: boundary, updatedAt: boundary, ...(preventive ? { kind: 'preventive', cycleKey: 'initial', dueAt: start } : {}), ...changes,
  });
  const list = async (query = '') => {
    const response = await call(base + query, manager);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return response.json();
  };
  const dismiss = (recordId, who = manager, headers = csrf) => call(`${base}/${recordId}/dismiss`, who, { method: 'POST', headers });
  return { db, manager, second, tech, migrate, vehicles, records, vehicle, record, time: (at) => { time = at; }, call, list, dismiss };
}

async function problem(response, status, code) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal((await response.json()).code, code);
}

test('grace is strict, persisted due time drives ordering, and each page shares its scoped total', { timeout: 45000 }, async (t) => {
  const { manager, tech, vehicle, record, vehicles, call, list, dismiss, time } = await fixture(t);
  const a = await vehicle(1);
  const b = await vehicle(2);
  const oldest = await vehicle(3);
  const archived = await vehicle(4, past);
  await record(12, b);
  await record(11, a);
  await record(13, oldest, { dueAt: past });
  await record(10, archived, { dueAt: past });
  await record(9, id(999), { dueAt: past });
  await record(8, await vehicle(5), { status: 'booked', dueAt: past });
  await record(7, a, {}, false);
  await problem(await call(`${base}?page=0`), 401, 'INVALID_SESSION');
  await problem(await call(`${base}?page=0`, tech), 403, 'FORBIDDEN');
  await problem(await dismiss(id(11), tech), 403, 'FORBIDDEN');
  await problem(await dismiss(id(11), manager, {}), 403, 'CSRF_REJECTED');
  await problem(await dismiss('wrong'), 400, 'INVALID_SERVICE_ID');
  await problem(await dismiss('%ZZ'), 400, 'INVALID_SERVICE_ID');
  for (const qs of ['page=01', 'page=1001', 'page=+1', 'limit=101', 'limit=1&%6cimit=1', 'q=x', '%ZZ=x', 'limit=1%00']) {
    await problem(await call(`${base}?${qs}`, manager), 400, 'INVALID_ALERT_QUERY');
  }
  await problem(await dismiss(id(11)), 404, 'ALERT_NOT_FOUND');
  const exact = await list();
  assert.equal(exact.total, 1);
  assert.deepEqual(exact.items.map((row) => row.serviceRecordId), [String(id(13))]);
  time(new Date(boundary.getTime() + 1));
  const pages = await Promise.all([1, 2, 3, 4].map((page) => list(`?limit=1&page=${page}`)));
  assert.deepEqual(pages.map((p) => p.total), [3, 3, 3, 3]);
  assert.deepEqual(pages.flatMap((p) => p.items.map((row) => row.serviceRecordId)), [13, 11, 12].map((n) => String(id(n))));
  assert.deepEqual(pages[1], {
    items: [{ serviceRecordId: String(id(11)), vehicleId: String(a), registration: 'ALERT 1', dueAt: start.toISOString(), overdueAt: boundary.toISOString() }],
    total: 3, page: 2, limit: 1,
  });
  assert.deepEqual(pages[3], { items: [], total: 3, page: 4, limit: 1 });
  for (const n of [7, 8, 9, 10, 999]) await problem(await dismiss(id(n)), 404, 'ALERT_NOT_FOUND');
  await vehicles.updateOne({ _id: archived }, { $set: { archivedAt: null } });
  assert.equal((await list()).total, 4);
  assert.equal((await list()).items[0].serviceRecordId, String(id(10)));
});

test('concurrent dismissals persist exactly once and do not follow the next preventive cycle', { timeout: 45000 }, async (t) => {
  const { db, manager, second, tech, migrate, vehicles, records, vehicle, record, call, list, dismiss, time } = await fixture(t);
  const van = await vehicle(1);
  const oldId = id(1);
  await record(1, van);
  time(new Date(boundary.getTime() + 1));
  const alert = await list();
  assert.equal(alert.total, 1);
  const before = await records.findOne({ _id: oldId });
  const vehicleBefore = await vehicles.findOne({ _id: van });
  const dismissals = db.collection('alertDismissals');
  const [responses, observedPages] = await Promise.all([
    Promise.all(Array.from({ length: 8 }, (_, i) => dismiss(oldId, i % 2 ? manager : second))),
    Promise.all(Array.from({ length: 8 }, () => list('?limit=1'))),
  ]);
  for (const observed of observedPages) {
    assert.ok(observed.total === 0 || observed.total === 1);
    assert.equal(observed.items.length, observed.total);
    if (observed.total) assert.equal(observed.items[0].serviceRecordId, String(oldId));
  }
  for (const response of responses) {
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
  const [stored] = await dismissals.find().toArray();
  assert.equal(await dismissals.countDocuments(), 1);
  assert.deepEqual(stored._id, oldId);
  assert.ok([manager.id, second.id].includes(String(stored.actorId)));
  assert.deepEqual(stored.dismissedAt, new Date(boundary.getTime() + 1));
  assert.deepEqual(await list(), { items: [], total: 0, page: 1, limit: 25 });
  assert.deepEqual(await records.findOne({ _id: oldId }), before);
  assert.deepEqual(await vehicles.findOne({ _id: van }), vehicleBefore);
  assert.equal(await db.collection('serviceEvents').countDocuments(), 0);
  await migrate();
  assert.deepEqual(await dismissals.findOne({ _id: oldId }), stored);
  await assert.rejects(dismissals.insertOne(stored), { code: 11000 });
  await assert.rejects(dismissals.insertOne({ _id: id(999), actorId: new ObjectId(), dismissedAt: 'bad' }), { code: 121 });

  const action = (name, principal, data) => call(`/api/v1/service-records/${oldId}/${name}`, principal, {
    method: 'POST', headers: data ? { ...csrf, 'Content-Type': 'application/json' } : csrf,
    ...(data ? { body: JSON.stringify(data) } : {}),
  });
  assert.equal((await action('book', manager, { scheduledAt: start.toISOString(), technicianId: tech.id })).status, 200);
  assert.equal((await dismiss(oldId, second)).status, 204);
  assert.equal((await action('start', tech)).status, 200);
  assert.equal((await action('complete', tech, { completedAt: start.toISOString(), completedOdometer: 10 })).status, 200);
  await vehicles.updateOne({ _id: van }, { $set: { archivedAt: boundary } });
  assert.equal((await dismiss(oldId, second)).status, 204);
  await vehicles.updateOne({ _id: van }, { $set: { archivedAt: null } });
  const nextBoundary = new Date('2025-01-09T00:00:00.000Z');
  assert.equal(await reconcileDueVehicle(db, van, nextBoundary), true);
  time(nextBoundary);
  assert.equal((await list()).total, 0);
  time(new Date(nextBoundary.getTime() + 1));
  const next = await list();
  assert.equal(next.total, 1);
  assert.notEqual(next.items[0].serviceRecordId, String(oldId));
  assert.equal(next.items[0].vehicleId, String(van));
  assert.deepEqual(await dismissals.find().toArray(), [stored]);
});

test('grace configuration is canonical and unavailable auth fails closed', async () => {
  const env = { APP_ORIGIN: origin, MONGODB_URI: 'mongodb://127.0.0.1:1', MONGODB_DATABASE: 'fleet_grace_config' };
  for (const v of ['00', '01', '-1', '+1', '1.0', ' 1', '1\n', '366', '']) {
    assert.throws(() => createAuthRuntime({ ...env, OVERDUE_GRACE_DAYS: v }), /OVERDUE_GRACE_DAYS/);
  }
  for (const [v, expected] of [[undefined, 7], ['0', 0], ['365', 365]]) {
    const runtime = createAuthRuntime({ ...env, OVERDUE_GRACE_DAYS: v });
    try { assert.equal(runtime.deps.overdue.graceDays, expected); } finally { await runtime.close(); }
  }
  assert.equal(createAuthRuntime({ OVERDUE_GRACE_DAYS: 'bad' }), undefined);
  const { server, port } = await listen(createApp(), '127.0.0.1', 0);
  try {
    await problem(await fetch(`http://127.0.0.1:${port}${base}`), 503, 'AUTH_UNAVAILABLE');
  } finally { await closeHttp(server); }
});
