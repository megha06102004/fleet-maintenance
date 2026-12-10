import exec from 'k6/execution';
import http from 'k6/http';
import { check } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

const iterationCap = 60;
const warmupCap = 10;
const iterations = Number(__ENV.ITERATIONS);
const warmup = Number(__ENV.WARMUP);
const workload = __ENV.WORKLOAD;
const base = __ENV.BASE_URL ?? '';
const origin = /^http:\/\/127\.0\.0\.1:(\d{1,5})$/.exec(base);
const port = origin ? Number(origin[1]) : NaN;
if (!origin || port > 65535) throw new Error('BASE_URL must be an http://127.0.0.1 loopback origin');
if (!Number.isInteger(iterations) || iterations < 1 || iterations > iterationCap) {
  throw new Error('ITERATIONS exceeds the local cap');
}
if (!Number.isInteger(warmup) || warmup < 0 || warmup > warmupCap || warmup >= iterations) {
  throw new Error('WARMUP exceeds the local cap');
}
if (workload !== 'service-list' && workload !== 'dashboard') throw new Error('Unknown workload');

const success = new Trend('success_ms', true);
const failure = new Trend('failure_ms', true);
const failed = new Rate('measured_failed');
const status200 = new Counter('status_200');
const status500 = new Counter('status_500');
const statusOther = new Counter('status_other');
const cookie = open(__ENV.COOKIE_FILE).trim();
const expectedTotal = Number(__ENV.EXPECTED_TOTAL);

export const options = {
  vus: 1,
  iterations,
  maxDuration: __ENV.MAX_DURATION || '8m',
  summaryTrendStats: ['avg', 'med', 'p(95)', 'min', 'max', 'count'],
};

function shape(response) {
  let body;
  try {
    body = response.json();
  } catch {
    return false;
  }
  if (workload === 'service-list') {
    return Array.isArray(body.items) && body.items.length <= 25 && body.total === expectedTotal
      && body.page === 1 && body.limit === 25;
  }
  return typeof body.asOf === 'string' && body.timezone === 'UTC' && body.headline && body.byStatus
    && Array.isArray(body.completionsByWeek) && body.completionsByWeek.length === 8
    && body.byTechnician?.page === 1 && body.byTechnician.limit === 5 && Array.isArray(body.byTechnician.items);
}

export default function () {
  if (exec.scenario.iterationInTest >= iterationCap) exec.test.abort('iteration cap');
  const path = workload === 'service-list'
    ? '/api/v1/service-records?page=1&limit=25&status=due&q=brake-pad'
    : '/api/v1/dashboard?page=1&limit=5';
  const response = http.get(`${__ENV.BASE_URL}${path}`, {
    headers: { Cookie: cookie },
    redirects: 0,
    timeout: __ENV.REQUEST_TIMEOUT || '30s',
    tags: { workload },
  });
  if (response.status === 200) status200.add(1);
  else if (response.status === 500) status500.add(1);
  else statusOther.add(1);
  const ok = check(response, { 'authenticated shape': (value) => value.status === 200 && shape(value) });
  if (exec.scenario.iterationInTest < warmup) return;
  if (ok) success.add(response.timings.duration);
  else failure.add(response.timings.duration);
  failed.add(!ok);
}

export function handleSummary(data) {
  return { [__ENV.SUMMARY_FILE]: JSON.stringify(data) };
}
