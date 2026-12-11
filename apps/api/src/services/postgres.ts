import { Int32, ObjectId } from 'mongodb';
import type { WithId } from 'mongodb';
import { Prisma } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import pg from 'pg';
import type { ServiceRecordDocument } from './records.ts';
import type { WorkStore } from './work.ts';
import { reconcileDueOn, transitionOn, withBoundedRetries } from './postgres-lifecycle.ts';

type Scope = { kind: 'all' } | { kind: 'assigned'; technicianId: ObjectId };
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
};

function redact(error: unknown): never {
  const raw = error instanceof Error ? error.message : 'PostgreSQL service access failed';
  throw new Error(raw.replace(/postgres(?:ql)?:\/\/\S+/gi, 'postgresql://redacted'));
}

function constraintIndex(error: unknown) {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return '';
  const cause = error.meta?.driverAdapterError;
  const nested = cause && typeof cause === 'object' && 'cause' in cause ? cause.cause : undefined;
  const constraint = nested && typeof nested === 'object' && 'constraint' in nested ? nested.constraint : undefined;
  const index = constraint && typeof constraint === 'object' && 'index' in constraint ? constraint.index : undefined;
  return typeof index === 'string' ? index : '';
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

function publicEvent(event: {
  serviceRecordId: string;
  sequence: number;
  actorId: string | null;
  occurredAt: Date;
  type: string;
  statusFrom: string | null;
  statusTo: string | null;
  technicianId: string | null;
  noteText: string | null;
}) {
  const common = {
    serviceRecordId: event.serviceRecordId,
    sequence: event.sequence,
    actorId: event.actorId,
    occurredAt: event.occurredAt.toISOString(),
  };
  if (event.type === 'created') return { ...common, type: 'created', details: {} };
  if (event.type === 'statusChanged') return { ...common, type: 'statusChanged', details: { from: event.statusFrom, to: event.statusTo } };
  if (event.type === 'noteAdded') return { ...common, type: 'noteAdded', details: { text: event.noteText } };
  return { ...common, type: event.type, details: { technicianId: event.technicianId } };
}

export function createPostgresWork(databaseUrl: string): WorkStore {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 4, options: '-c TimeZone=UTC' });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  const lockRecord = (tx: Prisma.TransactionClient, id: string) => tx.$queryRaw<RecordRow[]>`
    SELECT id, vehicle_id AS "vehicleId", description, status, version, created_at AS "createdAt", updated_at AS "updatedAt",
           scheduled_at AS "scheduledAt", completed_at AS "completedAt", completed_odometer AS "completedOdometer",
           kind, cycle_key AS "cycleKey", due_at AS "dueAt"
    FROM "serviceRecords" WHERE id = ${id} FOR UPDATE
  `;
  const visible = async (tx: Prisma.TransactionClient, id: string, scope: Scope) => {
    if (scope.kind === 'assigned') {
      const assigned = await tx.assignment.findUnique({
        where: { serviceRecordId_technicianId: { serviceRecordId: id, technicianId: scope.technicianId.toHexString() } },
        select: { id: true },
      });
      if (!assigned) return null;
    }
    const rows = await lockRecord(tx, id);
    return rows[0] ?? null;
  };
  return {
    async createManualRecord(input) {
      try {
        const vehicle = await prisma.vehicle.findUnique({ where: { id: input.vehicleId.toHexString() }, select: { id: true } });
        if (!vehicle) return { kind: 'missing' };
        const id = input.recordId.toHexString();
        await prisma.$transaction(async (tx) => {
          await tx.serviceRecord.create({ data: {
            id, vehicleId: input.vehicleId.toHexString(), description: input.description, status: 'due', version: 1,
            createdAt: input.at, updatedAt: input.at,
          } });
          await tx.serviceEvent.create({ data: {
            id: new ObjectId().toHexString(), serviceRecordId: id, sequence: 1n, actorId: input.actorId.toHexString(),
            occurredAt: input.at, type: 'created',
          } });
        });
        return { kind: 'created', record: toRecord({
          id, vehicleId: input.vehicleId.toHexString(), description: input.description, status: 'due', version: 1,
          createdAt: input.at, updatedAt: input.at, scheduledAt: null, completedAt: null, completedOdometer: null,
          kind: null, cycleKey: null, dueAt: null,
        }) };
      } catch (error) {
        redact(error);
      }
    },
    async listVehicleRecords(vehicleId, options) {
      try {
        const vehicle = await prisma.vehicle.findUnique({ where: { id: vehicleId.toHexString() }, select: { id: true } });
        if (!vehicle) return null;
        const rows = await prisma.serviceRecord.findMany({
          where: { vehicleId: vehicleId.toHexString(), ...(options.after ? { id: { lt: options.after.toHexString() } } : {}) },
          orderBy: { id: 'desc' },
          take: options.limit + 1,
        });
        return rows.map((row) => toRecord(row));
      } catch (error) {
        redact(error);
      }
    },
    async listScoped(scope, options) {
      try {
        if (scope.kind === 'all') {
          const rows = await prisma.serviceRecord.findMany({
            where: options.after ? { id: { lt: options.after.toHexString() } } : {},
            orderBy: { id: 'desc' },
            take: options.limit + 1,
          });
          return rows.map((row) => toRecord(row));
        }
        const rows = await prisma.assignment.findMany({
          where: {
            technicianId: scope.technicianId.toHexString(),
            ...(options.after ? { serviceRecordId: { lt: options.after.toHexString() } } : {}),
          },
          orderBy: { serviceRecordId: 'desc' },
          take: options.limit + 1,
          include: { record: true },
        });
        return rows.map((row) => toRecord(row.record));
      } catch (error) {
        redact(error);
      }
    },
    async vehicleRegistrations(vehicleIds) {
      const vehicles = await prisma.vehicle.findMany({
        where: { id: { in: vehicleIds.map((id) => id.toHexString()) } },
        select: { id: true, registrationNormalized: true },
      }).catch(redact);
      return new Map(vehicles.map((vehicle) => [vehicle.id, vehicle.registrationNormalized]));
    },
    async readVisible(id, scope) {
      try {
        if (scope.kind === 'assigned') {
          const assigned = await prisma.assignment.findUnique({
            where: { serviceRecordId_technicianId: { serviceRecordId: id.toHexString(), technicianId: scope.technicianId.toHexString() } },
            select: { id: true },
          });
          if (!assigned) return null;
        }
        const row = await prisma.serviceRecord.findUnique({ where: { id: id.toHexString() } });
        return row ? toRecord(row) : null;
      } catch (error) {
        redact(error);
      }
    },
    async assign(input) {
      try {
        return await prisma.$transaction(async (tx) => {
          const current = await visible(tx, input.serviceRecordId.toHexString(), { kind: 'all' });
          if (!current) return { kind: 'missing-record' as const };
          const technician = await tx.user.findUnique({ where: { id: input.technicianId.toHexString() }, select: { role: true } });
          if (technician?.role !== 'technician') return { kind: 'missing-technician' as const };
          const existing = await tx.assignment.findUnique({
            where: { serviceRecordId_technicianId: { serviceRecordId: current.id, technicianId: input.technicianId.toHexString() } },
            select: { id: true },
          });
          if (existing) return { kind: 'unchanged' as const };
          const at = new Date();
          const updated = await tx.serviceRecord.update({
            where: { id: current.id }, data: { version: { increment: 1 }, updatedAt: at }, select: { version: true },
          });
          await tx.assignment.create({ data: {
            id: new ObjectId().toHexString(), serviceRecordId: current.id, technicianId: input.technicianId.toHexString(), assignedAt: at,
          } });
          await tx.serviceEvent.create({ data: {
            id: new ObjectId().toHexString(), serviceRecordId: current.id, sequence: BigInt(updated.version),
            actorId: input.actorId.toHexString(), occurredAt: at, type: 'technicianAssigned', technicianId: input.technicianId.toHexString(),
          } });
          return { kind: 'changed' as const };
        });
      } catch (error) {
        if (constraintIndex(error).includes('assignments_record_technician')) return { kind: 'unchanged' };
        redact(error);
      }
    },
    async unassign(input) {
      try {
        return await prisma.$transaction(async (tx) => {
          const current = await visible(tx, input.serviceRecordId.toHexString(), { kind: 'all' });
          if (!current) return { kind: 'missing-record' as const };
          const existing = await tx.assignment.findUnique({
            where: { serviceRecordId_technicianId: { serviceRecordId: current.id, technicianId: input.technicianId.toHexString() } },
            select: { id: true },
          });
          if (!existing) return { kind: 'unchanged' as const };
          const at = new Date();
          const updated = await tx.serviceRecord.update({
            where: { id: current.id }, data: { version: { increment: 1 }, updatedAt: at }, select: { version: true },
          });
          await tx.assignment.delete({ where: { id: existing.id } });
          await tx.serviceEvent.create({ data: {
            id: new ObjectId().toHexString(), serviceRecordId: current.id, sequence: BigInt(updated.version),
            actorId: input.actorId.toHexString(), occurredAt: at, type: 'technicianUnassigned', technicianId: input.technicianId.toHexString(),
          } });
          return { kind: 'changed' as const };
        });
      } catch (error) {
        redact(error);
      }
    },
    async editDescription(input) {
      try {
        return await prisma.$transaction(async (tx) => {
          const current = await visible(tx, input.serviceRecordId.toHexString(), { kind: 'assigned', technicianId: input.technicianId });
          if (!current) return { kind: 'missing' as const };
          const at = new Date();
          const row = await tx.serviceRecord.update({
            where: { id: current.id },
            data: { description: input.description, version: { increment: 1 }, updatedAt: at },
          });
          return { kind: 'edited' as const, record: toRecord(row) };
        });
      } catch (error) {
        redact(error);
      }
    },
    async listAssignments(serviceRecordId, options) {
      try {
        const record = await prisma.serviceRecord.findUnique({ where: { id: serviceRecordId.toHexString() }, select: { id: true } });
        if (!record) return null;
        const rows = await prisma.assignment.findMany({
          where: {
            serviceRecordId: serviceRecordId.toHexString(),
            ...(options.after ? { technicianId: { lt: options.after.toHexString() } } : {}),
          },
          orderBy: { technicianId: 'desc' },
          take: options.limit + 1,
        });
        return rows.map((row) => ({ technicianId: new ObjectId(row.technicianId), assignedAt: row.assignedAt }));
      } catch (error) {
        redact(error);
      }
    },
    async readTimeline(id, scope, options) {
      try {
        return await prisma.$transaction(async (tx) => {
          const current = await visible(tx, id.toHexString(), scope);
          if (!current) return null;
          const rows = await tx.serviceEvent.findMany({
            where: {
              serviceRecordId: current.id,
              ...(options.after === undefined ? {} : { sequence: { gt: BigInt(options.after) } }),
            },
            orderBy: { sequence: 'asc' },
            take: options.limit,
          });
          const last = rows.length === options.limit ? rows.at(-1) : undefined;
          const more = last ? await tx.serviceEvent.findFirst({
            where: { serviceRecordId: current.id, sequence: { gt: last.sequence } }, select: { id: true },
          }) : null;
          return {
            items: rows.map((row) => publicEvent({
              serviceRecordId: row.serviceRecordId, sequence: Number(row.sequence), actorId: row.actorId,
              occurredAt: row.occurredAt, type: row.type, statusFrom: row.statusFrom, statusTo: row.statusTo,
              technicianId: row.technicianId, noteText: row.noteText,
            })),
            nextCursor: more && last ? Number(last.sequence) : null,
          };
        });
      } catch (error) {
        redact(error);
      }
    },
    async appendNote(id, scope, actorId, text) {
      try {
        return await prisma.$transaction(async (tx) => {
          const current = await visible(tx, id.toHexString(), scope);
          if (!current) return null;
          const at = new Date();
          const updated = await tx.serviceRecord.update({
            where: { id: current.id }, data: { version: { increment: 1 }, updatedAt: at }, select: { version: true },
          });
          const event = {
            serviceRecordId: current.id, sequence: updated.version, actorId: actorId.toHexString(), occurredAt: at,
            type: 'noteAdded', statusFrom: null, statusTo: null, technicianId: null, noteText: text.trim(),
          };
          await tx.serviceEvent.create({ data: {
            id: new ObjectId().toHexString(), serviceRecordId: event.serviceRecordId, sequence: BigInt(event.sequence),
            actorId: event.actorId, occurredAt: at, type: 'noteAdded', noteText: event.noteText,
          } });
          return publicEvent(event);
        });
      } catch (error) {
        redact(error);
      }
    },
    async transition(input) {
      try {
        const result = await transitionOn(prisma, input);
        if ('problem' in result) return { problem: result.problem };
        return { record: toRecord({
          id: result.record.id,
          vehicleId: result.record.vehicleId,
          description: result.record.description,
          status: result.record.status,
          version: result.record.version,
          createdAt: result.record.createdAt,
          updatedAt: result.record.updatedAt,
          scheduledAt: result.record.scheduledAt,
          completedAt: result.record.completedAt,
          completedOdometer: result.record.completedOdometer,
          kind: result.record.kind,
          cycleKey: result.record.cycleKey,
          dueAt: result.record.dueAt,
        }) };
      } catch (error) {
        redact(error);
      }
    },
    reconcileDue(vehicleId, observedAt = new Date()) {
      return withBoundedRetries(() => prisma.$transaction((tx) => reconcileDueOn(tx, vehicleId.toHexString(), observedAt)));
    },
    close: async () => {
      await prisma.$disconnect();
      await pool.end();
    },
  };
}
