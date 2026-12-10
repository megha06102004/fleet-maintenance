import type { Db, ObjectId } from 'mongodb';
import { overdueIndex, overdueStages } from '../alerts/overdue.ts';
import { serviceTransaction } from '../services/records.ts';
import type { ServiceStatus } from '../timeline/events.ts';

const dayMs = 24 * 60 * 60 * 1000;
const weekMs = 7 * dayMs;

export function weekStarts(now: Date) {
  const midnight = new Date(now);
  midnight.setUTCHours(0, 0, 0, 0);
  const daysSinceMonday = (midnight.getUTCDay() + 6) % 7;
  const monday = midnight.getTime() - daysSinceMonday * dayMs;
  return Array.from({ length: 8 }, (_, i) => new Date(monday - (7 - i) * weekMs));
}

export async function readDashboard(db: Db, now: Date, graceDays: number, { page, limit }: { page: number; limit: number }) {
  const starts = weekStarts(now);
  const records = db.collection('serviceRecords');
  const users = db.collection('users');
  // Sequential reads share the transaction's snapshot; do not parallelize on this session.
  return db.client.withSession((session) => session.withTransaction(async (active) => {
    const options = { session: active, allowDiskUse: true };
    const vehicleTotals = await records.aggregate<{ vehiclesDue: number; vehiclesInService: number }>([
      { $match: { status: { $in: ['due', 'in_service'] } } },
      { $group: { _id: '$vehicleId', due: { $max: { $cond: [{ $eq: ['$status', 'due'] }, 1, 0] } },
        inService: { $max: { $cond: [{ $eq: ['$status', 'in_service'] }, 1, 0] } } } },
      { $lookup: {
        from: 'vehicles', localField: '_id', foreignField: '_id', as: 'vehicle',
        pipeline: [{ $match: { archivedAt: null } }, { $project: { _id: 1 } }],
      } },
      { $match: { 'vehicle.0': { $exists: true } } },
      { $group: { _id: null, vehiclesDue: { $sum: '$due' }, vehiclesInService: { $sum: '$inService' } } },
    ], options).next();
    const overdue = await records.aggregate<{ total: number }>([
      ...overdueStages(now, graceDays), { $group: { _id: '$vehicleId' } }, { $count: 'total' },
    ], { ...options, hint: overdueIndex }).next();
    const statusRows = await records.aggregate<{ _id: ServiceStatus; count: number }>([
      { $match: { status: { $in: ['due', 'booked', 'in_service', 'completed'] } } },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ], options).toArray();
    const byStatus = { due: 0, booked: 0, in_service: 0, completed: 0 };
    for (const row of statusRows) byStatus[row._id] = row.count;

    const weekly = await records.aggregate<{ _id: Date; completed: number }>([
      { $match: { status: 'completed', completedAt: { $gte: starts[0], $lte: now } } },
      // Reject non-date legacy values (including arrays that satisfy a range match).
      { $match: { $expr: { $eq: [{ $type: '$completedAt' }, 'date'] } } },
      { $group: { _id: { $dateTrunc: { date: '$completedAt', unit: 'week', startOfWeek: 'monday', timezone: 'UTC' } }, completed: { $sum: 1 } } },
    ], options).toArray();
    const completedByStart = new Map(weekly.map((row) => [row._id.getTime(), row.completed]));
    const completionsByWeek = starts.map((date) => ({ weekStart: date.toISOString(), completed: completedByStart.get(date.getTime()) ?? 0 }));

    const technicians = await users.aggregate<{ items: { _id: ObjectId; email: string; count: number }[]; totals: { total: number }[] }>([
      { $match: { role: 'technician' } },
      { $project: { email: '$emailNormalized' } },
      // The following unwind is coalesced into this lookup, so one technician's assignments are streamed rather than buffered.
      { $lookup: { from: 'assignments', localField: '_id', foreignField: 'technicianId', as: 'assignment' } },
      { $unwind: { path: '$assignment', preserveNullAndEmptyArrays: true } },
      { $lookup: { from: 'serviceRecords', localField: 'assignment.serviceRecordId', foreignField: '_id', as: 'record' } },
      { $group: {
        _id: '$_id', email: { $first: '$email' },
        count: { $sum: { $cond: [{ $gt: [{ $size: '$record' }, 0] }, 1, 0] } },
      } },
      { $sort: { count: -1, _id: 1 } },
      { $facet: { items: [{ $skip: (page - 1) * limit }, { $limit: limit }], totals: [{ $count: 'total' }] } },
    ], options).next();
    return {
      asOf: now.toISOString(), timezone: 'UTC',
      headline: {
        vehiclesDue: vehicleTotals?.vehiclesDue ?? 0, vehiclesInService: vehicleTotals?.vehiclesInService ?? 0,
        vehiclesOverdue: overdue?.total ?? 0, servicesCompletedThisWeek: completionsByWeek.at(-1)?.completed ?? 0,
      },
      byStatus,
      byTechnician: {
        items: (technicians?.items ?? []).map(({ _id, email, count }) => ({ id: _id.toHexString(), email, count })),
        total: technicians?.totals[0]?.total ?? 0, page, limit,
      },
      completionsByWeek,
    };
  }, serviceTransaction));
}
