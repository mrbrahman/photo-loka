// Search and data fetching (FTS, geo, timeline, trashed items)

import { authenticatedFetch } from '../authn.mjs';

// With `limit`, returns a preview instead: { total, items } with the match
// count and the first `limit` items, newest first.
export async function searchItems(collectionId, searchText, { limit } = {}) {
  let res = await authenticatedFetch('/api/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ collection_id: collectionId, searchText, ...(limit ? { limit } : {}) })
  });
  if (!res.ok) throw await res.json().catch(() => ({ error: { message: `${res.status} ${res.statusText}` } }));
  return await res.json();
}

export async function getTrashedItems(collectionId) {
  let res = await authenticatedFetch(`/api/getTrashedItems?collection_id=${collectionId}`);
  if (!res.ok) throw await res.json().catch(() => ({ error: { message: `${res.status} ${res.statusText}` } }));
  return await res.json();
}

export async function searchByGpsCoordinates(collectionId, bounds) {
  let res = await authenticatedFetch('/api/searchByGpsCoordinates', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ collection_id: collectionId, bounds })
  });
  if (!res.ok) throw await res.json().catch(() => ({ error: { message: `${res.status} ${res.statusText}` } }));
  return await res.json();
}

// Items for the 12 months ending on `date` (YYYY-MM-DD, required).
export async function getTimelineItems(collectionId, date) {
  const params = new URLSearchParams({ date });
  if (collectionId) params.set('collection_id', collectionId);
  let url = `/api/getTimeline?${params}`;
  let res = await authenticatedFetch(url);
  if (!res.ok) throw await res.json().catch(() => ({ error: { message: `${res.status} ${res.statusText}` } }));
  return await res.json();
}

export async function getGpsCoordinates(collectionId) {
  let url = '/api/getGpsCoordinates';
  if (collectionId) url += `?collection_id=${collectionId}`;
  let res = await authenticatedFetch(url);
  if (!res.ok) throw await res.json().catch(() => ({ error: { message: `${res.status} ${res.statusText}` } }));
  return await res.json();
}

// People (with a sample face) and places to suggest in the search box, for a
// collection (null: all collections).
// Returns { people: [{ name, uuid, cluster_id }], places: [{ name }] }.
export async function getSearchSuggestions(collectionId) {
  const query = collectionId == null ? '' : `?collection_id=${encodeURIComponent(collectionId)}`;
  let res = await authenticatedFetch(`/api/getSearchSuggestions${query}`);
  if (!res.ok) throw await res.json().catch(() => ({ error: { message: `${res.status} ${res.statusText}` } }));
  return await res.json();
}
