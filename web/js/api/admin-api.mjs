// Admin operations (users, collections, frames, indexing, intakes)

import { authenticatedFetch } from '../authn.mjs';

// Standard error: attempt to parse the server's JSON error body.
// Falls back to { error: { message: '<status> <statusText>' } } if parsing fails.
function throwError(res) {
  return res.json()
    .catch(() => ({ error: { message: `${res.status} ${res.statusText}` } }))
    .then(body => { throw body; });
}

// --- Users ---

export async function getUsers() {
  let res = await authenticatedFetch('/api/admin/users');
  if (!res.ok) return throwError(res);
  return await res.json();
}

export async function createUser(username, password, role, email = '') {
  let res = await authenticatedFetch('/api/admin/users', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password, role, email })
  });
  if (!res.ok) return throwError(res);
  return await res.json();
}

// fields: any of { username, email, role }. Only the given fields change.
export async function updateUser(userId, fields) {
  let res = await authenticatedFetch(`/api/admin/users/${userId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fields)
  });
  if (!res.ok) return throwError(res);
}

// Sets a temporary password; the user must change it at next login.
export async function resetUserPassword(userId, password) {
  let res = await authenticatedFetch(`/api/admin/users/${userId}/reset-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password })
  });
  if (!res.ok) return throwError(res);
}

export async function setUserDisabled(userId, disabled) {
  let res = await authenticatedFetch(`/api/admin/users/${userId}/${disabled ? 'disable' : 'enable'}`, { method: 'POST' });
  if (!res.ok) return throwError(res);
}

export async function unlockUser(userId) {
  let res = await authenticatedFetch(`/api/admin/users/${userId}/unlock`, { method: 'POST' });
  if (!res.ok) return throwError(res);
}

export async function getUserTokens(userId) {
  let res = await authenticatedFetch(`/api/admin/users/${userId}/tokens`);
  if (!res.ok) return throwError(res);
  return await res.json();
}

export async function revokeUserToken(userId, tokenId) {
  let res = await authenticatedFetch(`/api/admin/users/${userId}/tokens/${tokenId}`, { method: 'DELETE' });
  if (!res.ok) return throwError(res);
}

// --- Frames ---

export async function getAllFrames() {
  let res = await authenticatedFetch('/api/admin/getAllFrames');
  if (!res.ok) return throwError(res);
  return await res.json();
}

export async function updateFrame(frameId, data) {
  let res = await authenticatedFetch(`/api/admin/updateFrame/${frameId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });
  if (!res.ok) return throwError(res);
}

export async function deleteFrame(frameId) {
  let res = await authenticatedFetch(`/api/admin/deleteFrame/${frameId}`, { method: 'DELETE' });
  if (!res.ok) return throwError(res);
}

export async function pauseFrame(frameId, resumeAtSchedule) {
  let res = await authenticatedFetch(`/api/admin/pauseFrame/${frameId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ resumeAtSchedule })
  });
  if (!res.ok) return throwError(res);
}

export async function resumeFrame(frameId) {
  let res = await authenticatedFetch(`/api/admin/resumeFrame/${frameId}`, { method: 'POST' });
  if (!res.ok) return throwError(res);
}

// Revokes the frame's token and keeps its configuration; the physical frame
// goes back to showing a pairing code.
export async function unpairFrame(frameId) {
  let res = await authenticatedFetch(`/api/admin/unpairFrame/${frameId}`, { method: 'POST' });
  if (!res.ok) return throwError(res);
}

// Pending pairing requests: [{ id, code, ip, user_agent, created_at, waiting }].
export async function getFrameRequests() {
  let res = await authenticatedFetch('/api/admin/getFrameRequests');
  if (!res.ok) return throwError(res);
  return await res.json();
}

// Approves a pairing request. Without attach_frame_id in data a new frame is
// created from it; with it, that existing frame is updated and re-paired.
// Resolves { frame_id }.
export async function approveFrameRequest(requestId, data) {
  let res = await authenticatedFetch(`/api/admin/approveFrameRequest/${requestId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });
  if (!res.ok) return throwError(res);
  return await res.json();
}

export async function rejectFrameRequest(requestId) {
  let res = await authenticatedFetch(`/api/admin/rejectFrameRequest/${requestId}`, { method: 'POST' });
  if (!res.ok) return throwError(res);
}

// Events for the Frames page: change signals ({type: 'requests' | 'frames'}),
// which make it refetch, and {type: 'current', frame_id, uuid} when an online
// frame is handed its next photo ({frame_id, uuid, album, date}), which updates
// that card's thumbnail and caption. Authenticated by the refreshToken cookie, like the
// pipeline stream.
export function openFrameEvents() {
  return new EventSource('/api/admin/frameEvents');
}

// --- Collections ---

export async function createCollection(payload) {
  let res = await authenticatedFetch('/api/admin/createNewCollection', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!res.ok) return throwError(res);
  return await res.json();
}

export async function updateCollection(collectionId, payload) {
  let res = await authenticatedFetch(`/api/admin/updateCollection/${collectionId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!res.ok) return throwError(res);
  return await res.json();
}

export async function startIndexing(collectionId) {
  let res = await authenticatedFetch(`/api/admin/startIndexingFirstTime?collection_id=${collectionId}`, {
    method: 'POST'
  });
  if (!res.ok) return throwError(res);
}

export async function listSubDirs(path) {
  let res = await authenticatedFetch(`/api/admin/listSubDirs?path=${encodeURIComponent(path)}`);
  if (!res.ok) return throwError(res);
  return await res.json();
}

/**
 * @param {string} path
 * @returns {Promise<boolean>} true if path exists
 */
export async function validatePath(path) {
  let res = await authenticatedFetch(`/api/admin/listSubDirs?path=${encodeURIComponent(path)}`);
  return res.ok;
}

export async function validateFolderPattern(pattern) {
  let res = await authenticatedFetch('/api/admin/validateFolderPattern', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pattern })
  });
  if (!res.ok) return throwError(res);
  return await res.json();
}

export async function scanForChanges(collectionId) {
  let res = await authenticatedFetch(`/api/admin/scanForChanges/${collectionId}`, { method: 'POST' });
  if (!res.ok) return throwError(res);
}

export async function startIntakeFileIndexing(collectionId, dir, staleDays = 0) {
  let res = await authenticatedFetch('/api/admin/startIntakeFileIndexing', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ collection_id: collectionId, dir, staleDays })
  });
  if (!res.ok) return throwError(res);
}

export async function setAllIntakeStatus(collectionId, status) {
  let res = await authenticatedFetch(`/api/admin/setAllIntakeStatus/${collectionId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status })
  });
  if (!res.ok) return throwError(res);
}

export async function setIntakeStatus(collectionId, intakeIndex, status) {
  let res = await authenticatedFetch(`/api/admin/setIntakeStatus/${collectionId}/${intakeIndex}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status })
  });
  if (!res.ok) return throwError(res);
}

// --- Indexer ---

// openPipelineEvents opens the per-stage live status SSE stream and returns the
// EventSource. The queue is the emitter: each message is a JSON
// { name, status: { pending, active, completed, failed, is_paused,
// max_concurrency, block_reason } } for one stage, pushed on every
// dispatch-cycle transition. On connect the server sends one snapshot per
// stage, so a freshly-opened page renders immediately; the stream is otherwise
// silent while the pipeline is idle. EventSource cannot set an Authorization
// header, so this authenticates via the refreshToken cookie (same-origin,
// sent automatically) which the server's auth middleware accepts.
export function openPipelineEvents() {
  return new EventSource('/api/admin/pipeline/events');
}

export async function getIndexerStatus() {
  let res = await authenticatedFetch('/api/admin/getIndexerStatus');
  if (!res.ok) return throwError(res);
  return await res.json();
}

export async function getIndexerErrors() {
  let res = await authenticatedFetch('/api/admin/getIndexerErrors');
  if (!res.ok) return throwError(res);
  return await res.json();
}

export async function pauseIndexer() {
  let res = await authenticatedFetch('/api/admin/pauseIndexer', { method: 'PUT' });
  if (!res.ok) return throwError(res);
}

export async function resumeIndexer() {
  let res = await authenticatedFetch('/api/admin/resumeIndexer', { method: 'PUT' });
  if (!res.ok) return throwError(res);
}

// --- Pipeline (per-stage controls) ---

// pauseStage / resumeStage / setStageConcurrency each return the updated
// single-stage status snapshot (same shape as an entry in getIndexerStatus's
// `stages` map).

export async function pauseStage(name) {
  let res = await authenticatedFetch(`/api/admin/pipeline/stages/${encodeURIComponent(name)}/pause`, { method: 'PUT' });
  if (!res.ok) return throwError(res);
  return await res.json();
}

export async function resumeStage(name) {
  let res = await authenticatedFetch(`/api/admin/pipeline/stages/${encodeURIComponent(name)}/resume`, { method: 'PUT' });
  if (!res.ok) return throwError(res);
  return await res.json();
}

export async function setStageConcurrency(name, n) {
  let res = await authenticatedFetch(`/api/admin/pipeline/stages/${encodeURIComponent(name)}/concurrency/${n}`, { method: 'PUT' });
  if (!res.ok) return throwError(res);
  return await res.json();
}

// --- Pipeline config (whole-config get / validate / apply) ---

// getPipelineConfig returns the current pipeline config JSON.
export async function getPipelineConfig() {
  let res = await authenticatedFetch('/api/admin/pipeline/config');
  if (!res.ok) return throwError(res);
  return await res.json();
}

// validatePipelineConfig checks a config without applying it. Resolves to the
// server's {valid:true} on success; throws the error body on failure.
export async function validatePipelineConfig(configText) {
  let res = await authenticatedFetch('/api/admin/pipeline/config/validate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: configText,
  });
  if (!res.ok) return throwError(res);
  return await res.json();
}

// applyPipelineConfig applies a whole config live (validate + apply + persist).
// Returns the applied per-stage status.
export async function applyPipelineConfig(configText) {
  let res = await authenticatedFetch('/api/admin/pipeline/config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: configText,
  });
  if (!res.ok) return throwError(res);
  return await res.json();
}

// --- Dashboard ---

export async function getDashboardStats() {
  let res = await authenticatedFetch('/api/admin/dashboard/stats');
  if (!res.ok) return throwError(res);
  return await res.json();
}

// --- Jobs ---

export async function getJobs() {
  let res = await authenticatedFetch('/api/admin/jobs');
  if (!res.ok) return throwError(res);
  return await res.json();
}

// --- Config ---

export async function getConfig() {
  let res = await authenticatedFetch('/api/admin/getConfig');
  if (!res.ok) return throwError(res);
  return await res.json();
}

export async function updateConfig(key, value) {
  let res = await authenticatedFetch('/api/admin/updateConfig', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, value })
  });
  if (!res.ok) return throwError(res);
}

// --- Collections (admin) ---

export async function getAllCollections() {
  let res = await authenticatedFetch('/api/admin/getAllCollections');
  if (!res.ok) return throwError(res);
  return await res.json();
}
