import type { Response } from 'express';

const problems = {
  INVALID_INPUT: [400, 'Bad Request', 'Provide a valid email and password.'],
  INVALID_CREDENTIALS: [401, 'Unauthorized', 'Email or password is incorrect.'],
  INVALID_SESSION: [401, 'Unauthorized', 'A valid session is required.'],
  CSRF_REJECTED: [403, 'Forbidden', 'The request did not satisfy the same-origin requirements.'],
  BODY_TOO_LARGE: [413, 'Content Too Large', 'The request body exceeds 4 KiB.'],
  UNSUPPORTED_MEDIA_TYPE: [415, 'Unsupported Media Type', 'Send an uncompressed application/json body in UTF-8.'],
  AUTH_UNAVAILABLE: [503, 'Service Unavailable', 'Authentication is temporarily unavailable.'],
  INTERNAL_ERROR: [500, 'Internal Server Error', 'The request could not be completed.'],
} as const;

export function problem(response: Response, code: keyof typeof problems) {
  const [status, title, detail] = problems[code];
  response.status(status).type('application/problem+json').json({ type: 'about:blank', title, status, code, detail });
}