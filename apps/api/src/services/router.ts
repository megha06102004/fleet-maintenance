import express from 'express';
import type { ErrorRequestHandler, Request, Response } from 'express';
import { ObjectId } from 'mongodb';
import { requireSameOrigin } from '../auth/csrf.ts';
import { authenticatedPrincipal, withPrincipal } from '../auth/guard.ts';
import { problem } from '../auth/problem.ts';
import type { AuthDependencies } from '../auth/runtime.ts';
import { allows, serviceScope } from '../authz/policy.ts';
import { jsonInputError, parseJson, requireJson } from '../http-json.ts';
import { createServiceRecord, historyOptions, parseServiceRecordId } from './model.ts';
import { createManualServiceRecord, listVehicleServiceRecords, publicServiceRecord, readServiceRecord } from './records.ts';

function serviceErrors(
  invalidBody: 'INVALID_SERVICE' | 'INVALID_SERVICE_QUERY',
  invalidPath: 'INVALID_SERVICE_ID' | 'INVALID_VEHICLE_ID',
): ErrorRequestHandler {
  return (error: unknown, _request, response, next) => {
    if (response.headersSent) return next(error);
    response.set('Cache-Control', 'no-store');
    const jsonError = jsonInputError(error);
    if (jsonError) return problem(response, jsonError === 'INVALID_JSON' ? invalidBody : jsonError);
    if (error instanceof URIError) return problem(response, invalidPath);
    problem(response, 'INTERNAL_ERROR');
  };
}

export function createServiceRecordsRouter(deps?: AuthDependencies) {
  const router = express.Router({ caseSensitive: true });
  const write = [withPrincipal(deps, (principal, _req, res, next) => {
    if (!allows(principal, 'service:create')) return problem(res, 'FORBIDDEN');
    next();
  }), requireSameOrigin(deps?.origin ?? '')];
  router.post('/', ...write, requireJson, parseJson, async (request: Request, response: Response) => {
    const input = createServiceRecord.safeParse(request.body);
    if (!input.success) return problem(response, 'INVALID_SERVICE');
    if (!deps) throw new Error('Service storage is unavailable');
    const recordId = new ObjectId();
    const at = new Date();
    const result = await createManualServiceRecord(deps.db, {
      recordId,
      vehicleId: new ObjectId(input.data.vehicleId),
      description: input.data.description,
      actorId: authenticatedPrincipal(response).id,
      at,
    });
    if (result?.kind !== 'created') return problem(response, 'VEHICLE_NOT_FOUND');
    response.location(`/api/v1/service-records/${recordId.toHexString()}`).status(201).json(publicServiceRecord(result.record));
  });
  router.get('/:id', withPrincipal(deps, async (principal, request, response) => {
    if (serviceScope(principal, 'service:read').kind !== 'all') return problem(response, 'FORBIDDEN');
    if (!deps) throw new Error('Service storage is unavailable');
    const id = parseServiceRecordId(request.params.id);
    if (!id) return problem(response, 'INVALID_SERVICE_ID');
    const row = await readServiceRecord(deps.db, id);
    if (!row) return problem(response, 'SERVICE_NOT_FOUND');
    response.json(publicServiceRecord(row));
  }));
  router.use(serviceErrors('INVALID_SERVICE', 'INVALID_SERVICE_ID'));
  return router;
}

export function createVehicleHistoryRouter(deps?: AuthDependencies) {
  const router = express.Router({ caseSensitive: true });
  router.get('/:vehicleId/service-records', withPrincipal(deps, async (principal, request, response) => {
    if (serviceScope(principal, 'service:read').kind !== 'all') return problem(response, 'FORBIDDEN');
    const vehicleId = parseServiceRecordId(request.params.vehicleId);
    if (!vehicleId) return problem(response, 'INVALID_VEHICLE_ID');
    const options = historyOptions(request.url);
    if (!options) return problem(response, 'INVALID_SERVICE_QUERY');
    if (!deps) throw new Error('Service storage is unavailable');
    const rows = await listVehicleServiceRecords(deps.db, vehicleId, options);
    if (!rows) return problem(response, 'VEHICLE_NOT_FOUND');
    const page = rows.slice(0, options.limit).map(publicServiceRecord);
    response.json({ items: page, nextCursor: rows.length > options.limit ? page.at(-1)?.id ?? null : null });
  }));
  router.use(serviceErrors('INVALID_SERVICE_QUERY', 'INVALID_VEHICLE_ID'));
  return router;
}
