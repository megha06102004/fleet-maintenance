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

export const lifecycleOrder = ['due', 'booked', 'in_service', 'completed'] as const;
const queryMode = z.strictObject({
  limit: historyQuery.shape.limit,
  page: z.string().regex(/^(?:[1-9][0-9]{0,2}|1000)$(?![\s\S])/).transform(Number).optional(),
  q: z.string().trim().refine((value) => value.length > 0 && [...value].length <= 100).optional(),
  vehicleId: objectId.transform((value) => new ObjectId(value)).optional(),
  status: z.enum(lifecycleOrder).optional(),
  technicianId: objectId.transform((value) => new ObjectId(value)).optional(),
  sort: z.enum(['scheduledAt', 'status', 'updatedAt']).optional(),
  direction: z.enum(['asc', 'desc']).optional(),
});

export type ServiceSearchOptions = z.output<typeof queryMode> & { limit: number; page: number };

export function serviceListOptions(url: string) {
  const start = url.indexOf('?');
  const raw = start === -1 ? '' : url.slice(start + 1);
  try {
    // URLSearchParams silently repairs malformed percent escapes and UTF-8.
    if (decodeURIComponent(raw).includes('\0')) return null;
  } catch (error) {
    if (error instanceof URIError) return null;
    throw error;
  }
  const entries = new Map<string, string>();
  for (const [key, value] of new URLSearchParams(start === -1 ? '' : url.slice(start))) {
    if (entries.has(key)) return null;
    entries.set(key, value);
  }
  if ([...entries.keys()].every((key) => key === 'limit' || key === 'after')) {
    const options = historyOptions(url);
    return options ? { mode: 'legacy' as const, options } : null;
  }
  const result = queryMode.safeParse(Object.fromEntries(entries));
  if (!result.success) return null;
  const { page = 1, limit = 25, ...filters } = result.data;
  return { mode: 'search' as const, options: { ...filters, page, limit } };
}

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
