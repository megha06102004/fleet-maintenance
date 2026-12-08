import { Int32, Long, ObjectId } from 'mongodb';
import type { ClientSession, Db, TransactionOptions, WithId } from 'mongodb';
import { appendServiceEvent } from '../timeline/events.ts';
import type { ServiceStatus } from '../timeline/events.ts';

export const serviceTransaction: TransactionOptions = {
  readConcern: { level: 'snapshot' },
  writeConcern: { w: 'majority' },
  readPreference: 'primary',
};

export type ServiceRecordDocument = {
  vehicleId: ObjectId;
  description: string;
  status: ServiceStatus;
  scheduledAt?: Date;
  completedAt?: Date;
  completedOdometer?: Long | number;
  version: Int32 | number;
  createdAt: Date;
  updatedAt: Date;
} & ({ kind?: never; cycleKey?: never; dueAt?: never } | { kind: 'preventive'; cycleKey: string; dueAt: Date });

export async function createManualServiceRecord(db: Db, input: {
  recordId: ObjectId;
  vehicleId: ObjectId;
  description: string;
  actorId: ObjectId;
  at: Date;
}) {
  const records = db.collection<ServiceRecordDocument>('serviceRecords');
  return db.client.withSession((session) => session.withTransaction(async (active: ClientSession) => {
    const vehicle = await db.collection('vehicles').findOne({ _id: input.vehicleId }, { session: active, projection: { _id: 1 } });
    if (!vehicle) return { kind: 'missing' as const };
    const document: ServiceRecordDocument = {
      vehicleId: input.vehicleId,
      description: input.description,
      status: 'due',
      version: new Int32(1),
      createdAt: input.at,
      updatedAt: input.at,
    };
    await records.insertOne({ _id: input.recordId, ...document }, { session: active });
    await appendServiceEvent(db, active, {
      serviceRecordId: input.recordId,
      sequence: 1,
      actorId: input.actorId,
      occurredAt: input.at,
      type: 'created',
      details: {},
    });
    return { kind: 'created' as const, record: { _id: input.recordId, ...document } };
  }, serviceTransaction));
}

export async function listVehicleServiceRecords(db: Db, vehicleId: ObjectId, options: { after?: ObjectId; limit: number }) {
  const vehicle = await db.collection('vehicles').findOne({ _id: vehicleId }, { projection: { _id: 1 } });
  if (!vehicle) return null;
  const filter = { vehicleId, ...(options.after ? { _id: { $lt: options.after } } : {}) };
  const rows = await db.collection<ServiceRecordDocument>('serviceRecords')
    .find(filter).hint('serviceRecords_vehicleId_id').sort({ _id: -1 }).limit(options.limit + 1).toArray();
  return rows;
}

export function versionNumber(value: Int32 | number) {
  return value instanceof Int32 ? value.valueOf() : value;
}

export async function advanceRecord(
  db: Db,
  session: ClientSession,
  id: ObjectId,
  version: Int32 | number,
  changes?: Partial<Pick<ServiceRecordDocument, 'description' | 'status' | 'scheduledAt' | 'completedAt' | 'completedOdometer'>>,
  transition?: { from: ServiceStatus; steps: 1 | 2 },
) {
  // Assignments, description edits and transitions all write the same version fence.
  const updated = await db.collection<ServiceRecordDocument>('serviceRecords').findOneAndUpdate(
    { _id: id, version, ...(transition ? { status: transition.from } : {}) },
    { ...(changes ? { $set: changes } : {}), $currentDate: { updatedAt: true }, $inc: { version: new Int32(transition?.steps ?? 1) } },
    { returnDocument: 'after', session },
  );
  if (!updated) throw new Error('Service record write fence did not match');
  return updated;
}

export function publicServiceRecord(row: WithId<ServiceRecordDocument>) {
  return {
    id: row._id.toHexString(),
    vehicleId: row.vehicleId.toHexString(),
    description: row.description,
    status: row.status,
    ...(row.kind === 'preventive' ? { kind: row.kind, cycleKey: row.cycleKey, dueAt: row.dueAt.toISOString() } : {}),
    ...(row.scheduledAt ? { scheduledAt: row.scheduledAt.toISOString() } : {}),
    ...(row.completedAt ? { completedAt: row.completedAt.toISOString() } : {}),
    ...(row.completedOdometer !== undefined ? {
      completedOdometer: Long.isLong(row.completedOdometer) ? row.completedOdometer.toNumber() : row.completedOdometer,
    } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
