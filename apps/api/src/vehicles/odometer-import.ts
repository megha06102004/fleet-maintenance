import type { Request } from 'express';
import type { Db, ObjectId } from 'mongodb';
import { registration } from './model.ts';
import { applyOdometerPatch } from './odometer.ts';
import type { OdometerPatch } from './odometer.ts';

const byteLimit = 64 * 1024;
const rowLimit = 250;
const mediaType = /^text\/csv(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;
const odometerCell = /^(?:0|[1-9][0-9]*)$/;

type FileError = 'INVALID_ODOMETER_CSV' | 'ODOMETER_CSV_TOO_LARGE' | 'UNSUPPORTED_CSV_MEDIA_TYPE';
type RowError = 'INVALID_ODOMETER_ROW' | 'VEHICLE_NOT_FOUND' | 'ODOMETER_REGRESSION' | 'ODOMETER_WRITE_FAILED';
type RowResult = { row: number } & ({ status: 'updated' | 'unchanged' } | { status: 'rejected'; code: RowError });

export async function readOdometerCsv(request: Request): Promise<{ code: FileError } | { records: string[][] }> {
  const encoding = request.get('Content-Encoding')?.trim().toLowerCase();
  if (!mediaType.test(request.get('Content-Type')?.trim() ?? '') || (encoding !== undefined && encoding !== 'identity')) {
    return { code: 'UNSUPPORTED_CSV_MEDIA_TYPE' };
  }
  if (Number(request.get('Content-Length')) > byteLimit) return { code: 'ODOMETER_CSV_TOO_LARGE' };

  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    // An early return must leave the socket open long enough to send the problem response.
    for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
      bytes += chunk.length;
      if (bytes > byteLimit) return { code: 'ODOMETER_CSV_TOO_LARGE' };
      chunks.push(chunk);
    }
  } catch {
    return { code: 'INVALID_ODOMETER_CSV' };
  }
  let text: string;
  try {
    // Fatal decoding rejects invalid UTF-8 and consumes a single leading BOM.
    text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes));
  } catch {
    return { code: 'INVALID_ODOMETER_CSV' };
  }
  return preflight(text);
}

function preflight(text: string): { code: FileError } | { records: string[][] } {
  const records: string[][] = [];
  let cells: string[] = [];
  let cell = '';
  let state: 'start' | 'unquoted' | 'quoted' | 'closed' = 'start';
  const finishCell = () => {
    cells.push(cell);
    cell = '';
  };
  const finishRecord = () => {
    finishCell();
    records.push(cells);
    cells = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (state === 'quoted') {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        state = 'closed';
      } else {
        cell += ch;
      }
    } else if (ch === ',') {
      finishCell();
      state = 'start';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[++i] !== '\n') return { code: 'INVALID_ODOMETER_CSV' };
      finishRecord();
      state = 'start';
      if (records.length > rowLimit + 1) return { code: 'ODOMETER_CSV_TOO_LARGE' };
    } else if (ch === '"' && state === 'start') {
      state = 'quoted';
    } else if (ch === '"' || state === 'closed') {
      return { code: 'INVALID_ODOMETER_CSV' };
    } else {
      cell += ch;
      state = 'unquoted';
    }
  }
  if (state === 'quoted') return { code: 'INVALID_ODOMETER_CSV' };
  if (state !== 'start' || cells.length) finishRecord();
  const [header, ...data] = records;
  if (data.length > rowLimit) return { code: 'ODOMETER_CSV_TOO_LARGE' };
  if (header?.length !== 2 || header[0] !== 'registration' || header[1] !== 'odometer' || !data.length) {
    return { code: 'INVALID_ODOMETER_CSV' };
  }
  return { records: data };
}

async function importRow(
  actorId: ObjectId,
  row: number,
  cells: string[],
  apply: (input: Parameters<typeof applyOdometerPatch>[1]) => Promise<OdometerPatch>,
): Promise<RowResult> {
  const [identifier, odometer] = cells;
  const normalized = registration.safeParse(identifier);
  const value = odometer?.trim() ?? '';
  const reading = Number(value);
  if (cells.length !== 2 || !normalized.success || !odometerCell.test(value) || !Number.isSafeInteger(reading)) {
    return { row, status: 'rejected', code: 'INVALID_ODOMETER_ROW' };
  }
  try {
    const result = await apply({ registrationNormalized: normalized.data, actorId, reading, metadata: {} });
    if (result.kind === 'missing') return { row, status: 'rejected', code: 'VEHICLE_NOT_FOUND' };
    if (result.kind === 'lower') return { row, status: 'rejected', code: 'ODOMETER_REGRESSION' };
    return { row, status: result.kind === 'increased' ? 'updated' : 'unchanged' };
  } catch {
    // A failed commit acknowledgement can be ambiguous; do not claim a definite rollback here.
    return { row, status: 'rejected', code: 'ODOMETER_WRITE_FAILED' };
  }
}

export async function importOdometerRows(
  db: Db,
  actorId: ObjectId,
  records: string[][],
  apply: (input: Parameters<typeof applyOdometerPatch>[1]) => Promise<OdometerPatch> = (input) => applyOdometerPatch(db, input),
) {
  const rows: RowResult[] = [];
  const totals = { updated: 0, unchanged: 0, rejected: 0 };
  for (const [index, cells] of records.entries()) {
    const result = await importRow(actorId, index + 2, cells, apply);
    rows.push(result);
    totals[result.status]++;
  }
  return { rows, ...totals };
}
