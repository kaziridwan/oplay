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

- `index.html` at the bundle root is a complete, reviewed implementation of the brief (markup, full CSS design system, one ES module), plus a paste-Markdown intake path. **Deployed and live at https://kaziridwan.github.io/oplay/** (GitHub Pages, `main` branch of `kaziridwan/oplay`).
- **Desktop smoke test passed (2026-07-24, real Chrome new-headless with a Metal WebGPU adapter):** file-picker import of all four formats (including an EPUB with an OPF-relative nested chapter path and a two-page PDF), tap-to-play on webgpu·fp32 with analyser-verified audio, voice + speed changes mid-listen, pause/resume, engine switch to wasm·q8 with audio re-verified, reload persistence (doc, position, library), Media Session state/metadata, and playback continuing while the tab is backgrounded. The webgpu→wasm **fallback path** (gpu present, no adapter) is separately verified: fallback toast fires and playback lands on wasm·q8. Zero app bugs surfaced.
- **Verified end-to-end in a real mobile browser engine (2026-07-23):** Playwright's WebKit 26 with an iPhone touch profile, over an insecure LAN origin (matching how a phone reaches the dev server). Paste-import → tap-to-play → actual non-silent audio at the destination (analyser-verified) → sentence advance → position persists across reload. The phonemizer path is also verified in Chromium (Pixel profile). Not yet run: physical devices.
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

- **Physical-device behavior:** the scripted WebKit/Chromium passes cover the engines, but mute-switch routing (`navigator.audioSession`), lock-screen rendering of the Media Session controls, screen-off survival through a buffering gap (#019), parallel-synthesis memory on older phones (#018), and real inference speed on phone silicon still need a hands-on iPhone/Android check.
- **PDF paragraphing:** each page is currently one paragraph blob; real paragraph detection (line-gap heuristics) would read better.

## Next steps

1. Physical-phone verification pass (see the plan).
2. Deferred nice-to-haves (don't start unprompted): PDF paragraph heuristics, EPUB TOC chapter navigation, per-document voice override, offline PWA shell, audio export.
