import express from 'express';
import type { ErrorRequestHandler } from 'express';
import { requireSameOrigin } from '../auth/csrf.ts';
import { authenticatedPrincipal, withPrincipal } from '../auth/guard.ts';
import { problem } from '../auth/problem.ts';
import type { AuthDependencies } from '../auth/runtime.ts';
import { allows } from '../authz/policy.ts';
import { numberedPageOptions } from '../http-page.ts';
import { parseServiceRecordId } from '../services/model.ts';
import { mongoInsights } from '../insights/store.ts';
import { defaultOverduePolicy } from './policy.ts';

export function createAlertsRouter(deps?: AuthDependencies) {
  const router = express.Router({ caseSensitive: true });
  const policy = deps?.overdue ?? defaultOverduePolicy;
  const insights = () => {
    if (!deps) throw new Error('Alert storage is unavailable');
    return deps.insights ?? mongoInsights(deps.db);
  };
  router.use(withPrincipal(deps, (principal, _request, response, next) => {
    if (!allows(principal, 'alerts:manage')) return problem(response, 'FORBIDDEN');
    next();
  }));
  router.get('/overdue', async (request, response) => {
    const options = numberedPageOptions(request.url);
    if (!options) return problem(response, 'INVALID_ALERT_QUERY');
    if (!deps) throw new Error('Alert storage is unavailable');
    response.json(await insights().listOverdue(policy.now(), policy.graceDays, options));
  });
  router.post('/overdue/:serviceRecordId/dismiss', requireSameOrigin(deps?.origin ?? ''), async (request, response) => {
    const id = parseServiceRecordId(request.params.serviceRecordId);
    if (!id) return problem(response, 'INVALID_SERVICE_ID');
    if (!deps) throw new Error('Alert storage is unavailable');
    const dismissed = await insights().dismiss(id, authenticatedPrincipal(response).id, policy.now(), policy.graceDays);
    if (!dismissed) return problem(response, 'ALERT_NOT_FOUND');
    response.status(204).end();
  });
  const errors: ErrorRequestHandler = (error: unknown, _request, response, next) => {
    if (response.headersSent) return next(error);
    response.set('Cache-Control', 'no-store');
    problem(response, error instanceof URIError ? 'INVALID_SERVICE_ID' : 'INTERNAL_ERROR');
  };
  router.use(errors);
  return router;
}
