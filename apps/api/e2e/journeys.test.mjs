import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Int32, MongoClient } from 'mongodb';
import { chromium, expect } from 'playwright/test';
import { demoManagerEmail, demoTechnicianEmail, seedDemo } from '../src/db/seed-demo.ts';
import { ensureRuntimeRole, runtimeRoleName } from '../src/db/runtime-role.ts';
import { reconcileDueVehicle } from '../src/services/due.ts';

const exec = promisify(execFile);
const ownedName = /^fleet_demo_[a-f0-9]{32}$/;
const dayMs = 24 * 60 * 60 * 1000;
const apiRoot = new URL('../', import.meta.url);
const webRoot = new URL('../../web/dist/', import.meta.url);
const clock = { at: new Date('2026-06-17T12:00:00.000Z') };
const overdue = { graceDays: 7, now: () => clock.at };

function loopback(value, port) {
  const url = new URL(value);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.port, port);
  assert.equal(url.searchParams.get('replicaSet'), 'rs0');
  assert.equal(url.searchParams.get('directConnection'), 'true');
  return url;
}

function fixture() {
  if (process.env.MONGODB_AUTH_TEST_URI) return { url: loopback(process.env.MONGODB_AUTH_TEST_URI, '37119'), authenticated: true };
  const uri = process.env.MONGODB_TEST_URI;
  assert.match(uri ?? '', /^mongodb:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/\?replicaSet=rs0&directConnection=true$/,
    'Set MONGODB_TEST_URI to a disposable loopback rs0 fixture');
  return { url: loopback(uri, new URL(uri).port), authenticated: false };
}

function chromeOptions() {
  const override = process.env.FLEET_CHROME;
  if (override) return { executablePath: override, headless: true };
  if (existsSync('/usr/bin/google-chrome')) return { executablePath: '/usr/bin/google-chrome', headless: true };
  return { headless: true };
}

function utcField(date) {
  return date.toISOString().slice(0, 16);
}

function selectedRecord(page, name) {
  return page.getByRole('region', { name, exact: true });
}

async function openScreen(page, name) {
  await page.getByRole('navigation', { name: 'Fleet navigation' }).getByRole('link', { name, exact: false }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
}

test('manager and technician journeys cover the ten fleet goals', async () => {
  assert.equal(existsSync(new URL('index.html', webRoot)), true, 'Run npm run build before npm run test:e2e');
  const dist = new URL('../dist/', import.meta.url);
  const { createApp } = await import(new URL('app.js', dist).href);
  const { closeHttp, listen } = await import(new URL('http.js', dist).href);
  const { url, authenticated } = fixture();
  const name = `fleet_demo_${randomUUID().replaceAll('-', '')}`;
  assert.match(name, ownedName);
  const managerPassword = randomBytes(24).toString('hex');
  const technicianPassword = randomBytes(24).toString('hex');
  const admin = new MongoClient(url.toString(), { serverSelectionTimeoutMS: 5000 });
  let runtime;
  let server;
  let browser;
  let owned = false;
  const db = admin.db(name);
  try {
    await admin.connect();
    assert.equal(await db.listCollections({}, { nameOnly: true }).hasNext(), false);
    owned = true;
    await exec(process.execPath, ['src/db/migrate.ts'], {
      cwd: apiRoot, env: { ...process.env, MONGODB_URI: url.toString(), MONGODB_DATABASE: name }, timeout: 20000,
    });
    let appDb = db;
    if (authenticated) {
      await ensureRuntimeRole(db);
      const runtimePassword = randomBytes(24).toString('hex');
      await db.command({ createUser: 'fleet_review_runtime', pwd: runtimePassword, roles: [{ role: runtimeRoleName, db: name }] });
      const runtimeUrl = new URL(url);
      runtimeUrl.username = 'fleet_review_runtime';
      runtimeUrl.password = runtimePassword;
      runtimeUrl.pathname = `/${name}`;
      runtimeUrl.searchParams.set('authSource', name);
      runtime = new MongoClient(runtimeUrl.toString(), { serverSelectionTimeoutMS: 5000 });
      await runtime.connect();
      appDb = runtime.db(name);
    }
    await seedDemo(db, { managerPassword, technicianPassword, asOf: clock.at });
    const root = fileURLToPath(webRoot);
    const mount = (origin) => createApp(root, { db: appDb, origin, secure: false, overdue });
    const first = await listen(mount(''), '127.0.0.1', 0);
    await closeHttp(first.server);
    const base = `http://127.0.0.1:${first.port}`;
    const ready = await listen(mount(base), '127.0.0.1', first.port);
    server = ready.server;
    browser = await chromium.launch(chromeOptions());
    const manager = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const technician = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const managerPage = await manager.newPage();
    const technicianPage = await technician.newPage();
    managerPage.setDefaultTimeout(20000);
    technicianPage.setDefaultTimeout(20000);
    const browserErrors = [];
    for (const page of [managerPage, technicianPage]) page.on('pageerror', (error) => browserErrors.push(error.message));
    const technicianCalls = [];
    technicianPage.on('request', (request) => {
      if (request.url().startsWith(`${base}/api/`)) technicianCalls.push(new URL(request.url()).pathname);
    });

    await managerPage.goto(`${base}/#/dashboard`);
    await expect(managerPage.getByRole('heading', { name: 'Fleet Maintenance' })).toBeVisible();
    await expect(managerPage.getByLabel('Email')).toBeVisible();
    await expect(managerPage.getByLabel('Password')).toBeVisible();
    await managerPage.getByLabel('Email').fill(demoManagerEmail);
    await managerPage.getByLabel('Password').fill(managerPassword);
    await managerPage.getByRole('button', { name: 'Sign in' }).click();
    await expect(managerPage.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
    await managerPage.reload();
    await expect(managerPage.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
    const weekTable = managerPage.getByRole('table', { name: /Completions by UTC week/i });
    await expect(weekTable.locator('tbody tr')).toHaveCount(8);
    await expect(weekTable).toContainText('Current partial week');
    await expect(weekTable).toContainText('0');
    await expect(managerPage.getByRole('region', { name: 'Fleet headlines' }).locator('div', { hasText: 'Services completed this week' }).locator('dd')).toHaveText('1');
    await expect(managerPage.getByRole('status', { name: '1 overdue alert' })).toBeVisible();

    technicianCalls.length = 0;
    await technicianPage.goto(`${base}/#/alerts`);
    await expect(technicianPage.getByLabel('Email')).toBeVisible();
    await technicianPage.getByLabel('Email').fill(demoTechnicianEmail);
    await technicianPage.getByLabel('Password').fill(technicianPassword);
    await technicianPage.getByRole('button', { name: 'Sign in' }).click();
    await expect(technicianPage.getByRole('heading', { level: 1, name: 'My service records' })).toBeVisible();
    await expect(technicianPage.getByRole('link', { name: 'Vehicles' })).toHaveCount(0);
    expect(technicianCalls.some((path) => path.startsWith('/api/v1/dashboard') || path.startsWith('/api/v1/alerts') || path.startsWith('/api/v1/vehicles'))).toBe(false);
    expect((await technicianPage.request.get(`${base}/api/v1/vehicles`)).status()).toBe(403);
    await expect(technicianPage.getByRole('link', { name: 'Inspect sliding cargo door latch' })).toBeVisible();
    await expect(technicianPage.getByRole('link', { name: 'Inspect front pads and brake discs' })).toBeVisible();
    await expect(technicianPage.getByRole('link', { name: 'Engine oil and filter replacement' })).toHaveCount(0);
    await technicianPage.getByRole('link', { name: 'Inspect sliding cargo door latch' }).click();
    const inspection = selectedRecord(technicianPage, 'Inspect sliding cargo door latch');
    await expect(inspection.getByRole('heading', { name: 'Inspect sliding cargo door latch' })).toBeVisible();
    await expect(inspection.getByText('DEMO 1', { exact: true })).toBeVisible();
    await expect(inspection.getByLabel('Description')).toBeVisible();
    await inspection.getByLabel('Description').fill('Inspect sliding cargo door latch updated');
    await inspection.getByRole('button', { name: 'Save description' }).click();
    const updatedInspection = selectedRecord(technicianPage, 'Inspect sliding cargo door latch updated');
    await expect(updatedInspection.getByRole('heading', { name: 'Inspect sliding cargo door latch updated' })).toBeVisible();
    await expect(updatedInspection.getByLabel('Note')).toBeVisible();
    await updatedInspection.getByLabel('Note').fill('Checked the latch.');
    await updatedInspection.getByRole('button', { name: 'Add note' }).click();
    await expect(updatedInspection.getByText('Checked the latch.')).toBeVisible();
    await expect(updatedInspection.getByRole('button', { name: /edit note|delete note/i })).toHaveCount(0);

    await openScreen(managerPage, 'Vehicles');
    await expect(managerPage.getByRole('button', { name: 'Add vehicle' })).toBeVisible();
    await managerPage.getByRole('button', { name: 'Add vehicle' }).click();
    await expect(managerPage.getByRole('heading', { name: 'Add a vehicle' })).toBeVisible();
    const createVehicle = managerPage.getByRole('region', { name: 'Add a vehicle' });
    await expect(createVehicle.getByLabel('Registration')).toBeVisible();
    await createVehicle.getByLabel('Registration').fill('E2E 9');
    await createVehicle.getByLabel('Make').fill('Ford');
    await createVehicle.getByLabel('Model').fill('Transit');
    await createVehicle.getByLabel('Odometer', { exact: true }).fill('500');
    await createVehicle.getByLabel('Service interval (days)').fill('30');
    await createVehicle.getByLabel('Service interval (distance)').fill('1000');
    await createVehicle.getByRole('button', { name: 'Create vehicle' }).click();
    const createdVehicle = managerPage.getByRole('region', { name: 'E2E 9', exact: true });
    await expect(createdVehicle.getByRole('heading', { name: 'Edit vehicle' })).toBeVisible();
    await createdVehicle.getByLabel('Model').fill('Custom');
    await createdVehicle.getByRole('button', { name: 'Save changes' }).click();
    await expect(createdVehicle.getByText('Ford Custom')).toBeVisible();

    await openScreen(managerPage, 'Service records');
    await expect(managerPage.getByRole('button', { name: 'Create service record' })).toBeVisible();
    await managerPage.getByRole('button', { name: 'Create service record' }).click();
    const createRecord = managerPage.getByRole('region', { name: 'Create a service record' });
    await expect(createRecord.getByRole('heading', { name: 'Create a service record' })).toBeVisible();
    await expect(createRecord.getByLabel('Vehicle', { exact: true })).toBeVisible();
    await createRecord.getByLabel('Vehicle', { exact: true }).selectOption({ label: 'E2E 9' });
    await createRecord.getByLabel('Description', { exact: true }).fill('Retained cabin history');
    await createRecord.getByRole('button', { name: 'Create service record' }).click();
    const cabin = selectedRecord(managerPage, 'Retained cabin history');
    await expect(cabin.getByRole('heading', { name: 'Retained cabin history' })).toBeVisible();
    const assignments = cabin.getByRole('region', { name: 'Assignments' });
    await expect(assignments.getByLabel('Assign technician')).toBeVisible();
    await assignments.getByLabel('Assign technician').selectOption({ label: demoTechnicianEmail });
    await assignments.getByRole('button', { name: 'Assign technician' }).click();
    await expect(assignments.getByRole('listitem').filter({ hasText: demoTechnicianEmail })).toBeVisible();
    await assignments.getByRole('button', { name: 'Remove' }).click();
    await expect(assignments.getByText('No technicians assigned.')).toBeVisible();
    await technicianPage.goto(`${base}/#/my-service-records`);
    await expect(technicianPage.getByRole('heading', { level: 1, name: 'My service records' })).toBeVisible();
    await expect(technicianPage.getByRole('link', { name: 'Inspect sliding cargo door latch updated' })).toBeVisible();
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
    await openScreen(managerPage, 'Service records');
    const filters = managerPage.getByRole('form', { name: 'Service record filters' });
    await expect(filters).toBeVisible();
    await filters.getByLabel('Search').fill('Retained cabin');
    await filters.getByLabel('Status').selectOption('completed');
    await filters.getByLabel('Sort').selectOption('status');
    await filters.getByLabel('Direction').selectOption('asc');
    await filters.getByRole('button', { name: 'Apply filters' }).click();
    await expect(managerPage.getByText('No service records match these filters.')).toBeVisible();
    expect(listCalls.some((search) => search.includes('status=completed') && search.includes('sort=status') && search.includes('direction=asc') && search.includes('page=1') && (search.includes('q=Retained+cabin') || search.includes('q=Retained%20cabin')))).toBe(true);
    await filters.getByLabel('Status').selectOption('');
    await filters.getByLabel('Search').fill('Retained cabin history');
    await filters.getByRole('button', { name: 'Apply filters' }).click();
    await expect(managerPage.getByRole('link', { name: 'Retained cabin history' })).toBeVisible();

    await openScreen(managerPage, 'Vehicles');
    await managerPage.getByRole('link', { name: 'E2E 9' }).click();
    const vehicleDetail = managerPage.getByRole('region', { name: 'E2E 9', exact: true });
    const history = managerPage.getByRole('region', { name: 'Service history' });
    await expect(history.getByRole('heading', { name: 'Service history' })).toBeVisible();
    await expect(history.getByText('Retained cabin history')).toBeVisible();
    await expect(vehicleDetail.getByRole('button', { name: 'Archive vehicle' })).toBeVisible();
    await vehicleDetail.getByRole('button', { name: 'Archive vehicle' }).click();
    await expect(vehicleDetail.getByRole('button', { name: 'Confirm archive' })).toBeVisible();
    await vehicleDetail.getByRole('button', { name: 'Confirm archive' }).click();
    await expect(vehicleDetail.getByRole('button', { name: 'Restore vehicle' })).toBeVisible();
    await managerPage.getByRole('link', { name: 'Back to vehicles' }).click();
    await expect(managerPage.getByRole('heading', { level: 1, name: 'Vehicles' })).toBeVisible();
    await expect(managerPage.getByRole('link', { name: 'E2E 9' })).toHaveCount(0);
    await managerPage.getByLabel('Include archived vehicles').check();
    await expect(managerPage.getByRole('link', { name: 'E2E 9' })).toBeVisible();
    await managerPage.getByRole('link', { name: 'E2E 9' }).click();
    await expect(history.getByText('Retained cabin history')).toBeVisible();
    await vehicleDetail.getByRole('button', { name: 'Restore vehicle' }).click();
    await expect(vehicleDetail.getByRole('button', { name: 'Archive vehicle' })).toBeVisible();
    await managerPage.getByRole('link', { name: 'Back to vehicles' }).click();
    const importForm = managerPage.getByRole('region', { name: 'Import odometer CSV' });
    await expect(importForm.getByRole('heading', { name: 'Import odometer CSV' })).toBeVisible();
    await expect(importForm.getByLabel('CSV file')).toBeVisible();
    await importForm.getByLabel('CSV file').setInputFiles({
      name: 'readings.csv', mimeType: 'text/csv',
      buffer: Buffer.from('registration,odometer\nE2E 9,600\nE2E 9,100\n'),
    });
    await importForm.getByRole('button', { name: 'Import CSV' }).click();
    await expect(importForm.getByText('1 updated, 0 unchanged, 1 rejected')).toBeVisible();
    await expect(importForm.getByText('The reading is below the current odometer.')).toBeVisible();

    await openScreen(managerPage, 'Alerts');
    const dismissed = managerPage.getByRole('listitem').filter({ hasText: 'DEMO 1' });
    await expect(dismissed.getByRole('button', { name: 'Dismiss alert for DEMO 1' })).toBeVisible();
    await dismissed.getByRole('button', { name: 'Dismiss alert for DEMO 1' }).click();
    await expect(managerPage.getByRole('status').filter({ hasText: 'Alert dismissed.' })).toBeVisible();
    await expect(managerPage.getByRole('status', { name: '0 overdue alerts' })).toBeVisible();
    await openScreen(managerPage, 'Dashboard');
    await expect(managerPage.getByRole('region', { name: 'Fleet headlines' }).locator('div', { hasText: 'Vehicles overdue' }).locator('dd')).toHaveText('1');
    const downloadPromise = managerPage.waitForEvent('download');
    await managerPage.getByRole('link', { name: 'Download service history CSV' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('service-history.csv');
    const csv = await readFile(await download.path(), 'utf8');
    assert.match(csv, /^serviceRecordId,vehicleId,registration,description,status,createdAt,updatedAt,scheduledAt,completedAt,dueAt\r\n/);
    assert.match(csv, /E2E 9/);
    expect(new URL(download.url()).pathname).toBe('/api/v1/service-records/export.csv');

    await openScreen(managerPage, 'Service records');
    await managerPage.getByRole('link', { name: 'Engine oil and filter replacement' }).click();
    const overdueRecord = selectedRecord(managerPage, 'Engine oil and filter replacement');
    await expect(overdueRecord.getByRole('heading', { name: 'Book service' })).toBeVisible();
    await expect(overdueRecord.getByLabel('Schedule (UTC)')).toBeVisible();
    await overdueRecord.getByLabel('Schedule (UTC)').fill(utcField(new Date(clock.at.getTime() + dayMs)));
    await overdueRecord.getByLabel('Booking technician').selectOption({ label: demoTechnicianEmail });
    await overdueRecord.getByRole('button', { name: 'Book service' }).click();
    await expect(overdueRecord.locator('.status')).toHaveText('Booked');
    await expect(overdueRecord.getByRole('region', { name: 'Assignments' }).getByRole('listitem').filter({ hasText: demoTechnicianEmail })).toBeVisible();
    await technicianPage.reload();
    const assigned = technicianPage.getByRole('list').getByRole('link', { name: 'Engine oil and filter replacement' });
    await expect(assigned).toBeVisible();
    await assigned.click();
    const technicianRecord = selectedRecord(technicianPage, 'Engine oil and filter replacement');
    await expect(technicianRecord).toBeVisible();
    await expect(technicianRecord.getByRole('button', { name: 'Start service' })).toBeVisible();
    await technicianRecord.getByRole('button', { name: 'Start service' }).click();
    await expect(technicianRecord.getByRole('heading', { name: 'Complete service' })).toBeVisible();
    await expect(technicianRecord.getByLabel('Completion time (UTC)')).toBeVisible();
    const completedAt = utcField(clock.at);
    await technicianRecord.getByLabel('Completion time (UTC)').fill(completedAt);
    await technicianRecord.getByLabel('Completed odometer').fill('67580');
    await technicianRecord.getByRole('button', { name: 'Complete service' }).click();
    await expect(technicianRecord.locator('.status')).toHaveText('Completed');
    const completedVehicle = await db.collection('vehicles').findOne({ registrationNormalized: 'DEMO 1' });
    assert.equal(completedVehicle.baselineAt.toISOString().slice(0, 16), completedAt);
    assert.equal(Number(completedVehicle.baselineOdometer), 67580);
    assert.equal(Number(completedVehicle.odometer), 67580);
    clock.at = new Date(clock.at.getTime() + 40 * dayMs);
    expect(await reconcileDueVehicle(appDb, completedVehicle._id, overdue.now())).toBe(true);
    await openScreen(managerPage, 'Alerts');
    await expect(managerPage.getByRole('listitem').filter({ hasText: 'DEMO 1' }).getByRole('button', { name: 'Dismiss alert for DEMO 1' })).toBeVisible();
    await expect(managerPage.getByRole('status', { name: '1 overdue alert' })).toBeVisible();

    const pagedVehicle = await db.collection('vehicles').findOne({ registrationNormalized: 'DEMO 2' });
    await db.collection('serviceRecords').insertMany(Array.from({ length: 20 }, (_, index) => ({
      vehicleId: pagedVehicle._id, description: `Paged record ${index + 1}`, status: 'due', version: new Int32(1),
      createdAt: clock.at, updatedAt: clock.at,
    })));
    await openScreen(managerPage, 'Service records');
    await expect(managerPage.getByRole('group', { name: 'Service record pages' }).getByRole('button', { name: 'Next' })).toBeEnabled();
    await managerPage.getByRole('group', { name: 'Service record pages' }).getByRole('button', { name: 'Next' }).click();
    await expect(managerPage.getByRole('group', { name: 'Service record pages' })).toContainText('Page 2 of');
    expect(listCalls.some((search) => search.includes('page=2'))).toBe(true);

    await managerPage.setViewportSize({ width: 360, height: 740 });
    await openScreen(managerPage, 'Dashboard');
    await expect(managerPage.getByRole('heading', { name: 'Completions by UTC week' })).toBeVisible();
    await expect.poll(() => managerPage.evaluate(() => {
      const root = globalThis.document.documentElement;
      return root.scrollWidth <= globalThis.innerWidth;
    })).toBe(true);
    expect(browserErrors).toEqual([]);
  } finally {
    try { await browser?.close(); } finally {
      try { if (server) await closeHttp(server); } finally {
        await runtime?.close();
        try {
          if (owned && ownedName.test(name)) {
            await db.command({ dropAllUsersFromDatabase: 1 }).catch(() => undefined);
            await db.command({ dropAllRolesFromDatabase: 1 }).catch(() => undefined);
            await db.dropDatabase();
          }
        } finally {
          await admin.close();
        }
      }
    }
  }
});
