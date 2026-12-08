import { Int32, ObjectId } from 'mongodb';
import type { ClientSession, Db, TransactionOptions, WithId } from 'mongodb';
import { appendServiceEvent } from '../timeline/events.ts';

const transaction: TransactionOptions = {
  readConcern: { level: 'snapshot' },
  writeConcern: { w: 'majority' },
  readPreference: 'primary',
};

export interface ServiceRecordDocument {
  vehicleId: ObjectId;
  description: string;
  status: 'due';
  version: Int32;
  createdAt: Date;
  updatedAt: Date;
}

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
  }, transaction));
}

export async function readServiceRecord(db: Db, id: ObjectId) {
  return db.collection<ServiceRecordDocument>('serviceRecords').findOne({ _id: id });
}

export async function listVehicleServiceRecords(db: Db, vehicleId: ObjectId, options: { after?: ObjectId; limit: number }) {
  const vehicle = await db.collection('vehicles').findOne({ _id: vehicleId }, { projection: { _id: 1 } });
  if (!vehicle) return null;
  const filter = { vehicleId, ...(options.after ? { _id: { $lt: options.after } } : {}) };
  const rows = await db.collection<ServiceRecordDocument>('serviceRecords')
    .find(filter).hint('serviceRecords_vehicleId_id').sort({ _id: -1 }).limit(options.limit + 1).toArray();
  return rows;
}

export function publicServiceRecord(row: WithId<ServiceRecordDocument>) {
  return {
    id: row._id.toHexString(),
    vehicleId: row.vehicleId.toHexString(),
    description: row.description,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
