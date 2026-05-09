// Content script. Chrome injects this into pages matched by the manifest's
// content_scripts[].matches glob. It is the ONLY context that can talk both
// to the page (via window.postMessage) and to the service worker (via
// chrome.runtime). Without this file, the two are isolated.
//
// Three responsibilities:
//   1. Relay protocol messages between the page and the service worker.
//   2. Forward the SW's log entries back to the page so the in-page overlay
//      can show all four hops in one timeline.
//   3. Announce the bridge's presence early via a 'hello' frame so the page
//      can detect it without waiting for a probe.

(() => {
  const MAGIC = 'local-llm-bridge';
  const VERSION = chrome.runtime.getManifest().version;

  const streams = new Map(); // requestId -> chrome.runtime.Port

  function postToPage(msg) {
    window.postMessage({ source: MAGIC, ...msg }, '*');
  }

  // Local log emit from the content script itself, forwarded to the page so
  // it lands on the same LogBus the page sees.
  function logToPage(entry) {
    postToPage({ kind: 'log', entry });
  }

  function logHere(requestId, step, direction = 'info', text = '', data) {
    logToPage({
      requestId: requestId || null,
      hop: 'content',
      step,
      tMs: performance.now(),
      direction,
      text,
      data,
    });
  }

  async function relayPing(requestId) {
    logHere(requestId, 'relay-ping', 'out', 'forward to sw');
    try {
      const resp = await chrome.runtime.sendMessage({ kind: 'ping', requestId });
      logHere(requestId, 'relay-pong', 'in', `sw v${resp?.version || '?'}`);
      postToPage({ kind: 'pong', requestId, version: resp?.version || VERSION });
    } catch (e) {
      logHere(requestId, 'relay-ping-error', 'error', e?.message || String(e));
      postToPage({ kind: 'pong', requestId, version: VERSION });
    }
  }

  async function relayModels(requestId) {
    logHere(requestId, 'relay-models', 'out', 'forward to sw');
    try {
      const resp = await chrome.runtime.sendMessage({ kind: 'models', requestId });
      // The SW echoes its own logs over the response too — ingest them so the
      // page sees fetch-tags / fetch-tags-result entries from the sw hop.
      if (resp?.logs) for (const e of resp.logs) logToPage(e);
      if (resp?.ok) {
        logHere(requestId, 'relay-models-result', 'in', `${(resp.models || []).length} models`);
        postToPage({ kind: 'models:result', requestId, models: resp.models || [] });
      } else {
        logHere(requestId, 'relay-models-error', 'error', resp?.error || 'unknown');
        postToPage({ kind: 'models:error', requestId, error: resp?.error, hint: resp?.hint });
      }
    } catch (e) {
      logHere(requestId, 'relay-models-error', 'error', e?.message || String(e));
      postToPage({ kind: 'models:error', requestId, error: e?.message || String(e) });
    }
  }

  function openStream(requestId, args) {
    logHere(requestId, 'relay-generate-start', 'out', `model=${args.model}`);
    const port = chrome.runtime.connect({ name: 'local-llm-bridge:generate' });
    streams.set(requestId, port);
    port.onMessage.addListener((msg) => {
      if (!msg) return;
      if (msg.kind === 'log') {
        logToPage(msg.entry);
        return;
      }
      // Forward the chunk/done/error frame to the page; keep our own breadcrumb.
      const text = msg.kind === 'chunk' ? `${(msg.text || '').length} chars`
                 : msg.kind === 'done' ? `${msg.durationMs}ms`
                 : msg.kind === 'error' ? (msg.error || 'error')
                 : '';
      logHere(requestId, `relay-generate-${msg.kind}`, msg.kind === 'error' ? 'error' : 'in', text);
      // Spread first so the explicit prefixed kind below wins; otherwise the
      // raw kind from msg ('chunk' / 'done' / etc) clobbers the prefix and the
      // page-side listener never matches.
      postToPage({ ...msg, requestId, kind: 'generate:' + msg.kind });
      if (msg.kind === 'done' || msg.kind === 'error' || msg.kind === 'cancelled') {
        streams.delete(requestId);
      }
    });
    port.onDisconnect.addListener(() => {
      // Last-mile log if the port closed without a final frame (e.g. SW reset).
      if (streams.has(requestId)) {
        logHere(requestId, 'relay-generate-disconnect', 'error', 'sw port closed without done frame');
        postToPage({ requestId, kind: 'generate:error', error: 'service worker disconnected' });
        streams.delete(requestId);
      }
    });
    port.postMessage({ kind: 'start', requestId, ...args });
  }

  function cancelStream(requestId) {
    const port = streams.get(requestId);
    if (!port) {
      logHere(requestId, 'cancel-noop', 'info', 'no active stream for that id');
      return;
    }
    logHere(requestId, 'cancel-out', 'out', 'disconnect upstream port');
    try { port.disconnect(); } catch {}
    streams.delete(requestId);
    postToPage({ requestId, kind: 'generate:cancelled' });
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.source !== MAGIC) return;
    switch (d.kind) {
      case 'ping':     return relayPing(d.requestId);
      case 'models':   return relayModels(d.requestId);
      case 'generate': return openStream(d.requestId, { model: d.model, prompt: d.prompt });
      case 'cancel':   return cancelStream(d.requestId);
      default: return;
    }
  });

  // Announce presence at document_start so the page's probe resolves
  // immediately on first call (no 600ms wait).
  postToPage({ kind: 'hello', version: VERSION });
  logHere(null, 'hello', 'out', `content script loaded, v${VERSION}`);
})();
