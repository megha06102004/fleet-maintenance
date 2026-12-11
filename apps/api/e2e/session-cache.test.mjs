import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { chromium, expect } from 'playwright/test';
import { closeHttp, listen } from '../src/http.ts';
import { clearReadCache, readCache, readCacheGeneration, writeCache } from '../../web/src/read-cache.ts';

test('clearing the cache rejects responses from earlier generations', () => {
  const path = '/api/v1/dashboard';
  const previous = readCacheGeneration();
  writeCache(path, 'old dashboard', previous);
  assert.equal(readCache(path), 'old dashboard');
  clearReadCache();
  writeCache(path, 'late dashboard', previous);
  assert.equal(readCache(path), undefined);
  writeCache(path, 'current dashboard', readCacheGeneration());
  assert.equal(readCache(path), 'current dashboard');
  clearReadCache();
});

test('a changed identity never displays the previous dashboard cache', { timeout: 30000 }, async (t) => {
  const app = express();
  app.use(express.static(fileURLToPath(new URL('../../web/dist/', import.meta.url))));
  const { server, port } = await listen(app, '127.0.0.1', 0);
  t.after(() => closeHttp(server));
  const executablePath = process.env.FLEET_CHROME ?? (existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined);
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage();
  let identity = { id: 'a'.repeat(24), role: 'manager', email: 'first@example.test' };
  await page.route('**/api/v1/auth/session', (route) => route.fulfill({ json: identity }));
  await page.route('**/api/v1/alerts/overdue**', (route) => route.fulfill({ json: { items: [], total: 0 } }));
  const dashboard = (email) => ({
    asOf: '2026-12-11T00:00:00.000Z', timezone: 'UTC',
    headline: { vehiclesDue: 1, vehiclesInService: 0, vehiclesOverdue: 0, servicesCompletedThisWeek: 0 },
    byStatus: { due: 1, booked: 0, in_service: 0, completed: 0 },
    byTechnician: { items: [{ id: 'b'.repeat(24), email, count: 1 }], total: 1, page: 1, limit: 25 },
    completionsByWeek: Array.from({ length: 8 }, (_, index) => ({
      weekStart: new Date(Date.UTC(2026, 8, 7 + index * 7)).toISOString(), completed: 0,
    })),
  });
  const releaseRead = Promise.withResolvers();
  await page.route('**/api/v1/dashboard?*', async (route) => {
    if (identity.email === 'first@example.test') {
      await route.fulfill({ json: dashboard('prior-technician@example.test') });
      return;
    }
    await releaseRead.promise;
    await route.fulfill({ json: dashboard('current-technician@example.test') });
  });
  try {
    await page.goto(`http://127.0.0.1:${port}/#/dashboard`);
    await expect(page.getByText('prior-technician@example.test', { exact: true })).toBeVisible();
    // A changed email exercises the remount even when the role and ID stay the same.
    identity = { ...identity, email: 'second@example.test' };
    await page.evaluate(() => globalThis.dispatchEvent(new Event('focus')));
    await expect(page.getByRole('status', { name: 'Loading dashboard' })).toBeVisible();
    await expect(page.getByText('prior-technician@example.test', { exact: true })).toHaveCount(0);
    releaseRead.resolve();
    await expect(page.getByText('current-technician@example.test', { exact: true })).toBeVisible();
  } finally {
    releaseRead.resolve();
    await page.close();
  }
});
