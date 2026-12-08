import { Int32, Long, ObjectId } from 'mongodb';
import { z } from 'zod';

const objectId = z.string().length(24).regex(/^[a-f0-9]+$/i);
const canonicalRegistration = z.string().max(32).regex(/^[A-Z0-9]+(?:[ -][A-Z0-9]+)*$/);
export const registration = z.string().trim().regex(/^[A-Za-z0-9 -]+$/)
  .transform((value) => value.replace(/ +/g, ' ').toUpperCase()).pipe(canonicalRegistration);
const label = z.string().trim().min(1).refine((value) => [...value].length <= 80);
const safeDistance = z.number().int().max(Number.MAX_SAFE_INTEGER);
const editableFields = {
  registration,
  make: label,
  model: label,
  intervalDays: z.number().int().min(1).max(36500),
  intervalDistance: safeDistance.positive(),
};
export const createVehicle = z.strictObject({ ...editableFields, odometer: safeDistance.nonnegative() });
export const updateVehicle = z.strictObject({ ...editableFields, odometer: safeDistance.nonnegative() }).partial()
  .refine((value) => Object.keys(value).length > 0);
const querySchema = z.strictObject({
  limit: z.string().regex(/^(?:[1-9][0-9]?|100)$(?![\s\S])/).transform(Number).optional(),
  after: objectId.optional(),
  includeArchived: z.enum(['true', 'false']).optional(),
});
const dateTime = z.iso.datetime();
const vehicleView = z.strictObject({
  id: objectId,
  registration: canonicalRegistration,
  make: label,
  model: label,
  odometer: safeDistance.nonnegative(),
  intervalDays: editableFields.intervalDays,
  intervalDistance: editableFields.intervalDistance,
  archivedAt: dateTime.nullable(),
  createdAt: dateTime,
  updatedAt: dateTime,
});

export interface VehicleDocument {
  registrationNormalized: string;
  make: string;
  model: string;
  odometer: Long | number;
  baselineAt?: Date;
  baselineOdometer?: Long | number;
  baselineServiceRecordId?: ObjectId;
  initialOdometerSnapshot?: Long | number;
  dueWriteFence?: ObjectId;
  intervalDays: Int32 | number;
  intervalDistance: Long | number;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export function parseVehicleId(value: unknown) {
  const id = objectId.safeParse(value);
  return id.success ? new ObjectId(id.data) : null;
}

export function listOptions(url: string) {
  const start = url.indexOf('?');
  const entries = new URLSearchParams(start === -1 ? '' : url.slice(start));
  const seen = new Map<string, string>();
  for (const [key, value] of entries) {
    if (seen.has(key) || (key !== 'limit' && key !== 'after' && key !== 'includeArchived')) return null;
    seen.set(key, value);
  }
  const query = querySchema.safeParse(Object.fromEntries(seen));
  if (!query.success) return null;
  const { limit = 25, after, includeArchived } = query.data;
  return { limit, after: after === undefined ? undefined : new ObjectId(after), includeArchived: includeArchived === 'true' };
}

export function vehicleFields(input: z.infer<typeof updateVehicle>) {
  const { registration, make, model, intervalDays, intervalDistance } = input;
  return {
    ...(registration === undefined ? {} : { registrationNormalized: registration }),
    ...(make === undefined ? {} : { make }),
    ...(model === undefined ? {} : { model }),
    ...(intervalDays === undefined ? {} : { intervalDays: new Int32(intervalDays) }),
    ...(intervalDistance === undefined ? {} : { intervalDistance: Long.fromNumber(intervalDistance) }),
  };
}

export function newVehicle(input: z.infer<typeof createVehicle>): VehicleDocument {
  const now = new Date();
  return {
    registrationNormalized: input.registration,
    make: input.make,
    model: input.model,
    odometer: Long.fromNumber(input.odometer),
    intervalDays: new Int32(input.intervalDays),
    intervalDistance: Long.fromNumber(input.intervalDistance),
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

export function publicVehicle(row: VehicleDocument & { _id: ObjectId }) {
  return vehicleView.parse({
    id: row._id.toHexString(),
    registration: row.registrationNormalized,
    make: row.make,
    model: row.model,
    odometer: Long.isLong(row.odometer) ? row.odometer.toNumber() : row.odometer,
    intervalDays: row.intervalDays instanceof Int32 ? row.intervalDays.valueOf() : row.intervalDays,
    intervalDistance: Long.isLong(row.intervalDistance) ? row.intervalDistance.toNumber() : row.intervalDistance,
    archivedAt: row.archivedAt === null ? null : row.archivedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}
