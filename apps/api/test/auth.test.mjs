import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { argon2id, hash } from 'argon2';
import { MongoClient } from 'mongodb';
import { verifyPassword } from '../src/auth/password.ts';
import { createAuthRuntime } from '../src/auth/runtime.ts';

const appOrigin = 'http://127.0.0.1:5173';
const api = '/api/v1/auth';
const exec = promisify(execFile);

async function start(env) {
  const child = spawn(process.execPath, ['scripts/dev.mjs'], {
    cwd: new URL('../../../', import.meta.url),
    env: { ...process.env, PORT: '0', WEB_PORT: '0', ...env },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const closed = once(child, 'close');
  const lines = createInterface({ input: child.stdout });
  const timer = setTimeout(() => lines.close(), 10000);
  const stop = async (signal = 'SIGTERM') => {
    const force = setTimeout(() => child.kill('SIGKILL'), 7000);
    try {
      child.kill(signal);
      return await closed;
    } finally {
      clearTimeout(force);
    }
  };
  try {
    for await (const line of lines) {
      const match = /^Listening at (http:\/\/127\.0\.0\.1:\d+)$/.exec(line);
      if (match) return { origin: match[1], stop };
    }
    throw new Error('Dev launcher did not start');
  } catch (error) {
    await stop();
    throw error;
  } finally {
    clearTimeout(timer);
    lines.close();
  }
}

async function problem(response, status, code) {
  assert.equal(response.status, status);
  assert.match(response.headers.get('content-type'), /^application\/problem\+json\b/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('set-cookie'), null);
  const body = await response.json();
  assert.deepEqual(Object.keys(body).sort(), ['code', 'detail', 'status', 'title', 'type']);
  assert.equal(body.type, 'about:blank');
  assert.equal(body.status, status);
  assert.equal(body.code, code);
  return body;
}

function checkCookie(response, { secure = false, clearing = false } = {}) {
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const [cookie, ...attributes] = response.headers.get('set-cookie').split(/;\s*/);
  assert.match(cookie, clearing ? /^fleet_session=$/ : /^fleet_session=[a-f0-9]{64}$/);
  for (const attr of ['HttpOnly', 'SameSite=Lax', 'Path=/', clearing ? 'Max-Age=0' : 'Max-Age=28800']) {
    assert.ok(attributes.includes(attr), attributes.join('; '));
  }
  assert.equal(attributes.includes('Secure'), secure);
  assert.ok(!attributes.some((attr) => /^domain=/i.test(attr)));
  return cookie;
}

test('password work is bounded even for absent accounts', async () => {
  const checks = await Promise.all(Array.from({ length: 8 }, () => verifyPassword(undefined, 'synthetic')));
  assert.deepEqual(checks, [false, false, false, false, 'busy', 'busy', 'busy', 'busy']);
  assert.equal(await verifyPassword(undefined, 'synthetic'), false);
});

test('auth config is optional but rejects partial or noncanonical settings', () => {
  assert.equal(createAuthRuntime({}), undefined);
  assert.throws(() => createAuthRuntime({ APP_ORIGIN: appOrigin }), /Set APP_ORIGIN/);
  const config = { MONGODB_URI: 'mongodb://127.0.0.1:37117', MONGODB_DATABASE: 'fleet_test' };
  for (const origin of ['http://public.example.test', 'http://127.0.0.1:5173/', 'https://fleet.example.test?#',
    'https://user:password@fleet.example.test', 'https://fleet.example.test:443']) {
    assert.throws(() => createAuthRuntime({ ...config, APP_ORIGIN: origin }), /APP_ORIGIN/);
  }
  assert.throws(() => createAuthRuntime({ ...config, APP_ORIGIN: appOrigin, MONGODB_URI: 'not-mongo' }), /MONGODB_URI is not a valid/);
});

test('configured MongoDB outage fails closed without breaking liveness', { timeout: 20000 }, async () => {
  const unavailable = createServer((socket) => socket.destroy());
  await new Promise((resolve) => unavailable.listen(0, '127.0.0.1', resolve));
  let server;
  try {
    server = await start({
      APP_ORIGIN: appOrigin, MONGODB_URI: `mongodb://127.0.0.1:${unavailable.address().port}`,
      MONGODB_DATABASE: 'fleet_test',
    });
    const send = (path, options) => fetch(`${server.origin}${path}`, { signal: AbortSignal.timeout(8000), ...options });
    const health = await send('/api/v1/health');
    assert.deepEqual(await health.json(), { status: 'ok' });
    await problem(await send(`${api}/login`, {
      method: 'POST', headers: { 'X-Fleet-Request': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'synthetic@example.test', password: 'synthetic' }),
    }), 500, 'INTERNAL_ERROR');
  } finally {
    try {
      await server?.stop();
    } finally {
      await new Promise((resolve) => unavailable.close(resolve));
    }
  }
});

test('sign-in and revocable sessions through the real Vite dev launcher', { timeout: 65000 }, async () => {
  const uri = process.env.MONGODB_TEST_URI;
  assert.match(uri ?? '', /^mongodb:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/\?replicaSet=rs0&directConnection=true$/);
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  const name = `fleet_auth_test_${randomUUID().replaceAll('-', '')}`;
  const db = client.db(name);
  const env = { MONGODB_URI: uri, MONGODB_DATABASE: name, APP_ORIGIN: appOrigin };
  let server;
  const send = (route, options) => fetch(`${server.origin}${api}${route}`, { signal: AbortSignal.timeout(8000), ...options });
  const password = ' synthetic Fleet test password ';
  const login = (email, pass = password, options = {}) => send('/login', {
    method: 'POST', body: JSON.stringify({ email, password: pass }),
    headers: { 'Content-Type': 'application/json', 'X-Fleet-Request': '1', ...options },
  });
  const session = (cookie) => send('/session', { headers: cookie ? { Cookie: cookie } : {} });
  const logout = (cookie, options = { 'X-Fleet-Request': '1' }) => send('/logout', {
    method: 'POST', headers: { Cookie: cookie, ...options },
  });
  try {
    await client.connect();
    const hello = await db.admin().command({ hello: 1 });
    assert.equal(hello.setName, 'rs0');
    assert.equal(hello.isWritablePrimary, true);
    assert.equal((await db.admin().command({ buildInfo: 1 })).version, '8.0.38');
    assert.equal(await db.listCollections().hasNext(), false);
    try {
      for (let run = 0; run < 2; run++) {
        await exec(process.execPath, ['src/db/migrate.ts'], {
          cwd: new URL('../', import.meta.url), env: { ...process.env, ...env }, timeout: 20000,
        });
      }
      const sessions = db.collection('sessions');
      const indexes = await sessions.indexes();
      assert.ok(indexes.some((index) => index.key.tokenHash === 1 && index.unique === true));
      const ttl = indexes.find((index) => index.key.expiresAt === 1);
      assert.equal(ttl?.expireAfterSeconds, 0);
      assert.ok(indexes.some((index) => index.key.userId === 1));
      await assert.rejects(sessions.insertOne({ tokenHash: 'bad', userId: 'bad', expiresAt: 'bad' }), { code: 121 });
      const passwordHash = await hash(password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
      const users = db.collection('users');
      const records = [
        { emailNormalized: 'manager@example.test', role: 'manager', passwordHash },
        { emailNormalized: 'tech@example.test', role: 'technician', passwordHash },
        { emailNormalized: 'malformed@example.test', role: 'manager', passwordHash: '$argon2id$malformed' },
      ];
      const { insertedIds } = await users.insertMany(records);
      const manager = { id: String(insertedIds[0]), email: records[0].emailNormalized, role: 'manager' };
      const technician = { id: String(insertedIds[1]), email: records[1].emailNormalized, role: 'technician' };

      server = await start(env);
      const preflight = await send('/login', {
        method: 'OPTIONS',
        headers: {
          Origin: 'http://localhost:4173',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'content-type,x-fleet-request',
        },
      });
      assert.equal(preflight.headers.get('access-control-allow-origin'), null);
      await preflight.arrayBuffer();
      await problem(await session(), 401, 'INVALID_SESSION');
      const forgedPassword = await problem(await login(manager.email, password.trim()), 401, 'INVALID_CREDENTIALS');
      assert.deepEqual(await problem(await login('unknown@example.test'), 401, 'INVALID_CREDENTIALS'), forgedPassword);
      assert.deepEqual(await problem(await login(records[2].emailNormalized), 401, 'INVALID_CREDENTIALS'), forgedPassword);
      for (const origin of ['https://elsewhere.example.test', 'null', `${appOrigin}/`]) {
        await problem(await login(manager.email, password, { Origin: origin }), 403, 'CSRF_REJECTED');
      }
      await problem(await send('/login', { method: 'POST' }), 403, 'CSRF_REJECTED');
      const post = (type, body) => send('/login', {
        method: 'POST', headers: { 'X-Fleet-Request': '1', 'Content-Type': type }, body,
      });
      await problem(await post('text/plain', '{}'), 415, 'UNSUPPORTED_MEDIA_TYPE');
      await problem(await post('application/json', '{'), 400, 'INVALID_INPUT');
      await problem(await post('application/json', JSON.stringify({ email: manager.email, password, role: 'technician' })), 400, 'INVALID_INPUT');
      await problem(await post('application/json', `{"email":"${manager.email}","password":"synthetic","__proto__":{}}`), 400, 'INVALID_INPUT');
      await problem(await post('application/json', JSON.stringify({ email: manager.email, password: 'x'.repeat(4096) })), 413, 'BODY_TOO_LARGE');

      const signIn = async (identity, email = identity.email) => {
        const response = await login(email, password, { Origin: appOrigin });
        assert.equal(response.status, 200);
        const cookie = checkCookie(response);
        assert.deepEqual(await response.json(), identity);
        return cookie;
      };
      const a = await signIn(manager, '  MANAGER@EXAMPLE.TEST  ');
      const b = await signIn(manager);
      const c = await signIn(technician);
      assert.notEqual(a, b);
      const aHash = createHash('sha256').update(a.split('=')[1]).digest('hex');
      const stored = await sessions.findOne({ tokenHash: aHash });
      assert.deepEqual(Object.keys(stored).sort(), ['_id', 'expiresAt', 'tokenHash', 'userId']);
      assert.equal(String(stored.userId), manager.id);
      assert.ok(Math.abs(stored.expiresAt.getTime() - Date.now() - 8 * 60 * 60 * 1000) < 10000);
      await assert.rejects(sessions.insertOne({ tokenHash: aHash, expiresAt: stored.expiresAt, userId: stored.userId }), { code: 11000 });
      await problem(await session(`${a}; ${b}`), 401, 'INVALID_SESSION');

      assert.deepEqual(await server.stop('SIGINT'), [0, null]);
      server = await start(env);
      const current = await session(a);
      assert.equal(current.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await current.json(), manager);
      assert.deepEqual(await (await session(c)).json(), technician);
      await users.updateOne({ _id: insertedIds[1] }, { $set: { role: 'manager' } });
      assert.deepEqual(await (await session(c)).json(), { ...technician, role: 'manager' });
      await users.deleteOne({ _id: insertedIds[1] });
      await problem(await session(c), 401, 'INVALID_SESSION');

      await problem(await logout(a, {}), 403, 'CSRF_REJECTED');
      await problem(await logout(a, { 'X-Fleet-Request': '1', Origin: 'null' }), 403, 'CSRF_REJECTED');
      const signedOut = await logout(a);
      assert.equal(signedOut.status, 204);
      checkCookie(signedOut, { clearing: true });
      assert.equal(await signedOut.text(), '');
      await problem(await session(a), 401, 'INVALID_SESSION');
      assert.equal(await sessions.findOne({ tokenHash: aHash }), null);
      assert.deepEqual(await (await session(b)).json(), manager);

      // Disable TTL only in this disposable database to prove expiry before cleanup.
      await sessions.dropIndex(ttl.name);
      const bHash = createHash('sha256').update(b.split('=')[1]).digest('hex');
      assert.equal((await sessions.updateOne({ tokenHash: bHash }, { $set: { expiresAt: new Date(0) } })).matchedCount, 1);
      await problem(await session(b), 401, 'INVALID_SESSION');
      assert.ok(await sessions.findOne({ tokenHash: bHash }));

      assert.deepEqual(await server.stop(), [143, null]);
      server = await start({ ...env, APP_ORIGIN: 'https://fleet.example.test' });
      const secureLogin = await login(manager.email);
      assert.equal(secureLogin.status, 200);
      const secureCookie = checkCookie(secureLogin, { secure: true });
      const secureLogout = await logout(secureCookie);
      assert.equal(secureLogout.status, 204);
      checkCookie(secureLogout, { clearing: true, secure: true });
    } finally {
      await server?.stop();
      await db.dropDatabase();
      assert.equal(await db.listCollections().hasNext(), false);
    }
  } finally {
    await client.close();
  }
});
