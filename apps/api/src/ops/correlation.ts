import { randomUUID } from 'node:crypto';
import type { ErrorRequestHandler, Request, RequestHandler, Response } from 'express';
import { problem } from '../auth/problem.ts';

const methods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const routeTemplate = /^\/api\/v1\/[a-z0-9/:_-]{1,80}$/;

export const requestIdHeader = 'X-Request-ID';

function staticRoute(request: Request) {
  const pattern = request.route && typeof request.route === 'object' ? request.route.path : undefined;
  if (typeof request.baseUrl !== 'string' || typeof pattern !== 'string') return undefined;
  const route = `${request.baseUrl}${pattern}`;
  return routeTemplate.test(route) ? route : undefined;
}

function failureRecord(request: Request, response: Response, requestId: string, started: bigint, closedEarly: boolean) {
  const status = response.statusCode;
  const legitimate = Number.isInteger(status) && status >= 100 && status <= 599;
  const failed = response.headersSent && legitimate && status >= 500;
  if (!closedEarly && !failed) return undefined;
  const method = methods.has(request.method) ? request.method : undefined;
  const route = staticRoute(request);
  return {
    event: closedEarly ? 'response_closed' : 'request_failed',
    time: new Date().toISOString(),
    level: failed ? 'error' : 'info',
    requestId,
    ...(method ? { method } : {}),
    ...(response.headersSent && legitimate ? { status } : {}),
    ...(route ? { route } : {}),
    durationMs: Math.max(0, Math.round(Number(process.hrtime.bigint() - started) / 1_000_000)),
  };
}

export function correlateRequests(): RequestHandler {
  return (request, response, next) => {
    const requestId = randomUUID();
    response.setHeader(requestIdHeader, requestId);
    const started = process.hrtime.bigint();
    let finished = false;
    let logged = false;
    const write = (closedEarly: boolean) => {
      if (logged) return;
      const record = failureRecord(request, response, requestId, started, closedEarly);
      if (!record) return;
      logged = true;
      const line = JSON.stringify(record);
      if (record.level === 'error') console.error(line);
      else console.info(line);
    };
    response.on('finish', () => {
      finished = true;
      write(false);
    });
    response.on('close', () => {
      if (!finished) write(true);
    });
    next();
  };
}

export const apiErrorBoundary: ErrorRequestHandler = (_error, _request, response, next) => {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  problem(response, 'INTERNAL_ERROR');
  void next;
};
