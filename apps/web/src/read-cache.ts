const ttlMs = 20_000;
type Entry = { at: number; data: unknown };
const cache = new Map<string, Entry>();

export function readCache<T>(path: string): T | undefined {
  const hit = cache.get(path);
  if (!hit || Date.now() - hit.at > ttlMs) return undefined;
  return hit.data as T;
}

export function writeCache(path: string, data: unknown) {
  cache.set(path, { at: Date.now(), data });
}

export function clearReadCache() {
  cache.clear();
}
