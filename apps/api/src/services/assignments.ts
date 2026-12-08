import { Int32, ObjectId } from 'mongodb';
import type { ClientSession, Db, TransactionOptions, WithId } from 'mongodb';
import type { ServiceScope } from '../authz/policy.ts';
import { appendServiceEvent } from '../timeline/events.ts';
import type { ServiceRecordDocument } from './records.ts';

const transaction: TransactionOptions = {
  readConcern: { level: 'snapshot' },
  writeConcern: { w: 'majority' },
  readPreference: 'primary',
};

interface AssignmentDocument {
  serviceRecordId: ObjectId;
  technicianId: ObjectId;
  assignedAt: Date;
}

type AssignmentResult = { kind: 'unchanged' | 'changed' } | { kind: 'missing-record' } | { kind: 'missing-technician' };

function versionNumber(value: Int32 | number) {
  return value instanceof Int32 ? value.valueOf() : Number(value);
}

async function advanceRecord(
  db: Db,
  session: ClientSession,
  id: ObjectId,
  version: Int32 | number,
  extra: Partial<Pick<ServiceRecordDocument, 'description'>> = {},
) {
  // Membership changes and description edits must contend on this same record.
  const updated = await db.collection<ServiceRecordDocument>('serviceRecords').findOneAndUpdate(
    { _id: id, version },
    { ...(extra.description === undefined ? {} : { $set: extra }), $currentDate: { updatedAt: true }, $inc: { version: new Int32(1) } },
    { returnDocument: 'after', session },
  );
  if (!updated) throw new Error('Service record version changed during assignment');
  return updated;
}

export async function assignTechnician(db: Db, input: {
  serviceRecordId: ObjectId;
  technicianId: ObjectId;
  actorId: ObjectId;
}): Promise<AssignmentResult> {
  return db.client.withSession((session) => session.withTransaction(async (active) => {
    const records = db.collection<ServiceRecordDocument>('serviceRecords');
    const assignments = db.collection('assignments');
    const record = await records.findOne({ _id: input.serviceRecordId }, { session: active, projection: { version: 1 } });
    if (!record) return { kind: 'missing-record' as const };
    const existing = await assignments.findOne({
      serviceRecordId: input.serviceRecordId, technicianId: input.technicianId,
    }, { session: active });
    const technician = await db.collection('users').findOne(
      { _id: input.technicianId, role: 'technician' },
      { session: active, projection: { _id: 1 } },
    );
    if (!technician) return { kind: 'missing-technician' as const };
    if (existing) return { kind: 'unchanged' as const };
    const updated = await advanceRecord(db, active, input.serviceRecordId, record.version);
    await assignments.insertOne({
      serviceRecordId: input.serviceRecordId,
      technicianId: input.technicianId,
      assignedAt: updated.updatedAt,
    }, { session: active });
    await appendServiceEvent(db, active, {
      serviceRecordId: input.serviceRecordId,
      sequence: versionNumber(updated.version),
      actorId: input.actorId,
      occurredAt: updated.updatedAt,
      type: 'technicianAssigned',
      details: { technicianId: input.technicianId },
    });
    return { kind: 'changed' as const };
  }, transaction));
}

export async function unassignTechnician(db: Db, input: {
  serviceRecordId: ObjectId;
  technicianId: ObjectId;
  actorId: ObjectId;
}): Promise<AssignmentResult> {
  return db.client.withSession((session) => session.withTransaction(async (active) => {
    const assignments = db.collection('assignments');
    const record = await db.collection<ServiceRecordDocument>('serviceRecords').findOne(
      { _id: input.serviceRecordId },
      { session: active, projection: { version: 1 } },
    );
    if (!record) return { kind: 'missing-record' as const };
    const existing = await assignments.findOne({
      serviceRecordId: input.serviceRecordId, technicianId: input.technicianId,
    }, { session: active });
    if (!existing) return { kind: 'unchanged' as const };
    const updated = await advanceRecord(db, active, input.serviceRecordId, record.version);
    await assignments.deleteOne({ _id: existing._id }, { session: active });
    await appendServiceEvent(db, active, {
      serviceRecordId: input.serviceRecordId,
      sequence: versionNumber(updated.version),
      actorId: input.actorId,
      occurredAt: updated.updatedAt,
      type: 'technicianUnassigned',
      details: { technicianId: input.technicianId },
    });
    return { kind: 'changed' as const };
  }, transaction));
}

export async function editAssignedDescription(db: Db, input: {
  serviceRecordId: ObjectId;
  technicianId: ObjectId;
  description: string;
}) {
  return db.client.withSession((session) => session.withTransaction(async (active) => {
    const assigned = await db.collection('assignments').findOne({
      serviceRecordId: input.serviceRecordId, technicianId: input.technicianId,
    }, { session: active, projection: { _id: 1 } });
    if (!assigned) return { kind: 'missing' as const };
    const record = await db.collection<ServiceRecordDocument>('serviceRecords').findOne(
      { _id: input.serviceRecordId },
      { session: active },
    );
    if (!record) return { kind: 'missing' as const };
    const updated = await advanceRecord(db, active, input.serviceRecordId, record.version, {
      description: input.description,
    });
    return { kind: 'edited' as const, record: updated };
  }, transaction));
}

export async function readVisibleServiceRecord(db: Db, id: ObjectId, scope: Exclude<ServiceScope, { kind: 'denied' }>) {
  if (scope.kind === 'all') return db.collection<ServiceRecordDocument>('serviceRecords').findOne({ _id: id });
  const rows = await db.collection('assignments').aggregate<WithId<ServiceRecordDocument>>([
    { $match: { serviceRecordId: id, technicianId: scope.technicianId } },
    { $lookup: { from: 'serviceRecords', localField: 'serviceRecordId', foreignField: '_id', as: 'record' } },
    { $unwind: '$record' },
    { $replaceRoot: { newRoot: '$record' } },
    { $limit: 1 },
  ]).toArray();
  return rows[0] ?? null;
}

export async function listScopedServiceRecords(
  db: Db,
  scope: Exclude<ServiceScope, { kind: 'denied' }>,
  options: { after?: ObjectId; limit: number },
) {
  if (scope.kind === 'all') {
    const filter = options.after ? { _id: { $lt: options.after } } : {};
    return db.collection<ServiceRecordDocument>('serviceRecords').find(filter).sort({ _id: -1 }).limit(options.limit + 1).toArray();
  }
  return db.collection('assignments').aggregate<WithId<ServiceRecordDocument>>([
    { $match: { technicianId: scope.technicianId, ...(options.after ? { serviceRecordId: { $lt: options.after } } : {}) } },
    { $sort: { serviceRecordId: -1 } },
    { $lookup: { from: 'serviceRecords', localField: 'serviceRecordId', foreignField: '_id', as: 'record' } },
    { $unwind: '$record' },
    { $limit: options.limit + 1 },
    { $replaceRoot: { newRoot: '$record' } },
  ], { hint: 'assignments_technician_record' }).toArray();
}

export async function listAssignments(db: Db, serviceRecordId: ObjectId, options: { after?: ObjectId; limit: number }) {
  const record = await db.collection('serviceRecords').findOne({ _id: serviceRecordId }, { projection: { _id: 1 } });
  if (!record) return null;
  const filter = { serviceRecordId, ...(options.after ? { technicianId: { $lt: options.after } } : {}) };
  return db.collection<AssignmentDocument>('assignments').find(filter).sort({ technicianId: -1 }).limit(options.limit + 1).toArray();
}

export function publicAssignment(row: { technicianId: ObjectId; assignedAt: Date }) {
  return { technicianId: row.technicianId.toHexString(), assignedAt: row.assignedAt.toISOString() };
}
