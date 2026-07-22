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

- `index.html` at the bundle root is a complete, reviewed implementation of the brief (~810 lines: markup, full CSS design system, one ES module).
- Static checks passed (Node `--check` on the extracted module; all `$("#id")` references resolve; tag balance verified). **Never yet executed in a browser** — runtime bugs are likely the first thing to shake out.
- Two bugs were found and fixed during the session's self-review: a speed-label formatting bug (1.0 → "1.×") and voice-list/`settings.voice` desync after model load.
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
- **iOS/Safari behavior:** WebGPU availability, audio-unlock timing, and background-tab throttling are unverified.
- **PDF paragraphing:** each page is currently one paragraph blob; real paragraph detection (line-gap heuristics) would read better.

## Next steps

1. Live smoke test in a real browser (see the plan — priority order and done-criteria there).
2. Fix whatever the smoke test surfaces (likely: pdf.js worker/module quirks, kokoro-js API drift, EPUB edge cases).
3. Bound the audio cache.
4. Media Session API integration (lock-screen / hardware play-pause controls) — natural next feature for a listening app.
5. Deploy to GitHub Pages.
