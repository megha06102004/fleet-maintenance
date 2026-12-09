import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { Int32, Long, MongoClient, MongoServerError, ObjectId } from 'mongodb';
import { runtimeRoleDefinition, runtimeRoleName } from '../src/db/runtime-role.ts';
import { appendServiceEvent, readServiceEvents } from '../src/timeline/events.ts';
import { reconcileDueBatch } from '../src/services/due-worker.ts';
import { searchServiceRecords } from '../src/services/search.ts';
import { importOdometerRows } from '../src/vehicles/odometer-import.ts';
import { createApp } from '../src/app.ts';
import { digestSessionToken, sessionCookieName } from '../src/auth/principal.ts';
import { closeHttp, listen } from '../src/http.ts';

const exec = promisify(execFile);
const grants = {
  users: ['find'],
  sessions: ['find', 'insert', 'remove'],
  vehicles: ['find', 'insert', 'update'],
  odometerReadings: ['find', 'insert'],
  serviceEvents: ['find', 'insert'],
  serviceRecords: ['find', 'insert', 'update'],
  assignments: ['find', 'insert', 'remove'],
  alertDismissals: ['find', 'insert'],
};

test('runtime role lists only the collection actions the application uses', async () => {
  const definition = runtimeRoleDefinition('fleet_example');
  assert.equal(runtimeRoleName, 'fleetRuntime');
  assert.equal(definition.role, runtimeRoleName);
  assert.deepEqual(definition.roles, []);
  assert.equal(definition.privileges.every((privilege) => privilege.resource.db === 'fleet_example'), true);
  const actual = Object.fromEntries(definition.privileges.map((privilege) => [
    privilege.resource.collection, [...privilege.actions].sort(),
  ]));
  assert.deepEqual(actual, Object.fromEntries(Object.entries(grants).map(([collection, actions]) => [collection, [...actions].sort()])));
  const startup = await readFile(new URL('../src/server.ts', import.meta.url), 'utf8');
  const provision = await readFile(new URL('../src/db/provision-role.ts', import.meta.url), 'utf8');
  assert.equal(startup.includes('createRole') || startup.includes('provision-role'), false);
  assert.equal(provision.includes('createUser'), false);
});

test('authenticated runtime principal can append timeline events but not edit them', {
  skip: process.env.MONGODB_AUTH_TEST_URI ? false : 'set MONGODB_AUTH_TEST_URI to the local authenticated replica-set fixture',
  timeout: 30000,
}, async () => {
  const adminUrl = loopbackAuthUrl(process.env.MONGODB_AUTH_TEST_URI);
  const name = `fleet_role_${randomUUID().replaceAll('-', '')}`;
  const user = `runtime_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const password = randomBytes(24).toString('base64url');
  const admin = new MongoClient(adminUrl.toString(), { serverSelectionTimeoutMS: 5000, socketTimeoutMS: 15000 });
  let runtime;
  try {
    await admin.connect();
    const db = admin.db(name);
    assert.equal((await db.admin().command({ hello: 1 })).isWritablePrimary, true);
    assert.equal((await db.admin().command({ buildInfo: 1 })).version, '8.0.38');
    const childEnv = { ...process.env, MONGODB_URI: adminUrl.toString(), MONGODB_DATABASE: name };
    const run = (script) => exec(process.execPath, [script], {
      cwd: new URL('../', import.meta.url), env: childEnv, timeout: 20000,
    });
    await run('src/db/migrate.ts');
    const usersBefore = await db.command({ usersInfo: 1 });
    await run('src/db/provision-role.ts');
    await run('src/db/provision-role.ts');
    const usersAfter = await db.command({ usersInfo: 1 });
    assert.deepEqual(usersAfter.users.map((row) => row.user), usersBefore.users.map((row) => row.user));
    const info = await db.command({ rolesInfo: runtimeRoleName, showPrivileges: true });
    assert.equal(info.roles.length, 1);
    assert.deepEqual(info.roles[0].roles, []);
    assert.deepEqual(privilegeMap(info.roles[0].privileges), grants);
    await db.command({ createUser: user, pwd: password, roles: [{ role: runtimeRoleName, db: name }] });
    const runtimeUrl = new URL(adminUrl);
    runtimeUrl.username = user;
    runtimeUrl.password = password;
    runtimeUrl.pathname = `/${name}`;
    runtimeUrl.searchParams.set('authSource', name);
    runtime = new MongoClient(runtimeUrl.toString(), { serverSelectionTimeoutMS: 5000, socketTimeoutMS: 15000, monitorCommands: true });
    await runtime.connect();
    const scoped = runtime.db(name);
    const actorId = new ObjectId();
    const recordId = new ObjectId();
    const at = new Date('2025-01-01T00:00:00.000Z');
    await scoped.collection('users').findOne({ _id: actorId });
    await assertDenied(scoped.collection('users').insertOne({ emailNormalized: 'a@example.test', passwordHash: 'x', role: 'manager' }));
    const sessionDoc = { tokenHash: 'ab'.repeat(32), userId: actorId, expiresAt: new Date(Date.now() + 60000) };
    await scoped.collection('sessions').insertOne(sessionDoc);
    assert.equal(await scoped.collection('sessions').countDocuments({ tokenHash: sessionDoc.tokenHash }), 1);
    await assertDenied(scoped.collection('sessions').updateOne({ tokenHash: sessionDoc.tokenHash }, { $set: { tokenHash: 'cd'.repeat(32) } }));
    assert.equal((await scoped.collection('sessions').deleteOne({ tokenHash: sessionDoc.tokenHash })).deletedCount, 1);
    const vehicleId = new ObjectId();
    await scoped.collection('vehicles').insertOne({
      _id: vehicleId, registrationNormalized: 'AUTH 1', make: 'Make', model: 'Model',
      odometer: Long.fromNumber(1), intervalDays: 1, intervalDistance: Long.fromNumber(1),
      archivedAt: null, createdAt: at, updatedAt: at,
    });
    assert.equal((await scoped.collection('vehicles').updateOne({ _id: vehicleId }, { $set: { make: 'Updated' } })).matchedCount, 1);
    await assertDenied(scoped.collection('vehicles').deleteOne({ _id: vehicleId }));
    await scoped.collection('odometerReadings').insertOne({
      vehicleId, value: Long.fromNumber(1), actorId, recordedAt: at, effectiveAt: at, source: 'initial',
    });
    await assertDenied(scoped.collection('odometerReadings').updateOne({ vehicleId }, { $set: { source: 'manual' } }));
    assert.deepEqual(await reconcileDueBatch(scoped), { after: undefined, failed: 0 });
    const preventive = await scoped.collection('serviceRecords').findOne({ vehicleId, kind: 'preventive' });
    assert.equal(preventive?.cycleKey, 'initial');
    assert.equal((await scoped.collection('serviceEvents').findOne({ serviceRecordId: preventive._id })).actorId, null);
    const importId = new ObjectId();
    const registeredAt = new Date();
    await scoped.collection('vehicles').insertOne({
      _id: importId, registrationNormalized: 'AUTH CSV', make: 'Make', model: 'Model',
      odometer: Long.fromNumber(1), intervalDays: 30, intervalDistance: Long.fromNumber(1),
      archivedAt: null, createdAt: registeredAt, updatedAt: registeredAt,
    });
    assert.deepEqual(await importOdometerRows(scoped, actorId, [['auth  csv', '2']]), {
      rows: [{ row: 2, status: 'updated' }], updated: 1, unchanged: 0, rejected: 0,
    });
    assert.equal((await scoped.collection('vehicles').findOne({ _id: importId })).odometer, 2);
    assert.deepEqual((await scoped.collection('odometerReadings').findOne({ vehicleId: importId, source: 'manual' })).actorId, actorId);
    const importedDue = await scoped.collection('serviceRecords').findOne({ vehicleId: importId, kind: 'preventive' });
    assert.equal(await scoped.collection('serviceEvents').countDocuments({ serviceRecordId: importedDue._id, type: 'created', actorId: null }), 1);
    const active = runtime.startSession();
    try {
      await active.withTransaction(() => appendServiceEvent(scoped, active, {
        serviceRecordId: recordId, sequence: 1, actorId: null, occurredAt: at, type: 'created', details: {},
      }));
    } finally {
      await active.endSession();
    }
    assert.deepEqual((await readServiceEvents(scoped, { serviceRecordId: recordId, limit: 10 })).map((row) => row.sequence), [1]);
    await assertDenied(scoped.collection('serviceEvents').updateOne({ serviceRecordId: recordId }, { $set: { type: 'created' } }));
    await assertDenied(scoped.collection('serviceEvents').deleteOne({ serviceRecordId: recordId }));
    await assertDenied(scoped.collection('serviceEvents').drop());
    await assertDenied(scoped.dropDatabase());
    const assignmentId = new ObjectId();
    await scoped.collection('assignments').insertOne({
      _id: assignmentId, serviceRecordId: recordId, technicianId: actorId, assignedAt: at,
    });
    assert.ok(await scoped.collection('assignments').findOne({ _id: assignmentId }));
    await assertDenied(scoped.collection('assignments').updateOne({ _id: assignmentId }, { $set: { assignedAt: new Date() } }));
    assert.equal((await scoped.collection('assignments').deleteOne({ _id: assignmentId })).deletedCount, 1);
    await assertDenied(scoped.collection('assignments').drop());
    const serviceId = new ObjectId();
    await scoped.collection('serviceRecords').insertOne({
      _id: serviceId, vehicleId, description: 'Manual', status: 'due',
      version: new Int32(1), createdAt: at, updatedAt: at,
    });
    assert.equal(String((await scoped.collection('serviceRecords').findOne({ _id: serviceId }))._id), String(serviceId));
    assert.equal((await scoped.collection('serviceRecords').updateOne({ _id: serviceId }, { $set: { description: 'changed' } })).matchedCount, 1);
    await assertDenied(scoped.collection('serviceRecords').deleteOne({ _id: serviceId }));
    await assertDenied(scoped.collection('serviceRecords').drop());
    const coTechnician = new ObjectId();
    await db.collection('users').insertOne({ _id: coTechnician, emailNormalized: 'co@example.test', passwordHash: 'fixture', role: 'technician' });
    const hiddenId = new ObjectId();
    await scoped.collection('serviceRecords').insertOne({
      _id: hiddenId, vehicleId, description: 'changed', status: 'due', version: new Int32(1), createdAt: at, updatedAt: at,
    });
    await scoped.collection('assignments').insertMany([
      { serviceRecordId: serviceId, technicianId: actorId, assignedAt: at },
      { serviceRecordId: serviceId, technicianId: coTechnician, assignedAt: at },
      { serviceRecordId: hiddenId, technicianId: coTechnician, assignedAt: at },
    ]);
    const options = { page: 1, limit: 1, vehicleId, technicianId: coTechnician, q: 'CHANGED' };
    assert.equal((await searchServiceRecords(scoped, { kind: 'all' }, options)).total, 2);
    const searched = await searchServiceRecords(scoped, { kind: 'assigned', technicianId: actorId }, options);
    assert.equal(searched.total, 1);
    assert.deepEqual(searched.items.map((item) => item._id), [serviceId]);
    const managerId = new ObjectId();
    const token = randomBytes(32).toString('hex');
    await db.collection('users').insertOne({ _id: managerId, emailNormalized: 'export@example.test', passwordHash: 'fixture', role: 'manager' });
    await scoped.collection('sessions').insertOne({ tokenHash: digestSessionToken(token), userId: managerId, expiresAt: new Date(Date.now() + 60_000) });
    const { server, port } = await listen(createApp(undefined, { db: scoped, origin: 'http://127.0.0.1:5173', secure: false }), '127.0.0.1', 0);
    try {
      const csv = await fetch(`http://127.0.0.1:${port}/api/v1/service-records/export.csv`, {
        headers: { Cookie: `${sessionCookieName}=${token}` }, signal: AbortSignal.timeout(8000),
      });
      assert.equal(csv.status, 200);
      assert.match(await csv.text(), new RegExp(`${serviceId},${vehicleId},"AUTH 1","changed",due,`));
      const alertUrl = `http://127.0.0.1:${port}/api/v1/alerts/overdue`;
      const headers = { Cookie: `${sessionCookieName}=${token}` };
      const list = async () => {
        const response = await fetch(alertUrl, { headers, signal: AbortSignal.timeout(8000) });
        assert.equal(response.status, 200);
        return response.json();
      };
      const before = await list();
      assert.ok(before.items.some((row) => row.serviceRecordId === String(preventive._id)));
      const dismissal = await fetch(`${alertUrl}/${preventive._id}/dismiss`, {
        method: 'POST', headers: { ...headers, 'X-Fleet-Request': '1' }, signal: AbortSignal.timeout(8000),
      });
      assert.equal(dismissal.status, 204);
      assert.equal((await list()).total, before.total - 1);
      const note = await fetch(`http://127.0.0.1:${port}/api/v1/service-records/${serviceId}/notes`, {
        method: 'POST', headers: { ...headers, 'X-Fleet-Request': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Restricted runtime note' }), signal: AbortSignal.timeout(8000),
      });
      assert.equal(note.status, 201);
      const posted = await note.json();
      assert.equal(posted.actorId, String(managerId));
      const history = await fetch(`http://127.0.0.1:${port}/api/v1/service-records/${serviceId}/timeline`, {
        headers, signal: AbortSignal.timeout(8000),
      });
      assert.equal(history.status, 200);
      assert.deepEqual(await history.json(), { items: [posted], nextCursor: null });
      const appendedNote = { serviceRecordId: serviceId, type: 'noteAdded' };
      await assertDenied(scoped.collection('serviceEvents').updateOne(appendedNote, { $set: { 'details.text': 'edited' } }));
      await assertDenied(scoped.collection('serviceEvents').deleteOne(appendedNote));
      const aggregates = [];
      const observe = ({ commandName, command }) => {
        if (commandName === 'aggregate') aggregates.push(command);
      };
      runtime.on('commandStarted', observe);
      let report;
      try {
        const dashboard = await fetch(`http://127.0.0.1:${port}/api/v1/dashboard`, { headers, signal: AbortSignal.timeout(8000) });
        assert.equal(dashboard.status, 200);
        report = await dashboard.json();
      } finally { runtime.off('commandStarted', observe); }
      assert.equal(report.headline.vehiclesOverdue, before.total);
      assert.equal(report.byTechnician.total, 1);
      assert.equal(report.byTechnician.items[0].count, 2);
      assert.equal(report.completionsByWeek.length, 8);
      assert.ok(aggregates.length > 1);
      const [first, ...remaining] = aggregates;
      assert.equal(first.startTransaction, true);
      assert.equal(first.readConcern.level, 'snapshot');
      for (const command of remaining) {
        assert.deepEqual(command.lsid, first.lsid);
        assert.deepEqual(command.txnNumber, first.txnNumber);
        assert.equal(command.autocommit, false);
        assert.equal(command.startTransaction, undefined);
      }
      const filter = { _id: preventive._id };
      assert.deepEqual((await scoped.collection('alertDismissals').findOne(filter)).actorId, managerId);
      await assertDenied(scoped.collection('alertDismissals').updateOne(filter, { $set: { actorId } }));
      await assertDenied(scoped.collection('alertDismissals').deleteOne(filter));
      await assertDenied(scoped.collection('alertDismissals').drop());
    } finally {
      await closeHttp(server);
    }
    await assert.rejects(scoped.collection('serviceEvents').insertOne({
      serviceRecordId: recordId, sequence: Long.fromNumber(2), actorId: null, occurredAt: at,
      type: 'noteAdded', details: { text: 'not system' },
    }), (error) => error instanceof MongoServerError && error.code === 121);
  } finally {
    await runtime?.close();
    try {
      await admin.db(name).command({ dropUser: user });
    } catch { /* user may not exist if setup failed */ }
    try {
      await admin.db(name).command({ dropRole: runtimeRoleName });
    } catch { /* role may not exist if setup failed */ }
    try {
      await admin.db(name).dropDatabase();
    } finally {
      await admin.close();
    }
  }
});

function loopbackAuthUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('MONGODB_AUTH_TEST_URI must be a loopback replica-set URI');
  }
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.port, '37119');
  assert.equal(url.searchParams.get('replicaSet'), 'rs0');
  assert.equal(url.searchParams.get('directConnection'), 'true');
  return url;
}

function privilegeMap(privileges) {
  return Object.fromEntries(privileges.map((privilege) => [
    privilege.resource.collection, [...privilege.actions].sort(),
  ]));
}

async function assertDenied(operation) {
  await assert.rejects(operation, (error) => error instanceof MongoServerError && error.code === 13);
}
