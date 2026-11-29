import { notify, showConfirmDialog, escapeHtml, timeAgo } from '../utils.mjs';
import { deleteFrame, pauseFrame, resumeFrame, unpairFrame } from '../api/admin-api.mjs';

import sheet from "./styles/pl-frame-item.css" with { type: "css" };

// One frame, read-only. Settings are edited in the shared pl-frame-dialog
// (this card fires `pl-frame-edit`). Actions (pause, resume, unpair, delete)
// call the server and then fire `pl-frame-changed`; the manager refetches, so
// what the card shows always comes from the server, never from local patching.
class PlFrameItem extends HTMLElement {
  #data = {};
  #collectionName = '';

  static template = document.createElement('template');
  static {
    this.template.innerHTML = // html
    `
      <div class="card">
        <div class="main">
          <div class="title-row">
            <span class="title" id="title"></span>
            <sl-badge id="state-badge" pill></sl-badge>
            <sl-badge id="conn-badge" pill></sl-badge>
          </div>
          <div class="meta" id="collection"></div>
          <div class="meta mono" id="search"></div>
          <div class="meta" id="seen"></div>
        </div>
        <div class="actions">
          <sl-icon-button id="pause-btn" name="pause-circle" label="Pause" title="Pause"></sl-icon-button>
          <sl-icon-button id="resume-btn" name="play-circle" label="Resume" title="Resume"></sl-icon-button>
          <sl-icon-button id="edit-btn" name="pencil" label="Edit" title="Edit"></sl-icon-button>
          <sl-icon-button id="unpair-btn" name="link-45deg" label="Unpair" title="Unpair"></sl-icon-button>
          <sl-icon-button id="delete-btn" name="trash" label="Delete" title="Delete" class="danger"></sl-icon-button>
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
