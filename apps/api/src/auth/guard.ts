import { ObjectId } from 'mongodb';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { mongoAccounts } from './accounts.ts';
import type { Principal } from './principal.ts';
import { problem } from './problem.ts';
import type { AuthDependencies } from './runtime.ts';

type PrincipalHandler = (principal: Principal, request: Request, response: Response, next: NextFunction) => void | Promise<void>;

export function withPrincipal(deps: AuthDependencies | undefined, handle: PrincipalHandler): RequestHandler {
  return async (request, response, next) => {
    response.set('Cache-Control', 'no-store');
    if (!deps) return problem(response, 'AUTH_UNAVAILABLE');
    try {
      const principal = await (deps.accounts ?? mongoAccounts(deps.db)).resolvePrincipal(request.get('Cookie'));
      if (!principal) return problem(response, 'INVALID_SESSION');
      response.locals.principal = principal;
      await handle(principal, request, response, next);
    } catch (error) {
      if (response.headersSent) return next(error);
      problem(response, 'INTERNAL_ERROR');
    }
  };
}

export function authenticatedPrincipal(response: Response): Principal {
  const principal: unknown = response.locals.principal;
  if (!principal || typeof principal !== 'object' || !('id' in principal) || !(principal.id instanceof ObjectId)
      || !('role' in principal) || (principal.role !== 'manager' && principal.role !== 'technician')
      || !('email' in principal) || typeof principal.email !== 'string') {
    throw new TypeError('Authenticated principal is missing');
  }
  return { id: principal.id, email: principal.email, role: principal.role };
}
