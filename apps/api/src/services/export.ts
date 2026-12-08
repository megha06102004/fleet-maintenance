import { once } from 'node:events';
import type { Response } from 'express';
import type { Db, ObjectId } from 'mongodb';
import type { ServiceRecordDocument } from './records.ts';

const batchSize = 50;
const exportTimeoutMs = 120_000;
const columns = 'serviceRecordId,vehicleId,registration,description,status,createdAt,updatedAt,scheduledAt,completedAt,dueAt\r\n';
const unsafePrefix = /^[\s\p{Cc}\p{Cf}]*[=+\-@＝＋－＠\t\r\n]/u;

type ExportRow = Pick<ServiceRecordDocument, 'vehicleId' | 'description' | 'status' | 'createdAt' | 'updatedAt' | 'scheduledAt' | 'completedAt' | 'dueAt'> & {
  _id: ObjectId;
  registration?: string;
};

function textCell(value: string) {
  const safe = unsafePrefix.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

function csvRow(row: ExportRow) {
  return [
    row._id.toHexString(), row.vehicleId.toHexString(), textCell(row.registration ?? ''), textCell(row.description),
    row.status, row.createdAt.toISOString(), row.updatedAt.toISOString(), row.scheduledAt?.toISOString() ?? '',
    row.completedAt?.toISOString() ?? '', row.dueAt?.toISOString() ?? '',
  ].join(',') + '\r\n';
}

export async function streamServiceHistory(db: Db, response: Response) {
  const stopped = new AbortController();
  const stop = () => stopped.abort();
  response.once('close', stop);
  response.once('error', stop);
  const timer = setTimeout(stop, exportTimeoutMs).unref();
  try {
    if (response.destroyed) return;
    const cursor = db.collection('serviceRecords').aggregate<ExportRow>([
      { $sort: { _id: 1 } },
      { $project: { vehicleId: 1, description: 1, status: 1, createdAt: 1, updatedAt: 1, scheduledAt: 1, completedAt: 1, dueAt: 1 } },
      { $lookup: {
        from: 'vehicles', localField: 'vehicleId', foreignField: '_id', as: 'vehicle',
        pipeline: [{ $project: { _id: 0, registrationNormalized: 1 } }],
      } },
      { $set: { registration: { $first: '$vehicle.registrationNormalized' } } },
      { $unset: 'vehicle' },
    ], { hint: '_id_', batchSize, maxTimeMS: 30_000 });
    try {
      // Leave headers untouched until the initial database read and serialization succeed.
      const first = await cursor.next();
      const line = first ? csvRow(first) : null;
      stopped.signal.throwIfAborted();
      response.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="service-history.csv"' });
      if (!response.write(columns)) await once(response, 'drain', { signal: stopped.signal });
      let nextLine = line;
      while (nextLine !== null) {
        stopped.signal.throwIfAborted();
        if (!response.write(nextLine)) await once(response, 'drain', { signal: stopped.signal });
        stopped.signal.throwIfAborted();
        const row = await cursor.next();
        nextLine = row ? csvRow(row) : null;
      }
    } finally {
      // Don't race close() against an in-flight next(); the runtime bounds network waits.
      await cursor.close();
    }
    stopped.signal.throwIfAborted();
    response.end();
  } catch (error) {
    if (response.destroyed) return;
    if (response.headersSent) response.destroy();
    else throw error;
  } finally {
    clearTimeout(timer);
    response.off('close', stop);
    response.off('error', stop);
  }
}
