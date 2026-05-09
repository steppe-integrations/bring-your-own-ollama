# Bring your own Ollama: a Chrome MV3 tutorial

A vanilla-JS Chrome extension that lets a hosted webpage call the
visitor's local Ollama. No server, no GPU bill, no model API key. The
visitor brings the compute; you bring the page.

This tutorial is for a developer who has never built a Chrome extension.
End state: you understand the architecture, you can run the prototype
end-to-end on your machine in about five minutes, and you can fork it
for your own project.

---

## 1. Why this exists

The bet: there is a class of AI products you cannot ship without
asking each visitor to contribute their own GPU. A serious local model
is two to twenty gigabytes; you cannot host one for a million users out
of pocket. You can, however, ask each visitor to install Ollama once
and then click a single browser-extension install link. After that,
your hosted page can call their model from the browser, with their
hardware, on their wattage. The hosting provider is the visitor.

The friction problem this solves is "Open Ollama, click this link."
Not "download a 200MB Tauri app," not "set up an ngrok tunnel," not
"copy this OLLAMA_ORIGINS string into your shell rc." The Chrome
extension is the one-click install bar.

Alternatives considered and rejected:

- **A native desktop app** (Tauri, Electron) gets you the same access
  but with a per-OS installer, code-signing, and updates. The web page
  loses the always-fresh distribution that a hosted URL gives you.
- **An ngrok-style tunnel** exposes the visitor's Ollama publicly so
  the page can fetch it directly. This is a security disaster (the
  tunnel URL leaks to anyone who sniffs the page) and requires the
  visitor to run a tunnel client.
- **Telling the visitor to set OLLAMA_ORIGINS to your domain and fetch
  Ollama directly from JS.** This works, but every visitor has to
  paste a shell command that opens up their localhost API to your
  domain. Most won't, and the ones who do will be wary.

The Chrome MV3 extension solves all three: it ships through the Chrome
Web Store (or as a "Load unpacked" folder for a tutorial), it scopes
the localhost permission to one extension ID, and it adds about three
hundred bytes of overhead per request.

## 2. Who this is for

You can write JavaScript. You have Ollama installed and at least one
model pulled. You have Chrome (or any Chromium-based browser). You
have never shipped a Chrome extension before, and you want to ship one
that bridges a hosted page to a localhost service. This tutorial walks
you to a working prototype and shows you how to fork it.

## 3. The architecture in one diagram

```
  page (http://localhost:9876)              extension                          local
  +--------------------------+   postMsg   +------------------+   chrome.    +---------+
  |  index.html              | ----------> |  content.js      |   runtime    | Ollama  |
  |  client.js (protocol)    | <---------- |  background.js   | --- port --> | :11434  |
  |  ui.js (demo + log view) |             |  (service worker)|              +---------+
  +--------------------------+             +------------------+
         |                                          |
         +---- LogBus (forwarded log frames) -------+
                       |
                       v
              In-page log overlay
              (all four hops, time-ordered, one pane)
```

Four contexts, each with a strict capability boundary:

- **The page** can do anything a normal web page can do (DOM, fetch,
  WebSocket) but it cannot call `chrome.runtime` or fetch
  `localhost:11434`. The browser sandbox blocks both.
- **The content script** is JavaScript that Chrome injects into
  matching pages. It can see the page DOM and use `window.postMessage`,
  AND it can call `chrome.runtime`. It cannot fetch `localhost:11434`
  itself, but it can ask the service worker to. Without it, the page
  and the SW are completely isolated.
- **The service worker** is the extension's background script. It can
  fetch any URL listed in the manifest's `host_permissions`. It cannot
  see the page DOM at all. It is ephemeral: Chrome stops it when idle
  and restarts it on demand, so don't keep important state at module
  scope.
- **Ollama** is just an HTTP server on `localhost:11434`. It does not
  know or care about the extension.

The whole point of the bridge is that the page can ask the SW to talk
to Ollama on its behalf, with the content script as the relay.

## 4. Five-minute walkthrough

### Step 1. Install Ollama and pull a model

Get Ollama from https://ollama.com/download. Then pull any small
model. Model choice does not matter for this demo:

```
ollama pull llama3.2:3b
```

### Step 2. Allow the extension to talk to Ollama

This is the gotcha that bites everyone. Recent Ollama versions reject
`chrome-extension://` origins by default. You need to set the
`OLLAMA_ORIGINS` environment variable AND restart Ollama, because
Ollama only reads that variable at startup.

Run the helper script:

- **Windows (PowerShell):** `.\scripts\set-ollama-origins.ps1`
- **macOS / Linux (bash):** `./scripts/set-ollama-origins.sh`

Then **quit Ollama from the system tray** (right-click the icon,
Quit / Exit). Start it again. The variable is now in scope for the
new Ollama process.

If you skip the restart, the next step will look fine and step 5 will
fail with `mode: origin-rejected`. That is the system telling you it
classified your mistake correctly; it isn't broken.

### Step 3. Load the extension in Chrome

1. Open `chrome://extensions` (or `edge://extensions`).
2. **Toggle "Developer mode" ON.** It's a switch in the top-right.
   Without it, the "Load unpacked" button doesn't appear.
3. Click **Load unpacked**.
4. Point at the `extension/` folder of this repo (the folder
   containing `manifest.json`, not the repo root).

You should see a card titled "Local LLM Bridge (reference)" appear.

### Step 4. Start the page server

```
node server/serve.mjs
```

This serves the `page/` folder on `http://localhost:9876`. The server
is about thirty lines, no dependencies. A Python equivalent
(`python server/serve.py`) ships in the same folder if Node isn't
handy.

### Step 5. Open the demo

Visit `http://localhost:9876` in the same browser profile where you
loaded the extension. You should see four cards (Ping, Refresh
models, Generate, Trigger named failure modes) and a green banner
saying "Bridge detected."

In the bottom-right corner there is a collapsed log overlay labeled
**Bridge log** with a counter. **Click the header to expand it.**
That overlay is the rest of the tutorial.

### The two reload rules you will trip over

- **You edited a file under `extension/`.** Chrome cached the old
  code. Go to `chrome://extensions` and click the **Reload** button
  on the extension's card. Then **also reload the demo page** with
  F5. The content script only injects at page load, so an extension
  reload alone is not enough.
- **You edited a file under `page/`.** The Node server sends
  `Cache-Control: no-store`, so a plain F5 should be enough. If not,
  Ctrl+Shift+R to hard-reload.

## 5. The page IS the integration test

This section is the load-bearing pedagogical claim of the whole repo,
so it gets its own heading.

There is no separate test suite. There is no `npm test`. The four
buttons on the demo page (Ping, Refresh models, Generate, Cancel,
plus the failure-mode triggers) are the integration tests. The trace
overlay is the assertion mechanism. The human eyeball is the test
runner.

This is on purpose. When you are wiring an unfamiliar pair of layers
together for the first time (the Chrome extension API and the Ollama
HTTP API, in this case), the contract between them is exactly what
you do not yet understand. A test you write before you understand the
contract encodes your guess at the contract. If your guess is wrong,
the test passes anyway.

The user's framing, kept verbatim because it captures the model: "the
page where you can click thru with live console, is a living
integration test the user runs."

That phrase is doing real work. Each click is a probe. Each row in
the trace overlay is an assertion that fired. Each named failure mode
is an asserted-against negative case. The page is the test runner;
you are the test runner's UI.

## 6. The four slices, each as a test you run

The repo was built in four commits, each adding one testable claim.
For each, click the button, look at the overlay, and check the
expected shape.

### Slice 1: Ping

**Click:** the Ping button.
**What it proves:** the four-hop relay works. The page can hand a
message to the content script, which hands it to the service worker,
which sends back a pong by the reverse path.
**What to look for in the overlay:** four to six rows in
`page` -> `content` -> `sw` -> `sw` -> `content` -> `page` order,
color-coded blue / green / orange / orange / green / blue.
**How long it should take:** under fifty milliseconds total
round-trip on a healthy machine.

### Slice 2: Refresh models

**Click:** Refresh models.
**What it proves:** the SW can fetch `http://localhost:11434/api/tags`
and return the list to the page.
**What to look for:** rows ending in `fetch-tags-result`. The
dropdown should populate with whatever models you have pulled.
**How long it should take:** under two hundred milliseconds.

### Slice 3: Generate (streaming)

**Click:** pick a model, type "say hi in 3 words" in the prompt area,
click Generate.
**What it proves:** the streaming path works end-to-end. The SW POSTs
to `/api/generate` with `stream: true`, parses NDJSON, and forwards
each token chunk over a long-lived port to the page.
**What to look for:** the output area fills in chunk by chunk, not
all-at-once. The overlay shows alternating `sw chunk` and
`page chunk-in` rows.
**How long it should take:** depends on model; a 3B model on CPU
typically streams a three-word response in a couple of seconds.

### Slice 4: Failure modes

**Click:** the two named-failure-mode triggers (model-not-found,
mid-stream cancel) and the three environmental triggers (no-bridge,
unreachable, origin-rejected) described below.
**What it proves:** the system distinguishes failure causes and
surfaces a different message for each, instead of collapsing them
all into "something went wrong."
**What to look for:** the error panel below the Generate button shows
a `mode` tag (e.g. `not-found`, `unreachable`) plus a hint sentence.

## 7. The five named failure modes — your iteration recipe

Each failure mode is a deliberately-triggerable error. Trigger them
one by one to convince yourself the prototype distinguishes them.
This is the section you'll come back to when you fork the repo and
need to verify your changes haven't broken the classifier.

### `no-bridge`

**Trigger:** disable the extension at `chrome://extensions`, then
click Ping.
**Overlay should show:** one `page ping-out` row, then a
`page ping-timeout` row 600ms later. No `content` or `sw` rows at
all.
**UI message:** "Bridge not detected. Install the extension..." in
the banner; `mode: no-bridge` in the error panel.

### `unreachable`

**Trigger:** quit Ollama from the system tray, then click Refresh
models.
**Overlay should show:** `sw fetch-tags-error` with text matching
`Failed to fetch` or `ERR_CONNECTION_REFUSED`.
**UI message:** `mode: unreachable`, hint "Ollama not reachable on
:11434 — is the Ollama process running?"

### `origin-rejected`

**Trigger:** skip the `set-ollama-origins` script (or unset
`OLLAMA_ORIGINS` and restart Ollama), then click Refresh models.
**Overlay should show:** `sw fetch-tags-error` with status 403, or a
CORS-shaped error.
**UI message:** `mode: origin-rejected`, hint pointing at the
`set-ollama-origins` script.

### `not-found`

**Trigger:** click the "Trigger: model-not-found" button. It calls
Generate with a deliberately-bogus model name.
**Overlay should show:** `sw fetch-generate-error` with text matching
Ollama's exact "model 'X' not found" string.
**UI message:** `mode: not-found`, with the verbatim Ollama error
shown.

### Mid-stream cancel

**Trigger:** click the "Trigger: mid-stream cancel" button. It starts
a real generate, then cancels it after 250ms.
**Overlay should show:** chunk rows for the first ~250ms, then
`page cancel-out`, `content cancel-out`, `sw port-disconnect`. No
chunk rows after the cancel marker.
**UI message:** "cancelled cleanly".

If you ever see a sixth-mode failure that doesn't fall into one of
these five, that's a finding. Add a new tag to
`classifyFetchError()` in `extension/background.js`.

## 8. Chrome extension lifecycle — the four contexts and where their DevTools live

This is the part of Chrome extension development nobody tells you
about. There are FOUR places log lines come from, each with its own
DevTools window:

1. **The page itself.** Console output goes to the page's regular
   DevTools (F12 in the page).
2. **The content script.** It runs in the page's frame, so its
   `console.log` ALSO goes to the page's DevTools console (filtered
   under "top" but tagged with the extension name).
3. **The service worker.** Its console is in a SEPARATE DevTools
   window. To open it: `chrome://extensions`, find the extension's
   card, click the "Service worker" link. A new DevTools window
   opens. SW logs go there. The SW also has its own Network panel,
   which is where you watch the actual `fetch()` to Ollama.
4. **Ollama itself.** Its logs go to wherever Ollama writes them —
   on Windows that's the system tray icon's "View logs" menu, on
   Unix it's `~/.ollama/logs/server.log` or stdout if you ran it from
   a shell.

So if a streaming generate goes wrong, the data flows through four
contexts and you'd normally have to alt-tab between three DevTools
windows plus the Ollama log file to see the full picture.

The prototype's log overlay forwards all four hops back into one
window. Every `console.log` in the SW is also posted as a `log` frame
over the runtime port; the content script does the same; the page
listens for both and ingests them into the same LogBus that the
page's own logs go into. End result: one timeline, one pane, no
alt-tab.

You still need the SW DevTools occasionally — for breakpoints, for
the Network panel, for `chrome.storage` inspection. But for "did the
chunk arrive?" the overlay is faster.

The reload-extension-vs-reload-page distinction matters because
content scripts only inject at page load. If you change `content.js`
and reload the extension, the *next* page load will use the new
content script, but the page that is open right now is still running
the old one. F5 the page after every extension reload.

## 9. The bug the trace overlay caught

Worth telling because it is exactly the case the overlay was built
for.

The prototype shipped through four slices. Each slice was
hand-verified against the overlay. By the time the fourth slice
landed, all four buttons appeared to work — except, on the very
first real generate after the slice-4 commit, the output box stayed
empty even though the status pill said "streaming, 12 tok, 8 tok/s."

The overlay told the whole story in two seconds. Three rows said
`content relay-generate-chunk` — meaning the chunks were arriving at
the content script. Zero rows said `page chunk-in` — meaning the
chunks were not making it from the content script to the page
handler.

The fix lived in `extension/content.js`, line 89. One commit:
`7fbc70b fix: prefix generate:* kind on forwarded frames`. The diff
is four lines:

```diff
-      postToPage({ requestId, kind: 'generate:' + msg.kind, ...msg });
+      // Spread first so the explicit prefixed kind below wins; otherwise the
+      // raw kind from msg ('chunk' / 'done' / etc) clobbers the prefix and the
+      // page-side listener never matches.
+      postToPage({ ...msg, requestId, kind: 'generate:' + msg.kind });
```

Spread order. The original code wrote `kind: 'generate:' + msg.kind`
first, then spread `...msg`. Object-spread overwrites earlier keys,
so the bare `msg.kind` ("chunk" / "done" / "error") clobbered the
prefixed version. The page-side listener matched on the prefixed
name (`generate:chunk`) and saw none, so chunks were silently
dropped.

Without the overlay, this would have been: "Ollama is broken? Is my
streaming code wrong? Is this an MV3 quirk?" Three days of
guess-and-check across the wrong layers. With the overlay, the
question was answered before the developer had finished reading the
trace: "the chunks arrive at content but never at page; therefore
the bug is in the content -> page hop." Two seconds.

There is a longer essay on this — `D:\work\writing\drafts\
2026-05-09-the-bug-the-trace-overlay-caught.md` if it's been posted
by the time you read this — but the operational takeaway lives here:
log every hop, in-product, with a timeline, even when "everything
works." It pays for itself the first time something doesn't.

## 10. Forking this for your own project

Three things change. The full guide is in `docs/04-reuse.md`, but
the short version:

1. **`host_permissions` and `content_scripts[].matches` in
   `extension/manifest.json`.** Replace `localhost:9876` with your
   page's origin (e.g. `https://yourdomain.com/*`).
2. **`OLLAMA_BASE` in `extension/background.js`.** If you're talking
   to LM Studio or a different LLM endpoint, change the URL and
   adjust the request body shape and the chunk-loop parser.
3. **The magic string `local-llm-bridge`.** Search-and-replace it
   everywhere. The string is the postMessage filter that keeps your
   extension's traffic separate from other extensions on the same
   page. Two extensions sharing the same magic string would
   cross-talk.

## 11. Known limitations

- **Chrome only, mostly.** The MV3 surface is supported in Firefox
  with small differences (background entry shape, install via
  `about:debugging`). See `docs/04-reuse.md` for the diff.
  Safari is not supported by this prototype.
- **Ollama-specific URLs.** The general pattern (page <-> content
  <-> SW <-> localhost LLM) generalizes to LM Studio, llama.cpp's
  HTTP server, vLLM, and similar. The actual URL paths and request
  body shapes do not — you'll need to swap them in
  `extension/background.js`.
- **Single-visitor-at-a-time.** No coordination if two browsers open
  the page simultaneously. Both will hit the same local Ollama and
  compete for compute. Out of scope for this prototype.
- **No persistence.** The LogBus caps at ~200 entries in
  localStorage and ~400 in memory. For long generates or extended
  debug sessions, bump the caps in `page/log.js`.

---

License: MIT, see `LICENSE`. Vanilla JS, zero dependencies, no build
step. Read every file top-to-bottom; the whole repo is around 1500
lines.
