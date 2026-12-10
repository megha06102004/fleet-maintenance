import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import pg from 'pg';
import { pathToFileURL } from 'node:url';
import { seedPostgresDemo } from './postgres-seed.ts';

export const rehearsalDatabasePattern = /^fleet_demo_[a-f0-9]{32}$/;
export const rehearsalRolePattern = /^fleet_app_[a-f0-9]{8}$/;

export function rollbackPlan() {
  return [
    'Unset FLEET_STORE. Do not set it on the public demo.',
    'Restore MONGODB_URI and MONGODB_DATABASE for the process. Do not drop the live MongoDB service, its Funnel route, or its data.',
    'Drop only the rehearsal database and its fleet_app_<suffix> role. Do not drop any other database.',
  ];
}

export function assertRehearsalAdmin(databaseUrl: string) {
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error('Rehearsal admin URL is invalid.');
  }
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') throw new Error('Rehearsal accepts only PostgreSQL.');
  if (url.hostname !== '127.0.0.1') throw new Error('Rehearsal accepts only 127.0.0.1.');
  if (!url.port || !url.username || !url.password) throw new Error('Rehearsal admin URL is incomplete. Credentials are not printed.');
  return url;
}

function quoteIdent(value: string) {
  if (!value || value.includes('\0')) throw new Error('PostgreSQL identifier is invalid.');
  return `"${value.replaceAll('"', '""')}"`;
}

function withDatabase(adminUrl: string, name: string) {
  const url = assertRehearsalAdmin(adminUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

function withRole(databaseUrl: string, role: string, password: string) {
  const url = new URL(databaseUrl);
  url.username = role;
  url.password = password;
  return url.toString();
}

async function adminQuery(adminUrl: string, sql: string) {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    return await client.query(sql);
  } finally {
    await client.end();
  }
}

export async function createRehearsalDatabase(adminUrl: string) {
  assertRehearsalAdmin(adminUrl);
  const name = `fleet_demo_${randomBytes(16).toString('hex')}`;
  if (!rehearsalDatabasePattern.test(name)) throw new Error('Rehearsal database name is invalid.');
  await adminQuery(adminUrl, `CREATE DATABASE ${quoteIdent(name)}`);
  return { name, databaseUrl: withDatabase(adminUrl, name) };
}

export async function migrateRehearsal(databaseUrl: string) {
  assertRehearsalAdmin(databaseUrl);
  const child = spawn(process.execPath, ['src/db/postgres-migrate.ts'], {
    cwd: new URL('../../', import.meta.url),
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString(); });
  const code = await new Promise<number>((resolve) => child.once('close', (status) => resolve(status ?? 1)));
  if (code !== 0) throw new Error('PostgreSQL rehearsal migration failed.');
  return output.replace(/postgres(?:ql)?:\/\/\S+/gi, 'postgresql://redacted');
}

export class RehearsalRoleCollision extends Error {
  constructor() {
    super('Rehearsal role already exists. The existing role was not changed.');
    this.name = 'RehearsalRoleCollision';
  }
}

async function dropRehearsalDatabase(adminUrl: string, name: string) {
  assertRehearsalAdmin(adminUrl);
  if (!rehearsalDatabasePattern.test(name)) throw new Error('Refusing to drop a database outside the rehearsal name.');
  await adminQuery(adminUrl, `DROP DATABASE IF EXISTS ${quoteIdent(name)} WITH (FORCE)`);
}

export async function createRehearsalRole(databaseUrl: string, role: string, password: string) {
  assertRehearsalAdmin(databaseUrl);
  if (!rehearsalRolePattern.test(role)) throw new Error('Rehearsal role name is invalid.');
  if (password.trim().length < 16 || password.length > 256) throw new Error('Runtime password is invalid.');
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    const existing = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
    if ((existing.rowCount ?? 0) > 0) {
      await client.query('ROLLBACK');
      throw new RehearsalRoleCollision();
    }
    const name = quoteIdent(role);
    await client.query(`CREATE ROLE ${name} LOGIN PASSWORD ${client.escapeLiteral(password)} NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT`);
    await client.query(`GRANT fleet_runtime TO ${name}`);
    const database = await client.query<{ name: string }>('SELECT current_database() AS name');
    const current = database.rows[0]?.name;
    if (!current || current.includes('\0')) throw new Error('PostgreSQL database name is invalid.');
    await client.query(`GRANT CONNECT ON DATABASE ${quoteIdent(current)} TO ${name}`);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (error instanceof RehearsalRoleCollision) throw error;
    const code = typeof error === 'object' && error && 'code' in error ? String(error.code) : '';
    if (code === '42710') throw new RehearsalRoleCollision();
    throw error;
  } finally {
    await client.end();
  }
}

export async function rehearse(adminUrl: string, input: { managerPassword: string; technicianPassword: string; asOf: Date }, role = `fleet_app_${randomBytes(4).toString('hex')}`) {
  const created = await createRehearsalDatabase(adminUrl);
  const rolePassword = randomBytes(24).toString('hex');
  if (!rehearsalRolePattern.test(role)) {
    await dropRehearsalDatabase(adminUrl, created.name).catch(() => undefined);
    throw new Error('Rehearsal role name is invalid.');
  }
  let ownedRole: string | undefined;
  try {
    await migrateRehearsal(created.databaseUrl);
    await migrateRehearsal(created.databaseUrl);
    await createRehearsalRole(created.databaseUrl, role, rolePassword);
    ownedRole = role;
    const seeded = await seedPostgresDemo(created.databaseUrl, input);
    return {
      name: created.name,
      role,
      databaseUrl: created.databaseUrl,
      runtimeUrl: withRole(created.databaseUrl, role, rolePassword),
      seeded,
      rollback: rollbackPlan(),
    };
  } catch (error) {
    await dropRehearsalDatabase(adminUrl, created.name).catch(() => undefined);
    if (ownedRole) await dropRehearsal(adminUrl, created.name, ownedRole).catch(() => undefined);
    throw error;
  }
}

export async function dropRehearsal(adminUrl: string, name: string, role: string) {
  assertRehearsalAdmin(adminUrl);
  if (!rehearsalDatabasePattern.test(name)) throw new Error('Refusing to drop a database outside the rehearsal name.');
  if (!rehearsalRolePattern.test(role)) throw new Error('Refusing to drop a role outside the rehearsal name.');
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if ((exists.rowCount ?? 0) > 0) {
      await client.query(`DROP DATABASE ${quoteIdent(name)} WITH (FORCE)`);
    }
    const roleExists = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
    if ((roleExists.rowCount ?? 0) > 0) {
      await client.query(`REVOKE fleet_runtime FROM ${quoteIdent(role)}`).catch(() => undefined);
      await client.query(`DROP ROLE ${quoteIdent(role)}`);
    }
  } finally {
    await client.end();
  }
}

function redact(text: string) {
  return text
    .replace(/postgres(?:ql)?:\/\/\S+/gi, 'postgresql://redacted')
    .replace(/password[=:][^\s]+/gi, 'password=redacted');
}

async function main() {
  const adminUrl = process.env.DATABASE_URL;
  const managerPassword = process.env.FLEET_DEMO_MANAGER_PASSWORD;
  const technicianPassword = process.env.FLEET_DEMO_TECHNICIAN_PASSWORD;
  const drop = process.argv.includes('--drop');
  if (!adminUrl?.trim() || managerPassword === undefined || technicianPassword === undefined) {
    console.error('Set DATABASE_URL and two distinct demo passwords. Neither value is printed.');
    process.exitCode = 1;
    return;
  }
  let created: Awaited<ReturnType<typeof rehearse>> | undefined;
  try {
    assertRehearsalAdmin(adminUrl);
    created = await rehearse(adminUrl, { managerPassword, technicianPassword, asOf: new Date() });
    console.log(`Created rehearsal database ${created.name}.`);
    console.log('Applied Prisma migrations twice.');
    console.log(`Ensured login role ${created.role} with the fleet_runtime grants.`);
    console.log(`Seeded synthetic demo identities (${created.seeded.inserted} inserted, ${created.seeded.preserved} preserved).`);
    console.log('Rollback:');
    for (const step of created.rollback) console.log(`- ${step}`);
    if (drop) {
      await dropRehearsal(adminUrl, created.name, created.role);
      console.log(`Dropped rehearsal database ${created.name} and role ${created.role}.`);
      created = undefined;
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'unknown error';
    console.error(redact(detail));
    process.exitCode = 1;
    if (created && adminUrl) {
      await dropRehearsal(adminUrl, created.name, created.role).catch(() => undefined);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
