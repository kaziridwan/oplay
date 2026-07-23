# TTS pipeline

From tap to sound: model loading, engine selection, the synthesis queue, and playback/pause semantics. Companion to the concurrency section of [architecture.md](architecture.md); the "why" lives in [decisions.md](decisions.md) #002/#004/#005.

## Model

- Package: `kokoro-js@1.2.1`, dynamically imported from jsdelivr on first use (`ensureModel()`), never at page load.
- Weights: `onnx-community/Kokoro-82M-v1.0-ONNX` — ~80 MB at q8, ~326 MB at fp32. transformers.js caches them in the browser Cache API; first play downloads, later sessions are instant.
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

`FALLBACK_VOICES` (15 English ids) populates the selects before any model exists; after load, the list is rebuilt from `Object.keys(tts.voices)`. `settings.voice` is validated against the final list (reset to first entry if absent — this was a real bug fixed during the build session). Labels are derived from the id convention `[lang][sex]_name` (`af_heart` → "Heart · US ♀") via the `LANG` map; extend `LANG` if new language prefixes appear.

## Synthesis

```js
synth(text)  // ONE entry point for all inference
  └─ rides genChain (self-extending promise chain → ONNX calls never overlap)
  └─ tts.generate(text, { voice: settings.voice, speed: +settings.speed })
  └─ Float32Array → AudioContext.createBuffer(1, len, audio.sampling_rate)  // 24 kHz; ctx resamples
```

- `prefetch(i)` — fire-and-forget synth for `i+1`/`i+2` ahead of the playhead; guards against double-queueing with `"pending:"+i` cache keys and drops the result if the cache tag (voice|speed) changed while it was in flight.
- `cacheCheck()` runs at the top of every loop iteration: if `voice|speed` differs from the tag the cache was built with, the whole cache is cleared. This is how mid-playback settings changes apply "from the next sentence" without a restart.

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
- iOS reports `"interrupted"` (not `"suspended"`) after calls/backgrounding, so every resume check goes through `resumeCtx()` which tests `state !== "running"`; a `visibilitychange` listener re-resumes when the tab becomes visible mid-playback.

## Pause / stop / step

- **Pause** (`togglePlay` while playing): `audioCtx.suspend()` — output freezes mid-sample; the pending `onended` just waits. Resume: `audioCtx.resume()`. No epoch change.
- **Hard stop** (`stopAll()` — doc switch, delete, engine change): bump epoch, `source.stop()`, resume a suspended context so the orphaned `onended` can fire and the stale loop can exit via its epoch check.
- **Step** (←/→ or transport): if playing, it's a `playFrom(curr±1)`; if idle, it just moves the cursor + highlight + saved position without starting audio.
- **End of document:** loop drains, `playing=false`, toast "Reached the end."

## Latency profile & known gaps

- Time-to-first-audio on a cold sentence = one `tts.generate` call (typically well under real-time on WebGPU; WASM q8 is roughly real-time-ish on desktop). Prefetch hides subsequent gaps unless the user outruns it by seeking.
- **Unbounded cache**: hours of listening accumulate `AudioBuffer`s (~2.8 MB/min at 24 kHz mono float32). Eviction policy is task #3 in the plan.
- **No word-level timing**: Kokoro gives no timestamps through this API path; highlighting is sentence-granular by design.
- **Tab backgrounding / lock screen**: no Media Session API yet (plan task #4); background-tab timer throttling may also stall the JS loop between sentences — verify during the smoke test.
