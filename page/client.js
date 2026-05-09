// Page-side bridge protocol. The page never talks to chrome.runtime directly;
// it only knows window.postMessage and the magic source string. Every message
// to/from the extension carries { source: 'local-llm-bridge', ... }.
//
// Inbound forwarded log frames from content.js / background.js are routed into
// the LogBus here so the page overlay sees all four hops in one timeline.

import { LogBus } from './log.js';

export const MAGIC = 'local-llm-bridge';

let detected = null;
let detectedVersion = null;
const helloListeners = new Set();

if (typeof window !== 'undefined') {
  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.source !== MAGIC) return;

    if (d.kind === 'log') {
      // Forwarded log entry from content or sw — drop it on the bus as-is.
      LogBus.ingest(d.entry);
      return;
    }
    if (d.kind === 'hello' || d.kind === 'pong') {
      detected = true;
      detectedVersion = d.version || '?';
      for (const fn of helloListeners) fn(detectedVersion);
    }
  });
}

function newRequestId() {
  return (crypto && crypto.randomUUID) ? crypto.randomUUID() : 'r' + Math.random().toString(16).slice(2);
}

function send(kind, extras = {}) {
  window.postMessage({ source: MAGIC, kind, ...extras }, '*');
}

/**
 * probeBridge: returns true if the extension is installed + responsive.
 * Sends a ping; resolves on the first pong or after timeoutMs (default 600).
 */
export function probeBridge(timeoutMs = 600) {
  if (detected != null) return Promise.resolve(detected);
  return new Promise((resolve) => {
    const requestId = newRequestId();
    const onMsg = (ev) => {
      if (ev.source !== window) return;
      const d = ev.data;
      if (!d || d.source !== MAGIC) return;
      if (d.kind === 'pong' && d.requestId === requestId) {
        detected = true;
        detectedVersion = d.version || '?';
        cleanup();
        resolve(true);
      } else if (d.kind === 'hello') {
        detected = true;
        detectedVersion = d.version || '?';
        cleanup();
        resolve(true);
      }
    };
    const cleanup = () => {
      window.removeEventListener('message', onMsg);
      clearTimeout(timer);
    };
    window.addEventListener('message', onMsg);
    LogBus.emit({ requestId, hop: 'page', step: 'ping-out', direction: 'out', text: 'probe' });
    send('ping', { requestId });
    const timer = setTimeout(() => {
      if (detected == null) detected = false;
      LogBus.emit({ requestId, hop: 'page', step: 'ping-timeout', direction: 'error', text: `no pong in ${timeoutMs}ms` });
      cleanup();
      resolve(detected);
    }, timeoutMs);
  });
}

export function getBridgeVersion() { return detectedVersion; }

export function onBridgeHello(fn) {
  helloListeners.add(fn);
  return () => helloListeners.delete(fn);
}

/** Fire a ping just for instrumentation; returns the round-trip ms. */
export function pingBridge() {
  return new Promise((resolve, reject) => {
    const requestId = newRequestId();
    const t0 = performance.now();
    const onMsg = (ev) => {
      if (ev.source !== window) return;
      const d = ev.data;
      if (!d || d.source !== MAGIC || d.requestId !== requestId) return;
      if (d.kind === 'pong') {
        const dt = performance.now() - t0;
        LogBus.emit({ requestId, hop: 'page', step: 'pong-in', direction: 'in', text: `round-trip ${Math.round(dt)}ms`, data: { version: d.version } });
        cleanup();
        resolve({ rttMs: dt, version: d.version });
      }
    };
    const cleanup = () => {
      window.removeEventListener('message', onMsg);
      clearTimeout(timer);
    };
    window.addEventListener('message', onMsg);
    LogBus.emit({ requestId, hop: 'page', step: 'ping-out', direction: 'out' });
    send('ping', { requestId });
    const timer = setTimeout(() => {
      LogBus.emit({ requestId, hop: 'page', step: 'ping-timeout', direction: 'error', text: 'bridge not detected (no extension installed?)' });
      cleanup();
      reject(new Error('bridge not detected — install the extension first'));
    }, 600);
  });
}

/** List models from the visitor's Ollama via /api/tags. */
export function listModels() {
  return new Promise((resolve, reject) => {
    const requestId = newRequestId();
    const onMsg = (ev) => {
      if (ev.source !== window) return;
      const d = ev.data;
      if (!d || d.source !== MAGIC || d.requestId !== requestId) return;
      if (d.kind === 'models:result') {
        LogBus.emit({ requestId, hop: 'page', step: 'models-in', direction: 'in', text: `${(d.models || []).length} models` });
        cleanup();
        resolve(d.models || []);
      } else if (d.kind === 'models:error') {
        LogBus.emit({ requestId, hop: 'page', step: 'models-error', direction: 'error', text: d.error || 'unknown', data: { hint: d.hint } });
        cleanup();
        reject(new Error(d.error || 'models failed'));
      }
    };
    const cleanup = () => window.removeEventListener('message', onMsg);
    window.addEventListener('message', onMsg);
    LogBus.emit({ requestId, hop: 'page', step: 'models-out', direction: 'out' });
    send('models', { requestId });
  });
}

/**
 * streamGenerate: starts a streaming generate. Returns { requestId, cancel }.
 * Caller supplies handlers; cancel() sends a cancel frame which the SW
 * translates into AbortController.abort() on the upstream Ollama fetch.
 */
export function streamGenerate({ model, prompt }, handlers = {}) {
  const requestId = newRequestId();
  const onMsg = (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.source !== MAGIC || d.requestId !== requestId) return;
    if (d.kind === 'generate:chunk') {
      const text = d.text || '';
      LogBus.emit({
        requestId, hop: 'page', step: 'chunk-in', direction: 'in',
        text: `${text.length} chars`,
      });
      handlers.onChunk?.(text);
    } else if (d.kind === 'generate:done') {
      LogBus.emit({
        requestId, hop: 'page', step: 'done-in', direction: 'in',
        text: `${d.durationMs}ms total, ${d.tokens ?? '?'} tokens`,
      });
      cleanup();
      handlers.onDone?.({ durationMs: d.durationMs || 0, tokens: d.tokens });
    } else if (d.kind === 'generate:error') {
      LogBus.emit({
        requestId, hop: 'page', step: 'error-in', direction: 'error',
        text: d.error || 'stream error', data: { mode: d.mode, hint: d.hint, status: d.status },
      });
      cleanup();
      handlers.onError?.({ message: d.error || 'stream error', mode: d.mode, hint: d.hint, status: d.status });
    } else if (d.kind === 'generate:cancelled') {
      LogBus.emit({ requestId, hop: 'page', step: 'cancelled-in', direction: 'in', text: 'cancel acknowledged' });
      cleanup();
      handlers.onCancelled?.();
    }
  };
  const cleanup = () => window.removeEventListener('message', onMsg);
  window.addEventListener('message', onMsg);
  LogBus.emit({ requestId, hop: 'page', step: 'generate-out', direction: 'out', text: `model=${model}` });
  send('generate', { requestId, model, prompt });

  return {
    requestId,
    cancel() {
      LogBus.emit({ requestId, hop: 'page', step: 'cancel-out', direction: 'out' });
      send('cancel', { requestId });
    },
  };
}
