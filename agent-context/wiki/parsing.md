# Parsing

Every input format is normalized at import time into the same structure — `sections[] → paras[] → sentence chunks[]` — which is what gets rendered, played, and persisted ([data-model.md](data-model.md)). Parsers run once per file; there is no re-parse on open (decisions #003).

## Sentence chunking (`chunkSentences`)

The shared last stage for all formats. Per paragraph:

1. Whitespace-collapse, then split on terminal punctuation (`.!?…` + trailing quotes/brackets) via regex match.
2. **Merge** fragments when the previous chunk < 25 chars or the current < 12 — absorbs abbreviation splits ("Mr." / initials) and orphan fragments that voice badly.
3. **Split** anything > 320 chars at the last `", "` (fallback: last space) before char 300 — keeps generation latency per chunk bounded.

Chunk boundaries are load-bearing (they key the cache, highlight, and saved positions) — see the invariant note in [data-model.md](data-model.md) before "improving" this function.

## Per-format pipelines

### Plain text (`parsePlain`)
Split on blank lines → one unlabeled section. Nothing subtle.

### Markdown (`parseMarkdown` / `mdToSections`)
`marked.parse()` (v12, sync) → `DOMParser` → `blocksFromDom()`. Formatting is deliberately discarded — this is a listening app; headings/list items become ordinary paragraphs of speech. The string-level pipeline lives in `mdToSections(text)` so the paste-Markdown path (below) shares it; `parseMarkdown(file)` is just `file.text()` → `mdToSections`.

### PDF (`parsePdf`)
pdf.js is dynamically imported; **the worker URL is pinned to the same 4.4.168 version as the main module — keep them in lockstep or pdf.js throws.** Per page:
- Concatenate `textContent.items`, inserting `\n` on `item.hasEOL`, space otherwise.
- Stitch hyphenated line-breaks: `/-\n(?=[a-z])/` → "".
- Collapse whitespace → **one paragraph blob per page**, sectioned as "Page N".
- Title from `getMetadata().info.Title` when present.

*Known limits:* no real paragraph detection (line-gap heuristics would help — outline "open questions"); no OCR, so scanned PDFs yield nothing; headers/footers/page numbers are read aloud since nothing filters them.

### EPUB (`parseEpub`)
JSZip + `DOMParser`, no epub.js dependency:
1. `META-INF/container.xml` → OPF path (namespace-tolerant via `getElementsByTagName("dc:title")` for metadata).
2. OPF manifest (id → href/type) + spine order, filtered to `html|xml` media types.
3. Per spine item: parse as `text/html`, strip `script/style/nav`, section label from first `h1/h2` (fallback `<title>`), blocks via `blocksFromDom()`.
4. Hrefs are resolved relative to the OPF directory and `decodeURIComponent`-ed; a raw-href fallback lookup handles zips with odd path encoding.

*Known limits:* no TOC (`toc.ncx` / nav doc) — chapter jump UI would need it; footnote/aside content is read inline; images/tables are skipped entirely (fine for TTS).

## Block extraction (`blocksFromDom`)

Selects `p, h1–h6, li, blockquote, figcaption, dd, dt, pre`, then filters to **top-most** matches (drops any node contained by another match) to avoid double-reading nested structures (`li > p`). O(n²) in matched nodes — fine at chapter scale; revisit only if a pathological document proves slow.

## Import flow (`importFile` → `addDoc`)

`importFile` is extension-dispatched (`epub`/`pdf`/`md|markdown`/everything-else→plain) and delegates doc creation to `addDoc({title, type, sections})`, the single sink for all intake paths: it computes the sentence total (empty → throw "no readable text found"), builds the record with `newId()`, persists, prepends to the library, auto-opens, and toasts the count.

**`newId()`** wraps `crypto.randomUUID` with a `crypto.getRandomValues` fallback because `randomUUID` only exists in secure contexts — a phone loading the dev server over plain http (`http://192.168.x.x`) has no secure context, and import used to throw there (decisions #010).

Intake paths:
- **File picker** (sidebar "+ Add file" + hero button) and full-window **drag-drop** with a depth counter so child `dragleave`s don't flicker the overlay.
- **Paste Markdown** (`#paste-modal`, opened from the sidebar "Paste" button or the hero "paste Markdown" link): textarea + optional title → `mdToSections()` → `addDoc` with `type:"MD"`. When the title is blank, `guessPasteTitle()` takes the first ATX heading, else the first non-empty line, stripped of Markdown punctuation and clipped to 80 chars.
