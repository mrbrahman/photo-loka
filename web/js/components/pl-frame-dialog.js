import { notify, escapeHtml, describeUserAgent } from '../utils.mjs';
import { searchItems } from '../api/search-api.mjs';
import { updateFrame, approveFrameRequest } from '../api/admin-api.mjs';
import { cronToHuman, isValidCron } from '../cron-utils.mjs';
import './pl-search-bar.js';

import sheet from "./styles/pl-frame-dialog.css" with { type: "css" };

// The one form for frame settings. It serves two jobs:
//  - edit:  open({ frame })    saves with updateFrame.
//  - pair:  open({ request, frames })  approves a pairing request, creating a
//    new frame or attaching the request to an existing one (the "Pair with"
//    select; picking an existing frame loads its settings into the form).
// Nothing is sent until Save/Approve. On success it fires `pl-frame-saved`
// (bubbles, composed) and the manager refetches from the server.
//
// The query is a pl-search-bar in field mode (chips and suggestions, but it
// never searches). The preview below it follows the query and collection by
// itself: the match count and the first PREVIEW_LIMIT thumbnails.

const ALL_COLLECTIONS = 'all';
const NEW_FRAME = 'new';
const PAUSE_RANGE = /^([01]?\d|2[0-3]):[0-5]\d-([01]?\d|2[0-3]):[0-5]\d$/;
const PREVIEW_LIMIT = 30;
const PREVIEW_DELAY = 500; // ms after the last change

class PlFrameDialog extends HTMLElement {
  #frame = null;     // frame being edited (edit mode)
  #request = null;   // pairing request being approved (pair mode)
  #frames = [];      // existing frames, for the "Pair with" select
  #previewTimer = 0;
  #previewSeq = 0;   // only the latest preview request is shown

  static template = document.createElement('template');
  static {
    this.template.innerHTML = // html
    `
      <sl-dialog id="dialog" label="Frame">
        <div id="request-info" class="request-info" hidden>
          <div class="request-code" id="request-code"></div>
          <div class="request-meta" id="request-meta"></div>
        </div>

        <form id="form" class="form" novalidate>
          <sl-select id="target" label="Pair with" size="small" class="full-width" hidden></sl-select>
          <div id="replace-note" class="note full-width" hidden>
            This frame is already paired with another device. Approving replaces
            that device, which will go back to showing a pairing code.
          </div>

          <sl-input id="name" label="Frame name" size="small" required></sl-input>
          <sl-select id="collection" label="Collection" size="small"></sl-select>

          <div class="field full-width">
            <label class="field-label" id="search-label">Search query</label>
            <pl-search-bar id="search" field aria-labelledby="search-label"></pl-search-bar>
            <div id="search-error" class="field-error" hidden>Add at least one search term.</div>
          </div>

          <sl-select id="order" label="Display order" size="small">
            <sl-option value="ASC">Date (oldest first)</sl-option>
            <sl-option value="DESC">Date (newest first)</sl-option>
            <sl-option value="RANDOM">Random</sl-option>
          </sl-select>
          <sl-input id="pause" label="Daily pause (HH:mm-HH:mm)" size="small" placeholder="22:00-06:00"></sl-input>

          <sl-input id="cron" label="Reset schedule (cron)" size="small" class="full-width"
            placeholder="0 0 * * *"></sl-input>

          <div class="preview full-width">
            <div class="preview-header">
              <span>Preview</span>
              <span id="preview-count" class="note"></span>
            </div>
            <div id="preview-row" class="preview-row"></div>
          </div>
        </form>

        <sl-button slot="footer" id="cancel-btn">Cancel</sl-button>
        <sl-button slot="footer" id="save-btn" variant="primary">Save</sl-button>
      </sl-dialog>
    `;
  }

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this.shadowRoot.adoptedStyleSheets = [sheet];
  }

  connectedCallback() {
    this.shadowRoot.appendChild(this.constructor.template.content.cloneNode(true));
    this.#setupEventListeners();
  }

  #el(id) { return this.shadowRoot.getElementById(id); }

  // Edit an existing frame.
  openEdit(frame, collections) {
    this.#frame = frame;
    this.#request = null;
    this.#frames = [];
    this.#prepare(collections);
    this.#el('dialog').label = 'Edit frame';
    this.#el('save-btn').textContent = 'Save';
    this.#el('request-info').hidden = true;
    this.#el('target').hidden = true;
    this.#fill(frame);
    this.#el('dialog').show();
  }

  // Approve a pairing request: as a new frame or attached to an existing one.
  openPair(request, frames, collections) {
    this.#frame = null;
    this.#request = request;
    this.#frames = frames;
    this.#prepare(collections);
    this.#el('dialog').label = 'Pair frame';
    this.#el('save-btn').textContent = 'Approve';

    this.#el('request-code').textContent = request.code;
    this.#el('request-meta').textContent =
      `${describeUserAgent(request.user_agent)} \u00b7 ${request.ip}`;
    this.#el('request-info').hidden = false;

    const target = this.#el('target');
    target.innerHTML = '';
    target.appendChild(Object.assign(document.createElement('sl-option'),
      { value: NEW_FRAME, textContent: 'New frame' }));
    for (const f of frames) {
      target.appendChild(Object.assign(document.createElement('sl-option'), {
        value: String(f.frame_id),
        textContent: `${f.frame_name}${f.paired ? '' : ' (not paired)'}`
      }));
    }
    target.value = NEW_FRAME;
    target.hidden = false;

    this.#fill(null);
    this.#el('dialog').show();
  }

  #prepare(collections) {
    const select = this.#el('collection');
    select.innerHTML = '';
    select.appendChild(Object.assign(document.createElement('sl-option'),
      { value: ALL_COLLECTIONS, textContent: 'All collections' }));
    for (const c of collections) {
      select.appendChild(Object.assign(document.createElement('sl-option'), {
        value: String(c.collection_id),
        textContent: c.collection_name || 'Unnamed'
      }));
    }
    this.#clearPreview();
  }

  // Loads a frame's settings into the form (or defaults for a new frame).
  #fill(frame) {
    this.#el('name').value = frame?.frame_name || '';
    this.#el('collection').value = frame?.collection_id ? String(frame.collection_id) : ALL_COLLECTIONS;
    const search = this.#el('search');
    search.collectionId = this.#el('collection').value; // 'all' or an id: its suggestions
    search.query = frame?.search_str || '';
    this.#el('search-error').hidden = true;
    this.#el('order').value = frame?.display_order || 'RANDOM';
    this.#el('pause').value = frame?.daily_pause_range || '';
    this.#el('cron').value = frame?.reset_schedule || '';
    this.#el('replace-note').hidden = !(frame?.paired && this.#request);
    this.#validateSchedule();
    this.#loadPreview();
  }

  #collect() {
    const collection = this.#el('collection').value;
    return {
      frame_name: this.#el('name').value.trim(),
      collection_id: collection === ALL_COLLECTIONS ? null : parseInt(collection, 10),
      search_str: this.#el('search').value,
      display_order: this.#el('order').value,
      daily_pause_range: this.#el('pause').value.trim() || null,
      reset_schedule: this.#el('cron').value.trim() || null,
    };
  }

  // Flags a bad pause range or cron expression on its field and shows what a
  // valid cron means in plain words.
  #validateSchedule() {
    const pause = this.#el('pause');
    const pauseVal = pause.value.trim();
    const pauseMsg = pauseVal && !PAUSE_RANGE.test(pauseVal)
      ? 'Use HH:mm-HH:mm, e.g. 22:00-06:00' : '';
    pause.setCustomValidity(pauseMsg);
    pause.helpText = pauseMsg;

    const cron = this.#el('cron');
    const cronVal = cron.value.trim();
    const valid = !cronVal || isValidCron(cronVal);
    cron.setCustomValidity(valid ? '' : 'Not a valid cron expression');
    cron.helpText = !cronVal ? '' : valid ? cronToHuman(cronVal) : 'Not a valid cron expression';
  }

  #clearPreview() {
    clearTimeout(this.#previewTimer);
    this.#previewSeq++;
    this.#el('preview-count').textContent = '';
    this.#el('preview-row').innerHTML = '';
  }

  // The preview follows the query and collection, once they stop changing.
  #schedulePreview() {
    clearTimeout(this.#previewTimer);
    this.#previewTimer = setTimeout(() => this.#loadPreview(), PREVIEW_DELAY);
  }

  async #loadPreview() {
    clearTimeout(this.#previewTimer);
    const seq = ++this.#previewSeq;
    const count = this.#el('preview-count');
    const row = this.#el('preview-row');
    const search = this.#el('search').value;
    if (!search) {
      count.textContent = '';
      row.innerHTML = '<div class="note">Add a search term to see what the frame will show.</div>';
      return;
    }
    const collection = this.#el('collection').value;
    count.textContent = 'Loading...';
    try {
      // The server wants a number (the select's value is a string).
      const { total, items } = await searchItems(
        collection === ALL_COLLECTIONS ? null : parseInt(collection, 10), search, { limit: PREVIEW_LIMIT });
      if (seq !== this.#previewSeq) return; // a newer preview is on its way
      count.textContent = total === 1 ? '1 item matches' : `${total.toLocaleString()} items match`;
      const more = total - items.length;
      row.innerHTML = items.length
        ? items.map(item => /* html */ `
            <div class="preview-item">
              <img loading="lazy" alt="" src="/api/getThumbnail?uuid=${encodeURIComponent(item.data.id)}&height=100">
            </div>`).join('')
          + (more > 0 ? `<div class="preview-item more">+${more.toLocaleString()} more</div>` : '')
        : '<div class="note">No items match this search.</div>';
    } catch (err) {
      if (seq !== this.#previewSeq) return;
      count.textContent = '';
      row.innerHTML = `<div class="note">${escapeHtml(err?.error?.message || 'Could not load the preview.')}</div>`;
    }
  }

  async #save() {
    this.#validateSchedule();
    const form = this.#el('form');
    // The query field is not a native control, so check it here.
    const noSearch = !this.#el('search').value;
    this.#el('search-error').hidden = !noSearch;
    if (!form.reportValidity() || noSearch) return;

    const data = this.#collect();
    const btn = this.#el('save-btn');
    btn.loading = true;
    try {
      if (this.#request) {
        const target = this.#el('target').value;
        if (target !== NEW_FRAME) data.attach_frame_id = parseInt(target, 10);
        await approveFrameRequest(this.#request.id, data);
        notify('Frame approved. It will start in a moment.', 'success');
      } else {
        await updateFrame(this.#frame.frame_id, data);
        notify('Frame saved', 'success');
      }
      this.#el('dialog').hide();
      this.#notifySaved();
    } catch (err) {
      const message = err?.error?.message || 'Failed to save frame';
      notify(escapeHtml(message), 'error', 0);
      console.error(err);
      if (err?.error?.code === 'PAIR_REQUEST_NOT_FOUND') {
        // The request expired or was handled elsewhere; the list is stale.
        this.#el('dialog').hide();
        this.#notifySaved();
      }
    } finally {
      btn.loading = false;
    }
  }

  #notifySaved() {
    this.dispatchEvent(new CustomEvent('pl-frame-saved', { bubbles: true, composed: true }));
  }

  #setupEventListeners() {
    this.#el('save-btn').addEventListener('click', () => this.#save());
    this.#el('cancel-btn').addEventListener('click', () => this.#el('dialog').hide());
    this.#el('form').addEventListener('submit', (e) => { e.preventDefault(); this.#save(); });
    // A thumbnail that fails to load leaves its plain tile, not a broken image.
    this.#el('preview-row').addEventListener('error', (e) => {
      if (e.target.tagName === 'IMG') e.target.remove();
    }, true);

    // The preview follows the query and the collection.
    this.#el('search').addEventListener('pl-search-change', () => {
      this.#el('search-error').hidden = true;
      this.#schedulePreview();
    });
    this.#el('collection').addEventListener('sl-change', () => {
      this.#el('search').collectionId = this.#el('collection').value;
      this.#schedulePreview();
    });
    this.#el('pause').addEventListener('sl-input', () => this.#validateSchedule());
    this.#el('cron').addEventListener('sl-input', () => this.#validateSchedule());

    // Picking an existing frame to pair with loads its settings.
    this.#el('target').addEventListener('sl-change', () => {
      const target = this.#el('target').value;
      const existing = target === NEW_FRAME
        ? null
        : this.#frames.find(f => String(f.frame_id) === target);
      this.#fill(existing || null);
    });

    // sl-dialog bubbles its inner controls' sl-hide; only react to its own.
    this.#el('dialog').addEventListener('sl-after-hide', (e) => {
      if (e.target !== this.#el('dialog')) return;
      this.#frame = null;
      this.#request = null;
      this.#clearPreview();
    });
  }
}

window.customElements.define('pl-frame-dialog', PlFrameDialog);
