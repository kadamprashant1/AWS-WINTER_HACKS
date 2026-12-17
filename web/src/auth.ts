/** Cognito hosted UI (Authorization Code + PKCE) and token helpers. */

const DOMAIN = import.meta.env.VITE_COGNITO_DOMAIN as string | undefined;
const CLIENT_ID = import.meta.env.VITE_COGNITO_CLIENT_ID as string | undefined;
const REDIRECT_URI =
  (import.meta.env.VITE_REDIRECT_URI as string | undefined) ?? `${window.location.origin}/callback`;
const API_URL = import.meta.env.VITE_API_URL as string | undefined;

export const liveConfigured = Boolean(DOMAIN && CLIENT_ID && API_URL);
export const apiBase = API_URL ?? '';

const TOKEN_KEY = 'contractleak.access_token';
const VERIFIER_KEY = 'contractleak.pkce_verifier';

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  bytes.forEach((b) => (binary += String.fromCharCode(b)));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomString(length = 64): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return base64Url(bytes).slice(0, length);
}

async function sha256Challenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

export async function login(): Promise<void> {
  if (!DOMAIN || !CLIENT_ID) return;
  const verifier = randomString(64);
  sessionStorage.setItem(VERIFIER_KEY, verifier);
  const challenge = await sha256Challenge(verifier);
  const state = randomString(24);
  sessionStorage.setItem('contractleak.oauth_state', state);
  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    response_type: 'code',
    scope: 'openid email profile',
    redirect_uri: REDIRECT_URI,
    state,
    code_challenge_method: 'S256',
    code_challenge: challenge,
  });
  window.location.assign(`https://${DOMAIN}/oauth2/authorize?${params.toString()}`);
}

export async function handleAuthCallback(): Promise<boolean> {
  const params = new URLSearchParams(window.location.search);
  const code = params.get('code');
  if (!code) return false;
  if (!DOMAIN || !CLIENT_ID) return false;
  const verifier = sessionStorage.getItem(VERIFIER_KEY) ?? '';
  try {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: CLIENT_ID,
      code,
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
    });
    const res = await fetch(`https://${DOMAIN}/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (!res.ok) throw new Error(`Token exchange failed (${res.status})`);
    const data = (await res.json()) as { access_token?: string };
    if (data.access_token) localStorage.setItem(TOKEN_KEY, data.access_token);
    window.history.replaceState({}, '', window.location.pathname);
    return Boolean(data.access_token);
  } catch (err) {
    console.error(err);
    return false;
  }
}

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function logout(): void {
  localStorage.removeItem(TOKEN_KEY);
  if (!DOMAIN || !CLIENT_ID) return;
  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    logout_uri: `${window.location.origin}/`,
  });
  window.location.assign(`https://${DOMAIN}/oauth2/logout?${params.toString()}`);
}
