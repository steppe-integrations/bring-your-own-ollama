# 04 - Forking this for your own project

This prototype is a reference template. Three places change when you
adapt it to a different LLM endpoint or a different page origin.

## 1. The page origin (manifest.json)

```jsonc
"host_permissions": [
  "http://localhost:11434/*",
  "http://127.0.0.1:11434/*",
  "http://localhost:9876/*",     // <- change to your page's origin
  "http://127.0.0.1:9876/*"
],
"content_scripts": [{
  "matches": [
    "http://localhost:9876/*",   // <- change here too
    "http://127.0.0.1:9876/*"
  ],
  ...
}]
```

For a cloud-hosted page, that becomes
`https://yourdomain.com/*` (must match scheme + host + port). The
extension will only inject on pages whose URL satisfies the glob.

## 2. The LLM endpoint (background.js)

```js
const OLLAMA_BASE = 'http://localhost:11434';   // <- change

// In the streaming branch:
const res = await fetch(`${OLLAMA_BASE}/api/generate`, { ... });
// In the one-shot branch:
fetch(`${OLLAMA_BASE}/api/tags`).then(...)
```

Adapting to a different LLM server (e.g. LM Studio, llama.cpp's HTTP
server, vLLM): change the base URL, the request body shape, and the
response parsing. The protocol between page and SW stays the same.

If your LLM doesn't speak NDJSON, replace the chunk-loop in the SW with
the right parser (SSE, raw text, JSON Lines, whatever). The `chunk` frame
still carries `{kind:'chunk', text}` so the page side doesn't need to
change.

## 3. The magic string (everywhere)

Search-and-replace `local-llm-bridge` with your own slug across:

- `extension/manifest.json` (name, description)
- `extension/content.js` (`MAGIC` constant)
- `extension/background.js` (port name)
- `page/client.js` (`MAGIC` constant)

Why a unique slug per project: postMessage is a global broadcast inside
a tab. Other extensions, ads, and embedded iframes can all see your
messages. The slug filters them out. Two extensions sharing the same slug
on the same page would cross-talk.

## Other adjustments worth knowing

### Multiple concurrent generates

Already supported. Every request gets a UUID `requestId`; SW keeps a
separate Port per request; page-side replies are routed by `requestId`.
Three concurrent generates work the same as one.

### Auth headers / API keys

If your LLM endpoint requires an `Authorization` header, add it in
`background.js`'s `fetch()` calls. Don't pass the secret through the
page protocol - keep it inside the SW. The SW has its own storage
(`chrome.storage.local`) that the page cannot read.

### Logging volume

The LogBus caps at 200 entries in localStorage and ~400 in memory.
For high-volume use (long generates), bump those caps in `page/log.js`.

### Removing the overlay for production

Don't import `page/trace.js`, don't call `mountTracePanel()`. The LogBus
still works (console + localStorage sinks). Or strip those sinks too if
you don't want any client-side observability.

### Replacing Ollama with a non-localhost service

Add the new host to `manifest.json`'s `host_permissions`. Watch out for
CORS at the new host - you'll need its server to send
`Access-Control-Allow-Origin: chrome-extension://*` (or the equivalent of
Ollama's `OLLAMA_ORIGINS`).

### Adapting to Firefox

Firefox supports MV3 but the install path differs:
1. Rename `manifest.json` -> `manifest.firefox.json` (optional but
   conventional).
2. Replace `"service_worker": "background.js"` with
   `"scripts": ["background.js"]` under `"background"`.
3. Load via `about:debugging` -> "This Firefox" -> "Load Temporary
   Add-on", point at the `manifest.firefox.json`.

The protocol code is unchanged.
