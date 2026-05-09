# extension/

The browser extension half of the bridge. MV3 (manifest v3), three files,
no build step. Load it via `chrome://extensions` -> Load unpacked -> point
at this folder.

## Files

- **manifest.json** - declares permissions, content-script injection rules,
  service-worker entry. Hosts: `localhost:11434` (Ollama) and
  `localhost:9876` (the demo page).
- **content.js** - Chrome injects this into pages matching
  `http://localhost:9876/*` (set in the manifest). It is the only context
  that can talk to both the page DOM (via `window.postMessage`) and the
  service worker (via `chrome.runtime`). Its job is to relay protocol
  messages and forward log frames from the SW back to the page.
- **background.js** - the service worker. Talks to Ollama. Streams
  responses back through a long-lived `chrome.runtime.Port`. Posts log
  frames to the content script so they appear in the page's overlay.

## Why the content script exists at all

The page lives in one isolated world; the service worker lives in another.
The two cannot exchange messages directly. The content script is the
hinge: it has one foot in the page world (because Chrome injects it into
the page's DOM) and one foot in the extension world (because it is part
of the extension package).

Without the content script you would need a separate Node bridge to relay
between them. The whole point of this prototype is that no Node bridge is
needed in production - just the extension.

## Reload after editing

When you edit any of these files, click **Reload** for the extension on
`chrome://extensions`. Then reload the demo page (`Cmd/Ctrl + R`) so the
new content script gets injected.

## Service-worker DevTools

The service worker has its own DevTools window. Find it under
`chrome://extensions` -> "Service worker" link next to this extension.
Use it to inspect SW console output and Network requests. (Most of what
the SW does also shows up in the in-page overlay, which is the whole
point of the LogBus.)
