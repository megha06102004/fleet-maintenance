import { Long, ObjectId } from 'mongodb';
import type { ClientSession, Db, TransactionOptions, WithId } from 'mongodb';
import type { VehicleDocument } from './model.ts';
import { reconcileDueInTransaction, withDueTransaction } from '../services/due.ts';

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
  source: 'initial' | 'manual' | 'service_completion';
}

type Metadata = Partial<Pick<VehicleDocument, 'registrationNormalized' | 'make' | 'model' | 'intervalDays' | 'intervalDistance'>>;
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

export async function resetServiceBaselines(db: Db, session: ClientSession, input: {
  vehicleId: ObjectId;
  actorId: ObjectId;
  completedAt: Date;
  completedOdometer: Long;
  serviceRecordId: ObjectId;
}) {
  if (!session.inTransaction()) throw new TypeError('Baseline reset requires an active transaction');
  const vehicles = db.collection<VehicleDocument>('vehicles');
  const current = await vehicles.findOne({ _id: input.vehicleId }, { session });
  if (!current) return 'VEHICLE_NOT_FOUND' as const;
  if (current.baselineAt && input.completedAt < current.baselineAt) return 'COMPLETION_DATE_REGRESSION' as const;
  if (current.baselineOdometer !== undefined && input.completedOdometer.lessThan(asLong(current.baselineOdometer))) {
    return 'COMPLETION_ODOMETER_REGRESSION' as const;
  }
  // Writing the same row as manual increments and other completions makes a stale snapshot retry.
  const updated = await vehicles.findOneAndUpdate({ _id: input.vehicleId }, {
    $set: { baselineAt: input.completedAt, baselineOdometer: input.completedOdometer, baselineServiceRecordId: input.serviceRecordId },
    $max: { odometer: input.completedOdometer },
    $currentDate: { updatedAt: true },
  }, { returnDocument: 'after', session });
  if (!updated) throw new Error('Vehicle disappeared during baseline reset');
  if (input.completedOdometer.greaterThan(asLong(current.odometer))) {
    await db.collection<OdometerReading>('odometerReadings').insertOne({
      vehicleId: input.vehicleId, value: input.completedOdometer, actorId: input.actorId,
      recordedAt: updated.updatedAt, effectiveAt: input.completedAt, source: 'service_completion',
    }, { session });
  }
  return null;
}

export async function applyOdometerPatch(db: Db, input: {
  actorId: ObjectId;
  reading: number;
} & ({ vehicleId: ObjectId; metadata: Metadata } | { registrationNormalized: string; metadata: Record<string, never> })): Promise<OdometerPatch> {
  const vehicles = db.collection<VehicleDocument>('vehicles');
  const readings = db.collection<OdometerReading>('odometerReadings');
  const proposed = Long.fromNumber(input.reading);
  return withDueTransaction(db, async (session) => {
    // Resolve CSV registration in the conditional write itself, including on transaction retry.
    const target = 'vehicleId' in input ? { _id: input.vehicleId } : { registrationNormalized: input.registrationNormalized };
    const previous = await vehicles.findOneAndUpdate(
      { ...target, odometer: { $lt: proposed } },
      { $set: { ...input.metadata, odometer: proposed }, $currentDate: { updatedAt: true } },
      { returnDocument: 'before', session },
    );
    if (previous) {
      const increased = await vehicles.findOne({ _id: previous._id }, { session });
      if (!increased) throw new Error('Increased vehicle could not be read');
      const at = increased.updatedAt;
      await readings.insertOne({
        vehicleId: previous._id, value: proposed, actorId: input.actorId,
        recordedAt: at, effectiveAt: at, source: 'manual',
      }, { session });
      await reconcileDueInTransaction(db, session, increased, at, previous.odometer);
      return { kind: 'increased', vehicle: increased };
    }
    const current = await vehicles.findOne(target, { session });
    if (!current) return { kind: 'missing' };
    const order = asLong(current.odometer).compare(proposed);
    if (order > 0) return { kind: 'lower' };
    if (order < 0) throw new Error('Stored odometer did not match the conditional update');
    if (Object.keys(input.metadata).length === 0) return { kind: 'equal', vehicle: current };
    const edited = await vehicles.findOneAndUpdate(
      { ...target, odometer: proposed },
      { $set: input.metadata, $currentDate: { updatedAt: true } },
      { returnDocument: 'after', session },
    );
    if (!edited) throw new Error('Equal odometer update did not match its predicate');
    return { kind: 'equal', vehicle: edited };
  });
}
