// The frame page: a browser used as a digital photo frame (served at
// /frame.html). The server side is internal/frames.
//
// The page has no dependencies on the rest of the app's components (or on any
// CDN): slides are plain DOM built by frame-slide.mjs.
//
// Lifecycle (the `mode` variable):
//   starting -> start() asks the server where this browser stands
//     (GET /frame/pair/status), which starts nothing:
//     - it already holds a valid token cookie -> startSlideshow()
//     - it has a pairing request waiting (e.g. after a reload) -> mode
//       'pairing': the request's code is shown
//     - neither -> mode 'pairing': a "Request access" button is shown. Only
//       pressing it asks for pairing (POST /frame/pair/request), which
//       notifies the admins; merely opening the page, being unpaired or
//       deleted never does. A kiosk has its pairing done once at setup, while
//       a keyboard is attached; its token cookie then lasts.
//     In 'pairing' with a code, listenForApproval() waits on
//     /frame/pair/events until an admin approves it (Admin > Frames); then
//     claimPairing() makes the server set the token cookie and
//     startSlideshow() runs. A rejected request goes back to the button.
//   running -> loop() fetches the next item (GET /frame/getNext) and shows it;
//     /frame/events delivers pause, resume and unpaired. goUnpaired() tears the
//     slideshow down and returns to pairing when the server stops recognising
//     the frame (unpaired or deleted by an admin).
//
// Events from the server (JSON in the data field of each SSE message):
//   /frame/events:       connected, pause, resume, unpaired, reload
//   /frame/pair/events:  connected, approved, rejected
// `reload` (the server rebuilt the playlist) is ignored on purpose: the next
// getNext already returns an item from the new playlist.
// `connected` carries the server's version and the web app version it serves;
// see "Updates" below.
//
// The rest of the file, in order: fullscreen on a gesture, hiding the mouse
// pointer, the pairing screen, the slideshow loop, and the page lifecycle
// handlers.
import { getNextFrameItem, getPairingStatus, requestPairing, claimPairing } from './api/frame-api.mjs';
import { createFrameSlide, attachSlide, startSlide, disposeSlide } from './frame-slide.mjs';

const IMAGE_DISPLAY_DURATION = 7000;
// Length of the dissolve between slides (the fade-in, and how long the old
// slide stays underneath before it is removed).
const TRANSITION_MS = 1500;
// How long an image keeps zooming and panning: its time on screen (the display
// time plus the next slide's dissolve over it), plus slack for the next slide's
// fetch and load, so the motion does not stall before it is replaced.
const DRIFT_SLACK_MS = 2000;
const MOTION_MS = IMAGE_DISPLAY_DURATION + TRANSITION_MS + DRIFT_SLACK_MS;
// Wait before trying the next item when an item's media fails to load.
const SKIP_BROKEN_MS = 3000;
const EMPTY_PLAYLIST_RETRY = 30000;
const EMPTY_PLAYLIST_RETRY_SHOWING = 5000;
// How often to ask the browser to check for a new service worker (it does so
// itself only about once a day).
const UPDATE_CHECK_MS = 60 * 60 * 1000;
// How long the "Frame reloaded" notice stays on screen after an automatic reload.
const RELOAD_NOTICE_MS = 6000;
// Never reload twice within this time, whatever the triggers say.
const RELOAD_GUARD_MS = 30 * 1000;

// Register the app's service worker (same registration the main app makes) so
// the frame can be installed as an app (see frame-manifest.json). Installed,
// it opens fullscreen with no gesture. The worker is not needed to run.
//
// It is also how a new app version is noticed: when a new worker takes control
// of a page that was already controlled, the page asks to reload (see "Updates"
// below). A first-time registration also fires controllerchange (the worker
// claims the page) and must not reload. Service workers exist only on HTTPS or
// localhost, so over plain HTTP the server-version check is the only trigger.
if ('serviceWorker' in navigator) {
  const wasControlled = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (wasControlled) requestReload('new app version');
  });
  navigator.serviceWorker.register('/sw.mjs')
    .then(registration => {
      setInterval(() => registration.update().catch(() => {}), UPDATE_CHECK_MS);
    })
    .catch(err => {
      console.warn('Service worker registration failed', err);
    });
}

// Fullscreen in a browser tab needs a user gesture, so a click or an Enter or
// Space key press (a TV remote's select button sends Enter) requests it. This
// also brings the page back into fullscreen after leaving it with Esc or Back:
// to stay out, do not click the page. Skipped when the API is missing (iPhone
// Safari) or when the page already runs as an installed fullscreen app.
function setupFullscreenOnGesture() {
  const el = document.documentElement;
  if (!el.requestFullscreen || window.matchMedia('(display-mode: fullscreen)').matches) {
    return;
  }

  const enter = () => {
    if (document.fullscreenElement) return;
    // A refused request is simply retried on the next gesture.
    el.requestFullscreen().catch(() => {});
  };

  // click follows the events that grant user activation (mousedown, touchend),
  // and its window is long enough to call requestFullscreen from.
  window.addEventListener('click', enter, true);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') enter();
  }, true);
}

// In fullscreen (a tab, or the installed app) hide the mouse pointer after a
// few seconds without movement, and show it again as soon as the mouse moves.
//
// The pointer is hidden by laying an invisible full-screen element with
// cursor:none over the page. Setting cursor:none through a class is not enough:
// Chrome re-evaluates the pointer only when the mouse moves or the element under
// it changes, so a stationary pointer would stay visible until the next slide
// replaced the element beneath it. Adding the shield changes the element under
// the pointer, which makes the browser apply cursor:none at once, and removing
// it brings the pointer back.
const CURSOR_HIDE_DELAY = 3000;

function setupCursorAutoHide() {
  const shield = document.createElement('div');
  shield.style.cssText = 'position: fixed; inset: 0; z-index: 2147483647; cursor: none;';
  let timer = null;

  const inFullscreen = () => Boolean(document.fullscreenElement) ||
    window.matchMedia('(display-mode: fullscreen)').matches;

  const arm = () => {
    clearTimeout(timer);
    shield.remove();
    if (inFullscreen()) {
      timer = setTimeout(() => document.body.appendChild(shield), CURSOR_HIDE_DELAY);
    }
  };

  let mouseSeen = false;
  // Only a real mouse arms it (touch screens have no pointer to hide). Browsers
  // also fire a move without real movement, e.g. when the shield or a new slide
  // appears under a resting pointer; that must not bring the pointer back.
  window.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' || (e.movementX === 0 && e.movementY === 0)) return;
    mouseSeen = true;
    arm();
  });
  document.addEventListener('fullscreenchange', () => {
    if (mouseSeen) arm();
  });
}

let paused = false;
let itemTimer = null;
let errorDiv = null;
let eventSource = null;
let wakeLock = null;

// 'starting' | 'pairing' | 'running'. The slideshow loop and the visibility
// handler only act while 'running'.
let mode = 'starting';
let pairingEl = null;
let pairEvents = null;
let retryTimer = null;
let claiming = false;
let fetching = false;

// The only way to arm the advance timer: replaces any pending one, so two
// timers can never run side by side (e.g. a slide that finishes loading while
// the frame is paused, then a resume).
function scheduleLoop(ms) {
  clearTimeout(itemTimer);
  itemTimer = setTimeout(loop, ms);
}

// --- Updates ---
//
// A frame is rarely reloaded, so it would run old code (and a possibly
// incompatible one) for weeks. Two things tell it that a new version exists:
//  - the server's version in the "connected" event of its event streams: a
//    different one than the page first saw means the server restarted, which a
//    new release always does (see serverVersion in internal/frames);
//  - a new service worker taking control (above).
// Either asks for a reload. It happens at the end of the current slide so a
// photo is not cut short and a video plays to its end, or at once when nothing
// is playing.

let serverVersion = null;   // version of the server this page first connected to
let reloadPending = false;
let reloadReason = '';
// sessionStorage key carrying the reason across the reload, so the next page
// can tell the user what happened (see reportLoad).
const RELOAD_REASON_KEY = 'frameReloadReason';

// Resolves with the app version the server reported in the first "connected"
// event (null if it sent none). Used by reportLoad when there is no service
// worker to ask.
let resolveFirstConnected;
const firstConnected = new Promise(resolve => { resolveFirstConnected = resolve; });

// Handles the "connected" event of the frame and pairing streams.
function onConnected(data) {
  resolveFirstConnected(data.app ?? null);
  checkServerVersion(data.version);
}

function checkServerVersion(version) {
  if (!version) return;
  if (serverVersion === null) {
    serverVersion = version;
  } else if (version !== serverVersion) {
    requestReload('server restarted');
  }
}

function requestReload(reason) {
  if (reloadPending) return;
  console.log('Reload requested:', reason);
  reloadPending = true;
  reloadReason = reason;

  const idle = paused || mode !== 'running' || !document.querySelector('.frame-slide[data-visible]');
  if (idle) reloadNow();
  // Otherwise loop() reloads when it is time for the next slide.
}

let reloadTimer = null;

function reloadNow() {
  // After a reload that was served by the old service worker, the new one takes
  // over moments later and asks again; wait out the guard rather than loop.
  // (sessionStorage can be unavailable; then there is no guard.)
  let last = 0;
  try { last = Number(sessionStorage.getItem('frameReloadedAt') || 0); } catch (e) { /* no guard */ }
  const wait = RELOAD_GUARD_MS - (Date.now() - last);
  if (wait > 0) {
    if (!reloadTimer) reloadTimer = setTimeout(() => { reloadTimer = null; reloadNow(); }, wait);
    return;
  }
  try {
    sessionStorage.setItem('frameReloadedAt', String(Date.now()));
    sessionStorage.setItem(RELOAD_REASON_KEY, reloadReason);
  } catch (e) { /* no guard, no notice */ }
  location.reload();
}

// A promise that resolves to null after ms (for use with Promise.race).
const after = (ms) => new Promise(resolve => setTimeout(() => resolve(null), ms));

// The app version, as reported by the service worker (the VERSION in sw.mjs), or
// null if there is none (plain HTTP, or registration failed). reportLoad then
// falls back to the version the server sends.
async function appVersion() {
  if (!('serviceWorker' in navigator)) return null;
  try {
    const registration = await Promise.race([navigator.serviceWorker.ready, after(2000)]);
    if (!registration?.active) return null;
    return await Promise.race([
      new Promise(resolve => {
        const channel = new MessageChannel();
        channel.port1.onmessage = (e) => resolve(e.data?.version ?? null);
        registration.active.postMessage({ type: 'getVersion' }, [channel.port2]);
      }),
      after(2000),
    ]);
  } catch (e) {
    return null;
  }
}

// Logs the app version on every load. After an automatic reload (see above) it
// also shows a short notice on screen, so you can tell that the frame picked up
// new code.
async function reportLoad() {
  // Without a service worker (plain HTTP) the server reports the version it
  // serves in the first "connected" event. With no service worker there is no
  // cached code, so that is the code this page loaded.
  let version = await appVersion();
  if (!version) version = await Promise.race([firstConnected, after(5000)]);
  console.log('Frame loaded: app', version ?? 'unknown');

  let reason = null;
  try {
    reason = sessionStorage.getItem(RELOAD_REASON_KEY);
    sessionStorage.removeItem(RELOAD_REASON_KEY);
  } catch (e) { /* no notice */ }
  if (!reason) return;

  const notice = document.createElement('div');
  notice.textContent = `Frame reloaded (${reason}${version ? ', app ' + version : ''})`;
  notice.style.cssText = 'position: fixed; bottom: 16px; left: 50%; transform: translateX(-50%); ' +
    'z-index: 2147483646; padding: 8px 16px; border-radius: 8px; background: rgba(0, 0, 0, 0.7); ' +
    'color: white; font: 14px system-ui, sans-serif; transition: opacity 1s;';
  document.body.appendChild(notice);
  setTimeout(() => { notice.style.opacity = '0'; }, RELOAD_NOTICE_MS);
  setTimeout(() => notice.remove(), RELOAD_NOTICE_MS + 1000);
}

// Keeps the screen awake while photos are showing. The Wake Lock API exists
// only in secure contexts (HTTPS or localhost): over plain http://<server-ip>
// navigator.wakeLock is undefined, the request is silently skipped and the
// device's own screen timeout applies. The browser also drops the lock whenever
// the page is hidden, so it is requested again when the page becomes visible.
async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    }
  } catch (e) { /* silently ignore */ }
}

function releaseWakeLock() {
  if (wakeLock) {
    wakeLock.release();
    wakeLock = null;
  }
}

async function fetchNextItem() {
  return await getNextFrameItem();
}

function showError(message) {
  clearError();
  errorDiv = document.createElement('div');
  errorDiv.textContent = message;
  errorDiv.style.cssText = 'position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%); background: rgba(0,0,0,0.8); color: white; padding: 20px; border-radius: 8px; z-index: 9999;';
  document.body.appendChild(errorDiv);
}

function clearError() {
  if (errorDiv) {
    errorDiv.remove();
    errorDiv = null;
  }
}

// --- Pairing ---

// What the frame shows while waiting for an admin to approve its request.
const WAIT_NOTE = 'Approve this frame in Photo-Loka under Admin > Frames. The code above should match.';

// The full-screen pairing screen, emptied and given its title.
function pairingScreen() {
  if (!pairingEl) {
    pairingEl = document.createElement('div');
    pairingEl.style.cssText = 'position: fixed; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1.5rem; background: black; color: white; font-family: sans-serif; text-align: center; z-index: 10000;';
    document.body.appendChild(pairingEl);
  }
  pairingEl.replaceChildren();

  const title = document.createElement('div');
  title.style.cssText = 'font-size: 2rem; opacity: 0.8;';
  title.textContent = 'Pair this frame';
  pairingEl.appendChild(title);
  return pairingEl;
}

function addPairingNote(screen, note) {
  const noteEl = document.createElement('div');
  noteEl.style.cssText = 'font-size: 1.25rem; opacity: 0.7; max-width: 80vw;';
  noteEl.textContent = note;
  screen.appendChild(noteEl);
}

// The pairing code (when there is one) and a note.
function showPairing(code, note) {
  const screen = pairingScreen();

  if (code) {
    const codeEl = document.createElement('div');
    codeEl.style.cssText = 'font-size: 6rem; font-weight: bold; letter-spacing: 0.3em; font-family: monospace;';
    codeEl.textContent = code;
    screen.appendChild(codeEl);
  }

  addPairingNote(screen, note);
}

// The screen of a browser that is not paired and has no request waiting: a note
// and a "Request access" button. Pressing it makes the request and notifies the
// admins. The button takes focus, so Enter, Space or a TV remote's select key
// works without a pointer.
function showRequestAccess(note) {
  const screen = pairingScreen();
  addPairingNote(screen, note);

  const button = document.createElement('button');
  button.textContent = 'Request access';
  button.style.cssText = 'font-size: 1.75rem; padding: 0.9rem 2.5rem; border-radius: 12px; border: 2px solid white; background: white; color: black; cursor: pointer;';
  button.addEventListener('click', async () => {
    button.disabled = true;
    button.textContent = 'Requesting...';
    try {
      const res = await requestPairing();
      if (res.status === 'paired') {
        startSlideshow();
        return;
      }
      showPairing(res.code, WAIT_NOTE);
      listenForApproval();
    } catch (err) {
      showRequestAccess(err.busy
        ? 'Too many pairing requests right now. Try again in a few minutes.'
        : 'Cannot reach the server. Try again.');
    }
  });
  screen.appendChild(button);
  button.focus();
}

function hidePairing() {
  pairingEl?.remove();
  pairingEl = null;
}

function closePairEvents() {
  pairEvents?.close();
  pairEvents = null;
}

// Entry point, also the way back after the frame is unpaired. Finds out where
// this browser stands (which starts nothing): a browser that holds a valid token
// goes straight to the slideshow, one with a request waiting shows its code, and
// any other shows the "Request access" button.
async function start() {
  clearTimeout(retryTimer);
  closePairEvents();
  mode = 'pairing';

  let res;
  try {
    res = await getPairingStatus();
  } catch (err) {
    showPairing(null, 'Cannot reach the server. Retrying...');
    retryTimer = setTimeout(start, 5000);
    return;
  }

  if (res.status === 'paired') {
    startSlideshow();
  } else if (res.status === 'none') {
    showRequestAccess('Press the button to ask the admin for access.');
  } else {
    showPairing(res.code, WAIT_NOTE);
    listenForApproval();
  }
}

// Waits for the admin's decision on this browser's request. The request stays
// alive on the server as long as this stream is open.
function listenForApproval() {
  claiming = false;
  pairEvents = new EventSource('/frame/pair/events');

  pairEvents.onmessage = async (event) => {
    const data = JSON.parse(event.data);
    const type = data.type;
    if (type === 'connected') {
      onConnected(data);
    } else if (type === 'approved') {
      if (claiming) return;
      claiming = true;
      closePairEvents();
      if (await claimPairing()) {
        startSlideshow();
      } else {
        retryTimer = setTimeout(start, 3000);
      }
    } else if (type === 'rejected') {
      closePairEvents();
      showRequestAccess('The request was rejected. You can ask again.');
    }
  };

  pairEvents.onerror = () => {
    // CLOSED means the server refused the stream (request expired or server
    // restarted): ask again. While CONNECTING the browser retries by itself.
    if (pairEvents && pairEvents.readyState === EventSource.CLOSED) {
      closePairEvents();
      retryTimer = setTimeout(start, 3000);
    }
  };
}

function startSlideshow() {
  hidePairing();
  mode = 'running';
  paused = false;
  setupSSE();
  requestWakeLock();
  loop();
}

// The server no longer recognizes this frame (unpaired, deleted or token
// rejected): tear down the slideshow and go back to pairing.
function goUnpaired() {
  if (mode !== 'running') return;
  mode = 'pairing';
  eventSource?.close();
  eventSource = null;
  if (itemTimer) {
    clearTimeout(itemTimer);
    itemTimer = null;
  }
  clearError();
  paused = false;
  document.querySelectorAll('.frame-slide').forEach(disposeSlide);
  start();
}

function setupSSE() {
  eventSource?.close();
  eventSource = new EventSource('/frame/events');
  
  eventSource.onopen = () => {
    console.log('SSE connection opened');
    // If we were paused due to server being down, resume
    if (paused) {
      console.log('Server reconnected, resuming slideshow');
      paused = false;
      clearError();
      requestWakeLock();
      let currentSlide = document.querySelector('.frame-slide[data-visible]');
      if (currentSlide?.dataset.type?.startsWith('image')) {
        scheduleLoop(IMAGE_DISPLAY_DURATION);
      } else {
        loop();
      }
    }
  };
  
  eventSource.onmessage = (event) => {
    const data = JSON.parse(event.data);
    
    if (data.type === 'connected') {
      onConnected(data);
    } else if (data.type === 'resume') {
      console.log('Resume signal received from server');
      if (paused) {
        paused = false;
        clearError();
        requestWakeLock();
        let currentSlide = document.querySelector('.frame-slide[data-visible]');
        if (currentSlide?.dataset.type?.startsWith('image')) {
          scheduleLoop(IMAGE_DISPLAY_DURATION);
        } else {
          loop();
        }
      }
    } else if (data.type === 'unpaired') {
      console.log('Unpaired by server');
      goUnpaired();
    } else if (data.type === 'pause') {
      console.log('Pause signal received from server');
      if (!paused) {
        paused = true;
        releaseWakeLock();
        if (itemTimer) {
          clearTimeout(itemTimer);
          itemTimer = null;
        }
        showError('Frame paused');
      }
    }
  };
  
  eventSource.onerror = (err) => {
    // Browser automatically reconnects, just log once
    if (eventSource.readyState === EventSource.CONNECTING) {
      console.log('SSE reconnecting...');
    } else if (eventSource.readyState === EventSource.CLOSED) {
      console.error('SSE connection closed, will retry...');
      eventSource.close();
      setTimeout(reconnectSSE, 3000);
    }
  };
}

// After the event stream closes: reconnect, unless the server no longer knows
// this frame (a refused stream is also what a revoked token looks like).
async function reconnectSSE() {
  if (mode !== 'running') return;
  try {
    const res = await getPairingStatus();
    if (res.status !== 'paired') {
      goUnpaired();
      return;
    }
  } catch (err) {
    // Server unreachable (e.g. restarting): try again shortly.
    setTimeout(reconnectSSE, 3000);
    return;
  }
  setupSSE();
}

function loop(){
  if (paused || mode !== 'running' || fetching) return;

  // Time for the next slide, and a new version is waiting: reload instead.
  if (reloadPending) {
    reloadNow();
    return;
  }

  clearTimeout(itemTimer);
  itemTimer = null;
  clearError();

  fetching = true;
  fetchNextItem()
  .finally(() => { fetching = false; })
  .then(data => {
    // The server answers null when the frame's playlist is empty (its search
    // matches nothing, or it is being rebuilt). Show a notice and ask again
    // later instead of crashing on the missing item.
    if (!data) {
      // Keep a photo that is already on screen and retry soon; with nothing on
      // screen, say why and retry less often.
      const showing = document.querySelector('.frame-slide[data-visible]');
      if (!showing) showError('No items to show yet');
      scheduleLoop(showing ? EMPTY_PLAYLIST_RETRY_SHOWING : EMPTY_PLAYLIST_RETRY);
      return;
    }
    // Create new slide, initially hidden
    const slide = createFrameSlide({ albumName: data.album, item: data.item });

    slide.addEventListener('slide-ready', () => {
      // Dissolve: the new slide fades in on top of the old one, which stays
      // fully opaque underneath (no dip to black) and is removed once the new
      // slide is fully visible. Slides are stacked by the .frame-slide rule in
      // frame.html; the old one no longer counts as the current slide.
      let oldSlide = document.querySelector('.frame-slide[data-visible]');
      if (oldSlide) {
        oldSlide.removeAttribute('data-visible');
        setTimeout(() => disposeSlide(oldSlide), TRANSITION_MS);
      }
      slide.dataset.visible = 'true';
      void slide.offsetWidth; // commit opacity 0 so the transition below runs
      slide.style.transition = `opacity ${TRANSITION_MS}ms`;
      slide.style.opacity = '1';
      startSlide(slide, MOTION_MS);

      if (data.item.data.type.startsWith('image')) {
        // While paused, the resume handler arms the timer.
        if (!paused) scheduleLoop(IMAGE_DISPLAY_DURATION);
      } else if (data.item.data.type.startsWith('video')) {
        // For videos, advance when video ends
        slide.addEventListener('slide-video-ended', loop, { once: true });
      }
    }, { once: true });

    // Media that cannot be loaded: drop the slide (whatever is on screen stays)
    // and move on to the next item.
    slide.addEventListener('slide-error', () => {
      console.error('Failed to load media for', data.item.data.id);
      disposeSlide(slide);
      scheduleLoop(SKIP_BROKEN_MS);
    }, { once: true });

    attachSlide(slide);
  })
  .catch(err => {
    console.error('Failed to fetch next item:', err);
    if (err.unpaired) {
      goUnpaired();
      return;
    }
    paused = true;
    showError(err.message || 'Something went wrong while fetching the next item.');
  });
}

// Pause when page becomes hidden
document.addEventListener('visibilitychange', () => {
  if (mode !== 'running') return;
  // console.log(`${(new Date()).toTimeString()} Visibility changed: ${document.hidden ? 'hidden' : 'visible'}`);
  if (document.hidden) {
    paused = true;
    releaseWakeLock();
    if (itemTimer) {
      clearTimeout(itemTimer);
      itemTimer = null;
    }

  } else if (paused) {
    paused = false;
    requestWakeLock();
    let currentSlide = document.querySelector('.frame-slide[data-visible]');
    if (currentSlide) {
      // For images, restart the timer
      if (currentSlide.dataset.type?.startsWith('image')) {
        scheduleLoop(IMAGE_DISPLAY_DURATION);
      }
    } else {
      // No current slide, start fresh
      // Would the flow ever come here?
      loop();
    }
  }
});

reportLoad();
setupFullscreenOnGesture();
setupCursorAutoHide();
requestWakeLock();
start();

