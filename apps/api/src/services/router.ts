import express from 'express';
import type { ErrorRequestHandler, Request, Response } from 'express';
import { ObjectId } from 'mongodb';
import { requireSameOrigin } from '../auth/csrf.ts';
import { authenticatedPrincipal, withPrincipal } from '../auth/guard.ts';
import { problem } from '../auth/problem.ts';
import type { AuthDependencies } from '../auth/runtime.ts';
import { allows, serviceScope } from '../authz/policy.ts';
import { jsonInputError, parseJson, requireJson } from '../http-json.ts';
import { mongoWork } from './work.ts';
import { mongoInsights } from '../insights/store.ts';
import { publicAssignment } from './assignments.ts';
import { bookingInput, completionInput, createServiceRecord, editServiceDescription, historyOptions, parseServiceRecordId, serviceListOptions } from './model.ts';
import { publicServiceRecord } from './records.ts';
import { noteInput, parseNoteJson, timelineOptions } from './timeline-input.ts';

function serviceErrors(
  invalidBody: 'INVALID_SERVICE' | 'INVALID_SERVICE_QUERY' | 'INVALID_BOOKING' | 'INVALID_COMPLETION',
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
  const work = () => {
    if (!deps) throw new Error('Service storage is unavailable');
    return deps.work ?? mongoWork(deps.db);
  };
  const insights = () => {
    if (!deps) throw new Error('Service storage is unavailable');
    return deps.insights ?? mongoInsights(deps.db);
  };
  async function labeledRecords(rows: Parameters<typeof publicServiceRecord>[0][]) {
    if (rows.length === 0) return [];
    const vehicleIds = new Map(rows.map((row) => [row.vehicleId.toHexString(), row.vehicleId]));
    const registrations = await work().vehicleRegistrations([...vehicleIds.values()]);
    return rows.map((row) => {
      const registration = registrations.get(row.vehicleId.toHexString());
      return { ...publicServiceRecord(row), ...(registration ? { vehicleRegistration: registration } : {}) };
    });
  }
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
    const result = await work().createManualRecord({
      recordId,
      vehicleId: new ObjectId(input.data.vehicleId),
      description: input.data.description,
      actorId: authenticatedPrincipal(response).id,
      at,
    });
    if (result?.kind !== 'created') return problem(response, 'VEHICLE_NOT_FOUND');
    response.location(`/api/v1/service-records/${recordId.toHexString()}`).status(201).json(publicServiceRecord(result.record));
  });
  router.get('/', withPrincipal(deps, async (principal, request, response) => {
    const scope = serviceScope(principal, 'service:read');
    if (scope.kind === 'denied') return problem(response, 'FORBIDDEN');
    const list = serviceListOptions(request.url);
    if (!list) return problem(response, 'INVALID_SERVICE_QUERY');
    if (!deps) throw new Error('Service storage is unavailable');
    if (list.mode === 'search') {
      const { items, total } = await insights().search(scope, list.options);
      response.json({ items: await labeledRecords(items), total, page: list.options.page, limit: list.options.limit });
      return;
    }
    const { options } = list;
    const rows = await work().listScoped(scope, options);
    const items = await labeledRecords(rows.slice(0, options.limit));
    response.json({ items, nextCursor: rows.length > options.limit ? items.at(-1)?.id ?? null : null });
  }));
  router.get('/:id/assignments', withPrincipal(deps, async (principal, request, response) => {
    if (!allows(principal, 'assignment:manage')) return problem(response, 'FORBIDDEN');
    const id = parseServiceRecordId(request.params.id);
    if (!id) return problem(response, 'INVALID_SERVICE_ID');
    const options = historyOptions(request.url);
    if (!options) return problem(response, 'INVALID_SERVICE_QUERY');
    if (!deps) throw new Error('Service storage is unavailable');
    const rows = await work().listAssignments(id, options);
    if (!rows) return problem(response, 'SERVICE_NOT_FOUND');
    const items = rows.slice(0, options.limit).map(publicAssignment);
    response.json({ items, nextCursor: rows.length > options.limit ? items.at(-1)?.technicianId ?? null : null });
  }));
  const assign = [withPrincipal(deps, (principal, _req, res, next) => {
    if (!allows(principal, 'assignment:manage')) return problem(res, 'FORBIDDEN');
    next();
  }), requireSameOrigin(deps?.origin ?? '')];
  router.put('/:id/assignments/:technicianId', ...assign, async (request, response) => {
    const id = parseServiceRecordId(request.params.id);
    const technicianId = parseServiceRecordId(request.params.technicianId);
    if (!id) return problem(response, 'INVALID_SERVICE_ID');
    if (!technicianId) return problem(response, 'INVALID_TECHNICIAN_ID');
    if (!deps) throw new Error('Service storage is unavailable');
    const result = await work().assign({
      serviceRecordId: id, technicianId, actorId: authenticatedPrincipal(response).id,
    });
    if (result?.kind === 'missing-record') return problem(response, 'SERVICE_NOT_FOUND');
    if (result?.kind === 'missing-technician') return problem(response, 'TECHNICIAN_NOT_FOUND');
    response.status(204).end();
  });
  router.delete('/:id/assignments/:technicianId', ...assign, async (request, response) => {
    const id = parseServiceRecordId(request.params.id);
    const technicianId = parseServiceRecordId(request.params.technicianId);
    if (!id) return problem(response, 'INVALID_SERVICE_ID');
    if (!technicianId) return problem(response, 'INVALID_TECHNICIAN_ID');
    if (!deps) throw new Error('Service storage is unavailable');
    const result = await work().unassign({
      serviceRecordId: id, technicianId, actorId: authenticatedPrincipal(response).id,
    });
    if (result?.kind === 'missing-record') return problem(response, 'SERVICE_NOT_FOUND');
    response.status(204).end();
  });
  router.get('/export.csv', withPrincipal(deps, async (principal, _request, response) => {
    if (!allows(principal, 'service:export')) return problem(response, 'FORBIDDEN');
    if (!deps) throw new Error('Service storage is unavailable');
    await insights().streamHistory(response);
  }));
  router.get('/:id/timeline', withPrincipal(deps, async (principal, request, response) => {
    const scope = serviceScope(principal, 'service:read');
    if (scope.kind === 'denied') return problem(response, 'FORBIDDEN');
    const id = parseServiceRecordId(request.params.id);
    if (!id) return problem(response, 'INVALID_SERVICE_ID');
    const options = timelineOptions(request.url);
    if (!options) return problem(response, 'INVALID_TIMELINE_QUERY');
    if (!deps) throw new Error('Service storage is unavailable');
    const page = await work().readTimeline(id, scope, options);
    if (!page) return problem(response, 'SERVICE_NOT_FOUND');
    response.json(page);
  }));
  const noteErrors: ErrorRequestHandler = (error: unknown, _request, response, next) => {
    if (response.headersSent) return next(error);
    const inputError = jsonInputError(error);
    if (inputError === 'BODY_TOO_LARGE') return problem(response, 'NOTE_BODY_TOO_LARGE');
    if (inputError === 'INVALID_JSON' || (error && typeof error === 'object' && 'type' in error && error.type === 'entity.verify.failed')) {
      return problem(response, 'INVALID_NOTE');
    }
    problem(response, inputError ?? 'INTERNAL_ERROR');
  };
  router.post('/:id/notes', withPrincipal(deps, (_principal, _request, _response, next) => next()),
    requireSameOrigin(deps?.origin ?? ''), requireJson, parseNoteJson, async (request: Request, response: Response) => {
    const principal = authenticatedPrincipal(response);
    const scope = serviceScope(principal, 'service:read');
    if (scope.kind === 'denied') return problem(response, 'FORBIDDEN');
    const id = parseServiceRecordId(request.params.id);
    if (!id) return problem(response, 'INVALID_SERVICE_ID');
    const input = noteInput.safeParse(request.body);
    if (!input.success) return problem(response, 'INVALID_NOTE');
    if (!deps) throw new Error('Service storage is unavailable');
    const event = await work().appendNote(id, scope, principal.id, input.data.text);
    if (!event) return problem(response, 'SERVICE_NOT_FOUND');
    response.status(201).json(event);
  }, noteErrors);
  router.get('/:id', withPrincipal(deps, async (principal, request, response) => {
    const scope = serviceScope(principal, 'service:read');
    if (scope.kind === 'denied') return problem(response, 'FORBIDDEN');
    if (!deps) throw new Error('Service storage is unavailable');
    const id = parseServiceRecordId(request.params.id);
    if (!id) return problem(response, 'INVALID_SERVICE_ID');
    const row = await work().readVisible(id, scope);
    if (!row) return problem(response, 'SERVICE_NOT_FOUND');
    const [record] = await labeledRecords([row]);
    response.json(record);
  }));
  router.patch('/:id', withPrincipal(deps, (principal, _req, res, next) => {
    if (serviceScope(principal, 'service:edit-description').kind !== 'assigned') return problem(res, 'FORBIDDEN');
    next();
  }), requireSameOrigin(deps?.origin ?? ''), requireJson, parseJson, async (request: Request, response: Response) => {
    const input = editServiceDescription.safeParse(request.body);
    if (!input.success) return problem(response, 'INVALID_SERVICE');
    const id = parseServiceRecordId(request.params.id);
    if (!id) return problem(response, 'INVALID_SERVICE_ID');
    if (!deps) throw new Error('Service storage is unavailable');
    const result = await work().editDescription({
      serviceRecordId: id,
      technicianId: authenticatedPrincipal(response).id,
      description: input.data.description,
    });
    if (result?.kind !== 'edited') return problem(response, 'SERVICE_NOT_FOUND');
    response.json(publicServiceRecord(result.record));
  });
  const csrf = requireSameOrigin(deps?.origin ?? '');
  router.post('/:id/book', withPrincipal(deps, (principal, _req, res, next) => {
    if (!allows(principal, 'service:book')) return problem(res, 'FORBIDDEN');
    next();
  }), csrf, requireJson, parseJson, async (request: Request, response: Response) => {
    const id = parseServiceRecordId(request.params.id);
    if (!id) return problem(response, 'INVALID_SERVICE_ID');
    const input = bookingInput.safeParse(request.body);
    if (!input.success) return problem(response, 'INVALID_BOOKING');
    if (!deps) throw new Error('Service storage is unavailable');
    const result = await work().transition({
      action: 'book', serviceRecordId: id, actorId: authenticatedPrincipal(response).id, ...input.data,
    });
    if (result.problem) return problem(response, result.problem as Parameters<typeof problem>[1]);
    if (!result.record) throw new Error('Service transition returned no record');
    response.json(publicServiceRecord(result.record));
  }, serviceErrors('INVALID_BOOKING', 'INVALID_SERVICE_ID'));
  router.post('/:id/start', withPrincipal(deps, (principal, _req, res, next) => {
    if (serviceScope(principal, 'service:start').kind !== 'assigned') return problem(res, 'FORBIDDEN');
    next();
  }), csrf, async (request, response) => {
    const id = parseServiceRecordId(request.params.id);
    if (!id) return problem(response, 'INVALID_SERVICE_ID');
    if (request.get('Transfer-Encoding') || (request.get('Content-Length') ?? '0') !== '0') {
      return problem(response, 'INVALID_START');
    }
    if (!deps) throw new Error('Service storage is unavailable');
    const result = await work().transition({
      action: 'start', serviceRecordId: id, actorId: authenticatedPrincipal(response).id,
    });
    if (result.problem) return problem(response, result.problem as Parameters<typeof problem>[1]);
    if (!result.record) throw new Error('Service transition returned no record');
    response.json(publicServiceRecord(result.record));
  });
  router.post('/:id/complete', withPrincipal(deps, (principal, _req, res, next) => {
    if (serviceScope(principal, 'service:complete').kind !== 'assigned') return problem(res, 'FORBIDDEN');
    next();
  }), csrf, requireJson, parseJson, async (request: Request, response: Response) => {
    const id = parseServiceRecordId(request.params.id);
    if (!id) return problem(response, 'INVALID_SERVICE_ID');
    const input = completionInput.safeParse(request.body);
    if (!input.success) return problem(response, 'INVALID_COMPLETION');
    if (!deps) throw new Error('Service storage is unavailable');
    const result = await work().transition({
      action: 'complete', serviceRecordId: id, actorId: authenticatedPrincipal(response).id, ...input.data,
    });
    if (result.problem) return problem(response, result.problem as Parameters<typeof problem>[1]);
    if (!result.record) throw new Error('Service transition returned no record');
    response.json(publicServiceRecord(result.record));
  }, serviceErrors('INVALID_COMPLETION', 'INVALID_SERVICE_ID'));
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
    const rows = await (deps.work ?? mongoWork(deps.db)).listVehicleRecords(vehicleId, options);
    if (!rows) return problem(response, 'VEHICLE_NOT_FOUND');
    const page = rows.slice(0, options.limit).map(publicServiceRecord);
    response.json({ items: page, nextCursor: rows.length > options.limit ? page.at(-1)?.id ?? null : null });
  }));
  router.use(serviceErrors('INVALID_SERVICE_QUERY', 'INVALID_VEHICLE_ID'));
  return router;
}
