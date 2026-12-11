import type { Db, ObjectId, WithId } from 'mongodb';
import { assignTechnician, editAssignedDescription, listAssignments, listScopedServiceRecords, readVisibleServiceRecord, unassignTechnician } from './assignments.ts';
import { createManualServiceRecord, listVehicleServiceRecords } from './records.ts';
import type { ServiceRecordDocument } from './records.ts';
import { transitionServiceRecord } from './lifecycle.ts';
import { reconcileDueVehicle } from './due.ts';
import { appendNote, readTimeline } from './timeline.ts';

type VisibleScope = { kind: 'all' } | { kind: 'assigned'; technicianId: ObjectId };
type HistoryOptions = { after?: ObjectId; limit: number };
type TimelineOptions = { after?: number; limit: number };
type StoredRecord = WithId<ServiceRecordDocument>;
type AssignmentResult = { kind: 'unchanged' | 'changed' } | { kind: 'missing-record' } | { kind: 'missing-technician' };

export interface WorkStore {
  createManualRecord(input: {
    recordId: ObjectId; vehicleId: ObjectId; description: string; actorId: ObjectId; at: Date;
  }): Promise<{ kind: 'missing' } | { kind: 'created'; record: StoredRecord }>;
  listVehicleRecords(vehicleId: ObjectId, options: HistoryOptions): Promise<StoredRecord[] | null>;
  listScoped(scope: VisibleScope, options: HistoryOptions): Promise<StoredRecord[]>;
  vehicleRegistrations(vehicleIds: ObjectId[]): Promise<Map<string, string>>;
  readVisible(id: ObjectId, scope: VisibleScope): Promise<StoredRecord | null>;
  assign(input: { serviceRecordId: ObjectId; technicianId: ObjectId; actorId: ObjectId }): Promise<AssignmentResult>;
  unassign(input: { serviceRecordId: ObjectId; technicianId: ObjectId; actorId: ObjectId }): Promise<AssignmentResult>;
  editDescription(input: {
    serviceRecordId: ObjectId; technicianId: ObjectId; description: string;
  }): Promise<{ kind: 'missing' } | { kind: 'edited'; record: StoredRecord }>;
  listAssignments(serviceRecordId: ObjectId, options: HistoryOptions): Promise<Array<{ technicianId: ObjectId; assignedAt: Date }> | null>;
  readTimeline(id: ObjectId, scope: VisibleScope, options: TimelineOptions): Promise<{ items: unknown[]; nextCursor: number | null } | null>;
  appendNote(id: ObjectId, scope: VisibleScope, actorId: ObjectId, text: string): Promise<unknown>;
  transition(input: Parameters<typeof transitionServiceRecord>[1]): Promise<{ problem?: string; record?: StoredRecord }>;
  reconcileDue(vehicleId: ObjectId, observedAt?: Date): Promise<boolean>;
  close(): Promise<void>;
}

export function mongoWork(db: Db): WorkStore {
  return {
    createManualRecord: (input) => createManualServiceRecord(db, input).then((result) => result ?? { kind: 'missing' }),
    listVehicleRecords: (vehicleId, options) => listVehicleServiceRecords(db, vehicleId, options),
    listScoped: (scope, options) => listScopedServiceRecords(db, scope, options),
    async vehicleRegistrations(vehicleIds) {
      const vehicles = await db.collection<{ _id: ObjectId; registrationNormalized: string }>('vehicles')
        .find({ _id: { $in: vehicleIds } }, { projection: { registrationNormalized: 1 } }).toArray();
      return new Map(vehicles.map((vehicle) => [vehicle._id.toHexString(), vehicle.registrationNormalized]));
    },
    readVisible: (id, scope) => readVisibleServiceRecord(db, id, scope),
    assign: (input) => assignTechnician(db, input).then((result) => result ?? { kind: 'missing-record' }),
    unassign: (input) => unassignTechnician(db, input).then((result) => result ?? { kind: 'missing-record' }),
    editDescription: (input) => editAssignedDescription(db, input).then((result) => result ?? { kind: 'missing' }),
    listAssignments: (serviceRecordId, options) => listAssignments(db, serviceRecordId, options),
    readTimeline: (id, scope, options) => readTimeline(db, id, scope, options),
    appendNote: (id, scope, actorId, text) => appendNote(db, id, scope, actorId, text),
    transition: (input) => transitionServiceRecord(db, input).then((result) => result ?? { problem: 'SERVICE_NOT_FOUND' }),
    reconcileDue: (vehicleId, observedAt) => reconcileDueVehicle(db, vehicleId, observedAt).then((created) => created === true),
    close: async () => {},
  };
}
