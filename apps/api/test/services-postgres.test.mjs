import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { argon2id, hash } from 'argon2';
import { ObjectId } from 'mongodb';
import postgres from 'postgres';
import { createApp } from '../src/app.ts';
import { createPostgresAccounts } from '../src/auth/postgres.ts';
import { createAuthRuntime } from '../src/auth/runtime.ts';
import { closeHttp, listen } from '../src/http.ts';
import { createPostgresWork } from '../src/services/postgres.ts';
import { dueRetryLimit, withBoundedRetries } from '../src/services/postgres-lifecycle.ts';
import { createPostgresFleet } from '../src/vehicles/postgres.ts';

const origin = 'http://127.0.0.1:5173';

function loopbackDatabaseUrl(value) {
  if (!value) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'postgresql:' || url.protocol === 'postgres:') && url.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

test('PostgreSQL service records keep the MongoDB process store', { skip: loopbackDatabaseUrl(process.env.DATABASE_URL) ? false : 'loopback DATABASE_URL is not set' }, async () => {
  const suffix = randomBytes(4).toString('hex');
  const managerId = randomBytes(12).toString('hex');
  const technicianId = randomBytes(12).toString('hex');
  const otherId = randomBytes(12).toString('hex');
  const vehicleId = randomBytes(12).toString('hex');
  const managerEmail = `pg-work-${managerId}@example.test`;
  const technicianEmail = `pg-work-${technicianId}@example.test`;
  const otherEmail = `pg-work-${otherId}@example.test`;
  const password = 'Synthetic PostgreSQL service password';
  const passwordHash = await hash(password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
  const sql = postgres(process.env.DATABASE_URL, { max: 1 });
  const accounts = createPostgresAccounts(process.env.DATABASE_URL);
  const work = createPostgresWork(process.env.DATABASE_URL);
  const runtime = createAuthRuntime({
    APP_ORIGIN: origin, MONGODB_URI: 'mongodb://127.0.0.1:1', MONGODB_DATABASE: 'fleet_test', DATABASE_URL: process.env.DATABASE_URL,
  });
  const db = new Proxy({}, { get() { throw new Error('MongoDB service access'); } });
  const listener = await listen(createApp(undefined, { db, origin, secure: false, accounts, work }), '127.0.0.1', 0);
  const csrf = { 'X-Fleet-Request': '1', Origin: origin };
  const call = (path, { method = 'GET', cookie, data, headers = {} } = {}) => fetch(`http://127.0.0.1:${listener.port}${path}`, {
    method,
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: data ? JSON.stringify(data) : undefined,
  });
  const now = new Date();
  try {
    assert.equal(runtime?.deps.work, undefined);
    await sql`insert into users (id, email_normalized, password_hash, role) values
      (${managerId}, ${managerEmail}, ${passwordHash}, ${'manager'}),
      (${technicianId}, ${technicianEmail}, ${passwordHash}, ${'technician'}),
      (${otherId}, ${otherEmail}, ${passwordHash}, ${'technician'})`;
    await sql`insert into vehicles (
      id, registration_normalized, make, model, odometer, interval_days, interval_distance, archived_at, created_at, updated_at
    ) values (
      ${vehicleId}, ${`PG ${suffix.toUpperCase()}`}, ${'Make'}, ${'Model'}, ${10}, ${30}, ${100}, ${null}, ${now}, ${now}
    )`;
    const login = async (email) => {
      const response = await call('/api/v1/auth/login', { method: 'POST', headers: csrf, data: { email, password } });
      assert.equal(response.status, 200);
      return response.headers.get('set-cookie').split(';')[0];
    };
    const manager = await login(managerEmail);
    const technician = await login(technicianEmail);
    const create = (cookie, vehicle = vehicleId) => call('/api/v1/service-records', {
      method: 'POST', cookie, headers: csrf, data: { vehicleId: vehicle, description: 'Brake inspection' },
    });
    assert.equal((await create(technician)).status, 403);
    assert.equal((await call('/api/v1/service-records', { method: 'POST', cookie: manager, data: { vehicleId, description: 'Brake inspection' } })).status, 403);
    const createdResponse = await create(manager);
    const created = await createdResponse.json();
    assert.equal(createdResponse.status, 201);
    assert.match(created.id, /^[a-f0-9]{24}$/);
    assert.equal(created.vehicleId, vehicleId);
    assert.equal(created.status, 'due');
    const second = await (await create(manager)).json();
    const history = await (await call(`/api/v1/vehicles/${vehicleId}/service-records?limit=1`, { cookie: manager })).json();
    assert.deepEqual(history.items.map((item) => item.id), [second.id]);
    assert.equal(history.nextCursor, second.id);
    const next = await (await call(`/api/v1/vehicles/${vehicleId}/service-records?limit=1&after=${history.nextCursor}`, { cookie: manager })).json();
    assert.deepEqual(next.items.map((item) => item.id), [created.id]);
    assert.equal(next.nextCursor, null);

    const assign = (technician, record = created.id) => call(`/api/v1/service-records/${record}/assignments/${technician}`, {
      method: 'PUT', cookie: manager, headers: csrf,
    });
    assert.equal((await assign(managerId)).status, 404);
    assert.equal((await assign(technicianId)).status, 204);
    assert.equal((await assign(technicianId)).status, 204);
    const raced = await Promise.all([assign(otherId, second.id), assign(otherId, second.id)]);
    assert.deepEqual(raced.map((response) => response.status).sort(), [204, 204]);
    assert.equal((await sql`select count(*)::int as n from assignments where service_record_id = ${second.id} and technician_id = ${otherId}`)[0].n, 1);
    assert.equal((await call(`/api/v1/service-records/${created.id}`, { cookie: technician })).status, 200);
    assert.equal((await call(`/api/v1/service-records/${second.id}`, { cookie: technician })).status, 404);
    assert.equal((await call('/api/v1/service-records', { cookie: technician })).status, 200);
    const visible = await (await call('/api/v1/service-records', { cookie: technician })).json();
    assert.deepEqual(visible.items.map((item) => item.id), [created.id]);

    const before = await sql`select id, sequence, type from "serviceEvents" where service_record_id = ${created.id} order by sequence`;
    assert.equal(before[0].type, 'created');
    assert.equal((await call(`/api/v1/service-records/${created.id}/assignments/${technicianId}`, { method: 'DELETE', cookie: manager, headers: csrf })).status, 204);
    const after = await sql`select id, sequence, type from "serviceEvents" where service_record_id = ${created.id} order by sequence`;
    assert.equal(after[0].id, before[0].id);
    assert.equal(after[0].type, 'created');
    assert.equal(after.at(-1).type, 'technicianUnassigned');
    assert.equal((await sql`select count(*)::int as n from assignments where service_record_id = ${created.id}`)[0].n, 0);

    await assign(technicianId);
    const noted = await call(`/api/v1/service-records/${created.id}/notes`, {
      method: 'POST', cookie: technician, headers: csrf, data: { text: 'Checked pads' },
    });
    assert.equal(noted.status, 201);
    const timeline = await (await call(`/api/v1/service-records/${created.id}/timeline?limit=1`, { cookie: manager })).json();
    assert.equal(timeline.items[0].type, 'created');
    assert.equal(timeline.items[0].sequence, 1);
    assert.equal(timeline.nextCursor, 1);
    const edited = await call(`/api/v1/service-records/${created.id}`, {
      method: 'PATCH', cookie: technician, headers: csrf, data: { description: 'Checked pads and fluid' },
    });
    assert.equal(edited.status, 200);
    assert.equal((await edited.json()).description, 'Checked pads and fluid');
    const eventCount = (await sql`select count(*)::int as n from "serviceEvents" where service_record_id = ${created.id}`)[0].n;
    assert.equal(eventCount, after.length + 2);

    await assert.rejects(work.createManualRecord({
      recordId: new ObjectId(), vehicleId: new ObjectId(vehicleId), description: 'Rollback', actorId: new ObjectId(), at: new Date(),
    }));
    assert.equal((await sql`select count(*)::int as n from "serviceRecords" where description = 'Rollback'`)[0].n, 0);
    const booked = await call(`/api/v1/service-records/${created.id}/book`, {
      method: 'POST', cookie: manager, headers: csrf, data: { scheduledAt: '2026-12-11T12:00:00.000Z', technicianId },
    });
    assert.equal(booked.status, 200);
    assert.equal((await booked.json()).status, 'booked');
  } finally {
    await closeHttp(listener.server);
    await sql`delete from "serviceEvents" where service_record_id in (select id from "serviceRecords" where vehicle_id = ${vehicleId})`;
    await sql`delete from assignments where service_record_id in (select id from "serviceRecords" where vehicle_id = ${vehicleId})`;
    await sql`delete from "serviceRecords" where vehicle_id = ${vehicleId}`;
    await sql`delete from vehicles where id = ${vehicleId}`;
    await sql`delete from sessions where user_id in (${managerId}, ${technicianId}, ${otherId})`;
    await sql`delete from users where id in (${managerId}, ${technicianId}, ${otherId})`;
    await sql.end();
    await accounts.close();
    await work.close();
    await runtime?.close();
  }
});

test('lifecycle retries stop after three conflicts', async () => {
  let attempts = 0;
  const conflict = Object.assign(new Error('serialize'), {
    meta: { driverAdapterError: { cause: { originalCode: '40001' } } },
  });
  await assert.rejects(withBoundedRetries(async () => {
    attempts += 1;
    throw conflict;
  }));
  assert.equal(attempts, dueRetryLimit + 1);
  attempts = 0;
  const value = await withBoundedRetries(async () => {
    attempts += 1;
    if (attempts < 3) throw Object.assign(new Error('cycle'), {
      meta: { driverAdapterError: { cause: { constraint: { index: 'serviceRecords_vehicle_cycle_unique' } } } },
    });
    return 'ready';
  });
  assert.equal(value, 'ready');
  assert.equal(attempts, 3);
  await assert.rejects(withBoundedRetries(async () => {
    throw new Error('not a transaction conflict');
  }));
});

test('PostgreSQL booking, completion, and due cycles stay off the MongoDB path', { skip: loopbackDatabaseUrl(process.env.DATABASE_URL) ? false : 'loopback DATABASE_URL is not set' }, async () => {
  const suffix = randomBytes(4).toString('hex');
  const managerId = randomBytes(12).toString('hex');
  const technicianId = randomBytes(12).toString('hex');
  const otherId = randomBytes(12).toString('hex');
  const vehicleId = randomBytes(12).toString('hex');
  const dueId = randomBytes(12).toString('hex');
  const mileageId = randomBytes(12).toString('hex');
  const password = 'Synthetic PostgreSQL lifecycle password';
  const passwordHash = await hash(password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
  const sql = postgres(process.env.DATABASE_URL, { max: 1 });
  const accounts = createPostgresAccounts(process.env.DATABASE_URL);
  const work = createPostgresWork(process.env.DATABASE_URL);
  const fleet = createPostgresFleet(process.env.DATABASE_URL);
  const runtime = createAuthRuntime({
    APP_ORIGIN: origin, MONGODB_URI: 'mongodb://127.0.0.1:1', MONGODB_DATABASE: 'fleet_test', DATABASE_URL: process.env.DATABASE_URL,
  });
  const db = new Proxy({}, { get() { throw new Error('MongoDB lifecycle access'); } });
  const listener = await listen(createApp(undefined, { db, origin, secure: false, accounts, work }), '127.0.0.1', 0);
  const csrf = { 'X-Fleet-Request': '1', Origin: origin };
  const call = (path, { method = 'GET', cookie, data, headers = {} } = {}) => fetch(`http://127.0.0.1:${listener.port}${path}`, {
    method,
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: data ? JSON.stringify(data) : undefined,
  });
  const now = new Date();
  const overdue = new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000);
  try {
    assert.equal(runtime?.deps.work, undefined);
    await sql`insert into users (id, email_normalized, password_hash, role) values
      (${managerId}, ${`pg-life-${managerId}@example.test`}, ${passwordHash}, ${'manager'}),
      (${technicianId}, ${`pg-life-${technicianId}@example.test`}, ${passwordHash}, ${'technician'}),
      (${otherId}, ${`pg-life-${otherId}@example.test`}, ${passwordHash}, ${'technician'})`;
    const registration = suffix.toUpperCase();
    await sql`insert into vehicles (
      id, registration_normalized, make, model, odometer, interval_days, interval_distance, archived_at, created_at, updated_at
    ) values
      (${vehicleId}, ${`PG ${registration} L`}, ${'Make'}, ${'Model'}, ${10}, ${36500}, ${100000}, ${null}, ${now}, ${now}),
      (${dueId}, ${`PG ${registration} D`}, ${'Make'}, ${'Model'}, ${1}, ${1}, ${100000}, ${null}, ${overdue}, ${overdue}),
      (${mileageId}, ${`PG ${registration} M`}, ${'Make'}, ${'Model'}, ${0}, ${36500}, ${5}, ${null}, ${now}, ${now})`;
    const login = async (email) => {
      const response = await call('/api/v1/auth/login', { method: 'POST', headers: csrf, data: { email, password } });
      assert.equal(response.status, 200);
      return response.headers.get('set-cookie').split(';')[0];
    };
    const manager = await login(`pg-life-${managerId}@example.test`);
    const technician = await login(`pg-life-${technicianId}@example.test`);
    const other = await login(`pg-life-${otherId}@example.test`);
    const created = await (await call('/api/v1/service-records', {
      method: 'POST', cookie: manager, headers: csrf, data: { vehicleId, description: 'Lifecycle inspection' },
    })).json();
    const booked = await call(`/api/v1/service-records/${created.id}/book`, {
      method: 'POST', cookie: manager, headers: csrf, data: { scheduledAt: '2026-12-12T12:00:00.000Z', technicianId },
    });
    assert.equal(booked.status, 200);
    assert.equal((await booked.json()).status, 'booked');
    assert.equal((await sql`select count(*)::int as n from assignments where service_record_id = ${created.id} and technician_id = ${technicianId}`)[0].n, 1);
    const again = await call(`/api/v1/service-records/${created.id}/book`, {
      method: 'POST', cookie: manager, headers: csrf, data: { scheduledAt: '2026-12-13T12:00:00.000Z', technicianId },
    });
    assert.equal(again.status, 409);
    assert.equal((await again.json()).code, 'BOOKING_STATE_CONFLICT');
    assert.equal((await call(`/api/v1/service-records/${created.id}/start`, { method: 'POST', cookie: other, headers: csrf })).status, 404);
    const started = await call(`/api/v1/service-records/${created.id}/start`, { method: 'POST', cookie: technician, headers: csrf });
    assert.equal(started.status, 200);
    assert.equal((await started.json()).status, 'in_service');
    const future = await call(`/api/v1/service-records/${created.id}/complete`, {
      method: 'POST', cookie: technician, headers: csrf, data: { completedAt: '2999-01-01T00:00:00.000Z', completedOdometer: 12 },
    });
    assert.equal(future.status, 400);
    assert.equal((await future.json()).code, 'COMPLETION_IN_FUTURE');
    const completedAt = new Date(Date.now() - 60_000).toISOString();
    const completed = await call(`/api/v1/service-records/${created.id}/complete`, {
      method: 'POST', cookie: technician, headers: csrf, data: { completedAt, completedOdometer: 25 },
    });
    assert.equal(completed.status, 200);
    assert.equal((await completed.json()).status, 'completed');
    const [vehicle] = await sql`select odometer, baseline_odometer, baseline_service_record_id, baseline_at, updated_at from vehicles where id = ${vehicleId}`;
    assert.equal(vehicle.odometer.toString(), '25');
    assert.equal(vehicle.baseline_odometer.toString(), '25');
    assert.equal(vehicle.baseline_service_record_id, created.id);
    assert.equal(vehicle.baseline_at.toISOString(), completedAt);
    const [reading] = await sql`select value, source, recorded_at, effective_at from "odometerReadings" where vehicle_id = ${vehicleId} and source = 'service_completion'`;
    assert.equal(reading.value.toString(), '25');
    assert.equal(reading.recorded_at.toISOString(), vehicle.updated_at.toISOString());
    assert.equal(reading.effective_at.toISOString(), completedAt);
    const events = await sql`select type, sequence from "serviceEvents" where service_record_id = ${created.id} order by sequence`;
    assert.deepEqual(events.map((event) => event.type), ['created', 'technicianAssigned', 'statusChanged', 'statusChanged', 'statusChanged']);

    const lower = await (await call('/api/v1/service-records', {
      method: 'POST', cookie: manager, headers: csrf, data: { vehicleId, description: 'Lower completion' },
    })).json();
    assert.equal((await call(`/api/v1/service-records/${lower.id}/book`, {
      method: 'POST', cookie: manager, headers: csrf, data: { scheduledAt: '2026-12-14T12:00:00.000Z', technicianId },
    })).status, 200);
    assert.equal((await call(`/api/v1/service-records/${lower.id}/start`, { method: 'POST', cookie: technician, headers: csrf })).status, 200);
    const regression = await call(`/api/v1/service-records/${lower.id}/complete`, {
      method: 'POST', cookie: technician, headers: csrf, data: { completedAt: new Date(Date.now() - 30_000).toISOString(), completedOdometer: 20 },
    });
    assert.equal(regression.status, 409);
    assert.equal((await regression.json()).code, 'COMPLETION_ODOMETER_REGRESSION');
    assert.equal((await sql`select odometer from vehicles where id = ${vehicleId}`)[0].odometer.toString(), '25');
    const earlier = await call(`/api/v1/service-records/${lower.id}/complete`, {
      method: 'POST', cookie: technician, headers: csrf, data: { completedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(), completedOdometer: 30 },
    });
    assert.equal(earlier.status, 409);
    assert.equal((await earlier.json()).code, 'COMPLETION_DATE_REGRESSION');

    const raced = await Promise.all([work.reconcileDue(new ObjectId(dueId), now), work.reconcileDue(new ObjectId(dueId), now)]);
    assert.equal(raced.filter(Boolean).length, 1);
    assert.equal(await work.reconcileDue(new ObjectId(dueId), now), false);
    const increased = await fleet.applyOdometer({
      actorId: new ObjectId(managerId), reading: 10, vehicleId: new ObjectId(mileageId), metadata: {},
    });
    assert.equal(increased.kind, 'increased');
    const dueRows = await sql`select cycle_key, status from "serviceRecords" where vehicle_id in (${dueId}, ${mileageId}) and kind = 'preventive' order by vehicle_id, cycle_key`;
    assert.equal(dueRows.length, 2);
    assert.equal(dueRows.find((row) => row.cycle_key === 'initial').status, 'due');
    assert.equal((await sql`select count(*)::int as n from "serviceEvents" where type = 'created' and actor_id is null and service_record_id in (select id from "serviceRecords" where vehicle_id = ${dueId})`)[0].n, 1);
  } finally {
    try {
      await closeHttp(listener.server);
      await sql`update vehicles set baseline_service_record_id = null where id in (${vehicleId}, ${dueId}, ${mileageId})`;
      await sql`delete from "odometerReadings" where vehicle_id in (${vehicleId}, ${dueId}, ${mileageId})`;
      await sql`delete from "serviceEvents" where service_record_id in (select id from "serviceRecords" where vehicle_id in (${vehicleId}, ${dueId}, ${mileageId}))`;
      await sql`delete from assignments where service_record_id in (select id from "serviceRecords" where vehicle_id in (${vehicleId}, ${dueId}, ${mileageId}))`;
      await sql`delete from "serviceRecords" where vehicle_id in (${vehicleId}, ${dueId}, ${mileageId})`;
      await sql`delete from vehicles where id in (${vehicleId}, ${dueId}, ${mileageId})`;
      await sql`delete from sessions where user_id in (${managerId}, ${technicianId}, ${otherId})`;
      await sql`delete from users where id in (${managerId}, ${technicianId}, ${otherId})`;
    } finally {
      await sql.end();
      await accounts.close();
      await work.close();
      await fleet.close();
      await runtime?.close();
    }
  }
});
