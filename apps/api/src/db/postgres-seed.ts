import { hash } from 'argon2';
import { ObjectId } from 'mongodb';
import pg from 'pg';
import { pathToFileURL } from 'node:url';
import { demoManagerEmail, demoObjectId, demoTechnicianEmail, isDemoDatabase, SeedRefusal } from './seed-demo.ts';
import type { SeedResult } from './seed-demo.ts';
import { normalizeLoginEmail } from '../auth/router.ts';

const argonPolicy = { type: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;
const dayMs = 24 * 60 * 60 * 1000;
const hourMs = 60 * 60 * 1000;

const ids = {
  manager: demoObjectId('0000000000000001'),
  technician: demoObjectId('0000000000000002'),
  active: demoObjectId('0000000000000011'),
  assigned: demoObjectId('0000000000000012'),
  archived: demoObjectId('0000000000000013'),
  overdue: demoObjectId('0000000000000021'),
  inspection: demoObjectId('0000000000000022'),
  booked: demoObjectId('0000000000000023'),
  underway: demoObjectId('0000000000000024'),
  recent: demoObjectId('0000000000000025'),
  earlier: demoObjectId('0000000000000026'),
};

function passwordError(managerPassword: string, technicianPassword: string) {
  const usable = (value: string) => value.trim().length > 0 && [...value].length <= 256;
  return !usable(managerPassword) || !usable(technicianPassword) || managerPassword === technicianPassword;
}

function eventId(recordId: ObjectId, sequence: number) {
  return demoObjectId(`000000000000${recordId.toHexString().slice(-2)}${sequence.toString(16).padStart(2, '0')}`);
}

function databaseName(databaseUrl: string) {
  try {
    const name = decodeURIComponent(new URL(databaseUrl).pathname.replace(/^\//, ''));
    return name && !name.includes('/') ? name : undefined;
  } catch {
    return undefined;
  }
}

type EventRow = {
  id: string;
  recordId: string;
  sequence: number;
  actorId: string | null;
  at: Date;
  type: string;
  statusFrom: string | null;
  statusTo: string | null;
  technicianId: string | null;
  note: string | null;
};

function event(recordId: ObjectId, sequence: number, at: Date, actorId: ObjectId | null, type: string, details: { from?: string; to?: string; technicianId?: ObjectId; text?: string }): EventRow {
  return {
    id: eventId(recordId, sequence).toHexString(),
    recordId: recordId.toHexString(),
    sequence,
    actorId: actorId?.toHexString() ?? null,
    at,
    type,
    statusFrom: details.from ?? null,
    statusTo: details.to ?? null,
    technicianId: details.technicianId?.toHexString() ?? null,
    note: details.text ?? null,
  };
}

function completedLifecycle(recordId: ObjectId, createdAt: Date, completedAt: Date) {
  const assignedAt = new Date(createdAt.getTime() + hourMs);
  const bookedAt = new Date(createdAt.getTime() + dayMs);
  const startedAt = new Date(createdAt.getTime() + 2 * dayMs);
  return [
    event(recordId, 1, createdAt, null, 'created', {}),
    event(recordId, 2, assignedAt, ids.manager, 'technicianAssigned', { technicianId: ids.technician }),
    event(recordId, 3, bookedAt, ids.manager, 'statusChanged', { from: 'due', to: 'booked' }),
    event(recordId, 4, startedAt, ids.technician, 'statusChanged', { from: 'booked', to: 'in_service' }),
    event(recordId, 5, completedAt, ids.technician, 'statusChanged', { from: 'in_service', to: 'completed' }),
  ];
}

async function insertEvents(client: pg.PoolClient, events: EventRow[]) {
  for (const item of events) {
    await client.query(`INSERT INTO "serviceEvents" (
      id, service_record_id, sequence, actor_id, occurred_at, type, status_from, status_to, technician_id, note_text
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [
      item.id, item.recordId, item.sequence, item.actorId, item.at, item.type, item.statusFrom, item.statusTo, item.technicianId, item.note,
    ]);
  }
}

async function claimUser(client: pg.PoolClient, id: ObjectId, email: string, role: string, passwordHash: string) {
  const rows = await client.query<{ id: string; email_normalized: string; role: string }>(
    'SELECT id, email_normalized, role FROM users WHERE id = $1 OR email_normalized = $2',
    [id.toHexString(), email],
  );
  if (rows.rowCount === 0) {
    await client.query('INSERT INTO users (id, email_normalized, password_hash, role) VALUES ($1, $2, $3, $4)', [id.toHexString(), email, passwordHash, role]);
    return 'inserted' as const;
  }
  const row = rows.rows[0];
  if (rows.rowCount === 1 && row?.id === id.toHexString() && row.email_normalized === email && row.role === role) return 'preserved' as const;
  throw new SeedRefusal('conflict');
}

export async function seedPostgresDemo(databaseUrl: string, input: { managerPassword: string; technicianPassword: string; asOf: Date }): Promise<SeedResult> {
  const name = databaseName(databaseUrl);
  if (!isDemoDatabase(name)) throw new SeedRefusal('target');
  if (passwordError(input.managerPassword, input.technicianPassword)) throw new SeedRefusal('input');
  if (!(input.asOf instanceof Date) || Number.isNaN(input.asOf.getTime())) throw new SeedRefusal('input');
  const managerEmail = normalizeLoginEmail(demoManagerEmail);
  const technicianEmail = normalizeLoginEmail(demoTechnicianEmail);
  if (!managerEmail || !technicianEmail || !managerEmail.endsWith('.test') || !technicianEmail.endsWith('.test')) throw new SeedRefusal('input');
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1, options: '-c TimeZone=UTC' });
  const client = await pool.connect();
  try {
    const tables = await client.query<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'");
    const present = new Set(tables.rows.map((row) => row.table_name));
    if (['users', 'vehicles', 'odometerReadings', 'serviceRecords', 'serviceEvents', 'assignments'].some((table) => !present.has(table))) {
      throw new SeedRefusal('migration');
    }
    const [managerHash, technicianHash] = await Promise.all([
      hash(input.managerPassword, argonPolicy),
      hash(input.technicianPassword, argonPolicy),
    ]);
    const asOf = input.asOf;
    const createdAt = new Date(asOf.getTime() - 40 * dayMs);
    const earlierAt = new Date(asOf.getTime() - 21 * dayMs);
    const overdueAt = new Date(asOf.getTime() - 8 * dayMs);
    const bookedAt = new Date(createdAt.getTime() + dayMs);
    await client.query('BEGIN');
    let inserted = 0;
    let preserved = 0;
    const tally = (outcome: 'inserted' | 'preserved') => { if (outcome === 'inserted') inserted += 1; else preserved += 1; };
    tally(await claimUser(client, ids.manager, managerEmail, 'manager', managerHash));
    tally(await claimUser(client, ids.technician, technicianEmail, 'technician', technicianHash));
    const vehicle = async (id: ObjectId, registration: string, odometer: number, archivedAt: Date | null) => {
      const existing = await client.query<{ id: string; registration_normalized: string }>(
        'SELECT id, registration_normalized FROM vehicles WHERE id = $1 OR registration_normalized = $2',
        [id.toHexString(), registration],
      );
      if (existing.rowCount === 0) {
        await client.query(`INSERT INTO vehicles (
          id, registration_normalized, make, model, odometer, interval_days, interval_distance,
          archived_at, created_at, updated_at, initial_odometer_snapshot
        ) VALUES ($1, $2, 'Ford', 'Transit', $3, 30, 1000, $4, $5, $6, 1000)`, [
          id.toHexString(), registration, odometer, archivedAt, createdAt, asOf,
        ]);
        return 'inserted' as const;
      }
      const row = existing.rows[0];
      if (existing.rowCount === 1 && row?.id === id.toHexString() && row.registration_normalized === registration) return 'preserved' as const;
      throw new SeedRefusal('conflict');
    };
    tally(await vehicle(ids.active, 'DEMO 1', 1000, null));
    tally(await vehicle(ids.assigned, 'DEMO 2', 1200, null));
    tally(await vehicle(ids.archived, 'DEMO 3', 1100, new Date(asOf.getTime() - 2 * dayMs)));
    const records = [
      {
        id: ids.overdue, vehicleId: ids.active, description: 'Overdue preventive service', status: 'due', version: 1,
        kind: 'preventive', cycleKey: 'demo-overdue', dueAt: overdueAt, createdAt, updatedAt: overdueAt,
        events: [event(ids.overdue, 1, overdueAt, null, 'created', {})],
      },
      {
        id: ids.inspection, vehicleId: ids.active, description: 'Assigned inspection', status: 'due', version: 2,
        createdAt, updatedAt: createdAt, assignment: ids.technician,
        events: [
          event(ids.inspection, 1, createdAt, null, 'created', {}),
          event(ids.inspection, 2, new Date(createdAt.getTime() + hourMs), ids.manager, 'technicianAssigned', { technicianId: ids.technician }),
        ],
      },
      {
        id: ids.booked, vehicleId: ids.assigned, description: 'Booked brake service', status: 'booked', version: 3,
        scheduledAt: new Date(asOf.getTime() + dayMs), createdAt, updatedAt: asOf, assignment: ids.technician,
        events: [
          event(ids.booked, 1, createdAt, null, 'created', {}),
          event(ids.booked, 2, new Date(createdAt.getTime() + hourMs), ids.manager, 'technicianAssigned', { technicianId: ids.technician }),
          event(ids.booked, 3, asOf, ids.manager, 'statusChanged', { from: 'due', to: 'booked' }),
        ],
      },
      {
        id: ids.underway, vehicleId: ids.assigned, description: 'Underway electrical service', status: 'in_service', version: 5,
        scheduledAt: bookedAt, createdAt, updatedAt: asOf, assignment: ids.technician,
        events: [
          event(ids.underway, 1, createdAt, null, 'created', {}),
          event(ids.underway, 2, new Date(createdAt.getTime() + hourMs), ids.manager, 'technicianAssigned', { technicianId: ids.technician }),
          event(ids.underway, 3, bookedAt, ids.manager, 'statusChanged', { from: 'due', to: 'booked' }),
          event(ids.underway, 4, new Date(bookedAt.getTime() + dayMs), ids.technician, 'statusChanged', { from: 'booked', to: 'in_service' }),
          event(ids.underway, 5, asOf, ids.technician, 'noteAdded', { text: 'Harness is worn.' }),
        ],
      },
      {
        id: ids.recent, vehicleId: ids.assigned, description: 'Completed this week', status: 'completed', version: 5,
        scheduledAt: bookedAt, completedAt: asOf, completedOdometer: 1200, createdAt, updatedAt: asOf,
        events: completedLifecycle(ids.recent, createdAt, asOf),
      },
      {
        id: ids.earlier, vehicleId: ids.archived, description: 'Completed earlier', status: 'completed', version: 5,
        scheduledAt: bookedAt, completedAt: earlierAt, completedOdometer: 1100, createdAt, updatedAt: earlierAt,
        events: completedLifecycle(ids.earlier, createdAt, earlierAt),
      },
    ];
    for (const record of records) {
      const existing = await client.query('SELECT id, vehicle_id FROM "serviceRecords" WHERE id = $1', [record.id.toHexString()]);
      if ((existing.rowCount ?? 0) > 0) {
        if (existing.rows[0]?.vehicle_id !== record.vehicleId.toHexString()) throw new SeedRefusal('conflict');
        continue;
      }
      await client.query(`INSERT INTO "serviceRecords" (
        id, vehicle_id, description, status, version, created_at, updated_at, scheduled_at, completed_at, completed_odometer, kind, cycle_key, due_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`, [
        record.id.toHexString(), record.vehicleId.toHexString(), record.description, record.status, record.version,
        record.createdAt, record.updatedAt, 'scheduledAt' in record ? record.scheduledAt ?? null : null,
        'completedAt' in record ? record.completedAt ?? null : null,
        'completedOdometer' in record ? record.completedOdometer ?? null : null,
        'kind' in record ? record.kind ?? null : null,
        'cycleKey' in record ? record.cycleKey ?? null : null,
        'dueAt' in record ? record.dueAt ?? null : null,
      ]);
      await insertEvents(client, record.events);
      if ('assignment' in record && record.assignment) {
        await client.query('INSERT INTO assignments (id, service_record_id, technician_id, assigned_at) VALUES ($1,$2,$3,$4)', [
          demoObjectId(`00000000000001${record.id.toHexString().slice(-2)}`).toHexString(),
          record.id.toHexString(), record.assignment.toHexString(), createdAt,
        ]);
      }
      inserted += 1;
    }
    const readingCount = await client.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM "odometerReadings" WHERE vehicle_id = ANY($1)',
      [[ids.active, ids.assigned, ids.archived].map((id) => id.toHexString())],
    );
    if (readingCount.rows[0]?.n === 0) {
      const readings = [
        [demoObjectId('0000000000000031'), ids.active, 1000, ids.manager, createdAt, 'initial'],
        [demoObjectId('0000000000000032'), ids.assigned, 1000, ids.manager, createdAt, 'initial'],
        [demoObjectId('0000000000000033'), ids.archived, 1000, ids.manager, createdAt, 'initial'],
        [demoObjectId('0000000000000034'), ids.assigned, 1200, ids.technician, asOf, 'service_completion'],
        [demoObjectId('0000000000000035'), ids.archived, 1100, ids.technician, earlierAt, 'service_completion'],
      ] as const;
      for (const [id, vehicleId, value, actorId, at, source] of readings) {
        await client.query(`INSERT INTO "odometerReadings" (id, vehicle_id, value, actor_id, recorded_at, effective_at, source)
          VALUES ($1,$2,$3,$4,$5,$5,$6)`, [id.toHexString(), vehicleId.toHexString(), value, actorId.toHexString(), at, source]);
      }
    }
    await client.query(`UPDATE vehicles SET baseline_at = $2, baseline_odometer = $3, baseline_service_record_id = $4
      WHERE id = $1 AND baseline_service_record_id IS NULL`, [ids.assigned.toHexString(), asOf, 1200, ids.recent.toHexString()]);
    await client.query(`UPDATE vehicles SET baseline_at = $2, baseline_odometer = $3, baseline_service_record_id = $4
      WHERE id = $1 AND baseline_service_record_id IS NULL`, [ids.archived.toHexString(), earlierAt, 1100, ids.earlier.toHexString()]);
    await client.query('COMMIT');
    return { inserted, preserved };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

const extraFleet = [
  { make: 'Ford', model: 'Transit', description: 'Overdue oil and filter service', status: 'due', dueOffset: -10 },
  { make: 'Toyota', model: 'HiAce', description: 'Overdue safety inspection', status: 'due', dueOffset: -8, assigned: true },
  { make: 'Mercedes-Benz', model: 'Sprinter', description: 'Scheduled preventive inspection', status: 'due', dueOffset: 2, assigned: true },
  { make: 'Renault', model: 'Master', description: 'Upcoming preventive service', status: 'due', dueOffset: 5 },
  { make: 'Ford', model: 'Ranger', description: 'Brake inspection appointment', status: 'booked', assigned: true },
  { make: 'Toyota', model: 'Hilux', description: 'Investigate cabin fan noise', status: 'due' },
  { make: 'Volkswagen', model: 'Crafter', description: 'Battery and charging system serviced', status: 'completed', completedOffset: -1 },
  { make: 'Nissan', model: 'Navara', description: 'Rear brakes replaced', status: 'completed', completedOffset: -8 },
  { make: 'Isuzu', model: 'D-Max', description: 'Oil and filter replaced', status: 'completed', completedOffset: -15 },
  { make: 'Fiat', model: 'Ducato', description: 'Cooling system serviced', status: 'completed', completedOffset: -22 },
] as const;

function enrichmentId(n: number) {
  return demoObjectId(n.toString(16).padStart(16, '0'));
}

export async function enrichPostgresDemo(databaseUrl: string, asOf: Date): Promise<SeedResult> {
  if (!isDemoDatabase(databaseName(databaseUrl))) throw new SeedRefusal('target');
  if (!Number.isFinite(asOf.getTime())) throw new SeedRefusal('input');
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1, options: '-c TimeZone=UTC' });
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const managerId = ids.manager.toHexString();
      const technicianId = ids.technician.toHexString();
      const accounts = await client.query(
        `SELECT id FROM users
         WHERE (id = $1 AND email_normalized = $2 AND role = 'manager')
            OR (id = $3 AND email_normalized = $4 AND role = 'technician')
         ORDER BY id FOR UPDATE`,
        [managerId, demoManagerEmail, technicianId, demoTechnicianEmail],
      );
      if (accounts.rowCount !== 2) throw new SeedRefusal('conflict');
      const onDay = (offset: number) => new Date(asOf.getTime() + offset * dayMs);
      let inserted = 0;
      for (const [index, sample] of extraFleet.entries()) {
        const registration = `DEMO ${101 + index}`;
        const vehicleId = enrichmentId(0x70 + index).toHexString();
        const recordId = enrichmentId(0x50 + index);
        const recordKey = recordId.toHexString();
        const dueAt = 'dueOffset' in sample ? onDay(sample.dueOffset) : null;
        const completedAt = 'completedOffset' in sample ? onDay(sample.completedOffset) : null;
        const createdAt = onDay('dueOffset' in sample ? sample.dueOffset - 30 : -32);
        const intervalDays = dueAt ? 30 : 90;
        const initialOdometer = 18_000 + index * 3_000;
        const completedOdometer = completedAt ? initialOdometer + 750 : null;
        const updatedAt = completedAt ?? asOf;
        const existing = await client.query(
          'SELECT id, registration_normalized FROM vehicles WHERE id = $1 OR registration_normalized = $2',
          [vehicleId, registration],
        );
        if (existing.rowCount) {
          if (existing.rowCount !== 1 || existing.rows[0].id !== vehicleId || existing.rows[0].registration_normalized !== registration) {
            throw new SeedRefusal('conflict');
          }
          continue;
        }
        await client.query(`INSERT INTO vehicles (
          id, registration_normalized, make, model, odometer, interval_days, interval_distance,
          initial_odometer_snapshot, created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,10000,$7,$8,$9)`, [
          vehicleId, registration, sample.make, sample.model, completedOdometer ?? initialOdometer,
          intervalDays, initialOdometer, createdAt, updatedAt,
        ]);
        const assignedAt = new Date(createdAt.getTime() + hourMs);
        const scheduledAt = completedAt ? new Date(createdAt.getTime() + dayMs) : sample.status === 'booked' ? asOf : null;
        const events = completedAt
          ? completedLifecycle(recordId, createdAt, completedAt)
          : [event(recordId, 1, createdAt, dueAt ? null : ids.manager, 'created', {})];
        if ('assigned' in sample) {
          events.push(event(recordId, 2, assignedAt, ids.manager, 'technicianAssigned', { technicianId: ids.technician }));
        }
        if (sample.status === 'booked') {
          events.push(event(recordId, 3, asOf, ids.manager, 'statusChanged', { from: 'due', to: 'booked' }));
        }
        await client.query(`INSERT INTO "serviceRecords" (
          id, vehicle_id, description, status, version, created_at, updated_at, scheduled_at,
          completed_at, completed_odometer, kind, cycle_key, due_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`, [
          recordKey, vehicleId, sample.description, sample.status, events.length, createdAt, updatedAt, scheduledAt,
          completedAt, completedOdometer, dueAt ? 'preventive' : null, dueAt ? `demo-extra-${registration}` : null, dueAt,
        ]);
        await insertEvents(client, events);
        if ('assigned' in sample) {
          await client.query('INSERT INTO assignments (id, service_record_id, technician_id, assigned_at) VALUES ($1,$2,$3,$4)', [
            enrichmentId(0xa0 + index).toHexString(), recordKey, technicianId, assignedAt,
          ]);
        }
        await client.query(`INSERT INTO "odometerReadings" (id, vehicle_id, value, actor_id, recorded_at, effective_at, source)
          VALUES ($1,$2,$3,$4,$5,$5,'initial')`, [enrichmentId(0x90 + index).toHexString(), vehicleId, initialOdometer, managerId, createdAt]);
        if (completedAt) {
          await client.query(`INSERT INTO "odometerReadings" (id, vehicle_id, value, actor_id, recorded_at, effective_at, source)
            VALUES ($1,$2,$3,$4,$5,$5,'service_completion')`, [enrichmentId(0xb0 + index).toHexString(), vehicleId, completedOdometer, technicianId, completedAt]);
          await client.query('UPDATE vehicles SET baseline_at = $2, baseline_odometer = $3, baseline_service_record_id = $4 WHERE id = $1',
            [vehicleId, completedAt, completedOdometer, recordKey]);
        }
        inserted += 1;
      }
      await client.query('COMMIT');
      return { inserted, preserved: extraFleet.length - inserted };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

function refusalMessage(error: SeedRefusal) {
  if (error.code === 'input') return 'Set two distinct demo role passwords and, if used, a UTC FLEET_DEMO_AS_OF instant.';
  if (error.code === 'migration') return 'Run the database migration before seeding the demo.';
  if (error.code === 'conflict') return 'Demo seed conflicts with an existing identity.';
  return 'Demo database name is not a dedicated demo target.';
}

async function main() {
  const url = process.env.DATABASE_URL;
  const managerPassword = process.env.FLEET_DEMO_MANAGER_PASSWORD;
  const technicianPassword = process.env.FLEET_DEMO_TECHNICIAN_PASSWORD;
  const asOfRaw = process.env.FLEET_DEMO_AS_OF;
  if (!url?.trim()) {
    console.error('Set DATABASE_URL.');
    process.exitCode = 1;
    return;
  }
  if (!isDemoDatabase(databaseName(url))) {
    console.error('Demo database name is not a dedicated demo target.');
    process.exitCode = 1;
    return;
  }
  const asOf = asOfRaw === undefined ? new Date() : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(asOfRaw) ? new Date(asOfRaw) : null;
  if (!asOf || Number.isNaN(asOf.getTime())) {
    console.error('FLEET_DEMO_AS_OF must be a UTC instant.');
    process.exitCode = 1;
    return;
  }
  const enrich = process.argv.includes('--enrich');
  try {
    if (enrich) {
      const { inserted, preserved } = await enrichPostgresDemo(url, asOf);
      console.log(`Demo samples added: ${inserted}. Existing samples preserved: ${preserved}.`);
      return;
    }
    if (managerPassword === undefined || technicianPassword === undefined) throw new SeedRefusal('input');
    await seedPostgresDemo(url, { managerPassword, technicianPassword, asOf });
    console.log('Demo seed ready.');
  } catch (error) {
    console.error(error instanceof SeedRefusal ? refusalMessage(error) : 'Demo seed failed.');
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
