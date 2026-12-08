import { ObjectId } from 'mongodb';
import { z } from 'zod';

const objectId = z.string().length(24).regex(/^[a-f0-9]+$/i);
const description = z.string().trim().refine((value) => [...value].length >= 1 && [...value].length <= 2000);
export const createServiceRecord = z.strictObject({ vehicleId: objectId, description });
export const editServiceDescription = z.strictObject({ description });
const utcInstant = z.iso.datetime().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$(?![\s\S])/)
  .transform((value) => new Date(value));
export const bookingInput = z.strictObject({
  scheduledAt: utcInstant,
  technicianId: objectId.transform((value) => new ObjectId(value)),
});
export const completionInput = z.strictObject({
  completedAt: utcInstant,
  completedOdometer: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});

const historyQuery = z.strictObject({
  limit: z.string().regex(/^(?:[1-9][0-9]?|100)$(?![\s\S])/).transform(Number).optional(),
  after: objectId.optional(),
});

export function parseServiceRecordId(value: unknown) {
  const id = objectId.safeParse(value);
  return id.success ? new ObjectId(id.data) : null;
}

export function historyOptions(url: string) {
  const start = url.indexOf('?');
  const entries = new URLSearchParams(start === -1 ? '' : url.slice(start));
  const seen = new Map<string, string>();
  for (const [key, value] of entries) {
    if (seen.has(key) || (key !== 'limit' && key !== 'after')) return null;
    seen.set(key, value);
  }
  const query = historyQuery.safeParse(Object.fromEntries(seen));
  if (!query.success) return null;
  const { limit = 25, after } = query.data;
  return { limit, after: after === undefined ? undefined : new ObjectId(after) };
}
