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
import { newVehicle } from '../src/vehicles/model.ts';
import { createPostgresFleet } from '../src/vehicles/postgres.ts';

const origin = 'http://127.0.0.1:5173';
const base = '/api/v1/vehicles';

function loopbackDatabaseUrl(value) {
  if (!value) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'postgresql:' || url.protocol === 'postgres:') && url.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

test('PostgreSQL vehicles keep the MongoDB process store', { skip: loopbackDatabaseUrl(process.env.DATABASE_URL) ? false : 'loopback DATABASE_URL is not set' }, async () => {
  const suffix = randomBytes(4).toString('hex').toUpperCase();
  const managerId = randomBytes(12).toString('hex');
  const technicianId = randomBytes(12).toString('hex');
  const managerEmail = `pg-fleet-${managerId}@example.test`;
  const technicianEmail = `pg-fleet-${technicianId}@example.test`;
  const password = 'Synthetic PostgreSQL vehicle password';
  const passwordHash = await hash(password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
  const sql = postgres(process.env.DATABASE_URL, { max: 1 });
  const accounts = createPostgresAccounts(process.env.DATABASE_URL);
  const fleet = createPostgresFleet(process.env.DATABASE_URL);
  const runtime = createAuthRuntime({
    APP_ORIGIN: origin,
    MONGODB_URI: 'mongodb://127.0.0.1:1',
    MONGODB_DATABASE: 'fleet_test',
    DATABASE_URL: process.env.DATABASE_URL,
  });
  const db = new Proxy({}, { get() { throw new Error('MongoDB vehicle access'); } });
  const app = createApp(undefined, { db, origin, secure: false, accounts, fleet });
  const listener = await listen(app, '127.0.0.1', 0);
  const call = (path, { method = 'GET', cookie, data, headers = {} } = {}) => fetch(`http://127.0.0.1:${listener.port}${path}`, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(data ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: data ? JSON.stringify(data) : undefined,
  });
  const csrf = { 'X-Fleet-Request': '1', Origin: origin };
  const example = {
    registration: `pg ${suffix} a`, make: 'Make', model: 'Model', odometer: 10, intervalDays: 30, intervalDistance: 100,
  };
  try {
    assert.equal(runtime?.deps.fleet, undefined);
    assert.equal(runtime?.deps.accounts, undefined);
    await sql`insert into users (id, email_normalized, password_hash, role) values (${managerId}, ${managerEmail}, ${passwordHash}, ${'manager'}), (${technicianId}, ${technicianEmail}, ${passwordHash}, ${'technician'})`;
    const login = async (email) => {
      const response = await call('/api/v1/auth/login', { method: 'POST', headers: csrf, data: { email, password } });
      assert.equal(response.status, 200);
      return response.headers.get('set-cookie').split(';')[0];
    };
    const manager = await login(managerEmail);
    const technician = await login(technicianEmail);
    assert.equal((await call(base, { cookie: technician })).status, 403);
    assert.equal((await call(base, { method: 'POST', cookie: manager, data: example })).status, 403);

    const createdResponse = await call(base, { method: 'POST', cookie: manager, headers: csrf, data: example });
    const created = await createdResponse.json();
    assert.equal(createdResponse.status, 201);
    assert.match(created.id, /^[a-f0-9]{24}$/);
    assert.equal(createdResponse.headers.get('location'), `${base}/${created.id}`);
    assert.equal(created.registration, `PG ${suffix} A`);
    assert.equal(created.odometer, 10);
    assert.equal(created.archivedAt, null);
    const [initial] = await sql`select value, actor_id, recorded_at, effective_at, source from "odometerReadings" where vehicle_id = ${created.id}`;
    assert.equal(initial.source, 'initial');
    assert.equal(initial.actor_id, managerId);
    assert.equal(initial.value.toString(), '10');
    assert.equal(initial.recorded_at.toISOString(), created.createdAt);
    assert.equal(initial.effective_at.toISOString(), created.createdAt);

    const missingActor = new ObjectId();
    await assert.rejects(fleet.createVehicle(newVehicle({ ...example, registration: `PG ${suffix} ROLL` }), missingActor));
    assert.equal((await sql`select count(*)::int as n from vehicles where registration_normalized = ${`PG ${suffix} ROLL`}`)[0].n, 0);

    const conflict = await call(base, { method: 'POST', cookie: manager, headers: csrf, data: { ...example, registration: `PG ${suffix} a` } });
    assert.equal(conflict.status, 409);
    const racers = await Promise.all([`PG ${suffix} R`, `pg   ${suffix}   r`].map((registration) => call(base, {
      method: 'POST', cookie: manager, headers: csrf, data: { ...example, registration, odometer: 1 },
    })));
    assert.deepEqual(racers.map((response) => response.status).sort(), [201, 409]);

    const equal = await call(`${base}/${created.id}`, { method: 'PATCH', cookie: manager, headers: csrf, data: { odometer: 10 } });
    assert.equal((await equal.json()).updatedAt, created.updatedAt);
    assert.equal((await sql`select count(*)::int as n from "odometerReadings" where vehicle_id = ${created.id}`)[0].n, 1);
    const regression = await call(`${base}/${created.id}`, { method: 'PATCH', cookie: manager, headers: csrf, data: { odometer: 7, make: 'Must not apply' } });
    assert.equal(regression.status, 409);
    assert.equal((await sql`select make from vehicles where id = ${created.id}`)[0].make, 'Make');

    const raised = await call(`${base}/${created.id}`, { method: 'PATCH', cookie: manager, headers: csrf, data: { odometer: 40, model: 'Raised' } });
    const high = await raised.json();
    assert.equal(high.odometer, 40);
    assert.equal(high.model, 'Raised');
    const [manual] = await sql`select value, recorded_at, effective_at from "odometerReadings" where vehicle_id = ${created.id} and source = 'manual'`;
    assert.equal(manual.value.toString(), '40');
    assert.equal(manual.recorded_at.toISOString(), high.updatedAt);
    assert.equal(manual.effective_at.toISOString(), high.updatedAt);
    await assert.rejects(fleet.applyOdometer({
      vehicleId: new ObjectId(created.id), actorId: missingActor, reading: 41, metadata: {},
    }));
    assert.equal((await sql`select odometer::text as value from vehicles where id = ${created.id}`)[0].value, '40');
    assert.equal((await sql`select count(*)::int as n from "odometerReadings" where vehicle_id = ${created.id} and source = 'manual'`)[0].n, 1);

    const raceResponse = await call(base, { method: 'POST', cookie: manager, headers: csrf, data: { ...example, registration: `PG ${suffix} RACE`, odometer: 10 } });
    const raceId = (await raceResponse.json()).id;
    const races = await Promise.all([40, 25, 40].map((odometer) => call(`${base}/${raceId}`, {
      method: 'PATCH', cookie: manager, headers: csrf, data: { odometer },
    })));
    assert.ok(races.map((response) => response.status).includes(200));
    assert.ok(races.every((response) => response.status === 200 || response.status === 409));
    assert.equal((await (await call(`${base}/${raceId}`, { cookie: manager })).json()).odometer, 40);
    const committed = (await sql`select value from "odometerReadings" where vehicle_id = ${raceId} and source = 'manual' order by value`)
      .map((row) => Number(row.value));
    assert.deepEqual(committed, [...new Set(committed)].sort((left, right) => left - right));
    assert.equal(committed.at(-1), 40);

    const archived = await (await call(`${base}/${created.id}/archive`, { method: 'POST', cookie: manager, headers: csrf })).json();
    assert.equal(archived.archivedAt, archived.updatedAt);
    assert.deepEqual(await (await call(`${base}/${created.id}/archive`, { method: 'POST', cookie: manager, headers: csrf })).json(), archived);
    assert.ok(!(await (await call(base, { cookie: manager })).json()).items.some((item) => item.id === created.id));
    assert.ok((await (await call(`${base}?includeArchived=true`, { cookie: manager })).json()).items.some((item) => item.id === created.id));
    assert.equal((await call(base, { method: 'POST', cookie: manager, headers: csrf, data: example })).status, 409);
    const restored = await (await call(`${base}/${created.id}/restore`, { method: 'POST', cookie: manager, headers: csrf })).json();
    assert.equal(restored.archivedAt, null);
    assert.deepEqual(await (await call(`${base}/${created.id}/restore`, { method: 'POST', cookie: manager, headers: csrf })).json(), restored);

    const ids = (await sql`select id from vehicles where registration_normalized like ${`PG ${suffix}%`} and archived_at is null order by id`).map((row) => row.id);
    const first = await (await call(`${base}?limit=1`, { cookie: manager })).json();
    assert.equal(first.items.length, 1);
    assert.equal(first.nextCursor, first.items[0].id);
    assert.equal(first.items[0].id, ids[0]);
    const next = await (await call(`${base}?limit=2&after=${first.nextCursor}`, { cookie: manager })).json();
    assert.deepEqual(next.items.map((item) => item.id), ids.slice(1, 3));
  } finally {
    await closeHttp(listener.server);
    await sql`delete from "odometerReadings" where vehicle_id in (select id from vehicles where registration_normalized like ${`PG ${suffix}%`})`;
    await sql`delete from vehicles where registration_normalized like ${`PG ${suffix}%`}`;
    await sql`delete from sessions where user_id in (${managerId}, ${technicianId})`;
    await sql`delete from users where id in (${managerId}, ${technicianId})`;
    await sql.end();
    await accounts.close();
    await fleet.close();
    await runtime?.close();
  }
});
