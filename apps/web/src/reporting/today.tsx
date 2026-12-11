import { recordHash } from '../services/hash';
import { count, isInstant, ReadState, useReportRead, utcWhen } from './read';

type TodayStatus = 'due' | 'booked' | 'in_service';
type TodayItem = {
  serviceRecordId: string;
  vehicleId: string;
  registration: string;
  description: string;
  status: TodayStatus;
  dueAt: string | null;
  scheduledAt: string | null;
};
type Bucket = { total: number; items: TodayItem[] };
type TodayReport = {
  asOf: string;
  timezone: 'UTC';
  limit: number;
  windows: { bookedToday: { start: string; end: string }; dueSoon: { start: string; end: string } };
  categories: { overdue: Bucket; dueSoon: Bucket; bookedToday: Bucket; unassigned?: Bucket };
};

const statuses = new Set<TodayStatus>(['due', 'booked', 'in_service']);
const statusLabel: Record<TodayStatus, string> = { due: 'Due', booked: 'Booked', in_service: 'In service' };
const emptyCopy = {
  overdue: 'No overdue records.',
  dueSoon: 'Nothing is due in the next seven UTC days.',
  bookedToday: 'Nothing is booked in this UTC day.',
  unassigned: 'Every open record has a technician.',
} as const;
const categories = [
  ['overdue', 'Overdue'],
  ['dueSoon', 'Due soon'],
  ['bookedToday', 'Booked today'],
  ['unassigned', 'Unassigned'],
] as const;

function window(value: unknown): value is { start: string; end: string } {
  return !!value && typeof value === 'object'
    && isInstant((value as { start?: unknown }).start)
    && isInstant((value as { end?: unknown }).end);
}

function item(value: unknown): value is TodayItem {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return typeof row.serviceRecordId === 'string' && /^[a-f0-9]{24}$/.test(row.serviceRecordId)
    && typeof row.vehicleId === 'string' && typeof row.registration === 'string'
    && typeof row.description === 'string' && statuses.has(row.status as TodayStatus)
    && (row.dueAt === null || isInstant(row.dueAt))
    && (row.scheduledAt === null || isInstant(row.scheduledAt));
}

function bucket(value: unknown): value is Bucket {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return count(row.total) !== null && Array.isArray(row.items) && row.items.every(item);
}

export function isToday(value: unknown): value is TodayReport {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  const windows = row.windows;
  const groups = row.categories;
  if (!windows || typeof windows !== 'object' || !groups || typeof groups !== 'object') return false;
  const span = windows as Record<string, unknown>;
  const categories = groups as Record<string, unknown>;
  return isInstant(row.asOf) && row.timezone === 'UTC' && count(row.limit) !== null
    && window(span.bookedToday) && window(span.dueSoon)
    && bucket(categories.overdue) && bucket(categories.dueSoon) && bucket(categories.bookedToday)
    && (categories.unassigned === undefined || bucket(categories.unassigned));
}

export function TodayWork({ manager, nav, onExpire }: { manager: boolean; nav: number; onExpire: () => void }) {
  const report = useReportRead('/api/v1/today', nav, onExpire, isToday);
  const data = report.data;
  const query = { page: 1, limit: 25 } as const;
  return <section className="report-section" aria-labelledby="today-heading">
    <h2 id="today-heading">{manager ? "Today's work" : 'My Work Today'}</h2>
    <ReadState {...report} label="today's work" />
    {data && <>
      <p className="queue-help">UTC</p>
      <div className="today-grid">
        {categories.map(([key, label]) => {
          const group = data.categories[key];
          if (!group) return null;
          return <section className="today-card" key={key} aria-labelledby={`today-${key}`}>
            <h3 id={`today-${key}`}>{label}</h3>
            {group.total === 0
              ? <p>{emptyCopy[key]}</p>
              : group.total > group.items.length ? <p>Showing {group.items.length} of {group.total}.</p> : null}
            {group.items.length > 0 && <ul className="today-list">
              {group.items.map((row) => <li key={row.serviceRecordId}>
                <a href={recordHash(manager, row.serviceRecordId, query)}>{row.registration} · {row.description}</a>
                <span className="status">{statusLabel[row.status]}</span>
                {row.dueAt && <p>Due <time dateTime={row.dueAt}>{utcWhen(row.dueAt)}</time></p>}
                {row.scheduledAt && <p>Scheduled <time dateTime={row.scheduledAt}>{utcWhen(row.scheduledAt)}</time></p>}
              </li>)}
            </ul>}
          </section>;
        })}
      </div>
    </>}
  </section>;
}
