import { ObjectId } from 'mongodb';
import { Prisma } from '@prisma/client';
import type { PrismaClient } from '@prisma/client';

const dayMs = 24 * 60 * 60 * 1000;
const activeStatuses = ['due', 'booked', 'in_service'] as const;
export const dueRetryLimit = 3;

type Tx = Prisma.TransactionClient;
type TransitionInput = { serviceRecordId: ObjectId; actorId: ObjectId } & (
  | { action: 'book'; technicianId: ObjectId; scheduledAt: Date }
  | { action: 'start' }
  | { action: 'complete'; completedAt: Date; completedOdometer: number }
);

const rules = {
  book: { from: 'due', to: 'booked', conflict: 'BOOKING_STATE_CONFLICT' },
  start: { from: 'booked', to: 'in_service', conflict: 'START_STATE_CONFLICT' },
  complete: { from: 'in_service', to: 'completed', conflict: 'COMPLETION_STATE_CONFLICT' },
} as const;

function causeCode(error: unknown) {
  if (!error || typeof error !== 'object') return '';
  const meta = 'meta' in error ? error.meta : undefined;
  const adapter = meta && typeof meta === 'object' && 'driverAdapterError' in meta ? meta.driverAdapterError : undefined;
  const cause = adapter && typeof adapter === 'object' && 'cause' in adapter ? adapter.cause : undefined;
  const code = cause && typeof cause === 'object' && 'originalCode' in cause ? cause.originalCode : undefined;
  return typeof code === 'string' ? code : '';
}

export function constraintIndex(error: unknown) {
  if (!error || typeof error !== 'object' || !('meta' in error)) return '';
  const meta = error.meta;
  const adapter = meta && typeof meta === 'object' && 'driverAdapterError' in meta ? meta.driverAdapterError : undefined;
  const cause = adapter && typeof adapter === 'object' && 'cause' in adapter ? adapter.cause : undefined;
  const constraint = cause && typeof cause === 'object' && 'constraint' in cause ? cause.constraint : undefined;
  const index = constraint && typeof constraint === 'object' && 'index' in constraint ? constraint.index : undefined;
  return typeof index === 'string' ? index : '';
}

export function isRetryableTransaction(error: unknown) {
  if (causeCode(error) === '40001' || causeCode(error) === '40P01') return true;
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') return true;
  const index = constraintIndex(error);
  return index === 'serviceRecords_vehicle_cycle_unique' || index === 'serviceRecords_vehicle_active_preventive_unique';
}

export async function withBoundedRetries<T>(run: () => Promise<T>) {
  let last: unknown;
  for (let attempt = 0; attempt <= dueRetryLimit; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      last = error;
      if (attempt === dueRetryLimit || !isRetryableTransaction(error)) throw error;
    }
  }
  throw last;
}

type VehicleRow = {
  id: string;
  archived_at: Date | null;
  created_at: Date;
  baseline_at: Date | null;
  baseline_odometer: bigint | null;
  baseline_service_record_id: string | null;
  initial_odometer_snapshot: bigint | null;
  odometer: bigint;
  interval_days: number;
  interval_distance: bigint;
};

export async function reconcileDueOn(tx: Tx, vehicleId: string, observedAt: Date, previousOdometer?: bigint) {
  const rows = await tx.$queryRaw<VehicleRow[]>`
    SELECT id, archived_at, created_at, baseline_at, baseline_odometer, baseline_service_record_id,
           initial_odometer_snapshot, odometer, interval_days, interval_distance
    FROM vehicles WHERE id = ${vehicleId} FOR UPDATE
  `;
  const vehicle = rows[0];
  if (!vehicle || vehicle.archived_at !== null) return false;
  const baselineAt = vehicle.baseline_at ?? vehicle.created_at;
  let baseline = vehicle.baseline_odometer ?? vehicle.initial_odometer_snapshot;
  let snapshot: bigint | undefined;
  if (baseline === null) {
    const initial = await tx.odometerReading.findFirst({
      where: { vehicleId, source: 'initial' },
      orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
      select: { value: true },
    });
    baseline = initial?.value ?? previousOdometer ?? vehicle.odometer;
    if (!initial) snapshot = baseline;
  }
  const cycleKey = vehicle.baseline_service_record_id
    ? `completed:${vehicle.baseline_service_record_id}`
    : vehicle.baseline_at ? `legacy:${baselineAt.getTime()}:${Number(baseline)}` : 'initial';
  const dateThreshold = baselineAt.getTime() + vehicle.interval_days * dayMs;
  const dateDue = dateThreshold <= observedAt.getTime();
  const mileageDue = Number(vehicle.odometer) - Number(baseline) >= Number(vehicle.interval_distance);
  const active = await tx.serviceRecord.findFirst({
    where: { vehicleId, kind: 'preventive', status: { in: [...activeStatuses] } },
    select: { id: true },
  });
  const sameCycle = await tx.serviceRecord.findFirst({
    where: { vehicleId, kind: 'preventive', cycleKey },
    select: { id: true },
  });
  const due = (dateDue || mileageDue) && !active && !sameCycle;
  if (!due && snapshot === undefined) return false;
  const fence = new ObjectId().toHexString();
  const written = snapshot === undefined
    ? await tx.$executeRaw`UPDATE vehicles SET due_write_fence = ${fence} WHERE id = ${vehicleId} AND archived_at IS NULL`
    : await tx.$executeRaw`UPDATE vehicles SET due_write_fence = ${fence}, initial_odometer_snapshot = ${snapshot} WHERE id = ${vehicleId} AND archived_at IS NULL`;
  if (written !== 1) throw new Error('Due reconciliation vehicle fence did not match');
  if (!due) return false;
  let dueMs = dateDue ? dateThreshold : Number.POSITIVE_INFINITY;
  if (mileageDue) {
    const window = new Date(Math.min(dueMs, observedAt.getTime()));
    const evidence = await tx.odometerReading.findFirst({
      where: {
        vehicleId,
        value: { gte: baseline + vehicle.interval_distance },
        recordedAt: { gte: baselineAt, lte: window },
      },
      orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
      select: { recordedAt: true },
    });
    dueMs = Math.min(dueMs, Math.max(baselineAt.getTime(), (evidence?.recordedAt ?? observedAt).getTime()));
  }
  const recordId = new ObjectId().toHexString();
  await tx.serviceRecord.create({ data: {
    id: recordId, vehicleId, kind: 'preventive', cycleKey, dueAt: new Date(dueMs),
    description: 'Preventive maintenance', status: 'due', version: 1, createdAt: observedAt, updatedAt: observedAt,
  } });
  await tx.serviceEvent.create({ data: {
    id: new ObjectId().toHexString(), serviceRecordId: recordId, sequence: 1n, actorId: null,
    occurredAt: observedAt, type: 'created',
  } });
  return true;
}

export async function transitionOn(prisma: PrismaClient, input: TransitionInput) {
  const rule = rules[input.action];
  return withBoundedRetries(() => prisma.$transaction(async (tx) => {
    const id = input.serviceRecordId.toHexString();
    const rows = await tx.$queryRaw<Array<{ id: string; vehicle_id: string; status: string; version: number; scheduled_at: Date | null }>>`
      SELECT id, vehicle_id, status, version, scheduled_at FROM "serviceRecords" WHERE id = ${id} FOR UPDATE
    `;
    const record = rows[0];
    if (!record) return { problem: 'SERVICE_NOT_FOUND' as const };
    const technicianId = input.action === 'book' ? input.technicianId.toHexString() : input.actorId.toHexString();
    const existing = await tx.assignment.findUnique({
      where: { serviceRecordId_technicianId: { serviceRecordId: id, technicianId } },
      select: { id: true },
    });
    if (input.action !== 'book' && !existing) return { problem: 'SERVICE_NOT_FOUND' as const };
    if (record.status !== rule.from) return { problem: rule.conflict };
    if (input.action === 'start' && !(record.scheduled_at instanceof Date) ) return { problem: 'START_SCHEDULE_REQUIRED' as const };
    if (input.action === 'book') {
      const technician = await tx.user.findUnique({ where: { id: technicianId }, select: { role: true } });
      if (technician?.role !== 'technician') return { problem: 'TECHNICIAN_NOT_FOUND' as const };
    }
    if (input.action === 'complete') {
      if (input.completedAt.getTime() > Date.now()) return { problem: 'COMPLETION_IN_FUTURE' as const };
      const vehicles = await tx.$queryRaw<Array<{ odometer: bigint; baseline_at: Date | null; baseline_odometer: bigint | null }>>`
        SELECT odometer, baseline_at, baseline_odometer FROM vehicles WHERE id = ${record.vehicle_id} FOR UPDATE
      `;
      const vehicle = vehicles[0];
      if (!vehicle) return { problem: 'VEHICLE_NOT_FOUND' as const };
      if (vehicle.baseline_at && input.completedAt < vehicle.baseline_at) return { problem: 'COMPLETION_DATE_REGRESSION' as const };
      if (vehicle.baseline_odometer !== null && input.completedOdometer < Number(vehicle.baseline_odometer)) {
        return { problem: 'COMPLETION_ODOMETER_REGRESSION' as const };
      }
      const at = new Date();
      const nextOdometer = vehicle.odometer > BigInt(input.completedOdometer) ? vehicle.odometer : BigInt(input.completedOdometer);
      await tx.vehicle.update({ where: { id: record.vehicle_id }, data: {
        baselineAt: input.completedAt,
        baselineOdometer: BigInt(input.completedOdometer),
        baselineServiceRecordId: id,
        odometer: nextOdometer,
        updatedAt: at,
      } });
      if (BigInt(input.completedOdometer) > vehicle.odometer) {
        await tx.odometerReading.create({ data: {
          id: new ObjectId().toHexString(), vehicleId: record.vehicle_id, value: BigInt(input.completedOdometer),
          actorId: input.actorId.toHexString(), recordedAt: at, effectiveAt: input.completedAt, source: 'service_completion',
        } });
      }
    }
    const addAssignment = input.action === 'book' && !existing;
    const steps = addAssignment ? 2 : 1;
    const at = new Date();
    const written = await tx.serviceRecord.updateMany({
      where: { id, version: record.version, status: rule.from },
      data: {
        version: { increment: steps },
        status: rule.to,
        updatedAt: at,
        ...(input.action === 'book' ? { scheduledAt: input.scheduledAt } : {}),
        ...(input.action === 'complete' ? { completedAt: input.completedAt, completedOdometer: BigInt(input.completedOdometer) } : {}),
      },
    });
    if (written.count !== 1) throw new Error('Service record write fence did not match');
    const version = record.version + steps;
    if (addAssignment) {
      await tx.assignment.create({ data: {
        id: new ObjectId().toHexString(), serviceRecordId: id, technicianId, assignedAt: at,
      } });
      await tx.serviceEvent.create({ data: {
        id: new ObjectId().toHexString(), serviceRecordId: id, sequence: BigInt(version - 1),
        actorId: input.actorId.toHexString(), occurredAt: at, type: 'technicianAssigned', technicianId,
      } });
    }
    await tx.serviceEvent.create({ data: {
      id: new ObjectId().toHexString(), serviceRecordId: id, sequence: BigInt(version),
      actorId: input.actorId.toHexString(), occurredAt: at, type: 'statusChanged',
      statusFrom: rule.from, statusTo: rule.to,
    } });
    const saved = await tx.serviceRecord.findUniqueOrThrow({ where: { id } });
    return { record: saved };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }));
}
