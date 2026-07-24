# Oplay

Oplay is a **browser-only listening reader**: the user adds a TXT / Markdown / EPUB / PDF file, taps any sentence, and the document is read aloud by the Kokoro-82M TTS model running entirely on-device (WebGPU or WASM via `kokoro-js`). No server, no accounts, no data leaves the tab. The app remembers a per-document reading position and keeps a library of imported documents in IndexedDB.

The name "Oplay" (a play on "play" and various language prefixes) was finalized after the initial prototype — see [decisions.md #008](agent-context/wiki/decisions.md).

## Status

**Working v1, feature-complete, verified by scripted browser tests, live at https://kaziridwan.github.io/oplay/.** The entire app is one file, `index.html` (~1600 lines). The desktop smoke suite (all four format imports, WebGPU fp32 playback with audio verification, engine switch, persistence, Media Session) and the webgpu→wasm fallback suite both pass — see `agent-context/testing/README.md`. Mobile engine behavior is verified in scripted WebKit; a physical-phone pass is the remaining task — see `agent-context/plans/claude-code-handoff.md`.

## Tech stack

- Vanilla ES modules in a single `index.html` — no framework, no bundler, no build step
- **TTS:** [`kokoro-js`](https://www.npmjs.com/package/kokoro-js) 1.2.1 (jsdelivr `+esm`) → `onnx-community/Kokoro-82M-v1.0-ONNX`, WebGPU or WASM
- **Audio:** Web Audio API (`AudioBufferSource` chain, `suspend()`/`resume()` for pause)
- **Parsing:** pdf.js 4.4.168 (cdnjs, dynamic import), JSZip 3.10.1 + `DOMParser` for EPUB, marked 12 for Markdown
- **Storage:** IndexedDB (`oplay` db: `docs` + `kv` stores)
- **Fonts:** Instrument Serif (display), Literata (reading), Archivo (UI), Spline Sans Mono (counters) via Google Fonts

## Running it

No build. Serve statically and open in a Chromium-based browser (WebGPU) or any modern browser (WASM fallback):

```bash
npx serve .        # or: python3 -m http.server
```

`file://` mostly works in Chrome but a local HTTP server is the supported path. No COOP/COEP headers required. The model (~80 MB q8 / ~326 MB fp32) downloads on first play and persists: Cache API on secure origins, an IndexedDB fallback (`oplay-model-cache`) on insecure ones like `http://<LAN-IP>` phone testing (see [decisions.md #014](agent-context/wiki/decisions.md)).

## Layout

```
index.html                          # the entire application (markup + CSS + JS module)
CLAUDE.md                           # you are here
agent-context/
├── outline.md                      # project map: goals, scope, state, next steps
├── plans/claude-code-handoff.md    # live plan — read this first
├── testing/                        # Playwright smoke/fallback suites + sample files (see its README)
└── wiki/
    ├── index.md                    # wiki home
    ├── decisions.md                # ADR-style decision log
    ├── architecture.md             # module map + data flow inside index.html
    ├── data-model.md               # IndexedDB schema, document/settings shapes
    ├── tts-pipeline.md             # engine loading, synthesis queue, playback semantics
    └── parsing.md                  # per-format parsing pipelines and their known limits
```

Inside `index.html`, the JS is organized in banner-commented sections in this order: IndexedDB helpers → settings → parsing → rendering → TTS engine → player → UI wiring → init.

## Conventions

- Keep it **one file** and **zero-build** unless the user explicitly asks to split it (see [decisions.md #001](agent-context/wiki/decisions.md)).
- Plain DOM, `$` = `document.querySelector`. Event delegation for per-sentence handlers (there can be tens of thousands of sentence spans — never attach per-span listeners).
- All persistent state goes through the small `idbPut/idbGet/idbAll/idbDel` helpers; settings changes call `saveSettings()`.
- CSS design tokens live in `:root`; derive all colors/type from them. Palette is ink-blue chrome + parchment text + brass accent; don't introduce new hues casually.
- User-facing copy: sentence case, plain verbs, no filler.

## Where the context lives

- `agent-context/outline.md` — high-level project map
- `agent-context/wiki/index.md` — full documentation wiki
- `agent-context/plans/claude-code-handoff.md` — current plan and next steps

## Documentation discipline (MANDATORY)

This project is documented in `agent-context/wiki/`. Keeping it current is part of every task, not an afterthought.

After completing any task, prompt, or session — before you consider the work done:

1. Update the `agent-context/wiki/` pages affected by your changes (architecture, data model, etc.).
2. If you made a non-trivial decision, append an entry to `agent-context/wiki/decisions.md` (context → decision → rationale → alternatives).
3. If you created a new area of the codebase, add or update its wiki page and link it from `agent-context/wiki/index.md`.
4. Update `agent-context/plans/claude-code-handoff.md` so it reflects the current state and the next steps, letting a fresh session pick up cleanly.

If a change touches code but the wiki wasn't updated to match, the task is not complete.
