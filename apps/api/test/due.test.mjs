import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { Int32, Long, MongoClient, ObjectId } from 'mongodb';
import { reconcileDueVehicle } from '../src/services/due.ts';
import { createManualServiceRecord } from '../src/services/records.ts';
import { transitionServiceRecord } from '../src/services/lifecycle.ts';
import { applyOdometerPatch } from '../src/vehicles/odometer.ts';
import { reconcileDueBatch } from '../src/services/due-worker.ts';

const exec = promisify(execFile);
const at = (day, hour = '00') => new Date(`2025-01-${String(day).padStart(2, '0')}T${hour}:00:00.000Z`);
const asLong = (value) => Long.fromNumber(value);

async function fixture(t) {
  const uri = process.env.MONGODB_TEST_URI;
  assert.match(uri ?? '', /^mongodb:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/\?replicaSet=rs0&directConnection=true$/);
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  const db = client.db(`fleet_due_${randomUUID().replaceAll('-', '')}`);
  t.after(async () => {
    try { await db.dropDatabase(); } finally { await client.close(); }
  });
  assert.equal((await db.admin().command({ hello: 1 })).isWritablePrimary, true);
  assert.equal((await db.admin().command({ buildInfo: 1 })).version, '8.0.38');
  const migrate = () => exec(process.execPath, ['src/db/migrate.ts'], {
    cwd: new URL('../', import.meta.url), timeout: 20000,
    env: { ...process.env, MONGODB_URI: uri, MONGODB_DATABASE: db.databaseName },
  });
  await migrate();
  const vehicles = db.collection('vehicles');
  const readings = db.collection('odometerReadings');
  const records = db.collection('serviceRecords');
  const events = db.collection('serviceEvents');
  const actorId = new ObjectId();
  const vehicle = async ({ odometer = 100, intervalDays = 2, intervalDistance = 10, ...extra } = {}) => (await vehicles.insertOne({
    registrationNormalized: `DUE ${new ObjectId().toHexString().toUpperCase()}`, make: 'Make', model: 'Model',
    odometer: asLong(odometer), intervalDays: new Int32(intervalDays), intervalDistance: asLong(intervalDistance),
    archivedAt: null, createdAt: at(1), updatedAt: at(1), ...extra,
  })).insertedId;
  const reading = (vehicleId, value, recordedAt, source = 'manual') => readings.insertOne({
    vehicleId, value: asLong(value), recordedAt, effectiveAt: at(1), source, actorId,
  });
  const generated = (vehicleId) => records.find({ vehicleId, kind: 'preventive' }).sort({ _id: 1 }).toArray();
  return { db, migrate, vehicles, readings, records, events, actorId, vehicle, reading, generated };
}

test('due thresholds are inclusive and catch-up uses the earliest known observation, not job time', { timeout: 45000 }, async (t) => {
  const { db, vehicles, vehicle, reading, generated, readings } = await fixture(t);
  const date = await vehicle();
  assert.equal(await reconcileDueVehicle(db, date, new Date(at(3).getTime() - 1)), false);
  assert.equal((await vehicles.findOne({ _id: date })).initialOdometerSnapshot, 100);
  assert.equal(await readings.countDocuments({ vehicleId: date }), 0);
  assert.equal(await reconcileDueVehicle(db, date, at(3)), true);
  assert.deepEqual((await generated(date))[0].dueAt, at(3));

  const max = Number.MAX_SAFE_INTEGER;
  const mileage = await vehicle({ odometer: max - 1, intervalDays: 30, intervalDistance: 5 });
  await reading(mileage, max - 5, at(1), 'initial');
  assert.equal(await reconcileDueVehicle(db, mileage, at(2)), false);
  await vehicles.updateOne({ _id: mileage }, { $set: { odometer: asLong(max) } });
  await reading(mileage, max, at(2));
  assert.equal(await reconcileDueVehicle(db, mileage, at(2)), true);
  assert.deepEqual((await generated(mileage))[0].dueAt, at(2));
  const overflow = await vehicle({ odometer: max, intervalDays: 30, intervalDistance: max });
  await reading(overflow, max - 5, at(1), 'initial');
  assert.equal(await reconcileDueVehicle(db, overflow, at(2)), false);

  const early = await vehicle({ odometer: 125 });
  await reading(early, 100, at(1), 'initial');
  await reading(early, 109, at(1, '08'));
  await reading(early, 110, at(2, '12'));
  await reading(early, 125, at(4));
  await reconcileDueVehicle(db, early, at(10));
  assert.deepEqual((await generated(early))[0].dueAt, at(2, '12'));
  await vehicles.updateOne({ _id: early }, { $set: { intervalDays: 1 } });
  assert.equal(await reconcileDueVehicle(db, early, at(11)), false);
  assert.deepEqual((await generated(early))[0].dueAt, at(2, '12'));

  const late = await vehicle({ odometer: 110 });
  await reading(late, 100, at(1), 'initial');
  await reading(late, 110, at(4));
  await reconcileDueVehicle(db, late, at(10));
  assert.deepEqual((await generated(late))[0].dueAt, at(3));
  const unknown = await vehicle({ odometer: 110, intervalDays: 30 });
  await reading(unknown, 100, at(1), 'initial');
  await reconcileDueVehicle(db, unknown, at(10));
  assert.deepEqual((await generated(unknown))[0].dueAt, at(10));
});

test('concurrent due triggers preserve the active record and complete into a new cycle', { timeout: 45000 }, async (t) => {
  const { db, migrate, vehicle, vehicles, records, events, generated, actorId } = await fixture(t);
  const vehicleId = await vehicle({ baselineAt: at(2), baselineOdometer: asLong(100) });
  const manual = async () => {
    const recordId = new ObjectId();
    await createManualServiceRecord(db, { recordId, vehicleId, actorId, description: 'Manual', at: at(2) });
    return recordId;
  };
  const manualId = await manual();
  const concurrent = () => Promise.all(Array.from({ length: 8 }, () => reconcileDueVehicle(db, vehicleId, at(10))));
  assert.equal((await concurrent()).filter(Boolean).length, 1);
  const [original] = await generated(vehicleId);
  assert.equal(original.cycleKey, `legacy:${at(2).getTime()}:100`);
  assert.equal(await records.countDocuments({ vehicleId }), 2);
  assert.deepEqual(await events.findOne({ serviceRecordId: original._id }, { projection: { _id: 0 } }), {
    serviceRecordId: original._id, actorId: null, occurredAt: at(10), type: 'created', details: {}, sequence: 1,
  });
  await migrate();
  assert.deepEqual(await generated(vehicleId), [original]);
  const { _id, ...copy } = original;
  await assert.rejects(records.insertOne({ ...copy, status: 'completed' }), { code: 11000 });
  await assert.rejects(records.insertOne({ ...copy, cycleKey: 'different' }), { code: 11000 });
  const complete = async (id) => {
    await records.updateOne({ _id: id }, { $set: { status: 'in_service', scheduledAt: at(2) } });
    await db.collection('assignments').insertOne({ serviceRecordId: id, technicianId: actorId, assignedAt: at(1) });
    const result = await transitionServiceRecord(db, { action: 'complete', serviceRecordId: id, actorId, completedAt: at(2), completedOdometer: 100 });
    assert.equal(result.record?.status, 'completed');
    assert.deepEqual((await vehicles.findOne({ _id: vehicleId })).baselineServiceRecordId, id);
  };
  await complete(manualId);
  assert.ok((await concurrent()).every((created) => !created));
  assert.deepEqual(await generated(vehicleId), [original]);
  await complete(_id);
  assert.equal((await concurrent()).filter(Boolean).length, 1);
  const [finished, next] = await generated(vehicleId);
  assert.equal(finished.status, 'completed');
  assert.deepEqual(finished.dueAt, original.dueAt);
  assert.equal(next.cycleKey, `completed:${_id.toHexString()}`);
  assert.deepEqual(next.dueAt, at(4));
  assert.equal(await events.countDocuments({ serviceRecordId: next._id }), 1);
});

test('a failed audit rolls back a due record and first-observed legacy mileage', { timeout: 45000 }, async (t) => {
  const { db, migrate, vehicle, vehicles, readings, events, generated } = await fixture(t);
  const id = await vehicle();
  const before = await vehicles.findOne({ _id: id });
  await db.command({ collMod: 'serviceEvents', validator: { $jsonSchema: { required: ['rollbackProbe'] } } });
  await assert.rejects(reconcileDueVehicle(db, id, at(10)), { code: 121 });
  assert.deepEqual(await generated(id), []);
  assert.equal(await events.countDocuments(), 0);
  assert.deepEqual(await vehicles.findOne({ _id: id }), before);
  await migrate();
  assert.equal(await reconcileDueVehicle(db, id, at(10)), true);
  assert.equal((await vehicles.findOne({ _id: id })).initialOdometerSnapshot, 100);
  assert.equal(await readings.countDocuments({ vehicleId: id }), 0);
});

test('date catch-up and an accepted mileage crossing publish only one preventive record', { timeout: 45000 }, async (t) => {
  const { db, vehicle, reading, readings, generated, events, actorId } = await fixture(t);
  const vehicleId = await vehicle();
  await reading(vehicleId, 100, at(1), 'initial');
  const [patch] = await Promise.all([
    applyOdometerPatch(db, { vehicleId, actorId, reading: 110, metadata: {} }),
    reconcileDueVehicle(db, vehicleId),
  ]);
  assert.equal(patch.kind, 'increased');
  assert.equal(await readings.countDocuments({ vehicleId, source: 'manual' }), 1);
  const rows = await generated(vehicleId);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].dueAt, at(3));
  assert.equal(await events.countDocuments({ serviceRecordId: rows[0]._id, actorId: null, type: 'created' }), 1);
});

test('catch-up pages advance past failed and archived vehicles, then pick up restores and interval edits', { timeout: 45000 }, async (t) => {
  const { db, vehicle, vehicles, generated } = await fixture(t);
  const archived = await vehicle({ archivedAt: at(2) });
  const failing = await vehicle();
  const high = await vehicle();
  const edited = await vehicle({ intervalDays: 36500 });
  await db.command({ collMod: 'serviceRecords', validator: { vehicleId: { $ne: failing } } });
  const first = await reconcileDueBatch(db, { limit: 1 });
  assert.deepEqual(first, { after: failing, failed: 1 });
  const second = await reconcileDueBatch(db, { after: first.after, limit: 1 });
  assert.deepEqual(second, { after: high, failed: 0 });
  assert.deepEqual((await generated(high))[0].dueAt, at(3));
  assert.deepEqual(await generated(archived), []);
  assert.deepEqual(await reconcileDueBatch(db, { after: second.after, limit: 2 }), { after: undefined, failed: 0 });
  assert.deepEqual(await generated(edited), []);
  await vehicles.updateOne({ _id: archived }, { $set: { archivedAt: null } });
  await vehicles.updateOne({ _id: edited }, { $set: { intervalDays: new Int32(1) } });
  await reconcileDueBatch(db);
  assert.deepEqual((await generated(archived))[0].dueAt, at(3));
  assert.deepEqual((await generated(edited))[0].dueAt, at(2));
  await vehicles.updateOne({ _id: archived }, { $set: { archivedAt: at(10) } });
  await reconcileDueBatch(db);
  assert.equal((await generated(archived)).length, 1);
});
