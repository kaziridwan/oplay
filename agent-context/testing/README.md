# Scripted browser tests

Playwright harness used for the 2026-07-24 desktop smoke test (all pass, zero app bugs). Not part of the app — the app stays a single `index.html` with no build. Run these from any scratch directory with `playwright` installed (`npm i playwright@1.56.1` matched the browser builds cached on the dev machine; any version works if you let it download browsers).

## Setup

```bash
cd <repo root> && python3 -m http.server 8377   # serve the app
cd <scratch> && npm i playwright@1.56.1
cp -r <repo>/agent-context/testing/{smoke.js,fallback.js,samples} .
node smoke.js      # main suite
node fallback.js   # webgpu→wasm fallback suite
```

Both scripts expect the app at `http://localhost:8377/` and `samples/` next to them, and download the model on first run (fp32 ~326 MB + q8 ~86 MB for smoke.js; q8 only for fallback.js).

## smoke.js — main desktop suite (real Chrome, WebGPU)

Launches installed Chrome (`channel:'chrome'`) new-headless with `--enable-gpu --use-angle=metal`, which exposes a real Metal WebGPU adapter. Covers: initial engine label → file-picker import of all four formats (EPUB with an OPF-relative nested chapter path; two-page PDF) → tap-to-play on webgpu·fp32 → audio verified non-silent by an `AnalyserNode` tap patched onto every `connect(destination)` → voice + speed change mid-listen → pause/resume → engine switch to wasm·q8 with audio re-verified → reload persistence (doc, position, library) → Media Session metadata + playbackState.

Uses a persistent profile dir (`chrome-profile/`) — `rm -rf` it for a truly cold run; keep it to reuse the IDB model cache. **Chrome serves `index.html` from disk cache across runs** — after editing the app, either delete the profile or add a `?bust=` query, or you will test stale code.

## fallback.js — webgpu→wasm fallback suite (headless shell)

Playwright's bundled headless shell has `navigator.gpu` but **no adapter** — exactly the trap where `resolvedEngine()` picks webgpu and engine init fails. Asserts the "WebGPU init failed — falling back to WASM." toast, landing on wasm·q8, and non-silent audio. Fresh profile every run.

## samples/

`sample.txt`, `sample.md`, `sample.epub` (EPUB 3, chapter 2 deliberately in a nested `OEBPS/text/` dir to exercise OPF-relative path resolution), `sample.pdf` (two pages, hand-built by `makepdf.js` with computed xref offsets).

## Prior art

The mobile-side harness (WebKit iPhone profile, insecure LAN origin, WASM-heap probes) from the 2026-07-23 sessions was not preserved; its findings live in decisions #011–#019.
