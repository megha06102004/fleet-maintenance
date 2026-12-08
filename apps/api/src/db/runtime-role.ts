import type { Db } from 'mongodb';
import { isDatabaseName } from './target.ts';

export const runtimeRoleName = 'fleetRuntime';

const grants = [
  ['users', ['find']],
  ['sessions', ['find', 'insert', 'remove']],
  ['vehicles', ['find', 'insert', 'update']],
  ['odometerReadings', ['find', 'insert']],
  ['serviceEvents', ['find', 'insert']],
  ['serviceRecords', ['find', 'insert', 'update']],
  ['assignments', ['find', 'insert', 'remove']],
  ['alertDismissals', ['find', 'insert']],
] as const;

export function runtimeRoleDefinition(database: string) {
  if (!isDatabaseName(database)) throw new TypeError('Database name is invalid');
  return {
    role: runtimeRoleName,
    roles: [] as const,
    privileges: grants.map(([collection, actions]) => ({
      resource: { db: database, collection },
      actions: [...actions],
    })),
  };
}

export async function ensureRuntimeRole(db: Db) {
  const { privileges } = runtimeRoleDefinition(db.databaseName);
  const info = await db.command({ rolesInfo: runtimeRoleName, showPrivileges: true });
  const exists = Array.isArray(info.roles) && info.roles.length > 0;
  await db.command(exists
    ? { updateRole: runtimeRoleName, privileges, roles: [] }
    : { createRole: runtimeRoleName, privileges, roles: [] });
}
