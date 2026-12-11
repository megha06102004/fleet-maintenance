import { once } from 'node:events';
import { Int32, ObjectId } from 'mongodb';
import type { WithId } from 'mongodb';
import { Prisma } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import pg from 'pg';
import { graceMilliseconds } from '../alerts/policy.ts';
import { weekStarts } from '../dashboard/report.ts';
import type { InsightStore } from './store.ts';
import { historyColumns, historyCsvLine } from '../services/export.ts';
import { todayBounds, todayFrame, todayItemLimit } from '../today/report.ts';
import type { TodayItem, TodayStatus } from '../today/report.ts';
import type { ServiceRecordDocument } from '../services/records.ts';

const historyBatch = 50;
const exportTimeoutMs = 120_000;

type RecordRow = {
  id: string;
  vehicleId: string;
  description: string;
  status: ServiceRecordDocument['status'];
  version: number;
  createdAt: Date;
  updatedAt: Date;
  scheduledAt: Date | null;
  completedAt: Date | null;
  completedOdometer: bigint | null;
  kind: 'preventive' | null;
  cycleKey: string | null;
  dueAt: Date | null;
  total?: number;
};

function redact(error: unknown): never {
  const raw = error instanceof Error ? error.message : 'PostgreSQL insight access failed';
  throw new Error(raw.replace(/postgres(?:ql)?:\/\/\S+/gi, 'postgresql://redacted'));
}

function dismissalRace(error: unknown) {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return false;
  const cause = error.meta?.driverAdapterError;
  const nested = cause && typeof cause === 'object' && 'cause' in cause ? cause.cause : undefined;
  const constraint = nested && typeof nested === 'object' && 'constraint' in nested ? nested.constraint : undefined;
  const index = constraint && typeof constraint === 'object' && 'index' in constraint ? constraint.index : undefined;
  return index === 'alertDismissals_pkey' || index === 'AlertDismissal_pkey';
}

function likePattern(value: string) {
  return `%${value.replace(/[\\%_]/g, '\\$&')}%`;
}

function toRecord(row: RecordRow): WithId<ServiceRecordDocument> {
  const common = {
    _id: new ObjectId(row.id),
    vehicleId: new ObjectId(row.vehicleId),
    description: row.description,
    status: row.status,
    version: new Int32(row.version),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...(row.scheduledAt ? { scheduledAt: row.scheduledAt } : {}),
    ...(row.completedAt ? { completedAt: row.completedAt } : {}),
    ...(row.completedOdometer !== null ? { completedOdometer: Number(row.completedOdometer) } : {}),
  };
  if (row.kind === 'preventive' && row.cycleKey && row.dueAt) {
    return { ...common, kind: 'preventive', cycleKey: row.cycleKey, dueAt: row.dueAt };
  }
  return common;
}

function searchOrder(sort: string, direction: string) {
  if (sort === 'scheduledAt' && direction === 'asc') return Prisma.sql`ORDER BY (r.scheduled_at IS NULL), r.scheduled_at ASC, r.id DESC`;
  if (sort === 'scheduledAt') return Prisma.sql`ORDER BY (r.scheduled_at IS NULL), r.scheduled_at DESC, r.id DESC`;
  if (sort === 'status' && direction === 'asc') {
    return Prisma.sql`ORDER BY array_position(ARRAY['due','booked','in_service','completed']::text[], r.status::text) ASC, r.id DESC`;
  }
  if (sort === 'status') {
    return Prisma.sql`ORDER BY array_position(ARRAY['due','booked','in_service','completed']::text[], r.status::text) DESC, r.id DESC`;
  }
  if (direction === 'asc') return Prisma.sql`ORDER BY r.updated_at ASC, r.id DESC`;
  return Prisma.sql`ORDER BY r.updated_at DESC, r.id DESC`;
}

const recordColumns = Prisma.sql`
  r.id, r.vehicle_id AS "vehicleId", r.description, r.status::text AS status, r.version,
  r.created_at AS "createdAt", r.updated_at AS "updatedAt", r.scheduled_at AS "scheduledAt",
  r.completed_at AS "completedAt", r.completed_odometer AS "completedOdometer", r.kind::text AS kind,
  r.cycle_key AS "cycleKey", r.due_at AS "dueAt"
`;

export function createPostgresInsights(databaseUrl: string): InsightStore {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 4, options: '-c TimeZone=UTC' });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  const read = <T>(query: Prisma.Sql) => prisma.$queryRaw<T[]>(query).catch(redact);

  return {
    async search(scope, options) {
      const caller = scope.kind === 'assigned' ? scope.technicianId : undefined;
      const filterTechnician = options.technicianId && !options.technicianId.equals(caller) ? options.technicianId : undefined;
      const [vehicle, technician] = await Promise.all([
        options.vehicleId ? prisma.vehicle.findUnique({ where: { id: options.vehicleId.toHexString() }, select: { id: true } }) : undefined,
        filterTechnician ? prisma.user.findUnique({ where: { id: filterTechnician.toHexString() }, select: { role: true } }) : undefined,
      ]).catch(redact);
      if ((options.vehicleId && !vehicle) || (filterTechnician && technician?.role !== 'technician')) return { items: [], total: 0 };
      const rows = await read<RecordRow>(Prisma.sql`
        SELECT ${recordColumns}, count(*) OVER ()::int AS total
        FROM "serviceRecords" r
        WHERE TRUE
          ${options.vehicleId ? Prisma.sql`AND r.vehicle_id = ${options.vehicleId.toHexString()}` : Prisma.empty}
          ${options.status ? Prisma.sql`AND r.status::text = ${options.status}` : Prisma.empty}
          ${options.q ? Prisma.sql`AND r.description ILIKE ${likePattern(options.q)} ESCAPE '\\'` : Prisma.empty}
          ${caller ? Prisma.sql`AND EXISTS (SELECT 1 FROM assignments a WHERE a.service_record_id = r.id AND a.technician_id = ${caller.toHexString()})` : Prisma.empty}
          ${filterTechnician ? Prisma.sql`AND EXISTS (SELECT 1 FROM assignments a WHERE a.service_record_id = r.id AND a.technician_id = ${filterTechnician.toHexString()})` : Prisma.empty}
        ${searchOrder(options.sort ?? 'updatedAt', options.direction ?? 'desc')}
        OFFSET ${(options.page - 1) * options.limit} LIMIT ${options.limit}
      `);
      return { items: rows.map(toRecord), total: rows[0]?.total ?? 0 };
    },
    async streamHistory(response) {
      const stopped = new AbortController();
      const stop = () => stopped.abort();
      response.once('close', stop);
      response.once('error', stop);
      const timer = setTimeout(stop, exportTimeoutMs).unref();
      const page = (tx: Prisma.TransactionClient, after?: string) => tx.$queryRaw<Array<{
        id: string; vehicleId: string; registration: string | null; description: string; status: string;
        createdAt: Date; updatedAt: Date; scheduledAt: Date | null; completedAt: Date | null; dueAt: Date | null;
      }>>(Prisma.sql`
        SELECT r.id, r.vehicle_id AS "vehicleId", v.registration_normalized AS registration, r.description,
          r.status::text AS status, r.created_at AS "createdAt", r.updated_at AS "updatedAt",
          r.scheduled_at AS "scheduledAt", r.completed_at AS "completedAt", r.due_at AS "dueAt"
        FROM "serviceRecords" r
        LEFT JOIN vehicles v ON v.id = r.vehicle_id
        ${after ? Prisma.sql`WHERE r.id > ${after}` : Prisma.empty}
        ORDER BY r.id
        LIMIT ${historyBatch}
      `);
      try {
        if (response.destroyed) return;
        await prisma.$transaction(async (tx) => {
          let after: string | undefined;
          let pending = await page(tx);
          stopped.signal.throwIfAborted();
          response.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="service-history.csv"' });
          if (!response.write(historyColumns)) await once(response, 'drain', { signal: stopped.signal });
          while (pending.length > 0) {
            for (const row of pending) {
              stopped.signal.throwIfAborted();
              const line = historyCsvLine({ ...row, registration: row.registration ?? '' });
              if (!response.write(line)) await once(response, 'drain', { signal: stopped.signal });
            }
            if (pending.length < historyBatch) break;
            after = pending.at(-1)?.id;
            stopped.signal.throwIfAborted();
            pending = await page(tx, after);
          }
          stopped.signal.throwIfAborted();
          response.end();
        }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: exportTimeoutMs });
      } catch (error) {
        if (response.destroyed) return;
        if (response.headersSent) response.destroy();
        else redact(error);
      } finally {
        clearTimeout(timer);
        response.off('close', stop);
        response.off('error', stop);
      }
    },
    async listOverdue(now, graceDays, { page, limit }) {
      const cutoff = new Date(now.getTime() - graceMilliseconds(graceDays));
      const rows = await read<Array<{ id: string; vehicleId: string; registration: string; dueAt: Date; total: number }>[number]>(Prisma.sql`
        SELECT r.id, r.vehicle_id AS "vehicleId", v.registration_normalized AS registration, r.due_at AS "dueAt",
          count(*) OVER ()::int AS total
        FROM "serviceRecords" r
        JOIN vehicles v ON v.id = r.vehicle_id AND v.archived_at IS NULL
        WHERE r.kind::text = 'preventive' AND r.status::text = 'due' AND r.due_at < ${cutoff}
          AND NOT EXISTS (SELECT 1 FROM "alertDismissals" d WHERE d.id = r.id)
        ORDER BY r.due_at ASC, r.id ASC
        OFFSET ${(page - 1) * limit} LIMIT ${limit}
      `);
      return {
        items: rows.map((row) => ({
          serviceRecordId: row.id, vehicleId: row.vehicleId, registration: row.registration,
          dueAt: row.dueAt.toISOString(), overdueAt: new Date(row.dueAt.getTime() + graceMilliseconds(graceDays)).toISOString(),
        })),
        total: rows[0]?.total ?? 0, page, limit,
      };
    },
    async dismiss(serviceRecordId, actorId, now, graceDays) {
      const id = serviceRecordId.toHexString();
      const cutoff = new Date(now.getTime() - graceMilliseconds(graceDays));
      const attempt = () => prisma.$transaction(async (tx) => {
        const existing = await tx.alertDismissal.findUnique({ where: { id }, select: { id: true } });
        if (existing) return true;
        const eligible = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT r.id FROM "serviceRecords" r
          JOIN vehicles v ON v.id = r.vehicle_id AND v.archived_at IS NULL
          WHERE r.id = ${id} AND r.kind::text = 'preventive' AND r.status::text = 'due' AND r.due_at < ${cutoff}
          LIMIT 1
        `;
        if (!eligible[0]) return false;
        await tx.alertDismissal.create({ data: { id, actorId: actorId.toHexString(), dismissedAt: now } });
        return true;
      });
      try {
        return await attempt();
      } catch (error) {
        if (!dismissalRace(error)) redact(error);
        return attempt().catch(redact);
      }
    },
    async readDashboard(now, graceDays, { page, limit }) {
      const starts = weekStarts(now);
      const cutoff = new Date(now.getTime() - graceMilliseconds(graceDays));
      try {
        return await prisma.$transaction(async (tx) => {
          const [vehicles] = await tx.$queryRaw<Array<{ due: number; inService: number }>>`
            SELECT count(*) FILTER (WHERE due)::int AS due, count(*) FILTER (WHERE in_service)::int AS "inService"
            FROM (
              SELECT bool_or(r.status::text = 'due') AS due, bool_or(r.status::text = 'in_service') AS in_service
              FROM "serviceRecords" r
              JOIN vehicles v ON v.id = r.vehicle_id AND v.archived_at IS NULL
              WHERE r.status::text IN ('due', 'in_service')
              GROUP BY r.vehicle_id
            ) counts
          `;
          const [overdue] = await tx.$queryRaw<Array<{ total: number }>>`
            SELECT count(DISTINCT r.vehicle_id)::int AS total
            FROM "serviceRecords" r
            JOIN vehicles v ON v.id = r.vehicle_id AND v.archived_at IS NULL
            WHERE r.kind::text = 'preventive' AND r.status::text = 'due' AND r.due_at < ${cutoff}
          `;
          const statuses = await tx.$queryRaw<Array<{ status: ServiceRecordDocument['status']; count: number }>>`
            SELECT status::text AS status, count(*)::int AS count
            FROM "serviceRecords"
            WHERE status::text IN ('due', 'booked', 'in_service', 'completed')
            GROUP BY status
          `;
          const byStatus = { due: 0, booked: 0, in_service: 0, completed: 0 };
          for (const row of statuses) byStatus[row.status] = row.count;
          const weekly = await tx.$queryRaw<Array<{ weekStart: Date; completed: number }>>`
            SELECT (date_trunc('week', completed_at AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') AS "weekStart",
              count(*)::int AS completed
            FROM "serviceRecords"
            WHERE status::text = 'completed' AND completed_at >= ${starts[0]} AND completed_at <= ${now}
            GROUP BY 1
          `;
          const completedByStart = new Map(weekly.map((row) => [row.weekStart.getTime(), row.completed]));
          const completionsByWeek = starts.map((date) => ({
            weekStart: date.toISOString(), completed: completedByStart.get(date.getTime()) ?? 0,
          }));
          const technicians = await tx.$queryRaw<Array<{ id: string; email: string; count: number; total: number }>>`
            SELECT u.id, u.email_normalized AS email, count(r.id)::int AS count, count(*) OVER ()::int AS total
            FROM users u
            LEFT JOIN assignments a ON a.technician_id = u.id
            LEFT JOIN "serviceRecords" r ON r.id = a.service_record_id
            WHERE u.role::text = 'technician'
            GROUP BY u.id, u.email_normalized
            ORDER BY count(r.id) DESC, u.id ASC
            OFFSET ${(page - 1) * limit} LIMIT ${limit}
          `;
          return {
            asOf: now.toISOString(), timezone: 'UTC',
            headline: {
              vehiclesDue: vehicles?.due ?? 0, vehiclesInService: vehicles?.inService ?? 0,
              vehiclesOverdue: overdue?.total ?? 0, servicesCompletedThisWeek: completionsByWeek.at(-1)?.completed ?? 0,
            },
            byStatus,
            byTechnician: {
              items: technicians.map(({ id, email, count }) => ({ id, email, count })),
              total: technicians[0]?.total ?? 0, page, limit,
            },
            completionsByWeek,
          };
        }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
      } catch (error) {
        redact(error);
      }
    },
    async readToday(now, graceDays, scope) {
      const bounds = todayBounds(now);
      const cutoff = new Date(now.getTime() - graceMilliseconds(graceDays));
      const caller = scope.kind === 'assigned' ? scope.technicianId.toHexString() : null;
      const scopeSql = caller
        ? Prisma.sql`AND EXISTS (
            SELECT 1 FROM assignments a
            JOIN users u ON u.id = a.technician_id AND u.role = 'technician'::"UserRole"
            WHERE a.service_record_id = r.id AND a.technician_id = ${caller}
          )`
        : Prisma.empty;
      const readBucket = (tx: Prisma.TransactionClient, where: Prisma.Sql, order: Prisma.Sql) => tx.$queryRaw<Array<{
        id: string; vehicleId: string; registration: string; description: string; status: TodayStatus;
        dueAt: Date | null; scheduledAt: Date | null; total: number;
      }>>(Prisma.sql`
        SELECT r.id, r.vehicle_id AS "vehicleId", v.registration_normalized AS registration,
          r.description, r.status::text AS status, r.due_at AS "dueAt", r.scheduled_at AS "scheduledAt",
          count(*) OVER ()::int AS total
        FROM "serviceRecords" r
        JOIN vehicles v ON v.id = r.vehicle_id AND v.archived_at IS NULL
        WHERE TRUE ${scopeSql}
          AND ${where}
        ${order}
        LIMIT ${todayItemLimit}
      `);
      const toBucket = (rows: Awaited<ReturnType<typeof readBucket>>) => ({
        total: rows[0]?.total ?? 0,
        items: rows.map((row): TodayItem => ({
          serviceRecordId: row.id,
          vehicleId: row.vehicleId,
          registration: row.registration,
          description: row.description,
          status: row.status,
          dueAt: row.dueAt ? row.dueAt.toISOString() : null,
          scheduledAt: row.scheduledAt ? row.scheduledAt.toISOString() : null,
        })),
      });
      try {
        return await prisma.$transaction(async (tx) => {
          const overdue = toBucket(await readBucket(tx,
            Prisma.sql`r.kind = 'preventive'::"PreventiveKind" AND r.status = 'due'::"ServiceStatus" AND r.due_at < ${cutoff}`,
            Prisma.sql`ORDER BY r.due_at ASC, r.id ASC`));
          const dueSoon = toBucket(await readBucket(tx,
            Prisma.sql`r.kind = 'preventive'::"PreventiveKind" AND r.status = 'due'::"ServiceStatus" AND r.due_at >= ${bounds.start} AND r.due_at < ${bounds.dueSoonEnd}`,
            Prisma.sql`ORDER BY r.due_at ASC, r.id ASC`));
          const bookedToday = toBucket(await readBucket(tx,
            Prisma.sql`r.status IN ('booked'::"ServiceStatus", 'in_service'::"ServiceStatus") AND r.scheduled_at >= ${bounds.start} AND r.scheduled_at < ${bounds.bookedEnd}`,
            Prisma.sql`ORDER BY r.scheduled_at ASC, r.id ASC`));
          const categories = { overdue, dueSoon, bookedToday, ...(caller ? {} : {
            unassigned: toBucket(await readBucket(tx,
              Prisma.sql`r.status IN ('due'::"ServiceStatus", 'booked'::"ServiceStatus", 'in_service'::"ServiceStatus") AND NOT EXISTS (
                SELECT 1 FROM assignments a
                JOIN users u ON u.id = a.technician_id AND u.role = 'technician'::"UserRole"
                WHERE a.service_record_id = r.id
              )`,
              Prisma.sql`ORDER BY r.updated_at DESC, r.id ASC`)),
          }) };
          return { ...todayFrame(now), categories };
        }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
      } catch (error) {
        redact(error);
      }
    },
    close: async () => {
      await prisma.$disconnect();
      await pool.end();
    },
  };
}
