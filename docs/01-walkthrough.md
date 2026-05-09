# 01 - Annotated walkthrough

A file-by-file tour. Read in this order:

1. `extension/manifest.json` - what Chrome reads first
2. `extension/content.js` - the relay
3. `extension/background.js` - the service worker
4. `page/client.js` - the page-side protocol
5. `page/log.js` - the LogBus
6. `page/trace.js` - the in-page overlay
7. `page/ui.js` - the demo wiring
8. `page/index.html` + `page/styles.css` - presentation

## extension/manifest.json

The first thing Chrome reads. Three things matter:

- **`host_permissions`** lists every origin the extension is allowed to
  fetch from. We list `localhost:11434` (Ollama) and `localhost:9876`
  (the demo page). Without `localhost:11434` here, the service worker's
  `fetch()` calls would be blocked.
- **`content_scripts[].matches`** lists pages where Chrome should inject
  `content.js`. We only inject on `localhost:9876/*`. On any other page,
  the extension is dormant.
- **`background.service_worker`** points at `background.js`. Service
  workers are ephemeral - Chrome stops them when idle and restarts them
  on demand. Don't keep state in module-level variables that you can't
  reconstruct.

## extension/content.js

A content script is JavaScript Chrome injects into a matching page. It
runs in a hybrid context: it can see the page DOM and use
`window.postMessage`, but it also has access to `chrome.runtime` (the
extension API). The page itself does not have `chrome.runtime`.

Without this file, the page and the service worker cannot talk to each
other. The content script is the hinge.

What it does:

1. Listens for `window.message` events with `source: 'local-llm-bridge'`.
2. For each protocol message (ping, models, generate, cancel) it forwards
   to the service worker via either `chrome.runtime.sendMessage` (one-shot)
   or `chrome.runtime.connect` (long-lived port for streams).
3. Forwards the SW's response back to the page via `postMessage`.
4. Forwards SW log entries back to the page so the in-page overlay sees
   them too.
5. Posts a `hello` frame at `document_start` so the page can detect the
   bridge without waiting on a ping timeout.

The "magic" string `local-llm-bridge` filters out arbitrary postMessage
traffic (other extensions, ads, embedded iframes). Always check it.

## extension/background.js

The service worker. This is the only context that talks to Ollama.

Two surfaces:

- **One-shot** via `chrome.runtime.onMessage`. Used for `ping` and
  `models`. Returns a single response. Async responses must `return true`
  from the listener so Chrome keeps the channel open.
- **Streaming** via `chrome.runtime.onConnect`. Used for `generate`. The
  page-side opens a long-lived port; the SW reads it for a `start` frame,
  then posts `chunk`, `done`, `error`, or `cancelled` frames back.

Streaming detail: the SW POSTs to `/api/generate` with `stream: true`.
Ollama returns NDJSON (one JSON object per line). The SW reads the body
as a stream, accumulates a buffer, splits on `\n`, parses each line, and
posts the `response` field as a `chunk` frame.

Cancellation flow:

1. Page clicks Cancel.
2. `client.js` posts `{kind:'cancel', requestId}` to content.js.
3. content.js calls `port.disconnect()` on the matching port.
4. SW's `port.onDisconnect` fires.
5. SW calls `controller.abort()` on its AbortController.
6. The upstream `fetch()` rejects with `AbortError`.
7. SW posts a final `cancelled` frame (if the port is still open) and
   exits its loop.

Failure-mode classification: the SW maps every fetch error to one of:
`unreachable`, `origin-rejected`, `not-found`, `ollama-error`,
`bad-payload`, `unknown`. Each carries an actionable hint. The page
renders the mode tag + the upstream message + the hint.

## page/client.js

The page never imports `chrome.runtime` (it can't). Everything goes
through `window.postMessage` with the magic source string.

Three exported functions: `pingBridge`, `listModels`, `streamGenerate`.
Each generates a `requestId` (UUID), posts the request, and listens for
the matching reply by `requestId`. Multiple concurrent requests don't
cross-talk because every reply carries the originating `requestId`.

`streamGenerate` returns `{ requestId, cancel }`. Calling `cancel()` posts
a `{kind:'cancel', requestId}` frame which the SW translates into
`AbortController.abort()`.

The `'log'` kind is special: when the page sees one, it ingests the
forwarded entry into its local LogBus. This is how the SW's logs end up
visible in the same overlay as the page's own logs.

## page/log.js

The LogBus. Three sinks: console, in-page overlay, localStorage.

Wire format for every entry:

```js
{ requestId, hop, step, tMs, dt, direction, text, data }
```

`dt` is computed at append-time as `tMs - lastTSeenForThisRequestId`.
That's the per-hop latency you see in the overlay's `+27ms` column.

`emit()` is for local logs from the page. `ingest()` is for forwarded
logs from content.js or background.js - both contribute to the same bus.

LocalStorage caps at 200 entries so refresh doesn't lose context. The
in-memory list grows to 400 then trims.

## page/trace.js

The overlay rendering. Hand-rolled DOM, no framework.

Two views, switched by a `<select>`:

- **Stream**: chronological list of all entries, color-coded by hop.
  Newest at the bottom, scrolled into view.
- **Trace**: pick a `requestId`. Renders four horizontal lanes (one per
  hop) with absolutely-positioned dots whose x-position encodes
  `(tMs - t0) / span * 100%`. Hover any dot to see its step + offset.

Below the gantt is a per-hop summary table: how many events on that hop,
when the first and last fired (relative to the request start).

Default-collapsed so the overlay isn't visually noisy. Click the header
to expand.

## page/ui.js

The demo wiring. Wires the four buttons to the protocol functions in
client.js, drives the status pill, surfaces the named failure modes via
`showError({mode, hint, status})`.

Adds a Slice 4 panel with deterministic-trigger buttons for the two
failure modes that don't require environmental setup
(model-not-found and mid-stream cancel). The other three modes
(no-bridge, unreachable, origin-rejected) are environmental and noted in
the panel's caption.

## page/index.html + page/styles.css

Plain HTML, four cards, dark theme. Loaded as a module entry
(`<script type="module" src="./ui.js">`) so the imports in ui.js work
without a bundler.
