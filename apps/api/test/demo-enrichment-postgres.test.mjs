import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { verify } from 'argon2';
import { ObjectId } from 'mongodb';
import pg from 'pg';
import { createRehearsalDatabase, migrateRehearsal } from '../src/db/postgres-rehearse.ts';
import { enrichPostgresDemo, seedPostgresDemo } from '../src/db/postgres-seed.ts';
import { demoManagerEmail, demoTechnicianEmail, SeedRefusal } from '../src/db/seed-demo.ts';
import { createPostgresInsights } from '../src/insights/postgres.ts';

test('demo enrichment is atomic and repeatable and preserves both reviewer accounts', {
  skip: process.env.DATABASE_URL ? false : 'DATABASE_URL is not set',
}, async () => {
  assert.equal(new URL(process.env.DATABASE_URL).hostname, '127.0.0.1');
  const asOf = new Date('2026-06-17T12:00:00.000Z');
  const managerPassword = randomBytes(18).toString('hex');
  const technicianPassword = randomBytes(18).toString('hex');
  const fixture = await createRehearsalDatabase(process.env.DATABASE_URL);
  const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const sql = new pg.Pool({ connectionString: fixture.databaseUrl });
  let insights;
  try {
    await migrateRehearsal(fixture.databaseUrl);
    await assert.rejects(enrichPostgresDemo(fixture.databaseUrl, asOf), (error) => error instanceof SeedRefusal && error.code === 'conflict');
    await seedPostgresDemo(fixture.databaseUrl, { managerPassword, technicianPassword, asOf });
    const users = async () => (await sql.query('SELECT id, email_normalized, role, password_hash FROM users ORDER BY id')).rows;
    const originalUsers = await users();
    assert.deepEqual(originalUsers.map(({ email_normalized }) => email_normalized), [demoManagerEmail, demoTechnicianEmail]);
    const sampleCount = async () => (await sql.query("SELECT count(*)::int AS n FROM vehicles WHERE registration_normalized ~ '^DEMO (10[1-9]|110)$'")).rows[0].n;
    const conflictId = randomBytes(12).toString('hex');
    await sql.query(`INSERT INTO vehicles
      (id, registration_normalized, make, model, odometer, interval_days, interval_distance, created_at, updated_at)
      VALUES ($1,'DEMO 109','Existing','Vehicle',1,30,1000,$2,$2)`, [conflictId, asOf]);
    await assert.rejects(enrichPostgresDemo(fixture.databaseUrl, asOf), (error) => error instanceof SeedRefusal && error.code === 'conflict');
    assert.equal(await sampleCount(), 1);
    await sql.query('DELETE FROM vehicles WHERE id = $1', [conflictId]);

    const results = await Promise.all([enrichPostgresDemo(fixture.databaseUrl, asOf), enrichPostgresDemo(fixture.databaseUrl, asOf)]);
    assert.deepEqual(results.map(({ inserted }) => inserted).sort((a, b) => a - b), [0, 10]);
    assert.equal(await sampleCount(), 10);
    const quality = (await sql.query(`
      SELECT
        (SELECT count(DISTINCT make)::int FROM vehicles) AS makes,
        (SELECT count(DISTINCT description)::int FROM "serviceRecords") AS work_descriptions,
        (SELECT count(*)::int FROM vehicles v
          WHERE v.odometer IS DISTINCT FROM (
            SELECT max(o.value) FROM "odometerReadings" o WHERE o.vehicle_id = v.id
          )) AS odometer_mismatches,
        (SELECT count(*)::int FROM "serviceRecords" r
          WHERE r.created_at IS DISTINCT FROM (
            SELECT e.occurred_at FROM "serviceEvents" e WHERE e.service_record_id = r.id AND e.sequence = 1
          )) AS timeline_mismatches,
        (SELECT count(*)::int FROM assignments a WHERE NOT EXISTS (
          SELECT 1 FROM "serviceEvents" e WHERE e.service_record_id = a.service_record_id
            AND e.technician_id = a.technician_id AND e.occurred_at = a.assigned_at
            AND e.type = 'technicianAssigned'
        )) AS assignment_mismatches
    `)).rows[0];
    assert.deepEqual(quality, {
      makes: 8, work_descriptions: 16, odometer_mismatches: 0, timeline_mismatches: 0, assignment_mismatches: 0,
    });
    const currentUsers = await users();
    assert.deepEqual(currentUsers, originalUsers);
    assert.equal(await verify(currentUsers[0].password_hash, managerPassword), true);
    assert.equal(await verify(currentUsers[1].password_hash, technicianPassword), true);

    insights = createPostgresInsights(fixture.databaseUrl);
    const managerReport = await insights.readToday(asOf, 7, { kind: 'all' });
    const technicianReport = await insights.readToday(asOf, 7, {
      kind: 'assigned', technicianId: new ObjectId(currentUsers[1].id),
    });
    assert.deepEqual(Object.values(managerReport.categories).map(({ total }) => total), [3, 2, 1, 4]);
    assert.deepEqual(Object.values(technicianReport.categories).map(({ total }) => total), [1, 1, 1]);
    const history = await sql.query(`
      SELECT r.completed_at, (v.odometer = r.completed_odometer AND v.baseline_service_record_id = r.id
        AND v.baseline_odometer = v.odometer AND v.baseline_at = r.completed_at) AS valid_baseline,
        (SELECT count(*)::int FROM "serviceEvents" e WHERE e.service_record_id = r.id) AS events,
        (SELECT count(*)::int FROM "odometerReadings" o WHERE o.vehicle_id = v.id) AS readings
      FROM "serviceRecords" r JOIN vehicles v ON v.id = r.vehicle_id
      WHERE v.registration_normalized ~ '^DEMO (10[1-9]|110)$' AND r.status = 'completed'
      ORDER BY r.completed_at DESC`);
    assert.equal(history.rows.length, 4);
    for (const [index, row] of history.rows.entries()) {
      assert.equal(row.completed_at.getTime(), asOf.getTime() - (1 + index * 7) * 86_400_000);
      assert.equal(row.valid_baseline, true);
      assert.equal(row.events, 5);
      assert.equal(row.readings, 2);
    }

    await sql.query("UPDATE vehicles SET model = 'Edited sample' WHERE registration_normalized = 'DEMO 105'");
    const later = new Date(asOf.getTime() + 86_400_000);
    const { stdout } = await promisify(execFile)(process.execPath, ['src/db/postgres-seed.ts', '--enrich'], {
      cwd: new URL('../', import.meta.url),
      env: {
        ...process.env, DATABASE_URL: fixture.databaseUrl, FLEET_DEMO_AS_OF: later.toISOString(),
        FLEET_DEMO_MANAGER_PASSWORD: '', FLEET_DEMO_TECHNICIAN_PASSWORD: '',
      },
      timeout: 20_000,
    });
    assert.match(stdout, /Demo samples added: 0\. Existing samples preserved: 10\./);
    const sample = await sql.query(`SELECT v.model, r.scheduled_at
      FROM vehicles v JOIN "serviceRecords" r ON r.vehicle_id = v.id WHERE v.registration_normalized = 'DEMO 105'`);
    assert.deepEqual(sample.rows, [{ model: 'Edited sample', scheduled_at: asOf }]);
    assert.deepEqual(await users(), originalUsers);
  } finally {
    await insights?.close();
    await sql.end();
    try {
      await admin.query(`DROP DATABASE IF EXISTS ${pg.escapeIdentifier(fixture.name)} WITH (FORCE)`);
    } finally {
      await admin.end();
    }
  }
});
