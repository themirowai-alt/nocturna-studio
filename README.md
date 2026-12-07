# Nocturna Studio

A local DAW for urban music (dark reggaeton, futuristic perreo) with its **own C++ synthesis engine**. It generates an original beat, lets you edit it like FL Studio and exports a 24-bit WAV. No loops, no third-party samples.

![Nocturna Studio](docs/screenshot.png)

## Architecture

```
Web UI (app/ui)  ──local HTTP──▶  Node server (app/server.js)
                                   │  beat generator → editable JSON project
                                   ▼
                        C++ engine (engine/src) → WAV 24-bit / 48 kHz + measurements
```

- **Engine**: synthesised kick, snare, rim, hats, an 808 with saturation and glide, a polyBLEP anti-aliased saw pad, an SVF pluck and an FM bell. Kick-triggered sidechain, Freeverb-style reverb, ping-pong delay and a look-ahead limiter at -1 dBFS.
- **Generator**: algorithmic and deterministic (seeded). Dembow rhythm, minor progressions, an 808 following the root and a varying hook across Intro, Verse, Pre, Chorus and Outro.
- **Editor**: Channel Rack, Piano Roll, Playlist with automation lanes, and a mixer with EQ, compressor, saturation, filters and sends. Undo and redo throughout.
- **AI-ready**: the assistant will emit validated, undoable commands (`set_bpm`, `replace_pattern`…) instead of touching the audio directly.
- **Tested on the audio**: tests measure EQ, exact fader dB, compression and automation in the rendered WAV.

## Run

```bash
./start.sh   # g++ (C++17) + Node 18+ → http://127.0.0.1:5230
npm test
```

Spanish docs and roadmap: [README.es.md](README.es.md)
