// MV3 service worker. Two surfaces for the page-side bridge:
//   * One-shot via chrome.runtime.onMessage:
//       { kind: 'ping' }           -> { version, logs }
//       { kind: 'models' }         -> { ok, models, logs } | { ok:false, error, hint, logs }
//   * Streaming via chrome.runtime.onConnect (port name: 'local-llm-bridge:generate'):
//       inbound  { kind: 'start', requestId, model, prompt }
//       outbound { kind: 'log',   entry }                       (interleaved)
//       outbound { kind: 'chunk', text }
//       outbound { kind: 'done',  durationMs, tokens }
//       outbound { kind: 'error', error, mode, hint, status }
//       inbound port disconnect (page side) -> AbortController.abort() upstream
//
// Logs are bundled with one-shot responses (so the content script can ingest
// them in one go) and posted as { kind:'log' } frames over the streaming port
// (so the page sees them interleaved with chunks).

const VERSION = chrome.runtime.getManifest().version;
const OLLAMA_BASE = 'http://localhost:11434';

function entry(requestId, step, direction = 'info', text = '', data) {
  return {
    requestId: requestId || null,
    hop: 'sw',
    step,
    tMs: performance.now(),
    direction,
    text,
    data,
  };
}

// Classify a fetch failure into one of the named failure modes from
// docs/02-debugging-guide.md so the page can render a specific message.
function classifyFetchError(err, res) {
  if (res && res.status === 403) {
    return {
      mode: 'origin-rejected',
      hint: 'OLLAMA_ORIGINS may be rejecting chrome-extension://* — run scripts/set-ollama-origins.ps1 then restart Ollama.',
      status: 403,
    };
  }
  if (res && res.status === 404) {
    return { mode: 'not-found', hint: 'Ollama returned 404 — model may not be pulled.', status: 404 };
  }
  if (res && !res.ok) {
    return { mode: 'ollama-error', hint: `upstream ${res.status} ${res.statusText}`, status: res.status };
  }
  const msg = err?.message || String(err);
  if (/Failed to fetch|NetworkError|ERR_CONNECTION_REFUSED/i.test(msg)) {
    return {
      mode: 'unreachable',
      hint: 'Ollama not reachable on :11434 — is the Ollama process running?',
      status: 0,
    };
  }
  if (/CORS|origin/i.test(msg)) {
    return {
      mode: 'origin-rejected',
      hint: 'Possible CORS / OLLAMA_ORIGINS rejection — run scripts/set-ollama-origins.ps1 then restart Ollama.',
      status: 0,
    };
  }
  return { mode: 'unknown', hint: msg, status: 0 };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;
  const reqId = msg.requestId || null;

  if (msg.kind === 'ping') {
    const logs = [
      entry(reqId, 'receive-ping', 'in', 'one-shot ping'),
      entry(reqId, 'send-pong', 'out', `v${VERSION}`),
    ];
    sendResponse({ version: VERSION, logs });
    return false;
  }

  if (msg.kind === 'models') {
    const logs = [];
    logs.push(entry(reqId, 'receive-models', 'in', 'one-shot models'));
    logs.push(entry(reqId, 'fetch-tags', 'out', `${OLLAMA_BASE}/api/tags`));
    fetch(`${OLLAMA_BASE}/api/tags`)
      .then(async (r) => {
        if (!r.ok) {
          const cls = classifyFetchError(null, r);
          logs.push(entry(reqId, 'fetch-tags-error', 'error', `${r.status} ${r.statusText}`, cls));
          sendResponse({ ok: false, error: `${r.status} ${r.statusText}`, hint: cls.hint, logs });
          return;
        }
        const j = await r.json();
        const models = j.models || [];
        logs.push(entry(reqId, 'fetch-tags-result', 'in', `${models.length} models`));
        sendResponse({ ok: true, models, logs });
      })
      .catch((e) => {
        const cls = classifyFetchError(e, null);
        logs.push(entry(reqId, 'fetch-tags-error', 'error', e?.message || String(e), cls));
        sendResponse({ ok: false, error: e?.message || String(e), hint: cls.hint, logs });
      });
    return true; // async sendResponse
  }

  return false;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'local-llm-bridge:generate') return;
  const ctl = new AbortController();
  let started = false;
  let cancelled = false;
  let requestId = null;

  // Distinguish "page asked us to cancel" from "the SW itself died" or
  // "the chunk loop finished naturally" — we set this flag right before any
  // intentional shutdown so onDisconnect logs are accurate.
  port.onDisconnect.addListener(() => {
    if (started && !cancelled) {
      cancelled = true;
      try {
        port.postMessage({ kind: 'log', entry: entry(requestId, 'port-disconnect', 'in', 'page closed port') });
      } catch {}
      ctl.abort();
    }
  });

  function safePost(msg) {
    try { port.postMessage(msg); return true; }
    catch { return false; }
  }

  function log(step, direction, text, data) {
    safePost({ kind: 'log', entry: entry(requestId, step, direction, text, data) });
  }

  port.onMessage.addListener(async (msg) => {
    if (started) return;
    started = true;
    requestId = msg?.requestId || null;

    if (!msg || msg.kind !== 'start' || !msg.model || !msg.prompt) {
      log('bad-start', 'error', 'missing model or prompt');
      safePost({ kind: 'error', error: 'bad start payload (missing model or prompt)', mode: 'bad-payload' });
      return;
    }

    log('receive-start', 'in', `model=${msg.model}, prompt ${msg.prompt.length} chars`);
    log('fetch-generate', 'out', `${OLLAMA_BASE}/api/generate stream=true`);

    const t0 = performance.now();
    let res;
    try {
      res = await fetch(`${OLLAMA_BASE}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: msg.model, prompt: msg.prompt, stream: true }),
        signal: ctl.signal,
      });
    } catch (e) {
      if (e?.name === 'AbortError') {
        log('aborted', 'in', 'fetch aborted before headers');
        safePost({ kind: 'cancelled' });
        return;
      }
      const cls = classifyFetchError(e, null);
      log('fetch-generate-error', 'error', e?.message || String(e), cls);
      safePost({ kind: 'error', error: e?.message || String(e), mode: cls.mode, hint: cls.hint, status: cls.status });
      return;
    }

    if (!res.ok || !res.body) {
      // Try to read the body as JSON to surface { error: "model 'X' not found" }.
      let upstreamMsg = `${res.status} ${res.statusText}`;
      try {
        const errJson = await res.clone().json();
        if (errJson?.error) upstreamMsg = errJson.error;
      } catch { /* not JSON */ }
      const cls = classifyFetchError(null, res);
      log('fetch-generate-error', 'error', upstreamMsg, cls);
      safePost({ kind: 'error', error: upstreamMsg, mode: cls.mode, hint: cls.hint, status: cls.status });
      return;
    }

    log('stream-open', 'in', 'reading ndjson');
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let totalChars = 0;
    let chunkCount = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          let j;
          try { j = JSON.parse(line); } catch { continue; }
          if (j.response) {
            chunkCount++;
            totalChars += j.response.length;
            log('chunk', 'in', `${j.response.length} chars (#${chunkCount})`);
            if (!safePost({ kind: 'chunk', text: j.response })) return;
          }
          if (j.done) {
            const durationMs = Math.round(performance.now() - t0);
            const tokens = Math.round(totalChars / 3.6);
            log('done', 'in', `${chunkCount} chunks, ${totalChars} chars, ~${tokens} tokens, ${durationMs}ms`);
            safePost({ kind: 'done', durationMs, tokens });
            return;
          }
        }
      }
      // Stream ended without a "done":true line — still report what we got.
      const durationMs = Math.round(performance.now() - t0);
      const tokens = Math.round(totalChars / 3.6);
      log('stream-end', 'in', `no done flag — ${chunkCount} chunks, ${durationMs}ms`);
      safePost({ kind: 'done', durationMs, tokens });
    } catch (e) {
      if (e?.name === 'AbortError' || cancelled) {
        log('aborted', 'in', 'reader aborted mid-stream');
        safePost({ kind: 'cancelled' });
        return;
      }
      const cls = classifyFetchError(e, null);
      log('stream-error', 'error', e?.message || String(e), cls);
      safePost({ kind: 'error', error: e?.message || String(e), mode: cls.mode, hint: cls.hint, status: cls.status });
    }
  });
});
