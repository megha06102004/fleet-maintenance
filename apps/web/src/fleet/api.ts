import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { request } from '../session';
import { readCache, readCacheGeneration, writeCache } from '../read-cache';

export const vehiclesPath = '/api/v1/vehicles';
export const vehicleHash = '#/vehicles';
export const maxReading = Number.MAX_SAFE_INTEGER;

export type VehicleFields = { registration: string; make: string; model: string; odometer: number; intervalDays: number; intervalDistance: number };
export type Vehicle = VehicleFields & { id: string; archivedAt: string | null; createdAt: string; updatedAt: string };
export type CursorPage<T> = { items: T[]; nextCursor: string | null };
export type Service = { id: string; description: string; status: 'due' | 'booked' | 'in_service' | 'completed'; createdAt: string; scheduledAt?: string; completedAt?: string; dueAt?: string };
export type ImportReport = {
  rows: { row: number; status: 'updated' | 'unchanged' | 'rejected'; code?: string }[];
  updated: number; unchanged: number; rejected: number;
};

const messages = new Map([
  ['REGISTRATION_CONFLICT', 'That registration is already in use.'],
  ['ODOMETER_REGRESSION', 'The reading is lower than the current odometer. No vehicle changes were applied.'],
  ['INVALID_VEHICLE', 'Check the registration and vehicle fields.'],
  ['VEHICLE_NOT_FOUND', 'This vehicle could not be found.'],
  ['INVALID_ODOMETER_CSV', 'Check the header, UTF-8 encoding, CSV quotes, and that the file contains data rows.'],
  ['ODOMETER_CSV_TOO_LARGE', 'The CSV exceeds 64 KiB or 250 data rows.'],
  ['UNSUPPORTED_CSV_MEDIA_TYPE', 'Choose an uncompressed UTF-8 CSV file.'],
]);

class FleetError extends Error {}
const uncertainWrite = 'Could not confirm the result. Check the latest vehicle data before retrying.';

async function readResponse<T>(response: Response, onExpired: () => void, write = false): Promise<T> {
  if (response.ok) return response.json() as Promise<T>;
  if (response.status === 401) { onExpired(); throw new FleetError('Your session ended.'); }
  if (response.status === 403) throw new FleetError('You do not have permission for this action.');
  const problem: unknown = await response.json().catch(() => null);
  const code = problem && typeof problem === 'object' && 'code' in problem && typeof problem.code === 'string' ? problem.code : '';
  throw new FleetError(messages.get(code) ?? (write ? uncertainWrite : 'Could not load this data. Try again.'));
}

export function cursorQuery(after: string | null, archives = false) {
  const params = new URLSearchParams({ limit: '25' });
  if (archives) params.set('includeArchived', 'true');
  if (after) params.set('after', after);
  return `?${params}`;
}

export function useFleetRead<T>(path: string | null, revision: number, onExpired: () => void) {
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{ path: string; revision: number; attempt: number; data?: T; dataRevision?: number; error?: string }>();
  const expired = useEffectEvent(onExpired);
  useEffect(() => {
    if (!path) return;
    const run = new AbortController();
    const cacheGeneration = readCacheGeneration();
    void (async () => {
      try {
        const response = await request(path, run.signal);
        if (run.signal.aborted) return;
        const data = await readResponse<T>(response, () => expired());
        if (!run.signal.aborted) {
          writeCache(path, data, cacheGeneration);
          setResult({ path, revision, attempt, data, dataRevision: revision });
        }
      } catch (error) {
        if (!run.signal.aborted) setResult((previous) => ({
          path, revision, attempt, data: previous?.path === path ? previous.data : readCache<T>(path),
          dataRevision: previous?.path === path ? previous.dataRevision : undefined,
          error: error instanceof FleetError ? error.message : 'Could not load this data. Try again.',
        }));
      }
    })();
    return () => run.abort();
  }, [path, revision, attempt]);
  const matching = result?.path === path ? result : undefined;
  const settled = matching?.revision === revision && matching.attempt === attempt;
  const data = settled ? matching?.data : matching?.data ?? (path ? readCache<T>(path) : undefined);
  const loading = !!path && !settled && data === undefined;
  return { data, dataRevision: matching?.dataRevision, loading, error: settled ? matching?.error : undefined, retry: () => retry((n) => n + 1) };
}

export function useFleetWrite(onExpired: () => void) {
  const holder = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => () => holder.current?.abort(), []);

  async function submit<T>(path: string, method: 'POST' | 'PATCH', body: File | Partial<VehicleFields> | undefined, done: (data: T) => void) {
    if (holder.current) return;
    const run = new AbortController();
    holder.current = run;
    setBusy(true);
    setError('');
    try {
      const csv = body instanceof File;
      const headers: Record<string, string> = { 'X-Fleet-Request': '1' };
      if (body) headers['Content-Type'] = csv ? 'text/csv' : 'application/json';
      const response = await request(path, run.signal, { method, headers, body: csv ? body : body ? JSON.stringify(body) : undefined }, csv ? 60_000 : 8000);
      if (run.signal.aborted) return;
      const data = await readResponse<T>(response, onExpired, true);
      if (!run.signal.aborted) done(data);
    } catch (failure) {
      if (!run.signal.aborted) setError(failure instanceof FleetError ? failure.message : uncertainWrite);
    } finally {
      if (holder.current === run) {
        holder.current = null;
        if (!run.signal.aborted) setBusy(false);
      }
    }
  }

  return { busy, error, setError, submit };
}
