const statuses = ['due', 'booked', 'in_service', 'completed'] as const;
const sorts = ['scheduledAt', 'status'] as const;
const objectId = /^[a-f0-9]{24}$/;
const pageNumber = /^(?:[1-9][0-9]{0,2}|1000)$/;
const limitNumber = /^(?:[1-9][0-9]?|100)$/;

export type ServiceStatus = (typeof statuses)[number];
export type QueueQuery = {
  q?: string;
  vehicleId?: string;
  status?: ServiceStatus;
  technicianId?: string;
  sort?: (typeof sorts)[number];
  direction?: 'asc';
  page: number;
  limit: number;
};

export const maxPage = 1000;

export function serviceBase(manager: boolean) {
  return manager ? '#/service-records' : '#/my-service-records';
}

export function rawHash() {
  const href = window.location.href;
  const mark = href.indexOf('#');
  return mark < 0 ? '' : href.slice(mark);
}

export function writeHash(next: string, mode: 'push' | 'replace') {
  const target = next.startsWith('#') ? next : `#${next}`;
  if (rawHash() === target) return;
  const method = mode === 'push' ? 'pushState' : 'replaceState';
  window.history[method](null, '', `${window.location.href.split('#')[0]}${target}`);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

function defaults(): QueueQuery {
  return { page: 1, limit: 25 };
}

function textFilter(value: string) {
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes('\0') || [...trimmed].length > 100) return undefined;
  return trimmed;
}

function applyFilter(query: QueueQuery, key: string, value: string, manager: boolean) {
  if (key === 'q') {
    const q = textFilter(value);
    if (!q) return false;
    query.q = q;
    return true;
  }
  if (key === 'vehicleId' && objectId.test(value)) {
    query.vehicleId = value;
    return true;
  }
  if (key === 'status' && statuses.some((status) => status === value)) {
    query.status = value as ServiceStatus;
    return true;
  }
  if (key === 'technicianId' && manager && objectId.test(value)) {
    query.technicianId = value;
    return true;
  }
  if (key === 'sort' && sorts.some((sort) => sort === value)) {
    query.sort = value as QueueQuery['sort'];
    return true;
  }
  if (key === 'direction' && value === 'asc') {
    query.direction = 'asc';
    return true;
  }
  if (key === 'page' && pageNumber.test(value)) {
    query.page = Number(value);
    return true;
  }
  if (key === 'limit' && limitNumber.test(value)) {
    query.limit = Number(value);
    return true;
  }
  // updatedAt and desc are server defaults; keep them out of the canonical URL.
  return (key === 'sort' && value === 'updatedAt') || (key === 'direction' && value === 'desc');
}

export function canonicalHash(manager: boolean, id: string | undefined, query: QueueQuery) {
  const params = new URLSearchParams();
  if (query.q) params.set('q', query.q);
  if (query.vehicleId) params.set('vehicleId', query.vehicleId);
  if (query.status) params.set('status', query.status);
  if (query.technicianId) params.set('technicianId', query.technicianId);
  if (query.sort) params.set('sort', query.sort);
  if (query.direction) params.set('direction', query.direction);
  if (query.page !== 1) params.set('page', String(query.page));
  if (query.limit !== 25) params.set('limit', String(query.limit));
  const search = params.toString();
  return `${serviceBase(manager)}${id ? `/${id}` : ''}${search ? `?${search}` : ''}`;
}

export function parseServiceHash(hash: string, manager: boolean) {
  const match = new RegExp(`^${serviceBase(manager)}(?:/([a-fA-F0-9]{24}))?(?:\\?([\\s\\S]*))?$`, 'i').exec(hash);
  if (!match) return null;
  const id = match[1]?.toLowerCase();
  const raw = match[2] ?? '';
  const query = defaults();
  let invalid = false;
  try {
    if (decodeURIComponent(raw).includes('\0')) invalid = true;
  } catch {
    invalid = true;
  }
  const params = new URLSearchParams(invalid ? '' : raw);
  const keys = [...params.keys()];
  if (new Set(keys).size !== keys.length) invalid = true;
  if (!invalid) {
    for (const [key, value] of params) {
      if (!applyFilter(query, key, value.toLowerCase() === value ? value : key.endsWith('Id') ? value.toLowerCase() : value, manager)) invalid = true;
    }
  }
  const safe = invalid ? defaults() : query;
  if (!invalid && safe.vehicleId) safe.vehicleId = safe.vehicleId.toLowerCase();
  if (!invalid && safe.technicianId) safe.technicianId = safe.technicianId.toLowerCase();
  return { id, query: safe, canonical: canonicalHash(manager, id, safe) };
}

export function listPath(query: QueueQuery) {
  const params = new URLSearchParams();
  if (query.q) params.set('q', query.q);
  if (query.vehicleId) params.set('vehicleId', query.vehicleId);
  if (query.status) params.set('status', query.status);
  if (query.technicianId) params.set('technicianId', query.technicianId);
  if (query.sort) params.set('sort', query.sort);
  if (query.direction) params.set('direction', query.direction);
  // page forces numbered search mode even when every other filter is absent.
  params.set('page', String(query.page));
  params.set('limit', String(query.limit));
  return `/api/v1/service-records?${params}`;
}

export function recordHash(manager: boolean, id: string, query: QueueQuery) {
  return canonicalHash(manager, id, query);
}
