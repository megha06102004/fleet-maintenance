import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const liveFunnel = 'https://undergod.taile60cea.ts.net:8443';
const splitFunnel = 'https://undergod.taile60cea.ts.net:10000';

function matchesApiPath(source, path) {
  const pattern = `^${source.replace(/:[^/]*\*/g, '(.+)')}$`;
  return new RegExp(pattern).test(path);
}

test('Vercel rewrites only the API onto the unused Funnel port', async () => {
  const config = JSON.parse(await readFile(new URL('vercel.json', root), 'utf8'));
  assert.equal(config.outputDirectory, 'apps/web/dist');
  assert.equal(config.rewrites.length, 1);
  const rewrite = config.rewrites[0];
  assert.equal(rewrite.source, '/api/v1/:path*');
  assert.equal(rewrite.destination, `${splitFunnel}/api/v1/:path*`);
  assert.equal(rewrite.destination.includes(liveFunnel), false);
  for (const path of [
    '/api/v1/health',
    '/api/v1/ready',
    '/api/v1/auth/login',
    '/api/v1/service-records/export.csv',
    '/api/v1/alerts/overdue/000000000000000000000001/dismiss',
  ]) {
    assert.equal(matchesApiPath(rewrite.source, path), true, path);
  }
  assert.equal(matchesApiPath(rewrite.source, '/'), false);
});

test('systemd unit is an isolated loopback service', async () => {
  const unit = await readFile(new URL('deploy/split/fleet-api.service', root), 'utf8');
  assert.match(unit, /^User=fleet-split$/m);
  assert.match(unit, /^WorkingDirectory=\/opt\/fleet-split$/m);
  assert.match(unit, /^Environment=HOST=127\.0\.0\.1$/m);
  assert.match(unit, /^Environment=PORT=3011$/m);
  assert.equal(unit.includes('3010'), false);
  assert.equal(unit.includes('8443'), false);
  assert.equal(/docker/i.test(unit), false);
});

test('split runbook keeps Atlas narrow and the live demo separate', async () => {
  const runbook = await readFile(new URL('deploy/split/README.md', root), 'utf8');
  assert.match(runbook, /84\.235\.252\.145\/32/);
  assert.match(runbook, /Do not add `0\.0\.0\.0\/0`/);
  assert.match(runbook, /Do not copy the live demo database/);
  assert.match(runbook, /APP_ORIGIN/);
  assert.match(runbook, /exact Vercel origin/);
  assert.match(runbook, /export\.csv/);
  assert.match(runbook, /db:provision-role/);
  const example = await readFile(new URL('deploy/split/api.env.example', root), 'utf8');
  assert.match(example, /REPLACE_WITH_EXACT_VERCEL_ORIGIN/);
  assert.equal(example.includes('mongodb://fleet_runtime:'), false);
});
