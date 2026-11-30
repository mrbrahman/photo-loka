// cherry-pick shoelace components
import 'shoelace/components/icon/icon.js';
import 'shoelace/components/icon-button/icon-button.js';
import 'shoelace/components/rating/rating.js';

import './components/pl-slide.js';
import './components/pl-slide-media.js';
import './components/pl-item-info.js';

import { getNextFrameItem, requestPairing, claimPairing } from './api/frame-api.mjs';

const IMAGE_DISPLAY_DURATION = 7000;
const EMPTY_PLAYLIST_RETRY = 30000;
const EMPTY_PLAYLIST_RETRY_SHOWING = 5000;

// request full screen
// document.documentElement.requestFullscreen();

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

function showPairing(code, note) {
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

  if (code) {
    const codeEl = document.createElement('div');
    codeEl.style.cssText = 'font-size: 6rem; font-weight: bold; letter-spacing: 0.3em; font-family: monospace;';
    codeEl.textContent = code;
    pairingEl.appendChild(codeEl);
  }

  const noteEl = document.createElement('div');
  noteEl.style.cssText = 'font-size: 1.25rem; opacity: 0.7; max-width: 80vw;';
  noteEl.textContent = note;
  pairingEl.appendChild(noteEl);
}

function hidePairing() {
  pairingEl?.remove();
  pairingEl = null;
}

function closePairEvents() {
  pairEvents?.close();
  pairEvents = null;
}

// Entry point, also the way back after the frame is unpaired. Asks the server
// for pairing; a browser that already holds a valid token goes straight to the
// slideshow.
async function start() {
  clearTimeout(retryTimer);
  closePairEvents();
  mode = 'pairing';

  let res;
  try {
    res = await requestPairing();
  } catch (err) {
    showPairing(null, err.busy
      ? 'Too many pairing requests right now. Retrying...'
      : 'Cannot reach the server. Retrying...');
    retryTimer = setTimeout(start, err.busy ? 30000 : 5000);
    return;
  }

  if (res.status === 'paired') {
    startSlideshow();
    return;
  }

  showPairing(res.code, 'Approve this frame in Photo-Loka under Admin > Frames. The code above should match.');
  listenForApproval();
}

// Waits for the admin's decision on this browser's request. The request stays
// alive on the server as long as this stream is open.
function listenForApproval() {
  claiming = false;
  pairEvents = new EventSource('/frame/pair/events');

  pairEvents.onmessage = async (event) => {
    const { type } = JSON.parse(event.data);
    if (type === 'approved') {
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
      showPairing(null, 'The pairing request was rejected. Reload this page to try again.');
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
  document.querySelectorAll('pl-slide').forEach(slide => slide.remove());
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
      let currentSlide = document.querySelector('pl-slide[data-visible]');
      if (currentSlide?.item?.data?.type?.startsWith('image')) {
        scheduleLoop(IMAGE_DISPLAY_DURATION);
      } else {
        loop();
      }
    }
  };
  
  eventSource.onmessage = (event) => {
    const data = JSON.parse(event.data);
    
    if (data.type === 'resume') {
      console.log('Resume signal received from server');
      if (paused) {
        paused = false;
        clearError();
        requestWakeLock();
        let currentSlide = document.querySelector('pl-slide[data-visible]');
        if (currentSlide?.item?.data?.type?.startsWith('image')) {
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
    const res = await requestPairing();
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
      const showing = document.querySelector('pl-slide[data-visible]');
      if (!showing) showError('No items to show yet');
      scheduleLoop(showing ? EMPTY_PLAYLIST_RETRY_SHOWING : EMPTY_PLAYLIST_RETRY);
      return;
    }
    // Create new slide, initially hidden
    let slide = Object.assign(document.createElement('pl-slide'), {
      albumname: data.album,
      item: data.item,
      slideshowMode: true
    });
    slide.style.opacity = '0';

    slide.dataset.type = data.item.data.type;

    slide.addEventListener('pl-slide-ready', () => {
      // Fade out and remove old slide
      let oldSlide = document.querySelector('pl-slide[data-visible]');
      if (oldSlide) {
        oldSlide.style.transition = 'opacity 0.5s';
        oldSlide.style.opacity = '0';
        setTimeout(() => oldSlide.remove(), 500);
      }
      // Fade in new slide
      slide.dataset.visible = 'true';
      slide.style.transition = 'opacity 0.5s';
      slide.style.opacity = '1';

      // For images, advance after 4 seconds
      if (data.item.data.type.startsWith('image')) {
        // While paused, the resume handler arms the timer.
        if (!paused) scheduleLoop(IMAGE_DISPLAY_DURATION);
      } else if (data.item.data.type.startsWith('video')) {
        // For videos, advance when video ends
        slide.addEventListener('pl-slideshow-video-ended', loop, { once: true });
      } 
    }, { once: true });


    document.body.appendChild(slide);
    if(data.item.data.type.startsWith('video')){
      slide.play = true;
    }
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
    let currentSlide = document.querySelector('pl-slide[data-visible]');
    if (currentSlide) {
      // For images, restart the timer
      if (currentSlide.item?.data?.type?.startsWith('image')) {
        scheduleLoop(IMAGE_DISPLAY_DURATION);
      }
    } else {
      // No current slide, start fresh
      // Would the flow ever come here?
      loop();
    }
  }
});

requestWakeLock();
start();

