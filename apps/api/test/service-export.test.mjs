import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { get } from 'node:http';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { argon2id, hash } from 'argon2';
import { Int32, Long, MongoClient, ObjectId } from 'mongodb';
import { createApp } from '../src/app.ts';
import { closeHttp, listen } from '../src/http.ts';

const exec = promisify(execFile);
const origin = 'http://127.0.0.1:5173';
const path = '/api/v1/service-records/export.csv';
const header = 'serviceRecordId,vehicleId,registration,description,status,createdAt,updatedAt,scheduledAt,completedAt,dueAt\r\n';
const old = new Date('2025-01-01T00:00:00.000Z');
const recent = new Date('2025-03-01T00:00:00.000Z');
const id = (n) => new ObjectId(n.toString(16).padStart(24, '0'));

async function fixture(t, intercept) {
  const uri = process.env.MONGODB_TEST_URI;
  assert.match(uri ?? '', /^mongodb:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/\?replicaSet=rs0&directConnection=true$/);
  const name = `fleet_export_${randomUUID().replaceAll('-', '')}`;
  const client = new MongoClient(uri, { monitorCommands: true, serverSelectionTimeoutMS: 5000 });
  const db = client.db(name);
  let listener;
  let disposable = false;
  t.after(async () => {
    try {
      if (listener) await closeHttp(listener.server);
      if (disposable) await db.dropDatabase();
    } finally { await client.close(); }
  });
  assert.equal((await db.admin().command({ hello: 1 })).isWritablePrimary, true);
  assert.equal((await db.admin().command({ buildInfo: 1 })).version, '8.0.38');
  disposable = true;
  await exec(process.execPath, ['src/db/migrate.ts'], {
    cwd: new URL('../', import.meta.url), env: { ...process.env, MONGODB_URI: uri, MONGODB_DATABASE: name }, timeout: 20000,
  });
  const password = 'Synthetic FM-018 test password';
  const passwordHash = await hash(password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
  await db.collection('users').insertMany(['manager', 'technician'].map((role) => ({
    emailNormalized: `${role}@example.test`, role, passwordHash,
  })));
  const app = createApp(undefined, { db, origin, secure: false });
  listener = await listen((req, res) => {
    if (req.url === path) intercept?.(res);
    app(req, res);
  }, '127.0.0.1', 0);
  const call = (url, cookie, options = {}) => fetch(`http://127.0.0.1:${listener.port}${url}`, {
    signal: AbortSignal.timeout(10000), ...options, headers: { ...(cookie ? { Cookie: cookie } : {}), ...options.headers },
  });
  const login = async (role) => {
    const res = await call('/api/v1/auth/login', undefined, {
      method: 'POST', headers: { Origin: origin, 'X-Fleet-Request': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `${role}@example.test`, password }),
    });
    assert.equal(res.status, 200);
    return res.headers.get('set-cookie').split(';')[0];
  };
  const [manager, tech] = await Promise.all(['manager', 'technician'].map(login));
  const vehicle = (registrationNormalized, archivedAt = null) => db.collection('vehicles').insertOne({
    registrationNormalized, archivedAt, make: 'Make', model: 'Model', odometer: Long.fromNumber(0),
    intervalDays: new Int32(30), intervalDistance: Long.fromNumber(10), createdAt: old, updatedAt: old,
  });
  const record = (n, vehicleId, fields = {}) => ({
    _id: id(n), vehicleId, description: `Service ${n}`, status: 'due', version: new Int32(1), createdAt: old, updatedAt: old, ...fields,
  });
  return { db, client, port: listener.port, manager, tech, call, vehicle, record };
}

async function csv(response) {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/csv; charset=utf-8');
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="service-history.csv"');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.ok(bytes.subarray(0, 3).equals(Buffer.from('ser')));
  return bytes.toString('utf8');
}

test('manager exports all history in ID order with spreadsheet-safe UTF-8 CSV', { timeout: 45000 }, async (t) => {
  const { db, client, manager, tech, call, vehicle, record } = await fixture(t);
  assert.equal((await call(path)).status, 401);
  assert.equal((await call(path, tech)).status, 403);
  assert.equal(await csv(await call(path, manager)), header);
  const { insertedId: archived } = await vehicle('OLD-1', recent);
  const { insertedId: active } = await vehicle('NEW 2');
  const dangling = id(1000);
  const cases = [
    ['Zürich, "check"\r\nline', '"Zürich, ""check""\r\nline"'],
    ['  =1', '"\'  =1"'], ['\u0001+1', '"\'\u0001+1"'], [' -1', '"\' -1"'], [' @value', '"\' @value"'],
    ['\u200b＝1', '"\'\u200b＝1"'], ['＋1', '"\'＋1"'], ['－1', '"\'－1"'], ['＠value', '"\'＠value"'],
    ['\tplain', '"\'\tplain"'], ['\rplain', '"\'\rplain"'], ['\nplain', '"\'\nplain"'],
  ];
  const rows = [record(2, archived, { description: cases[0][0], status: 'completed', createdAt: recent, scheduledAt: recent,
    completedAt: recent, completedOdometer: Long.fromNumber(10) }),
    record(3, active, { status: 'booked', scheduledAt: recent, kind: 'preventive', cycleKey: 'initial', dueAt: old }),
    record(4, dangling, { status: 'in_service' }),
    ...cases.slice(1).map(([description], i) => record(i + 5, active, { description })),
    ...Array.from({ length: 55 }, (_, i) => record(i + 16, active))];
  await db.collection('serviceRecords').insertMany(rows.toReversed());
  const commands = [];
  client.on('commandStarted', (event) => commands.push(event));
  const actual = await csv(await call(`${path}?limit=1`, manager));
  const expected = rows.map((row, i) => {
    const description = i === 0 ? cases[0][1] : i >= 3 && i < cases.length + 2 ? cases[i - 2][1] : `"${row.description}"`;
    const registration = i === 0 ? '"OLD-1"' : i === 2 ? '""' : '"NEW 2"';
    return `${row._id},${row.vehicleId},${registration},${description},${row.status},${row.createdAt.toISOString()},${row.updatedAt.toISOString()},${row.scheduledAt?.toISOString() ?? ''},${row.completedAt?.toISOString() ?? ''},${row.dueAt?.toISOString() ?? ''}\r\n`;
  });
  assert.equal(actual, header + expected.join(''));
  assert.equal(commands.filter((e) => e.command.aggregate === 'serviceRecords').length, 1);
  assert.ok(commands.some((e) => e.commandName === 'getMore' && e.command.collection === 'serviceRecords'));
  const detail = await call(`/api/v1/service-records/${id(2)}`, manager);
  assert.equal(detail.status, 200);
  assert.equal((await detail.json()).description, cases[0][0]);
});

test('disconnect while waiting for drain closes a live MongoDB cursor without fetching another batch', { timeout: 45000 }, async (t) => {
  let response;
  const { db, client, port, manager, record } = await fixture(t, (res) => {
    response = res;
    const ordinaryWrite = res.write.bind(res);
    res.write = (...args) => { ordinaryWrite(...args); return false; };
  });
  await db.collection('serviceRecords').insertMany(Array.from({ length: 60 }, (_, i) => record(i + 1, id(1000))));
  const commands = [];
  client.on('commandStarted', (event) => commands.push(event));

  // Register before the client can disconnect; later await the actual kill command, not close alone.
  const cursorClosed = new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(8000);
    const onSuccess = (event) => {
      if (event.commandName !== 'killCursors') return;
      client.off('commandSucceeded', onSuccess);
      resolve(event.reply);
    };
    signal.addEventListener('abort', () => {
      client.off('commandSucceeded', onSuccess);
      reject(signal.reason);
    }, { once: true });
    client.on('commandSucceeded', onSuccess);
  });
  const req = get({ host: '127.0.0.1', port, path, headers: { Cookie: manager } });
  try {
    const [res] = await once(req, 'response', { signal: AbortSignal.timeout(8000) });
    const [chunk] = await once(res, 'data', { signal: AbortSignal.timeout(8000) });
    assert.equal(chunk.toString(), header);
    assert.equal(response.listenerCount('drain'), 1);
    assert.equal(commands.some((e) => e.commandName === 'getMore'), false);
    res.destroy();
    assert.equal((await cursorClosed).cursorsKilled.length, 1);
    assert.equal(response.listenerCount('drain'), 0);
    assert.equal(commands.some((e) => e.commandName === 'getMore'), false);
  } finally {
    req.destroy();
    await Promise.allSettled([cursorClosed]);
  }
});

test('database failure is JSON before CSV starts and aborts the download after it starts', { timeout: 45000 }, async (t) => {
  let response;
  let hold = true;
  const { db, client, manager, call, record } = await fixture(t, (res) => {
    response = res;
    const write = res.write.bind(res);
    res.write = (...args) => {
      const ready = write(...args);
      return !hold && ready;
    };
  });
  await db.collection('serviceRecords').insertMany(Array.from({ length: 60 }, (_, i) => record(i + 1, id(1000))));
  let cursorId;
  client.on('commandSucceeded', ({ commandName, reply }) => {
    if (commandName === 'aggregate') cursorId = reply.cursor.id;
  });
  const download = await call(path, manager);
  assert.equal(download.status, 200);
  assert.ok(Long.isLong(cursorId) && !cursorId.isZero());
  assert.equal((await db.command({ killCursors: 'serviceRecords', cursors: [cursorId] })).cursorsKilled.length, 1);
  hold = false;
  response.emit('drain');
  await assert.rejects(download.text(), { message: /terminated/i });
  assert.equal(response.writableFinished, false);

  await db.collection('serviceRecords').rename('exportFixture');
  await db.createCollection('serviceRecords', {
    viewOn: 'exportFixture', pipeline: [{ $set: { description: { $toInt: '$description' } } }],
  });
  let aggregateFailed = false;
  client.on('commandFailed', ({ commandName }) => { if (commandName === 'aggregate') aggregateFailed = true; });
  const failure = await call(path, manager);
  assert.equal(failure.status, 500);
  assert.equal(aggregateFailed, true);
  assert.equal(failure.headers.get('content-disposition'), null);
  assert.match(failure.headers.get('content-type'), /^application\/problem\+json/);
  assert.equal(failure.headers.get('cache-control'), 'no-store');
  assert.equal((await failure.json()).code, 'INTERNAL_ERROR');
});

test('export fails closed when authentication is unavailable', async () => {
  const { server, port } = await listen(createApp(), '127.0.0.1', 0);
  try {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('content-disposition'), null);
    assert.equal((await response.json()).code, 'AUTH_UNAVAILABLE');
  } finally {
    await closeHttp(server);
  }
});
