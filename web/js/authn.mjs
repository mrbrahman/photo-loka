// Authentication utilities for token management

const TOKEN_KEY = 'accessToken';

export function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token) {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken() {
  localStorage.removeItem(TOKEN_KEY);
}

export function isAuthenticated() {
  return !!getToken();
}

export async function login(username, password) {
  const response = await fetch('/api/authn/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });

  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.error?.message || 'Login failed');
  }

  const data = await response.json();
  setToken(data.accessToken);
  return data.user;
}

export async function logout() {
  try {
    await fetch('/api/authn/logout', { method: 'POST' });
  } catch (err) {
    console.error('Logout error:', err);
  }
  clearToken();
}

// Singleton refresh promise to prevent parallel refresh race conditions.
// When multiple 401s trigger simultaneously, only one refresh request is made.
let refreshPromise = null;

export async function refreshToken() {
  if (refreshPromise) {
    return refreshPromise;
  }

  refreshPromise = (async () => {
    const response = await fetch('/api/authn/refresh', { method: 'POST' });

    if (!response.ok) {
      clearToken();
      throw new Error('Token refresh failed');
    }

    const data = await response.json();
    setToken(data.accessToken);
    return data.user;
  })();

  try {
    return await refreshPromise;
  } finally {
    refreshPromise = null;
  }
}

// Decode JWT payload to extract user info (client-side only, server verifies)
export function getUserInfo() {
  const token = getToken();
  if (!token) return null;

  try {
    const payload = token.split('.')[1];
    const decoded = JSON.parse(atob(payload));
    return {
      userId: decoded.userId,
      username: decoded.username,
      role: decoded.role,
      mustChangePassword: decoded.mcp === true
    };
  } catch (e) {
    return null;
  }
}

export function isAdmin() {
  return getUserInfo()?.role === 'admin';
}

// True while the user must pick a new password (new account or admin reset).
export function mustChangePassword() {
  return getUserInfo()?.mustChangePassword === true;
}

// Replace the caller's password. On success the server ends every other
// session and returns a fresh token for this one.
export async function changePassword(currentPassword, newPassword) {
  const response = await authenticatedFetch('/api/me/password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ current_password: currentPassword, new_password: newPassword })
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error?.message || 'Failed to change password');
  }

  const data = await response.json();
  setToken(data.accessToken);
  return data.user;
}

// Fetch wrapper that adds auth header and handles 401
export async function authenticatedFetch(url, options = {}) {
  const token = getToken();
  
  const headers = {
    ...options.headers,
    'Authorization': `Bearer ${token}`
  };

  let response = await fetch(url, { ...options, headers });

  // Try to refresh token on 401
  if (response.status === 401) {
    try {
      await refreshToken();
      // Retry with new token
      const newToken = getToken();
      headers['Authorization'] = `Bearer ${newToken}`;
      response = await fetch(url, { ...options, headers });
    } catch (err) {
      clearToken();
      throw new Error('Session expired');
    }
  }

  // The account is blocked for a reason the page should react to (router.mjs
  // listens): a forced password change, or the account was disabled.
  if (response.status === 403) {
    const code = await response.clone().json().then(b => b.error?.code).catch(() => null);
    if (code === 'PASSWORD_CHANGE_REQUIRED' || code === 'ACCOUNT_DISABLED') {
      window.dispatchEvent(new CustomEvent('pl-auth-blocked', { detail: { code } }));
    }
  }

  return response;
}
