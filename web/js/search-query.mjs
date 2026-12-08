// Client-side helpers for the search syntax described in docs/search.md.
//
// The server is the real parser (go-server/internal/search/query_builder.go).
// This module only mirrors enough of it for the search UI: splitting a query
// into terms, labelling them as chips, flagging terms the server would ignore
// or not understand, and keeping recent searches in localStorage.
//
// A query is plain text. The terms are kept as the raw tokens the user typed
// (quotes included) so that joining them back with spaces gives an equivalent
// query.

// --- Keys ---

// Keys offered in autocomplete. `aliases` are other names the server accepts.
// `values` (optional) are suggested values; `hint` is a short description.
// `quote` marks keys whose values are free text and may hold spaces: picking
// one in the search box inserts a pair of quotes to type inside.
export const KEYS = [
  { name: 'album', aliases: ['album_name'], quote: true, hint: 'Album name', example: 'album:"trip to park"' },
  { name: 'people', aliases: ['name', 'face', 'faces'], quote: true, hint: 'Recognized person', example: 'people:john' },
  { name: 'camera', aliases: ['model'], quote: true, hint: 'Camera model', example: 'camera:samsung' },
  { name: 'make', aliases: [], quote: true, hint: 'Camera make', example: 'make:apple' },
  { name: 'location', aliases: ['loc', 'address', 'geo_address'], quote: true, hint: 'Place or address', example: 'location:pune' },
  { name: 'date', aliases: ['album_date'], hint: 'Album date: YYYY, YYYY-MM or YYYY-MM-DD', example: 'date:2021-10' },
  { name: 'type', aliases: ['mediatype'], hint: 'Photos or videos', values: ['image', 'video'], example: 'type:video' },
  { name: 'rating', aliases: [], hint: 'Star rating', values: ['5', '4', '3', '2', '1'], example: 'rating:5' },
  { name: 'keywords', aliases: ['tags'], quote: true, hint: 'Keywords / tags', example: 'tags:birthday' },
  { name: 'description', aliases: ['desc'], quote: true, hint: 'Item description', example: 'desc:sunset' },
  { name: 'filename', aliases: [], quote: true, hint: 'File name (starts with)', example: 'filename:img_20' },
  { name: 'private', aliases: [], hint: 'Show private items', values: ['true'], example: 'private:true' },
  { name: 'ai', aliases: [], quote: true, hint: 'Find by what is in the picture', example: 'ai:"sunset on a beach"' },
  { name: 'random', aliases: [], hint: 'N random items from the matches', example: 'random:100' },
];

// Keys the server accepts but that are not offered in autocomplete.
const EXTRA_KEYS = ['logical', 'l', 'uuid', 'raw', 'mimetype'];

// Every accepted key name (lowercase) -> canonical suggestion name, or itself.
const KEY_LOOKUP = new Map();
for (const k of KEYS) {
  KEY_LOOKUP.set(k.name, k.name);
  for (const a of k.aliases) KEY_LOOKUP.set(a, k.name);
}
for (const k of EXTRA_KEYS) KEY_LOOKUP.set(k, k === 'l' ? 'logical' : k);

// --- Quick filters ---
//
// Date presets are `raw:` SQL on album_date, evaluated by SQLite at query
// time (date('now', ...)), so a saved search or a frame that uses one stays
// current. The chip row shows the label instead of the SQL.
//
// `group` puts presets on the same line in the panel: 'date' (with the date
// picker) or 'item'. There is no "This week" or "This month": the timeline
// already opens on the latest photos.

export const PRESETS = [
  {
    id: 'last-year', group: 'date', label: 'Last year', icon: 'calendar3',
    term: `raw:"album_date >= date('now','localtime','start of year','-1 year') and album_date < date('now','localtime','start of year')"`,
  },
  {
    id: 'week-past-years', group: 'date', label: 'This week in past years', icon: 'clock-history',
    term: `raw:"strftime('%W',album_date)=strftime('%W',date('now','localtime')) and strftime('%Y',album_date) != strftime('%Y',date('now','localtime'))"`,
  },
  { id: 'five-stars', group: 'item', label: '5 stars', icon: 'star-fill', term: 'rating:5' },
  { id: 'videos', group: 'item', label: 'Videos', icon: 'camera-video', term: 'type:video' },
  // aspectratio is width / height after applying the rotation (see media/exif.go),
  // so a phone photo stored sideways still counts as portrait.
  { id: 'portrait', group: 'item', label: 'Portrait', icon: 'phone', term: 'raw:"aspectratio < 1"' },
  { id: 'landscape', group: 'item', label: 'Landscape', icon: 'phone-landscape', term: 'raw:"aspectratio > 1"' },
];

const PRESET_BY_TERM = new Map(PRESETS.map(p => [p.term, p]));

// Explicit date range (built by the date picker). Dates are fixed on purpose.
const RANGE_RE = /^raw:"album_date >= '(\d{4}-\d{2}-\d{2})' and album_date <= '(\d{4}-\d{2}-\d{2})'"$/;

// Builds the term for an explicit range. Swaps the dates if they are reversed.
export function buildRangeTerm(from, to) {
  if (from > to) [from, to] = [to, from];
  return `raw:"album_date >= '${from}' and album_date <= '${to}'"`;
}

function formatDay(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

// --- Faces for people chips ---
//
// The search box loads a face thumbnail for each suggested person. A
// people: chip for one of them shows the face instead of the name.

const personFaces = new Map(); // lowercase name -> thumbnail url

export function faceThumbnailUrl(uuid, clusterId) {
  return `/api/getFaceThumbnail?uuid=${encodeURIComponent(uuid)}&cluster_id=${encodeURIComponent(clusterId)}`;
}

// people: [{ name, uuid, cluster_id }]
export function setPersonFaces(people) {
  personFaces.clear();
  for (const p of people || []) personFaces.set(p.name.toLowerCase(), faceThumbnailUrl(p.uuid, p.cluster_id));
}

// --- Tokens ---

// Splits on spaces outside double quotes, like the server, but keeps the
// quote characters so the tokens can be joined back into a query.
export function tokenize(text) {
  const tokens = [];
  let cur = '';
  let inQuote = false;
  for (const ch of String(text ?? '')) {
    if (ch === '"') inQuote = !inQuote;
    if (ch === ' ' && !inQuote) {
      if (cur) tokens.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);
  return tokens;
}

export function stripQuotes(s) {
  return s.length >= 2 && s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1) : s;
}

// The server drops quote characters when splitting, so `album:"trip to park"`
// has the value `trip to park`. Mirror that here.
function splitKeyValue(token) {
  const i = token.indexOf(':');
  if (i < 0) return { key: token, value: '', hasColon: false };
  return { key: token.slice(0, i), value: token.slice(i + 1).replace(/"/g, ''), hasColon: true };
}

// Quote a value when it holds spaces so it stays one term.
export function quoteIfNeeded(value) {
  return /\s/.test(value) ? `"${value}"` : value;
}

// The canonical name of a key or alias the server accepts (case-insensitive),
// or undefined.
export function canonicalKey(name) {
  return KEY_LOOKUP.get(String(name).toLowerCase());
}

// True when choosing or typing this key (or an alias) in the box should insert
// quotes for the value. raw: takes SQL, which has spaces.
export function keyWantsQuotes(name) {
  const canon = canonicalKey(name);
  return canon === 'raw' || KEYS.some(k => k.name === canon && k.quote);
}

// Splits what is typed into the terms that are finished (followed by a space
// outside quotes) and the rest, which is still being typed.
//   `beach album:"trip to park" ca` -> done: [beach, album:"trip to park"], rest: `ca`
export function splitCommitted(text) {
  let inQuote = false;
  let lastSpace = -1;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') inQuote = !inQuote;
    else if (text[i] === ' ' && !inQuote) lastSpace = i;
  }
  if (lastSpace < 0) return { done: [], rest: text };
  return { done: tokenize(text.slice(0, lastSpace)), rest: text.slice(lastSpace + 1) };
}

// True for a term with nothing to search for: `album:`, `album:""`, `""`.
// (`random:` with no number is valid, so it is not empty.)
export function isEmptyTerm(token) {
  const { key, value, hasColon } = splitKeyValue(token);
  if (hasColon) return value.trim() === '' && key.toLowerCase() !== 'random';
  return stripQuotes(token).trim() === '';
}

// The term being typed: the text after the last unquoted space ('' when the
// text is empty or ends with a space).
export function partialToken(text) {
  if (!text || text.endsWith(' ')) return '';
  const tokens = tokenize(text);
  return tokens.length ? tokens[tokens.length - 1] : '';
}

// Describes one token for display. Returns:
//   { raw, kind, key, value, label, icon, error }
// kind: text | field | preset | range | ai | aiplus | random | logical
// `error` is a message when the server would ignore the term or find nothing
// useful for it, else ''.
export function parseToken(raw) {
  const preset = PRESET_BY_TERM.get(raw);
  if (preset) {
    return { raw, kind: 'preset', key: '', value: '', label: preset.label, icon: preset.icon, error: '' };
  }
  const range = RANGE_RE.exec(raw);
  if (range) {
    const [, from, to] = range;
    const label = from === to ? formatDay(from) : `${formatDay(from)} - ${formatDay(to)}`;
    return { raw, kind: 'range', key: '', value: '', label, icon: 'calendar-range', error: '' };
  }

  const { key, value, hasColon } = splitKeyValue(raw);
  if (!hasColon) {
    if (raw.toLowerCase() === 'ai+') {
      return { raw, kind: 'aiplus', key: '', value: '', label: 'AI match for words', icon: 'stars', error: '' };
    }
    return { raw, kind: 'text', key: '', value: stripQuotes(raw), label: stripQuotes(raw), icon: 'search', error: '' };
  }

  const canon = KEY_LOOKUP.get(key.toLowerCase());
  const base = { raw, key: canon || key, value, label: value, icon: 'tag', error: '' };

  if (!canon) {
    return { ...base, kind: 'field', error: `Unknown key "${key}". It is ignored.` };
  }
  if (canon === 'logical') return { ...base, kind: 'logical' };

  // random: may be empty (the server then picks 5000).
  if (canon === 'random') {
    const ok = value === '' || /^\d+$/.test(value);
    return {
      ...base, kind: 'random', icon: 'shuffle',
      label: value ? `Random ${value}` : 'Random',
      error: ok ? '' : `"${value}" is not a number.`,
    };
  }
  if (value === '') {
    return { ...base, kind: canon === 'ai' ? 'ai' : 'field', error: `"${key}:" needs a value.` };
  }

  switch (canon) {
    case 'ai':
      return { ...base, kind: 'ai', icon: 'stars' };
    case 'rating':
      return { ...base, kind: 'field', icon: 'star-fill', label: /^[0-5]$/.test(value) ? `${value} star${value === '1' ? '' : 's'}` : value,
        error: /^[0-5]$/.test(value) ? '' : 'Rating is a number from 0 to 5.' };
    case 'date':
      return { ...base, kind: 'field', icon: 'calendar3',
        error: /^\d{4}(-\d{2}(-\d{2})?)?$/.test(value) ? '' : 'Use YYYY, YYYY-MM or YYYY-MM-DD.' };
    case 'private':
      return { ...base, kind: 'field', icon: 'lock-fill', label: value.toLowerCase() === 'true' ? 'Private' : 'Not private' };
    case 'type':
      return { ...base, kind: 'field', icon: value.toLowerCase().startsWith('v') ? 'camera-video' : 'image' };
    case 'people':
      // `face` (a thumbnail url) when it is one of the suggested people
      return { ...base, kind: 'field', icon: 'person', face: personFaces.get(value.toLowerCase()) || '' };
    case 'camera':
    case 'make':
      return { ...base, kind: 'field', icon: 'camera' };
    case 'location':
      return { ...base, kind: 'field', icon: 'geo-alt' };
    case 'raw':
      return { ...base, kind: 'field', icon: 'code-slash', label: 'Custom SQL', error: '' };
    default:
      return { ...base, kind: 'field' };
  }
}

// --- Combining ---

export function isLogicalToken(token) {
  return parseToken(token).kind === 'logical';
}

// 'AND' (default) or 'OR'. The server uses the last valid logical: term.
export function getLogical(tokens) {
  let op = 'AND';
  for (const t of tokens) {
    if (!isLogicalToken(t)) continue;
    const v = splitKeyValue(t).value.toUpperCase();
    if (v === 'AND' || v === 'OR') op = v;
  }
  return op;
}

// Returns the tokens with any logical: term removed, plus `logical:or` when
// the operator is OR.
export function withLogical(tokens, op) {
  const out = tokens.filter(t => !isLogicalToken(t));
  if (op === 'OR') out.push('logical:or');
  return out;
}

// Appends new tokens to existing ones. Exact duplicates are skipped, and a
// new logical: term replaces the old one.
export function mergeTokens(existing, added) {
  let out = [...existing];
  for (const t of added) {
    if (isLogicalToken(t)) {
      out = out.filter(x => !isLogicalToken(x));
    } else if (out.some(x => x.toLowerCase() === t.toLowerCase())) {
      continue;
    }
    out.push(t);
  }
  return out;
}

// --- Recent searches (this browser only) ---

const RECENTS_KEY = 'pl-recent-searches';
const MAX_RECENTS = 10;

export function loadRecents() {
  try {
    const list = JSON.parse(localStorage.getItem(RECENTS_KEY) || '[]');
    return Array.isArray(list) ? list.filter(s => typeof s === 'string') : [];
  } catch {
    return [];
  }
}

function storeRecents(list) {
  try {
    localStorage.setItem(RECENTS_KEY, JSON.stringify(list));
  } catch {
    // Storage full or blocked (private mode): recents are a convenience only.
  }
}

export function saveRecent(text) {
  const t = text.trim();
  if (!t) return;
  storeRecents([t, ...loadRecents().filter(s => s !== t)].slice(0, MAX_RECENTS));
}

export function removeRecent(text) {
  storeRecents(loadRecents().filter(s => s !== text));
}

export function clearRecents() {
  storeRecents([]);
}
