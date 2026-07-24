# Architecture

Everything lives in `index.html`: `<style>` (design system), `<body>` (static shell), and one `<script type="module">` using top-level await. The module is organized in banner-commented sections; treat those banners as the file's table of contents.

## Module map (in file order)

| Section | Responsibility | Key symbols |
|---|---|---|
| IndexedDB helpers | promise wrappers over the `oplay` db | `idbPut/idbGet/idbAll/idbDel`, `tx()` |
| Settings | defaults + persistence in the `kv` store | `settings`, `saveSettings()` |
| Parsing | file/pasted text → `{sections}` normalized structure | `importFile()`, `addDoc()`, `newId()`, `parsePlain/Markdown/Pdf/Epub`, `mdToSections()`, `chunkSentences()`, `blocksFromDom()` |
| Rendering | library sidebar + reader page | `renderLibrary()`, `openDoc()`, `showHero()`, `removeDoc()` |
| TTS engine | kokoro-js in a module worker (Blob URL), RPC, engine resolution, voices, model-cache manager | `WORKER_SRC`, `rpc()`, `engineLoad()`, `engineGenerate()`, `workerRestart()`, `ensureModel()`, `resolvedEngine()`, `populateVoices()`, `modelStatus()`, `modelCacheList()`, `modelCacheDelete()`, `clearModelCache()`, `pruneOtherModels()`, `DTYPE_FILE` |
| Player | sentence queue, streaming buffer, stream index, playback, position | `player`, `playFrom()`, `loop()`, `preRoll()`, `synth()`, `splitForSynth()`, `prefetch()`, `maintainBuffer()`, `stream`/`noteGeneration()`/`mobileAutoTarget()`, `calibrateBuffer()`, `bufferTarget()`, `evictCache()`, `togglePlay()`, `step()`, `markActive()`, `savePosition()` |
| Media Session | OS lock-screen/hardware-key mirror of the transport (decisions #020) | `mediaSession`, `msUpdateMeta()`, `msArtwork()` |
| UI wiring | transport, settings drawer, keyboard, drag-drop, file input | event listeners only — no logic beyond dispatch |
| Init | restore settings/library, open most recent doc | bottom of the module |

## Runtime state

```js
state = {
  docs: [...],   // full library, sorted by lastOpenedAt desc (docs are small: text only)
  doc:  {...},   // currently open document (same object as its entry in docs)
  flat: [{text, el}, ...],  // the open doc flattened to sentence chunks; index === position
}
player = { epoch, playing, paused, curr, source }
cache  = Map(sentenceIndex -> AudioBuffer, "pending:i" -> true)   // see decisions #005
```

`state.flat` is the load-bearing structure: its **index** is simultaneously the DOM highlight target (`el`), the playback queue position, the cache key, and the persisted reading position. Any change to chunking therefore invalidates saved positions (see [data-model.md](data-model.md)).

## Data flow

```
file → importFile() → {sections[][]} → idbPut(docs) → openDoc()
                                                        │ builds DOM spans + state.flat
tap sentence ─────────────► playFrom(i) ──► ensureModel()
        keyboard/transport ──┘                │
                                              ▼
                              loop(epoch):  markActive(i) → savePosition(i)
                                            buf = cache ∥ synth(text)   ← genChain serializes ONNX
                                            prefetch(i+1), prefetch(i+2)
                                            await playBuffer(buf)       ← Web Audio
                                            curr++
```

## Concurrency model (read before touching the player)

Two primitives keep the async code safe; both are essential:

1. **`player.epoch`** — a monotonically increasing integer. Every seek/stop bumps it; `loop()` and `playFrom()` re-check `ep === player.epoch` after **every** `await`. A stale loop silently returns. If you add any new `await` inside the playback path, add the epoch check after it.
2. **The worker pool** (decisions #012/#018) — inference runs in 1–2 dedicated workers; each worker's ONNX session is single-flight by construction, `maintainBuffer()` caps pending prefetches at `poolSize()`, and every result is keyed by sentence index so completion order is irrelevant. The main thread only awaits RPC promises, so the UI stays live during synthesis. (The old `genChain` serializer is gone.)

Pause is a third, orthogonal mechanism: `AudioContext.suspend()` freezes output without touching epoch or the chain (decisions #004).

## DOM structure of the reader

`openDoc()` builds one `<p>` per paragraph containing one `<span class="s" data-i="N">` per sentence, all appended via a `DocumentFragment`. A **single delegated click listener** on `#page` maps `.s` clicks to `playFrom(+dataset.i)` — never attach per-span listeners (books produce 10⁴–10⁵ spans). Section labels (`.section-label`) come from EPUB chapter headings / PDF page numbers.

The active sentence gets `.s.active` (brass wash, `box-decoration-break: clone` for multi-line highlights). `#rail i` height mirrors overall progress.

## UI surfaces

- **Sidebar** `#sidebar`: brand, library cards (`renderLibrary()`), model status chip (`#model-chip`) with download progress. Becomes an off-canvas drawer ≤ 880 px; `openSidebar(bool)` toggles it together with `#scrim`, and it closes via the ✕ button (`#btn-close-sidebar`, drawer-only), a scrim tap, or opening a document.
- **Topbar**: doc title + settings gear.
- **Reader** `#reader`: hero empty-state or `#page`; bottom padding clears the transport.
- **Transport** `#transport`: prev / play-pause / next, mono sentence counter, quick voice + speed. `.busy` pulses the play button while synthesis is blocking playback.
- **Settings drawer** `#settings` + `#scrim`: voice, speed (mirrored with transport controls via `setVoice()/setSpeed()`), backend/precision selects, "Load model now", the Model storage group (cache + keep-all toggles, `#model-list` rows with ✕ rendered by `renderModelList()`, "Clear all downloaded models"), the Streaming group ("Audio buffer" slider `#buffer-ahead` + auto reset + `#duration-note` estimated-total/remaining line + live `#buffer-live` readout, synced by `syncBufferUI()/syncBufferLive()/syncDuration()`), auto-scroll toggle, shortcut list. Opening the drawer refreshes the model list.
- **Paste modal** `#paste-modal` + `#scrim`: centered dialog (title input + Markdown textarea + "Add to library"), opened via the sidebar "Paste" button (`#btn-paste`, closes the drawer first) or the hero "paste Markdown" link (`#hero-paste`); `openPaste(bool)` mirrors the drawer open/close pattern and a scrim tap closes it.
- **Global**: `#toast`, full-window `#dropzone`, hidden `#file-input`.

## CSS system

All tokens in `:root` (palette, four font stacks, `--transport-h`). Notables: `prefers-reduced-motion` kills all transitions/smooth-scroll globally; focus is `:focus-visible` brass outline; responsive breakpoint is a single `@media (max-width: 880px)` block. See decisions #007 for the design rationale — derive any new UI from the existing tokens.
