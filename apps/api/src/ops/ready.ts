import type { RequestHandler, Response } from 'express';
import { problem } from '../auth/problem.ts';
import type { AuthDependencies } from '../auth/runtime.ts';

export const readinessBudgetMs = 1500;

function notReady(response: Response) {
  response.set('Cache-Control', 'no-store');
  problem(response, 'NOT_READY');
}

export function readyHandler(auth?: AuthDependencies): RequestHandler {
  return async (_request, response) => {
    if (!auth?.db || response.headersSent) {
      if (!response.headersSent) notReady(response);
      return;
    }
    const abort = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    // IncomingMessage close also means the request body was fully read.
    // Cancel only when the response disconnects before it finishes, or at the deadline.
    const cancel = () => {
      if (!response.writableFinished) abort.abort();
    };
    response.on('close', cancel);
    const command = auth.db.command({ ping: 1 }, {
      readPreference: 'primary',
      signal: abort.signal,
    }).then((result) => !abort.signal.aborted && result?.ok === 1, () => false);
    const deadline = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => {
        abort.abort();
        resolve(false);
      }, readinessBudgetMs);
    });
    const ready = await Promise.race([command, deadline]).finally(() => {
      clearTimeout(timer);
      response.off('close', cancel);
    });
    if (response.destroyed || response.headersSent || response.writableEnded) return;
    if (!ready) {
      notReady(response);
      return;
    }
    response.set('Cache-Control', 'no-store').json({ status: 'ready' });
  };
}
