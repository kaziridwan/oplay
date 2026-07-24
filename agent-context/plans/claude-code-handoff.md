# Claude Code Handoff Plan

## Snapshot

`index.html` (bundle root) is a complete first implementation of Oplay: library + reader UI, four format parsers, Kokoro TTS pipeline with sentence streaming/prefetch, per-document position persistence, and the full settings surface. It was written and statically checked (Node syntax check, DOM id cross-reference, tag balance) in one chat session on 2026-07-23 but has **never run in a browser**. Assume runtime bugs exist; the job now is to make it real.

**Update 2026-07-23 (later session):** a mobile bug report ("no audio on iPhone in any browser") was fixed before the desktop smoke test happened: gesture-synchronous `unlockAudio()`, `navigator.audioSession.type = "playback"`, `state !== "running"` resume checks + `visibilitychange` re-resume, and auto engine now avoids WebGPU on mobile (decisions #009, [tts-pipeline.md](../wiki/tts-pipeline.md) → "Mobile / iOS audio").

**Update 2026-07-23 (third session):** the mobile report persisted after #009 because #009 wasn't the root cause. A scripted pass against Playwright's real WebKit (Safari 26 engine, iPhone touch profile, insecure `http://<LAN-IP>` origin — i.e. how a phone actually reaches `npx serve`) found and fixed the real blockers, then **verified audio end-to-end** (analyser tap at the destination measured non-silent speech samples; playback advanced 1→4; position survived reload):

1. **WebKit has no `ReadableStream` async iteration**, which made phonemizer's espeak-ng data loader reject unhandled at import and every `tts.generate()` hang forever — model "Ready", busy pulse, no sound, no error. Fixed with the "Platform shims" polyfill at the top of the module (decisions #011). This affected *all* WebKit — every iOS browser and desktop Safari.
2. **`crypto.randomUUID` doesn't exist on insecure origins**, so on-phone imports threw before any doc was created. Fixed via `newId()` fallback (decisions #010).
3. End-of-document counter overran ("5 / 4") — clamped in `updateTransport()`.

Also added this session (user request): **paste-Markdown intake** — `#paste-modal` via the sidebar "Paste" button / hero link → `mdToSections()` → shared `addDoc()` ([parsing.md](../wiki/parsing.md)).

Still needed on a physical phone: mute-switch + lock-screen behavior, real inference speed on phone silicon, and the file-based formats (txt/epub/pdf) which no runtime test has exercised yet. (LAN-http model re-downloads were later fixed by the #014 IndexedDB cache — see the sixth-session update; the harmless "Unable to open cache" warning from transformers.js still appears once per load.)

**Update 2026-07-23 (fourth session):** user confirmed audio plays on mobile, but "the tab crashes after a second." Root-caused with a `WebAssembly.Memory` growth probe on real WebKit and fixed (decisions #012, [tts-pipeline.md](../wiki/tts-pipeline.md)):

- **Measured:** WASM heap 241 MB after q8 load → 505 MB after one 204-char generate → 606 MB after a 331-char one — it never shrinks, and iOS jetsams the tab. Also: inference blocked the main thread 24–112 s per sentence (iOS's other tab-killer; UI frozen).
- **Fixed by:** (a) kokoro-js now loads and runs inside a **module Web Worker** (inline `WORKER_SRC` → Blob URL; id-keyed RPC; worker embeds its own #011 stream shim); (b) mobile synthesizes in ≤120-char slices stitched into one `AudioBuffer` (`SYNTH_CAP`/`splitForSynth` — sentence indices untouched); (c) prefetch depth 1 on mobile, replay cache is a ±6/±40 sliding window (`evictCache` — this closes former task 3); (d) `workerRestart()` on engine change/error actually frees engine memory.
- **Verified on the WebKit iPhone profile:** audio at the destination, main-thread max stall ~0.4 s (was 24–112 s per sentence), pause/resume/reload-persistence all pass, including playback started from a long (>120-char) sentence through the stitched path.
- **Consequence for the desktop smoke test:** the engine is now worker-based — when testing desktop WebGPU, confirm WebGPU works *from the worker* (it should; Chrome supports WebGPU in workers) and that the webgpu→wasm fallback toast still fires where it doesn't.

**Update 2026-07-23 (eleventh session, user report: screen-off stall never recovers):** screen-off survival (decisions #019). Mobile now plays an inaudible looping keep-alive source for the whole playing session so iOS never sees silence and never freezes the tab during synthesis gaps; a `beat()` heartbeat + 5 s watchdog resumes the context and rebuilds playback (`playFrom(curr)`) if the tab was frozen anyway and thawed wedged; `pageshow`/`focus` resume hooks added. **Verify on a physical phone:** lock the screen mid-listen through a buffering gap — audio should continue or self-recover on unlock. Media Session API (lock-screen controls) remains a separate open task and would compose well with this.

**Update 2026-07-23 (tenth session, user report: on-device stream index ≈ 0.4):** parallel synthesis (decisions #018). The TTS worker became a **pool** — `settings.parallel` (default on mobile) runs two independent engines, least-loaded dispatch, sequential load so slot 2 initializes from the IDB model cache; `genChain` removed (Promise.all over synth segments, `maintainBuffer` keeps `poolSize()` prefetches in flight); stream index now = audio ÷ active wall-time (concurrency-correct); `MAX_BUFFER` 300 → 120 s. Engine group gained a "Parallel synthesis" toggle. Watch for memory on older phones — two q8 engines ≈ 500–700 MB; if crash reports return, flip the mobile default off.

**Update 2026-07-23 (ninth session, user request):** streamability-driven buffering (decisions #017). Mobile buffer sizing moved from stall-reaction to a measured **stream index** (audio-seconds generated per wall-second, EMA in `stream`): target = `(remaining/S − remaining) × 1.1`, clamped [10, 300]; S=1 → 10 s floor, no-signal → 300. Mobile also **pre-generates while idle** as soon as the model is ready and a doc is open. Slider = manual override with an "auto" reset button; the drawer shows `Buffered N s · stream index S · target M s`. The stall calibrator is desktop-only now. **Also fixed a latent cross-document cache bug:** cache tag now includes the doc id, so a buffer from one document can never play inside another at the same index. On a real phone, the stream index in the drawer is the number to watch: <1 means stalls are physically unavoidable on long docs. The Streaming group also shows the estimated total listening time and what's left (`syncDuration()`, same arithmetic as the formula; "rough" until the first generate is measured).

**Update 2026-07-23 (eighth session, user request):** aggressive mobile buffering (decisions #016). Mobile now **pre-rolls**: playback holds until a full `bufferTarget()` window (default 30 s, slider max 300 s) is cached ahead — on fresh starts and again after mid-play underruns — with `buffering N s / M s` shown in the transport counter; the window keeps refilling during playback via `maintainBuffer()`. Desktop unchanged. On a physical phone this trades a longer first wait for uninterrupted stretches; the calibrator still raises the target on stalls.

**Update 2026-07-23 (seventh session, user request):** model-storage controls (decisions #015). The worker's IDB model cache now runs on all origins as the single cache (transformers.js browser-cache disabled from the worker); db bumped to v2 with a `meta` size store; new persisted settings `modelCache` (on/off, live-toggled into the worker via `op:"config"`) and `keepAllModels` (off → `pruneOtherModels()` keeps only the active precision's .onnx after each load; on → every downloaded precision stays for network-free switchbacks). Settings drawer gained a "Model storage" group: both toggles, per-item ✕ list (`renderModelList()`), and confirm-guarded clear-all. See [data-model.md](../wiki/data-model.md) for the db schema.

**Update 2026-07-23 (fifth session, user request):** slow phone synthesis meant audible pauses between sentences. Added the **adaptive streaming buffer** (decisions #013, [tts-pipeline.md](../wiki/tts-pipeline.md) → "Streaming buffer"): `maintainBuffer()` background-fills to a seconds-based target from the moment playback starts; `calibrateBuffer()` adjusts the persisted target **only when a real stall is detected** (grow 1.5×stall / trim 5% on <0.3 s, clamp [10 mobile / 4 desktop, 90]); `settings.bufferAhead` persists it (0 = auto: 25 s mobile / 8 s desktop); the settings drawer gained a Streaming group — "Audio buffer" slider + live "Buffered N s ahead" readout, partly as a diagnostic for real-device tuning. `evictCache` ahead-window widened to 60/90 so eviction can't fight the buffer. On a physical phone, watch what the calibrator converges to — that number is the real-device signal the user wants.

## Immediate next tasks

1. **Live smoke test (desktop + remaining formats).** Partially done: Markdown import (via paste), tap-to-play, synthesis, playback, and reload-persistence are verified on mobile WebKit + the phonemizer path on Chromium (see update above). Remaining: open in desktop Chrome and verify the WebGPU/fp32 path, file-picker imports of one file of each format (txt, md, epub, pdf), voice/speed changes mid-listen, and engine switch (WebGPU↔WASM) reloading the model and resuming. Likely breakage points: pdf.js worker/module wiring and EPUB path resolution on real books (kokoro-js 1.2.1 API shape is now runtime-confirmed: `RawAudio.audio`/`sampling_rate` and `tts.voices` behave as coded).
2. **Fix what the smoke test surfaces.** Keep fixes inside the existing module sections; preserve the epoch-check-after-every-await pattern ([tts-pipeline.md](../wiki/tts-pipeline.md)).
3. ~~**Bound the audio cache.**~~ Done in the fourth session: `evictCache()` keeps a ±6 (mobile) / ±40 (desktop) window around the playhead (decisions #012).
4. **Media Session API.** Register play/pause/prev/next handlers + metadata (doc title as track, "Oplay" as artist) so lock-screen/hardware keys work. While there, check whether background-tab throttling stalls the sentence loop and mitigate if so.
5. **Deploy to GitHub Pages.** The user's standard pattern for tools like this — a repo with `index.html` at root is sufficient.

Deferred / nice-to-have (don't start unprompted): PDF paragraph heuristics, EPUB TOC chapter navigation, per-document voice override, offline PWA shell, audio export.

## Context the next agent needs

- **Read [architecture.md](../wiki/architecture.md) → "Concurrency model" before touching playback.** The `player.epoch` + `genChain` pair is what keeps seek/pause/prefetch race-free; every new `await` in the playback path needs an epoch check after it.
- **Chunk indices are sacred.** Rendering, cache, highlight, and the persisted `position` all share the flat sentence index. Changing `chunkSentences()` shifts saved positions in already-imported docs ([data-model.md](../wiki/data-model.md)).
- **pdf.js main module and worker versions must match** (both pinned 4.4.168). Version bumps go to both URLs.
- **CDN reality:** kokoro-js comes from jsdelivr (not on cdnjs) — the app cannot run inside claude.ai's artifact preview CSP; it needs a real static server. All other deps are cdnjs (decisions #006).
- **Cache key mix:** the `cache` Map holds numeric keys (buffers) *and* `"pending:"+i` string keys (in-flight markers). Iterate accordingly if you add eviction.
- **Design system:** all colors/type derive from `:root` tokens; the visual direction is a deliberate decision (decisions #007) — extend it, don't replace it.
- Two bugs were already found and fixed in review (speed-label formatting; voice-list/settings desync after model load) — pattern-match for similar seams: UI mirrored in two places (transport + drawer) must stay in sync via `setVoice`/`setSpeed`.
- The user is a senior JS engineer; skip beginner explanations, surface trade-offs directly.

## Definition of done (current milestone)

The app runs end-to-end in Chrome (WebGPU) and Firefox (WASM): all four formats import and read aloud; positions, library, and settings persist across reloads; the audio cache is bounded; Media Session controls work; it's deployed on GitHub Pages under a user-approved name.

## Pointers

- Project map: `../outline.md`
- Wiki: `../wiki/index.md` — [architecture](../wiki/architecture.md) · [data model](../wiki/data-model.md) · [TTS pipeline](../wiki/tts-pipeline.md) · [parsing](../wiki/parsing.md) · [decisions](../wiki/decisions.md)
- Agent instructions: root `CLAUDE.md`
- The app itself: root `index.html`
