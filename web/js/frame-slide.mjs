// The slide shown by the frame page: one image or video filling the screen with
// the album date and name in a corner. Plain DOM with no dependencies on the
// rest of the app's components (see frame.html for its styles).
//
// createFrameSlide() builds the element. It dispatches these events on it:
//   slide-ready        the media has loaded and can be shown
//   slide-video-ended  a video finished playing
//   slide-error        the media could not be loaded
// attachSlide() adds it to the page (and starts a video loading). startSlide()
// is called when the slide becomes visible. disposeSlide() removes it and
// releases its media; always use it instead of el.remove().

import { imageUrl, videoUrl } from './media-urls.mjs';
import { formatDayHeader } from './album-path.mjs';
import { drift } from './drift.mjs';

// albumName: album shown in the overlay; item: { albumDate, data: { id, type } }
export function createFrameSlide({ albumName, item }) {
  const el = document.createElement('div');
  el.className = 'frame-slide';
  el.dataset.type = item.data.type;
  // Listeners on document are removed with this when the slide is disposed.
  el._abort = new AbortController();

  const media = document.createElement('div');
  media.className = 'frame-media';

  if (item.data.type.startsWith('image')) {
    const img = document.createElement('img');
    img.onload = () => el.dispatchEvent(new Event('slide-ready'));
    img.onerror = () => el.dispatchEvent(new Event('slide-error'));
    img.src = imageUrl(item.data.id);
    media.appendChild(img);

  } else if (item.data.type.startsWith('video')) {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.src = videoUrl(item.data.id);
    video.addEventListener('canplay', () => el.dispatchEvent(new Event('slide-ready')), { once: true });
    video.addEventListener('ended', () => el.dispatchEvent(new Event('slide-video-ended')));
    video.addEventListener('error', () => {
      // Tearing a disposed video down can raise a stray error; ignore it.
      if (!el._disposed) el.dispatchEvent(new Event('slide-error'));
    });

    // A hidden page pauses its video and a visible one resumes it.
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) video.pause();
      else playVideo(video);
    }, { signal: el._abort.signal });

    media.appendChild(video);

  } else {
    // Not something the frame can show (the server only sends image and video).
    queueMicrotask(() => el.dispatchEvent(new Event('slide-error')));
  }

  const overlay = document.createElement('div');
  overlay.className = 'frame-overlay';
  const date = document.createElement('div');
  date.textContent = item.albumDate ? formatDayHeader(item.albumDate) : '';
  const album = document.createElement('div');
  album.className = 'frame-album';
  album.textContent = albumName || '';
  overlay.append(date, album);

  el.append(media, overlay);
  return el;
}

// Plays a video. The browser may refuse unmuted playback without user
// interaction (autoplay policy); a silent video beats a frozen frame, so retry
// muted.
function playVideo(video) {
  video.play().catch(() => {
    video.muted = true;
    video.play().catch(() => video.dispatchEvent(new Event('error')));
  });
}

// Adds the slide to the page. A video starts playing now, hidden: with
// preload=metadata the browser does not buffer it (so never fires canplay)
// until it is asked to play.
export function attachSlide(el) {
  document.body.appendChild(el);
  const video = el.querySelector('video');
  if (video) playVideo(video);
}

// Call when the slide becomes visible: images start their slow zoom and pan,
// lasting motionMs. Videos need nothing.
export function startSlide(el, motionMs) {
  const img = el.querySelector('img');
  if (img) drift(img, motionMs);
}

// Removes the slide and frees its media and listeners.
export function disposeSlide(el) {
  el._disposed = true;
  el._abort?.abort();
  const video = el.querySelector('video');
  if (video) {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
  el.remove();
}
