import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { argon2id, hash } from 'argon2';
import pg from 'pg';
import postgres from 'postgres';
import { createApp } from '../src/app.ts';
import { createPostgresAccounts } from '../src/auth/postgres.ts';
import { createAuthRuntime } from '../src/auth/runtime.ts';
import { createRehearsalDatabase, migrateRehearsal } from '../src/db/postgres-rehearse.ts';
import { closeHttp, listen } from '../src/http.ts';
import { createPostgresWork } from '../src/services/postgres.ts';
import { createPostgresInsights } from '../src/insights/postgres.ts';

const origin = 'http://127.0.0.1:5173';
const now = new Date('2026-06-10T15:30:00.000Z');
const dayStart = '2026-06-10T00:00:00.000Z';
const dayEnd = '2026-06-11T00:00:00.000Z';
const dueSoonEnd = '2026-06-17T00:00:00.000Z';

function loopbackDatabaseUrl(value) {
  if (!value) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'postgresql:' || url.protocol === 'postgres:') && url.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

function id(suffix) {
  return `${suffix}`.padStart(24, '0');
}

test('today queues use UTC boundaries, role scope, and the preventive due index', {
  skip: loopbackDatabaseUrl(process.env.DATABASE_URL) ? false : 'loopback DATABASE_URL is not set',
}, async () => {
  const source = await readFile(new URL('../src/insights/postgres.ts', import.meta.url), 'utf8');
  const todaySource = source.slice(source.indexOf('async readToday'));
  assert.match(todaySource, /r\.kind = 'preventive'::"PreventiveKind" AND r\.status = 'due'::"ServiceStatus"/);
  assert.equal(todaySource.includes('kind::text'), false);
  assert.equal(todaySource.includes('status::text IN'), false);

  const suffix = randomBytes(4).toString('hex');
  const registration = suffix.toUpperCase();
  const managerId = randomBytes(12).toString('hex');
  const techA = randomBytes(12).toString('hex');
  const techB = randomBytes(12).toString('hex');
  const idleId = randomBytes(12).toString('hex');
  const activeId = randomBytes(12).toString('hex');
  const otherId = randomBytes(12).toString('hex');
  const archivedId = randomBytes(12).toString('hex');
  const password = 'Synthetic PostgreSQL today password';
  const passwordHash = await hash(password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
  const isolated = await createRehearsalDatabase(process.env.DATABASE_URL);
  const early = [1, 2, 3, 4, 5, 6].map((day) => ({
    id: id(day === 1 ? 'ff' : day),
    dueAt: new Date(`2026-06-0${day}T00:00:00.000Z`),
  }));
  const assignedOverdue = id('a1');
  const overlap = id('a2');
  const dueSoonFuture = id('a3');
  const dueSoonEndId = id('a4');
  const bookedStart = id('b1');
  const bookedEnd = id('b2');
  const bookedBefore = id('b3');
  const inServiceToday = id('b4');
  const completedToday = id('b5');
  const manualOpen = id('c1');
  const managerAssigned = id('c2');
  const archivedOverdue = id('c3');
  let sql;
  let accounts;
  let insights;
  let work;
  let listener;
  let runtime;
  try {
    await migrateRehearsal(isolated.databaseUrl);
    sql = postgres(isolated.databaseUrl, { max: 1 });
    accounts = createPostgresAccounts(isolated.databaseUrl);
    insights = createPostgresInsights(isolated.databaseUrl);
    work = createPostgresWork(isolated.databaseUrl);
    runtime = createAuthRuntime({
      APP_ORIGIN: origin, MONGODB_URI: 'mongodb://127.0.0.1:1', MONGODB_DATABASE: 'fleet_test', DATABASE_URL: process.env.DATABASE_URL,
    });
    const db = new Proxy({}, { get() { throw new Error('MongoDB today access'); } });
    listener = await listen(createApp(undefined, {
      db, origin, secure: false, accounts, insights, work, overdue: { graceDays: 0, now: () => now },
    }), '127.0.0.1', 0);
    const csrf = { 'X-Fleet-Request': '1', Origin: origin };
    const call = (path, { method = 'GET', cookie, data, headers = {} } = {}) => fetch(`http://127.0.0.1:${listener.port}${path}`, {
      method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: data ? JSON.stringify(data) : undefined,
    });
    await sql`SET enable_seqscan = off`;
    const explained = await sql`
      EXPLAIN (FORMAT JSON)
      SELECT r.id FROM "serviceRecords" r
      WHERE r.kind = 'preventive'::"PreventiveKind" AND r.status = 'due'::"ServiceStatus" AND r.due_at < ${now}
    `;
    assert.match(JSON.stringify(explained), /serviceRecords_preventive_dueAt_id/);
    await sql`SET enable_seqscan = on`;
    assert.equal(runtime?.deps.insights, undefined);
    await sql`insert into users (id, email_normalized, password_hash, role) values
      (${managerId}, ${`pg-today-${managerId}@example.test`}, ${passwordHash}, ${'manager'}),
      (${techA}, ${`pg-today-${techA}@example.test`}, ${passwordHash}, ${'technician'}),
      (${techB}, ${`pg-today-${techB}@example.test`}, ${passwordHash}, ${'technician'}),
      (${idleId}, ${`pg-today-${idleId}@example.test`}, ${passwordHash}, ${'technician'})`;
    await sql`insert into vehicles (
      id, registration_normalized, make, model, odometer, interval_days, interval_distance, archived_at, created_at, updated_at
    ) values
      (${activeId}, ${`TD ${registration} A`}, ${'Make'}, ${'Model'}, ${10}, ${30}, ${100}, ${null}, ${now}, ${now}),
      (${otherId}, ${`TD ${registration} B`}, ${'Make'}, ${'Model'}, ${10}, ${30}, ${100}, ${null}, ${now}, ${now}),
      (${archivedId}, ${`TD ${registration} Z`}, ${'Make'}, ${'Model'}, ${10}, ${30}, ${100}, ${now}, ${now}, ${now})`;
    const rows = [
      ...early.map((row) => [row.id, activeId, `Early ${row.id}`, 'due', null, null, 'preventive', 'initial', row.dueAt]),
      [assignedOverdue, activeId, 'Assigned overdue', 'due', null, null, 'preventive', 'assigned', new Date('2026-06-09T23:59:59.999Z')],
      [overlap, otherId, 'Overlap', 'due', null, null, 'preventive', 'overlap', new Date('2026-06-10T10:00:00.000Z')],
      [dueSoonFuture, otherId, 'Due soon', 'due', null, null, 'preventive', 'soon', new Date('2026-06-16T23:59:59.999Z')],
      [dueSoonEndId, activeId, 'Due soon end', 'due', null, null, 'preventive', 'end', new Date(dueSoonEnd)],
      [bookedStart, activeId, 'Booked start', 'booked', new Date(dayStart), null, null, null, null],
      [bookedEnd, activeId, 'Booked end', 'booked', new Date(dayEnd), null, null, null, null],
      [bookedBefore, activeId, 'Booked before', 'booked', new Date('2026-06-09T23:59:59.999Z'), null, null, null, null],
      [inServiceToday, activeId, 'In service today', 'in_service', new Date('2026-06-10T18:00:00.000Z'), null, null, null, null],
      [completedToday, activeId, 'Completed today', 'completed', new Date('2026-06-10T12:00:00.000Z'), now, null, null, null],
      [manualOpen, activeId, 'Manual open', 'due', null, null, null, null, null],
      [managerAssigned, activeId, 'Manager assigned', 'due', null, null, null, null, null],
      [archivedOverdue, archivedId, 'Archived overdue', 'due', null, null, 'preventive', 'archived', new Date('2026-06-01T00:00:00.000Z')],
    ];
    for (const [recordId, ownerId, description, status, scheduledAt, completedAt, kind, cycleKey, dueAt] of rows) {
      const vehicleId = kind && ownerId !== archivedId ? randomBytes(12).toString('hex') : ownerId;
      if (vehicleId !== ownerId) {
        await sql`insert into vehicles (id, registration_normalized, make, model, odometer, interval_days, interval_distance, created_at, updated_at)
          values (${vehicleId}, ${'TD ' + vehicleId.slice(-12).toUpperCase()}, 'Make', 'Model', 10, 30, 100, ${now}, ${now})`;
      }
      await sql`insert into "serviceRecords" (
        id, vehicle_id, description, status, version, created_at, updated_at, scheduled_at, completed_at, completed_odometer, kind, cycle_key, due_at
      ) values (
        ${recordId}, ${vehicleId}, ${description}, ${status}, ${1}, ${now}, ${now}, ${scheduledAt}, ${completedAt},
        ${completedAt ? 1 : null}, ${kind}, ${cycleKey}, ${dueAt}
      )`;
    }
    await sql`insert into assignments (id, service_record_id, technician_id, assigned_at) values
      (${id('d1')}, ${assignedOverdue}, ${techA}, ${now}),
      (${id('d2')}, ${dueSoonFuture}, ${techB}, ${now}),
      (${id('d3')}, ${bookedStart}, ${techA}, ${now}),
      (${id('d4')}, ${bookedBefore}, ${techA}, ${now}),
      (${id('d5')}, ${inServiceToday}, ${techA}, ${now}),
      (${id('d6')}, ${managerAssigned}, ${managerId}, ${now})`;
    await sql`insert into "alertDismissals" (id, actor_id, dismissed_at) values (${early[0].id}, ${managerId}, ${now})`;
    const login = async (userId) => {
      const response = await call('/api/v1/auth/login', {
        method: 'POST', headers: csrf, data: { email: `pg-today-${userId}@example.test`, password },
      });
      assert.equal(response.status, 200);
      return response.headers.get('set-cookie').split(';')[0];
    };
    const manager = await login(managerId);
    const technicianA = await login(techA);
    const technicianB = await login(techB);
    const idle = await login(idleId);
    assert.equal((await call('/api/v1/today')).status, 401);
    assert.equal((await call('/api/v1/today?page=1', { cookie: manager })).status, 400);
    const managerToday = await (await call('/api/v1/today', { cookie: manager })).json();
    assert.equal(managerToday.asOf, now.toISOString());
    assert.equal(managerToday.timezone, 'UTC');
    assert.equal(managerToday.limit, 5);
    assert.deepEqual(managerToday.windows.bookedToday, { start: dayStart, end: dayEnd });
    assert.deepEqual(managerToday.windows.dueSoon, { start: dayStart, end: dueSoonEnd });
    assert.equal(managerToday.categories.overdue.total, 8);
    assert.equal(managerToday.categories.overdue.items.length, 5);
    assert.equal(managerToday.categories.overdue.items[0].serviceRecordId, early[0].id);
    assert.equal(managerToday.categories.dueSoon.total, 2);
    assert.deepEqual(managerToday.categories.dueSoon.items.map((row) => row.serviceRecordId), [overlap, dueSoonFuture]);
    assert.deepEqual(managerToday.categories.bookedToday.items.map((row) => row.serviceRecordId), [bookedStart, inServiceToday]);
    assert.equal(managerToday.categories.unassigned.total, 11);
    assert.equal(managerToday.categories.unassigned.items.length, 5);
    const technicianToday = await (await call('/api/v1/today', { cookie: technicianA })).json();
    assert.equal(technicianToday.categories.unassigned, undefined);
    assert.deepEqual(technicianToday.categories.overdue.items.map((row) => row.serviceRecordId), [assignedOverdue]);
    assert.equal(technicianToday.categories.dueSoon.total, 0);
    assert.deepEqual(technicianToday.categories.bookedToday.items.map((row) => row.serviceRecordId), [bookedStart, inServiceToday]);
    const otherTechnician = await (await call('/api/v1/today', { cookie: technicianB })).json();
    assert.equal(otherTechnician.categories.overdue.total, 0);
    assert.deepEqual(otherTechnician.categories.dueSoon.items.map((row) => row.serviceRecordId), [dueSoonFuture]);
    assert.equal(otherTechnician.categories.bookedToday.total, 0);
    const empty = await (await call('/api/v1/today', { cookie: idle })).json();
    assert.deepEqual([empty.categories.overdue.total, empty.categories.dueSoon.total, empty.categories.bookedToday.total], [0, 0, 0]);
    assert.equal(empty.categories.unassigned, undefined);
    assert.equal((await call(`/api/v1/service-records/${assignedOverdue}`, { cookie: technicianA })).status, 200);
    assert.equal((await call(`/api/v1/service-records/${dueSoonFuture}`, { cookie: technicianA })).status, 404);
    assert.equal((await call(`/api/v1/service-records/${bookedStart}`, { cookie: technicianB })).status, 404);
  } finally {
    try {
      if (listener) await closeHttp(listener.server);
    } finally {
      await sql?.end();
      await accounts?.close();
      await insights?.close();
      await work?.close();
      await runtime?.close();
      const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await admin.connect();
      try {
        await admin.query(`DROP DATABASE IF EXISTS ${pg.escapeIdentifier(isolated.name)} WITH (FORCE)`);
      } finally {
        await admin.end();
      }
    }
  }
});
