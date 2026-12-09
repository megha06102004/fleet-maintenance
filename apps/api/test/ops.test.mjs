import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { test } from 'node:test';
import { createApp } from '../src/app.ts';
import { closeHttp, listen } from '../src/http.ts';

const origin = 'http://127.0.0.1:5173';

function delayedPrimary(signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve({ ok: 1 }), 80);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      const error = new Error('The readiness probe was cancelled.');
      error.name = 'AbortError';
      reject(error);
    }, { once: true });
  });
}

function sendCompletedBody(port, body) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port,
      path: '/api/v1/ready',
      method: 'GET',
      headers: {
        'content-type': 'application/octet-stream',
        'content-length': Buffer.byteLength(body),
      },
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({
        status: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('a completed request body still receives its readiness result', async () => {
  let signal;
  const db = {
    collection() {
      return {};
    },
    command(command, options) {
      assert.deepEqual(command, { ping: 1 });
      assert.equal(options.readPreference, 'primary');
      signal = options.signal;
      return delayedPrimary(options.signal);
    },
  };
  const app = createApp(undefined, { db, origin, secure: false });
  let requestClosed;
  const { server, port } = await listen((request, response) => {
    requestClosed = once(request, 'close');
    request.resume();
    app(request, response);
  }, '127.0.0.1', 0);
  try {
    const result = await sendCompletedBody(port, 'fully-read-body');
    await requestClosed;
    assert.equal(signal.aborted, false);
    assert.equal(result.status, 200);
    assert.equal(result.headers['cache-control'], 'no-store');
    assert.equal(result.headers['content-type'].split(';')[0], 'application/json');
    assert.deepEqual(JSON.parse(result.body), { status: 'ready' });
  } finally {
    await closeHttp(server);
  }
});

const requestId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function call(port, path, { method = 'GET', headers = {} } = {}) {
  return fetch(`http://127.0.0.1:${port}${path}`, { method, headers, signal: AbortSignal.timeout(4000) });
}

test('readiness stays distinct from liveness and correlates API responses', async () => {
  const { server, port } = await listen(createApp(), '127.0.0.1', 0);
  try {
    const health = await call(port, '/api/v1/health', { headers: { 'X-Request-ID': 'client-supplied' } });
    const ready = await call(port, '/api/v1/ready');
    const head = await call(port, '/api/v1/health', { method: 'HEAD' });
    const missing = await call(port, '/api/v1/missing');
    const queried = await call(port, '/api/v1/ready?flag=1');
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: 'ok' });
    assert.equal(health.headers.get('cache-control'), 'no-store');
    assert.match(health.headers.get('x-request-id'), requestId);
    assert.notEqual(health.headers.get('x-request-id'), 'client-supplied');
    assert.equal(ready.status, 503);
    assert.equal(ready.headers.get('content-type').split(';')[0], 'application/problem+json');
    assert.equal(ready.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await ready.json(), {
      type: 'about:blank', title: 'Service Unavailable', status: 503, code: 'NOT_READY', detail: 'The service is not ready.',
    });
    assert.match(ready.headers.get('x-request-id'), requestId);
    assert.notEqual(health.headers.get('x-request-id'), ready.headers.get('x-request-id'));
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
    assert.match(head.headers.get('x-request-id'), requestId);
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: 'API route not found' });
    assert.match(missing.headers.get('x-request-id'), requestId);
    assert.equal(queried.status, 400);
    assert.equal((await queried.json()).code, 'INVALID_QUERY');
  } finally {
    await closeHttp(server);
  }
});

test('a stalled database returns not ready within the probe deadline while liveness stays up', async () => {
  const { createServer } = await import('node:net');
  const { createAuthRuntime } = await import('../src/auth/runtime.ts');
  const stalled = createServer((socket) => socket.resume());
  const listening = once(stalled, 'listening');
  stalled.listen(0, '127.0.0.1');
  await listening;
  const address = stalled.address();
  const runtime = createAuthRuntime({
    MONGODB_URI: `mongodb://127.0.0.1:${address.port}/?replicaSet=rs0&directConnection=true`,
    MONGODB_DATABASE: 'fleet_ready_stall',
    APP_ORIGIN: origin,
  });
  const { server, port } = await listen(createApp(undefined, runtime.deps), '127.0.0.1', 0);
  try {
    const healthStarted = Date.now();
    const health = await call(port, '/api/v1/health');
    assert.equal(health.status, 200);
    assert.ok(Date.now() - healthStarted < 500);
    const started = Date.now();
    const ready = await call(port, '/api/v1/ready');
    const elapsed = Date.now() - started;
    assert.equal(ready.status, 503);
    assert.equal((await ready.json()).code, 'NOT_READY');
    assert.ok(elapsed < 2200, `readiness waited ${elapsed}ms`);
    const stillLive = await call(port, '/api/v1/health');
    assert.equal(stillLive.status, 200);
    assert.deepEqual(await stillLive.json(), { status: 'ok' });
  } finally {
    await closeHttp(server);
    await runtime.close();
    stalled.close();
  }
});

test('unexpected API errors and early response close emit one redacted record', async () => {
  const express = (await import('express')).default;
  const { apiErrorBoundary, correlateRequests } = await import('../src/ops/correlation.ts');
  const app = express();
  const api = express.Router({ caseSensitive: true });
  api.use(correlateRequests());
  api.get('/v1/boom', () => {
    throw new Error('mongodb://user:secret@127.0.0.1/fleet_private');
  });
  let started;
  const handling = new Promise((resolve) => {
    started = resolve;
  });
  let streaming;
  const wroteHeaders = new Promise((resolve) => {
    streaming = resolve;
  });
  api.get('/v1/hang', () => {
    started();
    return new Promise(() => undefined);
  });
  api.get('/v1/stream', (_request, response) => {
    response.status(200).type('text/csv');
    response.write('registration,odometer\n');
    streaming();
  });
  app.use('/api', api);
  app.use('/api', apiErrorBoundary);
  const records = [];
  const originalError = console.error;
  const originalInfo = console.info;
  console.error = (line) => records.push(String(line));
  console.info = (line) => records.push(String(line));
  const { server, port } = await listen(app, '127.0.0.1', 0);
  try {
    const failed = await call(port, '/api/v1/boom');
    const failedBody = await failed.json();
    assert.equal(failed.status, 500);
    assert.equal(failedBody.code, 'INTERNAL_ERROR');
    assert.equal(JSON.stringify(failedBody).includes('secret'), false);
    const hang = httpRequest({ host: '127.0.0.1', port, path: '/api/v1/hang' });
    hang.on('error', () => undefined);
    hang.end();
    await handling;
    hang.destroy();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const stream = httpRequest({ host: '127.0.0.1', port, path: '/api/v1/stream' });
    stream.on('error', () => undefined);
    stream.on('response', (response) => {
      response.on('data', () => undefined);
    });
    stream.end();
    await wroteHeaders;
    stream.destroy();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const parsed = records.map((line) => JSON.parse(line));
    const byRequest = Map.groupBy(parsed, (record) => record.requestId);
    assert.equal(byRequest.size, 3);
    assert.equal([...byRequest.values()].every((group) => group.length === 1), true);
    const failedRecord = parsed.find((record) => record.requestId === failed.headers.get('x-request-id'));
    const closed = parsed.find((record) => record.event === 'response_closed' && record.route === '/api/v1/hang');
    const streamed = parsed.find((record) => record.route === '/api/v1/stream');
    assert.equal(failedRecord.event, 'request_failed');
    assert.equal(failedRecord.level, 'error');
    assert.equal(failedRecord.status, 500);
    assert.equal(closed.level, 'info');
    assert.equal(closed.status, undefined);
    assert.equal(streamed.event, 'response_closed');
    assert.equal(streamed.level, 'info');
    assert.equal(streamed.status, 200);
    assert.equal(parsed.filter((record) => record.level === 'error').length, 1);
    assert.equal(parsed.every((record) => !JSON.stringify(record).includes('secret')), true);
    assert.equal(parsed.every((record) => !JSON.stringify(record).includes('?')), true);
  } finally {
    console.error = originalError;
    console.info = originalInfo;
    await closeHttp(server);
  }
});

test('restricted runtime role answers a primary ping without a migration', {
  skip: process.env.MONGODB_AUTH_TEST_URI ? false : 'set MONGODB_AUTH_TEST_URI to the local authenticated replica-set fixture',
  timeout: 30000,
}, async () => {
  const { execFile } = await import('node:child_process');
  const { randomBytes, randomUUID } = await import('node:crypto');
  const { promisify } = await import('node:util');
  const { MongoClient } = await import('mongodb');
  const { runtimeRoleName } = await import('../src/db/runtime-role.ts');
  const { createAuthRuntime } = await import('../src/auth/runtime.ts');
  const exec = promisify(execFile);
  const adminUrl = new URL(process.env.MONGODB_AUTH_TEST_URI);
  assert.equal(adminUrl.hostname, '127.0.0.1');
  assert.equal(adminUrl.port, '37119');
  const name = `fleet_ready_${randomUUID().replaceAll('-', '')}`;
  const user = `ready_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const password = randomBytes(18).toString('base64url');
  const admin = new MongoClient(adminUrl.toString(), { serverSelectionTimeoutMS: 5000 });
  let runtime;
  try {
    await admin.connect();
    const db = admin.db(name);
    const childEnv = { ...process.env, MONGODB_URI: adminUrl.toString(), MONGODB_DATABASE: name };
    await exec(process.execPath, ['src/db/migrate.ts'], { cwd: new URL('../', import.meta.url), env: childEnv, timeout: 20000 });
    await exec(process.execPath, ['src/db/provision-role.ts'], { cwd: new URL('../', import.meta.url), env: childEnv, timeout: 20000 });
    await db.command({ createUser: user, pwd: password, roles: [{ role: runtimeRoleName, db: name }] });
    const runtimeUrl = new URL(adminUrl);
    runtimeUrl.username = user;
    runtimeUrl.password = password;
    runtimeUrl.pathname = `/${name}`;
    runtimeUrl.searchParams.set('authSource', name);
    runtime = createAuthRuntime({ MONGODB_URI: runtimeUrl.toString(), MONGODB_DATABASE: name, APP_ORIGIN: origin });
    const { server, port } = await listen(createApp(undefined, runtime.deps), '127.0.0.1', 0);
    try {
      const ready = await call(port, '/api/v1/ready');
      assert.equal(ready.status, 200);
      assert.deepEqual(await ready.json(), { status: 'ready' });
      assert.equal(ready.headers.get('cache-control'), 'no-store');
      const health = await call(port, '/api/v1/health');
      assert.deepEqual(await health.json(), { status: 'ok' });
    } finally {
      await closeHttp(server);
    }
  } finally {
    await runtime?.close();
    try { await admin.db(name).command({ dropUser: user }); } catch { /* setup may have failed */ }
    try { await admin.db(name).command({ dropRole: runtimeRoleName }); } catch { /* role may be absent */ }
    try { await admin.db(name).dropDatabase(); } finally { await admin.close(); }
  }
});
