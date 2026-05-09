# 03 - Protocol reference

Frozen reference for every message shape. Copy-paste this file when
porting the protocol into a different project.

## Magic source string

Every message between the page and the content script carries
`source: 'local-llm-bridge'`. Drop any `window.message` event whose data
doesn't match.

```js
const MAGIC = 'local-llm-bridge';
window.postMessage({ source: MAGIC, kind: 'ping' }, '*');
window.addEventListener('message', (ev) => {
  if (ev.source !== window) return;
  if (!ev.data || ev.data.source !== MAGIC) return;
  // ...
});
```

## Page -> content script (window.postMessage)

```ts
{ source: 'local-llm-bridge', kind: 'ping',     requestId }
{ source: 'local-llm-bridge', kind: 'models',   requestId }
{ source: 'local-llm-bridge', kind: 'generate', requestId, model, prompt }
{ source: 'local-llm-bridge', kind: 'cancel',   requestId }
```

## Content script -> page (window.postMessage)

```ts
{ source: 'local-llm-bridge', kind: 'hello',              version }
{ source: 'local-llm-bridge', kind: 'pong',     requestId, version }
{ source: 'local-llm-bridge', kind: 'models:result',  requestId, models }
{ source: 'local-llm-bridge', kind: 'models:error',   requestId, error, hint? }
{ source: 'local-llm-bridge', kind: 'generate:chunk', requestId, text }
{ source: 'local-llm-bridge', kind: 'generate:done',  requestId, durationMs, tokens }
{ source: 'local-llm-bridge', kind: 'generate:error', requestId, error, mode, hint?, status? }
{ source: 'local-llm-bridge', kind: 'generate:cancelled', requestId }
{ source: 'local-llm-bridge', kind: 'log',  entry: LogEntry }
```

The `hello` frame is announced once at `document_start` so the page can
detect the bridge without waiting on the ping round-trip.

## Content script <-> service worker (chrome.runtime)

### One-shot via `chrome.runtime.sendMessage`

```ts
// request
{ kind: 'ping',   requestId }
{ kind: 'models', requestId }

// response
{ version, logs }                           // ping
{ ok: true,  models, logs }                 // models success
{ ok: false, error, hint?, logs }           // models failure
```

### Streaming via `chrome.runtime.connect({name: 'local-llm-bridge:generate'})`

The page-side opens a port. SW reads the port for a single `start` frame,
then posts back zero-or-more `log` and `chunk` frames, then exactly one
of `done`, `error`, or `cancelled`.

```ts
// page -> sw
{ kind: 'start', requestId, model, prompt }

// sw -> page (any number, any order, until terminator)
{ kind: 'log',   entry: LogEntry }
{ kind: 'chunk', text }

// sw -> page (terminator: exactly one of these per stream)
{ kind: 'done',      durationMs, tokens }
{ kind: 'error',     error, mode, hint?, status? }
{ kind: 'cancelled' }
```

If the page disconnects the port mid-stream, the SW catches it in
`port.onDisconnect`, calls `AbortController.abort()` on the upstream
fetch, and stops. It may or may not get a `cancelled` frame out before
the port closes - the page should treat both "cancelled frame received"
and "port silently closed" as cancel-completed.

## LogEntry shape

Used for every log frame on every hop.

```ts
{
  requestId: string | null,
  hop: 'page' | 'content' | 'sw' | 'ollama',
  step: string,                              // human-readable
  tMs: number,                               // performance.now() at emit time
  dt: number | null,                         // computed by the receiver
  direction: 'out' | 'in' | 'error' | 'info',
  text: string,                              // optional human-readable
  data?: unknown                             // optional structured payload
}
```

`dt` is filled in at append-time by the LogBus, not by the emitter, so
"per-hop latency" is meaningful even when entries arrive out of order.

## Failure-mode tags

Every error frame carries a `mode` from this fixed set:

| `mode`           | Meaning                                                         |
|------------------|-----------------------------------------------------------------|
| `no-bridge`      | Page-side timeout: extension not installed or content not injected |
| `unreachable`    | `fetch()` to Ollama threw network error (ECONNREFUSED, etc.)    |
| `origin-rejected`| 403 or CORS-shaped error - `OLLAMA_ORIGINS` not set             |
| `not-found`      | Ollama returned 404 (model not pulled)                          |
| `ollama-error`   | Ollama returned a non-2xx that wasn't 403/404                   |
| `bad-payload`    | Caller sent an invalid `start` frame                            |
| `unknown`        | Catch-all                                                       |

The page is expected to render the mode tag, the upstream message
(verbatim), and the hint as three separate lines.

## State transitions for streaming generate

```
   page                         sw
   ---------                    ---------
1. generate-out              -> receive-start
2.                              fetch-generate
3.                              stream-open
4. chunk-in                  <- chunk    [repeats N times]
5a. done-in                  <- done                       (success)
5b. error-in                 <- error                      (failure)
5c. cancelled-in             <- cancelled                  (cancel by page)
```

Exactly one terminator per request. After a terminator, the page-side
`onMsg` listener cleans up.
