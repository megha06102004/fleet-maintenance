import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { argon2id, hash } from 'argon2';
import pg from 'pg';
import postgres from 'postgres';
import { createPostgresWork } from '../src/services/postgres.ts';
import { createApp } from '../src/app.ts';
import { createPostgresAccounts } from '../src/auth/postgres.ts';
import { createAuthRuntime } from '../src/auth/runtime.ts';
import { createRehearsalDatabase, migrateRehearsal } from '../src/db/postgres-rehearse.ts';
import { closeHttp, listen } from '../src/http.ts';
import { createPostgresInsights } from '../src/insights/postgres.ts';

const origin = 'http://127.0.0.1:5173';
const now = new Date('2025-01-06T12:00:00.000Z');
const weeks = ['2024-11-18', '2024-11-25', '2024-12-02', '2024-12-09', '2024-12-16', '2024-12-23', '2024-12-30', '2025-01-06'];

function loopbackDatabaseUrl(value) {
  if (!value) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'postgresql:' || url.protocol === 'postgres:') && url.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

test('PostgreSQL search, export, alerts, and dashboard stay off the MongoDB path', { skip: loopbackDatabaseUrl(process.env.DATABASE_URL) ? false : 'loopback DATABASE_URL is not set' }, async () => {
  const suffix = randomBytes(4).toString('hex');
  const registration = suffix.toUpperCase();
  const managerId = randomBytes(12).toString('hex');
  const technicianId = randomBytes(12).toString('hex');
  const idleId = randomBytes(12).toString('hex');
  const activeId = randomBytes(12).toString('hex');
  const otherId = randomBytes(12).toString('hex');
  const archivedId = randomBytes(12).toString('hex');
  const password = 'Synthetic PostgreSQL insight password';
  const passwordHash = await hash(password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
  const isolated = await createRehearsalDatabase(process.env.DATABASE_URL);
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
  const db = new Proxy({}, { get() { throw new Error('MongoDB insight access'); } });
  listener = await listen(createApp(undefined, {
    db, origin, secure: false, accounts, insights, work, overdue: { graceDays: 7, now: () => now },
  }), '127.0.0.1', 0);
  const csrf = { 'X-Fleet-Request': '1', Origin: origin };
  const call = (path, { method = 'GET', cookie, data, headers = {} } = {}) => fetch(`http://127.0.0.1:${listener.port}${path}`, {
    method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: data ? JSON.stringify(data) : undefined,
  });
  const overdueId = randomBytes(12).toString('hex');
  const boundaryId = randomBytes(12).toString('hex');
  const plainDueId = randomBytes(12).toString('hex');
  const serviceId = randomBytes(12).toString('hex');
  const archivedDueId = randomBytes(12).toString('hex');
  const literalId = randomBytes(12).toString('hex');
  const wildId = randomBytes(12).toString('hex');
  const scheduledId = randomBytes(12).toString('hex');
  const unscheduledId = randomBytes(12).toString('hex');
  const earlyId = randomBytes(12).toString('hex');
  const weekId = randomBytes(12).toString('hex');
  const currentId = randomBytes(12).toString('hex');
  const futureId = randomBytes(12).toString('hex');
  const bookedId = randomBytes(12).toString('hex');
  const formulaId = randomBytes(12).toString('hex');
  const records = [overdueId, boundaryId, plainDueId, serviceId, archivedDueId, literalId, wildId, scheduledId, unscheduledId, earlyId, weekId, currentId, futureId, bookedId, formulaId];
    assert.equal(runtime?.deps.insights, undefined);
    await sql`insert into users (id, email_normalized, password_hash, role) values
      (${managerId}, ${`pg-read-${managerId}@example.test`}, ${passwordHash}, ${'manager'}),
      (${technicianId}, ${`pg-read-${technicianId}@example.test`}, ${passwordHash}, ${'technician'}),
      (${idleId}, ${`pg-read-${idleId}@example.test`}, ${passwordHash}, ${'technician'})`;
    await sql`insert into vehicles (
      id, registration_normalized, make, model, odometer, interval_days, interval_distance, archived_at, created_at, updated_at
    ) values
      (${activeId}, ${`PG ${registration} A`}, ${'Make'}, ${'Model'}, ${10}, ${30}, ${100}, ${null}, ${now}, ${now}),
      (${otherId}, ${`PG ${registration} B`}, ${'Make'}, ${'Model'}, ${10}, ${30}, ${100}, ${null}, ${now}, ${now}),
      (${archivedId}, ${`PG ${registration} Z`}, ${'Make'}, ${'Model'}, ${10}, ${30}, ${100}, ${now}, ${now}, ${now})`;
    const at = now;
    await sql`insert into "serviceRecords" (
      id, vehicle_id, description, status, version, created_at, updated_at, scheduled_at, completed_at, completed_odometer, kind, cycle_key, due_at
    ) values
      (${overdueId}, ${activeId}, ${'Overdue pads'}, ${'due'}, ${1}, ${at}, ${at}, ${null}, ${null}, ${null}, ${'preventive'}, ${'initial'}, ${new Date('2024-12-30T11:59:59.999Z')}),
      (${boundaryId}, ${otherId}, ${'Boundary pads'}, ${'due'}, ${1}, ${at}, ${at}, ${null}, ${null}, ${null}, ${'preventive'}, ${'initial'}, ${new Date('2024-12-30T12:00:00.000Z')}),
      (${plainDueId}, ${activeId}, ${'Plain due'}, ${'due'}, ${1}, ${at}, ${at}, ${null}, ${null}, ${null}, ${null}, ${null}, ${null}),
      (${serviceId}, ${activeId}, ${'In the bay'}, ${'in_service'}, ${1}, ${at}, ${at}, ${null}, ${null}, ${null}, ${null}, ${null}, ${null}),
      (${archivedDueId}, ${archivedId}, ${'Archived due'}, ${'due'}, ${1}, ${at}, ${at}, ${null}, ${null}, ${null}, ${null}, ${null}, ${null}),
      (${literalId}, ${activeId}, ${'Brake 100%_pad'}, ${'due'}, ${1}, ${at}, ${at}, ${null}, ${null}, ${null}, ${null}, ${null}, ${null}),
      (${wildId}, ${otherId}, ${'Brake 100XXpad'}, ${'due'}, ${1}, ${at}, ${at}, ${null}, ${null}, ${null}, ${null}, ${null}, ${null}),
      (${scheduledId}, ${activeId}, ${'Scheduled'}, ${'booked'}, ${1}, ${at}, ${at}, ${new Date('2025-02-01T00:00:00.000Z')}, ${null}, ${null}, ${null}, ${null}, ${null}),
      (${unscheduledId}, ${activeId}, ${'Unscheduled'}, ${'booked'}, ${1}, ${at}, ${at}, ${null}, ${null}, ${null}, ${null}, ${null}, ${null}),
      (${earlyId}, ${activeId}, ${'Too early'}, ${'completed'}, ${1}, ${at}, ${at}, ${null}, ${new Date('2024-11-17T23:59:59.999Z')}, ${1}, ${null}, ${null}, ${null}),
      (${weekId}, ${activeId}, ${'Week start'}, ${'completed'}, ${1}, ${at}, ${at}, ${null}, ${new Date('2024-11-18T00:00:00.000Z')}, ${1}, ${null}, ${null}, ${null}),
      (${currentId}, ${activeId}, ${'Current week'}, ${'completed'}, ${1}, ${at}, ${at}, ${null}, ${new Date('2025-01-06T00:00:00.000Z')}, ${1}, ${null}, ${null}, ${null}),
      (${futureId}, ${activeId}, ${'After clock'}, ${'completed'}, ${1}, ${at}, ${at}, ${null}, ${new Date('2025-01-06T12:00:00.001Z')}, ${1}, ${null}, ${null}, ${null}),
      (${bookedId}, ${activeId}, ${'Booked completion'}, ${'booked'}, ${1}, ${at}, ${at}, ${null}, ${now}, ${1}, ${null}, ${null}, ${null}),
      (${formulaId}, ${activeId}, ${'=cmd'}, ${'due'}, ${1}, ${at}, ${at}, ${null}, ${null}, ${null}, ${null}, ${null}, ${null})`;
    await sql`insert into assignments (id, service_record_id, technician_id, assigned_at) values
      (${randomBytes(12).toString('hex')}, ${literalId}, ${technicianId}, ${at}),
      (${randomBytes(12).toString('hex')}, ${overdueId}, ${technicianId}, ${at})`;
    const login = async (id) => {
      const response = await call('/api/v1/auth/login', {
        method: 'POST', headers: csrf, data: { email: `pg-read-${id}@example.test`, password },
      });
      assert.equal(response.status, 200);
      return response.headers.get('set-cookie').split(';')[0];
    };
    const manager = await login(managerId);
    const technician = await login(technicianId);
    assert.equal((await call('/api/v1/service-records/export.csv', { cookie: technician })).status, 403);
    assert.equal((await call('/api/v1/dashboard', { cookie: technician })).status, 403);
    assert.equal((await call('/api/v1/alerts/overdue', { cookie: technician })).status, 403);

    const searched = await (await call(`/api/v1/service-records?q=${encodeURIComponent('100%_p')}&limit=10`, { cookie: manager })).json();
    assert.deepEqual(searched.items.map((item) => item.id), [literalId]);
    assert.equal(searched.total, 1);
    const assigned = await (await call('/api/v1/service-records?q=Brake&limit=10', { cookie: technician })).json();
    assert.deepEqual(assigned.items.map((item) => item.id), [literalId]);
    const missingVehicle = randomBytes(12).toString('hex');
    assert.equal((await (await call(`/api/v1/service-records?vehicleId=${missingVehicle}`, { cookie: manager })).json()).total, 0);
    const schedule = async (direction) => (await (await call(`/api/v1/service-records?q=scheduled&sort=scheduledAt&direction=${direction}&limit=10`, { cookie: manager })).json()).items.map((item) => item.id);
    assert.deepEqual(await schedule('asc'), [scheduledId, unscheduledId]);
    assert.deepEqual(await schedule('desc'), [scheduledId, unscheduledId]);

    const csv = await call('/api/v1/service-records/export.csv', { cookie: manager });
    assert.equal(csv.status, 200);
    assert.equal(csv.headers.get('content-type'), 'text/csv; charset=utf-8');
    const lines = (await csv.text()).split('\r\n').filter(Boolean);
    assert.equal(lines[0], 'serviceRecordId,vehicleId,registration,description,status,createdAt,updatedAt,scheduledAt,completedAt,dueAt');
    assert.deepEqual(lines.slice(1).map((line) => line.split(',')[0]), [...records].sort());
    assert.match(lines.find((line) => line.startsWith(formulaId)), new RegExp(`^${formulaId},${activeId},"PG ${registration} A","'=cmd",due,`));

    const alerts = await (await call('/api/v1/alerts/overdue?limit=1', { cookie: manager })).json();
    assert.equal(alerts.total, 1);
    assert.equal(alerts.items[0].serviceRecordId, overdueId);
    assert.equal(alerts.items[0].registration, `PG ${registration} A`);
    assert.equal(alerts.items[0].overdueAt, '2025-01-06T11:59:59.999Z');
    const firstDismiss = await call(`/api/v1/alerts/overdue/${overdueId}/dismiss`, { method: 'POST', cookie: manager, headers: csrf });
    const secondDismiss = await call(`/api/v1/alerts/overdue/${overdueId}/dismiss`, { method: 'POST', cookie: manager, headers: csrf });
    assert.equal(firstDismiss.status, 204);
    assert.equal(secondDismiss.status, 204);
    assert.equal((await (await call('/api/v1/alerts/overdue', { cookie: manager })).json()).total, 0);
    const [dismissal] = await sql`select actor_id, dismissed_at from "alertDismissals" where id = ${overdueId}`;
    assert.equal(dismissal.actor_id, managerId);
    assert.equal(dismissal.dismissed_at.toISOString(), now.toISOString());
    assert.equal((await sql`select version from "serviceRecords" where id = ${overdueId}`)[0].version, 1);
    assert.equal((await sql`select count(*)::int as n from "serviceEvents" where service_record_id = ${overdueId}`)[0].n, 0);
    assert.equal((await call(`/api/v1/alerts/overdue/${archivedDueId}/dismiss`, { method: 'POST', cookie: manager, headers: csrf })).status, 404);

    const report = await (await call('/api/v1/dashboard?limit=1', { cookie: manager })).json();
    assert.equal(report.asOf, now.toISOString());
    assert.deepEqual(report.headline, { vehiclesDue: 2, vehiclesInService: 1, vehiclesOverdue: 1, servicesCompletedThisWeek: 1 });
    assert.equal(report.byStatus.due, 7);
    assert.equal(report.byStatus.in_service, 1);
    assert.equal(report.byStatus.completed, 4);
    assert.equal(report.byTechnician.total, 2);
    assert.deepEqual(report.byTechnician.items, [{ id: technicianId, email: `pg-read-${technicianId}@example.test`, count: 2 }]);
    assert.deepEqual(report.completionsByWeek.map((bucket) => bucket.weekStart), weeks.map((day) => `${day}T00:00:00.000Z`));
    assert.equal(report.completionsByWeek[0].completed, 1);
    assert.equal(report.completionsByWeek.at(-1).completed, 1);
    const page = await (await call('/api/v1/dashboard?page=2&limit=1', { cookie: manager })).json();
    assert.deepEqual(page.byTechnician.items, [{ id: idleId, email: `pg-read-${idleId}@example.test`, count: 0 }]);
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
