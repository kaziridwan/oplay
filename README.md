# Oplay

Oplay is a **browser-only listening reader**: the user adds a TXT / Markdown / EPUB / PDF file, taps any sentence, and the document is read aloud by the Kokoro-82M TTS model running entirely on-device (WebGPU or WASM via `kokoro-js`). No server, no accounts, no data leaves the tab. The app remembers a per-document reading position and keeps a library of imported documents in IndexedDB.
