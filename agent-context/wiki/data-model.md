# Data model

All persistence is IndexedDB, database **`oplay`**, version **1**, two object stores. There is no server and no localStorage usage.

## Store: `docs` (keyPath `id`)

One record per imported document:

```js
{
  id: "uuid",                    // crypto.randomUUID() at import
  title: "…",                    // metadata title (EPUB dc:title / PDF info.Title) or filename sans extension; capped 200 chars
  type: "EPUB" | "PDF" | "MD" | "TXT",
  sections: [                    // the ENTIRE parsed content — original file is not kept (decisions #003)
    {
      label: "Chapter One" | "Page 12" | null,   // null → no section header rendered
      paras: [                   // paragraphs…
        ["Sentence one.", "Sentence two."],      // …as arrays of sentence chunks
      ],
    },
  ],
  total: 1234,                   // total sentence count (denormalized for library progress %)
  position: 87,                  // FLAT sentence index across all sections/paras — the reading cursor
  addedAt: 1753…,                // Date.now() at import
  lastOpenedAt: 1753…,           // bumped on open and (debounced) during playback; library sort key
}
```

### The `position` invariant

`position` is an index into the flattened chunk sequence (`state.flat`), which is produced by iterating `sections → paras → chunks` in order. It is only meaningful **for the stored `sections` that produced it**. Because parsed content is persisted (not re-parsed on open), positions survive app updates — but if you ever migrate/re-import documents through a changed `chunkSentences()`, existing positions shift. Clamp on open already exists (`Math.min(doc.position, flat.length-1)`).

### Write paths

- `importFile()` — full record put on import.
- `savePosition(i)` — sets `position` + `lastOpenedAt`, then a **500 ms debounced** `idbPut` (also refreshes the library render). Called on every sentence advance, tap, and arrow-step.
- `openDoc()` — bumps `lastOpenedAt` immediately.
- `removeDoc()` — `confirm()`-gated delete.

## Store: `kv` (out-of-line keys)

Single key **`"settings"`**:

```js
{
  voice: "af_heart",        // kokoro voice id; validated against the loaded model's voice list
  speed: 1,                 // 0.5–2, step 0.05
  device: "auto" | "webgpu" | "wasm",
  dtype:  "auto" | "fp32" | "fp16" | "q8" | "q4",
  autoscroll: true,
  bufferAhead: 0,           // manual buffer override in seconds (slider), max 120. 0 = auto:
                            // mobile derives the target from the stream index (decisions #017/#018),
                            // desktop defaults to 8 s and the stall calibrator (#013) may write here.
  modelCache: true,         // persist model downloads in the oplay-model-cache db (decisions #014/#015)
  keepAllModels: false,     // keep every precision variant vs prune to the one in use (#015)
  parallel: IS_MOBILE,      // two-engine worker pool: ~2× synthesis speed, ~2× memory (#018)
}
```

## The `oplay-model-cache` database (separate db, decisions #014/#015)

Version 2, written by the TTS worker's fetch wrap, managed from the page (same origin, shared):

| store | key | value |
|---|---|---|
| `files` | Hugging Face resolve URL | response body as **ArrayBuffer** (WebKit can't store Blobs from a worker) |
| `meta`  | same URL | `byteLength` — lets the settings-drawer list show sizes without loading bodies |

Kept separate from the `oplay` db so clearing models never risks documents, and because the worker holding a connection must not block the main db's version upgrades.

Defaults live in `DEFAULTS`; load is `Object.assign({}, DEFAULTS, stored)`, so adding a new setting only requires a new default. `"auto"` resolution happens at model-load time in `resolvedEngine()` (see [tts-pipeline.md](tts-pipeline.md)) and is **not** written back — the stored value stays `"auto"`.

## Not persisted (by design)

- Audio buffers (the sentence cache is session-only, see decisions #005)
- The model itself — transformers.js caches weights in the browser's Cache API, outside our schema
- Original file bytes (decisions #003; the doc record is the source of truth)

## Migration notes

`docs` records are schemaless beyond the keyPath, so additive fields (e.g., a future `blob` of the original file, or `voiceOverride` per doc) need no version bump. Reserve `indexedDB.open("oplay", 2)` + `onupgradeneeded` for structural changes (new stores/indexes).
