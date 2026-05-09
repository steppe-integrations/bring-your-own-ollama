// LogBus: collects log entries from all four hops (page, content, sw, ollama)
// into one time-ordered stream, fans them out to three sinks: console,
// in-page overlay, localStorage.
//
// Wire format for every entry:
//   { requestId, hop, step, tMs, dt, direction, text, data }
// dt is computed here (ms since the previous entry with the same requestId).
// All other fields are filled by the caller.

const STORAGE_KEY = 'bridge.logs';
const STORAGE_CAP = 200;
const HOP_COLORS = {
  page:    '#6ec1ff',
  content: '#9ee37d',
  sw:      '#ffb86c',
  ollama:  '#ff79c6',
};

const listeners = new Set();
const entries = [];
const lastTByRequest = new Map();

function loadFromStorage() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) entries.push(...parsed);
  } catch {
    // localStorage may be disabled (private mode etc) — non-fatal
  }
}

function saveToStorage() {
  try {
    const tail = entries.slice(-STORAGE_CAP);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(tail));
  } catch {
    // quota exceeded etc — non-fatal
  }
}

function consoleSink(e) {
  const reqShort = e.requestId ? e.requestId.slice(0, 8) : '--------';
  const dt = e.dt == null ? '   -' : String(Math.round(e.dt)).padStart(4) + 'ms';
  const prefix = `[bridge:${e.hop}] req=${reqShort} t=${Math.round(e.tMs)}ms dt=${dt} ${e.step}`;
  const tail = e.text ? `: ${e.text}` : '';
  if (e.direction === 'error') console.warn(prefix + tail, e.data ?? '');
  else console.debug(prefix + tail, e.data ?? '');
}

function append(entry) {
  // Compute dt for this requestId based on the last entry we saw for it.
  if (entry.requestId) {
    const prev = lastTByRequest.get(entry.requestId);
    entry.dt = prev == null ? 0 : entry.tMs - prev;
    lastTByRequest.set(entry.requestId, entry.tMs);
  } else {
    entry.dt = null;
  }
  entries.push(entry);
  if (entries.length > STORAGE_CAP * 2) entries.splice(0, entries.length - STORAGE_CAP);
  consoleSink(entry);
  saveToStorage();
  for (const fn of listeners) fn(entry);
}

export const LogBus = {
  // Local emit: caller is the page itself.
  emit({ requestId = null, hop, step, direction = 'info', text = '', data = undefined }) {
    const entry = { requestId, hop, step, tMs: performance.now(), dt: null, direction, text, data };
    append(entry);
  },

  // Remote intake: caller is content.js or background.js, forwarding a log
  // they already populated with their own hop + tMs. We trust the entry as-is
  // but recompute dt against this page's view of the request timeline so the
  // overlay shows useful gap measurements between hops.
  ingest(entry) {
    if (!entry || !entry.hop || !entry.step) return;
    append({
      requestId: entry.requestId ?? null,
      hop: entry.hop,
      step: entry.step,
      tMs: typeof entry.tMs === 'number' ? entry.tMs : performance.now(),
      dt: null,
      direction: entry.direction || 'info',
      text: entry.text || '',
      data: entry.data,
    });
  },

  all() { return entries.slice(); },

  byRequest(requestId) {
    return entries.filter((e) => e.requestId === requestId);
  },

  clear() {
    entries.length = 0;
    lastTByRequest.clear();
    try { localStorage.removeItem(STORAGE_KEY); } catch {}
    for (const fn of listeners) fn(null);
  },

  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  hopColors: HOP_COLORS,
};

loadFromStorage();
