import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import pg from 'pg';
import { ObjectId } from 'mongodb';
import { chromium, expect } from 'playwright/test';
import { createApp } from '../src/app.ts';
import { createAuthRuntime } from '../src/auth/runtime.ts';
import { ensurePostgresRuntimeRole } from '../src/db/postgres-provision.ts';
import { createPostgresRuntime } from '../src/db/postgres-runtime.ts';
import { dropRehearsal, rehearse } from '../src/db/postgres-rehearse.ts';
import { seedPostgresDemo } from '../src/db/postgres-seed.ts';
import { demoManagerEmail, demoTechnicianEmail, isDemoDatabase, SeedRefusal } from '../src/db/seed-demo.ts';
import { closeHttp, listen } from '../src/http.ts';

const exec = promisify(execFile);
const apiRoot = new URL('../', import.meta.url);
const webRoot = new URL('../../web/dist/', import.meta.url);
const clock = { at: new Date('2026-06-17T12:00:00.000Z') };
const dayMs = 24 * 60 * 60 * 1000;

function redact(text) {
  return String(text).replace(/postgres(?:ql)?:\/\/\S+/gi, 'postgresql://redacted');
}

function loopback(value) {
  const url = new URL(value);
  assert.equal(url.hostname, '127.0.0.1');
  assert.ok(url.protocol === 'postgresql:' || url.protocol === 'postgres:');
  return url;
}

function withDatabase(value, name) {
  const url = new URL(value);
  url.pathname = `/${name}`;
  return url.toString();
}

function withRole(value, role, password) {
  const url = new URL(value);
  url.username = role;
  url.password = password;
  return url.toString();
}

async function adminQuery(sql, params = []) {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    return await client.query(sql, params);
  } finally {
    await client.end();
  }
}

test('PostgreSQL startup stays explicit and the runtime role cannot widen grants', { skip: process.env.DATABASE_URL ? false : 'DATABASE_URL is not set' }, async () => {
  const adminUrl = loopback(process.env.DATABASE_URL).toString();
  const runtime = createAuthRuntime({
    APP_ORIGIN: 'http://127.0.0.1:5173', MONGODB_URI: 'mongodb://127.0.0.1:1', MONGODB_DATABASE: 'fleet_test', DATABASE_URL: adminUrl,
  });
  assert.equal(runtime.deps.accounts, undefined);
  assert.equal(runtime.deps.insights, undefined);
  assert.throws(() => createPostgresRuntime({ APP_ORIGIN: 'http://127.0.0.1:5173', DATABASE_URL: adminUrl }), /FLEET_STORE=postgresql/);
  const name = `fleet_demo_${randomUUID().replaceAll('-', '')}`;
  assert.equal(isDemoDatabase(name), true);
  const fixtureName = decodeURIComponent(new URL(adminUrl).pathname.replace(/^\//, ''));
  if (!isDemoDatabase(fixtureName)) {
    await assert.rejects(seedPostgresDemo(adminUrl, {
      managerPassword: 'one-synthetic-password', technicianPassword: 'another-synthetic-password', asOf: clock.at,
    }), (error) => error instanceof SeedRefusal && error.code === 'target');
  }
  const demoUrl = withDatabase(adminUrl, name);
  const role = `fleet_app_${randomBytes(4).toString('hex')}`;
  const rolePassword = randomBytes(24).toString('hex');
  try {
    await adminQuery(`CREATE DATABASE ${pg.escapeIdentifier(name)}`);
    const migrate = async () => exec(process.execPath, ['src/db/postgres-migrate.ts'], {
      cwd: apiRoot, env: { ...process.env, DATABASE_URL: demoUrl }, timeout: 120000,
    });
    await migrate();
    await migrate();
    await ensurePostgresRuntimeRole(demoUrl, rolePassword, role);
    const managerPassword = randomBytes(18).toString('hex');
    const technicianPassword = randomBytes(18).toString('hex');
    await seedPostgresDemo(demoUrl, { managerPassword, technicianPassword, asOf: clock.at });
    const demo = new pg.Client({ connectionString: demoUrl });
    await demo.connect();
    try {
      const before = await demo.query('SELECT password_hash FROM users WHERE email_normalized = $1', [demoManagerEmail]);
      await seedPostgresDemo(demoUrl, { managerPassword: randomBytes(18).toString('hex'), technicianPassword: randomBytes(18).toString('hex'), asOf: clock.at });
      const after = await demo.query('SELECT password_hash FROM users WHERE email_normalized = $1', [demoManagerEmail]);
      assert.equal(after.rows[0].password_hash, before.rows[0].password_hash);
    } finally {
      await demo.end();
    }
    const limited = new pg.Client({ connectionString: withRole(demoUrl, role, rolePassword) });
    await limited.connect();
    try {
      assert.equal((await limited.query('SELECT count(*)::int AS n FROM users')).rows[0].n, 2);
      await assert.rejects(limited.query('UPDATE "serviceEvents" SET note_text = note_text'));
      await assert.rejects(limited.query("INSERT INTO users (id, email_normalized, password_hash, role) VALUES ('aaaaaaaaaaaaaaaaaaaaaaaa', 'nope@example.test', 'x', 'manager')"));
    } finally {
      await limited.end();
    }
    const selected = createPostgresRuntime({
      FLEET_STORE: 'postgresql', APP_ORIGIN: 'http://127.0.0.1:5173', DATABASE_URL: withRole(demoUrl, role, rolePassword),
    });
    assert.equal(typeof selected.deps.probe, 'function');
    assert.equal(selected.deps.accounts === undefined, false);
    const listener = await listen(createApp(undefined, selected.deps), '127.0.0.1', 0);
    try {
      const ready = await fetch(`http://127.0.0.1:${listener.port}/api/v1/ready`);
      assert.equal(ready.status, 200);
      assert.deepEqual(await ready.json(), { status: 'ready' });
    } finally {
      await closeHttp(listener.server);
      await selected.close();
    }
  } finally {
    await adminQuery(`DROP DATABASE IF EXISTS ${pg.escapeIdentifier(name)} WITH (FORCE)`).catch(() => undefined);
    await adminQuery('DROP ROLE IF EXISTS ' + pg.escapeIdentifier(role)).catch(() => undefined);
  }
});

test('PostgreSQL browser journey covers the fleet goals', { timeout: 180000, skip: process.env.DATABASE_URL ? false : 'DATABASE_URL is not set' }, async () => {
  assert.equal(existsSync(new URL('index.html', webRoot)), true, 'Run npm run build before the browser journey');
  loopback(process.env.DATABASE_URL);
  const name = `fleet_demo_${randomUUID().replaceAll('-', '')}`;
  const demoUrl = withDatabase(process.env.DATABASE_URL, name);
  const role = `fleet_app_${randomBytes(4).toString('hex')}`;
  const rolePassword = randomBytes(24).toString('hex');
  const managerPassword = randomBytes(18).toString('hex');
  const technicianPassword = randomBytes(18).toString('hex');
  const overdue = { graceDays: 7, now: () => clock.at };
  let runtime;
  let server;
  let browser;
  try {
    await adminQuery(`CREATE DATABASE ${pg.escapeIdentifier(name)}`);
    await exec(process.execPath, ['src/db/postgres-migrate.ts'], {
      cwd: apiRoot, env: { ...process.env, DATABASE_URL: demoUrl }, timeout: 120000,
    });
    await ensurePostgresRuntimeRole(demoUrl, rolePassword, role);
    await seedPostgresDemo(demoUrl, { managerPassword, technicianPassword, asOf: clock.at });
    runtime = createPostgresRuntime({
      FLEET_STORE: 'postgresql', APP_ORIGIN: 'http://127.0.0.1:9', DATABASE_URL: withRole(demoUrl, role, rolePassword),
    });
    const root = fileURLToPath(webRoot);
    const first = await listen(createApp(root, { ...runtime.deps, origin: 'http://127.0.0.1:9', overdue }), '127.0.0.1', 0);
    await closeHttp(first.server);
    const base = `http://127.0.0.1:${first.port}`;
    const ready = await listen(createApp(root, { ...runtime.deps, origin: base, overdue }), '127.0.0.1', first.port);
    server = ready.server;
    browser = await chromium.launch(existsSync('/usr/bin/google-chrome') ? { executablePath: '/usr/bin/google-chrome', headless: true } : { headless: true });
    const manager = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const technician = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const managerPage = await manager.newPage();
    const technicianPage = await technician.newPage();
    managerPage.setDefaultTimeout(20000);
    technicianPage.setDefaultTimeout(20000);
    const browserErrors = [];
    for (const page of [managerPage, technicianPage]) page.on('pageerror', (error) => browserErrors.push(error.message));
    await managerPage.goto(`${base}/#/dashboard`);
    await managerPage.getByLabel('Email').fill(demoManagerEmail);
    await managerPage.getByLabel('Password').fill(managerPassword);
    await managerPage.getByRole('button', { name: 'Sign in' }).click();
    await expect(managerPage.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
    await expect(managerPage.getByRole('region', { name: 'Fleet headlines' }).locator('div', { hasText: 'Services completed this week' }).locator('dd')).toHaveText('1');
    await expect(managerPage.getByRole('status', { name: '1 overdue alert' })).toBeVisible();
    const today = managerPage.getByRole('region', { name: "Today's work" });
    const overdueToday = today.getByRole('region', { name: 'Overdue' });
    await expect(today.getByRole('region', { name: 'Unassigned' })).toBeVisible();
    await overdueToday.getByRole('link', { name: 'DEMO 1 · Engine oil and filter replacement' }).click();
    await expect(managerPage.getByRole('heading', { name: 'Engine oil and filter replacement' })).toBeVisible();
    await technicianPage.goto(`${base}/#/alerts`);
    await technicianPage.getByLabel('Email').fill(demoTechnicianEmail);
    await technicianPage.getByLabel('Password').fill(technicianPassword);
    await technicianPage.getByRole('button', { name: 'Sign in' }).click();
    await expect(technicianPage.getByRole('heading', { level: 1, name: 'My service records' })).toBeVisible();
    const myToday = technicianPage.getByRole('region', { name: 'My Work Today' });
    await expect(myToday.getByText('No overdue records.')).toBeVisible();
    await expect(myToday.getByRole('region', { name: 'Unassigned' })).toHaveCount(0);
    await expect(technicianPage.getByRole('link', { name: 'Inspect sliding cargo door latch' })).toBeVisible();
    await technicianPage.getByRole('link', { name: 'Inspect sliding cargo door latch' }).click();
    const inspection = technicianPage.getByRole('region', { name: 'Inspect sliding cargo door latch' });
    await expect(inspection.getByText('DEMO 1', { exact: true })).toBeVisible();
    await expect(inspection.getByText('Fleet team member', { exact: true }).first()).toBeVisible();
    await inspection.getByLabel('Description').fill('Inspect sliding cargo door latch updated');
    await inspection.getByRole('button', { name: 'Save description' }).click();
    await expect(technicianPage.getByRole('heading', { name: 'Inspect sliding cargo door latch updated' })).toBeVisible();
    const updatedInspection = technicianPage.getByRole('region', { name: 'Inspect sliding cargo door latch updated' });
    await updatedInspection.getByLabel('Note').fill('Checked the latch.');
    await updatedInspection.getByRole('button', { name: 'Add note' }).click();
    await expect(updatedInspection.getByText('Checked the latch.')).toBeVisible();
    await expect(updatedInspection.getByRole('button', { name: /edit note|delete note/i })).toHaveCount(0);
    await managerPage.getByRole('navigation', { name: 'Fleet navigation' }).getByRole('link', { name: 'Alerts', exact: false }).click();
    await managerPage.getByRole('button', { name: 'Dismiss alert for DEMO 1' }).click();
    await expect(managerPage.getByRole('status', { name: '0 overdue alerts' })).toBeVisible();
    await managerPage.getByRole('navigation', { name: 'Fleet navigation' }).getByRole('link', { name: 'Service records', exact: false }).click();
    await managerPage.getByRole('link', { name: 'Engine oil and filter replacement' }).click();
    const overdueRecord = managerPage.getByRole('region', { name: 'Engine oil and filter replacement' });
    await overdueRecord.getByLabel('Schedule (UTC)').fill(clock.at.toISOString().slice(0, 16));
    await overdueRecord.getByLabel('Booking technician').selectOption({ label: demoTechnicianEmail });
    await overdueRecord.getByRole('button', { name: 'Book service' }).click();
    await expect(overdueRecord.locator('.status')).toHaveText('Booked');
    await technicianPage.reload();
    const bookedToday = myToday.getByRole('region', { name: 'Booked today' });
    await bookedToday.getByRole('link', { name: 'DEMO 1 · Engine oil and filter replacement' }).click();
    const technicianRecord = technicianPage.getByRole('region', { name: 'Engine oil and filter replacement' });
    await technicianRecord.getByRole('button', { name: 'Start service' }).click();
    await technicianRecord.getByLabel('Completion time (UTC)').fill(clock.at.toISOString().slice(0, 16));
    await technicianRecord.getByLabel('Completed odometer').fill('67580');
    await technicianRecord.getByRole('button', { name: 'Complete service' }).click();
    await expect(technicianRecord.locator('.status')).toHaveText('Completed');
    await expect(technicianRecord.getByText('Odometer at completion')).toBeVisible();
    await expect(technicianRecord.getByText(new Intl.NumberFormat().format(67580), { exact: true })).toBeVisible();
    await expect(bookedToday.getByText('Nothing is booked in this UTC day.')).toBeVisible();
    await managerPage.getByRole('navigation', { name: 'Fleet navigation' }).getByRole('link', { name: 'Vehicles', exact: false }).click();
    await managerPage.getByRole('button', { name: 'Add vehicle' }).click();
    const createVehicle = managerPage.getByRole('region', { name: 'Add a vehicle' });
    await createVehicle.getByLabel('Registration').fill('E2E 9');
    await createVehicle.getByLabel('Make').fill('Ford');
    await createVehicle.getByLabel('Model').fill('Transit');
    await createVehicle.getByLabel('Odometer', { exact: true }).fill('500');
    await createVehicle.getByLabel('Service interval (days)').fill('30');
    await createVehicle.getByLabel('Service interval (distance)').fill('1000');
    await createVehicle.getByRole('button', { name: 'Create vehicle' }).click();
    const createdVehicle = managerPage.getByRole('region', { name: 'E2E 9', exact: true });
    await expect(createdVehicle.getByText('Ford Transit')).toBeVisible();
    await createdVehicle.getByLabel('Model').fill('Custom');
    await createdVehicle.getByRole('button', { name: 'Save changes' }).click();
    await expect(createdVehicle.getByText('Ford Custom')).toBeVisible();
    await managerPage.getByRole('navigation', { name: 'Fleet navigation' }).getByRole('link', { name: 'Service records', exact: false }).click();
    await managerPage.getByRole('button', { name: 'Create service record' }).click();
    const createRecord = managerPage.getByRole('region', { name: 'Create a service record' });
    await createRecord.getByLabel('Vehicle', { exact: true }).selectOption({ label: 'E2E 9' });
    await createRecord.getByLabel('Description', { exact: true }).fill('Retained cabin history');
    await createRecord.getByRole('button', { name: 'Create service record' }).click();
    const cabin = managerPage.getByRole('region', { name: 'Retained cabin history', exact: true });
    const assignments = cabin.getByRole('region', { name: 'Assignments' });
    await assignments.getByLabel('Assign technician').selectOption({ label: demoTechnicianEmail });
    await assignments.getByRole('button', { name: 'Assign technician' }).click();
    await expect(assignments.getByRole('listitem').filter({ hasText: demoTechnicianEmail })).toBeVisible();
    await assignments.getByRole('button', { name: 'Remove' }).click();
    await expect(assignments.getByText('No technicians assigned.')).toBeVisible();
    await technicianPage.goto(`${base}/#/my-service-records`);
    await expect(technicianPage.getByRole('link', { name: 'Retained cabin history' })).toHaveCount(0);
    await assignments.getByLabel('Assign technician').selectOption({ label: demoTechnicianEmail });
    await assignments.getByRole('button', { name: 'Assign technician' }).click();
    await technicianPage.reload();
    await expect(technicianPage.getByRole('link', { name: 'Retained cabin history' })).toBeVisible();
    const listCalls = [];
    managerPage.on('request', (request) => {
      const path = new URL(request.url());
      if (path.pathname === '/api/v1/service-records') listCalls.push(path.search);
    });
    await managerPage.getByRole('navigation', { name: 'Fleet navigation' }).getByRole('link', { name: 'Service records', exact: false }).click();
    const filters = managerPage.getByRole('form', { name: 'Service record filters' });
    await filters.getByLabel('Search').fill('Retained cabin');
    await filters.getByLabel('Status').selectOption('completed');
    await filters.getByLabel('Sort').selectOption('status');
    await filters.getByLabel('Direction').selectOption('asc');
    await filters.getByRole('button', { name: 'Apply filters' }).click();
    await expect(managerPage.getByText('No service records match these filters.')).toBeVisible();
    expect(listCalls.some((search) => search.includes('status=completed') && search.includes('sort=status') && search.includes('direction=asc') && search.includes('page=1'))).toBe(true);
    await filters.getByLabel('Status').selectOption('');
    await filters.getByLabel('Search').fill('Retained cabin history');
    await filters.getByRole('button', { name: 'Apply filters' }).click();
    await expect(managerPage.getByRole('link', { name: 'Retained cabin history' })).toBeVisible();
    await managerPage.getByRole('navigation', { name: 'Fleet navigation' }).getByRole('link', { name: 'Vehicles', exact: false }).click();
    await managerPage.getByRole('link', { name: 'E2E 9' }).click();
    const vehicleDetail = managerPage.getByRole('region', { name: 'E2E 9', exact: true });
    const history = managerPage.getByRole('region', { name: 'Service history' });
    await expect(history.getByText('Retained cabin history')).toBeVisible();
    await vehicleDetail.getByRole('button', { name: 'Archive vehicle' }).click();
    await vehicleDetail.getByRole('button', { name: 'Confirm archive' }).click();
    await expect(vehicleDetail.getByRole('button', { name: 'Restore vehicle' })).toBeVisible();
    await managerPage.getByRole('link', { name: 'Back to vehicles' }).click();
    await expect(managerPage.getByRole('link', { name: 'E2E 9' })).toHaveCount(0);
    await managerPage.getByLabel('Include archived vehicles').check();
    await managerPage.getByRole('link', { name: 'E2E 9' }).click();
    await expect(history.getByText('Retained cabin history')).toBeVisible();
    await vehicleDetail.getByRole('button', { name: 'Restore vehicle' }).click();
    await expect(vehicleDetail.getByRole('button', { name: 'Archive vehicle' })).toBeVisible();
    await managerPage.getByRole('link', { name: 'Back to vehicles' }).click();
    await managerPage.getByRole('navigation', { name: 'Fleet navigation' }).getByRole('link', { name: 'Vehicles', exact: false }).click();
    const importForm = managerPage.getByRole('region', { name: 'Import odometer CSV' });
    await importForm.getByLabel('CSV file').setInputFiles({
      name: 'readings.csv', mimeType: 'text/csv',
      buffer: Buffer.from('registration,odometer\nE2E 9,600\nE2E 9,100\n'),
    });
    await importForm.getByRole('button', { name: 'Import CSV' }).click();
    await expect(importForm.getByText('1 updated, 0 unchanged, 1 rejected')).toBeVisible();
    await managerPage.getByRole('navigation', { name: 'Fleet navigation' }).getByRole('link', { name: 'Dashboard', exact: false }).click();
    await expect(managerPage.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
    const downloadPromise = managerPage.waitForEvent('download');
    await managerPage.getByRole('link', { name: 'Download service history CSV' }).click();
    const download = await downloadPromise;
    const csv = await readFile(await download.path(), 'utf8');
    assert.match(csv, /^serviceRecordId,vehicleId,registration,description,status,createdAt,updatedAt,scheduledAt,completedAt,dueAt\r\n/);
    assert.match(csv, /"DEMO 1","Engine oil and filter replacement",completed,/);
    assert.match(csv, /"DEMO 3","Replace rear tyres and check alignment",completed,/);
    const demo = new pg.Client({ connectionString: demoUrl });
    await demo.connect();
    try {
      const vehicle = await demo.query(`SELECT id FROM vehicles WHERE registration_normalized = 'DEMO 1'`);
      clock.at = new Date(clock.at.getTime() + 40 * dayMs);
      assert.equal(await runtime.deps.work.reconcileDue(ObjectId.createFromHexString(vehicle.rows[0].id), clock.at), true);
      const paged = await demo.query(`SELECT id FROM vehicles WHERE registration_normalized = 'DEMO 2'`);
      for (let index = 0; index < 20; index += 1) {
        await demo.query('INSERT INTO "serviceRecords" (id, vehicle_id, description, status, version, created_at, updated_at) VALUES ($1, $2, $3, \'due\', 1, $4, $4)', [
          randomBytes(12).toString('hex'), paged.rows[0].id, `Paged record ${index + 1}`, clock.at,
        ]);
      }
    } finally {
      await demo.end();
    }
    await managerPage.getByRole('navigation', { name: 'Fleet navigation' }).getByRole('link', { name: 'Alerts', exact: false }).click();
    await expect(managerPage.getByRole('button', { name: 'Dismiss alert for DEMO 1' })).toBeVisible();
    await expect(managerPage.getByRole('status', { name: '1 overdue alert' })).toBeVisible();
    await managerPage.getByRole('navigation', { name: 'Fleet navigation' }).getByRole('link', { name: 'Service records', exact: false }).click();
    await expect(managerPage.getByRole('group', { name: 'Service record pages' }).getByRole('button', { name: 'Next' })).toBeEnabled();
    await managerPage.getByRole('group', { name: 'Service record pages' }).getByRole('button', { name: 'Next' }).click();
    await expect(managerPage.getByRole('group', { name: 'Service record pages' })).toContainText('Page 2 of');
    await managerPage.setViewportSize({ width: 360, height: 740 });
    await managerPage.getByRole('navigation', { name: 'Fleet navigation' }).getByRole('link', { name: 'Dashboard', exact: false }).click();
    await expect(managerPage.getByRole('heading', { name: 'Completions by UTC week' })).toBeVisible();
    await expect.poll(() => managerPage.evaluate(() => {
      const root = globalThis.document.documentElement;
      return root.scrollWidth <= globalThis.innerWidth;
    })).toBe(true);
    expect(browserErrors).toEqual([]);
  } catch (error) {
    throw new Error(redact(error instanceof Error ? error.message : 'browser journey failed'), { cause: error });
  } finally {
    try { await browser?.close(); } finally {
      try { if (server) await closeHttp(server); } finally {
        await runtime?.close();
        await adminQuery(`DROP DATABASE IF EXISTS ${pg.escapeIdentifier(name)} WITH (FORCE)`).catch(() => undefined);
        await adminQuery('DROP ROLE IF EXISTS ' + pg.escapeIdentifier(role)).catch(() => undefined);
      }
    }
  }
});

test('built server selects PostgreSQL only when the flag is set', { timeout: 180000, skip: process.env.DATABASE_URL ? false : 'DATABASE_URL is not set' }, async () => {
  const serverJs = fileURLToPath(new URL('dist/server.js', apiRoot));
  assert.equal(existsSync(serverJs), true, 'Run npm run build before the production entry check');
  const source = await readFile(serverJs, 'utf8');
  assert.match(source, /FLEET_STORE === ['"]postgresql['"]/);
  assert.match(source, /import\(["']\.\/db\/postgres-runtime\.js["']\)/);
  loopback(process.env.DATABASE_URL);
  const created = await rehearse(process.env.DATABASE_URL, {
    managerPassword: randomBytes(18).toString('hex'),
    technicianPassword: randomBytes(18).toString('hex'),
    asOf: new Date('2026-06-17T12:00:00.000Z'),
  });
  const port = 35110;
  const origin = `http://127.0.0.1:${port}`;
  const children = [];
  const start = (env) => {
    const childEnv = { ...process.env, ...env, HOST: '127.0.0.1', PORT: String(port) };
    delete childEnv.FLEET_STORE;
    if (env.FLEET_STORE) childEnv.FLEET_STORE = env.FLEET_STORE;
    const child = spawn(process.execPath, [serverJs], {
      cwd: fileURLToPath(new URL('../../', apiRoot)),
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk) => { output += chunk.toString(); });
    children.push(child);
    return { child, output: () => output };
  };
  const waitReady = async (child) => {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (child.exitCode !== null) return 0;
      try {
        return (await fetch(`${origin}/api/v1/ready`)).status;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    return 0;
  };
  try {
    const selected = start({ FLEET_STORE: 'postgresql', APP_ORIGIN: origin, DATABASE_URL: created.runtimeUrl });
    assert.equal(await waitReady(selected.child), 200, redact(selected.output()));
    selected.child.kill('SIGTERM');
    await new Promise((resolve) => selected.child.once('exit', resolve));
    const fallback = start({ APP_ORIGIN: origin, DATABASE_URL: created.runtimeUrl });
    const closed = await new Promise((resolve) => fallback.child.once('exit', resolve));
    assert.notEqual(closed, 0);
    assert.equal(fallback.output().includes('Listening at'), false);
  } finally {
    for (const child of children) {
      if (child.exitCode === null) child.kill('SIGTERM');
    }
    await dropRehearsal(process.env.DATABASE_URL, created.name, created.role);
  }
});
