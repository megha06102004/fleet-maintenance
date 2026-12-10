import { defaultOverduePolicy } from '../alerts/policy.ts';
import { withPrincipal } from '../auth/guard.ts';
import { problem } from '../auth/problem.ts';
import type { AuthDependencies } from '../auth/runtime.ts';
import { allows } from '../authz/policy.ts';
import { numberedPageOptions } from '../http-page.ts';
import { mongoInsights } from '../insights/store.ts';

export function dashboardHandler(deps?: AuthDependencies) {
  return withPrincipal(deps, async (principal, request, response) => {
    if (!allows(principal, 'dashboard:read')) return problem(response, 'FORBIDDEN');
    const page = numberedPageOptions(request.url);
    if (!page) return problem(response, 'INVALID_DASHBOARD_QUERY');
    if (!deps) throw new Error('Dashboard storage is unavailable');
    const policy = deps.overdue ?? defaultOverduePolicy;
    const insights = deps.insights ?? mongoInsights(deps.db);
    response.json(await insights.readDashboard(policy.now(), policy.graceDays, page));
  });
}
