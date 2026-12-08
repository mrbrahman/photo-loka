import { isAdmin } from '../authn.mjs';
import { getTheme, toggleTheme } from '../theme.mjs';
import { router, getStoredCollectionId, setStoredCollectionId } from '../router.mjs';
import { getCollections } from '../api/collections-api.mjs';
import { isPushSupported, getSubscriptionState, enablePush, disablePush, testPush } from '../push.mjs';
import { notify } from '../utils.mjs';

import sheet from "./styles/pl-app-shell.css" with { type: "css" };


class PlAppShell extends HTMLElement {

  #state = {
    collections: [],    // [{collection_id, collection_name, default_collection, apply_folder_pattern}]
    collection_id: null
  };

  #mode = 'app'; // 'app' | 'admin'

  #mainContent = null; #progressBar = null; #sidebar = null; #backdrop = null;
  #progressCount = 0;
  #collectionsReady = null; // Promise that resolves when collections are loaded
  #swRegistration = null;
  #updatePollInterval = null;
  #pageVersion = null; // version of the SW that was active when this page loaded

  // --- Shell template (nav-header + content area with empty sidebar-nav) ---

  static shellTemplate = document.createElement('template');
  static {
    this.shellTemplate.innerHTML = // html
      `
      <div id="app-container">
        <sl-progress-bar id="progress-bar" class="hide"></sl-progress-bar>

        <div id="update-banner" class="hide">
          <span>New version available</span>
          <sl-button id="update-btn" size="small">Update</sl-button>
        </div>

        <nav id="nav-header">
          <sl-icon-button class="nav-item" id="hamburger-btn" name="list" label="Menu"></sl-icon-button>

          <a class="nav-item" id="nav-logo" href="/">
            <img id="logo" src="assets/icon-454.png" alt="Photo-Loka">
          </a>

          <a class="nav-item" id="nav-title" href="/">
            <span class="brand-name">Photo-</span><span class="brand-accent">Loka</span>
          </a>

          <pl-search-bar id="nav-search-box"></pl-search-bar>

          <sl-button class="nav-item" id="nav-upload-btn" variant="text" size="medium">
            <sl-icon slot="prefix" name="cloud-upload"></sl-icon>
            <span class="upload-btn-label">Upload files</span>
          </sl-button>

          <sl-dropdown class="nav-item" id="user-dropdown">
            <sl-icon-button slot="trigger" name="person-circle" label="Account"></sl-icon-button>
            <sl-menu>
              <sl-menu-item id="my-account-btn">
                <sl-icon slot="prefix" name="person-gear"></sl-icon>
                My Account
              </sl-menu-item>
              <sl-menu-item id="admin-btn" class="admin-only" style="display:none">
                <sl-icon slot="prefix" name="shield-lock"></sl-icon>
                Administration
              </sl-menu-item>
              <sl-menu-item id="theme-toggle-btn">
                <sl-icon slot="prefix" id="theme-icon" name="moon"></sl-icon>
                <span id="theme-label">Dark mode</span>
              </sl-menu-item>
              <sl-menu-item id="push-toggle-btn" style="display:none">
                <sl-icon slot="prefix" id="push-icon" name="bell"></sl-icon>
                <span id="push-label">Enable notifications</span>
              </sl-menu-item>
              <sl-divider></sl-divider>
              <sl-menu-item id="logout-btn">
                <sl-icon slot="prefix" name="box-arrow-right"></sl-icon>
                Logout
              </sl-menu-item>
            </sl-menu>
          </sl-dropdown>
        </nav>

        <pl-search-terms id="search-terms"></pl-search-terms>

        <div id="content-area">
          <nav id="sidebar">
            <div id="sidebar-nav"></div>
          </nav>

          <div id="sidebar-backdrop"></div>

          <main id="main-content"></main>
        </div>
      </div>
    `;
  }

  // --- App sidebar template ---

  static appSidebarTemplate = document.createElement('template');
  static {
    this.appSidebarTemplate.innerHTML = // html
      `
      <div id="collection-picker">
        <span id="collection-label" style="display:none"></span>
        <sl-select id="collection-select" size="small" style="display:none">
        </sl-select>
      </div>

      <a class="sidebar-item" data-route="/">
        <sl-icon name="images"></sl-icon>
        <span>Photos</span>
      </a>
      <a class="sidebar-item" data-route="/map">
        <sl-icon name="geo-alt-fill"></sl-icon>
        <span>Map</span>
      </a>
      <a class="sidebar-item" data-route="/faces" disabled>
        <sl-icon name="person-circle"></sl-icon>
        <span>Faces</span>
      </a>
      <a class="sidebar-item" data-route="/trash">
        <sl-icon name="trash"></sl-icon>
        <span>Trash</span>
      </a>
    `;
  }

  // --- Admin sidebar template ---

  static adminSidebarTemplate = document.createElement('template');
  static {
    this.adminSidebarTemplate.innerHTML = // html
      `
      <a class="sidebar-item" id="back-to-app">
        <sl-icon name="arrow-left"></sl-icon>
        <span>Back to App</span>
      </a>

      <sl-divider></sl-divider>

      <!-- Dashboard: collection stats, media type breakdown, system health overview -->
      <a class="sidebar-item" data-route="/dashboard">
        <sl-icon name="speedometer2"></sl-icon>
        <span>Dashboard</span>
      </a>
      <a class="sidebar-item" data-route="/settings">
        <sl-icon name="gear"></sl-icon>
        <span>Settings</span>
      </a>
      <a class="sidebar-item" data-route="/frames">
        <sl-icon name="display"></sl-icon>
        <span>Frames</span>
      </a>
      <!-- Indexer: live status, pause/resume, concurrency, errors -->
      <a class="sidebar-item" data-route="/indexer">
        <sl-icon name="arrow-repeat"></sl-icon>
        <span>Indexer</span>
      </a>
      <!-- Jobs: all scheduled cron jobs and file watchers -->
      <a class="sidebar-item" data-route="/jobs">
        <sl-icon name="clock-history"></sl-icon>
        <span>Jobs</span>
      </a>
      <!-- Collections: indexing, file watchers, scheduled jobs per collection -->
      <a class="sidebar-item" data-route="/collections">
        <sl-icon name="folder2-open"></sl-icon>
        <span>Collections</span>
      </a>
      <a class="sidebar-item" data-route="/users">
        <sl-icon name="people"></sl-icon>
        <span>Users</span>
      </a>
    `;
  }

  constructor() {
    super().attachShadow({ mode: 'open' });
    this.shadowRoot.adoptedStyleSheets = [sheet];
  }

  connectedCallback() {
    this.shadowRoot.appendChild(this.constructor.shellTemplate.content.cloneNode(true));
    this.#mainContent = this.shadowRoot.getElementById('main-content');
    this.#progressBar = this.shadowRoot.getElementById('progress-bar');
    this.#sidebar = this.shadowRoot.getElementById('sidebar');
    this.#backdrop = this.shadowRoot.getElementById('sidebar-backdrop');

    // Insert app sidebar by default
    this.#applySidebar('app');

    this.#attachEventListeners();
    this.#updateThemeToggle();

    // Show Administration link only for admin users
    if (isAdmin()) {
      this.shadowRoot.getElementById('admin-btn').style.display = '';
    }

    // Fetch collections from server
    this.#collectionsReady = this.#fetchCollections();

    // Service worker registration and update detection
    this.#initServiceWorker();
  }

  /**
   * Look up the active collection's placeholder_album_text from the cached
   * collections summary. Returns '' when no match (e.g. before fetch settles).
   */
  #getPlaceholderForCurrentCollection() {
    const col = this.#state.collections.find(c => c.collection_id === this.#state.collection_id);
    return col?.placeholder_album_text || '';
  }

  async #fetchCollections() {
    try {
      const collections = await getCollections();
      this.#state.collections = collections;
      this.#renderCollectionPicker();
    } catch (err) {
      // If fetch fails, fall back to a single default
      this.#state.collections = [{ collection_id: 1, collection_name: 'Default', default_collection: 1, apply_folder_pattern: '' }];
    }
  }

  /**
   * Resolves the default collection id (from localStorage or server default).
   * Called by the router when navigating to /app without a collection id.
   * Returns a promise that resolves to the collection_id to use.
   */
  async resolveDefaultCollectionId() {
    await this.#collectionsReady;

    const stored = getStoredCollectionId();
    if (stored && this.#state.collections.find(c => c.collection_id === parseInt(stored))) {
      return parseInt(stored);
    }

    const defaultCol = this.#state.collections.find(c => c.default_collection === 1);
    return defaultCol ? defaultCol.collection_id : this.#state.collections[0]?.collection_id || 1;
  }

  #renderCollectionPicker() {
    const picker = this.shadowRoot.getElementById('collection-picker');
    if (!picker) return; // admin mode, no picker

    const label = this.shadowRoot.getElementById('collection-label');
    const select = this.shadowRoot.getElementById('collection-select');

    if (this.#state.collections.length <= 1) {
      // Single collection: show as bold label
      select.style.display = 'none';
      label.style.display = '';
      label.textContent = this.#state.collections[0]?.collection_name || '';
      return;
    }

    // Multiple collections: show dropdown
    label.style.display = 'none';
    select.style.display = '';
    select.innerHTML = '';

    for (const col of this.#state.collections) {
      const option = document.createElement('sl-option');
      option.value = String(col.collection_id);
      option.textContent = col.collection_name;
      select.appendChild(option);
    }

    // Set current value
    if (this.#state.collection_id) {
      select.value = String(this.#state.collection_id);
    }

    // Listen for changes
    select.addEventListener('sl-change', this.#handleCollectionChange);
  }

  #handleCollectionChange = (evt) => {
    const newId = parseInt(evt.target.value);
    if (newId === this.#state.collection_id) return;

    this.#state.collection_id = newId;
    setStoredCollectionId(newId);

    // Navigate to the same view but with the new collection
    const currentHash = window.location.hash.replace(/^#/, '');
    // Replace the collection id in the current URL
    const newPath = currentHash.replace(/\/app\/c\/\d+/, `/app/c/${newId}`);
    router.navigate(newPath);
  };

  #attachEventListeners() {
    // Hamburger toggle
    const hamburgerBtn = this.shadowRoot.getElementById("hamburger-btn");
    hamburgerBtn.addEventListener('click', () => {
      hamburgerBtn.classList.add('spin');
      hamburgerBtn.addEventListener('animationend', () => hamburgerBtn.classList.remove('spin'), { once: true });
      this.#toggleSidebar();
    });

    // Backdrop click closes sidebar
    this.#backdrop.addEventListener('click', () => this.#closeSidebar());

    // Logo and title navigation
    this.shadowRoot.getElementById('nav-logo').addEventListener('click', (e) => {
      e.preventDefault();
      router.navigate('/app');
    });
    this.shadowRoot.getElementById('nav-title').addEventListener('click', (e) => {
      e.preventDefault();
      router.navigate('/app');
    });

    // Global Upload entry (collection-agnostic; the upload page picks the
    // target collection via a dropdown).
    this.shadowRoot.getElementById('nav-upload-btn').addEventListener('click', (e) => {
      e.preventDefault();
      router.navigate('/app/upload');
    });

    // The phone suggestions panel starts below the chip row, not over it.
    this.shadowRoot.getElementById('nav-search-box').belowElement = this.shadowRoot.getElementById('search-terms');

    // Phone chip row: the search bar owns the chips (it tells us what to show)
    // and handles the row's clicks.
    const searchBar = this.shadowRoot.getElementById('nav-search-box');
    const termsRow = this.shadowRoot.getElementById('search-terms');
    searchBar.addEventListener('pl-search-chips', (e) => {
      termsRow.items = e.detail.items;
      termsRow.op = e.detail.op;
    });
    termsRow.addEventListener('pl-search-edit', (e) => searchBar.editChip(e.detail.index));
    termsRow.addEventListener('pl-search-remove', (e) => searchBar.removeChip(e.detail.index));
    termsRow.addEventListener('pl-search-op', (e) => searchBar.setOp(e.detail.op));
    termsRow.addEventListener('pl-search-clear', () => searchBar.clearAll());

    // Search. The search bar and the chip row (phones) both fire pl-search with the
    // complete new query text ('' clears the search).
    this.shadowRoot.addEventListener('pl-search', (e) => {
      const text = e.detail.text.trim();
      if (!text) this.#setSearchText(''); // also drops any staged chips
      if (text) {
        router.navigate(`/app/c/${this.#state.collection_id}/search/${encodeURIComponent(text)}`);
      } else {
        router.navigate(`/app/c/${this.#state.collection_id}`);
      }
    });

    // Logout
    this.shadowRoot.getElementById('logout-btn')
      .addEventListener('click', () => {
        this.dispatchEvent(new CustomEvent('pl-logout-request', { bubbles: true }));
      });

    // My Account
    this.shadowRoot.getElementById('my-account-btn')
      .addEventListener('click', () => {
        router.navigate('/app/account');
      });

    // Administration link
    this.shadowRoot.getElementById('admin-btn')
      .addEventListener('click', () => {
        router.navigate('/admin');
      });

    // Theme toggle (now in user dropdown)
    this.shadowRoot.getElementById('theme-toggle-btn').addEventListener('click', () => {
      toggleTheme();
      this.#updateThemeToggle();
    });

    // Notifications toggle (user dropdown). Enabling requests browser
    // permission and subscribes this device; disabling unsubscribes it.
    this.shadowRoot.getElementById('push-toggle-btn').addEventListener('click', () => {
      this.#togglePush();
    });

    // Slideshow URL management
    // In default mode the link carries the timeline's anchor date so it stays
    // shareable: /app/c/:id/d/:date/slideshow/:itemId. Closing returns to
    // /app/c/:id/d/:date (the slideshow suffix is stripped), so the URL keeps
    // matching what is displayed.
    this.handleSlideshowOpened = (evt) => {
      const { currentItemId, date } = evt.detail;
      const base = date
        ? `/app/c/${this.#state.collection_id}/d/${date}`
        : window.location.hash.replace(/^#/, '').replace(/\/slideshow\/.*$/, '');
      router.navigate(`${base}/slideshow/${currentItemId}`, { callHandler: false, updateState: true });
    };

    this.handleSlideshowChanged = (evt) => {
      const base = window.location.hash.replace(/^#/, '').replace(/\/slideshow\/.*$/, '');
      const newHash = `#${base}/slideshow/${evt.detail.currentItemId}`;
      history.replaceState(null, '', newHash);
    };

    this.handleSlideshowClosed = () => {
      const base = window.location.hash.replace(/^#/, '').replace(/\/slideshow\/.*$/, '') || '/app';
      router.navigate(base, { callHandler: false, updateState: true });
    };

    document.addEventListener('pl-gallery-slideshow-opened', this.handleSlideshowOpened);
    document.addEventListener('pl-gallery-slideshow-changed', this.handleSlideshowChanged);
    document.addEventListener('pl-gallery-slideshow-closed', this.handleSlideshowClosed);

    // Navigate to a search for the clicked day's date. Uses the same search
    // route as the search box so the results render in the gallery.
    this.handleDayHeaderClicked = (evt) => {
      const day = evt.detail?.day;
      if (!day) return;
      router.navigate(`/app/c/${this.#state.collection_id}/search/${encodeURIComponent(`date:${day}`)}`);
    };

    // Clicking a gallery day header searches for that day's date. The event
    // bubbles (composed) out of the gallery's shadow DOM to document. detail.day
    // is 'YYYY-MM-DD', which we turn into a `date:` search.
    document.addEventListener('pl-day-header-clicked', this.handleDayHeaderClicked);

    // Global progress bar events (any component can trigger via showProgress/hideProgress utils)
    document.addEventListener('pl-progress-show', this.#handleProgressShow);
    document.addEventListener('pl-progress-hide', this.#handleProgressHide);
  }

  disconnectedCallback() {
    document.removeEventListener('pl-gallery-slideshow-opened', this.handleSlideshowOpened);
    document.removeEventListener('pl-gallery-slideshow-changed', this.handleSlideshowChanged);
    document.removeEventListener('pl-gallery-slideshow-closed', this.handleSlideshowClosed);
    document.removeEventListener('pl-day-header-clicked', this.handleDayHeaderClicked);
    document.removeEventListener('pl-progress-show', this.#handleProgressShow);
    document.removeEventListener('pl-progress-hide', this.#handleProgressHide);
    document.removeEventListener('visibilitychange', this.#handleVisibilityChange);
    if (this.#updatePollInterval) clearInterval(this.#updatePollInterval);
  }

  // --- Mode / Sidebar ---

  #setMode(mode) {
    const prevMode = this.#mode;
    if (this.#mode === mode) return;
    this.#applySidebar(mode);

    // Returning to the app from admin: collection settings may have changed
    // there, so refresh the cached summaries (keeps the collection picker and
    // the upload page's collection dropdown current).
    if (prevMode === 'admin' && mode === 'app') {
      this.#fetchCollections();
    }
  }

  #applySidebar(mode) {
    this.#mode = mode;
    const sidebarNav = this.shadowRoot.getElementById('sidebar-nav');
    sidebarNav.innerHTML = '';

    if (mode === 'admin') {
      sidebarNav.appendChild(this.constructor.adminSidebarTemplate.content.cloneNode(true));
    } else {
      sidebarNav.appendChild(this.constructor.appSidebarTemplate.content.cloneNode(true));
      // Re-render collection picker if collections are loaded
      if (this.#state.collections.length > 0) {
        this.#renderCollectionPicker();
      }
    }

    this.#attachSidebarListeners();
  }

  #attachSidebarListeners() {
    const sidebarNav = this.shadowRoot.getElementById('sidebar-nav');

    // "Back to App" link (admin mode only)
    const backBtn = sidebarNav.querySelector('#back-to-app');
    if (backBtn) {
      backBtn.addEventListener('click', (e) => {
        e.preventDefault();
        router.navigate('/app');
        this.#closeSidebar();
      });
    }

    // Standard sidebar items with data-route
    sidebarNav.querySelectorAll('.sidebar-item[data-route]:not([disabled])').forEach(item => {
      item.addEventListener('click', (e) => {
        e.preventDefault();
        let prefix;
        if (this.#mode === 'admin') {
          prefix = '/admin';
        } else {
          prefix = `/app/c/${this.#state.collection_id}`;
        }
        router.navigate(prefix + item.dataset.route);
        this.#closeSidebar();
      });
    });
  }

  // --- Routing ---

  route(view, params = {}) {
    // Mode is passed explicitly by the router via params.mode
    const mode = params.mode || 'app';
    this.#setMode(mode);

    const { collectionId, slideshowItemId, searchText, fromShare, date } = params;

    // Update active collection from route param
    if (collectionId) {
      this.#state.collection_id = collectionId;
      // Sync the picker if visible
      const select = this.shadowRoot.getElementById('collection-select');
      if (select) select.value = String(collectionId);
    }

    // Show the running search (if any) as chips under the header.
    this.#setSearchText(view === 'search' ? searchText : '');

    // If a slideshow is open and no new slideshow requested, just close it
    const gallery = this.#mainContent.querySelector('pl-gallery');
    if (gallery?.isSlideshowOpen && !slideshowItemId) {
      gallery.closeSlideshow();
      return;
    }

    switch (view) {
      case 'gallery':
        this.#setActiveMenuItem('/');
        this.#mainContent.innerHTML = '';
        this.#mainContent.style.overflowY = 'hidden';
        this.#mainContent.appendChild(Object.assign(document.createElement('pl-gallery'), {
          mode: 'default',
          query: { collectionId: this.#state.collection_id, date },
          placeholderText: this.#getPlaceholderForCurrentCollection(),
          slideshowItemId
        }));
        break;

      case 'search':
        this.#setActiveMenuItem(null);
        this.#mainContent.innerHTML = '';
        this.#mainContent.style.overflowY = 'hidden';
        this.#mainContent.appendChild(Object.assign(document.createElement('pl-gallery'), {
          mode: 'search',
          query: { collectionId: this.#state.collection_id, searchText },
          placeholderText: this.#getPlaceholderForCurrentCollection(),
          slideshowItemId
        }));
        break;

      case 'trash':
        this.#setActiveMenuItem('/trash');
        this.#mainContent.innerHTML = '';
        this.#mainContent.style.overflowY = 'hidden';
        this.#mainContent.appendChild(Object.assign(document.createElement('pl-gallery'), {
          mode: 'trash',
          query: { collectionId: this.#state.collection_id },
          placeholderText: this.#getPlaceholderForCurrentCollection(),
          slideshowItemId
        }));
        break;

      case 'map':
        this.#setActiveMenuItem('/map');
        this.#mainContent.innerHTML = '';
        this.#mainContent.style.overflowY = 'hidden';
        this.#mainContent.appendChild(Object.assign(document.createElement('pl-map'), {
          collectionId: this.#state.collection_id,
          placeholderText: this.#getPlaceholderForCurrentCollection()
        }));
        break;

      case 'upload':
        // Upload is global/collection-agnostic: no sidebar item to activate and
        // no collection id to pass (the page has its own collection dropdown).
        this.#setActiveMenuItem(null);
        this.#mainContent.innerHTML = '';
        this.#mainContent.style.overflowY = 'auto';
        this.#mainContent.appendChild(Object.assign(document.createElement('pl-upload'), {
          collections: this.#state.collections,
          preferredCollectionId: this.#state.collection_id,
          fromShare: !!fromShare
        }));
        break;

      case 'account':
        this.#setActiveMenuItem(null);
        this.#mainContent.innerHTML = '';
        this.#mainContent.style.overflowY = 'auto';
        this.#mainContent.appendChild(document.createElement('pl-account'));
        break;

      case 'frames':
        this.#setActiveMenuItem('/frames');
        this.#mainContent.innerHTML = '';
        this.#mainContent.style.overflowY = 'auto';
        this.#mainContent.appendChild(document.createElement('pl-frame-manager'));
        break;

      case 'settings':
        this.#setActiveMenuItem('/settings');
        this.#mainContent.innerHTML = '';
        this.#mainContent.style.overflowY = 'auto';
        this.#mainContent.appendChild(document.createElement('pl-admin-settings'));
        break;

      case 'indexer':
        this.#setActiveMenuItem('/indexer');
        this.#mainContent.innerHTML = '';
        this.#mainContent.style.overflowY = 'auto';
        this.#mainContent.appendChild(document.createElement('pl-admin-indexer'));
        break;

      case 'dashboard':
        this.#setActiveMenuItem('/dashboard');
        this.#mainContent.innerHTML = '';
        this.#mainContent.style.overflowY = 'auto';
        this.#mainContent.appendChild(document.createElement('pl-admin-dashboard'));
        break;

      case 'collections':
        this.#setActiveMenuItem('/collections');
        this.#mainContent.innerHTML = '';
        this.#mainContent.style.overflowY = 'auto';
        this.#mainContent.appendChild(document.createElement('pl-admin-collections'));
        break;

      case 'jobs':
        this.#setActiveMenuItem('/jobs');
        this.#mainContent.innerHTML = '';
        this.#mainContent.style.overflowY = 'auto';
        this.#mainContent.appendChild(document.createElement('pl-admin-jobs'));
        break;

      case 'users':
        this.#setActiveMenuItem('/users');
        this.#mainContent.innerHTML = '';
        this.#mainContent.style.overflowY = 'auto';
        this.#mainContent.appendChild(document.createElement('pl-admin-users'));
        break;
    }
  }

  // --- Sidebar ---

  #toggleSidebar() {
    this.#sidebar.classList.toggle('open');
    this.#backdrop.classList.toggle('open');
  }

  #closeSidebar() {
    this.#sidebar.classList.remove('open');
    this.#backdrop.classList.remove('open');
  }

  #setActiveMenuItem(route) {
    this.#sidebar.querySelectorAll('.sidebar-item').forEach(item => {
      item.classList.toggle('active', item.dataset.route === route);
    });
  }

  // Tells the search bar which search is running ('' = none). The bar then
  // tells the chip row under the header (shown on phones only) what to show.
  #setSearchText(text) {
    const bar = this.shadowRoot.getElementById('nav-search-box');
    bar.collectionId = this.#state.collection_id; // its people and places suggestions
    bar.query = text || '';
  }

  // --- Progress Bar ---

  #handleProgressShow = () => {
    this.#progressCount++;
    if (this.#progressCount === 1) {
      this.#progressBar.toggleAttribute('indeterminate', true);
      this.#progressBar.classList.remove('hide');
    }
  };

  #handleProgressHide = () => {
    this.#progressCount = Math.max(0, this.#progressCount - 1);
    if (this.#progressCount === 0) {
      setTimeout(() => {
        this.#progressBar.classList.add('hide');
        this.#progressBar.toggleAttribute('indeterminate', false);
      }, 500);
    }
  };

  // --- Service Worker Update ---
  //
  // Page-side companion to web/sw.mjs for the PWA update mechanism.
  // See sw.mjs header for the full design overview.
  //
  // Responsibilities:
  //   - Register the SW
  //   - Trigger update checks (10-min poll while visible, on visibilitychange)
  //   - Listen for new SWs activating and show the "App update available" banner
  //   - Gate the banner on initial controller state (suppress on first install)
  //   - Ask the active and new SWs for their VERSION via postMessage to
  //     populate the banner (v{old} -> v{new})
  //   - On user tapping Update: blur content, show progress, reload

  async #initServiceWorker() {
    if (!('serviceWorker' in navigator)) return;

    // Capture controller state BEFORE registration. If there's no controller at
    // page load, this is either a first install or a hard reload (rare in real use).
    // Either way, we shouldn't show the "Update available" banner for that initial
    // install/activation.
    const initiallyControlled = !!navigator.serviceWorker.controller;

    try {
      this.#swRegistration = await navigator.serviceWorker.register('/sw.mjs');

      // Capture the version of the active SW at page load (the version this page is running)
      if (this.#swRegistration.active) {
        this.#pageVersion = await this.#getSwVersion(this.#swRegistration.active);
      }

      // Reflect the current push-notification state in the user menu now that a
      // service worker registration exists (subscribe needs it).
      this.#updatePushToggle();

      // Listen for new SWs found during the page's lifetime.
      this.#swRegistration.addEventListener('updatefound', () => {
        console.log('[sw] updatefound: new version detected, installing');
        const installing = this.#swRegistration.installing;
        if (installing) {
          installing.addEventListener('statechange', async () => {
            console.log('[sw] new worker state:', installing.state);
            if (installing.state === 'activated' && initiallyControlled) {
              const newVersion = await this.#getSwVersion(installing);
              this.#showUpdateIcon(this.#pageVersion, newVersion);
            }
          });
        }
      });

      // Poll every minute while visible
      this.#updatePollInterval = setInterval(() => {
        if (document.visibilityState === 'visible') {
          console.log('[sw] polling for update');
          this.#swRegistration.update();
        }
      }, 1 * 60 * 1000);

      // Check on resume from background
      document.addEventListener('visibilitychange', this.#handleVisibilityChange);
    } catch (err) {
      // SW registration failed - not critical, app still works
    }
  }

  #handleVisibilityChange = () => {
    if (document.visibilityState === 'visible' && this.#swRegistration) {
      console.log('[sw] checking for update on resume');
      this.#swRegistration.update();
    }
  };

  #getSwVersion(sw) {
    return new Promise(resolve => {
      const channel = new MessageChannel();
      const timeout = setTimeout(() => resolve(null), 2000);
      channel.port1.onmessage = (event) => {
        clearTimeout(timeout);
        resolve(event.data?.version || null);
      };
      sw.postMessage({ type: 'getVersion' }, [channel.port2]);
    });
  }

  #showUpdateIcon(oldVersion, newVersion) {
    const banner = this.shadowRoot.getElementById('update-banner');
    if (!banner.classList.contains('hide')) return; // already shown

    const label = banner.querySelector('span');
    if (oldVersion && newVersion) {
      label.textContent = `App update available (v${oldVersion} \u2192 v${newVersion})`;
    } else if (newVersion) {
      label.textContent = `App update available (v${newVersion})`;
    } else {
      label.textContent = 'App update available';
    }

    banner.classList.remove('hide');
    const btn = this.shadowRoot.getElementById('update-btn');
    btn.addEventListener('click', () => this.#applyUpdate(), { once: true });
  }

  #applyUpdate() {
    // Show progress bar and blur content
    this.#progressBar.toggleAttribute('indeterminate', true);
    this.#progressBar.classList.remove('hide');

    const contentArea = this.shadowRoot.getElementById('content-area');
    contentArea.classList.add('updating');

    // Show "Updating..." overlay
    const overlay = document.createElement('div');
    overlay.id = 'update-overlay';
    overlay.textContent = 'Updating...';
    this.shadowRoot.getElementById('app-container').appendChild(overlay);

    // Reload after a brief moment so the user sees the feedback
    setTimeout(() => location.reload(), 300);
  }

  #updateThemeToggle() {
    const isDark = getTheme() === 'dark';
    this.shadowRoot.getElementById('theme-icon').name = isDark ? 'sun' : 'moon';
    this.shadowRoot.getElementById('theme-label').textContent = isDark ? 'Light mode' : 'Dark mode';
  }

  // Reflect the current push-notification state in the user-menu item: hide it
  // entirely on unsupported browsers, otherwise show Enable/Disable (or a
  // blocked hint when the user denied permission).
  async #updatePushToggle() {
    const item = this.shadowRoot.getElementById('push-toggle-btn');
    const icon = this.shadowRoot.getElementById('push-icon');
    const label = this.shadowRoot.getElementById('push-label');
    if (!item) return;

    if (!isPushSupported()) {
      item.style.display = 'none';
      return;
    }
    item.style.display = '';

    const state = await getSubscriptionState(this.#swRegistration);
    switch (state) {
      case 'subscribed':
        icon.name = 'bell-slash';
        label.textContent = 'Disable notifications';
        item.disabled = false;
        break;
      case 'denied':
        icon.name = 'bell-slash';
        label.textContent = 'Notifications blocked';
        item.disabled = true;
        break;
      default: // 'unsubscribed'
        icon.name = 'bell';
        label.textContent = 'Enable notifications';
        item.disabled = false;
        break;
    }
  }

  // Toggle push on/off from the user menu, then refresh the item and toast the
  // outcome. Errors (network, subscribe failure) surface as an error toast and
  // leave the menu reflecting the actual post-attempt state.
  async #togglePush() {
    try {
      const state = await getSubscriptionState(this.#swRegistration);
      if (state === 'subscribed') {
        await disablePush(this.#swRegistration);
        notify('Notifications disabled', 'success');
      } else {
        const result = await enablePush(this.#swRegistration);
        if (result === 'subscribed') {
          notify('Notifications enabled. Sending a test notification...', 'success');
          // Reflect the new state now; the test below can take a while.
          this.#updatePushToggle();
          await this.#runPushTest();
        } else if (result === 'denied') {
          notify('Notifications are blocked. Enable them in your browser settings.', 'warning');
        }
      }
    } catch (err) {
      notify('Could not change notification settings', 'error', 0);
    } finally {
      this.#updatePushToggle();
    }
  }

  // Send a test push to this device and report what happened, so a user (and
  // we, when debugging) can tell whether the push reached the device and was
  // displayed. Messages are static text (notify() inserts HTML); error details
  // go to the console only.
  async #runPushTest() {
    const r = await testPush(this.#swRegistration);
    switch (r.outcome) {
      case 'received':
        notify('Test notification delivered to this device.', 'success');
        break;
      case 'shown-failed':
        console.error('[push] test arrived but showNotification failed:', r.error);
        notify('Test arrived, but the notification could not be shown. Check this device\'s notification settings.', 'warning', 0);
        break;
      case 'not-received':
        notify('Test was sent, but it has not reached this device yet. It may be delayed, or blocked by this device or browser.', 'warning', 0);
        break;
      case 'expired':
        notify('This device\'s subscription had expired and was removed. Please enable notifications again.', 'warning', 0);
        break;
      case 'rejected':
        console.error('[push] push service rejected the test, status', r.status);
        notify(`The push service rejected the test (status ${Number(r.status)}).`, 'error', 0);
        break;
      default:
        console.error('[push] test send failed:', r.message);
        notify('Could not send a test notification.', 'error', 0);
    }
  }
}

customElements.define('pl-app-shell', PlAppShell);
