import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { argon2id, hash } from 'argon2';
import { ObjectId } from 'mongodb';
import { createApp } from '../src/app.ts';
import { createAuthRuntime } from '../src/auth/runtime.ts';
import { closeHttp, listen } from '../src/http.ts';

const origin = 'http://127.0.0.1:5173';
const csrf = { 'X-Fleet-Request': '1', Origin: origin };
const vehicle = {
  registration: 'ASN 1', make: 'Make', model: 'Model', odometer: 1, intervalDays: 30, intervalDistance: 10,
};

test('assignment routes fail closed when auth is not configured', async () => {
  const id = new ObjectId().toHexString();
  const listener = await listen(createApp(), '127.0.0.1', 0);
  try {
    const response = await fetch(`http://127.0.0.1:${listener.port}/api/v1/service-records/${id}/assignments/${id}`, {
      method: 'PUT', signal: AbortSignal.timeout(5000), headers: csrf,
    });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, 'AUTH_UNAVAILABLE');
  } finally {
    await closeHttp(listener.server);
  }
});

test('assignments scope visibility and serialize on the service record', { timeout: 45000 }, async () => {
  const uri = process.env.MONGODB_TEST_URI;
  assert.match(uri ?? '', /^mongodb:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/\?replicaSet=rs0&directConnection=true$/);
  const env = { MONGODB_URI: uri, MONGODB_DATABASE: `fleet_assign_${randomUUID().replaceAll('-', '')}`, APP_ORIGIN: origin };
  const runtime = createAuthRuntime(env);
  const { db } = runtime.deps;
  let server;
  let disposable = false;
  try {
    assert.equal((await db.admin().command({ buildInfo: 1 })).version, '8.0.38');
    disposable = true;
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const migrate = () => promisify(execFile)(process.execPath, ['src/db/migrate.ts'], {
      cwd: new URL('../', import.meta.url), env: { ...process.env, ...env }, timeout: 20000,
    });
    await migrate();
    const password = 'Synthetic FM-012 test password';
    const passwordHash = await hash(password, { type: argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
    await db.collection('users').insertMany([
      { emailNormalized: 'manager@example.test', role: 'manager', passwordHash },
      { emailNormalized: 'tech-a@example.test', role: 'technician', passwordHash },
      { emailNormalized: 'tech-b@example.test', role: 'technician', passwordHash },
    ]);
    const listener = await listen(createApp(undefined, runtime.deps), '127.0.0.1', 0);
    server = listener.server;
    const call = (path, { method = 'GET', cookie, data, headers = {} } = {}) => fetch(`http://127.0.0.1:${listener.port}${path}`, {
      method, signal: AbortSignal.timeout(8000),
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: data ? JSON.stringify(data) : undefined,
    });
    const login = async (email) => {
      const response = await call('/api/v1/auth/login', { method: 'POST', headers: csrf, data: { email, password } });
      const body = await response.json();
      assert.equal(response.status, 200);
      return { cookie: response.headers.get('set-cookie').split(';')[0], id: body.id };
    };
    const manager = await login('manager@example.test');
    const techA = await login('tech-a@example.test');
    const techB = await login('tech-b@example.test');
    const makeVehicle = async (registration) => {
      const response = await call('/api/v1/vehicles', { method: 'POST', cookie: manager.cookie, headers: csrf, data: { ...vehicle, registration } });
      return (await response.json()).id;
    };
    const makeRecord = async (vehicleId, description) => {
      const response = await call('/api/v1/service-records', {
        method: 'POST', cookie: manager.cookie, headers: csrf, data: { vehicleId, description },
      });
      assert.equal(response.status, 201);
      return await response.json();
    };
    const firstVehicle = await makeVehicle('ASN 1');
    const secondVehicle = await makeVehicle('ASN 2');
    const first = await makeRecord(firstVehicle, 'first');
    const second = await makeRecord(secondVehicle, 'second');
    const assign = (recordId, technicianId, cookie = manager.cookie, headers = csrf) => call(
      `/api/v1/service-records/${recordId}/assignments/${technicianId}`,
      { method: 'PUT', cookie, headers },
    );
    const remove = (recordId, technicianId, cookie = manager.cookie) => call(
      `/api/v1/service-records/${recordId}/assignments/${technicianId}`,
      { method: 'DELETE', cookie, headers: csrf },
    );
    assert.equal((await assign(first.id, techA.id, techA.cookie, { ...csrf, 'X-Role': 'manager' })).status, 403);
    assert.equal((await assign(first.id, techA.id, manager.cookie, {})).status, 403);
    assert.equal((await assign('not-an-id', techA.id)).status, 400);
    assert.equal((await assign(first.id, 'not-an-id')).status, 400);
    const missingRecord = await assign(new ObjectId().toHexString(), techA.id);
    assert.equal(missingRecord.status, 404);
    assert.equal((await missingRecord.json()).code, 'SERVICE_NOT_FOUND');
    const missingRemoval = await remove(new ObjectId().toHexString(), techA.id);
    assert.equal(missingRemoval.status, 404);
    assert.equal((await missingRemoval.json()).code, 'SERVICE_NOT_FOUND');
    assert.equal((await remove(first.id, techA.id)).status, 204);
    const notTech = await assign(first.id, manager.id);
    assert.equal(notTech.status, 404);
    assert.equal((await notTech.json()).code, 'TECHNICIAN_NOT_FOUND');

    assert.equal((await assign(first.id, techA.id)).status, 204);
    const assigned = await db.collection('assignments').findOne({ serviceRecordId: new ObjectId(first.id) });
    const record = await db.collection('serviceRecords').findOne({ _id: new ObjectId(first.id) });
    const event = await db.collection('serviceEvents').findOne({ serviceRecordId: new ObjectId(first.id), type: 'technicianAssigned' });
    assert.equal(String(event.actorId), manager.id);
    assert.equal(String(event.details.technicianId), techA.id);
    assert.equal(event.sequence.valueOf(), record.version.valueOf());
    assert.equal(event.occurredAt.toISOString(), assigned.assignedAt.toISOString());
    assert.equal(record.updatedAt.toISOString(), assigned.assignedAt.toISOString());
    const versionType = await db.collection('serviceRecords').aggregate([
      { $match: { _id: new ObjectId(first.id) } }, { $project: { _id: 0, version: { $type: '$version' } } },
    ]).next();
    assert.equal(versionType.version, 'int');
    const repeated = await assign(first.id, techA.id);
    assert.equal(repeated.status, 204);
    const again = await db.collection('assignments').findOne({ _id: assigned._id });
    assert.deepEqual(again.assignedAt, assigned.assignedAt);
    await migrate();
    assert.deepEqual(await db.collection('assignments').findOne({ _id: assigned._id }), assigned);
    await assert.rejects(db.collection('assignments').insertOne({
      serviceRecordId: assigned.serviceRecordId, technicianId: assigned.technicianId, assignedAt: assigned.assignedAt,
    }), { code: 11000 });
    assert.equal(await db.collection('serviceEvents').countDocuments({ type: 'technicianAssigned' }), 1);
    assert.equal((await db.collection('serviceRecords').findOne({ _id: record._id })).version.valueOf(), record.version.valueOf());

    const races = await Promise.all([techB.id, techB.id].map((id) => assign(first.id, id)));
    assert.deepEqual(races.map((response) => response.status).sort(), [204, 204]);
    assert.equal(await db.collection('assignments').countDocuments({ serviceRecordId: new ObjectId(first.id), technicianId: new ObjectId(techB.id) }), 1);
    assert.equal(await db.collection('serviceEvents').countDocuments({ serviceRecordId: new ObjectId(first.id), type: 'technicianAssigned', 'details.technicianId': new ObjectId(techB.id) }), 1);

    const roster = await call(`/api/v1/service-records/${first.id}/assignments?limit=1`, { cookie: manager.cookie });
    const rosterPage = await roster.json();
    assert.equal(roster.status, 200);
    assert.equal(rosterPage.items.length, 1);
    assert.equal(rosterPage.nextCursor, rosterPage.items[0].technicianId);
    const rosterRest = await call(`/api/v1/service-records/${first.id}/assignments?after=${rosterPage.nextCursor}`, { cookie: manager.cookie });
    const both = [...rosterPage.items, ...(await rosterRest.json()).items].map((item) => item.technicianId).sort();
    assert.deepEqual(both, [techA.id, techB.id].sort());
    assert.equal((await call(`/api/v1/service-records/${first.id}/assignments`, { cookie: techA.cookie })).status, 403);

    assert.equal((await call(`/api/v1/service-records/${first.id}`, { cookie: techA.cookie })).status, 200);
    assert.equal((await call(`/api/v1/service-records/${second.id}`, { cookie: techA.cookie })).status, 404);
    assert.equal((await call(`/api/v1/service-records/${new ObjectId().toHexString()}`, { cookie: techA.cookie })).status, 404);
    assert.equal((await assign(second.id, techA.id)).status, 204);
    const dangling = new ObjectId('ffffffffffffffffffffffff');
    await db.collection('assignments').insertOne({
      serviceRecordId: dangling, technicianId: new ObjectId(techA.id), assignedAt: new Date(),
    });
    const visible = await call('/api/v1/service-records?limit=1', { cookie: techA.cookie });
    const visiblePage = await visible.json();
    assert.equal(visible.status, 200);
    assert.deepEqual(visiblePage.items.map((item) => item.id), [second.id]);
    assert.equal(visiblePage.nextCursor, second.id);
    const visibleRest = await call(`/api/v1/service-records?limit=1&after=${visiblePage.nextCursor}`, { cookie: techA.cookie });
    assert.deepEqual([visiblePage.items[0].id, (await visibleRest.json()).items[0].id].sort(), [first.id, second.id].sort());
    assert.equal((await call('/api/v1/service-records', { cookie: techB.cookie })).status === 200, true);
    assert.equal((await (await call('/api/v1/service-records', { cookie: techB.cookie })).json()).items.some((item) => item.id === second.id), false);
    const managerList = await call('/api/v1/service-records', { cookie: manager.cookie });
    assert.equal((await managerList.json()).items.length, 2);
    assert.equal((await call(`/api/v1/vehicles/${firstVehicle}/service-records`, { cookie: techA.cookie })).status, 403);

    const edited = await call(`/api/v1/service-records/${first.id}`, {
      method: 'PATCH', cookie: techA.cookie, headers: csrf, data: { description: ' edited ' },
    });
    const editedBody = await edited.json();
    assert.equal(edited.status, 200);
    assert.equal(editedBody.description, 'edited');
    assert.equal(await db.collection('serviceEvents').countDocuments({ serviceRecordId: new ObjectId(first.id), type: 'noteAdded' }), 0);
    assert.ok((await db.collection('serviceRecords').findOne({ _id: new ObjectId(first.id) })).version.valueOf() > record.version.valueOf());
    assert.equal((await call(`/api/v1/service-records/${first.id}`, {
      method: 'PATCH', cookie: manager.cookie, headers: csrf, data: { description: 'manager' },
    })).status, 403);
    assert.equal((await call(`/api/v1/service-records/${first.id}`, {
      method: 'PATCH', cookie: techA.cookie, headers: csrf, data: { description: 'x', status: 'booked' },
    })).status, 400);

    const beforeRace = await db.collection('serviceRecords').findOne({ _id: new ObjectId(second.id) });
    // Pair the real MongoDB transaction with a fixture that pauses the edit after its first membership read.
    const observed = Promise.withResolvers();
    const resume = Promise.withResolvers();
    let membershipReads = 0;
    const pairedDb = {
      client: db.client,
      collection(name) {
        const collection = db.collection(name);
        if (name !== 'assignments') return collection;
        return { async findOne(filter, options) {
          const row = await collection.findOne(filter, options);
          if (++membershipReads === 1) {
            observed.resolve(row);
            await resume.promise;
          }
          return row;
        } };
      },
    };
    const paired = await listen(createApp(undefined, { ...runtime.deps, db: pairedDb }), '127.0.0.1', 0);
    const edit = fetch(`http://127.0.0.1:${paired.port}/api/v1/service-records/${second.id}`, {
      method: 'PATCH', signal: AbortSignal.timeout(8000),
      headers: { ...csrf, Cookie: techA.cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ description: 'stale' }),
    });
    try {
      assert.ok(await Promise.race([observed.promise, edit.then(() => null)]));
      const removals = await Promise.all([remove(second.id, techA.id), remove(second.id, techA.id)]);
      assert.deepEqual(removals.map(({ status }) => status), [204, 204]);
      resume.resolve();
      assert.equal((await edit).status, 404);
      assert.equal(membershipReads, 2);
    } finally {
      resume.resolve();
      await edit.catch(() => undefined);
      await closeHttp(paired.server);
    }
    const afterRace = await call(`/api/v1/service-records/${second.id}`, {
      method: 'PATCH', cookie: techA.cookie, headers: csrf, data: { description: 'later' },
    });
    assert.equal(afterRace.status, 404);
    const settled = await db.collection('serviceRecords').findOne({ _id: new ObjectId(second.id) });
    assert.equal(settled.description, beforeRace.description);
    assert.equal(settled.version, beforeRace.version + 1);
    const removalEvents = await db.collection('serviceEvents').find({
      serviceRecordId: settled._id, type: 'technicianUnassigned',
    }).toArray();
    assert.equal(removalEvents.length, 1);
    assert.equal(removalEvents[0].sequence, settled.version);
    assert.deepEqual(removalEvents[0].occurredAt, settled.updatedAt);
    assert.equal((await call(`/api/v1/service-records/${second.id}`, { cookie: techA.cookie })).status, 404);
    assert.equal((await remove(second.id, techA.id)).status, 204);
    assert.equal(await db.collection('assignments').countDocuments({ serviceRecordId: new ObjectId(second.id) }), 0);

    await db.collection('users').insertOne({ emailNormalized: 'tech-c@example.test', role: 'technician', passwordHash });
    const techC = await login('tech-c@example.test');
    await db.command({
      collMod: 'serviceEvents',
      validator: { $jsonSchema: { bsonType: 'object', required: ['rollbackProbe'], properties: { rollbackProbe: { bsonType: 'string' } } } },
      validationAction: 'error',
    });
    const beforeVersion = (await db.collection('serviceRecords').findOne({ _id: new ObjectId(first.id) })).version.valueOf();
    const beforeCount = await db.collection('assignments').countDocuments({ serviceRecordId: new ObjectId(first.id) });
    const beforeEvents = await db.collection('serviceEvents').countDocuments();
    const failed = await assign(first.id, techC.id);
    assert.equal(failed.status, 500);
    assert.equal(await db.collection('assignments').countDocuments({ serviceRecordId: new ObjectId(first.id) }), beforeCount);
    assert.equal((await db.collection('serviceRecords').findOne({ _id: new ObjectId(first.id) })).version.valueOf(), beforeVersion);
    assert.equal(await db.collection('serviceEvents').countDocuments(), beforeEvents);
  } finally {
    try {
      if (server) await closeHttp(server);
      if (disposable) await db.dropDatabase();
    } finally {
      await runtime.close();
    }
  }
});
