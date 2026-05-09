# Retrospective: bring-your-own-ollama

A short post-mortem on the prototype build session. Six commits plus
one bug-fix commit, four vertical slices, one in-product trace
overlay. Total time from empty folder to working end-to-end demo
plus docs: roughly one working day.

## What we set out to prove

Two goals, in this order:

1. Learn the Chrome MV3 surface well enough to reason about it
   without re-reading the docs each time. Specifically: the page /
   content-script / service-worker boundary, the `host_permissions`
   declaration shape, and the `chrome.runtime.connect` long-lived
   port for streaming.
2. Stand up a clean control we can A/B against the production
   version of the same loop that lives inside the RaidUI codebase.
   When something breaks "in the real app but not in the
   prototype," the prototype is the known-good reference that
   isolates the confounding variable.

The deliverable was a vertical-slice prototype with logs at every
hop, not a polished product. We did not need the four-button demo
page to be pretty; we needed it to be a verifier we could click
through.

## What we built

Four slices, each one commit:

- Slice 1 (`12402b5`): the four-hop ping round-trip plus the LogBus
  substrate. Proves the relay works.
- Slice 2 (`c7249f6`): list-models via `/api/tags`. Proves the SW
  can fetch Ollama and return a result.
- Slice 3 (`b35c4df`): streaming generate via a long-lived port.
  Proves the streaming path end-to-end.
- Slice 4 (`1c1a7ef`): mid-stream cancel, the five named failure
  modes, and the deterministic-trigger buttons. Proves the system
  classifies failures by cause instead of collapsing them.

Plus the docs commit (`9e0cdb2`) and the post-hoc bug fix
(`7fbc70b`, see below).

About 1183 lines of vanilla JS across `extension/`, `page/`,
`server/`, and `scripts/` (roughly 1450 lines if you count HTML and
CSS). Zero runtime dependencies. No build step. Node only for the
~30-line static file server. Every file is meant to be read
top-to-bottom by a human.

The single most-important non-code artifact is the in-page log
overlay — it forwards `console.log`-equivalent entries from all four
hops (page, content script, service worker, and the SW's view of
the upstream Ollama responses) into one timeline. Stream view shows
chronological rows; trace view shows a per-request horizontal Gantt.
Both views read off the same in-memory + localStorage LogBus.

## What surprised us

The real-world bug landed within an hour of the first
end-to-end click-through: streaming output stayed empty even though
the status pill correctly counted tokens. Commit `7fbc70b` is the
fix, and it's a four-line spread-order swap in
`extension/content.js`:

```diff
-      postToPage({ requestId, kind: 'generate:' + msg.kind, ...msg });
+      postToPage({ ...msg, requestId, kind: 'generate:' + msg.kind });
```

The original line wrote the prefixed `kind` first, then spread the
inbound message — and the inbound message's bare `kind`
(`'chunk'`/`'done'`) overwrote the prefix. The page-side listener
matched on `'generate:chunk'` and saw nothing.

The trace overlay surfaced this in two seconds: there were `content
relay-generate-chunk` rows but no matching `page chunk-in` rows. The
shape of the bug — chunks reach the content script but never the
page handler — pointed at exactly one of the seven hops in the
diagram. We didn't debug; we read the timeline.

What that proves: the integration-tests-by-eyeball model isn't a
fallback for "we didn't have time to write real tests." For
unfamiliar tech where the human author doesn't yet know the
contract, the eyeball model IS the verification primitive. A unit
test we'd have written before the bug surfaced would have encoded
our wrong mental model of the contract and rubber-stamped the bug.

The longer essay on this lives at `D:\work\writing\drafts\
2026-05-09-the-bug-the-trace-overlay-caught.md`.

## What the trace overlay caught vs what it didn't

Caught:

- **The spread-order bug** in `content.js` — by the absence of
  `page chunk-in` rows when `content relay-generate-chunk` rows
  were present. This is the one we wrote the overlay for.
- The `origin-rejected` failure mode the first time we ran without
  setting `OLLAMA_ORIGINS` — the 403 came back tagged correctly
  because the SW's `classifyFetchError` had already been written.
- Mid-stream cancel cleanliness: no orphan log entries after the
  cancel marker means the AbortController fired before Ollama could
  send another chunk.

Did NOT catch:

- **Cross-context `performance.now()` clock skew.** The page, the
  content script, and the service worker each have their own
  `performance.now()` origin. We compute `dt` (per-hop latency) by
  subtracting the previous entry's `tMs` for the same `requestId`,
  which means rows that cross from one context to another
  occasionally show negative `dt` values. It's benign — the rows are
  still in arrival order, and the absolute `tMs` column is still the
  page's view — but it's worth a note in the overlay UI. We didn't
  add one.
- Service worker restarts. If the SW is asleep when a request comes
  in, Chrome wakes it up and the timeline shows that wake-up cost
  attributed to the first hop, not labeled. Easy to misread.

Neither hurt us in this session. Both are worth fixing before we
hand the overlay to a non-author.

## What we'd keep doing

- **Log every hop, in-product, in one timeline.** Cheap to build
  (the LogBus is about a hundred lines), saves one full
  debugging-with-three-DevTools-windows session the first time
  anything goes wrong.
- **Ship the failure-mode classifier alongside the happy path.**
  The five named modes (`no-bridge`, `unreachable`,
  `origin-rejected`, `not-found`, `bad-payload`) and the per-mode
  hints meant the first time we triggered each one, we got a
  message that told us how to fix it. The classifier is in
  `extension/background.js`'s `classifyFetchError()` and is about
  thirty lines.
- **One slice per testable claim, one commit per slice.** Slice 3's
  diff is ~150 lines, all related; slice 4's is ~120 lines, all
  related. Easy to review, easy to revert if a slice's claim turns
  out to be wrong.
- **A clickable "deliberate failure" trigger for every failure
  mode** instead of relying on the developer to remember to disable
  Ollama, kill the extension, etc. The two trigger buttons in
  Slice 4 (model-not-found, mid-stream cancel) handle the modes
  that aren't environmental; the docs cover the three that are.
- **Docs as part of the same delivery.** The `docs/`
  walkthrough / debugging-guide / protocol / reuse files were
  written alongside the code, not after. They forced us to name
  things consistently — when a doc says "the `not-found` failure
  mode," we go check `background.js` says `mode: 'not-found'`. The
  doc is a contract test for the code.

## What we'd add next

- **Port the failure-mode classifier and the SW log-forwarding back
  to RaidUI's production extension.** The production version of
  this loop already worked, but it didn't tag failures and it
  didn't pipe the SW's logs back into the page. Both are
  straightforward ports. (Already flagged via a spawned task chip
  on the parent session; not in scope for this repo.)
- **A note in the overlay UI about cross-context clock skew** so a
  user who sees a negative `dt` doesn't think the timeline is
  broken.
- **A "freeze on first error" toggle.** Right now the overlay keeps
  scrolling after an error frame; for a non-author debugger it's
  more useful to stop at the error and keep it on screen.
- **A markdown rendering** of the per-request trace export, since
  the JSON export is right but is a chore to read by hand. Out of
  scope but cheap.

The point of writing this down: the prototype is now also a
reference for "how to instrument an integration so that one human
glance at the timeline tells you which hop is wrong." That second
artifact (the methodology, captured in TUTORIAL.md and the article)
is the durable output. The code is the worked example.
