import type { ApiEvent } from './types.js';
import { HttpError } from './auth.js';

export function jsonResponse(statusCode: number, body: unknown) {
  return {
    statusCode,
    headers: {
      'content-type': 'application/json',
      'access-control-allow-origin': process.env.CORS_ORIGIN ?? '*',
    },
    body: JSON.stringify(body),
  };
}

export function parseJsonBody<T = Record<string, unknown>>(event: ApiEvent): T {
  if (!event.body) return {} as T;
  const raw = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new HttpError(400, 'Request body must be valid JSON.');
  }
}

export function routeOf(event: ApiEvent): string {
  if (event.routeKey) return event.routeKey;
  const method = event.requestContext?.http?.method ?? 'GET';
  return `${method} ${event.rawPath ?? '/'}`;
}

export function errorToResponse(err: unknown) {
  if (err instanceof HttpError) return jsonResponse(err.statusCode, { error: err.message });
  console.error('Unhandled API error', err);
  return jsonResponse(500, { error: 'Internal server error' });
}
