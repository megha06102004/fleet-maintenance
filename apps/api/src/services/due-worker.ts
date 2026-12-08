import { MongoNetworkError, MongoServerSelectionError } from 'mongodb';
import type { Db, ObjectId } from 'mongodb';
import type { VehicleDocument } from '../vehicles/model.ts';
import { reconcileDueVehicle } from './due.ts';

const pageSize = 50;
const pollMs = 30_000;

export async function reconcileDueBatch(db: Db, { after, limit = pageSize, signal }: {
  after?: ObjectId; limit?: number; signal?: AbortSignal;
} = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > pageSize) throw new RangeError('Invalid due page size');
  const rows = await db.collection<VehicleDocument>('vehicles').find({
    archivedAt: null, ...(after ? { _id: { $gt: after } } : {}),
  }, { projection: { _id: 1 }, hint: 'vehicles_archivedAt_id' }).sort({ _id: 1 }).limit(limit + 1).toArray();
  let failed = 0;
  for (const { _id } of rows.slice(0, limit)) {
    if (signal?.aborted) break;
    try {
      await reconcileDueVehicle(db, _id);
    } catch (error) {
      // Retry a disconnected page on the next tick. A bad row must not block higher IDs.
      if (error instanceof MongoNetworkError || error instanceof MongoServerSelectionError) throw error;
      failed++;
    }
  }
  return { after: rows.length > limit ? rows[limit - 1]?._id : undefined, failed };
}

export function startDueCatchUp(db: Db) {
  let after: ObjectId | undefined;
  let timer: NodeJS.Timeout | undefined;
  const stop = new AbortController();
  const tick = async () => {
    try {
      const result = await reconcileDueBatch(db, { after, signal: stop.signal });
      after = result.after;
      if (result.failed && !stop.signal.aborted) console.error(`Due catch-up failed for ${result.failed} vehicle(s); will revisit next sweep.`);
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
}
