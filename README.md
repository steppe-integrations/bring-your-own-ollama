# local-llm-bridge

A standalone reference prototype that proves one architectural pattern,
end-to-end, with logging at every hop:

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

This repo is a learning + debugging tool. Vanilla JS, zero dependencies,
no build step. Read every file top-to-bottom.

It exists so future integrations can be A/B'd against a known-good
reference. When something breaks "in the real app but not in the
prototype," you have a clean control to isolate the confounding variable.

## Why a separate prototype

A working version of this pattern lives inside RaidUI. That version is
~150 LOC across three files and works. But it is embedded in a larger
React app, which makes it hard to reason about in isolation when something
goes wrong. This prototype's job is to be the cleanest possible reference
implementation of the same loop, with the loudest possible logs.

## 5-step install

1. **Install Ollama and pull a model.**
   See https://ollama.com/download. Then run any model pull, for example:
   `ollama pull llama3.2:3b` (a small one is fine — model choice does
   not matter for this demo).

2. **Allow the extension to talk to Ollama.**
   Recent Ollama versions reject `chrome-extension://` origins by
   default. Run the helper script once:
   - Windows (PowerShell): `.\scripts\set-ollama-origins.ps1`
   - macOS / Linux (bash): `./scripts/set-ollama-origins.sh`

   Then quit Ollama from the system tray and start it again. (Ollama
   reads `OLLAMA_ORIGINS` at startup; a restart is required.)

3. **Load the extension.**
   Open `chrome://extensions` (or `edge://extensions`). Toggle
   **Developer mode** on (top right). Click **Load unpacked** and
   select the `extension/` folder in this repo.

4. **Start the page server.**
   - Node: `node server/serve.mjs`
   - or Python: `python server/serve.py`

   Either serves the `page/` folder on http://localhost:9876.

5. **Open the demo.**
   Visit http://localhost:9876 in the same browser profile where you
   loaded the extension. You should see four buttons (Ping, Refresh
   models, Generate, Cancel) and a collapsed log overlay in the
   bottom-right corner. Click the overlay header to expand it.

## What you should see

- **Ping bridge** — four log rows appear, time-ordered, one per hop:
  `[bridge:page] -> ping`, `[bridge:content] relay ping`,
  `[bridge:sw] receive ping`, `[bridge:sw] -> pong`, plus the return
  path. Round trip is under 50ms on a healthy machine.
- **Refresh models** — the dropdown populates from `/api/tags`. If
  empty, install a model with `ollama pull`.
- **Generate** — pick a model, type a prompt, click Generate. Tokens
  stream into the page in real time. The trace view (Trace toggle in
  the overlay) shows per-hop latency for the request.
- **Cancel** — interrupts a stream cleanly. The overlay shows the
  cancellation propagating through three hops.

## Now what

- `docs/01-walkthrough.md` — annotated tour of every file.
- `docs/02-debugging-guide.md` — symptom -> suspect table for the
  five named failure modes (bridge missing, Ollama down,
  OLLAMA_ORIGINS reject, model not found, mid-stream cancel).
- `docs/03-protocol.md` — frozen reference for every message shape.
- `docs/04-reuse.md` — how to fork this for a different LLM endpoint
  or page origin.

## License

MIT — see `LICENSE`.
