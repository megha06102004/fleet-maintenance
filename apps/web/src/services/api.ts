import { createContext, useContext, useEffect, useEffectEvent, useRef, useState } from 'react';
import { request } from '../session';
import { readCache, readCacheGeneration, writeCache } from '../read-cache';

export const maxReading = Number.MAX_SAFE_INTEGER;
const objectId = /^[a-f0-9]{24}$/i;
const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

export type ServiceStatus = 'due' | 'booked' | 'in_service' | 'completed';
export type ServiceRecord = {
  id: string;
  vehicleId: string;
  vehicleRegistration?: string;
  description: string;
  status: ServiceStatus;
  createdAt: string;
  updatedAt: string;
  scheduledAt?: string;
  dueAt?: string;
  completedAt?: string;
  completedOdometer?: number;
  kind?: 'preventive';
};
export type QueryPage = { items: ServiceRecord[]; total: number; page: number; limit: number };
export type Assignment = { technicianId: string; assignedAt: string };
export type CursorPage<T> = { items: T[]; nextCursor: string | number | null };
export type TimelineEvent = {
  sequence: number;
  actorId: string | null;
  occurredAt: string;
  type: string;
  details: Record<string, unknown>;
};
export type TechnicianOption = { id: string; email: string };
export type VehicleOption = { id: string; registration: string; archivedAt: string | null };

const messages = new Map([
  ['INVALID_SERVICE_QUERY', 'Check the filters and try again.'],
  ['INVALID_SERVICE', 'Check the description and try again.'],
  ['INVALID_SERVICE_ID', 'This service record link is not valid.'],
  ['INVALID_NOTE', 'Enter a note of 1 to 2,000 characters.'],
  ['NOTE_BODY_TOO_LARGE', 'The note is too large.'],
  ['INVALID_BOOKING', 'Check the UTC schedule and selected technician.'],
  ['BOOKING_STATE_CONFLICT', 'Only a Due record can be booked.'],
  ['INVALID_START', 'This record cannot be started.'],
  ['START_STATE_CONFLICT', 'Only a Booked record can be started.'],
  ['START_SCHEDULE_REQUIRED', 'This record needs a schedule before it can start.'],
  ['INVALID_COMPLETION', 'Check the completion time and odometer.'],
  ['COMPLETION_IN_FUTURE', 'Completion time cannot be in the future.'],
  ['COMPLETION_STATE_CONFLICT', 'Only an In Service record can be completed.'],
  ['COMPLETION_DATE_REGRESSION', 'Completion time is earlier than the previous service baseline.'],
  ['COMPLETION_ODOMETER_REGRESSION', 'The odometer is lower than the previous service baseline.'],
  ['INVALID_TECHNICIAN_ID', 'Choose a valid technician.'],
  ['TECHNICIAN_NOT_FOUND', 'That technician could not be found.'],
  ['VEHICLE_NOT_FOUND', 'That vehicle could not be found.'],
  ['SERVICE_NOT_FOUND', 'This service record is no longer available.'],
  ['BODY_TOO_LARGE', 'The request is too large.'],
  ['UNSUPPORTED_MEDIA_TYPE', 'Send the request as JSON.'],
  ['CSRF_REJECTED', 'The request was rejected. Refresh and try again.'],
  ['FORBIDDEN', 'You do not have permission for this action.'],
]);

export const ServiceNavigation = createContext(0);

function isAbort(error: unknown) {
  return error instanceof DOMException && error.name === 'AbortError';
}

export class ServiceError extends Error {
  constructor(message: string, readonly missing = false) {
    super(message);
  }
}

export const ambiguousWrite = 'Could not confirm whether this was saved. Check the latest record before trying again.';

function isId(value: unknown): value is string {
  return typeof value === 'string' && objectId.test(value);
}

function isStatus(value: unknown): value is ServiceStatus {
  return value === 'due' || value === 'booked' || value === 'in_service' || value === 'completed';
}

export function isInstant(value: unknown): value is string {
  return typeof value === 'string' && instant.test(value) && !Number.isNaN(Date.parse(value));
}

export function isRecord(value: unknown): value is ServiceRecord {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return isId(row.id) && isId(row.vehicleId) && typeof row.description === 'string' && row.description.trim().length > 0
    && (row.vehicleRegistration === undefined || (typeof row.vehicleRegistration === 'string' && row.vehicleRegistration.length > 0))
    && isStatus(row.status) && isInstant(row.createdAt) && isInstant(row.updatedAt)
    && (row.scheduledAt === undefined || isInstant(row.scheduledAt))
    && (row.dueAt === undefined || isInstant(row.dueAt))
    && (row.completedAt === undefined || isInstant(row.completedAt))
    && (row.completedOdometer === undefined || (typeof row.completedOdometer === 'number' && Number.isSafeInteger(row.completedOdometer) && row.completedOdometer >= 0))
    && (row.kind === undefined || row.kind === 'preventive');
}

export function isQueryPage(value: unknown): value is QueryPage {
  if (!value || typeof value !== 'object') return false;
  const page = value as Record<string, unknown>;
  return Array.isArray(page.items) && page.items.every(isRecord)
    && typeof page.total === 'number' && Number.isSafeInteger(page.total) && page.total >= 0
    && typeof page.page === 'number' && Number.isSafeInteger(page.page)
    && typeof page.limit === 'number' && Number.isSafeInteger(page.limit);
}

export function isAssignmentPage(value: unknown): value is CursorPage<Assignment> {
  if (!value || typeof value !== 'object') return false;
  const page = value as Record<string, unknown>;
  return Array.isArray(page.items) && page.items.every((item) => {
    if (!item || typeof item !== 'object') return false;
    const row = item as Record<string, unknown>;
    return isId(row.technicianId) && isInstant(row.assignedAt);
  }) && (page.nextCursor === null || isId(page.nextCursor));
}

export function isTimelinePage(value: unknown): value is CursorPage<TimelineEvent> {
  if (!value || typeof value !== 'object') return false;
  const page = value as Record<string, unknown>;
  return Array.isArray(page.items) && page.items.every((item) => {
    if (!item || typeof item !== 'object') return false;
    const row = item as Record<string, unknown>;
    return typeof row.sequence === 'number' && Number.isSafeInteger(row.sequence) && row.sequence >= 1
      && (row.actorId === null || isId(row.actorId)) && isInstant(row.occurredAt)
      && typeof row.type === 'string' && !!row.details && typeof row.details === 'object' && !Array.isArray(row.details);
  }) && (page.nextCursor === null || (typeof page.nextCursor === 'number' && Number.isSafeInteger(page.nextCursor) && page.nextCursor >= 1));
}

export function isTechnicianPage(value: unknown): value is { byTechnician: { items: TechnicianOption[]; total: number; page: number; limit: number } } {
  if (!value || typeof value !== 'object' || !('byTechnician' in value)) return false;
  const report = value.byTechnician;
  if (!report || typeof report !== 'object') return false;
  const page = report as Record<string, unknown>;
  return Array.isArray(page.items) && page.items.every((item) => {
    if (!item || typeof item !== 'object') return false;
    const row = item as Record<string, unknown>;
    return isId(row.id) && typeof row.email === 'string' && row.email.length > 0 && !row.email.includes('\0');
  }) && typeof page.total === 'number' && Number.isSafeInteger(page.total) && page.total >= 0;
}

export function isVehiclePage(value: unknown): value is CursorPage<VehicleOption> {
  if (!value || typeof value !== 'object') return false;
  const page = value as Record<string, unknown>;
  return Array.isArray(page.items) && page.items.every((item) => {
    if (!item || typeof item !== 'object') return false;
    const row = item as Record<string, unknown>;
    return isId(row.id) && typeof row.registration === 'string' && row.registration.length > 0
      && (row.archivedAt === null || isInstant(row.archivedAt));
  }) && (page.nextCursor === null || isId(page.nextCursor));
}

async function problem(response: Response, write: boolean) {
  const body: unknown = await response.json().catch(() => null);
  const code = body && typeof body === 'object' && 'code' in body && typeof body.code === 'string' ? body.code : '';
  const missing = response.status === 404 || code === 'SERVICE_NOT_FOUND' || code === 'VEHICLE_NOT_FOUND';
  const fallback = write ? ambiguousWrite : 'Could not load this data. Try again.';
  throw new ServiceError(messages.get(code) ?? (response.status === 403 ? 'You do not have permission for this action.' : fallback), missing);
}

export async function readJson<T>(response: Response, onExpired: () => void, accept: (value: unknown) => value is T, write = false): Promise<T> {
  if (response.status === 401) {
    onExpired();
    throw new ServiceError('Your session ended.');
  }
  if (!response.ok) await problem(response, write);
  let data: unknown;
  try {
    data = await response.json();
  } catch (error) {
    if (isAbort(error)) throw error;
    throw new ServiceError(write ? ambiguousWrite : 'Could not load this data. Try again.');
  }
  if (!accept(data)) throw new ServiceError(write ? ambiguousWrite : 'Could not load this data. Try again.');
  return data;
}

export function useServiceRead<T>(path: string | null, revision: number, onExpired: () => void, accept: (value: unknown) => value is T) {
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{ path: string; revision: number; attempt: number; data?: T; error?: string; missing?: boolean }>();
  const expired = useEffectEvent(onExpired);
  useEffect(() => {
    if (!path) return;
    const run = new AbortController();
    const cacheGeneration = readCacheGeneration();
    void (async () => {
      try {
        const response = await request(path, run.signal);
        if (run.signal.aborted) return;
        const data = await readJson(response, () => expired(), accept);
        if (!run.signal.aborted) {
          writeCache(path, data, cacheGeneration);
          setResult({ path, revision, attempt, data });
        }
      } catch (error) {
        if (run.signal.aborted) return;
        setResult({
          path, revision, attempt,
          error: error instanceof ServiceError ? error.message : 'Could not load this data. Try again.',
          missing: error instanceof ServiceError && error.missing,
        });
      }
    })();
    return () => run.abort();
  }, [path, revision, attempt, accept]);
  const matching = result?.path === path ? result : undefined;
  const settled = matching?.revision === revision && matching.attempt === attempt;
  const data = settled ? matching?.data : matching?.data ?? (path ? readCache<T>(path) : undefined);
  const loading = !!path && !settled && data === undefined;
  return {
    data, loading, missing: settled ? matching?.missing : false,
    error: settled ? matching?.error : undefined, retry: () => retry((value) => value + 1),
  };
}

export function useServiceWrite(onExpired: () => void) {
  const navigation = useContext(ServiceNavigation);
  const holder = useRef<AbortController | null>(null);
  const seen = useRef(navigation);
  const mounted = useRef(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => () => {
    mounted.current = false;
    holder.current?.abort();
  }, []);
  useEffect(() => {
    if (seen.current === navigation) return;
    seen.current = navigation;
    holder.current?.abort();
  }, [navigation]);

  async function submit(path: string, method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', body: unknown, done: (data?: unknown) => void) {
    if (holder.current) return;
    const run = new AbortController();
    holder.current = run;
    setBusy(true);
    setError('');
    try {
      const headers: Record<string, string> = { 'X-Fleet-Request': '1' };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const response = await request(path, run.signal, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (run.signal.aborted) return;
      if (response.status === 401) {
        onExpired();
        throw new ServiceError('Your session ended.');
      }
      if (!response.ok) await problem(response, true);
      let data: unknown;
      if (response.status !== 204) data = await response.json();
      // Navigation can abort while the body is still being read. That is not a confirmed write.
      if (run.signal.aborted) return;
      done(data);
    } catch (failure) {
      if (!run.signal.aborted) setError(failure instanceof ServiceError ? failure.message : ambiguousWrite);
    } finally {
      if (holder.current === run) holder.current = null;
      if (mounted.current) setBusy(false);
    }
  }

  return { busy, error, setError, submit };
}

export function codePoints(value: string) {
  return [...value].length;
}

/** Interpret a UTC-labeled datetime-local value. Do not apply the browser timezone. */
export function utcInstant(value: string) {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2}))?$/.exec(value);
  if (!match) return null;
  const instantValue = `${match[1]}:${match[2] ?? '00'}Z`;
  const parsed = Date.parse(instantValue);
  if (!Number.isFinite(parsed) || `${new Date(parsed).toISOString().slice(0, 19)}Z` !== instantValue) return null;
  return instantValue;
}

export function reading(value: string) {
  if (!/^(?:0|[1-9]\d*)$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 && number <= maxReading ? number : null;
}
