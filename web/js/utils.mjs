
let info = {variant: 'primary', icon: 'info-circle'};
let success = {variant: 'success', icon: 'check2-circle'};
let warning = {variant: 'warning', icon: 'exclamation-triangle'};
let error = {variant: 'danger', icon: 'exclamation-octagon'};

// Custom function to emit toast notifications
export function notify(message, type='info', duration=3000) {
  // type should be one of: info, success, warning, error
  // if something else is found, just set to info
  let t = type == 'info' ? info : type == 'success' ? success : type == 'warning' ? warning : type == 'error' ? error : info;

  const alert = Object.assign(document.createElement('sl-alert'), {
    variant: t.variant,
    closable: true,
    innerHTML: `
      <sl-icon name="${t.icon}" slot="icon"></sl-icon>
      ${message}
    `
  });

  // for errors, we don't want auto close
  if(duration > 0){
    alert.duration = duration;
  }

  document.body.append(alert);
  return alert.toast();
}

// A simple debounce implementation
// https://www.freecodecamp.org/news/javascript-debounce-example/
// Browser-local date as YYYY-MM-DD (toISOString would give the UTC date).
export function localDateString(d = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function debounce(func, timeout = 300){
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => { func.apply(this, args); }, timeout);
  };
};

// https://gist.github.com/ionurboz/51b505ee3281cd713747b4a84d69f434
export function throttle(fn, threshhold, scope) {
  threshhold || (threshhold = 250);
  var last,
      deferTimer;
  return function () {
    var context = scope || this;

    var now = +new Date,
        args = arguments;
    if (last && now < last + threshhold) {
      // hold on to it
      clearTimeout(deferTimer);
      deferTimer = setTimeout(function () {
        last = now;
        fn.apply(context, args);
      }, threshhold);
    } else {
      last = now;
      fn.apply(context, args);
    }
  };
}

// Global progress bar utility.
// Any component can call showProgress() / hideProgress() to control the
// app-shell's progress bar via events. Supports nested calls via ref-counting
// in the listener (app-shell).
export function showProgress() {
  document.dispatchEvent(new Event('pl-progress-show'));
}

export function hideProgress() {
  document.dispatchEvent(new Event('pl-progress-hide'));
}

export function showConfirmDialog(title, message, btn1Text='OK', btn2Text='Cancel'){
  return new Promise((resolve) => {
    const dialog = document.createElement('sl-dialog');
    dialog.label = title;
    dialog.innerHTML = `
      ${message}
      <sl-button slot="footer" variant="primary" id="ok">${btn1Text}</sl-button>
      <sl-button slot="footer" id="cancel">${btn2Text}</sl-button>
    `;

    document.body.append(dialog);
    dialog.show();

    // Resolve true on OK, false on Cancel/Close
    dialog.querySelector('#ok').onclick = () => { dialog.hide(); resolve(1); };
    dialog.querySelector('#cancel').onclick = () => { dialog.hide(); resolve(2); };
    
    // Cleanup: remove from DOM after it finishes hiding
    dialog.addEventListener('sl-after-hide', () => {
      dialog.remove();
      resolve(false); // In case it was closed without clicking buttons
    });
  });
};

// Escape text for safe insertion into innerHTML.
export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

// The server stores local times as 'YYYY-MM-DD HH:MM:SS'. Parse as local time
// (the 'T' form is the portable one; a space fails on Safari).
export function parseDbTime(s) {
  return s ? new Date(s.replace(' ', 'T')) : null;
}

export function formatDbTime(s) {
  let d = parseDbTime(s);
  return d ? d.toLocaleString() : '-';
}

// "5 minutes ago", "yesterday", ... for a server timestamp.
export function timeAgo(s) {
  let d = parseDbTime(s);
  if (!d) return 'never';
  let secs = Math.round((d.getTime() - Date.now()) / 1000);
  let rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  let units = [['year', 31536000], ['month', 2592000], ['day', 86400], ['hour', 3600], ['minute', 60]];
  for (let [unit, size] of units) {
    if (Math.abs(secs) >= size) return rtf.format(Math.round(secs / size), unit);
  }
  return 'just now';
}

// Short "Browser on OS" label for a user-agent string, e.g. "Chrome on Android".
export function describeUserAgent(ua) {
  if (!ua) return 'Unknown device';
  let os = /Android/i.test(ua) ? 'Android'
    : /iPhone|iPad|iPod/i.test(ua) ? 'iOS'
    : /Windows/i.test(ua) ? 'Windows'
    : /Mac OS X|Macintosh/i.test(ua) ? 'macOS'
    : /Linux|X11/i.test(ua) ? 'Linux'
    : null;
  // Order matters: Edge and Opera also say Chrome, Chrome also says Safari.
  let browser = /Edg\//.test(ua) ? 'Edge'
    : /OPR\/|Opera/.test(ua) ? 'Opera'
    : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\/|CriOS/.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) ? 'Safari'
    : /curl/i.test(ua) ? 'curl'
    : null;
  if (browser && os) return `${browser} on ${os}`;
  return browser || os || ua.slice(0, 40);
}
