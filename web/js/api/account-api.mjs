// Self-service account operations (profile, sessions, API tokens).
// Changing the password lives in authn.mjs because it replaces the token.

import { authenticatedFetch } from '../authn.mjs';

// Standard error: attempt to parse the server's JSON error body.
function throwError(res) {
  return res.json()
    .catch(() => ({ error: { message: `${res.status} ${res.statusText}` } }))
    .then(body => { throw body; });
}

export async function getMe() {
  let res = await authenticatedFetch('/api/me');
  if (!res.ok) return throwError(res);
  return await res.json();
}

export async function updateMyEmail(email) {
  let res = await authenticatedFetch('/api/me', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email })
  });
  if (!res.ok) return throwError(res);
}

export async function getMySessions() {
  let res = await authenticatedFetch('/api/me/sessions');
  if (!res.ok) return throwError(res);
  return await res.json();
}

export async function getMyTokens() {
  let res = await authenticatedFetch('/api/me/tokens');
  if (!res.ok) return throwError(res);
  return await res.json();
}

// Resolves to { token, expiresInDays }. The token is shown once.
export async function createMyToken(name, expiresInDays) {
  let res = await authenticatedFetch('/api/me/tokens', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, expiresInDays })
  });
  if (!res.ok) return throwError(res);
  return await res.json();
}

export async function revokeMyToken(tokenId) {
  let res = await authenticatedFetch(`/api/me/tokens/${tokenId}`, { method: 'DELETE' });
  if (!res.ok) return throwError(res);
}
