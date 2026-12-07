import { MongoClient, MongoServerError } from 'mongodb';
import type { CreateCollectionOptions, Db } from 'mongodb';

const migrations = [
  { id: '001-users', apply: ensureUsers },
];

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

  try {
    await db.createCollection('users', validation);
  } catch (error) {
    if (!(error instanceof MongoServerError) || error.code !== 48) throw error; // NamespaceExists
    await db.command({ collMod: 'users', ...validation });
  }

  await db.collection('users').createIndex({ emailNormalized: 1 }, {
    name: 'users_emailNormalized_unique',
    unique: true,
  });
}

async function main() {
  const uri = process.env.MONGODB_URI;
  const name = process.env.MONGODB_DATABASE;
  if (!uri?.trim() || !name || !/^[a-zA-Z0-9_-]{1,63}$/.test(name) || /^(admin|local|config)$/i.test(name)) {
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