import { notify, showConfirmDialog, escapeHtml, timeAgo, describeUserAgent } from '../utils.mjs';
import {
  getAllFrames, getFrameRequests, getAllCollections,
  rejectFrameRequest, openFrameEvents
} from '../api/admin-api.mjs';

import sheet from "./styles/pl-frame-manager.css" with { type: "css" };

// Admin > Frames. Shows pending pairing requests and the frames as cards. All
// data comes from the server: after any change (an action, a save, or a signal
// on the admin event stream) the page refetches. Frames are created only by
// approving a pairing request (an unpaired browser opens /frame.html).
class PlFrameManager extends HTMLElement {
  #frames = [];
  #cards = new Map(); // frame_id -> its pl-frame-item, so events can patch one card
  #requests = [];
  #collections = [];
  #events = null;
  #reloadTimer = null;
  #tickTimer = null;

  static template = document.createElement('template');
  static {
    this.template.innerHTML = // html
    `
      <div class="container">
        <div class="header">
          <h2>Display Frames</h2>
          <sl-icon-button id="refresh-btn" name="arrow-clockwise" label="Refresh"></sl-icon-button>
        </div>

        <section id="requests-section" hidden>
          <h3>Pairing requests</h3>
          <div id="requests-list"></div>
        </section>

        <div id="frames-list"></div>
        <div id="empty" class="empty" hidden></div>

        <pl-frame-dialog id="dialog"></pl-frame-dialog>
      </div>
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
    this.#loadCollections();
    this.#load();
    this.#openEvents();
    // Keep relative times ("2 minutes ago") fresh without refetching. The cards
    // are refreshed in place: rebuilding them would reload every thumbnail.
    this.#tickTimer = setInterval(() => {
      this.#renderRequests();
      this.#cards.forEach(card => card.refresh());
    }, 60000);
  }

  disconnectedCallback() {
    this.#events?.close();
    this.#events = null;
    clearTimeout(this.#reloadTimer);
    clearInterval(this.#tickTimer);
  }

  #el(id) { return this.shadowRoot.getElementById(id); }

  async #loadCollections() {
    try {
      this.#collections = await getAllCollections();
      this.#render();
    } catch (error) {
      console.error(error);
    }
  }

  async #load() {
    try {
      [this.#frames, this.#requests] = await Promise.all([getAllFrames(), getFrameRequests()]);
      this.#render();
    } catch (error) {
      notify('Failed to load frames', 'error');
      console.error(error);
    }
  }

  // Live updates: the server signals that requests or frame status changed and
  // we refetch. After a dropped connection the browser reconnects by itself and
  // we refetch once on reopen, since signals sent meanwhile were missed.
  #openEvents() {
    let opened = false;
    const es = openFrameEvents();
    es.onopen = () => {
      if (opened) this.#scheduleLoad();
      opened = true;
    };
    es.onmessage = (e) => {
      let event = null;
      try { event = JSON.parse(e.data); } catch (err) { /* treat as a plain signal */ }
      if (event?.type === 'current') {
        this.#onCurrent(event);
      } else {
        this.#scheduleLoad();
      }
    };
    this.#events = es;
  }

  // An online frame was handed its next photo: update that card's thumbnail in
  // place (no refetch) and keep the stored data in step, so a later re-render
  // does not show an older photo.
  #onCurrent({ frame_id, uuid, album, date }) {
    const photo = { uuid, album, date };
    const frame = this.#frames.find(f => f.frame_id === frame_id);
    if (frame) frame.current = photo;
    this.#cards.get(frame_id)?.setCurrent(photo);
  }

  // Coalesces bursts of signals (e.g. a pause that fires two) into one fetch.
  #scheduleLoad() {
    clearTimeout(this.#reloadTimer);
    this.#reloadTimer = setTimeout(() => this.#load(), 200);
  }

  #render() {
    this.#renderRequests();
    this.#renderFrames();
  }

  #renderRequests() {
    const section = this.#el('requests-section');
    const list = this.#el('requests-list');
    list.innerHTML = '';
    section.hidden = this.#requests.length === 0;

    for (const req of this.#requests) {
      const card = document.createElement('div');
      card.className = 'request-card';

      const body = document.createElement('div');
      body.className = 'request-body';
      const code = document.createElement('div');
      code.className = 'request-code';
      code.textContent = req.code;
      const meta = document.createElement('div');
      meta.className = 'request-meta';
      meta.textContent = `${describeUserAgent(req.user_agent)} \u00b7 ${req.ip} \u00b7 ${timeAgo(req.created_at)}`;
      const waiting = document.createElement('div');
      waiting.className = 'request-meta';
      waiting.textContent = req.waiting ? 'Showing this code now' : 'Not connected right now';
      body.append(code, meta, waiting);

      const actions = document.createElement('div');
      actions.className = 'request-actions';
      const setup = document.createElement('sl-button');
      setup.variant = 'primary';
      setup.size = 'small';
      setup.textContent = 'Set up';
      setup.addEventListener('click', () => this.#openPair(req));
      const reject = document.createElement('sl-button');
      reject.size = 'small';
      reject.textContent = 'Reject';
      reject.addEventListener('click', () => this.#reject(req));
      actions.append(setup, reject);

      card.append(body, actions);
      list.appendChild(card);
    }
  }

  #renderFrames() {
    const list = this.#el('frames-list');
    list.innerHTML = '';

    this.#cards.clear();
    const names = new Map(this.#collections.map(c => [c.collection_id, c.collection_name]));
    for (const frame of this.#frames) {
      const item = document.createElement('pl-frame-item');
      item.data = frame;
      item.collectionName = frame.collection_id ? (names.get(frame.collection_id) || '') : '';
      list.appendChild(item);
      this.#cards.set(frame.frame_id, item);
    }

    const empty = this.#el('empty');
    empty.hidden = this.#frames.length > 0 || this.#requests.length > 0;
    empty.textContent = 'No frames yet. Open /frame.html in the browser of the device you want to use as a frame, and approve its pairing request here.';
  }

  #openPair(request) {
    this.#el('dialog').openPair(request, this.#frames, this.#collections);
  }

  async #reject(request) {
    const choice = await showConfirmDialog(
      'Reject pairing request',
      `Reject the request with code <b>${escapeHtml(request.code)}</b> from ${escapeHtml(request.ip)}? The device will show that it was rejected.`,
      'Reject',
      'Cancel'
    );
    if (choice !== 1) return;
    try {
      await rejectFrameRequest(request.id);
    } catch (err) {
      // Already gone (expired or handled elsewhere): just refresh the list.
      if (err?.error?.code !== 'PAIR_REQUEST_NOT_FOUND') {
        notify(escapeHtml(err?.error?.message || 'Failed to reject request'), 'error');
        console.error(err);
      }
    }
    this.#load();
  }

  #setupEventListeners() {
    this.#el('refresh-btn').addEventListener('click', () => {
      this.#loadCollections();
      this.#load();
    });

    this.shadowRoot.addEventListener('pl-frame-edit', (e) => {
      this.#el('dialog').openEdit(e.detail.frame, this.#collections);
    });
    this.shadowRoot.addEventListener('pl-frame-changed', () => this.#load());
    this.shadowRoot.addEventListener('pl-frame-saved', () => this.#load());
  }
}

window.customElements.define('pl-frame-manager', PlFrameManager);
