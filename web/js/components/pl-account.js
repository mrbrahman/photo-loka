import { notify, showConfirmDialog, escapeHtml, timeAgo, formatDbTime, describeUserAgent } from '../utils.mjs';
import { getMe, updateMyEmail, getMySessions, getMyTokens, createMyToken, revokeMyToken } from '../api/account-api.mjs';

import sheet from "./styles/pl-account.css" with { type: "css" };

// "My Account": profile, password, sessions (view only) and API tokens.
class PlAccount extends HTMLElement {

  static template = document.createElement('template');
  static {
    this.template.innerHTML = // html
      `
      <div class="container">
        <h2>My account</h2>

        <section class="card">
          <h3>Profile</h3>
          <div id="profile"><div class="loading">Loading...</div></div>
        </section>

        <section class="card">
          <h3>Change password</h3>
          <p class="hint">Changing your password logs you out on all other devices.</p>
          <pl-password-form id="password-form"></pl-password-form>
        </section>

        <section class="card">
          <h3>Sessions</h3>
          <p class="hint">Devices where you are logged in.</p>
          <div id="sessions"><div class="loading">Loading...</div></div>
        </section>

        <section class="card">
          <div class="card-header">
            <h3>API tokens</h3>
            <sl-button id="new-token-btn" size="small" variant="primary">
              <sl-icon slot="prefix" name="plus-lg"></sl-icon>
              New token
            </sl-button>
          </div>
          <p class="hint">For scripts and tools, e.g. <code>curl -H "Authorization: Bearer &lt;token&gt;"</code>.</p>
          <div id="tokens"><div class="loading">Loading...</div></div>
        </section>

        <!-- New token form -->
        <sl-dialog id="new-token-dialog" label="New API token">
          <div class="form">
            <sl-input id="token-name" label="Name" placeholder="e.g. backup script" maxlength="64" required></sl-input>
            <sl-input id="token-days" label="Expires in (days)" type="number" value="365" min="1" max="36500"></sl-input>
          </div>
          <sl-button slot="footer" id="new-token-cancel-btn" variant="default">Cancel</sl-button>
          <sl-button slot="footer" id="new-token-submit-btn" variant="primary">Create</sl-button>
        </sl-dialog>

        <!-- Shown once after creation -->
        <sl-dialog id="token-dialog" label="Token created">
          <p>Copy this token now. It will not be shown again.</p>
          <div id="token-value" class="token-value"></div>
          <sl-button slot="footer" id="copy-token-btn" variant="primary">
            <sl-icon slot="prefix" name="clipboard"></sl-icon>
            Copy
          </sl-button>
          <sl-button slot="footer" id="token-close-btn" variant="default">Close</sl-button>
        </sl-dialog>
      </div>
    `;
  }

  constructor() {
    super().attachShadow({ mode: 'open' });
    this.shadowRoot.adoptedStyleSheets = [sheet];
  }

  #el(id) { return this.shadowRoot.getElementById(id); }

  connectedCallback() {
    this.shadowRoot.appendChild(this.constructor.template.content.cloneNode(true));

    this.#el('password-form').addEventListener('pl-password-changed', () => {
      notify('Password changed. Other devices were logged out.', 'success');
      this.#loadSessions();
    });

    this.#el('new-token-btn').addEventListener('click', () => this.#showNewTokenDialog());
    this.#el('new-token-cancel-btn').addEventListener('click', () => this.#el('new-token-dialog').hide());
    this.#el('new-token-submit-btn').addEventListener('click', () => this.#createToken());
    // Put the cursor in the name field when the dialog opens (Shoelace would
    // focus the panel).
    let tokenDialog = this.#el('new-token-dialog');
    tokenDialog.addEventListener('sl-initial-focus', (e) => {
      if (e.target !== tokenDialog) return;
      e.preventDefault();
      this.#el('token-name').focus();
    });
    // Enter in the name or days field creates the token (the dialog is not a <form>).
    this.#el('new-token-dialog').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.target.tagName !== 'SL-INPUT') return;
      e.preventDefault();
      let btn = this.#el('new-token-submit-btn');
      if (!btn.loading) btn.click();
    });
    this.#el('copy-token-btn').addEventListener('click', () => this.#copyToken());
    this.#el('token-close-btn').addEventListener('click', () => this.#el('token-dialog').hide());
    this.#el('tokens').addEventListener('click', (e) => this.#onRevoke(e));
    this.#el('profile').addEventListener('click', (e) => {
      if (e.target.closest('#save-email-btn')) this.#saveEmail();
    });

    this.#loadProfile();
    this.#loadSessions();
    this.#loadTokens();
  }

  // --- Profile ---

  async #loadProfile() {
    let box = this.#el('profile');
    try {
      let me = await getMe();
      box.innerHTML = `
        <div class="row">
          <span class="label">Username</span>
          <span>${escapeHtml(me.username)}</span>
        </div>
        <div class="row">
          <span class="label">Role</span>
          <sl-badge variant="${me.role === 'admin' ? 'primary' : 'neutral'}" pill>${escapeHtml(me.role)}</sl-badge>
        </div>
        <div class="email-row">
          <sl-input id="email" label="Email (optional)" type="email" autocomplete="email"></sl-input>
          <sl-button id="save-email-btn" variant="default">Save</sl-button>
        </div>
        <p class="hint">Not used to send anything yet.</p>
      `;
      this.#el('email').value = me.email || '';
    } catch (err) {
      box.innerHTML = '<div class="error">Failed to load profile</div>';
      console.error(err);
    }
  }

  async #saveEmail() {
    let btn = this.#el('save-email-btn');
    btn.loading = true;
    try {
      await updateMyEmail(this.#el('email').value.trim());
      notify('Email saved', 'success');
    } catch (err) {
      notify(escapeHtml(err.error?.message || 'Failed to save email'), 'error');
    } finally {
      btn.loading = false;
    }
  }

  // --- Sessions (view only) ---

  async #loadSessions() {
    let box = this.#el('sessions');
    try {
      let { sessions } = await getMySessions();
      box.innerHTML = sessions.map(s => `
        <div class="item">
          <sl-icon name="${/Android|iOS/.test(describeUserAgent(s.user_agent)) ? 'phone' : 'laptop'}"></sl-icon>
          <div class="item-body">
            <div class="name">
              ${escapeHtml(describeUserAgent(s.user_agent))}
              ${s.current ? '<sl-badge variant="success" pill>this device</sl-badge>' : ''}
            </div>
            <div class="meta">Last active ${escapeHtml(timeAgo(s.last_used_at))}</div>
            <div class="meta">Signed in ${escapeHtml(formatDbTime(s.created_at))}</div>
          </div>
        </div>
      `).join('') || '<div class="empty">No active sessions</div>';
    } catch (err) {
      box.innerHTML = '<div class="error">Failed to load sessions</div>';
      console.error(err);
    }
  }

  // --- API tokens ---

  async #loadTokens() {
    let box = this.#el('tokens');
    try {
      let { tokens } = await getMyTokens();
      box.innerHTML = tokens.map(t => `
        <div class="item">
          <sl-icon name="key"></sl-icon>
          <div class="item-body">
            <div class="name">${escapeHtml(t.name)}</div>
            <div class="meta">Expires ${escapeHtml(formatDbTime(t.expires_at))}</div>
            <div class="meta">Last used: ${escapeHtml(t.last_used_at ? timeAgo(t.last_used_at) : 'never')}</div>
          </div>
          <sl-icon-button name="trash" label="Revoke token" data-token-id="${t.token_id}"
            data-token-name="${escapeHtml(t.name)}"></sl-icon-button>
        </div>
      `).join('') || '<div class="empty">No API tokens</div>';
    } catch (err) {
      box.innerHTML = '<div class="error">Failed to load tokens</div>';
      console.error(err);
    }
  }

  #showNewTokenDialog() {
    this.#el('token-name').value = '';
    this.#el('token-days').value = '365';
    this.#el('new-token-dialog').show();
  }

  async #createToken() {
    let name = this.#el('token-name').value.trim();
    let days = parseInt(this.#el('token-days').value, 10);
    if (!name) {
      notify('Enter a name for the token', 'warning');
      return;
    }
    if (isNaN(days) || days < 1) {
      notify('Enter a valid number of days', 'warning');
      return;
    }

    let btn = this.#el('new-token-submit-btn');
    btn.loading = true;
    try {
      let data = await createMyToken(name, days);
      this.#el('new-token-dialog').hide();
      this.#el('token-value').textContent = data.token;
      this.#el('token-dialog').show();
      await this.#loadTokens();
    } catch (err) {
      notify(escapeHtml(err.error?.message || 'Failed to create token'), 'error');
    } finally {
      btn.loading = false;
    }
  }

  async #copyToken() {
    try {
      await navigator.clipboard.writeText(this.#el('token-value').textContent);
      notify('Token copied to clipboard', 'success');
    } catch (err) {
      notify('Failed to copy token', 'error');
    }
  }

  async #onRevoke(e) {
    let btn = e.target.closest('[data-token-id]');
    if (!btn) return;

    let choice = await showConfirmDialog(
      'Revoke token',
      `Revoke the token <strong>${escapeHtml(btn.dataset.tokenName)}</strong>? Anything using it stops working.`,
      'Revoke', 'Cancel'
    );
    if (choice !== 1) return;

    try {
      await revokeMyToken(parseInt(btn.dataset.tokenId, 10));
      notify('Token revoked', 'success');
      await this.#loadTokens();
    } catch (err) {
      notify(escapeHtml(err.error?.message || 'Failed to revoke token'), 'error');
    }
  }
}

customElements.define('pl-account', PlAccount);
