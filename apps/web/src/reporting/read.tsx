import { useEffect, useRef, useState } from 'react';
import { request } from '../session';
import { LoadingSkeleton } from '../skeleton';
import { readCache, readCacheGeneration, writeCache } from '../read-cache';

const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });

export function isInstant(value: unknown): value is string {
  return typeof value === 'string' && instant.test(value) && !Number.isNaN(Date.parse(value));
}

export function utcWhen(value: string) {
  return isInstant(value) ? `${dates.format(new Date(value))} UTC` : value;
}

export function utcDay(value: string) {
  return isInstant(value) ? `${day.format(new Date(value))} UTC` : value;
}

export function count(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function ReadState({ loading, error, retry, label, data }: { loading: boolean; error?: string; retry: () => void; label: string; data?: unknown }) {
  if (loading && data === undefined) return <LoadingSkeleton label={label} />;
  return error ? <div><p className="problem" role="alert">{error}</p><button type="button" className="secondary" onClick={retry}>Retry</button></div> : null;
}

export function useReportRead<T>(path: string | null, revision: number, onExpire: () => void, accept: (value: unknown) => value is T) {
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{ path: string; revision: number; attempt: number; data?: T; error?: string }>();
  const expired = useRef(onExpire);
  expired.current = onExpire;
  useEffect(() => {
    if (!path) return;
    const run = new AbortController();
    const cacheGeneration = readCacheGeneration();
    void (async () => {
      try {
        const response = await request(path, run.signal);
        if (run.signal.aborted) return;
        if (response.status === 401) {
          expired.current();
          return;
        }
        const data: unknown = response.ok ? await response.json() : null;
        if (run.signal.aborted) return;
        if (!response.ok || !accept(data)) {
          setResult({ path, revision, attempt, error: 'Could not load this data. Try again.' });
          return;
        }
        writeCache(path, data, cacheGeneration);
        setResult({ path, revision, attempt, data });
      } catch (error) {
        if (run.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) return;
        setResult({ path, revision, attempt, error: 'Could not load this data. Try again.' });
      }
    })();
    return () => run.abort();
  }, [path, revision, attempt, accept]);
  const matching = result?.path === path ? result : undefined;
  const settled = matching?.revision === revision && matching.attempt === attempt;
  const data = settled ? matching?.data : matching?.data ?? (path ? readCache<T>(path) : undefined);
  const loading = !!path && !settled && data === undefined;
  return {
    data, loading, error: settled ? matching?.error : undefined, retry: () => retry((value) => value + 1),
  };
}
