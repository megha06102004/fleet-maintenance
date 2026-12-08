import express from 'express';
import { z } from 'zod';
import { createAlertsRouter } from './alerts/router.ts';
import { createAuthRouter } from './auth/router.ts';
import type { AuthDependencies } from './auth/runtime.ts';
import { dashboardHandler } from './dashboard/handler.ts';
import { createServiceRecordsRouter, createVehicleHistoryRouter } from './services/router.ts';
import { createVehiclesRouter } from './vehicles/router.ts';

const emptyHealthQuery = z.literal(0);

export function createApp(webRoot?: string, auth?: AuthDependencies) {
  const app = express();
  app.disable('x-powered-by');
  app.enable('case sensitive routing');

  const api = express.Router({ caseSensitive: true });
  api.get('/v1/health', (request, response) => {
    const queryStart = request.url.indexOf('?');
    // Count the raw query entries without the default parser's key limit.
    const query = new URLSearchParams(queryStart === -1 ? '' : request.url.slice(queryStart));
    if (!emptyHealthQuery.safeParse(query.size).success) {
      response.status(400).type('application/problem+json').json({
        type: 'about:blank',
        title: 'Bad Request',
        status: 400,
        code: 'INVALID_QUERY',
        detail: 'This endpoint does not accept query parameters.',
      });
      return;
    }
    response.set('Cache-Control', 'no-store').json({ status: 'ok' });
  });
  api.use('/v1/auth', createAuthRouter(auth));
  api.use('/v1/alerts', createAlertsRouter(auth));
  api.get('/v1/dashboard', dashboardHandler(auth));
  api.use('/v1/vehicles', createVehicleHistoryRouter(auth));
  api.use('/v1/vehicles', createVehiclesRouter(auth));
  api.use('/v1/service-records', createServiceRecordsRouter(auth));
  api.use((_request, response) => {
    response.status(404).json({ error: 'API route not found' });
  });
  app.use('/api', api);

  if (webRoot) app.use(express.static(webRoot));
  return app;
}