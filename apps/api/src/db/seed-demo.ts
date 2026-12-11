import { hash } from 'argon2';
import { Int32, Long, MongoClient, MongoServerError, ObjectId } from 'mongodb';
import type { ClientSession, Db } from 'mongodb';
import { pathToFileURL } from 'node:url';
import { normalizeLoginEmail } from '../auth/router.ts';
import { serviceTransaction } from '../services/records.ts';
import { isDatabaseName } from './target.ts';
import { baseDemoFleet, baseDemoService } from './demo-catalog.ts';

const argonPolicy = { type: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;
const dayMs = 24 * 60 * 60 * 1000;
const hourMs = 60 * 60 * 1000;
const requiredCollections = ['users', 'vehicles', 'odometerReadings', 'serviceRecords', 'serviceEvents', 'assignments'] as const;

export const demoManagerEmail = 'manager@demo.fleet.example.test';
export const demoTechnicianEmail = 'technician@demo.fleet.example.test';

export function isDemoDatabase(name: string | undefined): name is string {
  return isDatabaseName(name) && /^fleet_demo(?:_[a-z0-9]{1,40})?$/.test(name);
}

export function demoObjectId(suffix: string) {
  if (!/^[0-9a-f]{16}$/.test(suffix)) throw new TypeError('Demo id suffix is invalid');
  return ObjectId.createFromHexString(`f1ee7de0${suffix}`);
}

const ids = {
  manager: demoObjectId('0000000000000001'),
  technician: demoObjectId('0000000000000002'),
  active: demoObjectId('0000000000000011'),
  assigned: demoObjectId('0000000000000012'),
  archived: demoObjectId('0000000000000013'),
  overdue: demoObjectId('0000000000000021'),
  inspection: demoObjectId('0000000000000022'),
  booked: demoObjectId('0000000000000023'),
  underway: demoObjectId('0000000000000024'),
  recent: demoObjectId('0000000000000025'),
  earlier: demoObjectId('0000000000000026'),
};

export class SeedRefusal extends Error {
  readonly code: 'input' | 'target' | 'migration' | 'conflict';
  constructor(code: 'input' | 'target' | 'migration' | 'conflict') {
    super(code);
    this.name = 'SeedRefusal';
    this.code = code;
  }
}

export type SeedResult = { inserted: number; preserved: number };

type Identity = { id: ObjectId; key: string; role?: 'manager' | 'technician' };
type PlannedEvent = {
  _id: ObjectId; serviceRecordId: ObjectId; sequence: Long; actorId: ObjectId | null; occurredAt: Date; type: string; details: Record<string, unknown>;
};

function passwordError(managerPassword: string, technicianPassword: string) {
  const usable = (value: string) => typeof value === 'string' && value.trim().length > 0 && [...value].length <= 256;
  return !usable(managerPassword) || !usable(technicianPassword) || managerPassword === technicianPassword;
}

function instant(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function eventId(recordId: ObjectId, sequence: number) {
  const recordByte = recordId.toHexString().slice(-2);
  const sequenceByte = sequence.toString(16).padStart(2, '0');
  if (!/^[0-9a-f]{2}$/.test(recordByte) || !/^[0-9a-f]{2}$/.test(sequenceByte) || sequence > 255) {
    throw new TypeError('Demo event id is invalid');
  }
  return demoObjectId(`000000000000${recordByte}${sequenceByte}`);
}

function event(recordId: ObjectId, sequence: number, at: Date, actorId: ObjectId | null, type: string, details: Record<string, unknown>): PlannedEvent {
  return {
    _id: eventId(recordId, sequence), serviceRecordId: recordId, sequence: Long.fromNumber(sequence), actorId, occurredAt: at, type, details,
  };
}

function completedLifecycle(recordId: ObjectId, createdAt: Date, completedAt: Date): PlannedEvent[] {
  const assignedAt = new Date(createdAt.getTime() + hourMs);
  const bookedAt = new Date(createdAt.getTime() + dayMs);
  const startedAt = new Date(createdAt.getTime() + 2 * dayMs);
  if (!(createdAt < assignedAt && assignedAt < bookedAt && bookedAt < startedAt && startedAt < completedAt)) {
    throw new TypeError('Demo completion order is invalid');
  }
  return [
    event(recordId, 1, createdAt, null, 'created', {}),
    event(recordId, 2, assignedAt, ids.manager, 'technicianAssigned', { technicianId: ids.technician }),
    event(recordId, 3, bookedAt, ids.manager, 'statusChanged', { from: 'due', to: 'booked' }),
    event(recordId, 4, startedAt, ids.technician, 'statusChanged', { from: 'booked', to: 'in_service' }),
    event(recordId, 5, completedAt, ids.technician, 'statusChanged', { from: 'in_service', to: 'completed' }),
  ];
}

async function assertMigrated(db: Db) {
  const names = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((entry) => entry.name));
  if (requiredCollections.some((name) => !names.has(name))) throw new SeedRefusal('migration');
}

async function claim(collection: ReturnType<Db['collection']>, session: ClientSession, identity: Identity, extra: Record<string, unknown> = {}) {
  const byId = await collection.findOne({ _id: identity.id }, { session });
  const byKey = await collection.findOne({ [identity.key.includes('@') ? 'emailNormalized' : 'registrationNormalized']: identity.key }, { session });
  const same = byId && byKey && byId._id.equals(byKey._id);
  if (same && (identity.role === undefined || byId.role === identity.role)) return 'preserved' as const;
  if (byId || byKey) throw new SeedRefusal('conflict');
  await collection.insertOne({ _id: identity.id, ...extra }, { session });
  return 'inserted' as const;
}

function reading(id: ObjectId, vehicleId: ObjectId, value: number, actorId: ObjectId, at: Date, source: 'initial' | 'service_completion') {
  return { _id: id, vehicleId, value: Long.fromNumber(value), actorId, recordedAt: at, effectiveAt: at, source };
}

function plannedReadings(times: { createdAt: Date; earlierAt: Date; asOf: Date }) {
  return [
    reading(demoObjectId('0000000000000031'), ids.active, baseDemoFleet.active.initialOdometer, ids.manager, times.createdAt, 'initial'),
    reading(demoObjectId('0000000000000032'), ids.assigned, baseDemoFleet.assigned.initialOdometer, ids.manager, times.createdAt, 'initial'),
    reading(demoObjectId('0000000000000033'), ids.archived, baseDemoFleet.archived.initialOdometer, ids.manager, times.createdAt, 'initial'),
    reading(demoObjectId('0000000000000034'), ids.assigned, baseDemoFleet.assigned.currentOdometer, ids.technician, times.asOf, 'service_completion'),
    reading(demoObjectId('0000000000000035'), ids.archived, baseDemoFleet.archived.currentOdometer, ids.technician, times.earlierAt, 'service_completion'),
  ];
}

function latestReading(vehicleId: ObjectId, times: { createdAt: Date; earlierAt: Date; asOf: Date }) {
  const latest = plannedReadings(times)
    .filter((row) => row.vehicleId.equals(vehicleId))
    .sort((left, right) => left.recordedAt.getTime() - right.recordedAt.getTime() || left._id.toHexString().localeCompare(right._id.toHexString()))
    .at(-1);
  if (!latest) throw new TypeError('Demo vehicle has no reading');
  return latest.value;
}

export async function seedDemo(db: Db, input: { managerPassword: string; technicianPassword: string; asOf: Date }): Promise<SeedResult> {
  if (!isDemoDatabase(db.databaseName)) throw new SeedRefusal('target');
  if (passwordError(input.managerPassword, input.technicianPassword)) throw new SeedRefusal('input');
  if (!(input.asOf instanceof Date) || Number.isNaN(input.asOf.getTime())) throw new SeedRefusal('input');
  const managerEmail = normalizeLoginEmail(demoManagerEmail);
  const technicianEmail = normalizeLoginEmail(demoTechnicianEmail);
  if (!managerEmail || !technicianEmail || !managerEmail.endsWith('.test') || !technicianEmail.endsWith('.test')) throw new SeedRefusal('input');
  await assertMigrated(db);
  const [managerHash, technicianHash] = await Promise.all([
    hash(input.managerPassword, argonPolicy),
    hash(input.technicianPassword, argonPolicy),
  ]);
  const asOf = input.asOf;
  const createdAt = new Date(asOf.getTime() - 38 * dayMs);
  const earlierAt = new Date(asOf.getTime() - 21 * dayMs);
  const overdueAt = new Date(asOf.getTime() - 8 * dayMs);
  const times = { createdAt, earlierAt, overdueAt, asOf };
  const attempt = () => db.client.withSession((session) => session.withTransaction(async (active) => {
    let inserted = 0;
    let preserved = 0;
    const tally = (outcome: 'inserted' | 'preserved') => { if (outcome === 'inserted') inserted += 1; else preserved += 1; };
    tally(await claim(db.collection('users'), active, { id: ids.manager, key: managerEmail, role: 'manager' }, {
      emailNormalized: managerEmail, passwordHash: managerHash, role: 'manager',
    }));
    tally(await claim(db.collection('users'), active, { id: ids.technician, key: technicianEmail, role: 'technician' }, {
      emailNormalized: technicianEmail, passwordHash: technicianHash, role: 'technician',
    }));
    const vehicle = (id: ObjectId, registration: string, spec: (typeof baseDemoFleet)[keyof typeof baseDemoFleet], archivedAt: Date | null, baseline?: { at: Date; recordId: ObjectId }) => {
      const odometer = latestReading(id, times);
      return {
        registrationNormalized: registration, make: spec.make, model: spec.model, odometer,
        intervalDays: new Int32(30), intervalDistance: Long.fromNumber(5000), archivedAt, createdAt, updatedAt: asOf,
        initialOdometerSnapshot: Long.fromNumber(spec.initialOdometer),
        ...(baseline ? { baselineAt: baseline.at, baselineOdometer: odometer, baselineServiceRecordId: baseline.recordId } : {}),
      };
    };
    tally(await claim(db.collection('vehicles'), active, { id: ids.active, key: 'DEMO 1' }, vehicle(ids.active, 'DEMO 1', baseDemoFleet.active, null)));
    tally(await claim(db.collection('vehicles'), active, { id: ids.assigned, key: 'DEMO 2' }, vehicle(ids.assigned, 'DEMO 2', baseDemoFleet.assigned, null, { at: asOf, recordId: ids.recent })));
    tally(await claim(db.collection('vehicles'), active, { id: ids.archived, key: 'DEMO 3' }, vehicle(ids.archived, 'DEMO 3', baseDemoFleet.archived, new Date(asOf.getTime() - 2 * dayMs), { at: earlierAt, recordId: ids.earlier })));
    inserted += await insertMissingRecords(db, active, times);
    return { inserted, preserved };
  }, serviceTransaction));
  try {
    return await attempt();
  } catch (error) {
    if (error instanceof MongoServerError && error.code === 11000) return attempt();
    throw error;
  }
}

async function insertMissingRecords(db: Db, session: ClientSession, times: { createdAt: Date; earlierAt: Date; overdueAt: Date; asOf: Date }) {
  const records = db.collection('serviceRecords');
  const events = db.collection('serviceEvents');
  const assignments = db.collection('assignments');
  const readings = db.collection('odometerReadings');
  const openedAt = new Date(times.asOf.getTime() - 3 * dayMs);
  const assignedAt = new Date(openedAt.getTime() + hourMs);
  const bookedAt = new Date(openedAt.getTime() + dayMs);
  const startedAt = new Date(bookedAt.getTime() + dayMs);
  const recentCreatedAt = new Date(times.asOf.getTime() - 4 * dayMs);
  const earlierCreatedAt = new Date(times.earlierAt.getTime() - 4 * dayMs);
  const planned = [
    {
      _id: ids.overdue, vehicleId: ids.active, description: baseDemoService.overdue, status: 'due', version: new Int32(1),
      kind: 'preventive', cycleKey: 'demo-overdue', dueAt: times.overdueAt, createdAt: times.overdueAt, updatedAt: times.overdueAt,
      events: [event(ids.overdue, 1, times.overdueAt, null, 'created', {})],
    },
    {
      _id: ids.inspection, vehicleId: ids.active, description: baseDemoService.inspection, status: 'due', version: new Int32(2),
      createdAt: openedAt, updatedAt: assignedAt,
      events: [
        event(ids.inspection, 1, openedAt, ids.manager, 'created', {}),
        event(ids.inspection, 2, assignedAt, ids.manager, 'technicianAssigned', { technicianId: ids.technician }),
      ],
      assignment: ids.technician,
    },
    {
      _id: ids.booked, vehicleId: ids.assigned, description: baseDemoService.booked, status: 'booked', version: new Int32(3),
      scheduledAt: new Date(times.asOf.getTime() + dayMs), createdAt: openedAt, updatedAt: times.asOf,
      events: [
        event(ids.booked, 1, openedAt, ids.manager, 'created', {}),
        event(ids.booked, 2, assignedAt, ids.manager, 'technicianAssigned', { technicianId: ids.technician }),
        event(ids.booked, 3, times.asOf, ids.manager, 'statusChanged', { from: 'due', to: 'booked' }),
      ],
      assignment: ids.technician,
    },
    {
      _id: ids.underway, vehicleId: ids.assigned, description: baseDemoService.underway, status: 'in_service', version: new Int32(5),
      scheduledAt: startedAt, createdAt: openedAt, updatedAt: times.asOf,
      events: [
        event(ids.underway, 1, openedAt, ids.manager, 'created', {}),
        event(ids.underway, 2, assignedAt, ids.manager, 'technicianAssigned', { technicianId: ids.technician }),
        event(ids.underway, 3, bookedAt, ids.manager, 'statusChanged', { from: 'due', to: 'booked' }),
        event(ids.underway, 4, startedAt, ids.technician, 'statusChanged', { from: 'booked', to: 'in_service' }),
        event(ids.underway, 5, times.asOf, ids.technician, 'noteAdded', { text: baseDemoService.electricalNote }),
      ],
      assignment: ids.technician,
    },
    {
      _id: ids.recent, vehicleId: ids.assigned, description: baseDemoService.recent, status: 'completed', version: new Int32(5),
      scheduledAt: new Date(times.asOf.getTime() - 2 * dayMs), completedAt: times.asOf, completedOdometer: Long.fromNumber(baseDemoFleet.assigned.currentOdometer), createdAt: recentCreatedAt, updatedAt: times.asOf,
      events: completedLifecycle(ids.recent, recentCreatedAt, times.asOf),
    },
    {
      _id: ids.earlier, vehicleId: ids.archived, description: baseDemoService.earlier, status: 'completed', version: new Int32(5),
      scheduledAt: new Date(times.earlierAt.getTime() - 2 * dayMs), completedAt: times.earlierAt, completedOdometer: Long.fromNumber(baseDemoFleet.archived.currentOdometer), createdAt: earlierCreatedAt, updatedAt: times.earlierAt,
      events: completedLifecycle(ids.earlier, earlierCreatedAt, times.earlierAt),
    },
  ];
  const eventIds = planned.flatMap((record) => record.events.map((item) => item._id.toHexString()));
  if (new Set(eventIds).size !== eventIds.length) throw new TypeError('Demo event ids collide');
  let inserted = 0;
  for (const record of planned) {
    const existing = await records.findOne({ _id: record._id }, { session });
    if (existing) {
      if (!(existing.vehicleId instanceof ObjectId) || !existing.vehicleId.equals(record.vehicleId)) throw new SeedRefusal('conflict');
      continue;
    }
    const { events: recordEvents, assignment, ...document } = record;
    await records.insertOne(document, { session });
    await events.insertMany(recordEvents, { session });
    if (assignment) {
      await assignments.insertOne({
        _id: demoObjectId(`00000000000001${record._id.toHexString().slice(-2)}`),
        serviceRecordId: record._id, technicianId: assignment, assignedAt,
      }, { session });
    }
    inserted += 1;
  }
  if (await readings.countDocuments({ vehicleId: { $in: [ids.active, ids.assigned, ids.archived] } }, { session }) === 0) {
    await readings.insertMany(plannedReadings(times), { session });
  }
  return inserted;
}

function refusalMessage(error: SeedRefusal) {
  if (error.code === 'input') return 'Set two distinct demo role passwords and, if used, a UTC FLEET_DEMO_AS_OF instant.';
  if (error.code === 'migration') return 'Run the database migration before seeding the demo.';
  if (error.code === 'conflict') return 'Demo seed conflicts with an existing identity.';
  return 'Demo database name is not a dedicated demo target.';
}

function sanitizedFailure(error: unknown) {
  if (error instanceof SeedRefusal) return refusalMessage(error);
  if (error instanceof MongoServerError) return `Demo seed failed (MongoDB code ${error.code}).`;
  return 'Demo seed failed.';
}

async function main() {
  const uri = process.env.MONGODB_URI;
  const name = process.env.MONGODB_DATABASE;
  const managerPassword = process.env.FLEET_DEMO_MANAGER_PASSWORD;
  const technicianPassword = process.env.FLEET_DEMO_TECHNICIAN_PASSWORD;
  const asOfRaw = process.env.FLEET_DEMO_AS_OF;
  if (!uri?.trim() || !name?.trim()) {
    console.error('Set MONGODB_URI and MONGODB_DATABASE.');
    process.exitCode = 1;
    return;
  }
  if (!isDemoDatabase(name)) {
    console.error('Demo database name is not a dedicated demo target.');
    process.exitCode = 1;
    return;
  }
  if (managerPassword === undefined || technicianPassword === undefined || passwordError(managerPassword, technicianPassword)) {
    console.error('Set two distinct demo role passwords and, if used, a UTC FLEET_DEMO_AS_OF instant.');
    process.exitCode = 1;
    return;
  }
  const asOf = asOfRaw === undefined ? new Date() : instant(asOfRaw);
  if (!asOf) {
    console.error('Set two distinct demo role passwords and, if used, a UTC FLEET_DEMO_AS_OF instant.');
    process.exitCode = 1;
    return;
  }
  let client: MongoClient | undefined;
  try {
    client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000 });
    await client.connect();
    await seedDemo(client.db(name), { managerPassword, technicianPassword, asOf });
    console.log('Demo seed ready.');
  } catch (error) {
    console.error(sanitizedFailure(error));
    process.exitCode = 1;
  } finally {
    await client?.close().catch(() => undefined);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
