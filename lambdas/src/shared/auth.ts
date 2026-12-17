import type { ApiEvent } from './types.js';
import { getItem, keys } from './ddb.js';

export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export function getJwtClaims(event: ApiEvent): Record<string, string | undefined> {
  const claims = event.requestContext?.authorizer?.jwt?.claims;
  if (!claims || !claims.sub) throw new HttpError(401, 'Unauthenticated');
  return claims;
}

export function getUserId(event: ApiEvent): string {
  return getJwtClaims(event).sub!;
}

/**
 * organization_id is derived server-side from the authenticated token, never
 * from the request body (FR-01). Uses the custom:org_id claim or a sub→org
 * lookup in DynamoDB.
 */
export async function getOrganizationId(event: ApiEvent): Promise<string> {
  const claims = getJwtClaims(event);
  const claimOrg = claims['custom:org_id'] ?? claims['custom:orgId'];
  if (claimOrg && claimOrg.trim() !== '') return claimOrg.trim();

  const sub = claims.sub!;
  const user = await getItem<{ organization_id?: string }>(keys.user(sub).PK, keys.user(sub).SK);
  if (user?.organization_id) return user.organization_id;
  throw new HttpError(403, 'No organization is assigned to this user.');
}

/** Cross-tenant access attempts are rejected and logged (FR-01). */
export function assertOrgAccess(
  itemOrgId: unknown,
  orgId: string,
  context: string,
): asserts itemOrgId is string {
  if (itemOrgId !== orgId) {
    console.warn(
      JSON.stringify({
        event: 'cross_tenant_access_denied',
        context,
        requested_org: orgId,
        item_org: typeof itemOrgId === 'string' ? itemOrgId : null,
      }),
    );
    throw new HttpError(403, 'Forbidden: resource belongs to another organization.');
  }
}
