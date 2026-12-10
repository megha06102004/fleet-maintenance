import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { cpus, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { argon2id, hash } from 'argon2';
import { BSON, Int32, Long, MongoClient, ObjectId } from 'mongodb';
import { createApp } from '../src/app.ts';
import { createAuthRuntime } from '../src/auth/runtime.ts';
import { runtimeRoleName } from '../src/db/runtime-role.ts';
import { closeHttp, listen } from '../src/http.ts';
import { readDashboard } from '../src/dashboard/report.ts';
import { searchServiceRecords } from '../src/services/search.ts';

const exec = promisify(execFile);
const pinnedK6 = join(process.env.HOME, '.local/state/fleet-maintenance/tooling/k6-v2.0.0/k6');
const measuredCap = 50;
const warmupCap = 10;
const dashboardFailureCap = 2;
const explainBudgetMs = 8000;
const warmupIterations = Number(process.env.PERF_WARMUP ?? 10);
const measuredIterations = Number(process.env.PERF_MEASURED ?? 50);
const passes = Number(process.env.PERF_PASSES ?? 2);
const scales = (process.env.PERF_SCALES ?? '1,100').split(',').map(Number);
const selectedWorkloads = new Set((process.env.PERF_WORKLOADS ?? 'service-list,dashboard').split(',').filter(Boolean));
const token = 'brake-pad';
const anchor = new Date();
const weekMs = 7 * 24 * 60 * 60 * 1000;
const dayMs = 24 * 60 * 60 * 1000;

async function step(label, work) {
  try {
    return await work();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'failed';
    throw new Error(`${label}: ${redact(message).slice(0, 180)}`, { cause: error });
  }
}

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

function redact(value) {
  return String(value)
    .replace(/mongodb(?:\+srv)?:\/\/\S+/gi, 'mongodb://redacted')
    .replace(/fleet_session=[A-Za-z0-9]+/g, 'fleet_session=redacted');
}

function hexId(prefix, index) {
  return ObjectId.createFromHexString(prefix + index.toString(16).padStart(24 - prefix.length, '0'));
}

function loopbackAdminUrl(value) {
  let url;
  try {
    url = new URL(value ?? '');
  } catch {
    throw new Error('Set MONGODB_AUTH_TEST_URI to an explicit loopback rs0 URI');
  }
  if (url.protocol !== 'mongodb:' || url.hostname !== '127.0.0.1' || url.searchParams.get('replicaSet') !== 'rs0' || url.searchParams.get('directConnection') !== 'true') {
    throw new Error('The benchmark accepts only an explicit 127.0.0.1 rs0 direct connection');
  }
  return url;
}

async function k6Binary() {
  const bin = process.env.K6_BIN || pinnedK6;
  const { stdout } = await exec(bin, ['version'], { timeout: 10000 });
  if (!stdout.includes('v2.0.0')) throw new Error('K6_BIN must be official k6 2.0.0');
  return bin;
}

async function insertBatches(collection, total, make) {
  const size = 1000;
  for (let start = 0; start < total; start += size) {
    const end = Math.min(total, start + size);
    const batch = [];
    for (let index = start; index < end; index += 1) batch.push(make(index));
    await collection.insertMany(batch, { ordered: true });
  }
}

function recordShape(index, vehicleId, at) {
  const status = ['due', 'due', 'booked', 'in_service', 'completed'][index % 5];
  const selective = index % 25 === 0;
  const document = {
    _id: hexId('f0272001', index),
    vehicleId,
    description: selective ? `Selective ${token} inspection ${index}` : `Routine service ${index}`,
    status,
    version: new Int32(1),
    createdAt: at,
    updatedAt: at,
  };
  if (status === 'booked') document.scheduledAt = at;
  if (status === 'completed') {
    document.completedAt = new Date(at.getTime() - (index % 8) * weekMs - 60 * 60 * 1000);
    document.completedOdometer = Long.fromNumber(1000 + (index % 100));
  }
  return document;
}

async function seed(db, scale) {
  const vehicles = 100 * scale;
  const records = 1000 * scale;
  const overdue = 20 * scale;
  const technicians = [0, 1, 2, 3].map((index) => hexId('f0270001', index + 1));
  const managerId = hexId('f0270001', 8);
  const password = randomBytes(18).toString('base64url');
  const passwordHash = await step('hash', () => hash(password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 }));
  await step('users', () => db.collection('users').insertMany([
    { _id: managerId, emailNormalized: 'manager@perf.fleet.example.test', role: 'manager', passwordHash },
    ...technicians.map((id, index) => ({
      _id: id, emailNormalized: `tech-${index}@perf.fleet.example.test`, role: 'technician', passwordHash,
    })),
  ]));
  await step('vehicles', () => insertBatches(db.collection('vehicles'), vehicles, (index) => ({
    _id: hexId('f0271001', index),
    registrationNormalized: `P${String(index + 1).padStart(8, '0')}`,
    make: 'Bench', model: 'Model',
    odometer: Long.fromNumber(1000), intervalDays: new Int32(30), intervalDistance: Long.fromNumber(5000),
    archivedAt: null, createdAt: anchor, updatedAt: anchor,
  })));
  await step('records', () => insertBatches(db.collection('serviceRecords'), records, (index) => recordShape(index, hexId('f0271001', index % vehicles), anchor)));
  await step('overdue', () => insertBatches(db.collection('serviceRecords'), overdue, (index) => ({
    _id: hexId('f0273001', index),
    vehicleId: hexId('f0271001', index),
    description: `Overdue preventive ${index}`,
    status: 'due',
    version: new Int32(1),
    createdAt: anchor,
    updatedAt: anchor,
    kind: 'preventive',
    cycleKey: 'overdue',
    dueAt: new Date(anchor.getTime() - 14 * dayMs),
  })));
  const assignments = [];
  for (let index = 0; index < records; index += 1) {
    const selective = index % 25 === 0;
    const technicianId = selective ? technicians[index % 50 === 0 ? 0 : 1] : technicians[index % 4];
    assignments.push({
      _id: hexId('f0274001', index), serviceRecordId: hexId('f0272001', index), technicianId, assignedAt: anchor,
    });
  }
  for (let index = 0; index < overdue; index += 1) {
    assignments.push({
      _id: hexId('f0275001', index), serviceRecordId: hexId('f0273001', index), technicianId: technicians[0], assignedAt: anchor,
    });
  }
  await step('assignments', () => insertBatches(db.collection('assignments'), assignments.length, (index) => assignments[index]));
  const selective = await db.collection('serviceRecords').countDocuments({ status: 'due', description: { $regex: token, $options: 'i' } });
  const selectiveIds = await db.collection('serviceRecords').find(
    { status: 'due', description: { $regex: token, $options: 'i' } }, { projection: { _id: 1 } },
  ).map((row) => row._id).toArray();
  const assignedSelective = await db.collection('assignments').countDocuments({ technicianId: technicians[0], serviceRecordId: { $in: selectiveIds } });
  return {
    scale, vehicles, records: records + overdue, assignments: assignments.length, selective, assignedSelective, overdue,
    completed: await db.collection('serviceRecords').countDocuments({ status: 'completed' }),
    technicianId: technicians[0], managerId, password,
    emails: { manager: 'manager@perf.fleet.example.test', technician: 'tech-0@perf.fleet.example.test' },
  };
}

async function login(origin, email, password) {
  const response = await fetch(`${origin}/api/v1/auth/login`, {
    method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/json', origin, 'x-fleet-request': '1' },
    body: JSON.stringify({ email, password }),
  });
  if (response.status !== 200) throw new Error(`Login failed with status ${response.status}`);
  const body = await response.json();
  const cookie = response.headers.get('set-cookie')?.split(';')[0];
  if (!cookie?.startsWith('fleet_session=') || (body.role !== 'manager' && body.role !== 'technician')) {
    throw new Error('Login did not return an authenticated session');
  }
  return { cookie, role: body.role };
}

async function expectJson(origin, cookie, path, check) {
  const response = await fetch(`${origin}${path}`, { headers: { cookie }, redirect: 'manual', signal: AbortSignal.timeout(180000) });
  if (response.status !== 200) throw new Error(`Expected 200 from ${path}, received ${response.status}`);
  const body = await response.json();
  if (!check(body)) throw new Error(`Unexpected payload shape from ${path}`);
  return body;
}

function metric(summary, name) {
  return summary.metrics?.[name]?.values;
}

function k6ProcessEnv(scratch, inputs) {
  return {
    PATH: process.env.PATH ?? '',
    HOME: scratch,
    TMPDIR: scratch,
    LANG: 'C',
    K6_NO_USAGE_REPORT: 'true',
    ...inputs,
  };
}

async function measure(bin, scratch, inputs, summaryFile) {
  const started = Date.now();
  await exec(bin, ['run', '--quiet', fileURLToPath(new URL('./read.k6.js', import.meta.url))], {
    env: k6ProcessEnv(scratch, inputs),
    timeout: 8 * 60 * 1000,
  });
  const summary = JSON.parse(await readFile(summaryFile, 'utf8'));
  const success = metric(summary, 'success_ms');
  const failure = metric(summary, 'failure_ms');
  const failed = metric(summary, 'measured_failed');
  return {
    samples: success?.count ?? 0,
    failures: failure?.count ?? 0,
    p50Ms: success?.count ? Math.round(success.med) : undefined,
    p95Ms: success?.count ? Math.round(success['p(95)']) : undefined,
    failureRate: failed?.rate ?? (failure?.count ? 1 : 0),
    failureP50Ms: failure?.count ? Math.round(failure.med) : undefined,
    failureP95Ms: failure?.count ? Math.round(failure['p(95)']) : undefined,
    status200: metric(summary, 'status_200')?.count ?? 0,
    status500: metric(summary, 'status_500')?.count ?? 0,
    statusOther: metric(summary, 'status_other')?.count ?? 0,
    elapsedMs: Date.now() - started,
  };
}

function walk(stage, out = []) {
  if (!stage || typeof stage !== 'object') return out;
  out.push({
    stage: stage.stage,
    nReturned: stage.nReturned,
    keysExamined: stage.keysExamined,
    docsExamined: stage.docsExamined,
  });
  if (stage.inputStage) walk(stage.inputStage, out);
  if (Array.isArray(stage.inputStages)) for (const child of stage.inputStages) walk(child, out);
  return out;
}

function stripCommand(command) {
  const drop = new Set(['lsid', 'txnNumber', 'startTransaction', 'autocommit', 'readConcern', '$clusterTime', 'clusterTime', '$readPreference', 'readPreference', '$db']);
  const copy = {};
  for (const [key, value] of Object.entries(command)) {
    if (!drop.has(key)) copy[key] = value;
  }
  return BSON.EJSON.deserialize(BSON.EJSON.serialize(copy, { relaxed: false }));
}

function stageEnvelope(stage) {
  const operator = Object.keys(stage).find((key) => key.startsWith('$'));
  const body = operator ? stage[operator] : undefined;
  return {
    operator,
    nReturned: stage.nReturned ?? body?.nReturned,
    docsExamined: stage.totalDocsExamined ?? stage.docsExamined ?? body?.totalDocsExamined ?? body?.docsExamined,
    keysExamined: stage.totalKeysExamined ?? stage.keysExamined ?? body?.totalKeysExamined ?? body?.keysExamined,
  };
}

function planSummary(command, explained) {
  const stages = Array.isArray(explained?.stages) ? explained.stages : [];
  const envelopes = stages.map(stageEnvelope);
  const cursor = stages.find((stage) => stage.$cursor)?.$cursor;
  const stats = cursor?.executionStats ?? explained?.executionStats;
  const walked = walk(stats?.executionStages);
  const scans = walked.filter((stage) => stage.stage === 'IXSCAN' || stage.stage === 'COLLSCAN').map((stage) => stage.stage);
  const lookup = envelopes.filter((stage) => stage.operator === '$lookup');
  return {
    collection: command.aggregate,
    hint: typeof command.hint === 'string' ? command.hint : undefined,
    scan: scans[0],
    totalKeysExamined: stats?.totalKeysExamined,
    totalDocsExamined: stats?.totalDocsExamined,
    nReturned: stats?.nReturned,
    blockingSort: walked.some((stage) => stage.stage === 'SORT') || envelopes.some((stage) => stage.operator === '$sort'),
    lookup: lookup.length > 0 || walked.some((stage) => String(stage.stage).includes('LOOKUP')),
    lookupTotals: lookup.map(({ docsExamined, keysExamined, nReturned }) => ({ docsExamined, keysExamined, nReturned })),
    stages: [...walked.map((stage) => stage.stage), ...envelopes.map((stage) => stage.operator)],
    missing: !stats && lookup.length === 0,
  };
}

async function captureCommands(runtimeUri, database, counts, wanted) {
  const commands = [];
  const client = new MongoClient(runtimeUri, {
    monitorCommands: true,
    serverSelectionTimeoutMS: 5000,
    timeoutMS: wanted.dashboard && wanted.scale === 100 ? 3000 : undefined,
  });
  client.on('commandStarted', (event) => {
    if (event.commandName === 'aggregate') commands.push(stripCommand(event.command));
  });
  await client.connect();
  try {
    const db = client.db(database);
    if (wanted.list) {
      await searchServiceRecords(db, { kind: 'assigned', technicianId: counts.technicianId }, {
        q: token, status: 'due', page: 1, limit: 25,
      });
    }
    if (wanted.dashboard && wanted.scale !== 100) {
      await readDashboard(db, anchor, 7, { page: 1, limit: 5 });
    }
  } catch {
    // A bounded capture still keeps commands that were already sent.
  } finally {
    await client.close();
  }
  return commands;
}

async function explainCommand(adminDb, command) {
  try {
    const explained = await adminDb.command({
      explain: {
        aggregate: command.aggregate,
        pipeline: command.pipeline,
        cursor: command.cursor ?? {},
        ...(command.allowDiskUse ? { allowDiskUse: true } : {}),
        ...(command.hint ? { hint: command.hint } : {}),
      },
      verbosity: 'executionStats',
      maxTimeMS: explainBudgetMs,
    });
    return planSummary(command, explained);
  } catch {
    return { collection: command.aggregate, hint: typeof command.hint === 'string' ? command.hint : undefined, missing: true };
  }
}

async function main() {
  if (process.version !== 'v24.23.0') throw new Error('Use Node 24.23.0');
  if (!Number.isInteger(warmupIterations) || warmupIterations < 0 || warmupIterations > warmupCap) {
    throw new Error('Warmup exceeds the local cap');
  }
  if (!Number.isInteger(measuredIterations) || measuredIterations < 1 || measuredIterations > measuredCap) {
    throw new Error('Measured iterations exceed the local cap');
  }
  if (!Number.isInteger(passes) || passes < 1 || passes > 2) throw new Error('Passes must be 1 or 2');
  if (new Set(scales).size !== scales.length) throw new Error('Scales must be unique');
  if (!scales.every((scale) => scale === 1 || scale === 100) || ![...selectedWorkloads].every((workload) => workload === 'service-list' || workload === 'dashboard')) {
    throw new Error('Only the 1x and 100x service-list and dashboard workloads are accepted');
  }
  const wantList = selectedWorkloads.has('service-list');
  const wantDash = selectedWorkloads.has('dashboard');
  if (!wantList && !wantDash) throw new Error('Select at least one workload');
  const bin = await k6Binary();
  const adminUrl = loopbackAdminUrl(process.env.MONGODB_AUTH_TEST_URI);
  const name = `fleet_perf_${randomUUID().replaceAll('-', '')}`;
  const user = `perf_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const password = randomBytes(18).toString('base64url');
  const admin = new MongoClient(adminUrl.toString(), { serverSelectionTimeoutMS: 5000 });
  const scratch = await mkdtemp(join(tmpdir(), 'fleet-perf-'));
  let server;
  let runtime;
  let ownedDatabase = false;
  let ownedUser = false;
  let ownedRole = false;
  try {
    await admin.connect();
    const db = admin.db(name);
    if ((await db.admin().command({ hello: 1 })).isWritablePrimary !== true) throw new Error('Fixture is not a writable primary');
    if (await db.listCollections().hasNext()) throw new Error('The fresh database was not empty');
    ownedDatabase = true;
    const version = (await db.admin().command({ buildInfo: 1 })).version;
    const childEnv = { ...process.env, MONGODB_URI: adminUrl.toString(), MONGODB_DATABASE: name };
    const run = (script) => exec(process.execPath, [script], { cwd: new URL('../', import.meta.url), env: childEnv, timeout: 20000 });
    await run('src/db/migrate.ts');
    await run('src/db/provision-role.ts');
    ownedRole = true;
    await db.command({ createUser: user, pwd: password, roles: [{ role: runtimeRoleName, db: name }] });
    ownedUser = true;
    const results = [];
    let dashboardPipelines = [];
    for (const scale of scales) {
      console.log(`seeding ${scale}x`);
      const counts = await seed(db, scale);
      const reserved = await listen((_request, response) => response.end(), '127.0.0.1', 0);
      const origin = `http://127.0.0.1:${reserved.port}`;
      await closeHttp(reserved.server);
      const runtimeUrl = new URL(adminUrl);
      runtimeUrl.username = user;
      runtimeUrl.password = password;
      runtimeUrl.pathname = `/${name}`;
      runtimeUrl.searchParams.set('authSource', name);
      runtime = createAuthRuntime({ MONGODB_URI: runtimeUrl.toString(), MONGODB_DATABASE: name, APP_ORIGIN: origin });
      server = (await listen(createApp(undefined, runtime.deps), '127.0.0.1', reserved.port)).server;
      const manager = await login(origin, counts.emails.manager, counts.password);
      const technician = await login(origin, counts.emails.technician, counts.password);
      if (manager.role !== 'manager' || technician.role !== 'technician') throw new Error('Roles did not match the seeded accounts');
      if (wantDash) {
        const denied = await fetch(`${origin}/api/v1/dashboard?page=1&limit=5`, { headers: { cookie: technician.cookie }, redirect: 'manual' });
        if (denied.status !== 403) throw new Error('Technician dashboard access was not denied');
      }
      if (wantList) {
        await expectJson(origin, technician.cookie, `/api/v1/service-records?page=1&limit=25&status=due&q=${token}`, (body) => body.total === counts.assignedSelective);
      }
      if (wantDash && scale === 1) {
        const dashboard = await fetch(`${origin}/api/v1/dashboard?page=1&limit=5`, {
          headers: { cookie: manager.cookie }, redirect: 'manual', signal: AbortSignal.timeout(30000),
        });
        if (dashboard.status !== 200) throw new Error(`Expected 200 from dashboard, received ${dashboard.status}`);
        const body = await dashboard.json();
        if (body.completionsByWeek.length !== 8 || body.headline.vehiclesOverdue !== counts.overdue) {
          throw new Error('Unexpected dashboard payload');
        }
      }
      const diagnostic = wantDash && scale === 100;
      const workloads = [
        wantList ? ['service-list', technician.cookie, counts.assignedSelective, measuredIterations, warmupIterations, passes, '30s'] : undefined,
        wantDash ? ['dashboard', manager.cookie, counts.overdue, diagnostic ? dashboardFailureCap : measuredIterations, diagnostic ? 0 : warmupIterations, diagnostic ? 1 : passes, diagnostic ? '180s' : '30s'] : undefined,
      ].filter(Boolean);
      const samples = [];
      for (const [workload, cookie, expected, measured, warmup, repeats, requestTimeout] of workloads) {
        const cookieFile = join(scratch, `${workload}-${scale}.cookie`);
        await writeFile(cookieFile, cookie, { mode: 0o600 });
        const passesResult = [];
        for (let pass = 1; pass <= repeats; pass += 1) {
          console.log(`measuring ${scale}x ${workload} pass ${pass}`);
          const summaryFile = join(scratch, `${workload}-${scale}-${pass}.json`);
          const sample = await measure(bin, scratch, {
            BASE_URL: origin,
            COOKIE_FILE: cookieFile,
            SUMMARY_FILE: summaryFile,
            WORKLOAD: workload,
            WARMUP: String(warmup),
            ITERATIONS: String(warmup + measured),
            EXPECTED_TOTAL: String(expected),
            REQUEST_TIMEOUT: requestTimeout,
            MAX_DURATION: workload === 'dashboard' && scale === 100 ? '8m' : '4m',
          }, summaryFile);
          const expectedSamples = warmup + measured;
          const observed = sample.samples + sample.failures;
          if (observed !== measured) throw new Error(`${workload} measured ${observed} samples`);
          if (sample.status200 + sample.status500 + sample.statusOther !== expectedSamples) {
            throw new Error(`${workload} status counts did not match the iteration cap`);
          }
          passesResult.push(sample);
        }
        samples.push({ workload, measured, diagnostic: workload === 'dashboard' && scale === 100, passes: passesResult });
      }
      const listCommands = wantList
        ? await captureCommands(runtimeUrl.toString(), name, counts, { list: true, dashboard: false, scale })
        : [];
      if (wantDash && scale === 1) {
        dashboardPipelines = await captureCommands(runtimeUrl.toString(), name, counts, { list: false, dashboard: true, scale });
      }
      const explainable = [...listCommands, ...(wantDash ? dashboardPipelines : [])];
      const plans = [];
      for (const command of explainable) plans.push(await explainCommand(db, command));
      await closeHttp(server);
      server = undefined;
      await runtime.close();
      runtime = undefined;
      await db.collection('assignments').deleteMany({});
      await db.collection('serviceRecords').deleteMany({});
      await db.collection('vehicles').deleteMany({});
      await db.collection('users').deleteMany({});
      results.push({ counts: { ...counts, password: undefined, emails: undefined, technicianId: undefined, managerId: undefined }, samples, plans });
    }
    console.log(JSON.stringify({
      runtime: { node: process.version, k6: '2.0.0', mongo: version, cpu: cpus()[0]?.model, memoryGiB: Math.round(totalmem() / 1024 ** 3), vu: 1, warmup: warmupIterations, measured: measuredIterations, passes },
      anchor: anchor.toISOString(),
      results,
    }));
  } catch (error) {
    fail(redact(error instanceof Error ? error.message : 'Benchmark failed'));
  } finally {
    if (server) await closeHttp(server).catch(() => undefined);
    await runtime?.close().catch(() => undefined);
    if (ownedUser) {
      try { await admin.db(name).command({ dropUser: user }); } catch { /* user may already be gone */ }
    }
    if (ownedRole) {
      try { await admin.db(name).command({ dropRole: runtimeRoleName }); } catch { /* role may already be gone */ }
    }
    if (ownedDatabase) {
      try { await admin.db(name).dropDatabase(); } catch { /* database may already be gone */ }
    }
    await admin.close().catch(() => undefined);
    await rm(scratch, { recursive: true, force: true });
    console.log('cleaned benchmark database and scratch');
  }
}

await main();
