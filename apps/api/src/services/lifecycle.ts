import { Long } from 'mongodb';
import type { Db, ObjectId } from 'mongodb';
import { resetServiceBaselines } from '../vehicles/odometer.ts';
import { appendServiceEvent } from '../timeline/events.ts';
import type { ServiceStatus } from '../timeline/events.ts';
import { appendTechnicianAssignment, findEligibleTechnician } from './assignments.ts';
import { advanceRecord, serviceTransaction, versionNumber } from './records.ts';
import type { ServiceRecordDocument } from './records.ts';

const transitions = {
  book: { from: 'due', to: 'booked', conflict: 'BOOKING_STATE_CONFLICT' },
  start: { from: 'booked', to: 'in_service', conflict: 'START_STATE_CONFLICT' },
  complete: { from: 'in_service', to: 'completed', conflict: 'COMPLETION_STATE_CONFLICT' },
} as const satisfies Record<string, { from: ServiceStatus; to: ServiceStatus; conflict: string }>;

type Transition = { serviceRecordId: ObjectId; actorId: ObjectId } & (
  | { action: 'book'; technicianId: ObjectId; scheduledAt: Date }
  | { action: 'start' }
  | { action: 'complete'; completedAt: Date; completedOdometer: number }
);

export function transitionServiceRecord(db: Db, input: Transition) {
  const rule = transitions[input.action];
  return db.client.withSession((session) => session.withTransaction(async (active) => {
    const pair = {
      serviceRecordId: input.serviceRecordId,
      technicianId: input.action === 'book' ? input.technicianId : input.actorId,
    };
    const record = await db.collection<ServiceRecordDocument>('serviceRecords').findOne({ _id: pair.serviceRecordId }, { session: active });
    if (!record) return { problem: 'SERVICE_NOT_FOUND' as const };
    const existing = await db.collection('assignments').findOne(pair, { session: active, projection: { _id: 1 } });
    if (input.action !== 'book' && !existing) return { problem: 'SERVICE_NOT_FOUND' as const };
    if (record.status !== rule.from) return { problem: rule.conflict };
    if (input.action === 'start' && !(record.scheduledAt instanceof Date && Number.isFinite(record.scheduledAt.getTime()))) {
      return { problem: 'START_SCHEDULE_REQUIRED' as const };
    }
    if (input.action === 'book' && !await findEligibleTechnician(db, active, pair.technicianId)) {
      return { problem: 'TECHNICIAN_NOT_FOUND' as const };
    }

    let completionFields: { completedAt: Date; completedOdometer: Long } | undefined;
    if (input.action === 'complete') {
      if (input.completedAt.getTime() > Date.now()) return { problem: 'COMPLETION_IN_FUTURE' as const };
      completionFields = { completedAt: input.completedAt, completedOdometer: Long.fromNumber(input.completedOdometer) };
      const failure = await resetServiceBaselines(db, active, {
        vehicleId: record.vehicleId, actorId: input.actorId, serviceRecordId: record._id, ...completionFields,
      });
      if (failure) return { problem: failure };
    }

    const addAssignment = input.action === 'book' && !existing;
    const updated = await advanceRecord(db, active, pair.serviceRecordId, record.version, {
      status: rule.to,
      ...completionFields,
      ...(input.action === 'book' ? { scheduledAt: input.scheduledAt } : {}),
    }, { from: rule.from, steps: addAssignment ? 2 : 1 });
    const sequence = versionNumber(updated.version);
    if (addAssignment) {
      await appendTechnicianAssignment(db, active, pair, input.actorId, sequence - 1, updated.updatedAt);
    }
    await appendServiceEvent(db, active, {
      serviceRecordId: pair.serviceRecordId, sequence, actorId: input.actorId, occurredAt: updated.updatedAt,
      type: 'statusChanged', details: { from: rule.from, to: rule.to },
    });
    return { record: updated };
  }, serviceTransaction));
}
