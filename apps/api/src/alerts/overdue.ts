import { MongoServerError } from 'mongodb';
import type { Db, Document, ObjectId } from 'mongodb';
import { serviceTransaction } from '../services/records.ts';
import { graceMilliseconds } from './policy.ts';

export const overdueIndex = 'serviceRecords_preventive_dueAt_id';
export const overdueIndexFilter = { kind: 'preventive', status: 'due' } as const;

interface Dismissal {
  _id: ObjectId;
  actorId: ObjectId;
  dismissedAt: Date;
}

interface OverdueRow {
  _id: ObjectId;
  vehicleId: ObjectId;
  registration: string;
  dueAt: Date;
}

export function overdueStages(now: Date, graceDays: number, options: { id?: ObjectId; ordered?: boolean } = {}): Document[] {
  const cutoff = new Date(now.getTime() - graceMilliseconds(graceDays));
  return [
    { $match: { ...overdueIndexFilter, dueAt: { $lt: cutoff }, ...(options.id ? { _id: options.id } : {}) } },
    ...(options.ordered ? [{ $sort: { dueAt: 1, _id: 1 } }] : []),
    { $lookup: {
      from: 'vehicles', localField: 'vehicleId', foreignField: '_id', as: 'vehicle',
      pipeline: [{ $match: { archivedAt: null } }, { $project: { _id: 0, registrationNormalized: 1 } }],
    } },
    { $unwind: '$vehicle' },
    { $project: { vehicleId: 1, dueAt: 1, registration: '$vehicle.registrationNormalized' } },
  ];
}

export async function listOverdueAlerts(db: Db, now: Date, graceDays: number, { page, limit }: { page: number; limit: number }) {
  const result = await db.collection('serviceRecords').aggregate<{ items: OverdueRow[]; counts: { total: number }[] }>([
    ...overdueStages(now, graceDays, { ordered: true }),
    { $lookup: { from: 'alertDismissals', localField: '_id', foreignField: '_id', as: 'dismissal', pipeline: [{ $project: { _id: 1 } }] } },
    { $match: { 'dismissal.0': { $exists: false } } },
    { $unset: 'dismissal' },
    { $facet: { items: [{ $skip: (page - 1) * limit }, { $limit: limit }], counts: [{ $count: 'total' }] } },
  ], { readConcern: { level: 'snapshot' }, hint: overdueIndex }).next();
  return {
    items: (result?.items ?? []).map((row) => ({
      serviceRecordId: row._id.toHexString(), vehicleId: row.vehicleId.toHexString(), registration: row.registration,
      dueAt: row.dueAt.toISOString(), overdueAt: new Date(row.dueAt.getTime() + graceMilliseconds(graceDays)).toISOString(),
    })),
    total: result?.counts[0]?.total ?? 0, page, limit,
  };
}

class ConcurrentDismissal extends Error {}

export async function dismissOverdueAlert(db: Db, serviceRecordId: ObjectId, actorId: ObjectId, now: Date, graceDays: number) {
  const dismissals = db.collection<Dismissal>('alertDismissals');
  const attempt = () => db.client.withSession((session) => session.withTransaction(async (active) => {
    if (await dismissals.findOne({ _id: serviceRecordId }, { session: active })) return true;
    const eligible = await db.collection('serviceRecords').aggregate([
      ...overdueStages(now, graceDays, { id: serviceRecordId }), { $limit: 1 },
    ], { session: active }).next();
    if (!eligible) return false;
    try {
      await dismissals.insertOne({ _id: serviceRecordId, actorId, dismissedAt: now }, { session: active });
    } catch (error) {
      if (error instanceof MongoServerError && error.code === 11000 && error.keyPattern?._id === 1) {
        throw new ConcurrentDismissal('Concurrent alert dismissal', { cause: error });
      }
      throw error;
    }
    return true;
  }, serviceTransaction));
  try {
    return await attempt();
  } catch (error) {
    // The duplicate aborted the transaction; re-read the winning insert in a new snapshot.
    if (!(error instanceof ConcurrentDismissal)) throw error;
    return attempt();
  }
}
