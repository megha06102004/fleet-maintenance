import pg from 'pg';
import { pathToFileURL } from 'node:url';

export const postgresRuntimeRole = 'fleet_app';

function quoteIdent(value: string) {
  if (!value || value.includes('\0')) throw new Error('PostgreSQL identifier is invalid.');
  return `"${value.replaceAll('"', '""')}"`;
}

export async function ensurePostgresRuntimeRole(databaseUrl: string, password: string, role = postgresRuntimeRole) {
  if (password.trim().length < 16 || password.length > 256) throw new Error('Runtime password is invalid.');
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const name = quoteIdent(role);
    const existing = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
    if (existing.rowCount === 0) {
      await client.query(`CREATE ROLE ${name} LOGIN PASSWORD ${client.escapeLiteral(password)} NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT`);
    } else {
      await client.query(`ALTER ROLE ${name} LOGIN PASSWORD ${client.escapeLiteral(password)} NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT`);
    }
    await client.query(`GRANT fleet_runtime TO ${name}`);
    const database = await client.query<{ name: string }>('SELECT current_database() AS name');
    const current = database.rows[0]?.name;
    if (!current || current.includes('\0')) throw new Error('PostgreSQL database name is invalid.');
    await client.query(`GRANT CONNECT ON DATABASE ${quoteIdent(current)} TO ${name}`);
  } finally {
    await client.end();
  }
}

async function main() {
  const url = process.env.DATABASE_URL;
  const password = process.env.FLEET_RUNTIME_PASSWORD;
  if (!url?.trim() || password === undefined) {
    console.error('Set DATABASE_URL and FLEET_RUNTIME_PASSWORD. The password is not printed.');
    process.exitCode = 1;
    return;
  }
  try {
    await ensurePostgresRuntimeRole(url, password);
    console.log(`Ensured ${postgresRuntimeRole} with the fleet_runtime grants.`);
  } catch (error) {
    const detail = error instanceof Error ? error.name : 'unknown error';
    console.error(`PostgreSQL role provisioning failed (${detail}).`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
