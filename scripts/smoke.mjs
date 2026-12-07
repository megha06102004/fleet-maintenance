import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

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
      env: { ...process.env, HOST: '127.0.0.1', PORT: '0', WEB_PORT: '0' },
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
      const health = await get('/api/v1/health');
      assert.equal(health.status, 200);
      assert.match(health.headers.get('content-type'), /^application\/json\b/);
      assert.deepEqual(await health.json(), { status: 'ok' });
      assert.equal(health.headers.get('cache-control'), 'no-store');

      for (const [path, method] of [['/api', 'GET'], ['/api/v1/missing', 'GET'], ['/api/v1/health', 'POST']]) {
        const missing = await get(path, { method, headers: { Accept: 'text/html' } });
        assert.equal(missing.status, 404);
        assert.match(missing.headers.get('content-type'), /^application\/json\b/);
        assert.deepEqual(await missing.json(), { error: 'API route not found' });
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
      assert.match(await browserEntry.text(), /\/api\/v1\/health/);
    } finally {
      clearTimeout(startup);
      lines.close();
      child.kill();
      await closed;
    }
  });
}
