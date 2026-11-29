import { notify, showConfirmDialog, escapeHtml, timeAgo, formatDbTime } from '../utils.mjs';
import { getUserInfo } from '../authn.mjs';
import {
  getUsers, createUser, updateUser, resetUserPassword, setUserDisabled,
  unlockUser, getUserTokens, revokeUserToken
} from '../api/admin-api.mjs';

import sheet from "./styles/pl-admin-users.css" with { type: "css" };

// Characters without look-alikes (no 0/O, 1/l/I), for passwords an admin reads out.
const PASSWORD_CHARS = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generatePassword(len = 12) {
  let bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, b => PASSWORD_CHARS[b % PASSWORD_CHARS.length]).join('');
}

class PlAdminUsers extends HTMLElement {

  #users = [];
  #selfId = null;
  #activeUser = null; // user whose action sheet / menu / dialog is open
  // Phone: tapping a card opens a bottom sheet. Above 640px (the mobile line,
  // see AGENTS.md) the card has a "..." menu instead.
  #wideQuery = window.matchMedia('(min-width: 641px)');

  static template = document.createElement('template');
  static {
    this.template.innerHTML = // html
      `
      <div class="container">
        <div class="header">
          <h2>Users</h2>
          <div class="header-actions">
            <sl-button id="add-btn" variant="primary" size="small">
              <sl-icon slot="prefix" name="person-plus"></sl-icon>
              Add
            </sl-button>
            <sl-icon-button id="refresh-btn" name="arrow-clockwise" label="Refresh"></sl-icon-button>
          </div>
        </div>

        <div id="content">
          <div class="loading">Loading users...</div>
        </div>

        <!-- Action sheet (phone only): opens from the bottom when a user card is tapped -->
        <sl-drawer id="actions-drawer" placement="bottom" class="sheet">
          <div id="actions" class="actions"></div>
        </sl-drawer>

        <!-- Add user -->
        <sl-dialog id="create-dialog" label="Add user">
          <div class="form">
            <sl-input id="new-username" label="Username" autocomplete="off" required
              help-text="3-32 letters, digits, '.', '_' or '-'"></sl-input>
            <sl-input id="new-email" label="Email (optional)" type="email" autocomplete="off"></sl-input>
            <sl-select id="new-role" label="Role" value="user">
              <sl-option value="user">User</sl-option>
              <sl-option value="admin">Admin</sl-option>
            </sl-select>
            <div>
              <sl-input id="new-password" label="Temporary password" type="password" password-toggle
                autocomplete="new-password" minlength="8" required
                help-text="At least 8 characters. The user must change it at first login."></sl-input>
              <sl-button class="gen-btn" size="small" variant="text" data-target="new-password">Generate</sl-button>
            </div>
          </div>
          <sl-button slot="footer" id="create-cancel-btn" variant="default">Cancel</sl-button>
          <sl-button slot="footer" id="create-submit-btn" variant="primary">Add user</sl-button>
        </sl-dialog>

        <!-- Edit user -->
        <sl-dialog id="edit-dialog" label="Edit user">
          <div class="form">
            <sl-input id="edit-username" label="Username" autocomplete="off" required
              help-text="3-32 letters, digits, '.', '_' or '-'"></sl-input>
            <sl-input id="edit-email" label="Email (optional)" type="email" autocomplete="off"></sl-input>
            <sl-select id="edit-role" label="Role">
              <sl-option value="user">User</sl-option>
              <sl-option value="admin">Admin</sl-option>
            </sl-select>
          </div>
          <sl-button slot="footer" id="edit-cancel-btn" variant="default">Cancel</sl-button>
          <sl-button slot="footer" id="edit-submit-btn" variant="primary">Save</sl-button>
        </sl-dialog>

        <!-- Reset password -->
        <sl-dialog id="reset-dialog" label="Reset password">
          <p id="reset-intro" class="dialog-text"></p>
          <div class="form">
            <div>
              <sl-input id="reset-password" label="Temporary password" type="password" password-toggle
                autocomplete="new-password" minlength="8" required
                help-text="At least 8 characters."></sl-input>
              <sl-button class="gen-btn" size="small" variant="text" data-target="reset-password">Generate</sl-button>
            </div>
          </div>
          <sl-button slot="footer" id="reset-cancel-btn" variant="default">Cancel</sl-button>
          <sl-button slot="footer" id="reset-submit-btn" variant="primary">Reset password</sl-button>
        </sl-dialog>

        <!-- API tokens (view / revoke) -->
        <sl-dialog id="tokens-dialog" label="API tokens">
          <div id="tokens-content"></div>
          <sl-button slot="footer" id="tokens-close-btn" variant="default">Close</sl-button>
        </sl-dialog>
      </div>
    `;
  }

  constructor() {
    super().attachShadow({ mode: 'open' });
    this.shadowRoot.adoptedStyleSheets = [sheet];
  }

  connectedCallback() {
    this.shadowRoot.appendChild(this.constructor.template.content.cloneNode(true));
    this.#selfId = getUserInfo()?.userId ?? null;
    this.#setupEventListeners();
    this.#loadUsers();
  }

  #el(id) { return this.shadowRoot.getElementById(id); }

  #setupEventListeners() {
    this.#el('refresh-btn').addEventListener('click', () => this.#loadUsers());
    this.#el('add-btn').addEventListener('click', () => this.#showCreateDialog());

    // Cards and sheet actions are re-rendered, so listen on their containers.
    let content = this.#el('content');
    content.addEventListener('click', (e) => this.#onCardActivate(e));
    content.addEventListener('keydown', (e) => {
      // Only when the card itself has focus (phone), not the menu button in it.
      if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('user-card')) {
        e.preventDefault();
        this.#onCardActivate(e);
      }
    });
    // Wide screens: the per-card "..." menu. sl-select bubbles from the menu.
    content.addEventListener('sl-select', (e) => this.#onMenuSelect(e));
    this.#el('actions').addEventListener('click', (e) => this.#onSheetAction(e));

    // Crossing the 640px line changes how cards are activated; repaint.
    this.#wideQuery.addEventListener('change', () => {
      this.#el('actions-drawer').hide();
      if (this.#users.length) this.#render();
    });

    this.#el('create-cancel-btn').addEventListener('click', () => this.#el('create-dialog').hide());
    this.#el('create-submit-btn').addEventListener('click', () => this.#createUser());
    this.#el('edit-cancel-btn').addEventListener('click', () => this.#el('edit-dialog').hide());
    this.#el('edit-submit-btn').addEventListener('click', () => this.#saveEdit());
    this.#el('reset-cancel-btn').addEventListener('click', () => this.#el('reset-dialog').hide());
    this.#el('reset-submit-btn').addEventListener('click', () => this.#resetPassword());
    this.#focusOnOpen('create-dialog', 'new-username');
    this.#focusOnOpen('edit-dialog', 'edit-username');
    this.#focusOnOpen('reset-dialog', 'reset-password');
    this.#submitOnEnter('create-dialog', 'create-submit-btn');
    this.#submitOnEnter('edit-dialog', 'edit-submit-btn');
    this.#submitOnEnter('reset-dialog', 'reset-submit-btn');
    this.#el('tokens-close-btn').addEventListener('click', () => this.#el('tokens-dialog').hide());
    this.#el('tokens-content').addEventListener('click', (e) => this.#onTokenRevoke(e));

    for (let btn of this.shadowRoot.querySelectorAll('.gen-btn')) {
      btn.addEventListener('click', () => {
        let input = this.#el(btn.dataset.target);
        input.value = generatePassword();
        input.passwordVisible = true; // so the admin can read it out
      });
    }
  }

  // Put the cursor in a dialog's first field when it opens. By default
  // Shoelace focuses the dialog panel; sl-initial-focus is its hook to pick
  // another element.
  #focusOnOpen(dialogId, inputId) {
    let dialog = this.#el(dialogId);
    dialog.addEventListener('sl-initial-focus', (e) => {
      if (e.target !== dialog) return;
      e.preventDefault();
      this.#el(inputId).focus();
    });
  }

  // Enter in a text field of a dialog presses the dialog's primary button.
  // The dialogs are not <form>s (the buttons are in the footer slot), so Enter
  // does nothing on its own.
  #submitOnEnter(dialogId, submitBtnId) {
    this.#el(dialogId).addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.target.tagName !== 'SL-INPUT') return;
      e.preventDefault();
      let btn = this.#el(submitBtnId);
      if (!btn.loading) btn.click();
    });
  }

  async #loadUsers() {
    try {
      const data = await getUsers();
      this.#users = data.users;
      this.#render();
    } catch (err) {
      this.#el('content').innerHTML = '<div class="error">Failed to load users</div>';
      console.error(err);
    }
  }

  // --- Rendering ---

  #render() {
    const content = this.#el('content');

    if (this.#users.length === 0) {
      content.innerHTML = '<div class="empty-state">No users found</div>';
      return;
    }

    content.innerHTML = `<div class="user-list">${this.#users.map(u => this.#cardHtml(u)).join('')}</div>`;
  }

  #cardHtml(u) {
    let isSelf = u.user_id === this.#selfId;
    let status = u.disabled_at ? '<sl-badge variant="neutral" pill>disabled</sl-badge>'
      : u.locked_at ? '<sl-badge variant="danger" pill>locked</sl-badge>'
      : '<sl-badge variant="success" pill>active</sl-badge>';
    let pending = u.must_change_password && !u.disabled_at
      ? '<sl-badge variant="warning" pill>password change pending</sl-badge>' : '';

    return `
      <div class="user-card${u.disabled_at ? ' disabled' : ''}"${this.#wideQuery.matches ? '' : ' role="button" tabindex="0"'}
           data-user-id="${u.user_id}" aria-label="Actions for ${escapeHtml(u.username)}">
        <div class="avatar">${escapeHtml(u.username.charAt(0))}</div>
        <div class="card-body">
          <div class="name">${escapeHtml(u.username)}${isSelf ? ' <span class="you">(you)</span>' : ''}</div>
          <div class="badges">
            <sl-badge variant="${u.role === 'admin' ? 'primary' : 'neutral'}" pill>${escapeHtml(u.role)}</sl-badge>
            ${status}
            ${pending}
          </div>
          ${u.email ? `<div class="meta">${escapeHtml(u.email)}</div>` : ''}
          <div class="meta">Last active: ${escapeHtml(timeAgo(u.last_active_at))}</div>
        </div>
        <sl-icon class="chevron" name="three-dots-vertical"></sl-icon>
        <sl-dropdown class="menu" placement="bottom-end" hoist>
          <sl-icon-button slot="trigger" name="three-dots-vertical" label="Actions for ${escapeHtml(u.username)}"></sl-icon-button>
          <sl-menu>
            ${this.#actionsFor(u).map(a => `
              <sl-menu-item data-action="${a.id}"${a.danger ? ' class="danger"' : ''}>
                <sl-icon slot="prefix" name="${a.icon}"></sl-icon>
                ${a.label}
              </sl-menu-item>
            `).join('')}
          </sl-menu>
        </sl-dropdown>
      </div>
    `;
  }

  // --- Actions ---

  // The actions available for a user. One list feeds both the bottom sheet
  // (phone) and the per-card menu (wider screens).
  #actionsFor(user) {
    let isSelf = user.user_id === this.#selfId;

    let actions = [{ id: 'edit', icon: 'pencil', label: 'Edit details' }];
    if (!isSelf) actions.push({ id: 'reset', icon: 'lock', label: 'Reset password' });
    if (user.locked_at) actions.push({ id: 'unlock', icon: 'unlock', label: 'Unlock account' });
    actions.push({ id: 'tokens', icon: 'key', label: 'API tokens' });
    if (!isSelf) {
      actions.push(user.disabled_at
        ? { id: 'enable', icon: 'person-check', label: 'Enable account' }
        : { id: 'disable', icon: 'person-slash', label: 'Disable account', danger: true });
    }
    return actions;
  }

  #userOf(el) {
    let card = el.closest('.user-card');
    return card && this.#users.find(u => u.user_id === parseInt(card.dataset.userId, 10));
  }

  // Phone only: tapping a card opens the sheet. On wide screens the card's own
  // "..." menu is the entry point.
  #onCardActivate(e) {
    if (this.#wideQuery.matches) return;
    let user = this.#userOf(e.target);
    if (user) this.#openSheet(user);
  }

  #openSheet(user) {
    this.#activeUser = user;
    let actions = this.#actionsFor(user);

    this.#el('actions').innerHTML = actions.map(a => `
      <button class="action${a.danger ? ' danger' : ''}" data-action="${a.id}">
        <sl-icon name="${a.icon}"></sl-icon>
        <span>${a.label}</span>
      </button>
    `).join('');

    let drawer = this.#el('actions-drawer');
    drawer.label = user.username;
    // Size the sheet to its content: header plus one row per action.
    drawer.style.setProperty('--size', `${4.5 + actions.length * 3.25}rem`);
    drawer.show();
  }

  #onSheetAction(e) {
    let btn = e.target.closest('.action');
    if (!btn || !this.#activeUser) return;

    // Close the sheet first so the dialog or confirm opens over the page.
    this.#el('actions-drawer').hide();
    this.#runAction(btn.dataset.action, this.#activeUser);
  }

  #onMenuSelect(e) {
    let item = e.detail?.item;
    let user = item && this.#userOf(item);
    if (!user) return;
    this.#activeUser = user;
    this.#runAction(item.dataset.action, user);
  }

  #runAction(action, user) {
    switch (action) {
      case 'edit': this.#showEditDialog(user); break;
      case 'reset': this.#showResetDialog(user); break;
      case 'unlock': this.#unlock(user); break;
      case 'tokens': this.#showTokensDialog(user); break;
      case 'disable': this.#disable(user); break;
      case 'enable': this.#enable(user); break;
    }
  }

  // --- Add user ---

  #showCreateDialog() {
    this.#el('new-username').value = '';
    this.#el('new-email').value = '';
    this.#el('new-role').value = 'user';
    let pw = this.#el('new-password');
    pw.value = '';
    pw.passwordVisible = false;
    this.#el('create-dialog').show();
  }

  async #createUser() {
    const username = this.#el('new-username').value.trim();
    const email = this.#el('new-email').value.trim();
    const password = this.#el('new-password').value;
    const role = this.#el('new-role').value;

    if (!username || !password) {
      notify('Username and password are required', 'warning');
      return;
    }
    if (password.length < 8) {
      notify('Password must be at least 8 characters', 'warning');
      return;
    }

    const btn = this.#el('create-submit-btn');
    btn.loading = true;

    try {
      await createUser(username, password, role, email);
      notify(`User "${escapeHtml(username)}" added. They must change the password at first login.`, 'success');
      this.#el('create-dialog').hide();
      await this.#loadUsers();
    } catch (err) {
      notify(escapeHtml(err.error?.message || 'Failed to add user'), 'error');
    } finally {
      btn.loading = false;
    }
  }

  // --- Edit ---

  #showEditDialog(user) {
    this.#el('edit-username').value = user.username;
    this.#el('edit-email').value = user.email || '';
    let role = this.#el('edit-role');
    role.value = user.role;
    // The server refuses a self role change; make that visible up front.
    let isSelf = user.user_id === this.#selfId;
    role.disabled = isSelf;
    role.helpText = isSelf ? 'You cannot change your own role.' : '';
    this.#el('edit-dialog').show();
  }

  async #saveEdit() {
    let user = this.#activeUser;
    let fields = {};
    let username = this.#el('edit-username').value.trim();
    let email = this.#el('edit-email').value.trim();
    let role = this.#el('edit-role').value;

    if (username !== user.username) fields.username = username;
    if (email !== (user.email || '')) fields.email = email;
    if (role !== user.role) fields.role = role;

    if (Object.keys(fields).length === 0) {
      this.#el('edit-dialog').hide();
      return;
    }

    const btn = this.#el('edit-submit-btn');
    btn.loading = true;
    try {
      await updateUser(user.user_id, fields);
      notify('User updated', 'success');
      this.#el('edit-dialog').hide();
      await this.#loadUsers();
    } catch (err) {
      notify(escapeHtml(err.error?.message || 'Failed to update user'), 'error');
    } finally {
      btn.loading = false;
    }
  }

  // --- Reset password ---

  #showResetDialog(user) {
    this.#el('reset-intro').innerHTML =
      `Set a temporary password for <strong>${escapeHtml(user.username)}</strong>. ` +
      `They will be logged out everywhere and must choose a new password at next login.`;
    let pw = this.#el('reset-password');
    pw.value = '';
    pw.passwordVisible = false;
    this.#el('reset-dialog').show();
  }

  async #resetPassword() {
    let user = this.#activeUser;
    let password = this.#el('reset-password').value;
    if (password.length < 8) {
      notify('Password must be at least 8 characters', 'warning');
      return;
    }

    const btn = this.#el('reset-submit-btn');
    btn.loading = true;
    try {
      await resetUserPassword(user.user_id, password);
      notify(`Password reset for "${escapeHtml(user.username)}"`, 'success');
      this.#el('reset-dialog').hide();
      await this.#loadUsers();
    } catch (err) {
      notify(escapeHtml(err.error?.message || 'Failed to reset password'), 'error');
    } finally {
      btn.loading = false;
    }
  }

  // --- Unlock / disable / enable ---

  async #unlock(user) {
    try {
      await unlockUser(user.user_id);
      notify('User unlocked', 'success');
      await this.#loadUsers();
    } catch (err) {
      notify(escapeHtml(err.error?.message || 'Failed to unlock user'), 'error');
    }
  }

  async #disable(user) {
    let choice = await showConfirmDialog(
      'Disable account',
      `Disable <strong>${escapeHtml(user.username)}</strong>? They will be logged out everywhere and ` +
      `their API tokens will be deleted. You can enable the account again later.`,
      'Disable', 'Cancel'
    );
    if (choice !== 1) return;

    try {
      await setUserDisabled(user.user_id, true);
      notify(`"${escapeHtml(user.username)}" disabled`, 'success');
      await this.#loadUsers();
    } catch (err) {
      notify(escapeHtml(err.error?.message || 'Failed to disable user'), 'error');
    }
  }

  async #enable(user) {
    try {
      await setUserDisabled(user.user_id, false);
      notify(`"${escapeHtml(user.username)}" enabled`, 'success');
      await this.#loadUsers();
    } catch (err) {
      notify(escapeHtml(err.error?.message || 'Failed to enable user'), 'error');
    }
  }

  // --- API tokens ---

  async #showTokensDialog(user) {
    let dialog = this.#el('tokens-dialog');
    dialog.label = `API tokens: ${user.username}`;
    this.#el('tokens-content').innerHTML = '<div class="loading">Loading...</div>';
    dialog.show();
    await this.#loadTokens(user);
  }

  async #loadTokens(user) {
    let box = this.#el('tokens-content');
    try {
      let { tokens } = await getUserTokens(user.user_id);
      if (tokens.length === 0) {
        box.innerHTML = '<div class="empty-state">No API tokens</div>';
        return;
      }
      box.innerHTML = tokens.map(t => `
        <div class="token-row">
          <div class="token-info">
            <div class="name">${escapeHtml(t.name)}</div>
            <div class="meta">Expires ${escapeHtml(formatDbTime(t.expires_at))}</div>
            <div class="meta">Last used: ${escapeHtml(t.last_used_at ? timeAgo(t.last_used_at) : 'never')}</div>
          </div>
          <sl-icon-button name="trash" label="Revoke token" data-token-id="${t.token_id}"
            data-token-name="${escapeHtml(t.name)}"></sl-icon-button>
        </div>
      `).join('');
    } catch (err) {
      box.innerHTML = '<div class="error">Failed to load tokens</div>';
      console.error(err);
    }
  }

  async #onTokenRevoke(e) {
    let btn = e.target.closest('[data-token-id]');
    if (!btn || !this.#activeUser) return;
    let user = this.#activeUser;

    let choice = await showConfirmDialog(
      'Revoke token',
      `Revoke the token <strong>${escapeHtml(btn.dataset.tokenName)}</strong>? Anything using it stops working.`,
      'Revoke', 'Cancel'
    );
    if (choice !== 1) return;

    try {
      await revokeUserToken(user.user_id, parseInt(btn.dataset.tokenId, 10));
      notify('Token revoked', 'success');
      await this.#loadTokens(user);
    } catch (err) {
      notify(escapeHtml(err.error?.message || 'Failed to revoke token'), 'error');
    }
  }
}

customElements.define('pl-admin-users', PlAdminUsers);
