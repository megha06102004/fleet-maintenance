const dayMs = 24 * 60 * 60 * 1000;

export const todayItemLimit = 5;
export const dueSoonDays = 7;

export type TodayStatus = 'due' | 'booked' | 'in_service';

export type TodayItem = {
  serviceRecordId: string;
  vehicleId: string;
  registration: string;
  description: string;
  status: TodayStatus;
  dueAt: string | null;
  scheduledAt: string | null;
};

export type TodayBucket = { total: number; items: TodayItem[] };

export type TodayReport = {
  asOf: string;
  timezone: 'UTC';
  limit: number;
  windows: {
    bookedToday: { start: string; end: string };
    dueSoon: { start: string; end: string };
  };
  categories: {
    overdue: TodayBucket;
    dueSoon: TodayBucket;
    bookedToday: TodayBucket;
    unassigned?: TodayBucket;
  };
};

export function todayBounds(now: Date) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return {
    start,
    bookedEnd: new Date(start.getTime() + dayMs),
    dueSoonEnd: new Date(start.getTime() + dueSoonDays * dayMs),
  };
}

export function todayFrame(now: Date): Pick<TodayReport, 'asOf' | 'timezone' | 'limit' | 'windows'> {
  const bounds = todayBounds(now);
  return {
    asOf: now.toISOString(),
    timezone: 'UTC',
    limit: todayItemLimit,
    windows: {
      bookedToday: { start: bounds.start.toISOString(), end: bounds.bookedEnd.toISOString() },
      dueSoon: { start: bounds.start.toISOString(), end: bounds.dueSoonEnd.toISOString() },
    },
  };
}
