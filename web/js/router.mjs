import 'navigo';

import { isAuthenticated, isAdmin, mustChangePassword, logout, clearToken } from './authn.mjs';
import { localDateString } from './utils.mjs';

const router = new Navigo('/', { hash: true });

const STORAGE_KEY = 'pl-active-collection';

function getStoredCollectionId() {
  return localStorage.getItem(STORAGE_KEY);
}

function setStoredCollectionId(id) {
  localStorage.setItem(STORAGE_KEY, id);
}

function ensureAppShell() {
  const root = document.getElementById('app-root');
  let appShell = root.querySelector('pl-app-shell');

  if (!appShell) {
    appShell = document.createElement('pl-app-shell');
    root.innerHTML = '';
    root.appendChild(appShell);

    appShell.addEventListener('pl-logout-request', async () => {
      await logout();
      root.innerHTML = '';
      router.navigate('/login');
    });
  }

  return appShell;
}

// A user who must choose a new password (new account or admin reset) can only
// reach the change-password page until they have.
function passwordGuard() {
  if (mustChangePassword()) {
    const intendedRoute = window.location.hash.substring(2);
    router.navigate(`/change-password?goto=${encodeURIComponent(intendedRoute)}`);
    return false;
  }
  return true;
}

function authGuard() {
  if (!isAuthenticated()) {
    const intendedRoute = window.location.hash.substring(2);
    router.navigate(`/login?goto=${encodeURIComponent(intendedRoute)}`);
    return false;
  }
  return passwordGuard();
}

function adminGuard() {
  if (!isAuthenticated()) {
    const intendedRoute = window.location.hash.substring(2);
    router.navigate(`/login?goto=${encodeURIComponent(intendedRoute)}`);
    return false;
  }
  if (!passwordGuard()) return false;
  if (!isAdmin()) {
    router.navigate('/app');
    return false;
  }
  return true;
}

/**
 * Resolves the collection id from the route param, updates localStorage.
 */
function resolveCollectionId(match) {
  let id = match.data.collectionId;
  setStoredCollectionId(id);
  return parseInt(id);
}

// Shape check only (YYYY-MM-DD); the server does the full validation.
function isValidDate(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s);
}

export function initRouter() {
  // authenticatedFetch reports accounts that got blocked while the page was
  // open (admin reset the password / disabled the account).
  window.addEventListener('pl-auth-blocked', (e) => {
    if (e.detail.code === 'PASSWORD_CHANGE_REQUIRED') {
      router.navigate('/change-password');
    } else if (e.detail.code === 'ACCOUNT_DISABLED') {
      clearToken();
      document.getElementById('app-root').innerHTML = '';
      router.navigate('/login');
    }
  });

  router.on('/login', () => {
    if (isAuthenticated()) {
      const params = new URLSearchParams(window.location.hash.split('?')[1]);
      router.navigate(params.get('goto') || '/app');
      return;
    }
    document.getElementById('app-root').innerHTML = '<pl-login-page></pl-login-page>';
  });

  // Shown while the user must choose a new password. Not guarded by
  // passwordGuard (it is the destination); it needs only a login.
  router.on('/change-password', () => {
    if (!isAuthenticated()) {
      router.navigate('/login');
      return;
    }
    document.getElementById('app-root').innerHTML = '<pl-change-password-page></pl-change-password-page>';
  });

  router.on('/', () => {
    router.navigate(isAuthenticated() ? '/app' : '/login');
  });

  // --- /app redirect: resolve collection and redirect to /app/c/:id ---

  router.on('/app', () => {
    if (!authGuard()) return;
    let shell = ensureAppShell();
    // Wait for collections to be loaded, then redirect
    shell.resolveDefaultCollectionId().then(id => {
      router.navigate(`/app/c/${id}`);
    });
  });

  // Global, collection-agnostic upload page. The page has its own collection
  // dropdown; no collection id in the URL.
  router.on('/app/upload', () => {
    if (!authGuard()) return;
    let shell = ensureAppShell();
    // Ensure collections are loaded so the page's dropdown is populated.
    shell.resolveDefaultCollectionId().then(() => {
      shell.route('upload', {});
    });
  });

  // My account: profile, password, sessions, API tokens.
  router.on('/app/account', () => {
    if (!authGuard()) return;
    let shell = ensureAppShell();
    shell.resolveDefaultCollectionId().then(() => {
      shell.route('account', {});
    });
  });

  // Share-target landing: the service worker redirects here after stashing
  // files shared from the OS. Same upload page, with fromShare so it picks the
  // files up from the inbox.
  router.on('/app/share-upload', () => {
    if (!authGuard()) return;
    let shell = ensureAppShell();
    shell.resolveDefaultCollectionId().then(() => {
      shell.route('upload', { fromShare: true });
    });
  });

  // --- App routes with collection id ---

  router.on('/app/c/:collectionId', (match) => {
    if (!authGuard()) return;
    let collectionId = resolveCollectionId(match);
    // Landing URL always carries the timeline's anchor date (local today), so
    // every gallery URL has the same shape. Replace (not push) the history
    // entry so the back button does not bounce off this redirect.
    router.navigate(`/app/c/${collectionId}/d/${localDateString()}`, { historyAPIMethod: 'replaceState' });
  });

  // Timeline window of 12 months ending on :date (YYYY-MM-DD)
  router.on('/app/c/:collectionId/d/:date', (match) => {
    if (!authGuard()) return;
    let collectionId = resolveCollectionId(match);
    if (!isValidDate(match.data.date)) return router.navigate(`/app/c/${collectionId}`, { historyAPIMethod: 'replaceState' });
    ensureAppShell().route('gallery', { collectionId, date: match.data.date });
  });

  router.on('/app/c/:collectionId/d/:date/slideshow/:itemId', (match) => {
    if (!authGuard()) return;
    let collectionId = resolveCollectionId(match);
    if (!isValidDate(match.data.date)) return router.navigate(`/app/c/${collectionId}`, { historyAPIMethod: 'replaceState' });
    ensureAppShell().route('gallery', {
      collectionId,
      date: match.data.date,
      slideshowItemId: match.data.itemId
    });
  });

  router.on('/app/c/:collectionId/search/:searchText', (match) => {
    if (!authGuard()) return;
    let collectionId = resolveCollectionId(match);
    ensureAppShell().route('search', { collectionId, searchText: match.data.searchText });
  });

  router.on('/app/c/:collectionId/search/:searchText/slideshow/:itemId', (match) => {
    if (!authGuard()) return;
    let collectionId = resolveCollectionId(match);
    ensureAppShell().route('search', {
      collectionId,
      searchText: match.data.searchText,
      slideshowItemId: match.data.itemId
    });
  });

  router.on('/app/c/:collectionId/trash', (match) => {
    if (!authGuard()) return;
    let collectionId = resolveCollectionId(match);
    ensureAppShell().route('trash', { collectionId });
  });

  router.on('/app/c/:collectionId/trash/slideshow/:itemId', (match) => {
    if (!authGuard()) return;
    let collectionId = resolveCollectionId(match);
    ensureAppShell().route('trash', { collectionId, slideshowItemId: match.data.itemId });
  });

  router.on('/app/c/:collectionId/map', (match) => {
    if (!authGuard()) return;
    let collectionId = resolveCollectionId(match);
    ensureAppShell().route('map', { collectionId });
  });

  // --- Admin routes ---

  router.on('/admin', () => {
    if (!adminGuard()) return;
    ensureAppShell().route('dashboard', { mode: 'admin' });
  });

  router.on('/admin/dashboard', () => {
    if (!adminGuard()) return;
    ensureAppShell().route('dashboard', { mode: 'admin' });
  });

  router.on('/admin/settings', () => {
    if (!adminGuard()) return;
    ensureAppShell().route('settings', { mode: 'admin' });
  });

  router.on('/admin/frames', () => {
    if (!adminGuard()) return;
    ensureAppShell().route('frames', { mode: 'admin' });
  });

  router.on('/admin/indexer', () => {
    if (!adminGuard()) return;
    ensureAppShell().route('indexer', { mode: 'admin' });
  });

  router.on('/admin/jobs', () => {
    if (!adminGuard()) return;
    ensureAppShell().route('jobs', { mode: 'admin' });
  });

  router.on('/admin/collections', () => {
    if (!adminGuard()) return;
    ensureAppShell().route('collections', { mode: 'admin' });
  });

  router.on('/admin/users', () => {
    if (!adminGuard()) return;
    ensureAppShell().route('users', { mode: 'admin' });
  });

  router.resolve();
}

export { router, getStoredCollectionId, setStoredCollectionId };
