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
const path = '/api/v1/dashboard';
const now = new Date('2025-01-06T12:00:00.000Z');
const id = (n) => new ObjectId(n.toString(16).padStart(24, '0'));
const weeks = ['2024-11-18', '2024-11-25', '2024-12-02', '2024-12-09', '2024-12-16', '2024-12-23', '2024-12-30', '2025-01-06'];
const buckets = (counts) => weeks.map((day, i) => ({ weekStart: `${day}T00:00:00.000Z`, completed: counts[i] }));

async function fixture(t) {
  const uri = process.env.MONGODB_TEST_URI;
  assert.match(uri ?? '', /^mongodb:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/\?replicaSet=rs0&directConnection=true$/);
  const env = { MONGODB_URI: uri, MONGODB_DATABASE: `fleet_dashboard_${randomUUID().replaceAll('-', '')}`, APP_ORIGIN: origin };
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
  const password = 'Synthetic FM-020 test password';
  const passwordHash = await hash(password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
  const user = (n, name, role) => ({ _id: id(n), emailNormalized: `${name}@example.test`, role, passwordHash });
  await db.collection('users').insertMany([user(1, 'manager', 'manager'), user(2, 'tech-a', 'technician')]);
  let clockReads = 0;
  listener = await listen(createApp(undefined, { ...runtime.deps, overdue: { graceDays: 7, now: () => { clockReads++; return now; } } }), '127.0.0.1', 0);
  const call = (url, cookie, options = {}) => fetch(`http://127.0.0.1:${listener.port}${url}`, {
    signal: AbortSignal.timeout(10000), ...options, headers: { ...(cookie ? { Cookie: cookie } : {}), ...options.headers },
  });
  const login = async (name) => {
    const response = await call('/api/v1/auth/login', null, {
      method: 'POST', headers: { Origin: origin, 'X-Fleet-Request': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `${name}@example.test`, password }),
    });
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  };
  const [manager, tech] = await Promise.all(['manager', 'tech-a'].map(login));
  const dashboard = async (suffix = '') => {
    const response = await call(path + suffix, manager);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return response.json();
  };
  return { db, user, manager, tech, call, dashboard, clockReads: () => clockReads };
}

const zeroHeadline = { vehiclesDue: 0, vehiclesInService: 0, vehiclesOverdue: 0, servicesCompletedThisWeek: 0 };

test('manager dashboard has bounded technician pages and UTC zero buckets on empty data', { timeout: 45000 }, async (t) => {
  const { db, manager, tech, call, dashboard, clockReads } = await fixture(t);
  await db.collection('users').deleteOne({ _id: id(2) });
  assert.equal((await call(`${path}?page=0`)).status, 401);
  assert.equal((await call(`${path}?page=0`, tech)).status, 401);
  assert.deepEqual(await dashboard(), {
    asOf: now.toISOString(), timezone: 'UTC', headline: zeroHeadline,
    byStatus: { due: 0, booked: 0, in_service: 0, completed: 0 },
    byTechnician: { items: [], total: 0, page: 1, limit: 25 }, completionsByWeek: buckets(Array(8).fill(0)),
  });
  assert.equal(clockReads(), 1);
  for (const query of ['page=0', 'page=01', 'page=1001', 'limit=101', 'limit=1&%6cimit=2', 'limit=%FF', 'limit=1%00', 'q=x']) {
    const response = await call(`${path}?${query}`, manager);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, 'INVALID_DASHBOARD_QUERY');
  }
  assert.equal(clockReads(), 1);
});

test('dashboard counts distinct active vehicles, valid assignments, and exact UTC completion boundaries', { timeout: 45000 }, async (t) => {
  const { db, user, manager, tech, call, dashboard } = await fixture(t);
  assert.equal((await call(path, tech)).status, 403);
  await db.collection('users').insertMany([user(3, 'tech-b', 'technician'), user(4, 'tech-c', 'technician'), user(5, 'tech-zero', 'technician')]);
  await db.collection('vehicles').insertMany([10, 11, 12, 13].map((n) => ({
    _id: id(n), registrationNormalized: `DASH ${n}`, make: 'M', model: 'M', odometer: Long.ZERO,
    intervalDays: new Int32(1), intervalDistance: Long.ONE, archivedAt: n === 12 ? now : null, createdAt: now, updatedAt: now,
  })));
  const record = (n, vehicle, status, extra = {}) => ({
    _id: id(n), vehicleId: id(vehicle), status, description: 'Service', version: new Int32(1), createdAt: now, updatedAt: now, ...extra,
  });
  const completed = (n, vehicle, at) => record(n, vehicle, 'completed', { completedAt: new Date(at), completedOdometer: Long.ZERO });
  await db.collection('serviceRecords').insertMany([
    record(20, 10, 'due', { kind: 'preventive', cycleKey: 'initial', dueAt: new Date('2024-12-30T11:59:59.999Z') }), record(21, 10, 'due'),
    record(22, 10, 'in_service', { scheduledAt: now }), record(23, 10, 'in_service'),
    record(24, 11, 'due', { kind: 'preventive', cycleKey: 'initial', dueAt: new Date('2024-12-30T12:00:00.000Z') }),
    record(25, 12, 'due'), record(26, 99, 'in_service'), record(27, 12, 'booked'),
    record(28, 13, 'due'), record(29, 12, 'in_service'), record(39, 99, 'due'),
    completed(30, 12, '2024-11-18T00:00:00.000Z'), completed(31, 99, '2024-11-17T23:59:59.999Z'),
    completed(32, 10, '2025-01-05T23:59:59.999Z'), completed(33, 99, '2025-01-06T00:00:00.000Z'),
    completed(34, 10, now), completed(35, 10, '2025-01-06T12:00:00.001Z'), record(36, 11, 'completed'),
    record(37, 11, 'booked', { completedAt: now, completedOdometer: Long.ZERO, scheduledAt: new Date('2025-01-07T00:00:00.000Z') }),
  ]);
  await db.collection('serviceRecords').insertOne(record(38, 11, 'completed', { completedAt: now.toISOString() }), { bypassDocumentValidation: true });
  await db.collection('assignments').insertMany([[2, 20], [2, 30], [2, 99], [3, 20], [4, 33], [1, 21], [99, 22]].map(([techId, recordId]) => ({
    technicianId: id(techId), serviceRecordId: id(recordId), assignedAt: now,
  })));
  const dismiss = await call(`/api/v1/alerts/overdue/${id(20)}/dismiss`, manager, {
    method: 'POST', headers: { Origin: origin, 'X-Fleet-Request': '1' },
  });
  assert.equal(dismiss.status, 204);
  assert.equal((await (await call('/api/v1/alerts/overdue', manager)).json()).total, 0);
  const expected = [
    { id: String(id(2)), email: 'tech-a@example.test', count: 2 }, { id: String(id(3)), email: 'tech-b@example.test', count: 1 },
    { id: String(id(4)), email: 'tech-c@example.test', count: 1 }, { id: String(id(5)), email: 'tech-zero@example.test', count: 0 },
  ];
  const report = await dashboard('?limit=2');
  assert.deepEqual(report.headline, { vehiclesDue: 3, vehiclesInService: 1, vehiclesOverdue: 1, servicesCompletedThisWeek: 2 });
  assert.deepEqual(report.byStatus, { due: 6, booked: 2, in_service: 4, completed: 8 });
  assert.deepEqual(report.completionsByWeek, buckets([1, 0, 0, 0, 0, 0, 1, 2]));
  assert.deepEqual(report.byTechnician, { items: expected.slice(0, 2), total: 4, page: 1, limit: 2 });
  assert.deepEqual((await dashboard('?page=2&limit=2')).byTechnician, { items: expected.slice(2), total: 4, page: 2, limit: 2 });
  assert.deepEqual((await dashboard('?page=1000&limit=100')).byTechnician, { items: [], total: 4, page: 1000, limit: 100 });
  const todayUrl = '/api/v1/today';
  assert.equal((await call(todayUrl)).status, 401);
  const today = await call(todayUrl, manager);
  assert.equal(today.status, 200);
  assert.equal(today.headers.get('cache-control'), 'no-store');
  const { categories } = await today.json();
  assert.equal(categories.overdue.items[0].serviceRecordId, String(id(20)));
  assert.deepEqual(categories.dueSoon, { total: 0, items: [] });
  assert.deepEqual(categories.bookedToday.items.map((row) => row.serviceRecordId), [String(id(22))]);
  assert.equal(categories.unassigned.total, 6);
  assert.equal(categories.unassigned.items.length, 5);
  assert.ok(categories.unassigned.items.some((row) => row.serviceRecordId === String(id(21))));
  const assignedToday = (await (await call(todayUrl, tech)).json()).categories;
  assert.equal(assignedToday.overdue.total, 1);
  assert.equal(assignedToday.bookedToday.total, 0);
  assert.equal(assignedToday.unassigned, undefined);
});

test('unconfigured dashboard returns AUTH_UNAVAILABLE', async () => {
  const { server, port } = await listen(createApp(), '127.0.0.1', 0);
  try {
    const res = await fetch(`http://127.0.0.1:${port}${path}`);
    assert.equal(res.status, 503);
    assert.equal((await res.json()).code, 'AUTH_UNAVAILABLE');
  } finally { await closeHttp(server); }
});
