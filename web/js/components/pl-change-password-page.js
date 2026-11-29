import { logout } from '../authn.mjs';

import sheet from "./styles/pl-login-page.css" with { type: "css" };
import pageSheet from "./styles/pl-change-password-page.css" with { type: "css" };

// Full-screen page shown while the user must choose a new password (new
// account or admin reset). It looks like the login page and offers nothing
// else in the app until the password is changed.
class PlChangePasswordPage extends HTMLElement {

  static template = document.createElement('template');
  static {
    this.template.innerHTML = // html
      `
      <div class="login-container">
        <div class="login-card">
          <img src="assets/icon-454.png" alt="Photo-Loka" class="logo">

          <div id="form-view">
            <h1>Choose a new password</h1>
            <p class="intro">
              Your password was set by an administrator. Enter it below as the
              current password, then pick a new one to continue.
            </p>
            <pl-password-form id="form"></pl-password-form>
            <sl-button id="logout-btn" variant="text">Log out</sl-button>
          </div>

          <!-- Shown once the password has been changed -->
          <div id="done" hidden>
            <sl-icon class="success-icon" name="check-circle-fill"></sl-icon>
            <h1>Password changed</h1>
            <p class="intro">Your new password is set. You can use it the next time you log in.</p>
            <sl-button id="continue-btn" variant="primary" size="large">Continue</sl-button>
          </div>
        </div>
      </div>
    `;
  }

  constructor() {
    super().attachShadow({ mode: 'open' });
    this.shadowRoot.adoptedStyleSheets = [sheet, pageSheet];
  }

  connectedCallback() {
    this.shadowRoot.appendChild(this.constructor.template.content.cloneNode(true));

    // Confirm the change on this page, then let the user continue when ready.
    this.shadowRoot.getElementById('form').addEventListener('pl-password-changed', () => {
      this.shadowRoot.getElementById('form-view').hidden = true;
      this.shadowRoot.getElementById('done').hidden = false;
      this.shadowRoot.getElementById('continue-btn').focus();
    });

    this.shadowRoot.getElementById('continue-btn').addEventListener('click', () => {
      const params = new URLSearchParams(window.location.hash.split('?')[1]);
      window.location.hash = params.get('goto') || '/app';
    });

    this.shadowRoot.getElementById('logout-btn').addEventListener('click', async () => {
      await logout();
      window.location.hash = '/login';
    });

    requestAnimationFrame(() => this.shadowRoot.getElementById('form').focus());
  }
}

customElements.define('pl-change-password-page', PlChangePasswordPage);
