import { changePassword } from '../authn.mjs';

import sheet from "./styles/pl-password-form.css" with { type: "css" };

// Change-password form (current + new + confirm). Used on the account page and
// on the forced change-password page. On success the server has replaced this
// device's token (see authn.changePassword) and the element fires
// 'pl-password-changed'.
class PlPasswordForm extends HTMLElement {

  static template = document.createElement('template');
  static {
    this.template.innerHTML = // html
      `
      <form id="form">
        <sl-input id="current" label="Current password" type="password" password-toggle
          autocomplete="current-password" required></sl-input>
        <sl-input id="new" label="New password" type="password" password-toggle
          autocomplete="new-password" minlength="8" required
          help-text="At least 8 characters"></sl-input>
        <sl-input id="confirm" label="Confirm new password" type="password" password-toggle
          autocomplete="new-password" required></sl-input>
        <div id="error" class="error"></div>
        <sl-button id="submit" type="submit" variant="primary" size="large">Change password</sl-button>
      </form>
    `;
  }

  constructor() {
    super().attachShadow({ mode: 'open' });
    this.shadowRoot.adoptedStyleSheets = [sheet];
  }

  connectedCallback() {
    this.shadowRoot.appendChild(this.constructor.template.content.cloneNode(true));
    this.shadowRoot.getElementById('form').addEventListener('submit', (e) => this.#submit(e));
  }

  focus() {
    this.shadowRoot.getElementById('current')?.focus();
  }

  async #submit(e) {
    e.preventDefault();
    let sr = this.shadowRoot;
    let current = sr.getElementById('current').value;
    let next = sr.getElementById('new').value;
    let confirm = sr.getElementById('confirm').value;
    let error = sr.getElementById('error');
    let btn = sr.getElementById('submit');

    error.textContent = '';
    if (next.length < 8) {
      error.textContent = 'New password must be at least 8 characters';
      return;
    }
    if (next !== confirm) {
      error.textContent = 'New passwords do not match';
      return;
    }
    if (next === current) {
      error.textContent = 'New password must be different from the current one';
      return;
    }

    btn.loading = true;
    try {
      await changePassword(current, next);
      for (let id of ['current', 'new', 'confirm']) sr.getElementById(id).value = '';
      this.dispatchEvent(new CustomEvent('pl-password-changed', { bubbles: true, composed: true }));
    } catch (err) {
      error.textContent = err.message;
    } finally {
      btn.loading = false;
    }
  }
}

customElements.define('pl-password-form', PlPasswordForm);
