import type { Response } from 'express';
import type { Db, ObjectId } from 'mongodb';
import { dismissOverdueAlert, listOverdueAlerts } from '../alerts/overdue.ts';
import { readDashboard } from '../dashboard/report.ts';
import type { ServiceScope } from '../authz/policy.ts';
import { streamServiceHistory } from '../services/export.ts';
import type { ServiceSearchOptions } from '../services/model.ts';
import { searchServiceRecords } from '../services/search.ts';
import { readToday } from '../today/mongo.ts';
import type { TodayReport } from '../today/report.ts';

type ReadableScope = Exclude<ServiceScope, { kind: 'denied' }>;
type Page = { page: number; limit: number };

export interface InsightStore {
  search(scope: ReadableScope, options: ServiceSearchOptions): ReturnType<typeof searchServiceRecords>;
  streamHistory(response: Response): Promise<void>;
  listOverdue(now: Date, graceDays: number, page: Page): ReturnType<typeof listOverdueAlerts>;
  dismiss(serviceRecordId: ObjectId, actorId: ObjectId, now: Date, graceDays: number): ReturnType<typeof dismissOverdueAlert>;
  readDashboard(now: Date, graceDays: number, page: Page): ReturnType<typeof readDashboard>;
  readToday(now: Date, graceDays: number, scope: ReadableScope): Promise<TodayReport>;
  close(): Promise<void>;
}

export function mongoInsights(db: Db): InsightStore {
  return {
    search: (scope, options) => searchServiceRecords(db, scope, options),
    streamHistory: (response) => streamServiceHistory(db, response),
    listOverdue: (now, graceDays, page) => listOverdueAlerts(db, now, graceDays, page),
    dismiss: (serviceRecordId, actorId, now, graceDays) => dismissOverdueAlert(db, serviceRecordId, actorId, now, graceDays),
    readDashboard: (now, graceDays, page) => readDashboard(db, now, graceDays, page),
    readToday: (now, graceDays, scope) => readToday(db, now, graceDays, scope),
    close: async () => {},
  };
}
