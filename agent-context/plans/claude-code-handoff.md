# Claude Code Handoff Plan

## Snapshot (checkpoint 2026-07-24 — first milestone complete)

Oplay is **live at https://kaziridwan.github.io/oplay/** (GitHub Pages, `main` of `kaziridwan/oplay`) and the whole original milestone is done and verified by scripted browser tests:

- **Desktop smoke test — all pass, zero app bugs** (real Chrome new-headless with a Metal WebGPU adapter; suite preserved at [../testing/](../testing/README.md)): file-picker import of all four formats (EPUB with a nested OPF-relative chapter path, two-page PDF), tap-to-play on webgpu·fp32 with analyser-verified audio at the destination, voice + speed change mid-listen, pause/resume, engine switch to wasm·q8 with audio re-verified, reload persistence (doc, position, library). The webgpu→wasm **fallback** (gpu object present, no adapter — Playwright's headless shell reproduces this exactly) fires its toast and lands playing on wasm·q8.
- **Media Session API implemented + verified** (decisions #020): `playbackState` mirrored from `updateTransport()`, metadata (title/"Oplay"/canvas brass-ring artwork) from `openDoc()`, handlers for play/pause/prev/next/seek±/stop mapped to the existing transport functions. Verified in-harness: metadata correct, state tracks load→paused→playing→paused→playing. What the lock screen of a physical phone renders remains unverified.
- **Background-tab throttling:** playback verified advancing with another tab focused; by construction the desktop loop waits on `onended` + worker messages (not timers), so audible-tab throttling exemptions cover it ([tts-pipeline.md](../wiki/tts-pipeline.md) → "Latency profile").
- Also: inline SVG favicon added (killed the recurring console 404). The only remaining console noise is two benign onnxruntime EP-assignment warnings and, once per load, transformers.js's harmless "Unable to open cache" line.

Earlier history (mobile bring-up, worker pool, buffering system — sessions of 2026-07-23) is fully recorded in [decisions #009–#019](../wiki/decisions.md) and the wiki; this plan no longer restates it.

## Immediate next tasks

1. **Physical-phone pass** (the one thing scripted tests can't do). On a real iPhone (and ideally Android) against the Pages URL: mute-switch routing, lock-screen Media Session controls and artwork, screen-off survival through a buffering gap (#019 keep-alive/watchdog), parallel-synthesis memory on older phones (#018 — if crash reports return, flip the mobile `parallel` default off), real stream-index numbers (settings drawer → Streaming group shows `Buffered N s · stream index S · target M s`; S<1 on long docs means stalls are physically unavoidable).
2. **Nothing else is pending.** Deferred nice-to-haves (don't start unprompted): PDF paragraph heuristics, EPUB TOC chapter navigation, per-document voice override, offline PWA shell, audio export.

## Context the next agent needs

- **Read [architecture.md](../wiki/architecture.md) → "Concurrency model" before touching playback.** `player.epoch` + the worker pool keep seek/pause/prefetch race-free; every new `await` in the playback path needs an epoch check after it.
- **Chunk indices are sacred.** Rendering, cache, highlight, and the persisted `position` all share the flat sentence index. Changing `chunkSentences()` shifts saved positions in already-imported docs ([data-model.md](../wiki/data-model.md)).
- **Testing:** reuse [../testing/](../testing/README.md) (smoke + fallback suites, sample files). Gotcha that cost this session an hour: Chrome's disk cache serves a **stale `index.html`** across harness runs — fresh profile or `?bust=` query after every app edit.
- **pdf.js main module and worker versions must match** (both pinned 4.4.168). Version bumps go to both URLs.
- **CDN reality:** kokoro-js comes from jsdelivr (not on cdnjs) — the app cannot run inside claude.ai's artifact preview CSP; it needs a real static server (`python3 -m http.server` / `npx serve`).
- **Cache key mix:** the `cache` Map holds numeric keys (buffers) *and* `"pending:"+i` string keys (in-flight markers).
- **Design system:** all colors/type derive from `:root` tokens (decisions #007) — extend it, don't replace it. The favicon and Media Session artwork reuse `--panel`/`--brass`.
- **UI mirrored in two places** (transport + drawer) must stay in sync via `setVoice`/`setSpeed` — and now `updateTransport()` also mirrors to the OS via Media Session; keep that the single play-state choke point.
- **Deploy = push to `main`.** Pages serves the repo root (`build_type: legacy`, branch `main`, path `/`). No build step.
- The user is a senior JS engineer; skip beginner explanations, surface trade-offs directly.

## Definition of done (next milestone)

A physical-phone pass confirms: lock-screen controls work, screen-off listening survives or self-recovers, no memory crashes with parallel synthesis on the user's device, and the stream-index numbers the drawer reports are captured back into the wiki (they are the real-device signal the user wants).

## Pointers

- Project map: `../outline.md`
- Wiki: `../wiki/index.md` — [architecture](../wiki/architecture.md) · [data model](../wiki/data-model.md) · [TTS pipeline](../wiki/tts-pipeline.md) · [parsing](../wiki/parsing.md) · [decisions](../wiki/decisions.md)
- Test harness: `../testing/README.md`
- Agent instructions: root `CLAUDE.md`
- The app itself: root `index.html` · live: https://kaziridwan.github.io/oplay/
