import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { argon2id, hash } from 'argon2';
import { ObjectId } from 'mongodb';
import { createApp } from '../src/app.ts';
import { createAuthRuntime } from '../src/auth/runtime.ts';
import { closeHttp, listen } from '../src/http.ts';

const exec = promisify(execFile);
const origin = 'http://127.0.0.1:5173';
const csrf = { 'X-Fleet-Request': '1', Origin: origin };
const base = '/api/v1/vehicles';
const endpoint = `${base}/odometer-import`;
const header = 'registration,odometer\n';

async function fixture(t) {
  const uri = process.env.MONGODB_TEST_URI;
  assert.match(uri ?? '', /^mongodb:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/\?replicaSet=rs0&directConnection=true$/);
  const env = { MONGODB_URI: uri, MONGODB_DATABASE: `fleet_import_${randomUUID().replaceAll('-', '')}`, APP_ORIGIN: origin };
  const runtime = createAuthRuntime(env);
  const { db } = runtime.deps;
  let listener;
  let disposable = false;
  t.after(async () => {
    try {
      if (listener) await closeHttp(listener.server);
      if (disposable) await db.dropDatabase();
    } finally { await runtime.close(); }
  });
  assert.equal((await db.admin().command({ hello: 1 })).isWritablePrimary, true);
  assert.equal((await db.admin().command({ buildInfo: 1 })).version, '8.0.38');
  disposable = true;
  await exec(process.execPath, ['src/db/migrate.ts'], {
    cwd: new URL('../', import.meta.url), env: { ...process.env, ...env }, timeout: 20000,
  });
  const password = 'Synthetic FM-017 test password';
  const passwordHash = await hash(password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
  await db.collection('users').insertMany(['manager', 'technician'].map((role) => ({
    emailNormalized: `${role}@example.test`, role, passwordHash,
  })));
  listener = await listen(createApp(undefined, runtime.deps), '127.0.0.1', 0);
  const call = (path, options) => fetch(`http://127.0.0.1:${listener.port}${path}`, { signal: AbortSignal.timeout(10000), ...options });
  const json = (path, method, data, cookie) => call(path, {
    method, headers: { ...csrf, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(data),
  });
  const login = async (role) => {
    const response = await json('/api/v1/auth/login', 'POST', { email: `${role}@example.test`, password });
    assert.equal(response.status, 200);
    return { id: (await response.json()).id, cookie: response.headers.get('set-cookie').split(';')[0] };
  };
  const [manager, tech] = await Promise.all(['manager', 'technician'].map(login));
  const seed = async (registration, intervalDistance = 100, odometer = 10) => {
    const response = await json(base, 'POST', { registration, make: 'Make', model: 'Model', odometer, intervalDays: 30, intervalDistance }, manager.cookie);
    assert.equal(response.status, 201);
    return new ObjectId((await response.json()).id);
  };
  const upload = (body, headers = {}) => call(endpoint, { method: 'POST', body, headers: {
    ...csrf, Cookie: manager.cookie, 'Content-Type': 'text/csv', ...headers,
  } });
  const patch = (id, odometer) => json(`${base}/${id}`, 'PATCH', { odometer }, manager.cookie);
  const rename = (id, registration) => json(`${base}/${id}`, 'PATCH', { registration }, manager.cookie);
  const stored = (id) => db.collection('vehicles').findOne({ _id: id });
  const manual = (vehicleId) => db.collection('odometerReadings').find({ vehicleId, source: 'manual' }).sort({ value: 1 }).toArray();
  const chunked = (chunks, end = true) => new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: listener.port, path: endpoint, method: 'POST', headers: {
      ...csrf, Cookie: manager.cookie, 'Content-Type': 'text/csv', 'Transfer-Encoding': 'chunked',
    } }, (res) => {
      const parts = [];
      res.on('data', (part) => parts.push(part));
      res.on('end', () => {
        resolve({ status: res.statusCode, code: JSON.parse(Buffer.concat(parts).toString()).code });
        if (!end) req.destroy();
      });
      res.on('error', reject);
    });
    req.setTimeout(5000, () => req.destroy(new Error('CSV response timed out')));
    req.on('error', reject);
    for (const chunk of chunks) req.write(chunk);
    if (end) req.end();
  });
  return { db, manager, tech, upload, seed, patch, rename, stored, manual, call, chunked };
}

const outcome = (row, status, code) => ({ row, status, ...(code ? { code } : {}) });
async function problem(response, status, code) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal((await response.json()).code, code);
}

async function result(response) {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response.json();
}

test('CSV applies repeated registrations in file order and retries against committed mileage', { timeout: 45000 }, async (t) => {
  const { db, manager, upload, seed, rename, stored, manual, call } = await fixture(t);
  const first = await seed('FLEET 7', 5);
  const archived = await seed('OLD-2');
  assert.equal((await call(`${base}/${archived}/archive`, { method: 'POST', headers: { ...csrf, Cookie: manager.cookie } })).status, 200);
  const csv = '\uFEFFregistration,odometer\r\n" fleet   7 "," 15 "\r\nFLEET 7,14\nFLEET 7,15\n'
    + '\nMISSING,20\nOLD-2,9007199254740991\nFLEET 7,090\n"FLEET,\r\n""7""",17\nFLEET 7,17,x\nFLEET 7,17';
  const response = await result(await upload(csv, { 'Content-Type': 'text/csv; charset="UTF-8"' }));
  const rows = [outcome(2, 'updated'), outcome(3, 'rejected', 'ODOMETER_REGRESSION'), outcome(4, 'unchanged'),
    outcome(5, 'rejected', 'INVALID_ODOMETER_ROW'), outcome(6, 'rejected', 'VEHICLE_NOT_FOUND'), outcome(7, 'updated'),
    outcome(8, 'rejected', 'INVALID_ODOMETER_ROW'), outcome(9, 'rejected', 'INVALID_ODOMETER_ROW'),
    outcome(10, 'rejected', 'INVALID_ODOMETER_ROW'), outcome(11, 'updated')];
  assert.deepEqual(response, { rows, updated: 3, unchanged: 1, rejected: 6 });
  assert.equal((await stored(first)).odometer, 17);
  assert.equal((await stored(archived)).odometer, Number.MAX_SAFE_INTEGER);
  assert.ok((await stored(archived)).archivedAt);
  assert.deepEqual(await db.collection('serviceRecords').find({ vehicleId: archived }).toArray(), []);
  const history = await manual(first);
  assert.deepEqual(history.map(({ value }) => value), [15, 17]);
  assert.ok(history.every(({ actorId, effectiveAt, recordedAt }) => `${actorId}` === manager.id && +effectiveAt === +recordedAt));
  const due = await db.collection('serviceRecords').findOne({ vehicleId: first, kind: 'preventive' });
  assert.deepEqual(due.dueAt, history[0].recordedAt);
  assert.equal(await db.collection('serviceEvents').countDocuments({ serviceRecordId: due._id, actorId: null, type: 'created' }), 1);
  const before = await stored(first);
  const retried = await result(await upload(csv));
  for (const i of [0, 1, 2]) rows[i] = outcome(i + 2, 'rejected', 'ODOMETER_REGRESSION');
  rows[5] = outcome(7, 'unchanged');
  rows[9] = outcome(11, 'unchanged');
  assert.deepEqual(retried, { rows, updated: 0, unchanged: 2, rejected: 8 });
  assert.deepEqual(await stored(first), before);
  assert.deepEqual(await manual(first), history);
  const invalid = ['-0', '+1', '1e2', '1.5', '9007199254740992'];
  const numeric = await result(await upload(header + invalid.map((n) => `FLEET 7,${n}`).join('\n')));
  assert.deepEqual(numeric.rows, invalid.map((_, i) => outcome(i + 2, 'rejected', 'INVALID_ODOMETER_ROW')));
  assert.deepEqual(await result(await upload(`${header}FLEET 7,0`)), { rows: [outcome(2, 'rejected', 'ODOMETER_REGRESSION')], updated: 0, unchanged: 0, rejected: 1 });
  assert.equal((await rename(first, 'RENAMED 7')).status, 200);
  assert.deepEqual((await result(await upload(`${header}FLEET 7,18`))).rows, [outcome(2, 'rejected', 'VEHICLE_NOT_FOUND')]);
  const replacement = await seed('FLEET 7');
  assert.deepEqual((await result(await upload(`${header}FLEET 7,18`))).rows, [outcome(2, 'updated')]);
  assert.equal((await stored(replacement)).odometer, 18);
  assert.equal((await stored(first)).odometer, 17);
  assert.deepEqual(await manual(first), history);
});

test('whole-file CSV preflight and upload limits run after manager authorization', { timeout: 45000 }, async (t) => {
  const { tech, upload, seed, stored, manual, chunked } = await fixture(t);
  const id = await seed('CAP 1');
  const prefix = `${header}CAP 1,11\n`;
  await problem(await upload(prefix, { Cookie: '', 'Content-Type': 'application/json' }), 401, 'INVALID_SESSION');
  await problem(await upload(prefix, { Cookie: tech.cookie }), 403, 'FORBIDDEN');
  await problem(await upload(prefix, { 'X-Fleet-Request': '0' }), 403, 'CSRF_REJECTED');
  await problem(await upload(prefix, { Origin: 'http://127.0.0.1:9999' }), 403, 'CSRF_REJECTED');
  for (const headers of [{ 'Content-Type': 'text/plain' }, { 'Content-Type': 'text/csv; charset=latin1' }, { 'Content-Encoding': 'gzip' }]) {
    await problem(await upload(prefix, headers), 415, 'UNSUPPORTED_CSV_MEDIA_TYPE');
  }
  for (const body of ['', header, `registration,mileage\nCAP 1,11`, `${prefix}CAP 1,"13`, `${prefix}CAP 1,"13"x`,
    `${prefix}CAP" 1,13`, `${prefix}CAP 1,13\rCAP 1,15`, Buffer.concat([Buffer.from(prefix), Buffer.from([0xc0, 0x80])])]) {
    await problem(await upload(body), 400, 'INVALID_ODOMETER_CSV');
  }
  const row = 'CAP 1,11\n';
  await problem(await upload(header + row.repeat(251)), 413, 'ODOMETER_CSV_TOO_LARGE');
  const capPrefix = Buffer.from(`\uFEFF${prefix}CAP 1,`);
  const exact = Buffer.concat([capPrefix, Buffer.alloc(65536 - capPrefix.length, 0x20)]);
  await problem(await upload(Buffer.concat([exact, Buffer.from(' ')])), 413, 'ODOMETER_CSV_TOO_LARGE');
  assert.deepEqual(await chunked([exact.subarray(0, 32768), exact.subarray(32768), ' '], false), { status: 413, code: 'ODOMETER_CSV_TOO_LARGE' });
  assert.equal((await stored(id)).odometer, 10);
  assert.deepEqual(await manual(id), []);
  assert.deepEqual(await result(await upload(exact)), {
    rows: [outcome(2, 'updated'), outcome(3, 'rejected', 'INVALID_ODOMETER_ROW')], updated: 1, unchanged: 0, rejected: 1,
  });
  const maxRows = await result(await upload(header + row.repeat(250)));
  assert.equal(maxRows.unchanged, 250);
  assert.equal(maxRows.rows.at(-1).row, 251);
});

test('a failed CSV audit rolls back one row; later rows and concurrent PATCH remain monotonic', { timeout: 45000 }, async (t) => {
  const { db, upload, seed, patch, stored, manual } = await fixture(t);
  const rollback = await seed('ROLL 1', 5);
  const good = await seed('GOOD 1');
  const before = await stored(rollback);
  await db.command({ collMod: 'serviceEvents', validator: { $jsonSchema: { required: ['rollbackProbe'] } } });
  assert.deepEqual(await result(await upload(`${header}GOOD 1,11\nROLL 1,15\nGOOD 1,12`)), {
    rows: [outcome(2, 'updated'), outcome(3, 'rejected', 'ODOMETER_WRITE_FAILED'), outcome(4, 'updated')],
    updated: 2, unchanged: 0, rejected: 1,
  });
  assert.deepEqual(await stored(rollback), before);
  assert.deepEqual(await manual(rollback), []);
  assert.equal(await db.collection('serviceRecords').countDocuments({ vehicleId: rollback }), 0);
  assert.equal(await db.collection('serviceEvents').countDocuments(), 0);
  const [csv, direct] = await Promise.all([upload(`${header}GOOD 1,20\nGOOD 1,24`), patch(good, 22)]);
  assert.ok([200, 409].includes(direct.status));
  const { rows } = await result(csv);
  assert.ok(['updated', 'rejected'].includes(rows[0].status));
  if (rows[0].status === 'rejected') assert.equal(rows[0].code, 'ODOMETER_REGRESSION');
  assert.deepEqual(rows[1], outcome(3, 'updated'));
  assert.equal((await stored(good)).odometer, 24);
  const expected = [11, 12, ...(rows[0].status === 'updated' ? [20] : []), ...(direct.status === 200 ? [22] : []), 24];
  assert.deepEqual((await manual(good)).map(({ value }) => value), expected);
});
