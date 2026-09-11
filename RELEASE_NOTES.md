# Singularity Player 2.0.4 (Flagship Release)

## Downloads

- `Singularity Player Setup 2.0.4.exe` (Windows Installer - Recommended)
- `Singularity Player 2.0.4.exe` (Portable Standalone Executable)

## Overview

Version 2.0.4 delivers major audiophile audio engine upgrades, comprehensive resource and CPU/GPU optimizations, full playlist and discography shuffle playback, a luxury studio-grade boot experience, robust background process management, and strict security hardening across client and server runtimes.

---

## Detailed Changes

### 1. Playlist, Discography & Library Shuffle Engine
- **Dedicated Playlist Shuffle**: Added an instant Shuffle button beside Play All in playlist views, discography pages, and library favorites.
- **Unbiased Randomization**: Implemented the Fisher-Yates shuffle algorithm to guarantee uniform distribution without track clustering or bias.
- **Instant Playback Handoff**: Starts playback of the first shuffled track with zero latency while automatically loading the remaining shuffled queue.
- **Typographic UI Polish**: Replaced emoji glyphs on playlist privacy toggles and filters with clean, high-contrast typographic indicators.

### 2. Audiophile Bit-Perfect Sound Quality & Dynamics
- **Native DAC Sample Rate Output**: Removed forced 48 kHz sample-rate locks in the Web Audio context; enabled playback latency hints so Windows WASAPI and external DAC drivers stream at the hardware's native sample rate (44.1 kHz, 96 kHz, 192 kHz) without software resampling distortion.
- **Transparent Brickwall Safety Limiter**: Upgraded the dynamics compressor into a studio-grade brickwall limiter (-0.2 dBFS threshold, 0.0 knee, 20.0 ratio, 1ms attack, 100ms release). Preserves 100% natural dynamic range and punchy transients below -0.2 dBFS while preventing inter-sample digital clipping.
- **Click & Pop Elimination**: Integrated 25ms to 40ms linear gain micro-ramps on seek, pause, resume, and track change to eliminate zero-crossing DC/AC pops.
- **Real-Time Fidelity Badges**: Player bar now indicates exact stream formats including Hi-Res FLAC, WAV, Opus 160 kbps HQ, Spatial HRTF DSP, and active room reverb convolution modes.

### 3. Resource & CPU/GPU Optimization
- **Visualizer Idle Halting**: Cancelled continuous 60fps canvas drawing loops when playback is paused, eliminating idle GPU load.
- **Telemetry Loop Throttling**: Singularity engine telemetry automatically sleeps on a 250ms interval when audio is stopped or the window is hidden, reducing engine CPU consumption to near 0%.
- **Electron Background Throttling**: Enabled Chromium background throttling in browser window web preferences to allow the GPU rasterizer and DOM timers to enter low-power sleep when minimized or running in the tray.

### 4. Luxury Obsidian Studio Boot Experience
- **Eliminated Heavy Filters**: Removed the 4-octave SVG fractal noise overlay that previously strained GPU rasterizers during cold boot.
- **Studio Monogram Aesthetic**: Velvet obsidian glass card with micro-fine borders, geometric acoustic resonance monogram with subtle orbital breathing, and clean Swiss typography.
- **Snappy Launch Timing**: Reduced artificial startup splash delay from 6.2s to 2.2s for an immediate, responsive application launch.
- **Real-Time Telemetry Dispatcher**: Live monospace status indicators display DAC pipeline calibration and audio engine initialization.

### 5. Process Management & Background Tray Integration
- **Windows User Model ID Consolidation**: Registered `com.singularity.musicplayer` so taskbar and Windows Task Manager group all helper processes under one unified application entry.
- **Spare Renderer Pruning**: Disabled redundant utility processes and query helpers to lower baseline RAM footprint.
- **Tray Icon Reliability**: Unpacked icon asset distribution in `asarUnpack` with an in-memory buffer fallback to ensure tray icon rendering across all Windows environments.
- **Background Playback & Tray Minimization**: Closing the main window minimizes to the system tray with a native desktop balloon notification while preserving seamless audio playback.
- **Child Process Cleanup**: Added SIGINT/SIGTERM handlers and process pool teardown hooks to prevent orphan background worker processes upon exit.

### 6. Auto-Updater & Downgrade Prevention
- **Strict SemVer Comparison**: Remote releases with versions equal to or lower than the current version are treated as up to date, eliminating false update banners.
- **Blocked Downgrade Prompts**: Prevented older GitHub releases from triggering downgrade popups in the TopBar and Settings Update Manager.
- **Streaming Fetch Updates**: Rebuilt the update download pipeline with redirect-aware streaming fetch and live percentage tracking.
- **Endpoint Validation**: Restricted update downloads strictly to official GitHub release endpoints.

### 7. Audio Download Engine
- **yt-dlp Path Resolution**: Added dynamic binary path resolution and initialization awaiting for `yt-dlp.exe` to guarantee reliable stream extraction on Windows.
- **Download Queue SSE Reliability**: Enhanced server-sent event propagation to report accurate download status and errors to client download queue cards.

### 8. Security Hardening & Sandboxing
- **Web Security**: Re-enabled Electron `webSecurity` Same-Origin Policy enforcement in the desktop runtime.
- **SVG Injection Mitigation**: Added XML entity escaping and tag sanitization to procedural SVG cover art generation.
- **CORS Hardening**: Restricted server CORS origin reflection strictly to local client hosts and desktop schemes.
- **Path Traversal Prevention**: Hardened local media streaming and directory scanning routes against directory crawling.
- **Strict MIME & Extension Checks**: Enforced rigorous file extension and MIME type validation on audio upload routes.
- **Isolated Node VM Sandbox**: Isolated cipher deobfuscation within a sandboxed Node.js virtual machine context with execution timeouts and null global guards.
- **Library Synchronization Backups**: Added automated backup copy creation before library database synchronization file overwrites.

