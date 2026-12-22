<p align="center">
  <img src="https://img.shields.io/badge/Release-v3.0.0-fa2d55?style=for-the-badge&logo=apple-music&logoColor=white" alt="Release v3.0.0" />
  <img src="https://img.shields.io/badge/Desktop-Windows%20x64-0078D6?style=for-the-badge&logo=windows&logoColor=white" alt="Windows x64" />
  <img src="https://img.shields.io/badge/Audio-Opus%20%2F%20AAC%20%2B%20AutoEQ-10b981?style=for-the-badge" alt="Audio Engine" />
  <img src="https://img.shields.io/badge/UI-Obsidian%20%26%20Light%20Mode-0a0b0f?style=for-the-badge" alt="UI Theme" />
  <img src="https://img.shields.io/badge/License-MIT-64748b?style=for-the-badge" alt="MIT License" />
</p>

<h1 align="center">Singularity Player 3.0</h1>

<p align="center">
  <strong>Self-hosted music streaming, local library, and desktop player built for sound quality, fluid synced lyrics, and speed.</strong>
</p>

---

## Downloads (Windows x64)

Download prebuilt binaries from **[GitHub Releases](https://github.com/takedaa83/Singularity-Player/releases/tag/v3.0.0)**:

| Package | Filename | Description |
| :--- | :--- | :--- |
| **Windows Installer** | `Singularity Player Setup 3.0.0.exe` | Standard NSIS setup with Desktop & Start Menu shortcuts. |
| **Portable Executable** | `Singularity Player 3.0.0.exe` | Standalone executable — double-click and run from anywhere. |

---

## What's New in 3.0.0

### Audio Quality & DSP
- **Perceptual codec selection**: Shared audio scorer (`server/src/utils/audioFormat.ts`) prioritizes original/default tracks over auto-dubbed streams, stops discarding Opus/WebM formats, weights Opus/Vorbis accurately against AAC-LC, prefers `averageBitrate` and `48 kHz`, and targets `200+ kbps` Opus/AAC first via `yt-dlp`.
- **No double-lossy transcoding**: Fallback Cobalt relay requests `audioFormat: 'best'` instead of transcoding to MP3, and Piped fallbacks rank streams perceptually.
- **Exact RBJ preamp headroom & click-free ramps**: Evaluates cascaded 10-band EQ magnitude across 48 log-spaced frequencies (`20 Hz – 20 kHz`) against target gains — `0.0 dB` attenuation when flat, exact peak protection when boosted. Uses `setTargetAtTime` ramps across volume, EQ, and preamp to eliminate clicks and zipper noise.
- **AutoEQ headphone profiles & A/B bypass**: Built-in calibration curves (Sony WH-1000XM5/XM4, AirPods Pro 2, Sennheiser HD 600/650, ATH-M50x, DT 770 Pro, Bose QC45, Moondrop Chu II), custom saved presets, and one-click A/B flat bypass.
- **Transparent true-peak safety limiter**: Tuned to `-1.0 dBFS`, `2.0` knee, `3 ms` attack, `120 ms` release to absorb Opus/AAC inter-sample peaks without bass distortion.
- **Spatial audio fixes**: Places the HRTF stage in front of the listener (`-Z`), eliminates the `-6 dB` toggle drop (`refDistance = 2`, `rolloffFactor = 0`), and uses a frequency-damped impulse response with `14 ms` pre-delay and RMS normalization.
- **Live Signal Path inspector**: Click the quality badge in the player bar to view real `X-Audio-*` headers (`codec`, `bitrate`, `sampleRate`, cache `HIT/MISS`), output `AudioContext` sample rate, EQ preamp headroom, and limiter ceiling.
- **A-B Section Loop**: Loop any segment seamlessly with visual bracket markers directly on the seek bar.

### Synced Lyrics & Sharing
- **Fixed multi-provider pipeline**: Rejects dummy/decoy Musixmatch tokens, validates track matches across providers, updates Apple JWT extraction and Better Lyrics host (`lyrics-api.boidu.dev`), reads Paxsenix `ttmlContent`, and subtracts positive `iTunesMetadata leadingSilence` offsets.
- **English / Latin-script prioritization**: Scores English and Latin-script lyrics higher so romanized/English versions surface first when available.
- **Fluid character-by-character animation**: `Intl.Segmenter` grapheme splitting, continuous phase-locked clock, `smootherstep` S-curve overlapping ribbon wave, exponential frame-rate-independent damping, lag compensation, and per-track `− 0.0s +` timing calibration in fullscreen lyrics.
- **Shareable Lyric Quote Cards**: Select 1–4 lines in fullscreen or side-panel lyrics to render and export/copy `1080×1350` PNG cards (`Obsidian`, `Ambient`, `Paper` themes).

### Desktop, Web & UX Polish
- **Redesigned quiet obsidian launch splash**: Minimal concentric acoustic aperture mark drawn with `stroke-dashoffset`, subtle drifting warm-rose/cool-silver washes, anti-banding film grain, honest status lines, silky blur/scale exit, and `prefers-reduced-motion` support — unified across both desktop (`electron/splash.html`) and web (`client/index.html`).
- **Live Cross-Search Command Palette (`Ctrl+K` / `⌘K`)**: Instant search across local library tracks, playlists, artists, routes, audio FX, and online search fallback.
- **Dedicated `/search` Discover Hub**: Fixed the mobile Search tab redirect bug so empty `/search` opens Discover & trending mixes directly.
- **Global Drag-and-Drop Import**: Drop audio files (`.mp3`, `.flac`, `.wav`, `.m4a`, `.ogg`, `.opus`, `.aac`, `.webm`) or playlists (`.m3u`, `.m3u8`, `.pls`) anywhere in the window.
- **Dynamic tab title & playing favicon**: Displays `♪ Title — Artist · Singularity` and a subtle active playback dot on the tab icon while playing.
- **Theme, nav & bug fixes**: Fixed Light Mode across `TopBar`, `Sidebar`, `PlayerBar`, and `MobileNav`; added `Insights` to the sidebar; fixed backup restore toggling off existing favorites; made `TopBar` download badge and `Ctrl K` pill interactive; shortened route transitions from `~820ms` to snappy `~180ms`; added PWA shortcuts, Open Graph tags, and SW update prompts.

### Security & Performance Hardening
- Completed full audit across 148 files, removing 19 dead/duplicate modules and fixing runtime TypeScript & MUI v9 issues.
- Preserved strict Electron isolation (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`), navigation guards, and safe proxy host/IP validation.

---

## Keyboard Shortcuts

Press **`?`** anywhere in the app to open the shortcuts overlay.

| Key | Action |
| :--- | :--- |
| `Space` | Play / Pause |
| `←` / `→` (`Shift` for 10s) | Seek ±5s / ±10s |
| `Home` / `End` | Jump to start / end |
| `↑` / `↓` | Volume ±5% |
| `N` / `P` | Next / Previous track |
| `M` | Toggle mute |
| `S` / `R` | Toggle shuffle / Cycle repeat |
| `L` / `Q` / `E` | Toggle Lyrics / Queue / Equalizer |
| `F` | Favorite current track |
| `Ctrl+K` / `⌘K` / `/` | Open Command Palette |
| `Esc` | Close active drawer or modal |

---

## Local Development & Building

**Prerequisites**: Node.js `>= 18.0.0`, Git.

```bash
git clone https://github.com/takedaa83/Singularity-Player.git
cd Singularity-Player
npm install

# Run web dev server (client :5173 + server :8000)
npm run dev

# Run Electron desktop app in dev mode
npm run dev:desktop

# Typecheck & build production bundles
npx --workspace=server tsc --noEmit
npm run typecheck --workspace=client
npm run build

# Package Windows NSIS installer + portable executable (outputs to dist-electron/)
npm run dist:win
```

Run the production self-hosted server directly after building:

```bash
npm start
```

---

## Tech Stack

- **Frontend**: React 19, TypeScript, Vite 8, Tailwind CSS v4, MUI, Framer Motion, Zustand, IndexedDB (`idb`), Web Audio API
- **Backend**: Node.js, Express, esbuild, InnerTube + `yt-dlp` fallback, multi-provider lyrics service, disk stream cache
- **Desktop**: Electron 43, `electron-builder` (NSIS + Portable x64), Discord RPC, System Tray, global media keys

---

## License

MIT — Copyright © 2026 takedaa83.
