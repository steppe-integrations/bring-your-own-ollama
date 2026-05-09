# 02 - Debugging guide

Symptom -> suspect table for the five named failure modes plus the
common page-loading mishaps. Always check the in-page overlay first
(bottom-right of the demo page) - it shows all four hops in one timeline
without you needing to open `chrome://extensions` -> Service worker
DevTools.

## The five named failure modes

### 1. `no-bridge` - Page logs nothing on click

**Symptoms.** The Ping button does nothing visible. The bridge banner at
top says "Bridge not detected." The overlay shows a single
`page ping-out` row and no further hops.

**Suspects.**
- Extension not installed. Open `chrome://extensions`, look for
  "Local LLM Bridge (reference)". If absent, click **Load unpacked**
  and point at the `extension/` folder.
- Extension installed but disabled. Toggle it on.
- Page loaded before the extension was installed. Reload the page
  (`Cmd/Ctrl + R`) so the content script gets injected.
- Page is not on `http://localhost:9876`. The content-script match glob
  in `manifest.json` only injects on that origin. If you're hitting
  `127.0.0.1:9876`, that's a different origin - either change the
  manifest's `matches` to include 127.0.0.1 or visit `localhost`.

### 2. `unreachable` - Models fetch fails, status 0

**Symptoms.** The Refresh models button shows an error. SW logs show
`fetch-tags-error: Failed to fetch` with `mode: unreachable`.

**Suspects.**
- Ollama isn't running. Check the system tray, or run
  `curl http://localhost:11434/api/tags` from a terminal. If that fails
  too, start Ollama.
- Ollama is running but bound to a different interface. Some installs
  bind to `0.0.0.0` only; check `OLLAMA_HOST` env var.
- Firewall is blocking localhost-to-localhost (rare). Check if any
  endpoint security tool is interfering.

### 3. `origin-rejected` - Models fetch returns 403 or a CORS error

**Symptoms.** SW logs show `mode: origin-rejected`. Page error panel
hints at `set-ollama-origins.ps1`.

**Cause.** Recent Ollama versions reject `chrome-extension://` origins by
default. The extension has a `chrome-extension://<id>` origin even though
it talks to localhost.

**Fix.**
- Windows: run `scripts/set-ollama-origins.ps1` in PowerShell. This sets
  `OLLAMA_ORIGINS=chrome-extension://*` in your user environment.
- macOS / Linux: run `scripts/set-ollama-origins.sh`. This appends an
  `export` line to `~/.zshrc` or `~/.bashrc`.
- Then quit Ollama from the system tray and start it again. Ollama reads
  `OLLAMA_ORIGINS` only at startup.

To verify: from a terminal,
```
# Windows PowerShell
[Environment]::GetEnvironmentVariable('OLLAMA_ORIGINS','User')
# macOS / Linux
echo $OLLAMA_ORIGINS
```
should print `chrome-extension://*`.

### 4. `not-found` - Generate returns "model 'X' not found"

**Symptoms.** Click Generate, page shows `not-found` tag, message
matches Ollama's exact error string.

**Cause.** The model you picked isn't pulled. The dropdown lists every
model installed locally; if you typed a model name into the protocol by
hand (or used the Slice-4 trigger button which uses a deliberately-bogus
name), this is what you get.

**Fix.** `ollama pull <name>` from a terminal. Then click Refresh models.

### 5. Mid-stream cancel - tokens stop, no orphan logs

**Symptoms.** You click Cancel mid-stream. Tokens stop. The status pill
shows "cancelled at Xs". The overlay shows three log entries:
`page cancel-out`, `content cancel-out`, `sw port-disconnect`. No further
chunk entries appear after those.

**This is the success path for cancel.** If you DO see chunk entries
after the cancel marker, the SW didn't abort cleanly - check
`extension/background.js`'s `port.onDisconnect` handler.

If you see "service worker disconnected" right after a cancel, that's
fine: it means the port closed before the SW could post a final `cancelled`
frame. The page already moved on.

## Other common mishaps

### "Edited the extension, change isn't live"

Chrome caches extension code. After editing any file under `extension/`,
go to `chrome://extensions`, click the **Reload** button on the
extension's card. Then reload the demo page.

### "Edited page/*, change isn't live"

The Node server sends `Cache-Control: no-store` so a refresh should be
enough. If not, hard-reload (`Cmd/Ctrl + Shift + R`).

### "I see the overlay but the trace view is empty"

Trace view filters to one `requestId`. If you haven't triggered any
request yet, there's nothing to show. Click Ping or Refresh models, then
re-open the trace view dropdown.

### "Service worker keeps becoming inactive"

Service workers are ephemeral. Chrome stops them after ~30s of idle. Any
new request restarts them. The SW reloads its in-memory state on every
restart, so don't put long-lived state at module scope (this prototype
doesn't).

To inspect a running SW: `chrome://extensions` -> "Service worker"
link next to the extension. That opens its DevTools window.

### Page can't connect to the Node server

Check the server is actually running (`node server/serve.mjs` should
print `local-llm-bridge demo: http://localhost:9876`). Check no other
process is on 9876 (`netstat -ano | findstr 9876` on Windows).
