import type { Db, ObjectId } from 'mongodb';
import type { ServiceScope } from '../authz/policy.ts';
import { appendServiceEvent, readServiceEvents } from '../timeline/events.ts';
import type { ServiceEventView } from '../timeline/events.ts';
import { readVisibleServiceRecord } from './assignments.ts';
import { advanceRecord, serviceTransaction, versionNumber } from './records.ts';

type VisibleScope = Exclude<ServiceScope, { kind: 'denied' }>;

function publicEvent(event: ServiceEventView) {
  const common = {
    serviceRecordId: event.serviceRecordId.toHexString(), sequence: event.sequence,
    actorId: event.actorId?.toHexString() ?? null, occurredAt: event.occurredAt.toISOString(),
  };
  switch (event.type) {
    case 'created': return { ...common, type: event.type, details: {} };
    case 'statusChanged': return { ...common, type: event.type, details: { from: event.details.from, to: event.details.to } };
    case 'technicianAssigned':
    case 'technicianUnassigned': return { ...common, type: event.type, details: { technicianId: event.details.technicianId.toHexString() } };
    case 'noteAdded': return { ...common, type: event.type, details: { text: event.details.text } };
  }
}

export function readTimeline(db: Db, serviceRecordId: ObjectId, scope: VisibleScope, options: { after?: number; limit: number }) {
  return db.client.withSession((session) => session.withTransaction(async (active) => {
    if (!await readVisibleServiceRecord(db, serviceRecordId, scope, active)) return null;
    const items = await readServiceEvents(db, { serviceRecordId, ...options }, active);
    const last = items.length === options.limit ? items.at(-1) : undefined;
    // Keep the store's 100-row limit; probe only when a full page might have a successor.
    const more = last && (await readServiceEvents(db, { serviceRecordId, after: last.sequence, limit: 1 }, active)).length > 0;
    return { items: items.map(publicEvent), nextCursor: more ? last.sequence : null };
  }, serviceTransaction));
}

export function appendNote(db: Db, serviceRecordId: ObjectId, scope: VisibleScope, actorId: ObjectId, text: string) {
  return db.client.withSession((session) => session.withTransaction(async (active) => {
    const record = await readVisibleServiceRecord(db, serviceRecordId, scope, active);
    if (!record) return null;
    // Unassignment and other writes contend on this fence. Driver retries re-read scope.
    const updated = await advanceRecord(db, active, serviceRecordId, record.version);
    const event = {
      serviceRecordId, actorId, sequence: versionNumber(updated.version), occurredAt: updated.updatedAt,
      type: 'noteAdded' as const, details: { text },
    };
    await appendServiceEvent(db, active, event);
    return publicEvent(event);
  }, serviceTransaction));
}
