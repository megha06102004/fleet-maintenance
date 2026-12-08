import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { get as httpGet } from 'node:http';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

const openapi = JSON.parse(await readFile(new URL('../docs/openapi-v1.json', import.meta.url), 'utf8'));
const healthPath = '/api/v1/health';
const successMedia = 'application/json';
const problemMedia = 'application/problem+json';
const operation = openapi.paths[healthPath].get;
const success = operation.responses['200'];
const problem = operation.responses['400'];
const invalidQuery = {
  type: 'about:blank',
  title: 'Bad Request',
  status: 400,
  code: 'INVALID_QUERY',
  detail: 'This endpoint does not accept query parameters.',
};

test('OpenAPI documents the public health GET response contract', () => {
  assert.equal(openapi.openapi, '3.1.1');
  assert.equal(openapi.servers[0].url, '/');
  assert.deepEqual(operation.security, []);
  assert.deepEqual(operation.parameters ?? [], []);
  assert.equal(success.headers['Cache-Control'].schema.const, 'no-store');
  assert.deepEqual(success.content[successMedia].schema, {
    type: 'object',
    required: ['status'],
    properties: { status: { type: 'string', const: 'ok' } },
    additionalProperties: false,
  });
  assert.equal(problem.content[problemMedia].schema.$ref, '#/components/schemas/Problem');
  const problemSchema = openapi.components.schemas.Problem;
  assert.equal(problemSchema.type, 'object');
  assert.deepEqual(problemSchema.required.toSorted(), Object.keys(invalidQuery).sort());
  for (const key of ['type', 'title', 'code', 'detail']) {
    assert.equal(problemSchema.properties[key].type, 'string');
  }
  assert.equal(problemSchema.properties.status.type, 'integer');
  assert.ok(problemSchema.properties.status.minimum <= 400 && problemSchema.properties.status.maximum >= 400);
});

test('the root launcher declares Vite directly', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const web = JSON.parse(await readFile(new URL('../apps/web/package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.devDependencies.vite, web.devDependencies.vite);
});

for (const [mode, args] of [
  ['development proxy', ['--watch', 'scripts/dev.mjs']],
  ['production origin', ['apps/api/dist/server.js']],
]) {
  test(mode, { timeout: 20_000 }, async () => {
    const child = spawn(process.execPath, args, {
      cwd: new URL('../', import.meta.url),
      env: {
        ...process.env, HOST: '127.0.0.1', PORT: '0', WEB_PORT: '0',
        APP_ORIGIN: undefined, MONGODB_URI: undefined, MONGODB_DATABASE: undefined,
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const closed = once(child, 'close');
    const lines = createInterface({ input: child.stdout });
    const startup = setTimeout(() => lines.close(), 10_000);
    let origin;
    try {
      for await (const line of lines) {
        const match = /^Listening at (http:\/\/127\.0\.0\.1:\d+)$/.exec(line);
        if (match) {
          origin = match[1];
          break;
        }
      }
      clearTimeout(startup);
      assert.ok(origin, `${args.join(' ')} did not start an HTTP listener`);
      const signal = AbortSignal.timeout(8_000);
      const get = (path, init) => fetch(new URL(path, origin), { signal, ...init });
      const mediaType = (response) => response.headers.get('content-type')?.split(';', 1)[0];
      const health = await get(healthPath);
      assert.equal(health.status, 200);
      assert.equal(mediaType(health), successMedia);
      const body = await health.json();
      assert.deepEqual(body, { status: 'ok' });
      assert.deepEqual(body, success.content[mediaType(health)].example);
      assert.equal(health.headers.get('cache-control'), success.headers['Cache-Control'].schema.const);

      // Pass a raw request path so the client does not normalize away the trailing '?'.
      const empty = await new Promise((resolve, reject) => {
        httpGet(origin, { path: `${healthPath}?`, signal }, resolve).on('error', reject);
      });
      assert.equal(empty.statusCode, 200);
      const chunks = [];
      for await (const chunk of empty) chunks.push(chunk);
      assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString()), success.content[successMedia].example);

      for (const query of ['private-name=private-value', 'flag', 'a=1&a=2', '__proto__=present', '=value', '?', `${'&'.repeat(1000)}flag`]) {
        const invalid = await get(`${healthPath}?${query}`, { headers: { Accept: 'text/html' } });
        assert.equal(invalid.status, 400, query);
        assert.equal(mediaType(invalid), problemMedia);
        const body = await invalid.json();
        assert.deepEqual(body, invalidQuery);
        assert.deepEqual(body, problem.content[mediaType(invalid)].example);
      }

      for (const [query, status, media] of [['', 200, successMedia], ['?flag', 400, problemMedia]]) {
        const head = await get(`${healthPath}${query}`, { method: 'HEAD' });
        assert.equal(head.status, status);
        assert.equal(mediaType(head), media);
        assert.equal(await head.text(), '');
      }

      for (const [path, method] of [
        ['/api', 'GET'], ['/api/v1/missing?flag', 'GET'], ['/api/v1/Health?flag', 'GET'], [`${healthPath}?flag`, 'POST'],
      ]) {
        const missing = await get(path, { method, headers: { Accept: 'text/html' } });
        assert.equal(missing.status, 404);
        assert.match(missing.headers.get('content-type'), /^application\/json\b/);
        assert.deepEqual(await missing.json(), { error: 'API route not found' });
      }

      for (const [route, method] of [['login', 'POST'], ['session', 'GET'], ['logout', 'POST']]) {
        const disabled = await get(`/api/v1/auth/${route}`, { method });
        assert.equal(disabled.status, 503);
        assert.equal(mediaType(disabled), problemMedia);
        assert.equal(disabled.headers.get('cache-control'), 'no-store');
        assert.equal((await disabled.json()).code, 'AUTH_UNAVAILABLE');
      }

      const page = await get('/');
      assert.equal(page.status, 200);
      assert.match(page.headers.get('content-type'), /^text\/html\b/);
      const html = await page.text();
      assert.match(html, /<title>Fleet Maintenance<\/title>/);
      assert.match(html, /id="root"/);
      const entryPath = Array.from(html.matchAll(/<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+)"/g)).at(-1)?.[1];
      assert.ok(entryPath, 'HTML must include the React module entry point');
      const browserEntry = await get(entryPath);
      assert.equal(browserEntry.status, 200);
      assert.match(browserEntry.headers.get('content-type'), /javascript/);
      const entry = await browserEntry.text();
      if (mode === 'development proxy') {
        const sessionModule = /from\s+["']([^"']*\/session\.ts(?:\?[^"']*)?)["']/.exec(entry)?.[1];
        assert.ok(sessionModule, 'Vite entry must import the session module');
        const session = await get(new URL(sessionModule, new URL(entryPath, origin)));
        assert.equal(session.status, 200);
        assert.match(session.headers.get('content-type'), /javascript/);
        assert.ok((await session.text()).includes('/api/v1/auth/session'));
      } else {
        assert.ok(entry.includes('/api/v1/auth/session'));
      }
    } finally {
      clearTimeout(startup);
      lines.close();
      child.kill();
      await closed;
    }
  });
}
