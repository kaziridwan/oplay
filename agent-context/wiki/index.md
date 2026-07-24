# Oplay Wiki

Browser-only listening reader: Kokoro-82M TTS over TXT/MD/EPUB/PDF, single `index.html`, everything on-device.

## Pages

- [Decisions](decisions.md) — ADR-style log of every load-bearing technical and design decision.
- [Architecture](architecture.md) — how the single file is organized: modules, state, data flow, DOM structure.
- [Data model](data-model.md) — IndexedDB schema, the document/settings object shapes, position persistence.
- [TTS pipeline](tts-pipeline.md) — model loading, the serialized synthesis queue, prefetch, playback and pause semantics.
- [Parsing](parsing.md) — how each input format becomes sections of sentence chunks, and the known limits of each parser.
- [Testing harness](../testing/README.md) — the Playwright smoke + fallback suites and sample files used for the 2026-07-24 desktop verification.

> Maintenance: update the relevant page after every change, and link any new page here. See the documentation-discipline section in the root `CLAUDE.md`.
