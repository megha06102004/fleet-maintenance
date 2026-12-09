import express from 'express';
import { z } from 'zod';

export const parseNoteJson = express.json({
  limit: 25 * 1024, inflate: false, defaultCharset: 'utf-8',
  verify: (_request, _response, bytes) => { new TextDecoder('utf-8', { fatal: true }).decode(bytes); },
});

export const noteInput = z.strictObject({
  text: z.string().trim().refine((text) => text.length > 0 && [...text].length <= 2000 && !/\p{Surrogate}/u.test(text)),
});

export function timelineOptions(url: string) {
  const start = url.indexOf('?');
  const query = start === -1 ? '' : url.slice(start);
  try {
    if (decodeURIComponent(query).includes('\0')) return null;
  } catch (error) {
    if (error instanceof URIError) return null;
    throw error;
  }
  const values = new Map<string, number>();
  for (const [key, value] of new URLSearchParams(query)) {
    if ((key !== 'after' && key !== 'limit') || values.has(key) || !/^(?:0|[1-9][0-9]{0,15})$(?![\s\S])/.test(value)) return null;
    const number = Number(value);
    if (!Number.isSafeInteger(number) || (key === 'limit' && (number < 1 || number > 100))) return null;
    values.set(key, number);
  }
  return { after: values.get('after'), limit: values.get('limit') ?? 25 };
}
