import type { RequestHandler } from 'express';
import { problem } from './problem.ts';

export function requireSameOrigin(origin: string): RequestHandler {
  return (request, response, next) => {
    const suppliedOrigin = request.get('Origin');
    if (request.get('X-Fleet-Request') !== '1' || (suppliedOrigin !== undefined && suppliedOrigin !== origin)) {
      problem(response, 'CSRF_REJECTED');
      return;
    }
    next();
  };
}