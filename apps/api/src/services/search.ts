import type { Db, Document, Filter, ObjectId, WithId } from 'mongodb';
import { assignmentFilter } from '../authz/policy.ts';
import type { ServiceScope } from '../authz/policy.ts';
import { lifecycleOrder } from './model.ts';
import type { ServiceSearchOptions } from './model.ts';
import type { ServiceRecordDocument } from './records.ts';

interface SearchPage {
  items: WithId<ServiceRecordDocument>[];
  total: number;
}

function requireAssignment(technicianId: ObjectId): Document[] {
  // Start from one row per service record. An indexed existence lookup never projects a roster
  // or multiplies that row, even when the service has more than one matching assignment.
  return [
    { $lookup: {
      from: 'assignments', localField: '_id', foreignField: 'serviceRecordId', as: 'matchedAssignment',
      pipeline: [{ $match: { technicianId } }, { $limit: 1 }, { $project: { _id: 1 } }],
    } },
    { $match: { 'matchedAssignment.0': { $exists: true } } },
    { $unset: 'matchedAssignment' },
  ];
}

export async function searchServiceRecords(
  db: Db,
  scope: Exclude<ServiceScope, { kind: 'denied' }>,
  { q, vehicleId, status, technicianId, sort = 'updatedAt', direction = 'desc', page, limit }: ServiceSearchOptions,
): Promise<SearchPage> {
  const caller = scope.kind === 'all' ? undefined : assignmentFilter(scope).technicianId;
  const filterTechnician = technicianId && !technicianId.equals(caller) ? technicianId : undefined;
  // A filter names a current vehicle or technician, not a dangling stored reference.
  const [vehicle, technician] = await Promise.all([
    vehicleId && db.collection('vehicles').findOne({ _id: vehicleId }, { projection: { _id: 1 } }),
    filterTechnician && db.collection('users').findOne({ _id: filterTechnician, role: 'technician' }, { projection: { _id: 1 } }),
  ]);
  if ((vehicleId && !vehicle) || (filterTechnician && !technician)) return { items: [], total: 0 };

  const match: Filter<ServiceRecordDocument> = {
    ...(vehicleId ? { vehicleId } : {}),
    ...(status ? { status } : {}),
    ...(q ? { description: { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } } : {}),
  };
  const order = direction === 'asc' ? 1 : -1;
  const sortKey = sort === 'status' ? 'statusRank' : sort;
  const pipeline: Document[] = [{ $match: match }];
  if (caller) pipeline.push(...requireAssignment(caller));
  if (filterTechnician) pipeline.push(...requireAssignment(filterTechnician));
  if (sort === 'status') pipeline.push({ $set: { statusRank: { $indexOfArray: [lifecycleOrder, '$status'] } } });
  if (sort === 'scheduledAt') pipeline.push({ $set: { noSchedule: { $eq: [{ $ifNull: ['$scheduledAt', null] }, null] } } });
  // Keep the potentially large blocking sort outside $facet so MongoDB can spill it to disk.
  pipeline.push(
    { $sort: { ...(sort === 'scheduledAt' ? { noSchedule: 1 } : {}), [sortKey]: order, _id: -1 } },
    { $facet: { items: [{ $skip: (page - 1) * limit }, { $limit: limit }], counts: [{ $count: 'total' }] } },
    { $project: { _id: 0, items: 1, total: { $ifNull: [{ $arrayElemAt: ['$counts.total', 0] }, 0] } } },
  );
  return await db.collection('serviceRecords').aggregate<SearchPage>(pipeline, {
    allowDiskUse: true, readConcern: { level: 'snapshot' },
  }).next() ?? { items: [], total: 0 };
}
