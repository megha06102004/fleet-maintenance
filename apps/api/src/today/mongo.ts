import type { AggregateOptions, Db, Document, ObjectId } from 'mongodb';
import { graceMilliseconds } from '../alerts/policy.ts';
import type { ServiceScope } from '../authz/policy.ts';
import { serviceTransaction } from '../services/records.ts';
import { todayBounds, todayFrame, todayItemLimit } from './report.ts';
import type { TodayBucket, TodayItem, TodayReport, TodayStatus } from './report.ts';

type ReadableScope = Exclude<ServiceScope, { kind: 'denied' }>;

type TodayRow = {
  _id: ObjectId;
  vehicleId: ObjectId;
  registration: string;
  description: string;
  status: TodayStatus;
  dueAt?: Date;
  scheduledAt?: Date;
};

function toItem(row: TodayRow): TodayItem {
  return {
    serviceRecordId: row._id.toHexString(),
    vehicleId: row.vehicleId.toHexString(),
    registration: row.registration,
    description: row.description,
    status: row.status,
    dueAt: row.dueAt ? row.dueAt.toISOString() : null,
    scheduledAt: row.scheduledAt ? row.scheduledAt.toISOString() : null,
  };
}

function activeVehicle(): Document[] {
  return [
    { $lookup: {
      from: 'vehicles', localField: 'vehicleId', foreignField: '_id', as: 'vehicle',
      pipeline: [{ $match: { archivedAt: null } }, { $project: { _id: 0, registrationNormalized: 1 } }],
    } },
    { $unwind: '$vehicle' },
    { $set: { registration: '$vehicle.registrationNormalized' } },
    { $unset: 'vehicle' },
  ];
}

function assignedTo(technicianId: ObjectId): Document[] {
  return [
    { $lookup: {
      from: 'assignments',
      let: { recordId: '$_id' },
      pipeline: [
        { $match: { $expr: { $and: [
          { $eq: ['$serviceRecordId', '$$recordId'] },
          { $eq: ['$technicianId', technicianId] },
        ] } } },
        { $limit: 1 },
      ],
      as: 'mine',
    } },
    { $match: { 'mine.0': { $exists: true } } },
    { $unset: 'mine' },
  ];
}

function withoutEligibleTechnician(): Document[] {
  return [
    { $lookup: {
      from: 'assignments',
      let: { recordId: '$_id' },
      pipeline: [
        { $match: { $expr: { $eq: ['$serviceRecordId', '$$recordId'] } } },
        { $lookup: {
          from: 'users',
          let: { technicianId: '$technicianId' },
          pipeline: [
            { $match: { $expr: { $and: [{ $eq: ['$_id', '$$technicianId'] }, { $eq: ['$role', 'technician'] }] } } },
            { $project: { _id: 1 } },
            { $limit: 1 },
          ],
          as: 'technician',
        } },
        { $match: { 'technician.0': { $exists: true } } },
        { $project: { _id: 1 } },
        { $limit: 1 },
      ],
      as: 'eligible',
    } },
    { $match: { 'eligible.0': { $exists: false } } },
    { $unset: 'eligible' },
  ];
}

async function bucket(
  db: Db,
  match: Document,
  sort: Document,
  scope: ReadableScope,
  extra: Document[],
  options: AggregateOptions,
): Promise<TodayBucket> {
  const result = await db.collection('serviceRecords').aggregate<{ items: TodayRow[]; counts: { total: number }[] }>([
    { $match: match },
    ...activeVehicle(),
    ...(scope.kind === 'assigned' ? assignedTo(scope.technicianId) : []),
    ...extra,
    { $facet: {
      items: [{ $sort: sort }, { $limit: todayItemLimit }, { $project: {
        vehicleId: 1, registration: 1, description: 1, status: 1, dueAt: 1, scheduledAt: 1,
      } }],
      counts: [{ $count: 'total' }],
    } },
  ], options).next();
  return { total: result?.counts[0]?.total ?? 0, items: (result?.items ?? []).map(toItem) };
}

export async function readToday(db: Db, now: Date, graceDays: number, scope: ReadableScope): Promise<TodayReport> {
  const bounds = todayBounds(now);
  const cutoff = new Date(now.getTime() - graceMilliseconds(graceDays));
  return db.client.withSession((session) => session.withTransaction(async (active) => {
    const options = { session: active, allowDiskUse: true };
    const overdue = await bucket(db, {
      kind: 'preventive', status: 'due', dueAt: { $lt: cutoff },
    }, { dueAt: 1, _id: 1 }, scope, [], options);
    const dueSoon = await bucket(db, {
      kind: 'preventive', status: 'due', dueAt: { $gte: bounds.start, $lt: bounds.dueSoonEnd },
    }, { dueAt: 1, _id: 1 }, scope, [], options);
    const bookedToday = await bucket(db, {
      status: { $in: ['booked', 'in_service'] }, scheduledAt: { $gte: bounds.start, $lt: bounds.bookedEnd },
    }, { scheduledAt: 1, _id: 1 }, scope, [], options);
    const categories: TodayReport['categories'] = { overdue, dueSoon, bookedToday };
    if (scope.kind === 'all') {
      categories.unassigned = await bucket(db, {
        status: { $in: ['due', 'booked', 'in_service'] },
      }, { updatedAt: -1, _id: 1 }, scope, withoutEligibleTechnician(), options);
    }
    return { ...todayFrame(now), categories };
  }, serviceTransaction));
}
