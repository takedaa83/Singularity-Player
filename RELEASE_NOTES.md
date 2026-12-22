# Singularity Player 3.0.0

## Downloads (Windows x64)
- `Singularity Player Setup 3.0.0.exe` — Windows NSIS Installer (recommended)
- `Singularity Player 3.0.0.exe` — Portable standalone executable

## Highlights

### Audio Quality & DSP
- Perceptual audio format scorer (`server/src/utils/audioFormat.ts`): keeps Opus/WebM formats, prioritizes original/default tracks over auto-dubbed tracks, favors `averageBitrate` & `48 kHz`, and prioritizes `200+ kbps` Opus/AAC via `yt-dlp`.
- Eliminated double-lossy transcoding in Cobalt fallback (`audioFormat: 'best'`) and upgraded Piped sorting to be Opus-aware.
- Exact cascaded RBJ 10-band EQ preamp headroom (unity `0.0 dB` when flat, exact overlap peak protection when boosted), smooth `setTargetAtTime` ramps across EQ/volume/preamp, and ReplayGain clamping (`[-12, +6] dB`).
- Upgraded Equalizer with calibrated **AutoEQ headphone profiles**, custom saved presets, one-click **A/B bypass**, and live DSP telemetry footer.
- Transparent true-peak limiter (`-1.0 dBFS`, `2.0` knee, `3 ms` attack, `120 ms` release) and corrected HRTF spatial audio positioning (`-Z` front stage, unity `refDistance`, damped room IR with `14 ms` pre-delay).
- **Live Signal Path Inspector** displaying real `X-Audio-*` stream headers (codec, bitrate, sample rate, cache status), output DAC rate, EQ preamp headroom, and limiter ceiling.
- **A-B Section Loop** with visual loop markers on the seek bar.

### Lyrics & Sharing
- Fixed Musixmatch dummy token handling, track matching, Apple JWT regex, Paxsenix `ttmlContent`, Better Lyrics host, and TTML `leadingSilence` offset normalization.
- Prioritized English / Latin-script lyrics.
- Fluid character-by-character lyric animation with `Intl.Segmenter`, continuous phase-locked clock, overlapping `smootherstep` wave, exponential damping, and per-track `− 0.0s +` calibration.
- **Shareable Lyric Quote Cards** (`1080×1350` PNG export & clipboard copy with `Obsidian`, `Ambient`, `Paper` styles).

### Launch, UI & Web/PWA
- Quiet obsidian launch splash redesign across both Electron desktop and web (`client/index.html`).
- Live cross-search **Command Palette** (`Ctrl+K` / `⌘K`) indexing tracks, playlists, artists, routes, and commands.
- Restored `/search` Discover view (fixes mobile Search tab redirect bug).
- Global drag-and-drop upload for audio files and `.m3u` / `.m3u8` / `.pls` playlists.
- Dynamic browser tab title and playing favicon indicator.
- Light Mode fixes across shell components, `Insights` linked in sidebar, backup restore favorite bug fixed, interactive `TopBar` download/search pills, snappy `180ms` page transitions, expanded keyboard shortcuts (`L`, `Q`, `E`, `F`, `Shift+←/→`, `Home/End`, `?`), updated PWA manifest, Open Graph tags, and SW update toast.
- Removed 19 dead/duplicate files and resolved all server/client TypeScript and build errors.
