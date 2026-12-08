import { MongoClient, MongoServerError } from 'mongodb';
import { isDatabaseName } from './target.ts';
import { ensureRuntimeRole, runtimeRoleName } from './runtime-role.ts';

async function main() {
  const uri = process.env.MONGODB_URI;
  const name = process.env.MONGODB_DATABASE;
  if (!uri?.trim() || !isDatabaseName(name)) {
    console.error('Set MONGODB_URI and an explicit non-system MONGODB_DATABASE (1–63 letters, digits, underscores or hyphens).');
    process.exitCode = 1;
    return;
  }

  let client: MongoClient | undefined;
  try {
    client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000 });
    await client.connect();
    await ensureRuntimeRole(client.db(name));
    console.log(`Ensured ${runtimeRoleName} on ${name}`);
  } catch (error) {
    const detail = error instanceof MongoServerError ? `MongoDB code ${error.code}`
      : error instanceof Error ? error.name : 'unknown error';
    console.error(`Role provisioning failed (${detail}).`);
    process.exitCode = 1;
  } finally {
    await client?.close();
  }
}

await main();
