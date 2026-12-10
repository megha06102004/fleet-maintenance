import { MongoClient } from 'mongodb';
import type { Db } from 'mongodb';
import { isDatabaseName } from '../db/target.ts';
import { configuredOverduePolicy } from '../alerts/policy.ts';
import type { OverduePolicy } from '../alerts/policy.ts';
import type { AccountStore } from './accounts.ts';
import type { InsightStore } from '../insights/store.ts';
import type { FleetStore } from '../vehicles/store.ts';
import type { WorkStore } from '../services/work.ts';

export interface AuthDependencies {
  db: Db;
  origin: string;
  secure: boolean;
  overdue?: OverduePolicy;
  accounts?: AccountStore;
  fleet?: FleetStore;
  work?: WorkStore;
  insights?: InsightStore;
  probe?: (signal: AbortSignal) => Promise<boolean>;
}

export function createAuthRuntime(env = process.env) {
  const { APP_ORIGIN: origin, MONGODB_URI: uri, MONGODB_DATABASE: name } = env;
  if (origin === undefined && uri === undefined && name === undefined) return undefined;
  if (!origin || !uri || uri !== uri.trim() || !isDatabaseName(name)) {
    throw new Error('Set APP_ORIGIN, MONGODB_URI and an explicit non-system MONGODB_DATABASE together.');
  }

  const overdue = configuredOverduePolicy(env.OVERDUE_GRACE_DAYS);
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

  let client: MongoClient;
  try {
    client = new MongoClient(uri, {
      serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000, socketTimeoutMS: 10000, maxPoolSize: 10,
      readPreference: 'primary', writeConcern: { w: 'majority' },
    });
  } catch {
    throw new Error('MONGODB_URI is not a valid MongoDB connection string.');
  }
  // The driver opens the pool on demand. Liveness never waits for MongoDB.
  const deps: AuthDependencies = { db: client.db(name), origin, secure, overdue };
  return { deps, close: () => client.close() };
}