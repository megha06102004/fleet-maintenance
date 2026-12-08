import { Long, MongoClient, MongoServerError } from 'mongodb';
import type { CreateCollectionOptions, Db } from 'mongodb';
import { isDatabaseName } from './target.ts';
import { activeIndex, activePreventive, cycleIndex } from '../services/due.ts';
import { overdueIndex, overdueIndexFilter } from '../alerts/overdue.ts';

const migrations = [
  { id: '001-users', apply: ensureUsers },
  { id: '002-sessions', apply: ensureSessions },
  { id: '003-vehicles', apply: ensureVehicles },
  { id: '004-odometer-readings', apply: ensureOdometerReadings },
  { id: '005-service-events', apply: ensureServiceEvents },
  { id: '006-service-records', apply: ensureServiceRecords },
  { id: '007-assignments', apply: ensureAssignments },
  { id: '008-alert-dismissals', apply: ensureAlertDismissals },
];

async function ensureCollection(db: Db, name: string, validation: CreateCollectionOptions) {
  try {
    await db.createCollection(name, validation);
  } catch (error) {
    if (!(error instanceof MongoServerError) || error.code !== 48) throw error; // NamespaceExists
    await db.command({ collMod: name, ...validation });
  }
}

async function ensureUsers(db: Db) {
  const validation = {
    validator: {
      $jsonSchema: {
        bsonType: 'object',
        required: ['emailNormalized', 'passwordHash', 'role'],
        properties: {
          emailNormalized: { bsonType: 'string' },
          passwordHash: { bsonType: 'string' },
          role: { bsonType: 'string', enum: ['manager', 'technician'] },
        },
      },
    },
    validationLevel: 'strict',
    validationAction: 'error',
  } satisfies CreateCollectionOptions;

  await ensureCollection(db, 'users', validation);

  await db.collection('users').createIndex({ emailNormalized: 1 }, {
    name: 'users_emailNormalized_unique',
    unique: true,
  });
}

async function ensureSessions(db: Db) {
  await ensureCollection(db, 'sessions', {
    validator: {
      $jsonSchema: {
        bsonType: 'object',
        required: ['tokenHash', 'userId', 'expiresAt'],
        additionalProperties: false,
        properties: {
          _id: { bsonType: 'objectId' },
          tokenHash: { bsonType: 'string', pattern: '^[a-f0-9]{64}$' },
          userId: { bsonType: 'objectId' },
          expiresAt: { bsonType: 'date' },
        },
      },
    },
    validationLevel: 'strict',
    validationAction: 'error',
  });
  await db.collection('sessions').createIndexes([
    { key: { tokenHash: 1 }, name: 'sessions_tokenHash_unique', unique: true },
    { key: { expiresAt: 1 }, name: 'sessions_expiresAt_ttl', expireAfterSeconds: 0 },
    { key: { userId: 1 }, name: 'sessions_userId' },
  ]);
}

async function ensureVehicles(db: Db) {
  const safeMax = Long.fromNumber(Number.MAX_SAFE_INTEGER);
  const properties = {
    _id: { bsonType: 'objectId' },
    registrationNormalized: { bsonType: 'string', minLength: 1, maxLength: 32, pattern: '^[A-Z0-9]+([ -][A-Z0-9]+)*\\z' },
    make: { bsonType: 'string', minLength: 1, maxLength: 80 },
    model: { bsonType: 'string', minLength: 1, maxLength: 80 },
    odometer: { bsonType: 'long', minimum: 0, maximum: safeMax },
    intervalDays: { bsonType: 'int', minimum: 1, maximum: 36500 },
    intervalDistance: { bsonType: 'long', minimum: 1, maximum: safeMax },
    archivedAt: { bsonType: ['null', 'date'] },
    createdAt: { bsonType: 'date' },
    updatedAt: { bsonType: 'date' },
  };
  await ensureCollection(db, 'vehicles', {
    validator: { $jsonSchema: {
      bsonType: 'object', required: Object.keys(properties),
      properties: {
        ...properties, baselineAt: { bsonType: 'date' }, baselineOdometer: properties.odometer,
        baselineServiceRecordId: { bsonType: 'objectId' }, initialOdometerSnapshot: properties.odometer,
        dueWriteFence: { bsonType: 'objectId' },
      },
      dependencies: { baselineAt: ['baselineOdometer'], baselineOdometer: ['baselineAt'], baselineServiceRecordId: ['baselineAt'] },
    } },
    validationLevel: 'strict',
    validationAction: 'error',
  });
  await db.collection('vehicles').createIndexes([
    { key: { registrationNormalized: 1 }, name: 'vehicles_registrationNormalized_unique', unique: true },
    { key: { archivedAt: 1, _id: 1 }, name: 'vehicles_archivedAt_id' },
  ]);
}

async function ensureOdometerReadings(db: Db) {
  const properties = {
    _id: { bsonType: 'objectId' },
    vehicleId: { bsonType: 'objectId' },
    value: { bsonType: 'long', minimum: 0, maximum: Long.fromNumber(Number.MAX_SAFE_INTEGER) },
    actorId: { bsonType: 'objectId' },
    recordedAt: { bsonType: 'date' },
    effectiveAt: { bsonType: 'date' },
    source: { bsonType: 'string', enum: ['initial', 'manual', 'service_completion'] },
  };
  await ensureCollection(db, 'odometerReadings', {
    validator: { $jsonSchema: { bsonType: 'object', additionalProperties: false, required: Object.keys(properties), properties } },
    validationLevel: 'strict',
    validationAction: 'error',
  });
  await db.collection('odometerReadings').createIndex(
    { vehicleId: 1, recordedAt: 1, _id: 1 },
    { name: 'odometerReadings_vehicle_recordedAt_id' },
  );
}

async function ensureServiceEvents(db: Db) {
  const statuses = ['due', 'booked', 'in_service', 'completed'];
  const properties = {
    _id: { bsonType: 'objectId' },
    serviceRecordId: { bsonType: 'objectId' },
    sequence: { bsonType: 'long', minimum: 1, maximum: Long.fromNumber(Number.MAX_SAFE_INTEGER) },
    actorId: { bsonType: ['objectId', 'null'] },
    occurredAt: { bsonType: 'date' },
    type: { bsonType: 'string', enum: ['created', 'statusChanged', 'technicianAssigned', 'technicianUnassigned', 'noteAdded'] },
    details: { bsonType: 'object' },
  };
  await ensureCollection(db, 'serviceEvents', {
    validator: {
      $jsonSchema: {
        bsonType: 'object',
        additionalProperties: false,
        required: Object.keys(properties),
        properties,
        oneOf: [
          {
            properties: {
              type: { enum: ['created'] },
              details: { bsonType: 'object', additionalProperties: false, maxProperties: 0 },
            },
          },
          {
            properties: {
              type: { enum: ['statusChanged'] },
              actorId: { bsonType: 'objectId' },
              details: {
                bsonType: 'object', additionalProperties: false, required: ['from', 'to'],
                properties: {
                  from: { bsonType: 'string', enum: statuses },
                  to: { bsonType: 'string', enum: statuses },
                },
              },
            },
          },
          {
            properties: {
              type: { enum: ['technicianAssigned', 'technicianUnassigned'] },
              actorId: { bsonType: 'objectId' },
              details: {
                bsonType: 'object', additionalProperties: false, required: ['technicianId'],
                properties: { technicianId: { bsonType: 'objectId' } },
              },
            },
          },
          {
            properties: {
              type: { enum: ['noteAdded'] },
              actorId: { bsonType: 'objectId' },
              details: {
                bsonType: 'object', additionalProperties: false, required: ['text'],
                properties: { text: { bsonType: 'string', minLength: 1, maxLength: 2000, pattern: '\\S' } },
              },
            },
          },
        ],
      },
    },
    validationLevel: 'strict',
    validationAction: 'error',
  });
  await db.collection('serviceEvents').createIndex(
    { serviceRecordId: 1, sequence: 1 },
    { name: 'serviceEvents_record_sequence_unique', unique: true },
  );
}

async function ensureServiceRecords(db: Db) {
  const properties = {
    _id: { bsonType: 'objectId' },
    vehicleId: { bsonType: 'objectId' },
    description: { bsonType: 'string', minLength: 1, maxLength: 2000, pattern: '\\S' },
    status: { bsonType: 'string', enum: ['due', 'booked', 'in_service', 'completed'] },
    version: { bsonType: 'int', minimum: 1 },
    createdAt: { bsonType: 'date' },
    updatedAt: { bsonType: 'date' },
  };
  await ensureCollection(db, 'serviceRecords', {
    validator: { $jsonSchema: {
      bsonType: 'object', additionalProperties: false, required: Object.keys(properties),
      properties: {
        ...properties, scheduledAt: { bsonType: 'date' }, completedAt: { bsonType: 'date' },
        completedOdometer: { bsonType: 'long', minimum: 0, maximum: Long.fromNumber(Number.MAX_SAFE_INTEGER) },
        kind: { enum: ['preventive'] }, cycleKey: { bsonType: 'string', minLength: 1, maxLength: 64 }, dueAt: { bsonType: 'date' },
      },
      dependencies: {
        completedAt: ['completedOdometer'], completedOdometer: ['completedAt'],
        kind: ['cycleKey', 'dueAt'], cycleKey: ['kind'], dueAt: ['kind'],
      },
    } },
    validationLevel: 'strict',
    validationAction: 'error',
  });
  await db.collection('serviceRecords').createIndexes([
    { key: { vehicleId: 1, _id: -1 }, name: 'serviceRecords_vehicleId_id' },
    { key: { vehicleId: 1, cycleKey: 1 }, name: cycleIndex, unique: true, partialFilterExpression: { kind: 'preventive' } },
    { key: { vehicleId: 1 }, name: activeIndex, unique: true, partialFilterExpression: activePreventive },
  ]);
}

async function ensureAssignments(db: Db) {
  const properties = {
    _id: { bsonType: 'objectId' },
    serviceRecordId: { bsonType: 'objectId' },
    technicianId: { bsonType: 'objectId' },
    assignedAt: { bsonType: 'date' },
  };
  await ensureCollection(db, 'assignments', {
    validator: { $jsonSchema: { bsonType: 'object', additionalProperties: false, required: Object.keys(properties), properties } },
    validationLevel: 'strict',
    validationAction: 'error',
  });
  await db.collection('assignments').createIndexes([
    { key: { serviceRecordId: 1, technicianId: 1 }, name: 'assignments_record_technician_unique', unique: true },
    { key: { technicianId: 1, serviceRecordId: -1 }, name: 'assignments_technician_record' },
  ]);
}

async function ensureAlertDismissals(db: Db) {
  await ensureCollection(db, 'alertDismissals', {
    validator: { $jsonSchema: {
      bsonType: 'object', additionalProperties: false, required: ['_id', 'actorId', 'dismissedAt'],
      properties: { _id: { bsonType: 'objectId' }, actorId: { bsonType: 'objectId' }, dismissedAt: { bsonType: 'date' } },
    } },
    validationLevel: 'strict',
    validationAction: 'error',
  });
  await db.collection('serviceRecords').createIndex({ dueAt: 1, _id: 1 }, {
    name: overdueIndex, partialFilterExpression: overdueIndexFilter,
  });
}

async function main() {
  const uri = process.env.MONGODB_URI;
  const name = process.env.MONGODB_DATABASE;
  if (!uri?.trim() || !isDatabaseName(name)) {
    console.error('Set MONGODB_URI and an explicit non-system MONGODB_DATABASE (1–63 letters, digits, underscores or hyphens).');
    process.exitCode = 1;
    return;
  }

  let client: MongoClient | undefined;
  let step = 'connection';
  try {
    client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000 });
    await client.connect();
    const db = client.db(name);
    for (const migration of migrations) {
      step = migration.id;
      await migration.apply(db);
      console.log(`Applied ${migration.id} to ${name}`);
    }
  } catch (error) {
    // Do not log connection strings or data-bearing server messages.
    const detail = error instanceof MongoServerError ? `MongoDB code ${error.code}`
      : error instanceof Error ? error.name : 'unknown error';
    console.error(`Migration failed at ${step} (${detail}).`);
    process.exitCode = 1;
  } finally {
    await client?.close();
  }
}

await main();