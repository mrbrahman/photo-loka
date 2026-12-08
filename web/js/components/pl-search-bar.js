import {
  KEYS, PRESETS, tokenize, parseToken, partialToken, quoteIfNeeded, buildRangeTerm,
  keyWantsQuotes, splitCommitted, isEmptyTerm, getLogical, withLogical, isLogicalToken,
  loadRecents, saveRecent, removeRecent, clearRecents, setPersonFaces, faceThumbnailUrl
} from '../search-query.mjs';
import { getSearchSuggestions } from '../api/search-api.mjs';
import { escapeHtml, localDateString } from '../utils.mjs';
import './pl-search-terms.js';
import sheet from "./styles/pl-search-bar.css" with { type: "css" };

// The search box in the header. Focusing it drops a panel below with
// suggestions: key autocomplete while typing, and quick filters, recent
// searches and a help link when the box is empty, plus rows of suggested
// people (faces) and places for the collection (set by the shell). On a phone the panel is a
// card under the header (below the chip row), as wide as the screen allows.
//
// The terms of the search are shown as chips inside the box, and the text field
// sits among them: at the end, or where a chip is being edited. A space outside
// quotes finishes a term and turns it into a chip ("staged": shown, but not
// searched yet). Enter searches all the chips plus what is typed. Nothing in
// the suggestions panel searches either: quick filters, the date picker, help
// examples and the Match row only fill the box, and a recent replaces the
// chips (Escape brings the old ones back). Clicking a
// chip, or Backspace in an empty box (the chip before the text field), turns it
// into text in place. A chip of the running search edited this way is just not
// among the chips until Enter; Escape puts it back.
// On phones the box is too narrow, so the shell shows the chips in a row under
// the header instead (the text field is then always at the end). The shell sets
// `query` to the running search, listens for `pl-search` ({ text }) to
// navigate, and passes the phone row's events to removeChip / editChip /
// setOp / clearAll.
//
// With the `field` attribute it is a form field instead (the frame setup's
// query): it never searches or fires `pl-search`. Enter turns what is typed
// into chips, and removing a chip or switching AND / OR just changes the
// chips. `value` is the query (chips plus anything still typed); it fires
// `pl-search-change` ({ text }) when the chips change. The chips stay in the
// box on phones too, and the panel is placed against the screen so a dialog's
// scrolling body does not clip it. `collectionId` may be 'all'.
let measureCtx = null; // canvas context for measuring text

class PlSearchBar extends HTMLElement {
  #query = '';          // the search that is currently applied
  #items = [];          // the chips, in order: [{ raw, staged }]
  #at = 0;              // where the text field sits among the chips (items.length = at the end)
  #logical = [];        // the logical: term (AND / OR) of the search. Not a chip
  #snapshot = null;     // { items, at, logical } from before a chip was pulled into the box
                        // or a recent replaced the chips (for Escape)
  #open = false;
  #active = -1;         // index of the keyboard-highlighted option
  #datesOpen = false;   // the inline date range picker is showing
  #below = null;        // element under the bar (the phone chip row), set by the shell
  #collectionId = null; // the collection the suggestions are for, set by the shell
  #suggestions = null;  // { people, places } for #collectionId, or null while not loaded
  #suggestionsAt = 0;   // when they were loaded (ms)
  #loading = null;      // the load in progress
  #lastChange = null;   // field mode: the chips last reported in pl-search-change
  #input; #panel; #clearBtn; #goBtn; #help; #strip; #before; #after; #mode;

  static template = document.createElement('template');
  static {
    this.template.innerHTML = // html
    `
      <div id="box">
        <sl-icon id="lead" name="search"></sl-icon>
        <div id="strip">
          <button type="button" id="mode" hidden title="Matching any term. Click to match all terms.">Any of</button>
          <pl-search-terms id="before" inline></pl-search-terms>
          <input id="input" type="text" placeholder="Search" aria-label="Search"
                 role="combobox" aria-expanded="false" aria-controls="panel" aria-autocomplete="list"
                 enterkeyhint="search" autocomplete="off" autocapitalize="off" autocorrect="off"
                 spellcheck="false">
          <pl-search-terms id="after" inline></pl-search-terms>
        </div>
        <button type="button" id="go" aria-label="Search" title="Search (Enter)" hidden>
          <sl-icon name="arrow-right"></sl-icon>
        </button>
        <sl-icon-button id="clear" name="x-lg" label="Clear" hidden></sl-icon-button>
      </div>
      <div id="panel" role="listbox" hidden></div>

      <sl-dialog id="help" label="How search works">
        <p>Type words to search everywhere (album, people, place, camera and more), or
        narrow with <code>key:value</code> terms. A space turns what you typed into a
        chip, and Enter searches. Click a chip to edit it.</p>
        <p class="help-sub">Click an example to add it to the box.</p>
        <table id="help-table"></table>
        <p class="help-sub">Quote a value with spaces: <code>album:"trip to park"</code>.
        Several terms must all match (AND). The Match row in the suggestions panel
        switches to matching any term (OR).</p>
      </sl-dialog>
    `;
  }

  constructor() {
    super().attachShadow({ mode: 'open' }); // sets "this" and "this.shadowRoot"
    this.shadowRoot.adoptedStyleSheets = [sheet];
  }

  connectedCallback() {
    const root = this.shadowRoot;
    root.appendChild(this.constructor.template.content.cloneNode(true));
    this.#input = root.getElementById('input');
    this.#panel = root.getElementById('panel');
    this.#clearBtn = root.getElementById('clear');
    this.#goBtn = root.getElementById('go');
    this.#help = root.getElementById('help');
    this.#strip = root.getElementById('strip');
    this.#before = root.getElementById('before');
    this.#after = root.getElementById('after');
    this.#mode = root.getElementById('mode');

    this.#buildHelp();
    this.#resetItems();
    this.#syncChips();

    this.#input.addEventListener('focus', this.#openPanel);
    this.#input.addEventListener('click', this.#openPanel);
    this.#input.addEventListener('input', this.#handleInput);
    this.#input.addEventListener('beforeinput', this.#handleBeforeInput);
    this.#input.addEventListener('keydown', this.#handleKeydown);

    this.#goBtn.addEventListener('click', () => this.#search());

    // (x) clears the last thing: what is typed, else the staged chips, else
    // puts back a chip taken out to edit, else the whole search.
    this.#clearBtn.addEventListener('click', () => {
      if (this.#input.value) {
        this.#input.value = '';
        this.#input.focus();
        this.#handleInput();
      } else if (this.#items.some(i => i.staged)) {
        let at = this.#at;
        this.#items = this.#items.filter((item, i) => {
          if (item.staged && i < this.#at) at--;
          return !item.staged;
        });
        this.#at = at;
        this.#syncChips();
      } else if (this.#snapshot) {
        this.#cancelEdit();
      } else if (this.#query) {
        this.clearAll();
      }
    });

    // Chips on both sides of the text field. A click edits a chip, its x
    // removes it.
    for (const chips of [this.#before, this.#after]) {
      chips.addEventListener('pl-search-edit', (e) => {
        e.stopPropagation(); // the shell's own row has its own listeners
        this.editChip(e.detail.index);
      });
      chips.addEventListener('pl-search-remove', (e) => {
        e.stopPropagation();
        this.removeChip(e.detail.index);
      });
    }
    this.#mode.addEventListener('click', () => this.setOp('AND'));

    // The strip scrolls sideways when there are many chips. A mouse wheel only
    // scrolls vertically, so turn it into sideways scrolling. The left edge
    // fades while scrolled, so a chip cut off there looks intentional.
    this.#strip.addEventListener('scroll', () => this.#markScrolled());
    this.#strip.addEventListener('wheel', (e) => {
      if (e.deltaX || this.#strip.scrollWidth <= this.#strip.clientWidth) return;
      e.preventDefault();
      this.#strip.scrollLeft += e.deltaY;
    }, { passive: false });

    // The whole box is a click target for the input (not the chips or buttons).
    root.getElementById('box').addEventListener('click', (e) => {
      if (['box', 'lead', 'strip'].includes(e.target.id)) this.#input.focus();
    });

    // Keep focus in the input while the panel is clicked (so it does not
    // close), except where the user needs to type (date pickers).
    this.#panel.addEventListener('pointerdown', (e) => {
      if (!e.target.closest('sl-input')) e.preventDefault();
    });
    this.#panel.addEventListener('click', this.#handlePanelClick);

    // Suggestion rows scroll sideways: a mouse wheel scrolls them sideways too,
    // and their arrows and faded edges follow the scroll position.
    this.#panel.addEventListener('wheel', (e) => {
      const track = e.target.closest?.('.track');
      if (!track || e.deltaX || track.scrollWidth <= track.clientWidth) return;
      e.preventDefault();
      track.scrollLeft += e.deltaY;
    }, { passive: false });
    this.#panel.addEventListener('scroll', (e) => {
      if (e.target.classList?.contains('track')) this.#updateRows();
    }, true);
    // A face thumbnail that fails to load shows a person icon instead.
    this.#panel.addEventListener('error', (e) => {
      if (e.target.tagName === 'IMG' && e.target.closest('.face')) {
        e.target.replaceWith(Object.assign(document.createElement('sl-icon'), { name: 'person' }));
      }
    }, true);

    document.addEventListener('pointerdown', this.#handleOutside);
    window.addEventListener('scroll', this.#handleReposition, true);
    window.addEventListener('resize', this.#handleReposition);
  }

  disconnectedCallback() {
    document.removeEventListener('pointerdown', this.#handleOutside);
    window.removeEventListener('scroll', this.#handleReposition, true);
    window.removeEventListener('resize', this.#handleReposition);
  }

  // Field mode: the panel is placed against the screen, so follow the box.
  #handleReposition = (e) => {
    if (this.#open && this.#field && !this.#panel.contains(e?.target)) this.#placePanel();
  };

  // The applied search. Set by the shell on every route change.
  set query(text) {
    this.#query = text || '';
    if (!this.#input) return; // not connected yet; nothing typed anyway
    this.#input.value = '';
    this.#resetItems();
    this.#syncChips();
    this.#closePanel();
  }

  get query() {
    return this.#query;
  }

  // The query as it stands: the chips, anything still typed, and AND / OR.
  get value() {
    const typed = tokenize(this.#input?.value || '').filter(t => !isEmptyTerm(t) && !isLogicalToken(t));
    const terms = this.#items.map(i => i.raw);
    terms.splice(this.#at, 0, ...typed);
    return terms.length ? [...terms, ...this.#logical].join(' ') : '';
  }

  // A form field (see the class comment).
  get #field() {
    return this.hasAttribute('field');
  }

  // Field mode, Enter: what is typed becomes chips.
  #commitAll() {
    this.#stage(tokenize(this.#input.value));
    this.#input.value = '';
    this.#snapshot = null;
    this.#syncChips();
    this.#closePanel();
  }

  // The element shown right under the bar when the chips do not fit in it
  // (phones). The phone panel starts below it, not over it.
  set belowElement(el) {
    this.#below = el;
  }

  // The collection being viewed: the people and places suggested are its own.
  set collectionId(id) {
    if (id == null || String(id) === String(this.#collectionId)) return;
    this.#collectionId = id;
    this.#suggestions = null;
    this.#loadSuggestions();
  }

  // Loads the suggested people and places. They are reloaded when the panel
  // opens if they are more than a few minutes old.
  #loadSuggestions() {
    const cid = this.#collectionId;
    if (cid == null) return;
    const load = this.#loading = getSearchSuggestions(cid === 'all' ? null : cid)
      .then((s) => {
        if (load !== this.#loading) return; // a newer load (another collection) took over
        this.#suggestions = { people: s.people || [], places: s.places || [] };
        this.#suggestionsAt = Date.now();
        setPersonFaces(this.#suggestions.people);
        this.#syncChips(); // people chips can now show faces
        if (this.#open) this.#render();
      })
      .catch(() => {
        // Not fatal: the panel just has no people or places rows.
        if (load === this.#loading) this.#suggestions = { people: [], places: [] };
      })
      .finally(() => {
        if (load === this.#loading) this.#loading = null;
      });
  }

  // On phones the panel is placed under the header (fixed, not under the box,
  // which is narrow there); tell the CSS where that is.
  #placePanel() {
    if (this.#field) {
      // Against the screen, under the box and as wide as it.
      const box = this.shadowRoot.getElementById('box').getBoundingClientRect();
      this.style.setProperty('--panel-top', `${box.bottom + 6}px`);
      this.style.setProperty('--panel-left', `${box.left}px`);
      this.style.setProperty('--panel-width', `${box.width}px`);
      return;
    }
    let bottom = this.getBoundingClientRect().bottom + 8;
    // Below the chip row when it is showing.
    if (this.#below?.offsetHeight) bottom = Math.max(bottom, this.#below.getBoundingClientRect().bottom + 6);
    this.style.setProperty('--panel-top', `${bottom}px`);
  }

  // --- The chips ---

  // Builds the chips from the running search: no staged chips, text field at the end.
  #resetItems() {
    const tokens = tokenize(this.#query);
    this.#items = tokens.filter(t => !isLogicalToken(t)).map(raw => ({ raw, staged: false }));
    this.#logical = tokens.filter(isLogicalToken);
    this.#at = this.#items.length;
    this.#snapshot = null;
  }

  // True when the chips differ from the running search (so Enter has something
  // to search even with an empty box).
  #dirty() {
    const applied = tokenize(this.#query).filter(t => !isLogicalToken(t));
    return this.#items.some(i => i.staged)
      || this.#items.length < applied.length
      || getLogical(this.#logical) !== getLogical(tokenize(this.#query));
  }

  // Draws the chips either side of the text field, and tells the shell (for the
  // phone chip row).
  #syncChips() {
    const items = this.#items;
    const op = getLogical(this.#logical);
    this.#before.offset = 0;
    this.#before.items = items.slice(0, this.#at);
    this.#after.offset = this.#at;
    this.#after.items = items.slice(this.#at);
    this.#mode.hidden = !(op === 'OR' && items.length > 1);
    // No placeholder when the field sits among the chips (it is only as wide as its text).
    this.#input.placeholder = this.#at < items.length ? ''
      : items.length ? 'Add to this search...' : 'Search';
    this.#fitInput();
    this.#syncClear();
    this.dispatchEvent(new CustomEvent('pl-search-chips', {
      detail: { items: items.map(i => ({ ...i })), op }, bubbles: true, composed: true
    }));
    if (this.#field) {
      const chipsText = items.length ? [...items.map(i => i.raw), ...this.#logical].join(' ') : '';
      if (chipsText !== this.#lastChange) {
        this.#lastChange = chipsText;
        this.dispatchEvent(new CustomEvent('pl-search-change', { detail: { text: chipsText }, bubbles: true, composed: true }));
      }
    }
    // After layout: keep the text field in view; the phone chip row may have changed height.
    requestAnimationFrame(() => {
      this.#reveal();
      if (this.#open) this.#placePanel();
    });
  }

  // At the end the text field fills the free space. Among the chips it is only
  // as wide as its text.
  #fitInput() {
    const input = this.#input;
    if (this.#at >= this.#items.length) {
      input.style.flex = '';
      input.style.width = '';
      return;
    }
    const cs = getComputedStyle(input);
    measureCtx ??= document.createElement('canvas').getContext('2d');
    measureCtx.font = `${cs.fontSize} ${cs.fontFamily}`;
    input.style.flex = '0 0 auto';
    input.style.width = `${Math.max(24, Math.ceil(measureCtx.measureText(input.value).width) + 12)}px`;
  }

  // Scrolls the strip so the text field is visible (at the end: the very end).
  #reveal() {
    if (this.#at >= this.#items.length) this.#strip.scrollLeft = this.#strip.scrollWidth;
    else this.#input.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    this.#markScrolled();
  }

  #markScrolled() {
    this.#strip.toggleAttribute('scrolled', this.#strip.scrollLeft > 0);
  }

  // The chip at `index` (in the full list) is removed: a staged chip is simply
  // dropped, a chip of the running search is dropped and the search runs again.
  // Also called by the shell for its phone chip row.
  removeChip(index) {
    const item = this.#items[index];
    if (!item) return;
    if (item.staged || this.#field) {
      this.#items.splice(index, 1);
      if (index < this.#at) this.#at--;
      this.#syncChips();
      return;
    }
    this.#searchNow([...this.#items.filter(i => i !== item).map(i => i.raw), ...this.#logical]);
  }

  // The AND / OR switch of the phone chip row (and the "Any of" chip).
  setOp(op) {
    if (this.#field) {
      this.#logical = withLogical([], op);
      this.#syncChips();
      if (this.#open) this.#render();
      return;
    }
    this.#searchNow(withLogical(this.#items.map(i => i.raw), op));
  }

  // The phone chip row's Clear link and the (x) with nothing else to clear.
  clearAll() {
    if (this.#field) {
      this.#items = [];
      this.#at = 0;
      this.#logical = [];
      this.#snapshot = null;
      this.#syncChips();
      return;
    }
    this.#searchNow([]);
  }

  // Runs a search for exactly these terms ('' when there is nothing to search).
  #searchNow(tokens) {
    if (this.#field) return;
    const text = tokens.every(isLogicalToken) ? '' : tokens.join(' ');
    this.dispatchEvent(new CustomEvent('pl-search', { detail: { text }, bubbles: true, composed: true }));
  }

  // --- Open / close ---

  #openPanel = () => {
    if (this.#open) return;
    this.#open = true;
    if (!this.#loading && this.#suggestions && Date.now() - this.#suggestionsAt > 5 * 60 * 1000) {
      this.#loadSuggestions();
    }
    this.#input.setAttribute('aria-expanded', 'true');
    this.#render();
    this.#panel.hidden = false;
    this.#updateRows(); // the rows could not be measured while the panel was hidden
  };

  #closePanel() {
    this.#open = false;
    this.#datesOpen = false;
    this.#active = -1;
    this.#input?.setAttribute('aria-expanded', 'false');
    if (this.#panel) this.#panel.hidden = true;
  }

  #handleOutside = (e) => {
    if (this.#open && !e.composedPath().includes(this)) this.#closePanel();
  };

  // --- Input ---

  // The (x) shows when there is text, a staged chip, an edit to undo or a search to clear.
  #syncClear() {
    this.#clearBtn.hidden = !this.#input.value && !this.#items.some(i => i.staged)
      && !this.#snapshot && !this.#query;
    // The search (arrow) button shows only while something is waiting to be
    // searched. A form field (field mode) never searches, so it has none.
    this.#goBtn.hidden = this.#field || !(this.#typedTerms().length || this.#dirty());
  }

  // What is typed, as terms (empty ones such as album:"" left out).
  #typedTerms() {
    return tokenize(this.#input.value).filter(t => !isEmptyTerm(t));
  }

  // Enter, or the search button: searches the chips plus what is typed.
  #search() {
    const typed = this.#typedTerms();
    if (typed.length || this.#dirty()) this.#submit(typed);
  }

  // A space outside quotes finishes a term: move the finished terms out of the
  // box and into the chips, where the text field is. Empty terms (album:"") and
  // repeats are dropped.
  #commitTyped() {
    const text = this.#input.value;
    const { done, rest } = splitCommitted(text);
    if (!done.length && rest === text) return;
    this.#input.value = rest;
    this.#stage(done);
    this.#snapshot = null;   // the edit is finished
    this.#syncChips();
  }

  // Adds finished terms as staged chips at the text field. A logical: term sets
  // AND / OR instead.
  #stage(terms) {
    const have = new Set(this.#items.map(i => i.raw.toLowerCase()));
    for (const t of terms) {
      if (isLogicalToken(t)) {
        this.#logical = [t];
      } else if (!isEmptyTerm(t) && !have.has(t.toLowerCase())) {
        this.#items.splice(this.#at, 0, { raw: t, staged: true });
        this.#at++;
        have.add(t.toLowerCase());
      }
    }
  }

  // Backspace in an empty box: the chip just before the text field becomes
  // text again, in place.
  #takeLast() {
    if (this.#at > 0) this.#pull(this.#at - 1);
  }

  // Clicking a chip (also called by the shell for its phone chip row): the chip
  // becomes text where it was. What was typed so far is kept as chips.
  editChip(index) {
    const item = this.#items[index];
    if (!item || !this.#input) return;
    this.#stage(tokenize(this.#input.value));
    this.#pull(this.#items.indexOf(item));
    this.#input.focus();
  }

  // Takes the chip out of the list and puts its text in the box, with the text
  // field now sitting where the chip was.
  #pull(index) {
    this.#saveSnapshot();
    const [item] = this.#items.splice(index, 1);
    this.#at = index;
    this.#putInBox(item.raw);
  }

  // Puts a term in the box. A quoted value (album:"trip to park") gets the
  // cursor just inside the closing quote, so typing edits the value and keeps
  // the quotes.
  #putInBox(raw) {
    this.#input.value = raw;
    const pos = raw.length > 1 && raw.endsWith('"') ? raw.length - 1 : raw.length;
    this.#input.setSelectionRange(pos, pos);
    this.#syncChips();
    this.#handleInput();
  }

  // Remembers the chips so Escape can put them back.
  #saveSnapshot() {
    this.#snapshot = { items: this.#items.map(i => ({ ...i })), at: this.#at, logical: [...this.#logical] };
  }

  // Escape while editing (or after picking a recent): the chips come back as
  // they were and the box is emptied.
  #cancelEdit() {
    const snapshot = this.#snapshot;
    this.#snapshot = null;
    this.#input.value = '';
    if (snapshot) {
      this.#items = snapshot.items;
      this.#at = snapshot.at;
      this.#logical = snapshot.logical;
    }
    this.#syncChips();
  }

  // A quick filter, date range or help example: what is typed so far and the
  // new terms become chips at the text field. Nothing is searched until Enter.
  #addFromPanel(terms) {
    this.#stage([...tokenize(this.#input.value), ...terms]);
    this.#input.value = '';
    this.#snapshot = null;
    this.#datesOpen = false;
    this.#syncChips();
    this.#input.focus();
    this.#handleInput();
  }

  // A recent: its chips replace the ones in the box (Escape brings those back).
  // Nothing is searched until Enter.
  #useRecent(text) {
    this.#saveSnapshot();
    const tokens = tokenize(text);
    this.#items = tokens.filter(t => !isLogicalToken(t)).map(raw => ({ raw, staged: true }));
    this.#logical = tokens.filter(isLogicalToken);
    this.#at = this.#items.length;
    this.#input.value = '';
    this.#syncChips();
    this.#input.focus();
    this.#handleInput();
  }

  // True when the cursor is at the end of a term that is just a key name that
  // takes free text (album, tags, loc...), so a ':' typed now should add quotes.
  #typedKeyWantsQuotes(text, pos) {
    if (text[pos] !== undefined && text[pos] !== ' ') return false;
    const word = splitCommitted(text.slice(0, pos)).rest;
    return /^[A-Za-z_]+$/.test(word) && keyWantsQuotes(word);
  }

  // Quote handling while typing: a ':' after a free-text key adds a pair of
  // quotes, a closing quote steps over the quote that is already there, an
  // opening quote typed inside an empty pair is ignored (the habit of typing
  // album:"...") and Backspace between a pair of quotes removes both.
  #handleBeforeInput = (e) => {
    const input = this.#input;
    const pos = input.selectionStart;
    if (pos !== input.selectionEnd) return;
    const v = input.value;
    const insideQuote = (v.slice(0, pos).match(/"/g) || []).length % 2 === 1;
    if (e.inputType === 'insertText' && e.data === ':' && this.#typedKeyWantsQuotes(v, pos)) {
      // Typing the colon of a free-text key (album:) adds the quotes, like
      // picking the key from the list does.
      e.preventDefault();
      input.setRangeText(':""', pos, pos, 'end');
      input.setSelectionRange(pos + 2, pos + 2);
      this.#handleInput();
    } else if (e.inputType === 'insertText' && e.data === '"' && v[pos] === '"' && insideQuote) {
      // Between an empty pair (album:"|"), a typed quote is the opening quote
      // out of habit: the pair is already there, so ignore it. Otherwise it is
      // the closing quote: step over the one that is already there.
      e.preventDefault();
      if (v[pos - 1] !== '"') input.setSelectionRange(pos + 1, pos + 1);
    } else if (e.inputType === 'deleteContentBackward') {
      if (!v && this.#at > 0) {
        e.preventDefault();
        this.#takeLast();
      } else if (v[pos - 1] === '"' && v[pos] === '"' && insideQuote) {
        e.preventDefault();
        input.setRangeText('', pos - 1, pos + 1, 'end');
        this.#handleInput();
      }
    }
  };

  #handleInput = () => {
    this.#commitTyped();
    this.#fitInput();
    this.#syncClear();
    this.#active = -1;
    this.#openPanel();
    this.#render();
  };

  #options() {
    return [...this.#panel.querySelectorAll('.opt')];
  }

  #setActive(idx) {
    const opts = this.#options();
    opts.forEach(o => o.classList.remove('active'));
    this.#active = idx;
    if (idx >= 0 && opts[idx]) {
      opts[idx].classList.add('active');
      opts[idx].scrollIntoView({ block: 'nearest' });
      this.#input.setAttribute('aria-activedescendant', opts[idx].id);
    } else {
      this.#input.removeAttribute('aria-activedescendant');
    }
  }

  #handleKeydown = (e) => {
    if (e.isComposing) return;
    const opts = this.#options();
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        this.#openPanel();
        if (opts.length) this.#setActive((this.#active + 1) % opts.length);
        break;
      case 'ArrowUp':
        e.preventDefault();
        if (opts.length) this.#setActive(this.#active <= 0 ? opts.length - 1 : this.#active - 1);
        break;
      case 'Enter':
        e.preventDefault();
        if (this.#active >= 0 && opts[this.#active]) {
          opts[this.#active].click();
        } else if (this.#field) {
          this.#commitAll();
        } else {
          this.#search();
        }
        break;
      case 'Backspace':
        if (!this.#input.value && this.#at > 0) {
          e.preventDefault();
          this.#takeLast();
        }
        break;
      case 'Escape':
        // In a dialog (field mode), Escape that closes the panel or undoes an
        // edit must not also close the dialog.
        if (this.#field && (this.#open || this.#snapshot)) e.stopPropagation();
        if (this.#snapshot) {
          e.preventDefault();
          this.#cancelEdit();
          this.#closePanel();
          this.#input.blur();
        } else if (this.#open) {
          e.preventDefault();
          this.#closePanel();
          this.#input.blur();
        }
        break;
    }
  };

  // --- Submitting ---

  // Searches the chips with `tokens` (what was typed) added at the text field.
  #submit(tokens) {
    if (this.#field) return;
    const typed = tokens.filter(t => !isEmptyTerm(t));
    let logical = this.#logical;
    const terms = [];
    for (const t of typed) {
      if (isLogicalToken(t)) logical = [t];
      else terms.push(t);
    }
    let list = this.#items.map(i => i.raw);
    list.splice(this.#at, 0, ...terms);
    // drop repeats (any letter case), keeping the first
    const seen = new Set();
    list = list.filter(t => !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));
    // No terms left but chips were removed: that clears the search.
    if (!list.length && !this.#dirty()) return;
    const text = list.length ? [...list, ...logical].join(' ') : '';
    if (text) saveRecent(text);
    this.#input.value = '';
    this.#closePanel();
    this.#input.blur();
    this.dispatchEvent(new CustomEvent('pl-search', { detail: { text }, bubbles: true, composed: true }));
    // The route normally resets the chips through the `query` setter; do it here
    // too in case the search ends up at the same address.
    this.#resetItems();
    this.#syncChips();
  }

  // --- Panel rendering ---

  // Returns the panel html for what is typed. Rows with class "opt" are
  // keyboard-navigable and carry data-act / data-val for #handlePanelClick.
  #render() {
    if (!this.#open) return;
    this.#placePanel();
    const text = this.#input.value;
    const partial = partialToken(text);
    // Problems with the running search (the chips only show a red outline).
    let html = this.#items.map(i => parseToken(i.raw)).filter(p => p.error).map(p => /* html */ `
      <div class="note err"><sl-icon name="exclamation-triangle"></sl-icon> ${escapeHtml(p.error)}</div>`).join('');

    if (partial.includes(':')) {
      html += this.#renderValues(partial);
    } else if (partial) {
      html += this.#renderKeys(partial);
    } else {
      html += this.#renderMatchRow() + this.#renderDefaults();
    }

    html += /* html */ `
      <div class="foot">
        <button type="button" class="link opt" id="opt-help" role="option" data-act="help">
          <sl-icon name="question-circle"></sl-icon> How search works
        </button>
      </div>`;
    // Re-rendering would scroll the suggestion rows back to the start.
    const scrolled = Object.fromEntries([...this.#panel.querySelectorAll('.row-scroll')]
      .map(r => [r.dataset.row, r.querySelector('.track').scrollLeft]));
    this.#panel.innerHTML = html;
    for (const r of this.#panel.querySelectorAll('.row-scroll')) {
      r.querySelector('.track').scrollLeft = scrolled[r.dataset.row] || 0;
    }
    this.#updateRows();
    requestAnimationFrame(() => this.#updateRows()); // again once laid out
    this.#options().forEach((o, i) => { if (!o.id) o.id = `opt-${i}`; });
    this.#active = -1;
  }

  // Shows each suggestion row's arrows (and edge fades) only where there is
  // more to scroll to.
  #updateRows() {
    for (const row of this.#panel.querySelectorAll('.row-scroll')) {
      const t = row.querySelector('.track');
      row.toggleAttribute('more-before', t.scrollLeft > 1);
      row.toggleAttribute('more-after', t.scrollLeft + t.clientWidth < t.scrollWidth - 1);
    }
  }

  // A sideways-scrolling row of suggestions, with arrows at both ends.
  #scrollRow(name, label, items) {
    if (!items.length) return '';
    return /* html */ `
      <div class="sec">${label}</div>
      <div class="row-scroll" data-row="${name}">
        <button type="button" class="arrow prev" data-act="scroll-row" data-dir="-1" aria-label="Scroll left" tabindex="-1">
          <sl-icon name="chevron-left"></sl-icon>
        </button>
        <div class="track">${items.join('')}</div>
        <button type="button" class="arrow next" data-act="scroll-row" data-dir="1" aria-label="Scroll right" tabindex="-1">
          <sl-icon name="chevron-right"></sl-icon>
        </button>
      </div>`;
  }

  #personTerm(p) {
    return `people:${quoteIfNeeded(p.name)}`;
  }

  #placeTerm(p) {
    return `location:${quoteIfNeeded(p.name)}`;
  }

  // A face button (no name: the name is in the tooltip).
  #faceButton(p, act = 'add') {
    return /* html */ `
      <button type="button" class="opt face" role="option" data-act="${act}"
              data-val="${escapeHtml(this.#personTerm(p))}" title="${escapeHtml(p.name)}" aria-label="${escapeHtml(p.name)}">
        <img loading="lazy" alt="" src="${escapeHtml(faceThumbnailUrl(p.uuid, p.cluster_id))}">
      </button>`;
  }

  #placeButton(p, act = 'add') {
    return /* html */ `
      <button type="button" class="opt chip" role="option" data-act="${act}" data-val="${escapeHtml(this.#placeTerm(p))}">
        <sl-icon name="geo-alt"></sl-icon>${escapeHtml(p.name)}
      </button>`;
  }

  #renderKeys(partial) {
    const p = partial.toLowerCase();
    const matches = KEYS.filter(k => k.name.startsWith(p) || k.aliases.some(a => a.startsWith(p)));
    const hint = `<div class="note">Press Enter to search for <b>${escapeHtml(partial)}</b>` +
      (matches.length ? ', or pick a field:' : '.') + '</div>';
    const rows = matches.map(k => /* html */ `
      <div class="opt row" role="option" data-act="key" data-val="${escapeHtml(k.name)}">
        <span class="key">${escapeHtml(k.name)}:</span>
        <span class="desc">${escapeHtml(k.hint)}</span>
      </div>`).join('');
    return hint + rows;
  }

  #renderValues(partial) {
    const i = partial.indexOf(':');
    const keyName = partial.slice(0, i).toLowerCase();
    const typed = partial.slice(i + 1).replace(/"/g, '').toLowerCase();
    const def = KEYS.find(k => k.name === keyName || k.aliases.includes(keyName));
    if (!def) {
      // Keys the server accepts but we do not suggest (uuid, raw...) get no help.
      const { error } = parseToken(`${partial.slice(0, i)}:x`);
      return error ? `<div class="note">${escapeHtml(error)}</div>` : '';
    }

    let html = `<div class="note"><b>${escapeHtml(def.name)}:</b> ${escapeHtml(def.hint)}. Press Enter to search.</div>`;
    const values = (def.values || []).filter(v => v.startsWith(typed));
    html += values.map(v => /* html */ `
      <div class="opt row" role="option" data-act="value" data-val="${escapeHtml(`${def.name}:${quoteIfNeeded(v)}`)}">
        <span class="key">${escapeHtml(def.name)}:</span><span>${escapeHtml(v)}</span>
      </div>`).join('');

    // People and places: the suggested ones whose name (or a word of it) starts
    // with what is typed.
    const matches = (name) => !typed || name.toLowerCase().split(/\s+/).concat(name.toLowerCase())
      .some(w => w.startsWith(typed));
    if (def.name === 'people') {
      html += (this.#suggestions?.people || []).filter(p => matches(p.name)).map(p => /* html */ `
        <div class="opt row" role="option" data-act="value" data-val="${escapeHtml(this.#personTerm(p))}">
          <span class="face small"><img loading="lazy" alt="" src="${escapeHtml(faceThumbnailUrl(p.uuid, p.cluster_id))}"></span>
          <span>${escapeHtml(p.name)}</span>
        </div>`).join('');
    } else if (def.name === 'location') {
      html += (this.#suggestions?.places || []).filter(p => matches(p.name)).map(p => /* html */ `
        <div class="opt row" role="option" data-act="value" data-val="${escapeHtml(this.#placeTerm(p))}">
          <sl-icon name="geo-alt"></sl-icon><span>${escapeHtml(p.name)}</span>
        </div>`).join('');
    }
    return html;
  }

  // "Match: all terms | any term" (AND / OR). Shown when two or more terms
  // are showing as chips, since it makes no difference with fewer.
  #renderMatchRow() {
    const terms = [...this.#items.map(i => i.raw), ...this.#logical, ...tokenize(this.#input.value)];
    if (terms.filter(t => !isLogicalToken(t) && !isEmptyTerm(t)).length < 2) return '';
    const op = getLogical(terms);
    const btn = (value, label) => /* html */ `
      <button type="button" class="opt seg ${op === value ? 'on' : ''}" role="option"
              data-act="match" data-val="${value}" aria-pressed="${op === value}">${label}</button>`;
    return /* html */ `
      <div class="match">
        <span class="match-label">Match</span>
        <span class="seg-group">${btn('AND', 'All terms')}${btn('OR', 'Any term')}</span>
      </div>`;
  }

  #renderDefaults() {
    const presets = (group) => PRESETS.filter(p => p.group === group).map(p => /* html */ `
      <button type="button" class="opt chip" role="option" data-act="preset" data-val="${escapeHtml(p.term)}">
        <sl-icon name="${p.icon}"></sl-icon>${escapeHtml(p.label)}
      </button>`).join('');

    const today = localDateString();
    const dates = this.#datesOpen ? /* html */ `
      <div class="dates">
        <sl-input id="from" type="date" size="small" label="From" value="${today}" max="${today}"></sl-input>
        <sl-input id="to" type="date" size="small" label="To" value="${today}" max="${today}"></sl-input>
        <sl-button id="apply-dates" size="small" variant="primary" data-act="dates">Apply</sl-button>
      </div>` : '';

    let html = /* html */ `
      <div class="sec">Quick filters</div>
      <div class="chips" data-group="date">
        ${presets('date')}
        <button type="button" class="opt chip" role="option" data-act="pick-dates">
          <sl-icon name="calendar-range"></sl-icon>Pick dates...
        </button>
      </div>
      ${dates}
      <div class="chips" data-group="item">${presets('item')}</div>`;

    html += this.#scrollRow('people', 'People', (this.#suggestions?.people || []).map(p => this.#faceButton(p)));
    html += this.#scrollRow('places', 'Places', (this.#suggestions?.places || []).map(p => this.#placeButton(p)));

    const recents = loadRecents();
    if (recents.length) {
      html += /* html */ `<div class="sec">Recent <button type="button" class="link" data-act="clear-recents">Clear</button></div>`;
      html += recents.map(r => /* html */ `
        <div class="opt row" role="option" data-act="recent" data-val="${escapeHtml(r)}">
          <sl-icon name="clock-history"></sl-icon>
          <span class="recent-text">${escapeHtml((getLogical(tokenize(r)) === 'OR' ? 'Any of: ' : '') + tokenize(r).map(t => parseToken(t)).filter(p => p.kind !== 'logical')
            .map(p => (p.kind === 'field' && p.label === p.value && p.key) ? `${p.key}: ${p.label}` : p.label).join('  \u00b7  '))}</span>
          <button type="button" class="x" data-act="remove-recent" data-val="${escapeHtml(r)}" aria-label="Remove">
            <sl-icon name="x"></sl-icon>
          </button>
        </div>`).join('');
    }
    return html;
  }

  // --- Panel actions ---

  #handlePanelClick = (e) => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const val = el.dataset.val;
    switch (el.dataset.act) {
      case 'key':
        // Free-text keys get a pair of quotes, with the cursor between them.
        if (keyWantsQuotes(val)) this.#replacePartial(`${val}:""`, 1);
        else this.#replacePartial(`${val}:`);
        break;
      case 'value':
        this.#replacePartial(`${val} `);
        break;
      case 'add':
        this.#addFromPanel([val]);
        break;
      case 'scroll-row': {
        const track = el.closest('.row-scroll').querySelector('.track');
        track.scrollBy({ left: Number(el.dataset.dir) * track.clientWidth * 0.8, behavior: 'smooth' });
        break;
      }
      case 'preset':
        this.#addFromPanel([val]);
        break;
      case 'recent':
        this.#useRecent(val);
        break;
      case 'remove-recent':
        e.stopPropagation();
        removeRecent(val);
        this.#render();
        break;
      case 'clear-recents':
        clearRecents();
        this.#render();
        break;
      case 'match':
        // Only switches AND / OR for the chips; Enter searches.
        this.#logical = withLogical([], val);
        this.#syncChips();
        this.#render();
        break;
      case 'pick-dates':
        this.#datesOpen = !this.#datesOpen;
        this.#render();
        break;
      case 'dates': {
        const from = this.#panel.querySelector('#from')?.value;
        const to = this.#panel.querySelector('#to')?.value;
        if (from && to) this.#addFromPanel([buildRangeTerm(from, to)]);
        break;
      }
      case 'help':
        this.#closePanel();
        this.#help.show();
        break;
    }
  };

  // Replaces the term being typed with `text` and keeps typing, with the
  // cursor `back` characters before the end.
  #replacePartial(text, back = 0) {
    const cur = this.#input.value;
    const partial = partialToken(cur);
    this.#input.value = cur.slice(0, cur.length - partial.length) + text;
    this.#input.focus();
    const pos = this.#input.value.length - back;
    this.#input.setSelectionRange(pos, pos);
    this.#handleInput();
  }

  // --- Help dialog ---

  #buildHelp() {
    const table = this.shadowRoot.getElementById('help-table');
    const rows = KEYS.map(k => /* html */ `
      <tr>
        <td><code>${escapeHtml(k.name)}:</code></td>
        <td>${escapeHtml(k.hint)}</td>
        <td><button type="button" class="example" data-term="${escapeHtml(k.example)}">${escapeHtml(k.example)}</button></td>
      </tr>`).join('');
    table.innerHTML = rows;
    table.addEventListener('click', (e) => {
      const btn = e.target.closest('.example');
      if (!btn) return;
      this.#help.hide();
      this.#addFromPanel(tokenize(btn.dataset.term));
    });
  }
}

customElements.define('pl-search-bar', PlSearchBar);
