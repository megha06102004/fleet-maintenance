import express from 'express';
import type { RequestHandler } from 'express';

export const parseJson = express.json({ limit: 4096, inflate: false, defaultCharset: 'utf-8' });

export const requireJson: RequestHandler = (request, _response, next) => {
  const jsonType = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;
  if (!jsonType.test(request.get('Content-Type')?.trim() ?? '')) {
    next({ type: 'charset.unsupported' });
    return;
  }
  next();
};

export function jsonInputError(error: unknown) {
  if (error && typeof error === 'object' && 'type' in error) {
    if (error.type === 'entity.too.large') return 'BODY_TOO_LARGE';
    if (error.type === 'encoding.unsupported' || error.type === 'charset.unsupported') return 'UNSUPPORTED_MEDIA_TYPE';
    if (error.type === 'entity.parse.failed' || error.type === 'request.size.invalid' || error.type === 'request.aborted') {
      return 'INVALID_JSON';
    }
  }
  return undefined;
}