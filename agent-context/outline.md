# Oplay — Outline

## What this is

A single-file web app that reads documents aloud in the browser using the Kokoro-82M TTS model (same stack as the demo at https://ttslab.dev/models/kokoro-82m: `kokoro-js` → `onnx-community/Kokoro-82M-v1.0-ONNX`, WebGPU/WASM). The user imports TXT, Markdown, EPUB, or PDF files; every sentence is tappable and playback starts from wherever they tap, streaming sentence-by-sentence with prefetch. Everything — parsing, inference, audio, storage — happens client-side.

## Goals

- Read arbitrary documents aloud with near-instant start (sentence-level streaming, not whole-document synthesis)
- Persist a library of imported documents and the exact reading position in each, across sessions
- Let the user start playback from any point by tapping a sentence
- Expose TTS configuration: voice, speed, backend (WebGPU/WASM), precision
- Stay 100% browser-only and deployable as a static file (GitHub Pages)

## Scope

**In scope:** the reader/player app itself; import of the four formats; per-document position + settings persistence; the on-device Kokoro pipeline.
**Out of scope (for now):** any server or account system; audio file export; word-level (karaoke) highlighting; cloud sync; other TTS models; mobile-native wrappers.

## Current state

- `index.html` at the bundle root is a complete, reviewed implementation of the brief (markup, full CSS design system, one ES module), plus a paste-Markdown intake path.
- **Verified end-to-end in a real browser engine (2026-07-23):** Playwright's WebKit 26 with an iPhone touch profile, over an insecure LAN origin (matching how a phone reaches the dev server). Paste-import → tap-to-play → actual non-silent audio at the destination (analyser-verified) → sentence advance → position persists across reload. The phonemizer path is also verified in Chromium (Pixel profile). Not yet run: desktop WebGPU path, file-based imports (txt/epub/pdf parsers at runtime), physical devices.
- Three mobile-blocking bugs found and fixed by that test pass: WebKit's missing `ReadableStream` async iteration hanging every `tts.generate()` (decisions #011 — this was the real "no audio on iPhone" cause), `crypto.randomUUID` absent on insecure origins breaking import (#010), and an end-of-document "5 / 4" counter overrun.
- **Post-fix mobile report "tab crashes a second after audio starts" → fixed (decisions #012):** measured WASM-heap growth (241→606 MB per long-sentence inference, never shrinks) plus 24–112 s main-thread stalls. Synthesis now runs in a module Web Worker; mobile inference is sliced to ≤120-char segments and stitched; prefetch/cache are bounded on mobile. Verified: main-thread max stall ~0.4 s through load + synthesis, audio confirmed at the output.
- **Adaptive streaming buffer (decisions #013, user request):** phone WASM can synthesize slower than real time, so a seconds-based lead buffer (`maintainBuffer`) fills in the background from playback start; a calibrator grows/trims the persisted target only when an actual between-sentence stall is detected; mobile floor 10 s; "Audio buffer" slider + live readout in the settings drawer.
- Two bugs were found and fixed during the initial session's self-review: a speed-label formatting bug (1.0 → "1.×") and voice-list/`settings.voice` desync after model load.
- Visual design is deliberate (see `wiki/decisions.md` #007): ink/parchment/brass palette, Literata reading face, active-sentence "playhead" highlight + progress rail.

## Key decisions

Full rationale in [wiki/decisions.md](wiki/decisions.md). Headlines:

- Single-file, zero-build app (#001)
- Per-sentence `tts.generate()` with a custom prefetch queue instead of `kokoro-js`'s `tts.stream()` (#002) — enables arbitrary seek, highlight sync, replay cache
- Parsed sections stored in IndexedDB; original file bytes are **not** kept (#003)
- Pause = `AudioContext.suspend()`, so resume continues mid-sentence (#004)
- Audio cache keyed per sentence index, invalidated when voice or speed changes (#005)
- CDN dependencies: cdnjs where possible, jsdelivr for `kokoro-js` (#006)

## Open questions

- **Memory growth:** the per-sentence `AudioBuffer` cache is unbounded within a session (~30–60 s of listening ≈ a few MB; hours ≈ hundreds of MB). Needs an eviction policy (e.g., drop buffers > N behind the playhead).
- **Physical-device behavior:** the WebKit-engine pass covers the engine, but mute-switch routing (`navigator.audioSession`), lock-screen/backgrounding, thermal/memory limits, and real WASM inference speed on phone silicon still need a hands-on iPhone/Android check. Note: over plain-http LAN the model re-downloads every visit (Cache API needs a secure context) — deploy target (GitHub Pages, https) won't have this issue.
- **PDF paragraphing:** each page is currently one paragraph blob; real paragraph detection (line-gap heuristics) would read better.

## Next steps

1. Live smoke test in a real browser (see the plan — priority order and done-criteria there).
2. Fix whatever the smoke test surfaces (likely: pdf.js worker/module quirks, kokoro-js API drift, EPUB edge cases).
3. Bound the audio cache.
4. Media Session API integration (lock-screen / hardware play-pause controls) — natural next feature for a listening app.
5. Deploy to GitHub Pages.
