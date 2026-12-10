import { MongoServerError } from 'mongodb';
import type { Db, Filter, ObjectId, WithId } from 'mongodb';
import { applyOdometerPatch, createVehicleWithReading } from './odometer.ts';
import type { OdometerPatch } from './odometer.ts';
import type { VehicleDocument } from './model.ts';

export type OdometerWrite = Parameters<typeof applyOdometerPatch>[1];

export class RegistrationConflict extends Error {
  constructor() {
    super('Registration already exists');
    this.name = 'RegistrationConflict';
  }
}

export interface FleetStore {
  listVehicles(options: { after?: ObjectId; includeArchived: boolean; limit: number }): Promise<WithId<VehicleDocument>[]>;
  findVehicle(id: ObjectId): Promise<WithId<VehicleDocument> | null>;
  createVehicle(document: VehicleDocument, actorId: ObjectId): Promise<WithId<VehicleDocument>>;
  updateFields(id: ObjectId, fields: Partial<Pick<VehicleDocument, 'registrationNormalized' | 'make' | 'model' | 'intervalDays' | 'intervalDistance'>>): Promise<WithId<VehicleDocument> | null>;
  setArchive(id: ObjectId, archive: boolean): Promise<WithId<VehicleDocument> | null>;
  applyOdometer(input: OdometerWrite): Promise<OdometerPatch>;
  close(): Promise<void>;
}

export function isRegistrationConflict(error: unknown) {
  return error instanceof RegistrationConflict
    || (error instanceof MongoServerError && error.code === 11000 && error.keyPattern?.registrationNormalized === 1);
}

export function mongoFleet(db: Db): FleetStore {
  const vehicles = () => db.collection<VehicleDocument>('vehicles');
  return {
    async listVehicles({ after, includeArchived, limit }) {
      const filter: Filter<VehicleDocument> = {};
      if (!includeArchived) filter.archivedAt = null;
      if (after) filter._id = { $gt: after };
      const index = includeArchived ? '_id_' : 'vehicles_archivedAt_id';
      return vehicles().find(filter).hint(index).sort({ _id: 1 }).limit(limit + 1).toArray();
    },
    findVehicle: (id) => vehicles().findOne({ _id: id }),
    createVehicle: (document, actorId) => createVehicleWithReading(db, document, actorId),
    updateFields: (id, fields) => vehicles().findOneAndUpdate({ _id: id }, {
      $set: fields, $currentDate: { updatedAt: true },
    }, { returnDocument: 'after' }),
    setArchive(id, archive) {
      const change = archive ? { $eq: ['$archivedAt', null] } : { $ne: ['$archivedAt', null] };
      return vehicles().findOneAndUpdate({ _id: id }, [{ $set: {
        archivedAt: { $cond: [change, archive ? '$$NOW' : null, '$archivedAt'] },
        updatedAt: { $cond: [change, '$$NOW', '$updatedAt'] },
      } }], { returnDocument: 'after' });
    },
    applyOdometer: (input) => applyOdometerPatch(db, input),
    close: async () => {},
  };
}
