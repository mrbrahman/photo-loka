import { parseToken } from '../search-query.mjs';
import { escapeHtml } from '../utils.mjs';
import sheet from "./styles/pl-search-terms.css" with { type: "css" };

// Chips for search terms. It only shows chips and reports what the user did;
// the owner (the search bar) decides what that means.
//
// Two uses: inside the search box (the `inline` attribute: just the chips, no
// AND/OR switch or messages) and, on phones, as a row under the header, which
// also has the AND/OR switch, a Clear link and the messages for bad terms.
//
// Set `items` ([{ raw, staged }], `staged` = typed but not searched yet) and
// `offset` (the position of the first item in the full list of chips, when
// this shows only part of it). Set `op` ('AND' | 'OR') for the row's switch.
//
// Events (bubbling, composed):
//   pl-search-remove ({ index })  the x on a chip
//   pl-search-edit   ({ index })  a click on the chip itself
//   pl-search-op     ({ op })     the AND/OR switch
//   pl-search-clear               the Clear link
// `index` counts from the start of the full list (`offset` included).
class PlSearchTerms extends HTMLElement {
  #items = [];
  #offset = 0;
  #op = 'AND';

  constructor() {
    super().attachShadow({ mode: 'open' }); // sets "this" and "this.shadowRoot"
    this.shadowRoot.adoptedStyleSheets = [sheet];
    this.shadowRoot.addEventListener('click', this.#handleClick);
    this.shadowRoot.addEventListener('sl-remove', this.#handleRemove);
    // A face that fails to load shows a person icon instead.
    this.shadowRoot.addEventListener('error', (e) => {
      if (e.target.tagName === 'IMG' && e.target.closest('sl-tag.face')) {
        e.target.replaceWith(Object.assign(document.createElement('sl-icon'), { name: 'person' }));
      }
    }, true);
  }

  set items(items) {
    this.#items = items || [];
    this.#render();
  }

  set offset(n) {
    this.#offset = n || 0;
  }

  set op(op) {
    this.#op = op === 'OR' ? 'OR' : 'AND';
    this.#render();
  }

  #emit(name, detail = {}) {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  #handleRemove = (e) => {
    const i = e.target.dataset.i;
    if (i !== undefined) this.#emit('pl-search-remove', { index: this.#offset + Number(i) });
  };

  #handleClick = (e) => {
    const btn = e.target.closest('button[data-op], button#clear-all');
    if (btn) {
      if (btn.id === 'clear-all') this.#emit('pl-search-clear');
      else this.#emit('pl-search-op', { op: btn.dataset.op });
      return;
    }
    // A click on a chip itself (not its x) edits it.
    const tag = e.target.closest('sl-tag');
    const onRemove = e.composedPath().some(el => el.part?.contains?.('remove-button'));
    if (tag?.dataset.i !== undefined && !onRemove) {
      this.#emit('pl-search-edit', { index: this.#offset + Number(tag.dataset.i) });
    }
  };

  #render() {
    const inline = this.hasAttribute('inline');
    const parsed = this.#items.map(item => ({ ...parseToken(item.raw), raw: item.raw }));
    this.toggleAttribute('has-terms', parsed.length > 0);
    if (!parsed.length) {
      this.shadowRoot.innerHTML = '';
      return;
    }

    const chips = parsed.map((p, i) => {
      // A suggested person shows as just their face; the name is in the tooltip.
      if (p.face && !p.error) {
        return /* html */ `
          <sl-tag pill removable size="medium" variant="neutral" class="face" data-i="${i}"
                  data-raw="${escapeHtml(p.raw)}" aria-label="${escapeHtml(p.value)}"
                  title="${escapeHtml(p.value + ' (click to edit)')}">
            <img src="${escapeHtml(p.face)}" alt="${escapeHtml(p.value)}">
          </sl-tag>`;
      }
      const variant = p.error ? 'danger' : 'neutral';
      const keyPart = p.kind === 'field' && p.key && p.label === p.value
        ? `<span class="k">${escapeHtml(p.key)}</span> ` : '';
      return /* html */ `
        <sl-tag pill removable size="medium" variant="${variant}" data-i="${i}" data-raw="${escapeHtml(p.raw)}"
                title="${escapeHtml((p.error || p.raw) + ' (click to edit)')}">
          <sl-icon name="${p.error ? 'exclamation-triangle' : p.icon}"></sl-icon>
          ${keyPart}${escapeHtml(p.label)}
        </sl-tag>`;
    }).join('');

    // In the search box the AND/OR choice lives in the bar's panel (a control
    // that pops in here would shift the text field), and the messages for bad
    // terms are listed there too.
    const many = !inline && parsed.length > 1;
    const logic = many ? /* html */ `
      <span class="logic" role="group" aria-label="Combine terms"
            title="AND: items matching every term. OR: items matching any term.">
        <button type="button" data-op="AND" class="${this.#op === 'AND' ? 'on' : ''}">AND</button>
        <button type="button" data-op="OR" class="${this.#op === 'OR' ? 'on' : ''}">OR</button>
      </span>` : '';
    const clear = many ? '<button type="button" id="clear-all">Clear</button>' : '';
    const errors = inline ? '' : parsed.filter(p => p.error).map(p => /* html */ `
      <div class="msg"><sl-icon name="exclamation-triangle"></sl-icon>${escapeHtml(p.error)}</div>`).join('');

    this.shadowRoot.innerHTML = /* html */ `
      <div id="row">${chips}${logic}${clear}</div>
      ${errors}
    `;
  }
}

customElements.define('pl-search-terms', PlSearchTerms);
