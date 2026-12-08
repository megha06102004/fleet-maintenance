import { Int32, Long, MongoServerError, ObjectId } from 'mongodb';
import type { ClientSession, Db, WithId } from 'mongodb';
import { appendServiceEvent } from '../timeline/events.ts';
import type { ServiceStatus } from '../timeline/events.ts';
import type { VehicleDocument } from '../vehicles/model.ts';
import type { OdometerReading } from '../vehicles/odometer.ts';
import { serviceTransaction } from './records.ts';
import type { ServiceRecordDocument } from './records.ts';

const activeStatuses: ServiceStatus[] = ['due', 'booked', 'in_service'];
export const activePreventive = { kind: 'preventive' as const, status: { $in: activeStatuses } };
export const cycleIndex = 'serviceRecords_vehicle_cycle_unique';
export const activeIndex = 'serviceRecords_vehicle_active_preventive_unique';

const dayMs = 24 * 60 * 60 * 1000;
const observationOrder = { recordedAt: 1, _id: 1 } as const;
const distance = (value: Long | number) => Long.isLong(value) ? value.toNumber() : value;
class DueInsertRace extends Error {}

export async function withDueTransaction<T>(db: Db, run: (session: ClientSession) => Promise<T>) {
  const attempt = () => db.client.withSession((session) => session.withTransaction(run, serviceTransaction));
  try {
    return await attempt();
  } catch (error) {
    // A duplicate aborts the whole transaction. Only our insert's indexes merit a fresh snapshot.
    if (!(error instanceof DueInsertRace)) throw error;
    return attempt();
  }
}

export async function reconcileDueInTransaction(db: Db, session: ClientSession, vehicle: WithId<VehicleDocument>,
  observedAt: Date, previousOdometer = vehicle.odometer,
) {
  if (!session.inTransaction()) throw new TypeError('Due reconciliation requires an active transaction');
  if (vehicle.archivedAt !== null) return false;
  const vehicleId = vehicle._id;
  const vehicles = db.collection<VehicleDocument>('vehicles');
  const readings = db.collection<OdometerReading>('odometerReadings');
  const baselineAt = vehicle.baselineAt ?? vehicle.createdAt;
  let baseline = vehicle.baselineOdometer ?? vehicle.initialOdometerSnapshot;
  let initialOdometerSnapshot: Long | undefined;
  if (baseline === undefined) {
    const initial = await readings.findOne({ vehicleId, source: 'initial' }, { session, sort: observationOrder });
    baseline = initial?.value ?? previousOdometer;
    if (!initial) initialOdometerSnapshot = Long.fromNumber(distance(baseline));
  }

  const records = db.collection<ServiceRecordDocument>('serviceRecords');
  const cycleKey = vehicle.baselineServiceRecordId ? `completed:${vehicle.baselineServiceRecordId.toHexString()}`
    : vehicle.baselineAt ? `legacy:${baselineAt.getTime()}:${distance(baseline)}` : 'initial';
  const dateThreshold = baselineAt.getTime() + Number(vehicle.intervalDays) * dayMs;
  const interval = distance(vehicle.intervalDistance);
  const dateDue = dateThreshold <= observedAt.getTime();
  const mileageDue = distance(vehicle.odometer) - distance(baseline) >= interval;
  const due = (dateDue || mileageDue)
    && !await records.findOne({ vehicleId, ...activePreventive }, { session, projection: { _id: 1 } })
    && !await records.findOne({ vehicleId, cycleKey, kind: 'preventive' }, { session, projection: { _id: 1 } });
  if (!due && initialOdometerSnapshot === undefined) return false;

  // A new token guarantees a write even when other fields are unchanged. All competing
  // archive, completion, and mileage changes touch this same row and force a snapshot retry.
  const fence = await vehicles.updateOne({ _id: vehicleId, archivedAt: null }, {
    $set: { dueWriteFence: new ObjectId(), ...(initialOdometerSnapshot === undefined ? {} : { initialOdometerSnapshot }) },
  }, { session });
  if (!fence.matchedCount) throw new Error('Due reconciliation vehicle fence did not match');
  if (!due) return false;

  let dueMs = dateDue ? dateThreshold : Infinity;
  if (mileageDue) {
    // Only add after subtraction proves the threshold fits in the current safe integer.
    const evidence = await readings.findOne({
      vehicleId,
      value: { $gte: Long.fromNumber(distance(baseline) + interval) },
      recordedAt: { $gte: baselineAt, $lte: new Date(Math.min(dueMs, observedAt.getTime())) },
    }, { session, sort: observationOrder });
    dueMs = Math.min(dueMs, Math.max(baselineAt.getTime(), (evidence?.recordedAt ?? observedAt).getTime()));
  }

  const recordId = new ObjectId();
  try {
    await records.insertOne({
      _id: recordId, vehicleId, kind: 'preventive', cycleKey, dueAt: new Date(dueMs),
      description: 'Preventive maintenance', status: 'due', version: new Int32(1),
      createdAt: observedAt, updatedAt: observedAt,
    }, { session });
  } catch (error) {
    if (error instanceof MongoServerError && error.code === 11000
      && (error.message.includes(` index: ${cycleIndex} dup key:`)
        || error.message.includes(` index: ${activeIndex} dup key:`))) {
      throw new DueInsertRace('Concurrent preventive insert', { cause: error });
    }
    throw error;
  }
  await appendServiceEvent(db, session, {
    serviceRecordId: recordId, sequence: 1, actorId: null, occurredAt: observedAt, type: 'created', details: {},
  });
  return true;
}

export function reconcileDueVehicle(db: Db, vehicleId: ObjectId, observedAt?: Date) {
  return withDueTransaction(db, async (session) => {
    const vehicle = await db.collection<VehicleDocument>('vehicles').findOne({ _id: vehicleId, archivedAt: null }, { session });
    return vehicle ? reconcileDueInTransaction(db, session, vehicle, observedAt ?? new Date()) : false;
  });
}
