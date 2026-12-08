import { Long, ObjectId } from 'mongodb';
import type { ClientSession, Db } from 'mongodb';

const statuses = ['due', 'booked', 'in_service', 'completed'] as const;
const noteLimit = 2000;

export type ServiceStatus = (typeof statuses)[number];
export type ServiceEventType = ServiceEvent['type'];

export type ServiceEvent =
  | { type: 'created'; details: Record<string, never> }
  | { type: 'statusChanged'; details: { from: ServiceStatus; to: ServiceStatus } }
  | { type: 'technicianAssigned'; details: { technicianId: ObjectId } }
  | { type: 'technicianUnassigned'; details: { technicianId: ObjectId } }
  | { type: 'noteAdded'; details: { text: string } };

export type ServiceEventInput = {
  serviceRecordId: ObjectId;
  sequence: number;
  actorId: ObjectId | null;
  occurredAt: Date;
} & ServiceEvent;

export type ServiceEventView = ServiceEventInput;

function safeInteger(value: number, minimum: number, label: string) {
  if (!Number.isSafeInteger(value) || value < minimum || value > Number.MAX_SAFE_INTEGER) {
    throw new TypeError(`${label} is outside the safe range`);
  }
  return value;
}

function isStatus(value: unknown): value is ServiceStatus {
  return typeof value === 'string' && statuses.some((status) => status === value);
}

function eventDetails(input: ServiceEventInput): ServiceEvent {
  const details = input.details as Record<string, unknown> | null;
  if (!details || typeof details !== 'object' || Array.isArray(details)) throw new TypeError('Event details are invalid');
  const keys = Object.keys(details);
  if (input.type === 'created') {
    if (keys.length !== 0) throw new TypeError('Created event details must be empty');
    return { type: 'created', details: {} };
  }
  if (input.type === 'statusChanged') {
    if (keys.length !== 2 || !isStatus(details.from) || !isStatus(details.to)) throw new TypeError('Status change details are invalid');
    return { type: 'statusChanged', details: { from: details.from, to: details.to } };
  }
  if (input.type === 'technicianAssigned' || input.type === 'technicianUnassigned') {
    if (keys.length !== 1 || !(details.technicianId instanceof ObjectId)) throw new TypeError('Assignment event details are invalid');
    return input.type === 'technicianAssigned'
      ? { type: 'technicianAssigned', details: { technicianId: details.technicianId } }
      : { type: 'technicianUnassigned', details: { technicianId: details.technicianId } };
  }
  if (input.type === 'noteAdded') {
    if (keys.length !== 1 || typeof details.text !== 'string') throw new TypeError('Note details are invalid');
    const text = details.text.trim();
    if (text.length === 0 || [...text].length > noteLimit) throw new TypeError('Note text is empty or longer than 2000 code points');
    return { type: 'noteAdded', details: { text } };
  }
  throw new TypeError('Event type is invalid');
}

export async function appendServiceEvent(db: Db, session: ClientSession, input: ServiceEventInput) {
  if (!session.inTransaction()) throw new TypeError('Timeline append requires an active transaction');
  if (!(input.serviceRecordId instanceof ObjectId)) throw new TypeError('Service record ID is invalid');
  if (!(input.occurredAt instanceof Date) || Number.isNaN(input.occurredAt.getTime())) throw new TypeError('Event time is invalid');
  if (input.actorId !== null && !(input.actorId instanceof ObjectId)) throw new TypeError('Actor ID is invalid');
  if (input.actorId === null && input.type !== 'created') throw new TypeError('Only a system-created event may omit an actor');
  const sequence = safeInteger(input.sequence, 1, 'Sequence');
  const event = eventDetails(input);
  await db.collection('serviceEvents').insertOne({
    serviceRecordId: input.serviceRecordId,
    sequence: Long.fromNumber(sequence),
    actorId: input.actorId,
    occurredAt: input.occurredAt,
    type: event.type,
    details: event.details,
  }, { session });
}

export async function readServiceEvents(
  db: Db,
  query: { serviceRecordId: ObjectId; after?: number; limit: number },
  session?: ClientSession,
) {
  if (!(query.serviceRecordId instanceof ObjectId)) throw new TypeError('Service record ID is invalid');
  safeInteger(query.limit, 1, 'Timeline limit');
  if (query.limit > 100) throw new TypeError('Timeline limit must be from 1 to 100');
  const filter: { serviceRecordId: ObjectId; sequence?: { $gt: Long } } = { serviceRecordId: query.serviceRecordId };
  if (query.after !== undefined) {
    filter.sequence = { $gt: Long.fromNumber(safeInteger(query.after, 0, 'Timeline cursor')) };
  }
  const rows = await db.collection('serviceEvents').find(filter, { session }).sort({ sequence: 1 }).limit(query.limit).toArray();
  return rows.map((row) => ({
    serviceRecordId: row.serviceRecordId,
    sequence: Long.isLong(row.sequence) ? row.sequence.toNumber() : Number(row.sequence),
    actorId: row.actorId ?? null,
    occurredAt: row.occurredAt,
    type: row.type,
    details: row.details,
  })) satisfies ServiceEventView[];
}
