import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { argon2id, hash } from 'argon2';
import { Int32, Long, ObjectId } from 'mongodb';
import { createApp } from '../src/app.ts';
import { createAuthRuntime } from '../src/auth/runtime.ts';
import { closeHttp, listen } from '../src/http.ts';

const exec = promisify(execFile);
const origin = 'http://127.0.0.1:5173';
const csrf = { Origin: origin, 'X-Fleet-Request': '1' };
const base = '/api/v1/service-records';
const at = new Date('2025-01-01T00:00:00.000Z');

async function fixture(t) {
  const uri = process.env.MONGODB_TEST_URI;
  assert.match(uri ?? '', /^mongodb:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/\?replicaSet=rs0&directConnection=true$/);
  const env = { MONGODB_URI: uri, MONGODB_DATABASE: `fleet_notes_${randomUUID().replaceAll('-', '')}`, APP_ORIGIN: origin };
  const runtime = createAuthRuntime(env);
  const { db } = runtime.deps;
  let server;
  let disposable = false;
  t.after(async () => {
    try {
      if (server) await closeHttp(server);
      if (disposable) await db.dropDatabase();
    } finally { await runtime.close(); }
  });
  assert.equal((await db.admin().command({ hello: 1 })).isWritablePrimary, true);
  assert.equal((await db.admin().command({ buildInfo: 1 })).version, '8.0.38');
  disposable = true;
  await exec(process.execPath, ['src/db/migrate.ts'], {
    cwd: new URL('../', import.meta.url), env: { ...process.env, ...env }, timeout: 20000,
  });
  const password = 'Synthetic FM-023A test password';
  const passwordHash = await hash(password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
  await db.collection('users').insertMany(['manager', 'tech', 'other'].map((name) => ({
    emailNormalized: `${name}@example.test`, role: name === 'manager' ? 'manager' : 'technician', passwordHash,
  })));
  const listener = await listen(createApp(undefined, runtime.deps), '127.0.0.1', 0);
  server = listener.server;
  const call = (path, principal, { port = listener.port, headers, ...options } = {}) => fetch(`http://127.0.0.1:${port}${path}`, {
    signal: AbortSignal.timeout(10000), ...options, headers: { ...(principal ? { Cookie: principal.cookie } : {}), ...headers },
  });
  const login = async (name) => {
    const res = await call('/api/v1/auth/login', null, {
      method: 'POST', headers: { ...csrf, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: `${name}@example.test`, password }),
    });
    assert.equal(res.status, 200);
    return { id: (await res.json()).id, cookie: res.headers.get('set-cookie').split(';')[0] };
  };
  const [manager, tech, other] = await Promise.all(['manager', 'tech', 'other'].map(login));
  const { insertedId: vehicleId } = await db.collection('vehicles').insertOne({
    registrationNormalized: 'NOTE 1', make: 'M', model: 'M', odometer: Long.ZERO, intervalDays: new Int32(30),
    intervalDistance: Long.ONE, archivedAt: at, createdAt: at, updatedAt: at,
  });
  const records = db.collection('serviceRecords');
  const events = db.collection('serviceEvents');
  const { insertedId: id } = await records.insertOne({ vehicleId, description: 'Service', status: 'completed', version: new Int32(4), createdAt: at, updatedAt: at });
  await db.collection('assignments').insertOne({ serviceRecordId: id, technicianId: new ObjectId(tech.id), assignedAt: at });
  await events.insertMany([
    { serviceRecordId: id, sequence: Long.ONE, actorId: null, occurredAt: at, type: 'created', details: {} },
    { serviceRecordId: id, sequence: Long.fromNumber(4), actorId: new ObjectId(manager.id), occurredAt: at,
      type: 'technicianAssigned', details: { technicianId: new ObjectId(tech.id) } },
  ]);
  const timeline = (who, query = '') => call(`${base}/${id}/timeline${query}`, who);
  const note = (who, text, options = {}) => call(`${base}/${id}/notes`, who, {
    method: 'POST', body: JSON.stringify({ text }), ...options, headers: { ...csrf, 'Content-Type': 'application/json', ...options.headers },
  });
  return { runtime, db, records, events, id, manager, tech, other, call, timeline, note };
}

async function problem(res, status, code) {
  assert.equal(res.status, status);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal((await res.json()).code, code);
}

test('timeline pages use ascending sequences, preserve gaps and enforce archived record scope', { timeout: 45000 }, async (t) => {
  const { records, events, id, manager, tech, other, call, timeline } = await fixture(t);
  await problem(await timeline(null, '?bad=1'), 401, 'INVALID_SESSION');
  await problem(await timeline(other), 404, 'SERVICE_NOT_FOUND');
  await problem(await call(`${base}/${new ObjectId()}/timeline`, manager), 404, 'SERVICE_NOT_FOUND');
  await problem(await call(`${base}/bad/timeline`, manager), 400, 'INVALID_SERVICE_ID');
  for (const query of ['after=01','after=-1','after=9007199254740992','after=1e0','after=1%0A','after=%FF','after=%ZZ','after=%00','after=0&%61fter=0','limit=0','limit=101','foo=1']) {
    await problem(await timeline(manager, `?${query}`), 400, 'INVALID_TIMELINE_QUERY');
  }
  const page = await timeline(tech, '?after=0&limit=1');
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await page.json(), { items: [{ serviceRecordId: String(id), sequence: 1, actorId: null, occurredAt: at.toISOString(), type: 'created', details: {} }], nextCursor: 1 });
  assert.deepEqual(await (await timeline(tech, '?after=1&limit=1')).json(), {
    items: [{ serviceRecordId: String(id), sequence: 4, actorId: manager.id, occurredAt: at.toISOString(), type: 'technicianAssigned', details: { technicianId: tech.id } }], nextCursor: null,
  });
  assert.deepEqual(await (await timeline(manager, '?after=9007199254740991')).json(), { items: [], nextCursor: null });
  const legacy = await records.findOne({ _id: id });
  const { insertedId } = await records.insertOne({ ...legacy, _id: new ObjectId() });
  assert.deepEqual(await (await call(`${base}/${insertedId}/timeline`, manager)).json(), { items: [], nextCursor: null });
  await events.insertMany(Array.from({ length: 100 }, (_, i) => ({
    serviceRecordId: id, sequence: Long.fromNumber(i + 5), actorId: new ObjectId(manager.id), occurredAt: at, type: 'noteAdded', details: { text: 'Historical' },
  })));
  const max = await (await timeline(manager, '?limit=100')).json();
  assert.equal(max.items.length, 100);
  assert.equal(max.nextCursor, 102);
  assert.deepEqual((await (await timeline(manager, '?after=102')).json()).items.map((row) => row.sequence), [103, 104]);
});

test('notes serialize concurrent writes and roll back the record version on append failure', { timeout: 45000 }, async (t) => {
  const { db, records, events, id, manager, tech, other, call, note, timeline } = await fixture(t);
  await problem(await note(other, 'hidden'), 404, 'SERVICE_NOT_FOUND');
  await problem(await note(tech, 'no header', { headers: { 'X-Fleet-Request': '0' } }), 403, 'CSRF_REJECTED');
  await problem(await note(manager, '', { body: '{' }), 400, 'INVALID_NOTE');
  await problem(await note(manager, '', { body: '{"text":"ok","actorId":"fake"}' }), 400, 'INVALID_NOTE');
  await problem(await note(manager, '', { body: Buffer.concat([Buffer.from('{"text":"'), Buffer.from([0xff]), Buffer.from('"}')]) }), 400, 'INVALID_NOTE');
  await problem(await note(manager, '   '), 400, 'INVALID_NOTE');
  await problem(await note(manager, '😀'.repeat(2001)), 400, 'INVALID_NOTE');
  await problem(await note(manager, 'x'.repeat(25600)), 413, 'NOTE_BODY_TOO_LARGE');
  await problem(await note(manager, 'ok', { headers: { 'Content-Encoding': 'gzip' } }), 415, 'UNSUPPORTED_MEDIA_TYPE');
  const encoded = '{"text":"' + '\\ud83d\\ude00'.repeat(2000) + '"}';
  const unicode = await note(tech, '', { body: encoded });
  assert.equal(unicode.status, 201);
  assert.equal((await unicode.json()).details.text, '😀'.repeat(2000));
  const results = await Promise.all(Array.from({ length: 6 }, (_, i) => note(i % 2 ? manager : tech, ' repeat ')));
  const appended = await Promise.all(results.map(async (res, i) => {
    assert.equal(res.status, 201);
    const row = await res.json();
    assert.equal(row.actorId, (i % 2 ? manager : tech).id);
    assert.deepEqual(row.details, { text: 'repeat' });
    return row;
  }));
  assert.deepEqual(appended.map((row) => row.sequence).sort((a, b) => a - b), [6, 7, 8, 9, 10, 11]);
  const before = await records.findOne({ _id: id });
  assert.equal(before.version, 11);
  assert.equal(before.updatedAt.toISOString(), appended.find((row) => row.sequence === 11).occurredAt);
  const history = await (await timeline(manager)).json();
  await db.command({ collMod: 'serviceEvents', validator: { type: { $ne: 'noteAdded' } } });
  await problem(await note(manager, 'must roll back'), 500, 'INTERNAL_ERROR');
  assert.deepEqual(await records.findOne({ _id: id }), before);
  assert.deepEqual(await (await timeline(manager)).json(), history);
  assert.equal(await events.countDocuments({ serviceRecordId: id, type: 'noteAdded' }), 7);
  for (const method of ['PATCH', 'DELETE']) assert.equal((await call(`${base}/${id}/notes`, manager, { method, headers: csrf })).status, 404);
  const tooLarge = await call(base, manager, { method: 'POST', headers: { ...csrf, 'Content-Type': 'application/json' }, body: JSON.stringify({ description: 'x'.repeat(4096) }) });
  await problem(tooLarge, 413, 'BODY_TOO_LARGE');
});

test('unassignment wins against a note already authorized in an older snapshot', { timeout: 45000 }, async (t) => {
  const { runtime, db, records, events, id, manager, tech, call, note, timeline } = await fixture(t);
  const observed = Promise.withResolvers();
  const resume = Promise.withResolvers();
  let reads = 0;
  const pairedDb = { client: db.client, collection(name) {
    const collection = db.collection(name);
    if (name !== 'assignments') return collection;
    return { aggregate(pipeline, options) {
      const cursor = collection.aggregate(pipeline, options);
      return { async toArray() {
        const rows = await cursor.toArray();
        if (++reads === 1) { observed.resolve(rows); await resume.promise; }
        return rows;
      } };
    } };
  } };
  const paired = await listen(createApp(undefined, { ...runtime.deps, db: pairedDb }), '127.0.0.1', 0);
  const pending = note(tech, 'stale authorization', { port: paired.port });
  try {
    assert.equal((await Promise.race([observed.promise, pending.then(() => [])])).length, 1);
    const res = await call(`${base}/${id}/assignments/${tech.id}`, manager, { method: 'DELETE', headers: csrf });
    assert.equal(res.status, 204);
    resume.resolve();
    await problem(await pending, 404, 'SERVICE_NOT_FOUND');
    assert.equal(reads, 2);
  } finally {
    resume.resolve();
    await pending.catch(() => undefined);
    await closeHttp(paired.server);
  }
  await problem(await timeline(tech), 404, 'SERVICE_NOT_FOUND');
  assert.equal((await records.findOne({ _id: id })).version, 5);
  assert.equal(await events.countDocuments({ serviceRecordId: id, type: 'noteAdded' }), 0);
  assert.equal((await (await timeline(manager)).json()).items.at(-1).type, 'technicianUnassigned');
});
