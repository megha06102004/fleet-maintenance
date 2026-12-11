import type { Request, Response } from 'express';
import { defaultOverduePolicy } from '../alerts/policy.ts';
import { withPrincipal } from '../auth/guard.ts';
import { problem } from '../auth/problem.ts';
import type { AuthDependencies } from '../auth/runtime.ts';
import { serviceScope } from '../authz/policy.ts';
import { mongoInsights } from '../insights/store.ts';

function rejectsQuery(request: Request) {
  const queryStart = request.url.indexOf('?');
  const query = new URLSearchParams(queryStart === -1 ? '' : request.url.slice(queryStart));
  return query.size !== 0;
}

function invalidQuery(response: Response) {
  response.status(400).type('application/problem+json').json({
    type: 'about:blank',
    title: 'Bad Request',
    status: 400,
    code: 'INVALID_QUERY',
    detail: 'This endpoint does not accept query parameters.',
  });
}

export function todayHandler(deps?: AuthDependencies) {
  return withPrincipal(deps, async (principal, request, response) => {
    if (rejectsQuery(request)) return invalidQuery(response);
    const scope = serviceScope(principal, 'service:read');
    if (scope.kind === 'denied') return problem(response, 'FORBIDDEN');
    if (!deps) throw new Error('Today storage is unavailable');
    const policy = deps.overdue ?? defaultOverduePolicy;
    const insights = deps.insights ?? mongoInsights(deps.db);
    response.json(await insights.readToday(policy.now(), policy.graceDays, scope));
  });
}
