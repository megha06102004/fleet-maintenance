import type { Db } from 'mongodb';
import { createPostgresAccounts } from '../auth/postgres.ts';
import { createPostgresInsights } from '../insights/postgres.ts';
import { createPostgresWork } from '../services/postgres.ts';
import { createPostgresFleet } from '../vehicles/postgres.ts';
import { configuredOverduePolicy } from '../alerts/policy.ts';
import type { AuthDependencies } from '../auth/runtime.ts';

const pageSize = 50;
const pollMs = 30_000;

function requireExplicit(env: NodeJS.ProcessEnv) {
  if (env.FLEET_STORE !== 'postgresql') {
    throw new Error('Set FLEET_STORE=postgresql to select PostgreSQL. The MongoDB runtime remains the default.');
  }
  const origin = env.APP_ORIGIN;
  const databaseUrl = env.DATABASE_URL;
  if (!origin || !databaseUrl?.trim()) {
    throw new Error('Set FLEET_STORE=postgresql with APP_ORIGIN and DATABASE_URL. Do not set this flag for the MongoDB demo.');
  }
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw new Error('APP_ORIGIN must be a canonical origin.');
  }
  const secure = url.protocol === 'https:';
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.origin !== origin || (!secure && !local)) {
    throw new Error('APP_ORIGIN must be an exact HTTPS origin or a canonical loopback HTTP origin.');
  }
  return { origin, secure, databaseUrl };
}

export function createPostgresRuntime(env: NodeJS.ProcessEnv = process.env) {
  const { origin, secure, databaseUrl } = requireExplicit(env);
  const accounts = createPostgresAccounts(databaseUrl);
  const fleet = createPostgresFleet(databaseUrl);
  const work = createPostgresWork(databaseUrl);
  const insights = createPostgresInsights(databaseUrl);
  const db = new Proxy({} as Db, {
    get() {
      throw new Error('MongoDB is not selected.');
    },
  });
  const deps: AuthDependencies = {
    db,
    origin,
    secure,
    overdue: configuredOverduePolicy(env.OVERDUE_GRACE_DAYS),
    accounts,
    fleet,
    work,
    insights,
    probe: async (signal) => {
      if (signal.aborted) return false;
      try {
        const found = await fleet.listVehicles({ includeArchived: true, limit: 1 });
        return !signal.aborted && Array.isArray(found);
      } catch {
        return false;
      }
    },
  };
  let after: import('mongodb').ObjectId | undefined;
  let timer: NodeJS.Timeout | undefined;
  const startDueCatchUp = () => {
    const stop = new AbortController();
    const tick = async () => {
      try {
        const rows = await fleet.listVehicles({ after, includeArchived: false, limit: pageSize });
        let failed = 0;
        for (const vehicle of rows.slice(0, pageSize)) {
          if (stop.signal.aborted) break;
          try {
            await work.reconcileDue(vehicle._id);
          } catch {
            failed += 1;
          }
        }
        after = rows.length > pageSize ? rows[pageSize - 1]?._id : undefined;
        if (failed && !stop.signal.aborted) console.error(`Due catch-up failed for ${failed} vehicle(s); will revisit next sweep.`);
      } catch {
        if (!stop.signal.aborted) console.error('Due catch-up page failed; will retry next tick.');
      } finally {
        if (!stop.signal.aborted) timer = setTimeout(() => { running = tick(); }, pollMs).unref();
      }
    };
    let running = tick();
    return async () => {
      stop.abort();
      clearTimeout(timer);
      await running;
    };
  };
  return {
    deps,
    startDueCatchUp,
    close: async () => {
      await Promise.all([accounts.close(), fleet.close(), work.close(), insights.close()]);
    },
  };
}
