import { notify, showConfirmDialog, escapeHtml, timeAgo } from '../utils.mjs';
import { formatDayHeader } from '../album-path.mjs';
import { deleteFrame, pauseFrame, resumeFrame, unpairFrame } from '../api/admin-api.mjs';

import sheet from "./styles/pl-frame-item.css" with { type: "css" };

// One frame, read-only. Settings are edited in the shared pl-frame-dialog
// (this card fires `pl-frame-edit`). Actions (pause, resume, unpair, delete)
// call the server and then fire `pl-frame-changed`; the manager refetches, so
// what the card shows always comes from the server, never from local patching.
class PlFrameItem extends HTMLElement {
  #data = {};
  #collectionName = '';
  #shownId = null;   // photo whose thumbnail is on the tile
  #wantedId = null;  // photo whose thumbnail is being loaded for the tile

  static template = document.createElement('template');
  static {
    this.template.innerHTML = // html
    `
      <div class="card">
        <div class="main">
          <div class="title" id="title"></div>
          <div class="badges">
            <sl-badge id="state-badge" pill></sl-badge>
            <sl-badge id="conn-badge" pill></sl-badge>
          </div>
          <div class="meta" id="collection"></div>
          <div class="meta mono" id="search"></div>
          <div class="meta" id="seen"></div>
          <div class="meta" id="showing"></div>
        </div>
        <div class="actions">
          <sl-icon-button id="pause-btn" name="pause-circle" label="Pause" title="Pause"></sl-icon-button>
          <sl-icon-button id="resume-btn" name="play-circle" label="Resume" title="Resume"></sl-icon-button>
          <sl-icon-button id="edit-btn" name="pencil" label="Edit" title="Edit"></sl-icon-button>
          <sl-icon-button id="unpair-btn" name="link-45deg" label="Unpair" title="Unpair"></sl-icon-button>
          <sl-icon-button id="delete-btn" name="trash" label="Delete" title="Delete" class="danger"></sl-icon-button>
        </div>
        <div class="screen">
          <div class="tile" id="tile">
            <img id="tile-img" alt="" hidden>
            <sl-icon id="tile-icon" name="image"></sl-icon>
          </div>
          <div class="caption" id="caption"></div>
        </div>
      </div>
    `;
  }

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this.shadowRoot.adoptedStyleSheets = [sheet];
  }

  set data(value) {
    this.#data = value;
    if (this.shadowRoot.firstChild) this.#updateDisplay();
  }

  get data() {
    return this.#data;
  }

  set collectionName(value) {
    this.#collectionName = value;
    if (this.shadowRoot.firstChild) this.#updateDisplay();
  }

  connectedCallback() {
    this.shadowRoot.appendChild(this.constructor.template.content.cloneNode(true));
    this.#updateDisplay();
    this.#setupEventListeners();
  }

  // Re-renders relative times ("5 minutes ago") without new data.
  refresh() {
    if (this.shadowRoot.firstChild) this.#updateDisplay();
  }

  #el(id) { return this.shadowRoot.getElementById(id); }

  #updateDisplay() {
    const d = this.#data;
    const manual = d.manualPause?.paused;
    const auto = d.autoPause?.paused;

    this.#el('title').textContent = d.frame_name || 'Unnamed frame';
    this.#el('collection').textContent = this.#collectionName || 'All collections';
    this.#el('search').textContent = d.search_str || '';

    const state = this.#el('state-badge');
    const conn = this.#el('conn-badge');
    if (!d.paired) {
      state.variant = 'neutral';
      state.textContent = 'Not paired';
      conn.hidden = true;
    } else {
      if (manual) {
        state.variant = 'warning';
        state.textContent = `Paused (${d.manualPause.resumeAtSchedule ? 'auto-resume' : 'manual-resume'})`;
      } else if (auto) {
        state.variant = 'warning';
        state.textContent = 'Paused (daily range)';
      } else {
        state.variant = 'success';
        state.textContent = 'Active';
      }
      conn.hidden = false;
      conn.variant = d.online ? 'success' : 'neutral';
      conn.textContent = d.online ? 'Online' : 'Offline';
    }

    const seen = this.#el('seen');
    seen.textContent = !d.paired ? 'Waiting for a device to pair'
      : d.online ? `${d.numItems ?? 0} items`
      : d.lastSeen ? `Last seen ${timeAgo(d.lastSeen)}`
      : 'Not seen since the server started';

    this.#el('pause-btn').hidden = !d.paired || manual || auto;
    this.#el('resume-btn').hidden = !manual;
    this.#el('unpair-btn').hidden = !d.paired;

    this.#updateTile();
  }

  // Called with each new photo of this frame ({uuid, album, date}), from the
  // admin event stream.
  setCurrent(photo) {
    if (!this.#data.paired) return;
    this.#data.current = photo;
    this.#updateTile();
  }

  // The tile is a small "screen": the photo the frame is showing, captioned
  // "Now showing", or a dark screen with an icon and a caption saying why there
  // is no photo. The server sends `current` only for frames that are online.
  #updateTile() {
    const d = this.#data;
    const photo = d.paired ? d.current : null;

    let icon = 'image', caption = 'Waiting';
    if (!d.paired) { icon = 'link-45deg'; caption = 'Not paired'; }
    else if (photo) { caption = 'Now showing'; }
    else if (!d.online) { icon = 'power'; caption = 'Offline'; }
    this.#el('caption').textContent = caption;
    this.#el('tile-icon').name = icon;

    // Where the photo is from, in the details.
    const showing = this.#el('showing');
    const when = photo?.date ? formatDayHeader(photo.date) : '';
    showing.textContent = [photo?.album, when].filter(Boolean).join(' \u00b7 ');
    showing.hidden = !showing.textContent;

    this.#showThumbnail(photo?.uuid);
  }

  // Shows the thumbnail of the photo with this uuid on the tile, or the dark
  // screen for none. A new photo is loaded in the background and swapped in when
  // it is ready, so the tile never goes blank between photos.
  #showThumbnail(uuid) {
    const img = this.#el('tile-img');
    const icon = this.#el('tile-icon');
    this.#wantedId = uuid || null;

    if (!uuid) {
      img.hidden = true;
      img.removeAttribute('src');
      icon.hidden = false;
      this.#shownId = null;
      return;
    }
    if (uuid === this.#shownId) return;

    // 250 px (the next size up from 100) keeps the 80 px tile sharp on
    // high-density screens.
    const url = `/api/getThumbnail?uuid=${encodeURIComponent(uuid)}&height=250`;
    const probe = new Image();
    probe.onload = () => {
      if (this.#wantedId !== uuid) return; // a newer photo (or none) took over
      img.src = url;
      img.hidden = false;
      icon.hidden = true;
      this.#shownId = uuid;
    };
    // A thumbnail that fails to load leaves the tile as it was.
    probe.src = url;
  }

  #changed() {
    this.dispatchEvent(new CustomEvent('pl-frame-changed', { bubbles: true, composed: true }));
  }

  async #run(action, failure) {
    try {
      await action();
      this.#changed();
    } catch (err) {
      notify(escapeHtml(err?.error?.message || failure), 'error');
      console.error(err);
    }
  }

  #setupEventListeners() {
    this.#el('edit-btn').addEventListener('click', () => {
      this.dispatchEvent(new CustomEvent('pl-frame-edit', {
        bubbles: true, composed: true, detail: { frame: this.#data }
      }));
    });

    this.#el('pause-btn').addEventListener('click', async () => {
      const range = this.#data.daily_pause_range;
      let resumeAtSchedule = false;
      if (range) {
        const choice = await showConfirmDialog(
          'Pause frame',
          `Should the pause end at the scheduled time (${escapeHtml(range)})?`,
          'Yes (auto-resume)',
          'No (manual-resume)'
        );
        if (!choice) return;
        resumeAtSchedule = choice === 1;
      }
      this.#run(() => pauseFrame(this.#data.frame_id, resumeAtSchedule), 'Failed to pause frame');
    });

    this.#el('resume-btn').addEventListener('click', () => {
      this.#run(() => resumeFrame(this.#data.frame_id), 'Failed to resume frame');
    });

    this.#el('unpair-btn').addEventListener('click', async () => {
      const choice = await showConfirmDialog(
        'Unpair frame',
        `<b>${escapeHtml(this.#data.frame_name)}</b> will stop showing photos and ask to be paired again. Its settings are kept.`,
        'Unpair',
        'Cancel'
      );
      if (choice !== 1) return;
      this.#run(() => unpairFrame(this.#data.frame_id), 'Failed to unpair frame');
    });

    this.#el('delete-btn').addEventListener('click', async () => {
      const choice = await showConfirmDialog(
        'Delete frame',
        `Delete <b>${escapeHtml(this.#data.frame_name)}</b>? The device will stop and the frame's settings are removed.`,
        'Delete',
        'Cancel'
      );
      if (choice !== 1) return;
      this.#run(() => deleteFrame(this.#data.frame_id), 'Failed to delete frame');
    });
  }
}

window.customElements.define('pl-frame-item', PlFrameItem);
