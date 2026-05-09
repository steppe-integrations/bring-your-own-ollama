// Demo UI: wires the four buttons (Ping, Refresh models, Generate, Cancel)
// to the page-side bridge protocol in client.js, mounts the log overlay,
// renders the named failure modes from docs/02-debugging-guide.md.

import { LogBus } from './log.js';
import { mountTracePanel } from './trace.js';
import { probeBridge, getBridgeVersion, pingBridge, listModels, streamGenerate, onBridgeHello } from './client.js';

const $ = (sel) => document.querySelector(sel);

const els = {
  bridgeBanner: $('#bridge-banner'),
  pingBtn: $('#ping-btn'),
  pingResult: $('#ping-result'),
  refreshBtn: $('#refresh-btn'),
  modelSelect: $('#model-select'),
  promptArea: $('#prompt-area'),
  generateBtn: $('#generate-btn'),
  cancelBtn: $('#cancel-btn'),
  statusPill: $('#status-pill'),
  output: $('#output'),
  errorDetail: $('#error-detail'),
  failModel: $('#fail-model'),
  failCancel: $('#fail-cancel'),
};

mountTracePanel(document.body);

let activeStream = null;

function setStatus(state, text) {
  els.statusPill.className = 'status-pill ' + state;
  els.statusPill.textContent = text;
}

function showError({ message, mode, hint, status }) {
  els.errorDetail.style.display = 'block';
  els.errorDetail.innerHTML = '';
  const tag = document.createElement('span');
  tag.className = 'mode-tag';
  tag.textContent = mode || 'error';
  const head = document.createElement('div');
  head.appendChild(tag);
  head.appendChild(document.createTextNode(message));
  els.errorDetail.appendChild(head);
  if (status) {
    const s = document.createElement('div');
    s.className = 'hint';
    s.textContent = `HTTP ${status}`;
    els.errorDetail.appendChild(s);
  }
  if (hint) {
    const h = document.createElement('div');
    h.className = 'hint';
    h.textContent = hint;
    els.errorDetail.appendChild(h);
  }
}

function clearError() {
  els.errorDetail.style.display = 'none';
  els.errorDetail.innerHTML = '';
}

function setBridgeBanner(detected) {
  if (detected) {
    els.bridgeBanner.className = 'bridge-banner ok';
    els.bridgeBanner.textContent = `Bridge detected (v${getBridgeVersion() || '?'})`;
  } else {
    els.bridgeBanner.className = 'bridge-banner missing';
    els.bridgeBanner.textContent = 'Bridge not detected. Install the extension (see chrome://extensions, Load unpacked, point at extension/), then reload this page.';
  }
}

// Detect on load — content.js fires a 'hello' at document_start so this is
// usually instant. The 600ms timeout in probeBridge() is the upper bound.
onBridgeHello(() => setBridgeBanner(true));
probeBridge(600).then(setBridgeBanner);

// ============ Ping ============

els.pingBtn.addEventListener('click', async () => {
  els.pingResult.textContent = '';
  clearError();
  try {
    const { rttMs, version } = await pingBridge();
    els.pingResult.textContent = `pong v${version || '?'} round-trip ${Math.round(rttMs)}ms`;
    setBridgeBanner(true);
  } catch (e) {
    els.pingResult.textContent = e.message;
    setBridgeBanner(false);
    showError({ message: e.message, mode: 'no-bridge', hint: 'Open chrome://extensions, enable Developer mode, click Load unpacked, point at the extension/ folder. Then reload this page.' });
  }
});

// ============ Refresh models ============

els.refreshBtn.addEventListener('click', async () => {
  clearError();
  els.modelSelect.innerHTML = '';
  els.modelSelect.appendChild(new Option('(loading...)', ''));
  try {
    const models = await listModels();
    els.modelSelect.innerHTML = '';
    if (models.length === 0) {
      els.modelSelect.appendChild(new Option('(no models — run: ollama pull <name>)', ''));
      return;
    }
    // Sort: most-recently-modified first so the user's freshest pull is on top.
    const sorted = models.slice().sort((a, b) => {
      const ta = a.modified_at ? Date.parse(a.modified_at) : 0;
      const tb = b.modified_at ? Date.parse(b.modified_at) : 0;
      return tb - ta;
    });
    els.modelSelect.appendChild(new Option(`(${sorted.length} model${sorted.length === 1 ? '' : 's'} — pick one)`, ''));
    for (const m of sorted) {
      const sz = m.size ? `${(m.size / 1e9).toFixed(1)} GB` : '?';
      els.modelSelect.appendChild(new Option(`${m.name}  (${sz})`, m.name));
    }
    // Default-select the first real entry so the user can hit Generate immediately.
    if (sorted.length > 0) els.modelSelect.selectedIndex = 1;
  } catch (e) {
    els.modelSelect.innerHTML = '';
    els.modelSelect.appendChild(new Option('(failed)', ''));
    // The SW classifies the failure mode; surface its hint via the LogBus's
    // most recent error entry.
    const lastErr = LogBus.all().slice().reverse().find((x) => x.direction === 'error');
    showError({
      message: e.message,
      mode: lastErr?.data?.mode || 'fetch-failed',
      hint: lastErr?.data?.hint || 'Check that Ollama is running and OLLAMA_ORIGINS is set.',
      status: lastErr?.data?.status,
    });
  }
});

// ============ Generate ============

els.generateBtn.addEventListener('click', () => {
  clearError();
  const model = els.modelSelect.value;
  const prompt = els.promptArea.value.trim();
  if (!model) { showError({ message: 'pick a model first', mode: 'no-model', hint: 'Click Refresh models to populate the dropdown.' }); return; }
  if (!prompt) { showError({ message: 'prompt is empty', mode: 'no-prompt' }); return; }

  els.output.textContent = '';
  setStatus('streaming', 'streaming...');
  els.generateBtn.disabled = true;
  els.cancelBtn.disabled = false;

  const t0 = performance.now();
  let chars = 0;
  activeStream = streamGenerate({ model, prompt }, {
    onChunk: (text) => {
      els.output.textContent += text;
      chars += text.length;
      const secs = (performance.now() - t0) / 1000;
      const tokens = Math.max(1, Math.round(chars / 3.6));
      const rate = secs > 0 ? (tokens / secs).toFixed(1) : '0';
      setStatus('streaming', `streaming  ${tokens} tok  ${rate} tok/s`);
    },
    onDone: ({ durationMs, tokens }) => {
      const secs = (durationMs / 1000).toFixed(1);
      const rate = durationMs > 0 ? ((tokens || 0) / (durationMs / 1000)).toFixed(1) : '0';
      setStatus('done', `done in ${secs}s, ~${tokens ?? '?'} tokens (${rate} tok/s)`);
      els.generateBtn.disabled = false;
      els.cancelBtn.disabled = true;
      activeStream = null;
    },
    onError: (err) => {
      setStatus('error', 'error');
      showError(err);
      els.generateBtn.disabled = false;
      els.cancelBtn.disabled = true;
      activeStream = null;
    },
    onCancelled: () => {
      const secs = ((performance.now() - t0) / 1000).toFixed(1);
      setStatus('done', `cancelled at ${secs}s`);
      els.generateBtn.disabled = false;
      els.cancelBtn.disabled = true;
      activeStream = null;
    },
  });
});

els.cancelBtn.addEventListener('click', () => {
  if (!activeStream) return;
  activeStream.cancel();
  // The "cancelled" frame from the SW will fire onCancelled; until then, hint:
  setStatus('streaming', 'cancelling...');
});

// ============ Slice 4: deterministic failure-mode triggers ============

els.failModel.addEventListener('click', () => {
  // Bypass the dropdown; ask Ollama for a deliberately-nonexistent model.
  // Expected: SW classifies as mode='not-found', surfaces Ollama's exact
  // "model 'X' not found" string in the error panel.
  clearError();
  els.output.textContent = '';
  setStatus('streaming', 'streaming...');
  els.generateBtn.disabled = true;
  els.cancelBtn.disabled = false;
  activeStream = streamGenerate(
    { model: 'this-model-does-not-exist:0.0', prompt: 'noop' },
    {
      onChunk: (text) => { els.output.textContent += text; },
      onDone: () => { setStatus('done', 'unexpectedly succeeded'); els.generateBtn.disabled = false; els.cancelBtn.disabled = true; activeStream = null; },
      onError: (err) => { setStatus('error', `error: ${err.mode}`); showError(err); els.generateBtn.disabled = false; els.cancelBtn.disabled = true; activeStream = null; },
      onCancelled: () => { setStatus('done', 'cancelled'); els.generateBtn.disabled = false; els.cancelBtn.disabled = true; activeStream = null; },
    },
  );
});

els.failCancel.addEventListener('click', () => {
  // Start a real generate, then cancel after 250ms. Verifies the upstream
  // fetch actually aborts (check Ollama logs or the SW DevTools network panel)
  // and that no orphan log entries appear after the cancel marker.
  clearError();
  const model = els.modelSelect.value;
  if (!model) { showError({ message: 'pick a model first (click Refresh models)', mode: 'no-model' }); return; }
  els.output.textContent = '';
  setStatus('streaming', 'streaming (will cancel in 250ms)...');
  els.generateBtn.disabled = true;
  els.cancelBtn.disabled = false;
  activeStream = streamGenerate(
    { model, prompt: 'count slowly from 1 to 100, one number per line' },
    {
      onChunk: (text) => { els.output.textContent += text; },
      onDone: ({ durationMs }) => { setStatus('done', `done unexpectedly fast (${durationMs}ms)`); els.generateBtn.disabled = false; els.cancelBtn.disabled = true; activeStream = null; },
      onError: (err) => { setStatus('error', 'error'); showError(err); els.generateBtn.disabled = false; els.cancelBtn.disabled = true; activeStream = null; },
      onCancelled: () => { setStatus('done', 'cancelled cleanly'); els.generateBtn.disabled = false; els.cancelBtn.disabled = true; activeStream = null; },
    },
  );
  setTimeout(() => { if (activeStream) activeStream.cancel(); }, 250);
});

// Initial state
els.cancelBtn.disabled = true;
setStatus('idle', 'idle');
