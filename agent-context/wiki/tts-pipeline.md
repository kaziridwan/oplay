# TTS pipeline

From tap to sound: model loading, engine selection, the synthesis queue, and playback/pause semantics. Companion to the concurrency section of [architecture.md](architecture.md); the "why" lives in [decisions.md](decisions.md) #002/#004/#005/#012.

## Model — loaded and run inside a Web Worker (decisions #012)

- Package: `kokoro-js@1.2.1`, imported from jsdelivr **inside a module worker**, never on the main thread and never at page load. The worker is built from the inline `WORKER_SRC` string via a Blob URL (zero-build) and embeds its own copy of the ReadableStream shim (#011) — worker scopes need it too.
- Main-thread API: `engineLoad(device, dtype, onProgress)` and `engineGenerate(text)` over a minimal id-keyed RPC (`rpc(slot, …)`). Since #018 the worker is a **pool** (`pool[]`, `poolSize()` = 2 when `settings.parallel`, else 1): slots are independent engines, dispatch is least-loaded, slots load sequentially so slot 2 hits the IDB model cache instead of the network. Progress messages stream back mid-call; generated audio crosses back as a **copied** `Float32Array` (transferring a WASM-heap view would detach the engine's memory).
- `workerRestart(reason)` rejects all pending calls and tears down the whole pool. It runs on engine/parallel-toggle switch, worker `onerror`, and the WebGPU→WASM retry — termination is the only way to actually free an engine's WASM memory (it never shrinks). WASM inference blocks whichever thread runs it for tens of seconds per sentence; keeping that off the main thread is what stops iOS from killing the tab as unresponsive.
- Weights: `onnx-community/Kokoro-82M-v1.0-ONNX` — ~80 MB at q8, ~326 MB at fp32. The worker serves Hugging Face GETs from the `oplay-model-cache` IndexedDB via a fetch-level wrap on **all** origins (transformers.js's own Cache API path is disabled — decisions #014/#015): first play downloads, later sessions are instant. User-facing controls (cache on/off, keep-all-precisions, per-item delete, clear-all) live in the settings drawer's "Model storage" group; management runs on the main thread against the same shared db.
- `progress_callback` events drive the sidebar chip (`#model-chip`) with per-file percentages.

## Engine resolution (`resolvedEngine()`)

| setting | resolves to |
|---|---|
| `device: "auto"` | `webgpu` if `navigator.gpu` exists **and not mobile** (`IS_MOBILE`: Android/iPhone/iPad UA, or iPadOS masquerading as `MacIntel` with touch), else `wasm` |
| `dtype: "auto"` | `fp32` on webgpu, `q8` on wasm |

Auto never picks webgpu on mobile because it implies the fp32 (~326 MB) weights, which get a phone tab memory-killed even where `navigator.gpu` exists (decisions #009). An explicit device/dtype setting always wins.

The loaded combination is memoized as `ttsKey = device|dtype`. Changing backend/precision in settings clears `ttsKey` and the audio cache; if playback was live, it restarts from the current sentence with the new engine (`engineChanged()`).

**Runtime fallback:** if `from_pretrained` throws on webgpu, we toast and retry once with `wasm|q8`. `ensureModel()` also de-dupes concurrent callers through a shared `loadingModel` promise.

## Voices

`FALLBACK_VOICES` (15 English ids) populates the selects before any model exists; after load, the list is rebuilt from `voiceIds` (sent back by the worker's `load` op). `settings.voice` is validated against the final list (reset to first entry if absent — this was a real bug fixed during the build session). Labels are derived from the id convention `[lang][sex]_name` (`af_heart` → "Heart · US ♀") via the `LANG` map; extend `LANG` if new language prefixes appear.

## Synthesis

```js
synth(text)  // ONE entry point for all inference
  └─ Promise.all over splitForSynth(text)          // SYNTH_CAP: 120 ch mobile, ∞ desktop
       engineGenerate(seg)                          // least-loaded pool slot → tts.generate(...)
  └─ stitch Float32Arrays → one AudioContext.createBuffer(1, total, sr)  // 24 kHz; ctx resamples
```

Concurrency is governed by the pool (#018), not a chain: **each worker serializes its own messages through the `queue` promise chain in `WORKER_SRC`** (async `onmessage` handlers would otherwise run two generates concurrently on one ONNX session and wedge it — this happened; see #018's deadlock note). `maintainBuffer()` keeps at most `poolSize()` sentence prefetches pending, and everything is keyed on sentence index so completion order never matters. (`genChain` is gone; the per-worker queue is its replacement.)

- **Why the mobile cap (decisions #012):** peak inference memory scales with the audio length of a single generate — measured 241 MB heap after load vs 606 MB after one 331-char generate, and the WASM heap never shrinks. ≤120-char slices keep the phone near the post-load baseline. Slices cut at `", "` then any space (min 40 chars), same spirit as `chunkSentences`; sentence indices are untouched, so cache/highlight/position semantics don't change.
- **Streaming buffer (decisions #013):** `maintainBuffer()` — called when each sentence starts playing and after every prefetch completes — keeps synthesizing the next contiguous uncached sentence until `bufferTarget()` seconds of audio are cached ahead of the playhead (one background synth in flight at a time, so a seek only ever waits behind one inference). `prefetch(i)` is the single-sentence primitive under it: `"pending:"+i` markers stop double-queueing, and results are dropped if the cache tag (voice|speed) changed in flight.
- **Stream index (decisions #017/#018):** `stream.index` = total audio-seconds generated ÷ seconds of *active* wall-time (≥1 generate in flight; bracketed in `engineGenerate`) since the last `resetStream()` — concurrency-correct for the pool. ≥1 streams, ~1.5 comfortable. `secsPerChar()` (measured; heuristic `0.07/speed` until the first sample) prices remaining text. On mobile the buffer target is `mobileAutoTarget()` = `(remaining/S − remaining) × 1.1`, clamped [10, `MAX_BUFFER` 120]; no samples yet → 120. The slider is a manual override (`settings.bufferAhead > 0`); the "auto" button hands control back to the formula. `resetStream()` fires on voice/speed/engine/parallel changes. The Streaming group also shows `syncDuration()`'s estimate — `Estimated ≈total of listening · left` — from the same arithmetic (flagged "rough" until the first line is spoken).
- **Idle pre-generation (mobile):** `maintainBuffer()` runs even when idle once the model is ready and a doc is open (hooked from `ensureModel` and `openDoc`), filling from the current position so the first tap starts against a warm buffer.
- **Mobile pre-roll (decisions #016):** `preRoll(ep)` holds playback until a full `bufferTarget()` window is cached ahead — on every fresh start (`player.needPreroll`) and again after any mid-play underrun. The transport counter shows `buffering N s / M s` during the hold. Desktop never gates.
- **Stall calibrator (desktop only since #017):** a cache miss during *continuous* playback grows the persisted target by 1.5× the stall (trim 5% under 0.3 s), clamped [4, 300]. Mobile relies on the stream-index formula instead.
- `cacheCheck()` runs at the top of every loop iteration: if `voice|speed` differs from the tag the cache was built with, the whole cache is cleared. This is how mid-playback settings changes apply "from the next sentence" without a restart.
- `evictCache(i)` (same spot) keeps the replay cache a window around the playhead — 6 behind / 60 ahead on mobile, 40/90 desktop (~1 MB per 10 s of speech). The ahead side must stay larger than any reachable buffer target. Supersedes the "unbounded cache" gap noted in #005.

## Playback loop (simplified)

```
playFrom(i): epoch++ ; stop current source ; unlockAudio() ; playing=true ; curr=i ; await ensureModel() ; loop(ep)
loop(ep):
  while ep is current and playing and curr < flat.length:
    cacheCheck(); markActive(curr); savePosition(curr)
    buf = cache[curr] ?? await synth(...)      // .busy pulse on the play button while blocking
    prefetch(curr+1); prefetch(curr+2)
    await playBuffer(buf)                      // resolves on source.onended
    curr++
```

Every `await` is followed by an `ep !== player.epoch → return` check. **Preserve this pattern in any modification.**

## Mobile / iOS audio (decisions #009, #011)

**WebKit prerequisite (decisions #011):** kokoro-js phonemizes via `phonemizer` (espeak-ng WASM), whose data loader async-iterates a `ReadableStream` at import time. WebKit has no `ReadableStream[Symbol.asyncIterator]`, so without the "Platform shims" block at the top of the module every `tts.generate()` hangs forever on iOS/Safari — model "ready", busy pulse, no audio, no error. **Don't remove or move the shim below the kokoro-js import.**

Mobile WebKit and Chrome also refuse to produce sound from an AudioContext that wasn't created/resumed synchronously inside a user gesture. Three mechanisms handle this:

- `unlockAudio()` — creates the context, `resume()`s it, and plays a 1-sample silent buffer. Called at the top of `playFrom()` (which runs synchronously inside the tap until its first `await`) and in `togglePlay()`'s resume branch. Every gesture that starts sound passes through one of these. **Don't move the `unlockAudio()` call below an `await`.**
- `navigator.audioSession.type = "playback"` (feature-detected, Safari 16.4+) — without it, iOS treats Web Audio as ambient and the hardware mute switch silences the app.
- iOS reports `"interrupted"` (not `"suspended"`) after calls/backgrounding, so every resume check goes through `resumeCtx()` which tests `state !== "running"`; `visibilitychange`/`pageshow`/`focus` listeners re-resume when the tab comes back mid-playback.
- **Screen-off survival (decisions #019):** iOS freezes a locked/backgrounded tab the moment it stops audibly rendering. `keepAliveStart()` (from the play gesture until stop/end) loops an inaudible ~-120 dB source so the session renders through every synthesis gap; the mobile **recovery watchdog** (`beat()` heartbeats + a 5 s interval) resumes the context and rebuilds playback via `playFrom(curr)` if nothing has beat for 45 s with no generate in flight. Don't remove the keep-alive "whisper" samples — pure digital silence gets classified as not-playing on some iOS builds.

## Media Session — lock screen / hardware keys (decisions #020)

- `updateTransport()` mirrors the transport into `navigator.mediaSession.playbackState` (`playing` / `paused` / `none` when no doc); `openDoc()` publishes `MediaMetadata` via `msUpdateMeta()` (doc title, artist "Oplay", canvas-drawn brass-ring artwork from the design tokens).
- Action handlers: `play`/`pause` → `togglePlay()`, `previoustrack`/`nexttrack`/`seekbackward`/`seekforward` → `step(±1)`, `stop` → `stopAll()`. No `setPositionState` — sentence steps are the app's seek unit; there is no meaningful time axis over irregular sentence buffers.
- Verified in Chrome new-headless (state transitions + metadata). What lock screens actually render with a Web-Audio-only source is a physical-device question — on iOS the #019 keep-alive should keep the session "audible" enough to count.

## Pause / stop / step

- **Pause** (`togglePlay` while playing): `audioCtx.suspend()` — output freezes mid-sample; the pending `onended` just waits. Resume: `audioCtx.resume()`. No epoch change.
- **Hard stop** (`stopAll()` — doc switch, delete, engine change): bump epoch, `source.stop()`, resume a suspended context so the orphaned `onended` can fire and the stale loop can exit via its epoch check.
- **Step** (←/→ or transport): if playing, it's a `playFrom(curr±1)`; if idle, it just moves the cursor + highlight + saved position without starting audio.
- **End of document:** loop drains, `playing=false`, toast "Reached the end."

## Latency profile & known gaps

- Time-to-first-audio on a cold sentence = one `tts.generate` call for the first slice (typically well under real-time on WebGPU; WASM is slow on phone-class hardware — the busy pulse covers it, and the mobile `SYNTH_CAP` shortens the first slice). Prefetch hides subsequent gaps unless the user outruns it by seeking. The main thread stays responsive throughout — inference lives in the worker.
- **Cache** is a sliding window around the playhead (`evictCache`); re-tapping a sentence far outside it re-synthesizes.
- **No word-level timing**: Kokoro gives no timestamps through this API path; highlighting is sentence-granular by design.
- **Tab backgrounding (desktop)**: verified 2026-07-24 — playback keeps advancing with another tab focused. By construction the loop waits on `AudioBufferSource.onended` (audio clock) and worker messages, neither throttled while the tab is audible; the only timer in the path is `savePosition`'s 500 ms debounce, which hidden-tab clamping stretches to ≥1 s (harmless). Lock-screen controls: see "Media Session" above.
