import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import { argon2id, hash } from 'argon2';
import express from 'express';
import postgres from 'postgres';
import { createAuthRouter } from '../src/auth/router.ts';
import { createAuthRuntime } from '../src/auth/runtime.ts';
import { createPostgresAccounts } from '../src/auth/postgres.ts';

const appOrigin = 'http://127.0.0.1:5173';
const api = '/api/v1/auth';

function loopbackDatabaseUrl(value) {
  if (!value) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'postgresql:' || url.protocol === 'postgres:') && url.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

async function problem(response, status, code) {
  assert.equal(response.status, status);
  assert.match(response.headers.get('content-type') ?? '', /^application\/problem\+json\b/);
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

test('PostgreSQL auth keeps the MongoDB process store', { skip: loopbackDatabaseUrl(process.env.DATABASE_URL) ? false : 'loopback DATABASE_URL is not set' }, async () => {
  const password = ' synthetic Fleet test password ';
  const passwordHash = await hash(password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
  const managerId = randomBytes(12).toString('hex');
  const technicianId = randomBytes(12).toString('hex');
  const managerEmail = `pg-auth-${managerId}@example.test`;
  const technicianEmail = `pg-auth-${technicianId}@example.test`;
  const sql = postgres(process.env.DATABASE_URL, { max: 1 });
  const accounts = createPostgresAccounts(process.env.DATABASE_URL);
  const runtime = createAuthRuntime({
    APP_ORIGIN: appOrigin,
    MONGODB_URI: 'mongodb://127.0.0.1:1',
    MONGODB_DATABASE: 'fleet_test',
    DATABASE_URL: process.env.DATABASE_URL,
  });
  const db = new Proxy({}, { get() { throw new Error('MongoDB account access'); } });
  const app = express();
  app.use(api, createAuthRouter({ db, origin: appOrigin, secure: false, accounts }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  const send = (route, options) => fetch(`http://127.0.0.1:${address.port}${api}${route}`, options);
  const login = (email, pass = password, headers = {}) => send('/login', {
    method: 'POST',
    body: JSON.stringify({ email, password: pass }),
    headers: { 'Content-Type': 'application/json', 'X-Fleet-Request': '1', ...headers },
  });
  const session = (cookie) => send('/session', { headers: cookie ? { Cookie: cookie } : {} });
  const logout = (cookie, headers = { 'X-Fleet-Request': '1' }) => send('/logout', {
    method: 'POST', headers: { Cookie: cookie, ...headers },
  });
  try {
    assert.equal(runtime?.deps.accounts, undefined);
    await sql`insert into users (id, email_normalized, password_hash, role) values (${managerId}, ${managerEmail}, ${passwordHash}, 'manager'), (${technicianId}, ${technicianEmail}, ${passwordHash}, 'technician')`;
    const unknown = await problem(await login('missing@example.test'), 401, 'INVALID_CREDENTIALS');
    assert.deepEqual(await problem(await login(managerEmail, 'wrong-password'), 401, 'INVALID_CREDENTIALS'), unknown);
    await problem(await login(managerEmail, password, { Origin: 'https://elsewhere.example.test' }), 403, 'CSRF_REJECTED');
    await problem(await send('/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }), 403, 'CSRF_REJECTED');

    const manager = { id: managerId, email: managerEmail, role: 'manager' };
    const signedIn = await login(`  ${managerEmail.toUpperCase()}  `, password, { Origin: appOrigin });
    assert.equal(signedIn.status, 200);
    const first = checkCookie(signedIn);
    assert.deepEqual(await signedIn.json(), manager);
    const technician = checkCookie(await login(technicianEmail, password, { Origin: appOrigin }));
    assert.deepEqual(await (await session(technician)).json(), { id: technicianId, email: technicianEmail, role: 'technician' });
    const second = checkCookie(await login(managerEmail, password, { Origin: appOrigin }));
    assert.notEqual(first, second);
    const tokenHash = createHash('sha256').update(first.split('=')[1]).digest('hex');
    const stored = await sql`select id, token_hash, user_id, expires_at from sessions where token_hash = ${tokenHash}`;
    assert.equal(stored.length, 1);
    assert.match(stored[0].id, /^[a-f0-9]{24}$/);
    assert.equal(stored[0].user_id, managerId);
    assert.ok(Math.abs(stored[0].expires_at.getTime() - Date.now() - 8 * 60 * 60 * 1000) < 10000);
    await assert.rejects(accounts.createSession(managerId, tokenHash, stored[0].expires_at));
    assert.equal((await sql`select count(*)::int as n from sessions where token_hash = ${tokenHash}`)[0].n, 1);

    assert.deepEqual(await (await session(first)).json(), manager);
    await sql`update users set role = 'technician' where id = ${managerId}`;
    assert.deepEqual(await (await session(first)).json(), { ...manager, role: 'technician' });
    await sql`update users set role = 'manager' where id = ${managerId}`;
    await assert.rejects(sql`delete from users where id = ${managerId}`);

    await problem(await logout(first, {}), 403, 'CSRF_REJECTED');
    const signedOut = await logout(first);
    assert.equal(signedOut.status, 204);
    checkCookie(signedOut, { clearing: true });
    assert.equal(await signedOut.text(), '');
    await problem(await session(first), 401, 'INVALID_SESSION');
    await problem(await logout(first), 401, 'INVALID_SESSION');
    assert.equal((await sql`select count(*)::int as n from sessions where token_hash = ${tokenHash}`)[0].n, 0);
    assert.deepEqual(await (await session(second)).json(), manager);

    const secondHash = createHash('sha256').update(second.split('=')[1]).digest('hex');
    await sql`update sessions set expires_at = 'epoch' where token_hash = ${secondHash}`;
    await problem(await session(second), 401, 'INVALID_SESSION');
    await problem(await logout(second), 401, 'INVALID_SESSION');
    assert.equal((await sql`select count(*)::int as n from sessions where token_hash = ${secondHash}`)[0].n, 1);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await sql`delete from sessions where user_id in (${managerId}, ${technicianId})`;
    await sql`delete from users where id in (${managerId}, ${technicianId})`;
    await sql.end();
    await accounts.close();
    await runtime?.close();
  }
});
