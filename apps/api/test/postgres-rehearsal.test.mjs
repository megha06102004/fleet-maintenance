import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import { createAuthRuntime } from '../src/auth/runtime.ts';
import { createPostgresRuntime } from '../src/db/postgres-runtime.ts';
import {
  assertRehearsalAdmin,
  dropRehearsal,
  rehearse,
  rehearsalDatabasePattern,
  rollbackPlan,
} from '../src/db/postgres-rehearse.ts';
import { createApp } from '../src/app.ts';
import { closeHttp, listen } from '../src/http.ts';

const apiRoot = new URL('../', import.meta.url);

function loopback(value) {
  const url = new URL(value);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.username.length > 0, true);
  return value;
}

test('rehearsal refuses a non-loopback target and a live database name', async () => {
  assert.throws(() => assertRehearsalAdmin('postgresql://user:secret@example.test:5432/fleet'), /127\.0\.0\.1/);
  assert.throws(() => assertRehearsalAdmin('mongodb://127.0.0.1:27017/fleet'), /PostgreSQL/);
  await assert.rejects(dropRehearsal('postgresql://user:secret@127.0.0.1:1/admin', 'postgres', 'fleet_app_aaaaaaaa'), /outside the rehearsal name/);
  await assert.rejects(dropRehearsal('postgresql://user:secret@127.0.0.1:1/admin', 'fleet_demo_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'fleet_app'), /outside the rehearsal name/);
  assert.equal(rollbackPlan().some((step) => step.includes('Do not drop the live MongoDB service')), true);
  const closed = { DATABASE_URL: 'postgresql://127.0.0.1:1/fleet_demo_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' };
  assert.equal(createAuthRuntime(closed), undefined);
  assert.throws(() => createPostgresRuntime(closed), /FLEET_STORE=postgresql/);
  assert.throws(() => createAuthRuntime({ ...closed, APP_ORIGIN: 'http://127.0.0.1:3000' }), /MONGODB_URI/);
});

test('rehearsal script migrates, restricts the role, and drops only its database', { timeout: 180000, skip: process.env.DATABASE_URL ? false : 'DATABASE_URL is not set' }, async () => {
  loopback(process.env.DATABASE_URL);
  const managerPassword = randomBytes(18).toString('hex');
  const technicianPassword = randomBytes(18).toString('hex');
  const created = await rehearse(process.env.DATABASE_URL, {
    managerPassword, technicianPassword, asOf: new Date('2026-06-17T12:00:00.000Z'),
  });
  assert.match(created.name, rehearsalDatabasePattern);
  try {
    const limited = new pg.Client({ connectionString: created.runtimeUrl });
    await limited.connect();
    try {
      assert.equal((await limited.query('SELECT count(*)::int AS n FROM users')).rows[0].n, 2);
      await assert.rejects(limited.query('UPDATE "serviceEvents" SET note_text = note_text'));
      await assert.rejects(limited.query("INSERT INTO users (id, email_normalized, password_hash, role) VALUES ('aaaaaaaaaaaaaaaaaaaaaaaa', 'nope@example.test', 'x', 'manager')"));
    } finally {
      await limited.end();
    }
    const selected = createPostgresRuntime({
      FLEET_STORE: 'postgresql', APP_ORIGIN: 'http://127.0.0.1:5173', DATABASE_URL: created.runtimeUrl,
    });
    const listener = await listen(createApp(undefined, selected.deps), '127.0.0.1', 0);
    try {
      const ready = await fetch(`http://127.0.0.1:${listener.port}/api/v1/ready`);
      assert.equal(ready.status, 200);
      assert.deepEqual(await ready.json(), { status: 'ready' });
    } finally {
      await closeHttp(listener.server);
      await selected.close();
    }
    const child = spawn(process.execPath, ['src/db/postgres-rehearse.ts', '--drop'], {
      cwd: apiRoot,
      env: {
        ...process.env,
        FLEET_DEMO_MANAGER_PASSWORD: managerPassword,
        FLEET_DEMO_TECHNICIAN_PASSWORD: technicianPassword,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk) => { output += chunk.toString(); });
    const code = await new Promise((resolve) => child.once('close', (status) => resolve(status ?? 1)));
    assert.equal(code, 0, output.replace(/postgres(?:ql)?:\/\/\S+/gi, 'postgresql://redacted'));
    assert.equal(output.includes('postgresql://'), false);
    assert.equal(output.includes(managerPassword), false);
    assert.equal(output.includes('Do not drop the live MongoDB service'), true);
    const named = output.match(/Dropped rehearsal database (fleet_demo_[a-f0-9]{32})/);
    assert.equal(named !== null, true);
    assert.notEqual(named[1], created.name);
  } finally {
    await dropRehearsal(process.env.DATABASE_URL, created.name, created.role);
  }
});
