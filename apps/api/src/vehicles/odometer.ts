import { Long, ObjectId } from 'mongodb';
import type { ClientSession, Db, TransactionOptions, WithId } from 'mongodb';
import type { VehicleDocument } from './model.ts';

const transaction: TransactionOptions = {
  readConcern: { level: 'snapshot' },
  writeConcern: { w: 'majority' },
  readPreference: 'primary',
};

export interface OdometerReading {
  vehicleId: ObjectId;
  value: Long;
  actorId: ObjectId;
  recordedAt: Date;
  effectiveAt: Date;
  source: 'initial' | 'manual';
}

type Metadata = Partial<Omit<VehicleDocument, 'odometer' | 'archivedAt' | 'createdAt' | 'updatedAt'>>;
export type OdometerPatch =
  | { kind: 'increased' | 'equal'; vehicle: WithId<VehicleDocument> }
  | { kind: 'lower' | 'missing' };

function asLong(value: Long | number) {
  return Long.isLong(value) ? value : Long.fromNumber(value);
}

async function inTransaction<T>(db: Db, run: (session: ClientSession) => Promise<T>) {
  return db.client.withSession((session) => session.withTransaction(run, transaction));
}

export async function createVehicleWithReading(db: Db, document: VehicleDocument, actorId: ObjectId) {
  const vehicles = db.collection<VehicleDocument>('vehicles');
  const readings = db.collection<OdometerReading>('odometerReadings');
  return inTransaction(db, async (session) => {
    const { insertedId } = await vehicles.insertOne(document, { session });
    const at = document.createdAt;
    await readings.insertOne({
      vehicleId: insertedId, value: asLong(document.odometer), actorId, recordedAt: at, effectiveAt: at, source: 'initial',
    }, { session });
    return { ...document, _id: insertedId };
  });
}

export async function applyOdometerPatch(db: Db, input: {
  vehicleId: ObjectId;
  actorId: ObjectId;
  reading: number;
  metadata: Metadata;
}): Promise<OdometerPatch> {
  const vehicles = db.collection<VehicleDocument>('vehicles');
  const readings = db.collection<OdometerReading>('odometerReadings');
  const proposed = Long.fromNumber(input.reading);
  return inTransaction(db, async (session) => {
    const increased = await vehicles.findOneAndUpdate(
      { _id: input.vehicleId, odometer: { $lt: proposed } },
      { $set: { ...input.metadata, odometer: proposed }, $currentDate: { updatedAt: true } },
      { returnDocument: 'after', session },
    );
    if (increased) {
      const at = increased.updatedAt;
      await readings.insertOne({
        vehicleId: input.vehicleId, value: proposed, actorId: input.actorId,
        recordedAt: at, effectiveAt: at, source: 'manual',
      }, { session });
      return { kind: 'increased', vehicle: increased };
    }
    const current = await vehicles.findOne({ _id: input.vehicleId }, { session });
    if (!current) return { kind: 'missing' };
    const order = asLong(current.odometer).compare(proposed);
    if (order > 0) return { kind: 'lower' };
    if (order < 0) throw new Error('Stored odometer did not match the conditional update');
    if (Object.keys(input.metadata).length === 0) return { kind: 'equal', vehicle: current };
    const edited = await vehicles.findOneAndUpdate(
      { _id: input.vehicleId, odometer: proposed },
      { $set: input.metadata, $currentDate: { updatedAt: true } },
      { returnDocument: 'after', session },
    );
    if (!edited) throw new Error('Equal odometer update did not match its predicate');
    return { kind: 'equal', vehicle: edited };
  });
}
