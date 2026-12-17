/** Minimal API Gateway HTTP API (v2) event shape used by the handlers. */
export interface ApiEvent {
  routeKey?: string;
  rawPath?: string;
  pathParameters?: Record<string, string | undefined> | null;
  queryStringParameters?: Record<string, string | undefined> | null;
  body?: string | null;
  isBase64Encoded?: boolean;
  requestContext?: {
    authorizer?: { jwt?: { claims?: Record<string, string | undefined> } };
    http?: { method?: string; path?: string };
  };
}

export function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

export function envOr(name: string, fallback: string): string {
  return process.env[name] ?? fallback;
}
