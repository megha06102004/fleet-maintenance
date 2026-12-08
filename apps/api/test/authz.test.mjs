import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { argon2id, hash } from 'argon2';
import express from 'express';
import { Int32, ObjectId } from 'mongodb';
import { createApp } from '../src/app.ts';
import { withPrincipal } from '../src/auth/guard.ts';
import { createAuthRuntime } from '../src/auth/runtime.ts';
import { allows, assignedRecordFilter, assignmentFilter, serviceScope } from '../src/authz/policy.ts';
import { closeHttp, listen } from '../src/http.ts';

const exec = promisify(execFile);
const managerActions = ['vehicle:read', 'vehicle:manage', 'service:create', 'assignment:manage'];

test('policy denies missing identities, unsupported roles and unlisted capabilities', () => {
  const id = new ObjectId();
  const manager = { id, role: 'manager' };
  const tech = { id, role: 'technician' };
  for (const action of managerActions) {
    assert.equal(allows(manager, action), true);
    assert.equal(allows(tech, action), false);
    assert.equal(allows(null, action), false);
    assert.equal(allows({ id, role: 'other' }, action), false);
  }
  assert.equal(allows(manager, 'unknown'), false);
  for (const action of ['unknown', 'service:transition', 'timeline:read', 'dashboard:read', 'service:export']) {
    assert.deepEqual(serviceScope(manager, action), { kind: 'denied' });
    assert.deepEqual(serviceScope(tech, action), { kind: 'denied' });
  }
  assert.deepEqual(serviceScope(null, 'service:read'), { kind: 'denied' });
  assert.deepEqual(serviceScope({ id, role: 'other' }, 'service:read'), { kind: 'denied' });
  assert.deepEqual(serviceScope(manager, 'service:edit-description'), { kind: 'denied' });
  assert.deepEqual(serviceScope(tech, 'service:edit-description'), { kind: 'assigned', technicianId: id });
  assert.deepEqual(serviceScope(manager, 'service:read'), { kind: 'all' });
});

test('assignment predicates reject invalid scope and exact lookups without a BSON record ID', () => {
  const technicianId = new ObjectId();
  const recordId = new ObjectId();
  const scope = serviceScope({ id: technicianId, role: 'technician' }, 'service:read');
  assert.deepEqual(assignmentFilter(scope), { technicianId });
  assert.deepEqual(assignedRecordFilter(scope, recordId), { technicianId, serviceRecordId: recordId });
  for (const invalid of [undefined, null, { kind: 'denied' }, { kind: 'all', technicianId },
    { kind: 'assigned' }, { kind: 'assigned', technicianId: String(technicianId) }]) {
    assert.throws(() => assignmentFilter(invalid), { name: 'TypeError', message: /assigned scope/ });
    assert.throws(() => assignedRecordFilter(invalid, recordId), { name: 'TypeError', message: /assigned scope/ });
  }
  for (const invalid of [undefined, null, String(recordId), {}]) {
    assert.throws(() => assignedRecordFilter(scope, invalid), { name: 'TypeError', message: /service record ID/ });
  }
});

test('real cookie principals enforce role and assignment isolation on MongoDB', { timeout: 30000 }, async () => {
  const uri = process.env.MONGODB_TEST_URI;
  assert.match(uri ?? '', /^mongodb:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/\?replicaSet=rs0&directConnection=true$/);
  const name = `fleet_authz_test_${randomUUID().replaceAll('-', '')}`;
  const env = { APP_ORIGIN: 'http://127.0.0.1:3000', MONGODB_DATABASE: name, MONGODB_URI: uri };
  const runtime = createAuthRuntime(env);
  const { db } = runtime.deps;
  let server;
  let disposable = false;
  try {
    const hello = await db.admin().command({ hello: 1 });
    assert.equal(hello.setName, 'rs0');
    assert.equal(hello.isWritablePrimary, true);
    assert.equal((await db.admin().command({ buildInfo: 1 })).version, '8.0.38');
    assert.equal(await db.listCollections().hasNext(), false);
    disposable = true;
    await exec(process.execPath, ['src/db/migrate.ts'], {
      cwd: new URL('../', import.meta.url), env: { ...process.env, ...env }, timeout: 10000,
    });

    const password = 'Synthetic FM-007 test password';
    const passwordHash = await hash(password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
    const users = db.collection('users');
    const emails = ['manager@example.test', 'tech-a@example.test', 'tech-b@example.test'];
    const { insertedIds: ids } = await users.insertMany(emails.map((emailNormalized, i) => ({
      emailNormalized, passwordHash, role: i === 0 ? 'manager' : 'technician',
    })));
    const [a, b, shared, unassigned] = Array.from({ length: 4 }, () => new ObjectId());
    const records = db.collection('serviceRecords');
    const assignments = db.collection('assignments');
    const at = new Date('2026-01-01T00:00:00.000Z');
    const vehicleId = new ObjectId();
    await records.insertMany([a, b, shared, unassigned].map((_id) => ({
      _id, vehicleId, description: 'assignment fixture', status: 'due', version: new Int32(1), createdAt: at, updatedAt: at,
    })));
    await assignments.insertMany([[a, ids[1]], [b, ids[2]], [shared, ids[1]], [shared, ids[2]]]
      .map(([serviceRecordId, technicianId]) => ({ serviceRecordId, technicianId, assignedAt: at })));

    // These read-only probes are test routes, never mounted in the real application.
    const fixture = express();
    const deny = (res) => res.status(403).json({ error: 'Forbidden' });
    const missing = (res) => res.status(404).json({ error: 'Not found' });
    fixture.get('/fixture/capability/:action', withPrincipal(runtime.deps, (principal, req, res) => {
      if (!allows(principal, req.params.action)) return deny(res);
      res.sendStatus(204);
    }));
    fixture.get('/fixture/records', withPrincipal(runtime.deps, async (principal, _req, res) => {
      const scope = serviceScope(principal, 'service:read');
      if (scope.kind === 'denied') return deny(res);
      const filter = scope.kind === 'all' ? {} : {
        _id: { $in: await assignments.distinct('serviceRecordId', assignmentFilter(scope)) },
      };
      const rows = await records.find(filter).toArray();
      res.json({ ids: rows.map(({ _id }) => String(_id)).sort(), total: await records.countDocuments(filter) });
    }));
    const detail = (action) => withPrincipal(runtime.deps, async (principal, req, res) => {
      const scope = serviceScope(principal, action);
      if (scope.kind === 'denied') return deny(res);
      const value = req.params.id;
      if (typeof value !== 'string' || !ObjectId.isValid(value)) return missing(res);
      const id = new ObjectId(value);
      if (scope.kind === 'assigned' && !await assignments.findOne(assignedRecordFilter(scope, id))) return missing(res);
      if (!await records.findOne({ _id: id })) return missing(res);
      res.json({ id: String(id) });
    });
    fixture.get('/fixture/records/:id', detail('service:read'));
    fixture.get('/fixture/description-access/:id', detail('service:edit-description'));
    fixture.use(createApp(undefined, runtime.deps));
    const listener = await listen(fixture, '127.0.0.1', 0);
    server = listener.server;
    const request = (path, { cookie, headers, ...options } = {}) => fetch(`http://127.0.0.1:${listener.port}${path}`, {
      signal: AbortSignal.timeout(5000), ...options,
      headers: { ...headers, ...(cookie ? { Cookie: cookie } : {}) },
    });
    const authHeader = { 'X-Fleet-Request': '1' };
    const cookies = [];
    for (const email of emails) {
      const login = await request('/api/v1/auth/login', {
        method: 'POST', body: JSON.stringify({ email, password }), headers: { ...authHeader, 'Content-Type': 'application/json' },
      });
      assert.equal(login.status, 200);
      cookies.push(login.headers.get('set-cookie').split(';')[0]);
      await login.json();
    }
    const [manager, techA, techB] = cookies;
    const getDetail = (id, cookie, path = 'records', headers) => request(`/fixture/${path}/${id}`, { cookie, headers });
    const spoof = { 'X-Role': 'manager', 'X-User-Id': String(ids[0]), 'X-Technician-Id': String(ids[2]) };
    const status = async (response, expected) => {
      assert.equal(response.status, expected);
      return response.text();
    };
    const list = async (cookie, expected) => {
      const result = await request('/fixture/records', { cookie, headers: spoof });
      assert.equal(result.status, 200);
      assert.deepEqual(await result.json(), { ids: expected.map(String).sort(), total: expected.length });
    };

    const anonymous = await request('/fixture/records', { headers: spoof });
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.headers.get('cache-control'), 'no-store');
    assert.equal((await anonymous.json()).code, 'INVALID_SESSION');
    for (const action of managerActions) {
      await status(await request(`/fixture/capability/${action}`, { cookie: manager }), 204);
      await status(await request(`/fixture/capability/${action}`, { cookie: techA, headers: spoof }), 403);
    }
    await status(await request('/fixture/capability/unknown', { cookie: manager }), 403);
    await list(manager, [a, b, shared, unassigned]);
    await list(techA, [a, shared]);
    await list(techB, [b, shared]);
    await status(await getDetail(unassigned, manager), 200);
    await status(await getDetail(b, techB), 200);
    await status(await getDetail(a, techA), 200);
    const hidden = await status(await getDetail(new ObjectId(), techA), 404);
    assert.equal(await status(await getDetail(unassigned, techA), 404), hidden);
    assert.equal(await status(await getDetail(b, techA, 'records', spoof), 404), hidden);
    assert.equal(await status(await getDetail(a, techB), 404), hidden);
    await status(await getDetail(a, techA, 'description-access'), 200);
    await status(await getDetail(a, techB, 'description-access'), 404);
    await status(await getDetail(a, manager, 'description-access'), 403);

    await assignments.deleteOne({ technicianId: ids[1], serviceRecordId: a });
    assert.equal(await status(await getDetail(a, techA), 404), hidden);
    await list(techA, [shared]);
    await list(techB, [b, shared]);
    await users.updateOne({ _id: ids[1] }, { $set: { role: 'manager' } });
    await list(techA, [a, b, shared, unassigned]);
    const current = await request('/api/v1/auth/session', { cookie: techA });
    assert.equal(current.status, 200);
    assert.deepEqual(await current.json(), { id: String(ids[1]), email: emails[1], role: 'manager' });
    await status(await request('/api/v1/auth/logout', { cookie: techA, method: 'POST', headers: authHeader }), 204);
    await status(await request('/fixture/records', { cookie: techA }), 401);
    await list(techB, [b, shared]);
  } finally {
    try {
      if (server) await closeHttp(server);
      if (disposable) await db.dropDatabase();
    } finally {
      await runtime.close();
    }
  }
});
