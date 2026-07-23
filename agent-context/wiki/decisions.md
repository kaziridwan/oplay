# Decisions

ADR-style log. Newest at the top. Each entry should let a future agent understand *why* without re-deriving it. All entries below date from the initial build session (2026-07-23).

## 017. Stream index: throughput-derived buffer sizing + idle pre-generation on mobile

- **Status:** accepted (2026-07-23, user request — supersedes #013's stall calibrator *on mobile*; desktop keeps it)
- **Context:** the stall calibrator only reacts after the listener has already heard a pause, and a fixed 30 s window is arbitrary: the right lead depends on how fast this device actually synthesizes relative to playback, and on how much document is left.
- **Decision:** (a) **Stream index** `S` = audio-seconds generated per wall-second, measured around every worker generate in `synth()` and smoothed with an EMA (0.7/0.3, in `stream`); ≥1 means synthesis outruns playback, ~1.5 is comfortable. Measured audio-seconds-per-char from the same samples estimates remaining document duration (`state.totalChars`/`state.charsBefore`, built in `openDoc`). (b) **Mobile buffer target** (`mobileAutoTarget`): `needed = remaining/S − remaining` (the generation deficit accrued over what's left), `target = needed × 1.1`, clamped [10, 300]; with no samples yet it assumes the worst (300). S=1 → floor; S→0 → max; a 100 s doc at S=0.8 → ~27 s. Remaining-from-playhead is used rather than whole-file length — identical at the start, and it correctly shrinks the target as listening progresses. (c) **Idle pre-generation:** `maintainBuffer()` no longer requires `player.playing` on mobile — as soon as the model is ready and a document is open (hooks in `ensureModel` and `openDoc`) it starts filling from the current position, so the first tap usually starts against a warm buffer. (d) The slider is now a **manual override** (`settings.bufferAhead > 0`); the new "auto" button resets to 0 = formula-driven. The drawer's live line shows `Buffered N s · stream index S · target M s`. (e) `resetStream()` on voice/speed/engine changes — each alters throughput and audio-per-char.
- **Found bug fixed en route:** the sentence-index-keyed audio cache was never invalidated on document switch — a leftover or in-flight buffer from doc A could play at the same index inside doc B. The cache tag now includes `state.doc.id` (`cacheCheck`), and `maintainBuffer` runs `cacheCheck` so idle fill can never write stale-doc audio.
- **Rationale:** the formula sizes the buffer from measured cause (throughput deficit) instead of observed symptom (stalls), converges before the user hears anything when idle fill has run, and self-corrects continuously as S updates. Desktop is left on #013 — synthesis outruns playback there, so the formula would just sit at the floor.
- **Caveats:** with S far below 1 the formula wants more buffer than `MAX_BUFFER` for long documents — stalls remain physically unavoidable there (#013's honesty note stands); the estimate of remaining duration leans on measured chars-per-second, so it's rough for the first few sentences.

## 016. Mobile pre-roll: hold playback until a full buffer window is ready

- **Status:** accepted (2026-07-23, user request: "more aggressive buffering mechanism on mobile")
- **Context:** #013 filled the buffer *concurrently* with playback: audio started after one sentence, and on devices where synthesis runs slower than real time the buffer never got ahead — the listener got audio quickly but then per-sentence stalls. The user prefers the video-player model: wait longer up front, then play uninterrupted stretches.
- **Decision:** on mobile only, `preRoll(ep)` holds playback until `bufferAhead().secs >= bufferTarget()` (or the document end is inside the buffered range). It runs (a) on every fresh start (`player.needPreroll`, set by `playFrom`) and (b) after any mid-play underrun, so a stall re-buffers one full window instead of dribbling sentence-by-sentence. While holding, the transport counter shows `buffering N s / M s` and the play button pulses; `maintainBuffer()` does the filling, `preRoll` only watches, epoch-guarded like every other await. The stall calibrator (#013) still measures the underrun and raises the target. Mobile default target went 25 → **30 s** and the slider/calibrator max 90 → **300 s** (cache-eviction ahead-window widened to 240 sentences to stay clear of the max). Desktop is unchanged — no pre-roll gate.
- **Rationale:** with slower-than-real-time synthesis, start-fast means stall-often; the window model converts many small pauses into one visible, labeled buffering phase. Seeks with a warm buffer skip the gate automatically (the condition is already met), so the cost lands only where it buys something.
- **Alternatives considered:** gating desktop too (no need — desktop synthesis outruns playback); a fixed 2× window pre-roll (start at 60 s for a 30 s target: doubles the wait for marginal gain since the window keeps refilling during playback anyway); time-boxing the pre-roll (rejected for now — the counter makes the wait legible, and the calibrator would fight a time-box).

## 015. Model-storage controls: cache toggle, keep-all-precisions, per-model delete, clear-all

- **Status:** accepted (2026-07-23, user request)
- **Context:** #014's cache was invisible and only active on insecure origins. The user wanted control: turn caching off, keep *multiple* precision variants so switching q8↔fp32↔q4 never re-downloads, see what's stored, delete items individually, and clear everything.
- **Decision:** (a) The worker's IDB fetch-cache now runs on **all** origins and is the single cache — the worker sets `env.useBrowserCache = false` on the transformers.js instance (imported by its resolved URL; if the CDN ever re-resolves the version this degrades to harmless double-caching). (b) The db gained a `meta` store (v2: `files` url→ArrayBuffer, `meta` url→byteLength) so the page can list contents without materializing model bytes. (c) Two persisted settings: `modelCache` (default on) — off makes the worker wrap a pure passthrough (neither serves nor stores; live-toggled via a fire-and-forget `op:"config"` message); `keepAllModels` (default off) — off means after each successful load `pruneOtherModels()` deletes the `.onnx` files of every precision except the one in `ttsKey` (config/tokenizer/voices are shared across precisions and always kept); on means nothing is ever pruned, so switching back to an earlier precision is a pure IDB hit. (d) Settings drawer "Model storage" group: both toggles, a grouped list (one row per precision variant labeled `Kokoro-82M · <dtype>` via the `DTYPE_FILE` map, one per voice, one aggregate "Config & tokenizer" row) each with a ✕, and a confirm-guarded "Clear all downloaded models" button.
- **Rationale:** page and worker share the same-origin IDB, so all management (list/delete/clear/prune) lives on the main thread with no RPC; the worker only reads/writes during loads. The `meta` store exists because `getAll()` on `files` would materialize hundreds of MB just to display sizes.
- **Caveats:** deleting the precision currently in memory doesn't unload it — it only forces a re-download on the next cold load. `DTYPE_FILE` maps the four dtypes the UI offers; add entries if the dtype select grows.

## 014. IndexedDB model cache for insecure origins

- **Status:** accepted (2026-07-23, user question: "can't the model download be persisted?")
- **Context:** on secure origins transformers.js already persists model files in the Cache API — deployed (https) and localhost visits download once. But the user's real-device workflow is a phone hitting `http://<LAN-IP>`, an insecure origin where the Cache API doesn't exist ("Unable to open cache" warning) and the plain HTTP cache also misses because Hugging Face serves per-request signed redirect URLs. Result: ~92 MB re-downloaded every visit.
- **Decision:** inside the TTS worker, **only when `typeof caches === "undefined"`**, wrap `self.fetch`: GET requests to `huggingface.co`/`hf.co` are served from an IndexedDB store (`oplay-model-cache` db, `files` store, keyed by the stable resolve URL — IDB works on insecure origins); misses hit the network and the response body is stored **as an ArrayBuffer** on the way through — WebKit refuses to store Blobs into IDB from a worker ("Error preparing Blob/File data to be stored in object store"), which silently no-opped the first version of this cache. Best-effort: any IDB failure (quota, etc.) falls through to the network. Secure origins keep the standard Cache API path untouched.
- **Rationale:** fetch-level interception is version-proof (no dependence on which transformers.js instance kokoro-js resolves, unlike `env.customCache`) and also catches the per-voice `.bin` fetches that don't go through the transformers hub cache. Scoped to the worker, so no global fetch patching in the page.
- **Caveats:** keyed on `resolve/main/...` URLs, so an upstream model update won't invalidate the cache (delete the `oplay-model-cache` db to force a re-download); iOS ITP can still evict script-writable storage after ~7 days without interaction.

## 013. Adaptive streaming buffer with stall-triggered calibration

- **Status:** accepted (2026-07-23, user request after #012: phone playback pauses between sentences when synthesis runs slower than real time)
- **Context:** #012 dropped mobile prefetch to 1 sentence ahead. On phone-class WASM, synthesis is often slower than real time, so each sentence boundary could stall while the next one finished generating. A fixed larger prefetch count is the wrong unit — sentences vary from 2 s to 20 s of audio, and the right lead depends on the device's actual synthesis speed, which we can't know up front.
- **Decision:** a seconds-based lead buffer. (a) `maintainBuffer()` keeps synthesizing the next contiguous uncached sentence (one in flight, refilled on completion) until `bufferTarget()` seconds of audio sit cached ahead of the playhead — it runs from the moment playback starts, so the early sentences fill while the first one plays, and continues in the background (also while paused). (b) `calibrateBuffer(stallSecs)` runs **only** when a pause is actually detected (cache miss mid-continuous playback; a fresh tap/seek never counts — `player.contiguous` gates it): a real stall grows the target by `1.5 × stall`, a negligible one (<0.3 s) trims it 5%; clamped to [floor, 90]. (c) Floor is 10 s on mobile, 4 s desktop — the "healthy size" guarantee. (d) The target persists as `settings.bufferAhead` (0 = auto default 25 s mobile / 8 s desktop) and surfaces in the settings drawer as an "Audio buffer" slider with a live "Buffered N s ahead" readout. (e) `evictCache`'s ahead-window was widened (60/90 sentences) so eviction can never fight the buffer.
- **Rationale:** seconds are the unit the ear cares about; calibrating only on detected stalls means devices that keep up never over-buffer, while slow devices converge on a target that actually covers their deficit. Persisting it means the second session starts with the right lead instead of re-learning. The visible slider doubles as a diagnostic for real-device tuning.
- **Alternatives considered:** deeper fixed prefetch counts (wrong unit, see above); measuring synthesis-speed ratio continuously and pre-computing the target (violates the "only on detected pause" requirement and reacts to noise); delaying playback start until the buffer fills (worse time-to-first-audio, which is a core goal).

## 012. TTS in a worker + mobile inference caps — fix for "tab crashes a second after audio starts"

- **Status:** accepted (2026-07-23, follow-up mobile report after #011: audio finally plays, then the tab dies ~1 s in)
- **Context:** two compounding phone-killers, both starting the moment the first sentence begins playing (that's when `prefetch()` fires the next inferences). (1) **Memory:** measured on real WebKit via a `WebAssembly.Memory` growth probe — the WASM heap is 241 MB after model load (q8), 505 MB after one 204-char generate, 606 MB after a 331-char one, and WASM memory never shrinks. Our chunker allows 320-char sentences; iOS gives a tab roughly 1 GB (much less on older devices / under pressure) → jetsam. (2) **Main-thread hangs:** ORT WASM inference ran on the main thread, blocking it 24–112 s per sentence (measured); iOS also kills tabs with hung main threads, and the UI was frozen solid during synthesis.
- **Decision:** (a) All kokoro-js work moved into a **module Web Worker** built from an inline `WORKER_SRC` string via a Blob URL (zero-build preserved). Main thread talks to it through a tiny id-keyed RPC (`engineLoad`/`engineGenerate`); progress events stream back for the download UI; generated audio returns as a *copied* `Float32Array` (never a transferred WASM-heap view). The worker embeds its own copy of the #011 ReadableStream shim — worker scopes lack it too. (b) **`SYNTH_CAP = 120` chars on mobile**: `splitForSynth()` slices a sentence chunk at natural pauses, the worker synthesizes the slices serially, and `synth()` stitches them into one `AudioBuffer` — peak activation memory stays near the small-sentence profile; sentence indices are untouched. (c) Prefetch depth is 1 on mobile (2 on desktop) and the replay cache is a sliding window around the playhead (`evictCache`, ±6 mobile / ±40 desktop) — this supersedes the "unbounded cache" gap from #005. (d) Engine switches and worker errors go through `workerRestart()`, which terminates the worker — the only way to actually release engine memory.
- **Rationale:** worker isolation fixes the hang class outright and keeps taps/scroll live during synthesis; the cap fixes the memory class at its source (activation memory scales with per-call audio length). Verified on the WebKit iPhone profile: audio plays through a 320-char sentence, and max main-thread stall dropped from 30–100 s to near-idle.
- **Alternatives considered:** q4 weights on mobile (helps the baseline ~50 MB but not the activation spike, and costs quality); ORT `session_options` tuning (kokoro-js 1.2.1 doesn't forward session options); keeping inference on the main thread with only the cap (leaves the frozen-UI/watchdog problem).

## 011. ReadableStream async-iteration shim — the actual "no audio on iPhone" root cause

- **Status:** accepted (2026-07-23, same follow-up session as #010; found by the #010 test harness)
- **Context:** with #009 (gesture unlock) and #010 (`newId()`) in place, the real-WebKit test still failed in a specific way: model loads to "Ready · wasm · q8", the tapped sentence highlights, the play button pulses busy **forever** — no audio, no error toast, main thread idle. Isolation probes showed `tts.generate()` never resolves in WebKit while Chromium is fine, and phonemizer alone reproduces it: kokoro-js phonemizes through `phonemizer` (espeak-ng, Emscripten), whose data loader runs `for await (const chunk of blob.stream().pipeThrough(new DecompressionStream("gzip")))` at import time. **WebKit doesn't implement async iteration of `ReadableStream`** (`Symbol.asyncIterator` missing), so that loop throws `TypeError: undefined is not a function (near '...R of T...')` as an unhandled rejection, the loader's promise never settles for callers, and every `generate()` awaits it forever. Every iOS browser is WebKit, so this killed all audio on iPhone regardless of #009.
- **Decision:** ship a spec-shaped polyfill of `ReadableStream.prototype.values` / `[Symbol.asyncIterator]` (reader-based `next`/`return`, honors `preventCancel`) in a "Platform shims" section at the very top of the module, before any kokoro-js import can happen.
- **Rationale:** ~20 lines, standard semantics, no-op on engines that already have it (Chrome, Firefox), fixes desktop Safari too. Verified end-to-end: after the shim, the WebKit iPhone profile produces non-silent samples at the destination (analyser peak ≈ 0.5) and playback advances across sentences.
- **Alternatives considered:** pinning/patching phonemizer via an import map override (fragile against jsdelivr's dependency-resolved URLs); vendoring phonemizer (violates the zero-build, CDN-only setup); waiting for WebKit to ship it (it's the app's core path on iOS — not acceptable).

## 010. Insecure-context import fix (`newId()`), paste-Markdown intake, and a real-WebKit mobile test harness

- **Status:** accepted (2026-07-23, follow-up mobile report: "still no audio on mobile" after #009)
- **Context:** #009's audio unlock was correct but mobile still produced no audio. Root cause was upstream of audio entirely: on a phone, the dev server is reached over plain http (`http://192.168.x.x`), which is **not a secure context**, and `crypto.randomUUID` doesn't exist there — so `importFile` threw, no document was ever created, and taps had nothing to play. (Same class of hazard: the Cache API is also absent on insecure origins, so transformers.js re-downloads the model each load there — harmless but slow; WebGPU is likewise secure-context-only, moot since auto already picks WASM on mobile.)
- **Decision:** (a) `newId()` = `crypto.randomUUID?.()` with a `crypto.getRandomValues`-based UUIDv4 fallback (`getRandomValues` works on insecure origins); all doc creation goes through it. (b) Doc creation was factored into `addDoc({title, type, sections})` shared by `importFile` and the new **paste-Markdown modal** (user request) — which also gives phone users an intake path that doesn't depend on the file picker. (c) Mobile testing is scripted, not manual: Playwright's real WebKit (Safari 26 engine) with an iPhone touch profile, loaded over the insecure LAN origin, with an `AnalyserNode` interposed before `destination` to assert that non-silent samples actually reach the output (`scratchpad` script `mobile-webkit-test.mjs`; recreate from this description if needed).
- **Rationale:** serving over https on a LAN requires certificates users won't set up; making the app insecure-context-safe is one line. The analyser tap is the only automatable proxy for "audible" — `ctx.state === "running"` alone passes even when a muted/broken graph plays silence.
- **Alternatives considered:** telling the user to use https/localhost tunneling (rejected: the app should just work); `Math.random()`-based ids (rejected: `getRandomValues` is universally available and collision-safe).

## 009. Mobile audio: gesture unlock + playback audio session; auto engine avoids WebGPU on mobile

- **Status:** accepted (2026-07-23, mobile bug report: no audio on iPhone in any browser)
- **Context:** the AudioContext was created lazily inside `synth()`/`playBuffer()` — long after the tap, past async model loading and inference. iOS (all browsers are WebKit) permanently mutes a context that wasn't created/resumed synchronously inside a user gesture; Android Chrome has the same autoplay rule. Additionally, iOS treats Web Audio as "ambient" (silenced by the mute switch) and uses a nonstandard `"interrupted"` context state that `state === "suspended"` checks never match. Separately, on newer iOS `navigator.gpu` exists, so `device:"auto"` picked WebGPU→fp32 (~326 MB), which memory-kills a phone tab.
- **Decision:** (a) `unlockAudio()` — creates the context, calls `resume()`, and plays a 1-sample silent buffer — runs synchronously at the top of `playFrom()` and in the resume branch of `togglePlay()`, i.e. inside every gesture that starts sound. (b) `navigator.audioSession.type = "playback"` (Safari 16.4+, feature-detected) so the mute switch doesn't silence playback. (c) All resume checks are `state !== "running"` (via `resumeCtx()`), catching iOS's `"interrupted"`; a `visibilitychange` handler re-resumes when the tab returns mid-playback. (d) `resolvedEngine()` auto mode picks WASM/q8 whenever `IS_MOBILE` (UA test + the iPadOS `MacIntel`+touch case), regardless of `navigator.gpu`; explicit user override still wins.
- **Rationale:** `playFrom` is async but its top runs synchronously in the event handler, so unlocking there covers sentence taps, transport, and steps without touching each listener. The silent-buffer trick covers older WebKit where `resume()` alone isn't a reliable unlock.
- **Alternatives considered:** unlock on first `touchstart` anywhere (rejected: fires before any intent to play, and some WebKit versions re-lock an idle context); a hidden looping `<audio>` element to force the playback session (rejected: the Audio Session API is the standard path and degrades gracefully where absent).

## 008. "Oplay" as project name

- **Status:** finalized
- **Context:** the app needed a wordmark for the empty-state hero and brand row, and a canonical name for deployment and internal reference.
- **Decision:** "Oplay" — a concise, memorable name combining the sense of "play" with a global feel.
- **Rationale:** short, distinctive, easy to remember and type. Finalized after the initial prototype.
- **Alternatives considered:** "Tonearm" (earlier metaphor: the phonograph arm that reads the record; replaced for brevity).

## 007. Visual direction: ink / parchment / brass, Literata for reading

- **Status:** accepted
- **Context:** the user has a strong aesthetic bar (builds design tools). The app is a *reading* surface used plausibly at night.
- **Decision:** dark ink-blue chrome (`#12151c`/`#181c25`), warm parchment text (`#e6e1d3`), single brass accent (`#d9a441`). Type: Instrument Serif (display/wordmark), Literata (reading body — a face designed for e-readers), Archivo (UI), Spline Sans Mono (counters). Signature element: the active-sentence "playhead" (brass wash + underline via `box-decoration-break: clone`) plus a thin brass progress rail on the reader's right edge.
- **Rationale:** avoids template-default palettes; the one bold element (playhead) is the app's core interaction, so decoration and function coincide.
- **Alternatives considered:** paper-white reading pane on dark chrome (rejected: night-listening use case); cream + terracotta (rejected as a generic default).

## 006. CDN dependencies; kokoro-js from jsdelivr

- **Status:** accepted
- **Context:** zero-build constraint means dependencies come from CDNs. cdnjs hosts JSZip, marked, and pdf.js, but not `kokoro-js`.
- **Decision:** JSZip + marked as classic script tags and pdf.js as a dynamic module import, all from cdnjs; `kokoro-js` as a dynamic `import()` from `https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/+esm`, loaded only when the model is first needed.
- **Rationale:** dynamic imports keep initial load instant (pdf.js and kokoro are each hundreds of KB of JS); jsdelivr `+esm` is the only no-build way to get kokoro-js + its transformers.js dependency tree.
- **Consequences:** the claude.ai artifact preview's CSP blocks jsdelivr, so the app must be served by the user (local server / GitHub Pages). Pinned versions: kokoro-js 1.2.1, pdf.js 4.4.168 (worker URL **must** match the main module version), JSZip 3.10.1, marked 12.0.2.

## 005. Audio cache keyed by sentence index, invalidated on voice/speed change

- **Status:** accepted
- **Context:** users scrub back and forth; regenerating identical audio wastes seconds per sentence on WASM.
- **Decision:** `Map` of sentence index → decoded `AudioBuffer`, tagged with `voice|speed`; any change of either clears the whole cache (`cacheCheck()`). In-flight generations are marked with `"pending:"+i` keys to prevent duplicate prefetch.
- **Rationale:** replaying recent sentences is instant; the tag check is O(1) and runs each loop iteration, so a mid-playback settings change cleanly applies "from the next sentence."
- **Alternatives considered:** keying entries by `(index, voice, speed)` and keeping multiple variants (rejected: multiplies memory for a rare use case).
- **Known gap:** cache is unbounded within a document session — needs eviction (tracked in the plan).

## 004. Pause via `AudioContext.suspend()`

- **Status:** accepted
- **Context:** pausing by stopping the current `AudioBufferSource` would lose intra-sentence position; sentences can be ~20 s long.
- **Decision:** pause suspends the AudioContext (playback freezes mid-sample, the pending `onended` promise simply waits); resume calls `resume()`. Hard stops (seek, doc switch) go through `stopAll()`, which bumps the player epoch and stops the source.
- **Rationale:** exact-position resume with ~4 lines of code; the epoch counter already guards every await point, so suspended-then-seek is safe.
- **Alternatives considered:** track playback offset and restart the buffer at an offset (more code, same result); restart current sentence on resume (rejected: annoying on long sentences).

## 003. Store parsed sections in IndexedDB, not the original file

- **Status:** accepted
- **Context:** the library must reopen instantly and remember position; PDFs/EPUBs are slow to parse.
- **Decision:** at import time, every format is reduced to `sections[] → paras[] → sentence chunks[]` and that structure is what's persisted. Original file bytes are discarded.
- **Rationale:** reopening any document is a pure render (no pdf.js/JSZip load); position can be a simple flat sentence index; storage stays modest (text only).
- **Consequences / trade-off:** parser improvements don't retroactively apply to already-imported documents (they'd need re-import), and the original file can't be recovered from the app. If this becomes painful, add an optional `blob` field to the doc record — schema bump not required (`docs` is schemaless beyond `keyPath`).
- **Alternatives considered:** store the raw file and re-parse on open (rejected: multi-second opens for big EPUBs/PDFs, and parse output could differ across parser versions, corrupting saved positions).

## 002. Per-sentence `tts.generate()` + custom prefetch, not `tts.stream()`

- **Status:** accepted
- **Context:** kokoro-js offers a built-in streaming API (`TextSplitterStream` + `tts.stream()`), which the ttslab.dev demo uses. Oplay needs: start-anywhere seek, exact sentence↔audio alignment for highlighting, replay without regeneration, and settings changes that apply mid-listen.
- **Decision:** Oplay does its own sentence chunking at import time and drives `tts.generate(sentence, {voice, speed})` one sentence at a time through a serialized promise chain (`genChain`), with a 2-sentence prefetch ahead of the playhead. Playback chains decoded `AudioBuffer`s; an epoch counter cancels stale loops on every seek.
- **Rationale:** `stream()` owns its own splitting and yields a forward-only sequence — no seek, no stable indices to key the highlight or cache on. Owning the pipeline makes chunk boundaries the single source of truth shared by rendering, playback, cache, and persistence.
- **Alternatives considered:** `tts.stream()` with restart-on-seek (rejected: restart latency on every tap, no replay cache, index bookkeeping duplicated anyway); Web Worker for inference (deferred: WebGPU inference doesn't block the main thread much; WASM might justify a worker later).

## 001. Single-file, zero-build vanilla app

- **Status:** accepted
- **Context:** the user asked for a browser-only app and separately maintains single-file tools (font editor, PDF imposition tool) deployed to GitHub Pages.
- **Decision:** one `index.html` containing markup, CSS, and a single ES module; no framework, bundler, or package.json.
- **Rationale:** matches the user's established deployment pattern (drop on GitHub Pages), keeps the whole system inspectable in one read, and nothing in the brief needs framework-level state management.
- **Alternatives considered:** Vite + React (rejected: build step contradicts the "single deployable file" pattern for no capability gain here).
