// Renders the in-page log overlay. Two views:
//   * Stream view  - chronological list of all entries, color-coded by hop.
//   * Trace view   - filter to one requestId and draw a horizontal Gantt-strip
//                    showing per-hop latency for that single request.
// All DOM is hand-rolled — no framework. Caller: page/ui.js.

import { LogBus } from './log.js';

const HOPS = ['page', 'content', 'sw', 'ollama'];

let panelEl = null;
let listEl = null;
let traceEl = null;
let modeSelectEl = null;
let requestSelectEl = null;
let unsubscribe = null;
let currentMode = 'stream';

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'style') Object.assign(node.style, v);
    else if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const c of (Array.isArray(children) ? children : [children])) {
    if (c == null) continue;
    node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return node;
}

function renderEntryRow(e) {
  const reqShort = e.requestId ? e.requestId.slice(0, 8) : '--------';
  const dt = e.dt == null ? '' : `+${Math.round(e.dt)}ms`;
  const colour = LogBus.hopColors[e.hop] || '#ccc';
  const row = el('div', { class: 'log-row', style: { borderLeft: `3px solid ${colour}` } });
  row.appendChild(el('span', { class: 'log-time' }, `${Math.round(e.tMs).toString().padStart(6)}ms`));
  row.appendChild(el('span', { class: 'log-dt' }, dt.padEnd(8)));
  row.appendChild(el('span', { class: 'log-hop', style: { color: colour } }, e.hop.padEnd(7)));
  row.appendChild(el('span', { class: 'log-req' }, reqShort));
  row.appendChild(el('span', { class: 'log-step' }, e.step));
  if (e.text) row.appendChild(el('span', { class: 'log-text' }, ' ' + e.text));
  if (e.direction === 'error') row.classList.add('log-row-error');
  return row;
}

function renderStream() {
  listEl.innerHTML = '';
  const all = LogBus.all();
  for (const e of all) listEl.appendChild(renderEntryRow(e));
  listEl.scrollTop = listEl.scrollHeight;
}

function uniqueRequestIds() {
  const seen = new Set();
  for (const e of LogBus.all()) {
    if (e.requestId) seen.add(e.requestId);
  }
  return [...seen];
}

function refreshRequestSelect() {
  const ids = uniqueRequestIds();
  const prev = requestSelectEl.value;
  requestSelectEl.innerHTML = '';
  if (ids.length === 0) {
    requestSelectEl.appendChild(el('option', { value: '' }, '(no requests yet)'));
    return;
  }
  for (const id of ids) {
    requestSelectEl.appendChild(el('option', { value: id }, id.slice(0, 8) + '...'));
  }
  if (ids.includes(prev)) requestSelectEl.value = prev;
}

function renderTrace() {
  traceEl.innerHTML = '';
  refreshRequestSelect();
  const reqId = requestSelectEl.value;
  if (!reqId) {
    traceEl.appendChild(el('div', { class: 'trace-empty' }, 'Click a request id above. Empty until you trigger one.'));
    return;
  }
  const events = LogBus.byRequest(reqId);
  if (events.length === 0) return;
  const t0 = events[0].tMs;
  const tN = events[events.length - 1].tMs;
  const span = Math.max(tN - t0, 1);

  const header = el('div', { class: 'trace-header' },
    `request ${reqId.slice(0, 8)}  total ${Math.round(span)}ms  events ${events.length}`);
  traceEl.appendChild(header);

  // One horizontal lane per hop. Markers are absolutely-positioned dots whose
  // x-position encodes their offset from t0.
  const lanes = el('div', { class: 'trace-lanes' });
  for (const hop of HOPS) {
    const lane = el('div', { class: 'trace-lane' });
    lane.appendChild(el('div', { class: 'trace-lane-label', style: { color: LogBus.hopColors[hop] } }, hop));
    const track = el('div', { class: 'trace-track' });
    const hopEvents = events.filter((e) => e.hop === hop);
    for (const e of hopEvents) {
      const x = ((e.tMs - t0) / span) * 100;
      const dot = el('div', {
        class: 'trace-dot',
        style: {
          left: `${x}%`,
          background: LogBus.hopColors[hop],
        },
        title: `${e.step} +${Math.round(e.tMs - t0)}ms${e.text ? ' — ' + e.text : ''}`,
      });
      if (e.direction === 'error') dot.classList.add('trace-dot-error');
      track.appendChild(dot);
    }
    lane.appendChild(track);
    lanes.appendChild(lane);
  }
  traceEl.appendChild(lanes);

  // Per-hop summary table below the gantt.
  const table = el('div', { class: 'trace-table' });
  for (const hop of HOPS) {
    const hopEvents = events.filter((e) => e.hop === hop);
    if (hopEvents.length === 0) continue;
    const first = hopEvents[0].tMs - t0;
    const last = hopEvents[hopEvents.length - 1].tMs - t0;
    const row = el('div', { class: 'trace-table-row' },
      [
        el('span', { style: { color: LogBus.hopColors[hop], width: '70px', display: 'inline-block' } }, hop),
        el('span', { style: { width: '120px', display: 'inline-block' } }, `${hopEvents.length} events`),
        el('span', { style: { width: '120px', display: 'inline-block' } }, `first +${Math.round(first)}ms`),
        el('span', {}, `last +${Math.round(last)}ms`),
      ]);
    table.appendChild(row);
  }
  traceEl.appendChild(table);
}

function rerender() {
  if (!panelEl) return;
  if (currentMode === 'stream') {
    listEl.style.display = '';
    traceEl.style.display = 'none';
    renderStream();
  } else {
    listEl.style.display = 'none';
    traceEl.style.display = '';
    renderTrace();
  }
}

function exportJson() {
  const blob = new Blob([JSON.stringify(LogBus.all(), null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `bridge-logs-${Date.now()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function mountTracePanel(host) {
  if (panelEl) return;

  panelEl = el('div', { class: 'log-panel collapsed' });

  const header = el('div', { class: 'log-header' });
  const title = el('div', { class: 'log-title' }, 'Bridge log');
  const counter = el('span', { class: 'log-counter' }, '0');
  header.appendChild(title);
  header.appendChild(counter);
  header.addEventListener('click', () => panelEl.classList.toggle('collapsed'));
  panelEl.appendChild(header);

  const controls = el('div', { class: 'log-controls' });
  modeSelectEl = el('select', { class: 'log-mode-select' });
  modeSelectEl.appendChild(el('option', { value: 'stream' }, 'Stream'));
  modeSelectEl.appendChild(el('option', { value: 'trace' }, 'Trace'));
  modeSelectEl.addEventListener('change', () => {
    currentMode = modeSelectEl.value;
    requestSelectEl.style.display = currentMode === 'trace' ? '' : 'none';
    rerender();
  });
  requestSelectEl = el('select', { class: 'log-req-select', style: { display: 'none' } });
  requestSelectEl.addEventListener('change', rerender);
  const clearBtn = el('button', { class: 'log-btn', onclick: (ev) => { ev.stopPropagation(); LogBus.clear(); } }, 'Clear');
  const exportBtn = el('button', { class: 'log-btn', onclick: (ev) => { ev.stopPropagation(); exportJson(); } }, 'Export JSON');
  controls.appendChild(modeSelectEl);
  controls.appendChild(requestSelectEl);
  controls.appendChild(clearBtn);
  controls.appendChild(exportBtn);
  controls.addEventListener('click', (ev) => ev.stopPropagation());
  panelEl.appendChild(controls);

  listEl = el('div', { class: 'log-list' });
  traceEl = el('div', { class: 'log-trace', style: { display: 'none' } });
  panelEl.appendChild(listEl);
  panelEl.appendChild(traceEl);

  host.appendChild(panelEl);

  unsubscribe = LogBus.subscribe(() => {
    counter.textContent = String(LogBus.all().length);
    rerender();
  });
  rerender();
  counter.textContent = String(LogBus.all().length);
}

export function unmountTracePanel() {
  if (unsubscribe) unsubscribe();
  if (panelEl && panelEl.parentNode) panelEl.parentNode.removeChild(panelEl);
  panelEl = null;
}
