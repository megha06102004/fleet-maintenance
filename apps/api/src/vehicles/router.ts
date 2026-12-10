import express from 'express';
import type { ErrorRequestHandler, Request, RequestHandler, Response } from 'express';
import type { ObjectId, WithId } from 'mongodb';
import { requireSameOrigin } from '../auth/csrf.ts';
import { withPrincipal } from '../auth/guard.ts';
import { problem } from '../auth/problem.ts';
import type { AuthDependencies } from '../auth/runtime.ts';
import { allows } from '../authz/policy.ts';
import { jsonInputError, parseJson, requireJson } from '../http-json.ts';
import { authenticatedPrincipal } from '../auth/guard.ts';
import { createVehicle, listOptions, newVehicle, parseVehicleId, publicVehicle, updateVehicle, vehicleFields } from './model.ts';
import { importOdometerRows, readOdometerCsv } from './odometer-import.ts';
import { isRegistrationConflict, mongoFleet } from './store.ts';
import type { VehicleDocument } from './model.ts';

export function createVehiclesRouter(deps?: AuthDependencies) {
  const router = express.Router({ caseSensitive: true });
  const gate = (action: 'vehicle:read' | 'vehicle:manage') => withPrincipal(deps, (principal, _req, res, next) => {
    if (!allows(principal, action)) return problem(res, 'FORBIDDEN');
    next();
  });
  const read = gate('vehicle:read');
  // With no runtime, the principal guard returns 503 before this middleware runs.
  const write = [gate('vehicle:manage'), requireSameOrigin(deps?.origin ?? '')];
  const json = [requireJson, parseJson];
  const fleet = () => {
    if (!deps) throw new Error('Vehicle storage is unavailable');
    return deps.fleet ?? mongoFleet(deps.db);
  };

  router.get('/', read, async (request, response) => {
    const options = listOptions(request.url);
    if (!options) return problem(response, 'INVALID_QUERY');
    const { after, includeArchived, limit } = options;
    const rows = await fleet().listVehicles({ after, includeArchived, limit });
    const items = rows.slice(0, limit).map(publicVehicle);
    response.json({ items, nextCursor: rows.length > limit ? items.at(-1)?.id ?? null : null });
  });

  router.post('/', ...write, ...json, async (request: Request, response: Response) => {
    const input = createVehicle.safeParse(request.body);
    if (!input.success) return problem(response, 'INVALID_VEHICLE');
    if (!deps) throw new Error('Vehicle storage is unavailable');
    const document = newVehicle(input.data);
    const created = await fleet().createVehicle(document, authenticatedPrincipal(response).id);
    response.location(`/api/v1/vehicles/${created._id.toHexString()}`).status(201).json(publicVehicle(created));
  });

  router.post('/odometer-import', ...write, async (request, response) => {
    const file = await readOdometerCsv(request);
    if ('code' in file) {
      if (!request.readableEnded) response.set('Connection', 'close');
      return problem(response, file.code);
    }
    if (!deps) throw new Error('Vehicle storage is unavailable');
    response.json(await importOdometerRows(deps.db, authenticatedPrincipal(response).id, file.records, (input) => fleet().applyOdometer(input)));
  });

  function byId(run: (id: ObjectId) => Promise<WithId<VehicleDocument> | null>): RequestHandler {
    return async (request, response) => {
      const id = parseVehicleId(request.params.id);
      if (!id) return problem(response, 'INVALID_VEHICLE_ID');
      respondVehicle(response, await run(id));
    };
  }

  router.get('/:id', read, byId((id) => fleet().findVehicle(id)));
  router.patch('/:id', ...write, ...json, async (request: Request, response: Response) => {
    const id = parseVehicleId(request.params.id);
    if (!id) return problem(response, 'INVALID_VEHICLE_ID');
    const input = updateVehicle.safeParse(request.body);
    if (!input.success) return problem(response, 'INVALID_VEHICLE');
    if (input.data.odometer === undefined) {
      respondVehicle(response, await fleet().updateFields(id, vehicleFields(input.data)));
      return;
    }
    if (!deps) throw new Error('Vehicle storage is unavailable');
    const { odometer, ...metadata } = input.data;
    const result = await fleet().applyOdometer({
      vehicleId: id, actorId: authenticatedPrincipal(response).id, reading: odometer, metadata: vehicleFields(metadata),
    });
    if (result.kind === 'missing') return problem(response, 'VEHICLE_NOT_FOUND');
    if (result.kind === 'lower') return problem(response, 'ODOMETER_REGRESSION');
    if (result.kind === 'increased' || result.kind === 'equal') respondVehicle(response, result.vehicle);
  });

  function setArchiveState(archive: boolean) {
    return byId((id) => fleet().setArchive(id, archive));
  }

  router.post('/:id/archive', ...write, setArchiveState(true));
  router.post('/:id/restore', ...write, setArchiveState(false));
  const errors: ErrorRequestHandler = (error: unknown, _request, response, next) => {
    if (response.headersSent) return next(error);
    response.set('Cache-Control', 'no-store');
    const jsonError = jsonInputError(error);
    if (jsonError) return problem(response, jsonError === 'INVALID_JSON' ? 'INVALID_VEHICLE' : jsonError);
    if (error instanceof URIError) return problem(response, 'INVALID_VEHICLE_ID');
    if (isRegistrationConflict(error)) return problem(response, 'REGISTRATION_CONFLICT');
    problem(response, 'INTERNAL_ERROR');
  };
  router.use(errors);
  return router;
}

function respondVehicle(response: Response, row: WithId<VehicleDocument> | null) {
  if (!row) return problem(response, 'VEHICLE_NOT_FOUND');
  response.json(publicVehicle(row));
}
