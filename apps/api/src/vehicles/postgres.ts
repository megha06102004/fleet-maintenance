import { Long, ObjectId } from 'mongodb';
import type { WithId } from 'mongodb';
import { Prisma } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import pg from 'pg';
import type { VehicleDocument } from './model.ts';
import { RegistrationConflict } from './store.ts';
import { reconcileDueOn, withBoundedRetries } from '../services/postgres-lifecycle.ts';
import type { FleetStore } from './store.ts';

type LockedVehicle = {
  id: string;
  registration_normalized: string;
  make: string;
  model: string;
  odometer: bigint;
  interval_days: number;
  interval_distance: bigint;
  archived_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

function redact(error: unknown): never {
  if (error instanceof RegistrationConflict) throw error;
  const raw = error instanceof Error ? error.message : 'PostgreSQL vehicle access failed';
  throw new Error(raw.replace(/postgres(?:ql)?:\/\/\S+/gi, 'postgresql://redacted'));
}

function asNumber(value: Long | number | bigint | { valueOf(): number }) {
  if (typeof value === 'bigint') return Number(value);
  if (Long.isLong(value)) return value.toNumber();
  return Number(value);
}

function toDocument(row: LockedVehicle): WithId<VehicleDocument> {
  return {
    _id: new ObjectId(row.id),
    registrationNormalized: row.registration_normalized,
    make: row.make,
    model: row.model,
    odometer: asNumber(row.odometer),
    intervalDays: row.interval_days,
    intervalDistance: asNumber(row.interval_distance),
    archivedAt: row.archived_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function registrationConflict(error: unknown) {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return false;
  const cause = error.meta?.driverAdapterError;
  const nested = cause && typeof cause === 'object' && 'cause' in cause ? cause.cause : undefined;
  const constraint = nested && typeof nested === 'object' && 'constraint' in nested ? nested.constraint : undefined;
  const index = constraint && typeof constraint === 'object' && 'index' in constraint ? constraint.index : undefined;
  const target = error.meta?.target;
  const text = typeof index === 'string' ? index : Array.isArray(target) ? target.join(' ') : String(target ?? '');
  return text.includes('registration');
}

function conflict(error: unknown): never {
  if (registrationConflict(error)) throw new RegistrationConflict();
  redact(error);
}

export function createPostgresFleet(databaseUrl: string): FleetStore {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 4, options: '-c TimeZone=UTC' });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  const lock = (tx: Prisma.TransactionClient, id: string) => tx.$queryRaw<LockedVehicle[]>`
    SELECT id, registration_normalized, make, model, odometer, interval_days, interval_distance,
           archived_at, created_at, updated_at
    FROM vehicles WHERE id = ${id} FOR UPDATE
  `;
  return {
    async listVehicles({ after, includeArchived, limit }) {
      try {
        const rows = await prisma.vehicle.findMany({
          where: {
            ...(includeArchived ? {} : { archivedAt: null }),
            ...(after ? { id: { gt: after.toHexString() } } : {}),
          },
          orderBy: { id: 'asc' },
          take: limit + 1,
        });
        return rows.map((row) => toDocument({
          id: row.id,
          registration_normalized: row.registrationNormalized,
          make: row.make,
          model: row.model,
          odometer: row.odometer,
          interval_days: row.intervalDays,
          interval_distance: row.intervalDistance,
          archived_at: row.archivedAt,
          created_at: row.createdAt,
          updated_at: row.updatedAt,
        }));
      } catch (error) {
        redact(error);
      }
    },
    async findVehicle(id) {
      try {
        const row = await prisma.vehicle.findUnique({ where: { id: id.toHexString() } });
        return row ? toDocument({
          id: row.id, registration_normalized: row.registrationNormalized, make: row.make, model: row.model,
          odometer: row.odometer, interval_days: row.intervalDays, interval_distance: row.intervalDistance,
          archived_at: row.archivedAt, created_at: row.createdAt, updated_at: row.updatedAt,
        }) : null;
      } catch (error) {
        redact(error);
      }
    },
    async createVehicle(document, actorId) {
      const id = new ObjectId().toHexString();
      try {
        await prisma.$transaction(async (tx) => {
          await tx.vehicle.create({ data: {
            id,
            registrationNormalized: document.registrationNormalized,
            make: document.make,
            model: document.model,
            odometer: BigInt(asNumber(document.odometer)),
            intervalDays: asNumber(document.intervalDays),
            intervalDistance: BigInt(asNumber(document.intervalDistance)),
            archivedAt: null,
            createdAt: document.createdAt,
            updatedAt: document.updatedAt,
          } });
          await tx.odometerReading.create({ data: {
            id: new ObjectId().toHexString(),
            vehicleId: id,
            value: BigInt(asNumber(document.odometer)),
            actorId: actorId.toHexString(),
            recordedAt: document.createdAt,
            effectiveAt: document.createdAt,
            source: 'initial',
          } });
        });
        return { ...document, _id: new ObjectId(id) };
      } catch (error) {
        conflict(error);
      }
    },
    async updateFields(id, fields) {
      try {
        const row = await prisma.vehicle.update({
          where: { id: id.toHexString() },
          data: {
            ...(fields.registrationNormalized === undefined ? {} : { registrationNormalized: fields.registrationNormalized }),
            ...(fields.make === undefined ? {} : { make: fields.make }),
            ...(fields.model === undefined ? {} : { model: fields.model }),
            ...(fields.intervalDays === undefined ? {} : { intervalDays: asNumber(fields.intervalDays) }),
            ...(fields.intervalDistance === undefined ? {} : { intervalDistance: BigInt(asNumber(fields.intervalDistance)) }),
            updatedAt: new Date(),
          },
        });
        return toDocument({
          id: row.id, registration_normalized: row.registrationNormalized, make: row.make, model: row.model,
          odometer: row.odometer, interval_days: row.intervalDays, interval_distance: row.intervalDistance,
          archived_at: row.archivedAt, created_at: row.createdAt, updated_at: row.updatedAt,
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') return null;
        conflict(error);
      }
    },
    async setArchive(id, archive) {
      try {
        const rows = await prisma.$queryRaw<LockedVehicle[]>`
          UPDATE vehicles SET
            archived_at = CASE
              WHEN (${archive} AND archived_at IS NULL) OR (NOT ${archive} AND archived_at IS NOT NULL)
              THEN CASE WHEN ${archive} THEN now() ELSE NULL END
              ELSE archived_at END,
            updated_at = CASE
              WHEN (${archive} AND archived_at IS NULL) OR (NOT ${archive} AND archived_at IS NOT NULL)
              THEN now() ELSE updated_at END
          WHERE id = ${id.toHexString()}
          RETURNING id, registration_normalized, make, model, odometer, interval_days, interval_distance,
                    archived_at, created_at, updated_at
        `;
        return rows[0] ? toDocument(rows[0]) : null;
      } catch (error) {
        redact(error);
      }
    },
    async applyOdometer(input) {
      const proposed = BigInt(input.reading);
      try {
        return await withBoundedRetries(() => prisma.$transaction(async (tx) => {
          const locked = 'vehicleId' in input
            ? await lock(tx, input.vehicleId.toHexString())
            : await tx.$queryRaw<LockedVehicle[]>`
              SELECT id, registration_normalized, make, model, odometer, interval_days, interval_distance,
                     archived_at, created_at, updated_at
              FROM vehicles WHERE registration_normalized = ${input.registrationNormalized} FOR UPDATE
            `;
          const current = locked[0];
          if (!current) return { kind: 'missing' as const };
          const document = toDocument(current);
          if (current.odometer > proposed) return { kind: 'lower' as const };
          const at = new Date();
          const data = {
            ...(input.metadata.registrationNormalized === undefined ? {} : { registrationNormalized: input.metadata.registrationNormalized }),
            ...(input.metadata.make === undefined ? {} : { make: input.metadata.make }),
            ...(input.metadata.model === undefined ? {} : { model: input.metadata.model }),
            ...(input.metadata.intervalDays === undefined ? {} : { intervalDays: asNumber(input.metadata.intervalDays) }),
            ...(input.metadata.intervalDistance === undefined ? {} : { intervalDistance: BigInt(asNumber(input.metadata.intervalDistance)) }),
            updatedAt: at,
          };
          if (current.odometer < proposed) {
            const row = await tx.vehicle.update({
              where: { id: current.id },
              data: { ...data, odometer: proposed },
            });
            await tx.odometerReading.create({ data: {
              id: new ObjectId().toHexString(),
              vehicleId: current.id,
              value: proposed,
              actorId: input.actorId.toHexString(),
              recordedAt: at,
              effectiveAt: at,
              source: 'manual',
            } });
            await reconcileDueOn(tx, current.id, at, current.odometer);
            return { kind: 'increased' as const, vehicle: toDocument({
              id: row.id, registration_normalized: row.registrationNormalized, make: row.make, model: row.model,
              odometer: row.odometer, interval_days: row.intervalDays, interval_distance: row.intervalDistance,
              archived_at: row.archivedAt, created_at: row.createdAt, updated_at: row.updatedAt,
            }) };
          }
          if (Object.keys(input.metadata).length === 0) return { kind: 'equal' as const, vehicle: document };
          const row = await tx.vehicle.update({ where: { id: current.id }, data });
          return { kind: 'equal' as const, vehicle: toDocument({
            id: row.id, registration_normalized: row.registrationNormalized, make: row.make, model: row.model,
            odometer: row.odometer, interval_days: row.intervalDays, interval_distance: row.intervalDistance,
            archived_at: row.archivedAt, created_at: row.createdAt, updated_at: row.updatedAt,
          }) };
        }));
      } catch (error) {
        conflict(error);
      }
    },
    close: async () => {
      await prisma.$disconnect();
      await pool.end();
    },
  };
}
