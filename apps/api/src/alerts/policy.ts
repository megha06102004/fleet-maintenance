const dayMs = 24 * 60 * 60 * 1000;

export interface OverduePolicy {
  graceDays: number;
  now: () => Date;
}

export const defaultOverduePolicy: OverduePolicy = { graceDays: 7, now: () => new Date() };

export function configuredOverduePolicy(value: string | undefined): OverduePolicy {
  if (value === undefined) return defaultOverduePolicy;
  if (!/^(?:0|[1-9][0-9]{0,2})$(?![\s\S])/.test(value) || Number(value) > 365) {
    throw new Error('OVERDUE_GRACE_DAYS must be a canonical integer from 0 to 365.');
  }
  return { ...defaultOverduePolicy, graceDays: Number(value) };
}

export function graceMilliseconds(days: number) {
  return days * dayMs;
}
