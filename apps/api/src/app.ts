import express from 'express';

export function createApp(webRoot?: string) {
  const app = express();
  app.disable('x-powered-by');
  app.enable('case sensitive routing');

  const api = express.Router({ caseSensitive: true });
  api.get('/v1/health', (_request, response) => {
    response.set('Cache-Control', 'no-store').json({ status: 'ok' });
  });
  api.use((_request, response) => {
    response.status(404).json({ error: 'API route not found' });
  });
  app.use('/api', api);

  if (webRoot) app.use(express.static(webRoot));
  return app;
}