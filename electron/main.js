const { app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, dialog, nativeImage, powerSaveBlocker, shell, utilityProcess } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { DiscordRpcClient } = require('./discordRpc');

// Explicit Windows Application User Model ID ensures Windows taskbar and task manager
// group all windows, helper threads, and child processes under one unified application entry.
if (process.platform === 'win32') {
  app.setAppUserModelId('com.singularity.musicplayer');
}

// Optimize background CPU, GPU & memory consumption and avoid extra utility processes
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=512');
app.commandLine.appendSwitch('disable-breakpad');
app.commandLine.appendSwitch('disable-crash-reporter');
app.commandLine.appendSwitch('disable-features', 'SpareRendererForSitePerProcess');
app.commandLine.appendSwitch('disable-gpu-process-for-dx12-info-collection');

// Ensure Single Instance Lock
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  console.log('[Electron Main] Another instance is already running. Exiting.');
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let splashWindow = null;
let miniPlayerWindow = null;
let tray = null;
let serverProcess = null;
let discordRpc = null;
let powerSaveId = null;

let cachedIconPath = undefined;
function getAppIconPath() {
  if (cachedIconPath !== undefined) return cachedIconPath;
  const candidates = [
    path.join(process.resourcesPath, 'app.asar.unpacked', 'build', 'icon.ico'),
    path.join(process.resourcesPath, 'app.asar.unpacked', 'build', 'icon.png'),
    path.join(process.resourcesPath, 'build', 'icon.ico'),
    path.join(process.resourcesPath, 'build', 'icon.png'),
    path.join(__dirname, '..', 'build', 'icon.ico'),
    path.join(__dirname, '..', 'build', 'icon.png'),
    path.join(process.resourcesPath, 'app.asar.unpacked', 'client', 'dist', 'icon-192.png'),
    path.join(process.resourcesPath, 'app.asar.unpacked', 'client', 'public', 'icon-192.png'),
    path.join(__dirname, '..', 'client', 'dist', 'icon-192.png'),
    path.join(__dirname, '..', 'client', 'public', 'icon-192.png'),
  ];
  cachedIconPath = candidates.find((p) => fs.existsSync(p)) || null;
  return cachedIconPath;
}

function getAppIcon() {
  const iconPath = getAppIconPath();
  if (iconPath) {
    try {
      const img = nativeImage.createFromPath(iconPath);
      if (!img.isEmpty()) return img;
    } catch (e) {
      console.warn('[Electron Main] Error creating nativeImage from path:', iconPath, e);
    }
  }
  return null;
}

function updatePowerSaveState(isPlaying) {
  if (isPlaying && powerSaveId === null) {
    powerSaveId = powerSaveBlocker.start('prevent-app-suspension');
  } else if (!isPlaying && powerSaveId !== null) {
    if (powerSaveBlocker.isStarted(powerSaveId)) {
      powerSaveBlocker.stop(powerSaveId);
    }
    powerSaveId = null;
  }
}
let currentTrackState = {
  title: '',
  artist: '',
  album: '',
  coverUrl: '',
  isPlaying: false,
  progress: 0,
  duration: 0
};

const isDev =
  process.env.NODE_ENV === 'development' ||
  (!app.isPackaged &&
    process.env.NODE_ENV !== 'production' &&
    !process.argv.includes('--embedded-server'));
const PORT = process.env.PORT || 8000;
const SERVER_URL = isDev && process.env.VITE_DEV_SERVER ? 'http://localhost:5173' : `http://localhost:${PORT}`;

function attachNavigationGuards(win) {
  if (!win || win.isDestroyed()) return;
  const isAllowedAppUrl = (targetUrl) => {
    try {
      const parsed = new URL(targetUrl);
      if (parsed.protocol === 'file:') return true;
      const appOrigin = new URL(SERVER_URL).origin;
      return parsed.origin === appOrigin || (isDev && parsed.origin === 'http://localhost:5173');
    } catch {
      return false;
    }
  };
  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:') {
        shell.openExternal(parsed.toString()).catch(() => {});
      }
    } catch {}
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isAllowedAppUrl(targetUrl)) {
      event.preventDefault();
      try {
        const parsed = new URL(targetUrl);
        if (parsed.protocol === 'https:') {
          shell.openExternal(parsed.toString()).catch(() => {});
        }
      } catch {}
    }
  });
}

function checkServerHealth(port) {
  return new Promise((resolve) => {
    const req = http.get(`http://localhost:${port}/api/health`, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(500, () => {
      req.destroy();
      resolve(false);
    });
  });
}

/**
 * Starts the embedded Express server in an isolated utilityProcess (with clean teardown).
 */
async function startInternalServer() {
  try {
    const writableDataDir = path.join(app.getPath('userData'), 'server_data');
    if (!fs.existsSync(writableDataDir)) {
      fs.mkdirSync(writableDataDir, { recursive: true });
    }

    const candidates = [
      path.join(process.resourcesPath, 'app.asar.unpacked', 'server', 'dist', 'index.js'),
      path.join(__dirname, '..', 'server', 'dist', 'index.js'),
      path.join(__dirname.replace('app.asar', 'app.asar.unpacked'), '..', 'server', 'dist', 'index.js'),
    ];

    const serverPath = candidates.find((p) => fs.existsSync(p));
    if (!serverPath) {
      console.warn('[Electron Main] Could not find server/dist/index.js in candidates:', candidates);
      return false;
    }

    const serverEnv = {
      ...process.env,
      PORT: String(PORT),
      NODE_ENV: 'production',
      SINGULARITY_DATA_DIR: writableDataDir,
      ALLOW_LOCAL_FS_API: 'true',
    };

    if (utilityProcess && typeof utilityProcess.fork === 'function') {
      console.log('[Electron Main] Starting Express server in utilityProcess from:', serverPath);
      serverProcess = utilityProcess.fork(serverPath, [], {
        env: serverEnv,
        serviceName: 'Singularity Server',
        stdio: 'inherit',
      });
      serverProcess.on('exit', (code) => {
        console.log(`[Electron Main] Embedded server exited with code ${code}`);
        serverProcess = null;
      });
    } else {
      console.log('[Electron Main] Starting embedded Express server via child_process from:', serverPath);
      serverProcess = spawn(process.execPath, [serverPath], {
        env: { ...serverEnv, ELECTRON_RUN_AS_NODE: '1' },
        stdio: 'inherit',
      });
      serverProcess.on('exit', (code) => {
        console.log(`[Electron Main] Embedded server exited with code ${code}`);
        serverProcess = null;
      });
    }
  } catch (err) {
    console.error('[Electron Main] Failed to launch internal server:', err);
    return false;
  }

  for (let attempt = 0; attempt < 60; attempt++) {
    const healthy = await checkServerHealth(PORT);
    if (healthy) {
      console.log(`[Electron Main] Express server health check PASSED on port ${PORT}`);
      return true;
    }
    await new Promise((r) => setTimeout(r, 150));
  }

  console.warn('[Electron Main] Express health check timed out after ~9s');
  return false;
}

/**
 * Creates the animated Splash Screen window shown during startup.
 */
function createSplashWindow() {
  const iconPath = getAppIconPath();

  splashWindow = new BrowserWindow({
    width: 660,
    height: 480,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    center: true,
    backgroundColor: '#00000000',
    hasShadow: true,
    icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, 'splashPreload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  splashWindow.loadFile(path.join(__dirname, 'splash.html'));

  splashWindow.on('closed', () => {
    splashWindow = null;
  });
}

/**
 * Gracefully closes the splash screen and reveals the main window.
 */
function closeSplashAndShowMain() {
  if (!splashWindow || splashWindow.isDestroyed()) {
    // No splash to close — just show the main window directly
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
    return;
  }

  // Tell splash renderer to play exit animation
  splashWindow.webContents.send('splash:close');

  let finished = false;
  let safetyTimer = null;

  const finalize = () => {
    if (finished) return;
    finished = true;
    if (safetyTimer) {
      clearTimeout(safetyTimer);
      safetyTimer = null;
    }
    ipcMain.removeListener('splash:closed', finalize);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.destroy();
      splashWindow = null;
    }
  };

  ipcMain.once('splash:closed', finalize);

  // Safety timeout — if the renderer never responds, force close after 2s
  safetyTimer = setTimeout(finalize, 2000);
}

/**
 * Creates the primary Frameless BrowserWindow.
 */
function createMainWindow() {
  const iconPath = getAppIconPath();

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 980,
    minHeight: 620,
    frame: false,
    titleBarStyle: 'hidden',
    backgroundColor: '#0a0a0c',
    icon: iconPath,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: true
    }
  });

  attachNavigationGuards(mainWindow);

  mainWindow.loadURL(SERVER_URL).catch((err) => {
    console.warn('[Electron Main] loadURL failed, falling back to local file:', err);
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const candidates = [
      path.join(process.resourcesPath, 'app.asar.unpacked', 'client', 'dist', 'index.html'),
      path.join(__dirname, '..', 'client', 'dist', 'index.html'),
      path.join(__dirname.replace('app.asar', 'app.asar.unpacked'), '..', 'client', 'dist', 'index.html'),
    ];
    const indexPath = candidates.find((p) => fs.existsSync(p));
    if (indexPath) {
      mainWindow.loadFile(indexPath);
    }
  });

  // Enable F12 / Ctrl+Shift+I for DevTools inspection in development only
  if (isDev) {
    mainWindow.webContents.on('before-input-event', (event, input) => {
      if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) {
        mainWindow.webContents.toggleDevTools();
        event.preventDefault();
      }
    });
  }

  mainWindow.once('ready-to-show', () => {
    // Brief splash grace period without holding startup for 2.8s+
    const MINIMUM_SPLASH_MS = 400;
    const elapsed = Date.now() - splashStartTime;
    const remaining = Math.max(0, MINIMUM_SPLASH_MS - elapsed);
    setTimeout(() => {
      closeSplashAndShowMain();
      setupThumbarButtons();
    }, remaining);
  });

  // Notify renderer on maximize / unmaximize
  mainWindow.on('maximize', () => {
    mainWindow.webContents.send('window:maximize-change', true);
  });
  mainWindow.on('unmaximize', () => {
    mainWindow.webContents.send('window:maximize-change', false);
  });

  // Minimize to tray on close
  mainWindow.on('close', (event) => {
    if (!app.isQuitting) {
      event.preventDefault();
      mainWindow.hide();
      if (!tray) {
        setupSystemTray();
      } else {
        updateTrayMenu();
      }
      if (process.platform === 'win32' && tray) {
        try {
          tray.displayBalloon({
            title: 'Singularity Player',
            content: 'Singularity Player is running in the background tray and continuing playback.'
          });
        } catch (balloonErr) {}
      }
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

/**
 * Creates the optional floating Mini-Player.
 */
function toggleMiniPlayerWindow() {
  if (miniPlayerWindow) {
    if (miniPlayerWindow.isVisible()) {
      miniPlayerWindow.hide();
    } else {
      miniPlayerWindow.show();
    }
    return;
  }

  miniPlayerWindow = new BrowserWindow({
    width: 360,
    height: 140,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    backgroundColor: '#0f0f13',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    }
  });

  attachNavigationGuards(miniPlayerWindow);
  miniPlayerWindow.loadURL(`${SERVER_URL}/#miniplayer`).catch((err) => {
    console.warn('[Electron Main] MiniPlayer loadURL failed:', err);
  });

  miniPlayerWindow.on('closed', () => {
    miniPlayerWindow = null;
  });
}

function setupSystemTray() {
  if (tray) return;

  try {
    const iconPath = getAppIconPath();
    let trayIcon = null;

    if (iconPath) {
      try {
        const candidateImg = nativeImage.createFromPath(iconPath);
        if (!candidateImg.isEmpty()) {
          trayIcon = candidateImg.resize({ width: 16, height: 16 });
        }
      } catch (iconErr) {
        console.warn('[Electron Main] Failed to resize native image for tray:', iconErr);
      }
    }

    if (!trayIcon) {
      // Guaranteed 16x16 RGBA PNG fallback
      const fallbackPng = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAZElEQVR4nGNgGJ7gPwMDAxMT0/9/cGAE5uPDIAxTBwI4Nf5nIA4w4NOEzY8Yw4k1kHAYwAejBqAGoIbBqAGoYTBqAGoYjBqAGgajBqCGgahhAEyTEWEYjDhhGMzG4uPjg0s/V1EAAL3NPP+gN1GkAAAAAElFTkSuQmCC',
        'base64'
      );
      trayIcon = nativeImage.createFromBuffer(fallbackPng);
    }

    tray = new Tray(trayIcon);
    tray.setToolTip('Singularity Player');

    updateTrayMenu();

    tray.on('click', () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
    });

    tray.on('double-click', () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
    });
  } catch (err) {
    console.error('[Electron Main] setupSystemTray error:', err);
  }
}

function updateTrayMenu() {
  if (!tray) return;

  const trackLabel = currentTrackState.title 
    ? `${currentTrackState.title} - ${currentTrackState.artist || 'Unknown'}`
    : 'No Track Playing';

  const contextMenu = Menu.buildFromTemplate([
    { label: trackLabel, enabled: false },
    { type: 'separator' },
    {
      label: currentTrackState.isPlaying ? 'Pause' : 'Play',
      click: () => sendMediaControl('play-pause')
    },
    {
      label: 'Next Track',
      click: () => sendMediaControl('next')
    },
    {
      label: 'Previous Track',
      click: () => sendMediaControl('previous')
    },
    { type: 'separator' },
    {
      label: 'Toggle Mini-Player',
      click: () => toggleMiniPlayerWindow()
    },
    {
      label: 'Open Singularity Player',
      click: () => {
        if (mainWindow) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
      }
    },
    { type: 'separator' },
    {
      label: 'Quit Singularity',
      click: () => {
        app.isQuitting = true;
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.destroy();
        }
        app.quit();
      }
    }
  ]);

  tray.setContextMenu(contextMenu);
}

/**
 * Registers Windows Taskbar Thumbnail (Thumbar) buttons.
 */
function setupThumbarButtons() {
  if (process.platform !== 'win32' || !mainWindow) return;

  try {
    const isPlaying = currentTrackState.isPlaying;
    const icon = getAppIcon();
    const playPauseIcon = icon ? icon.resize({ width: 16, height: 16 }) : nativeImage.createEmpty();

    mainWindow.setThumbarButtons([
      {
        tooltip: 'Previous Track',
        icon: playPauseIcon,
        click: () => sendMediaControl('previous')
      },
      {
        tooltip: isPlaying ? 'Pause' : 'Play',
        icon: playPauseIcon,
        click: () => sendMediaControl('play-pause')
      },
      {
        tooltip: 'Next Track',
        icon: playPauseIcon,
        click: () => sendMediaControl('next')
      }
    ]);
  } catch (err) {
    // Gracefully ignore thumbar errors on non-supported platforms
  }
}

/**
 * Registers Global OS Media Keys & Shortcuts.
 */
function registerGlobalShortcuts() {
  // Global Media Keys
  globalShortcut.register('MediaPlayPause', () => sendMediaControl('play-pause'));
  globalShortcut.register('MediaNextTrack', () => sendMediaControl('next'));
  globalShortcut.register('MediaPreviousTrack', () => sendMediaControl('previous'));
  globalShortcut.register('MediaStop', () => sendMediaControl('play-pause'));

  // Productivity Global Hotkeys
  globalShortcut.register('CommandOrControl+Alt+Space', () => sendMediaControl('play-pause'));
  globalShortcut.register('CommandOrControl+Alt+Right', () => sendMediaControl('next'));
  globalShortcut.register('CommandOrControl+Alt+Left', () => sendMediaControl('previous'));
  globalShortcut.register('CommandOrControl+Shift+M', () => toggleMiniPlayerWindow());
}

function sendMediaControl(action) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('player:control', action);
  }
}

/**
 * Exports Now Playing data for OBS Studio / Streamlabs widgets.
 */
function exportObsNowPlaying(track) {
  try {
    const obsDir = path.join(app.getPath('userData'), 'obs');
    if (!fs.existsSync(obsDir)) {
      fs.mkdirSync(obsDir, { recursive: true });
    }

    const textContent = track.title 
      ? `${track.title} - ${track.artist}`
      : '';
    fs.writeFileSync(path.join(obsDir, 'now_playing.txt'), textContent, 'utf8');
    fs.writeFileSync(path.join(obsDir, 'now_playing.json'), JSON.stringify(track, null, 2), 'utf8');
  } catch (err) {
    // Ignore OBS file export errors
  }
}

// ----------------------------------------------------
// IPC Event Listeners from React Frontend
// ----------------------------------------------------

ipcMain.on('window:minimize', () => {
  if (mainWindow) mainWindow.minimize();
});

ipcMain.on('window:maximize', () => {
  if (mainWindow) {
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
  }
});

ipcMain.on('window:close', () => {
  if (mainWindow) mainWindow.close();
});

ipcMain.handle('window:isMaximized', () => {
  return mainWindow ? mainWindow.isMaximized() : false;
});

ipcMain.on('miniplayer:toggle', () => {
  toggleMiniPlayerWindow();
});

ipcMain.handle('dialog:open-directory', async () => {
  if (!mainWindow) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'dontAddToRecent'],
    title: 'Select Local Music Folder'
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

ipcMain.on('player:state-update', (_, state) => {
  currentTrackState = { ...currentTrackState, ...state };

  // 1. Update Windows Taskbar Progress
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (state.duration && state.duration > 0) {
      const progressRatio = Math.min(Math.max((state.progress || 0) / state.duration, 0), 1);
      mainWindow.setProgressBar(state.isPlaying ? progressRatio : -1);
    } else {
      mainWindow.setProgressBar(-1);
    }
  }

  // 2. Update Power Save Blocker
  updatePowerSaveState(!!state.isPlaying);

  // 3. Update System Tray
  updateTrayMenu();

  // 4. Update Discord Rich Presence
  if (discordRpc) {
    if (state.title) {
      discordRpc.setActivity(currentTrackState);
    } else {
      discordRpc.clearActivity();
    }
  }

  // 5. Update OBS Streamer Export
  exportObsNowPlaying(currentTrackState);
});

// ----------------------------------------------------
// Native In-App Updater (Desktop)
// ----------------------------------------------------

const ALLOWED_UPDATE_HOSTS = new Set(['github.com', 'objects.githubusercontent.com']);

function validateUpdateUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL format: ${rawUrl}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Insecure download protocol: HTTPS is required');
  }
  if (!ALLOWED_UPDATE_HOSTS.has(parsed.hostname)) {
    throw new Error(`Untrusted host for update download: ${parsed.hostname}`);
  }
  return parsed;
}

async function fetchWithValidatedRedirects(initialUrl, maxRedirects = 5) {
  let currentUrl = validateUpdateUrl(initialUrl).toString();
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const response = await fetch(currentUrl, {
      headers: {
        'User-Agent': 'Singularity-Player-Desktop',
        'Accept': 'application/octet-stream, */*',
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(60000),
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      response.body?.cancel().catch(() => {});
      if (!location) {
        throw new Error(`Redirect (${response.status}) missing Location header`);
      }
      const nextUrl = new URL(location, currentUrl).toString();
      currentUrl = validateUpdateUrl(nextUrl).toString();
      continue;
    }

    return response;
  }
  throw new Error('Too many redirects during update download');
}

async function downloadFileWithRedirects(downloadUrl, destPath, onProgress, expectedSha256) {
  const initialParsed = validateUpdateUrl(downloadUrl);
  if (initialParsed.hostname === 'github.com' && !initialParsed.pathname.startsWith('/takedaa83/Singularity-Player/releases/')) {
    throw new Error('Update downloads must originate from official Singularity Player GitHub releases');
  }

  const updatesDir = path.dirname(destPath);
  if (!fs.existsSync(updatesDir)) {
    fs.mkdirSync(updatesDir, { recursive: true });
  }

  const tempPath = `${destPath}.tmp`;
  try {
    if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
  } catch {}

  const response = await fetchWithValidatedRedirects(initialParsed.toString());

  if (!response.ok) {
    response.body?.cancel().catch(() => {});
    throw new Error(`Download failed with HTTP ${response.status}: ${response.statusText}`);
  }

  const totalBytes = parseInt(response.headers.get('content-length') || '0', 10);
  if (!response.body) {
    throw new Error('Response body is empty');
  }

  const fileStream = fs.createWriteStream(tempPath);
  const streamErrorPromise = new Promise((_, reject) => {
    fileStream.once('error', reject);
  });
  const hash = crypto.createHash('sha256');
  let downloadedBytes = 0;

  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
        downloadedBytes += buf.length;
        hash.update(buf);
        if (!fileStream.write(buf)) {
          await Promise.race([
            new Promise((resolve) => fileStream.once('drain', resolve)),
            streamErrorPromise,
          ]);
        }
        const percent = totalBytes > 0
          ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
          : Math.min(99, Math.round(downloadedBytes / 1024 / 1024));
        if (onProgress) {
          onProgress({ percent, downloadedBytes, totalBytes });
        }
      }
    }
    await Promise.race([
      new Promise((resolve, reject) => {
        fileStream.once('error', reject);
        fileStream.end(() => resolve());
      }),
      streamErrorPromise,
    ]);
  } catch (err) {
    fileStream.destroy();
    reader.cancel().catch(() => {});
    try { if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath); } catch {}
    throw err;
  }

  const stats = fs.statSync(tempPath);
  if (stats.size < 1024 * 1024) {
    try { fs.unlinkSync(tempPath); } catch {}
    throw new Error(`Downloaded installer is incomplete (${stats.size} bytes)`);
  }

  if (expectedSha256) {
    const actualSha256 = hash.digest('hex').toLowerCase();
    if (actualSha256 !== String(expectedSha256).trim().toLowerCase()) {
      try { fs.unlinkSync(tempPath); } catch {}
      throw new Error(`Update integrity check failed (SHA-256 mismatch)`);
    }
  }

  if (fs.existsSync(destPath)) {
    try { fs.unlinkSync(destPath); } catch {}
  }
  fs.renameSync(tempPath, destPath);

  if (onProgress) {
    onProgress({ percent: 100, downloadedBytes: stats.size, totalBytes: stats.size });
  }
  return destPath;
}

ipcMain.handle('updater:download-and-install', async (_, downloadUrl, expectedSha256) => {
  try {
    const updatesDir = path.join(app.getPath('userData'), 'updates');
    if (!fs.existsSync(updatesDir)) {
      fs.mkdirSync(updatesDir, { recursive: true });
    }
    const destPath = path.join(updatesDir, 'SingularityPlayerSetup.exe');

    console.log('[Native Updater] Downloading release binary from:', downloadUrl);
    await downloadFileWithRedirects(downloadUrl, destPath, (progress) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('updater:progress', progress);
      }
    }, expectedSha256);

    console.log('[Native Updater] Download successfully finished:', destPath);
    return { success: true, installerPath: destPath };
  } catch (err) {
    console.error('[Native Updater] Download failed:', err);
    throw err;
  }
});

ipcMain.on('updater:restart-and-install', () => {
  const updatesDir = path.join(app.getPath('userData'), 'updates');
  const installerPath = path.join(updatesDir, 'SingularityPlayerSetup.exe');
  if (fs.existsSync(installerPath)) {
    console.log('[Native Updater] Launching setup installer and shutting down app:', installerPath);
    try {
      const child = spawn(installerPath, ['--force-run'], {
        detached: true,
        stdio: 'ignore'
      });
      child.unref();
    } catch (e) {
      console.warn('[Native Updater] Detached spawn with flag failed, retrying plain spawn:', e);
      try {
        spawn(installerPath, [], { detached: true, stdio: 'ignore' }).unref();
      } catch (err) {}
    }

    app.isQuitting = true;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.destroy();
    }
    setTimeout(() => {
      app.quit();
    }, 300);
  }
});

// ----------------------------------------------------
// App Lifecycle
// ----------------------------------------------------

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  }
});

app.on('before-quit', () => {
  app.isQuitting = true;
});

let splashStartTime = Date.now();

app.whenReady().then(async () => {
  // Show splash screen immediately for a polished startup experience
  splashStartTime = Date.now();
  createSplashWindow();

  // Start server if needed (splash is visible during this wait)
  if (!isDev) {
    const serverReady = await startInternalServer();
    if (!serverReady) {
      dialog.showErrorBox(
        'Singularity Player Server Error',
        `The embedded audio server failed to start on port ${PORT}. Please restart the app or check if another process is using port ${PORT}.`
      );
    }
  }

  createMainWindow();
  setupSystemTray();
  registerGlobalShortcuts();

  // Initialize Discord RPC
  try {
    discordRpc = new DiscordRpcClient('1341052185292410971'); // Singularity Discord App ID
    discordRpc.connect();
  } catch (err) {
    console.warn('[Discord RPC] Initialization skipped:', err.message);
  }
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (powerSaveId !== null && powerSaveBlocker.isStarted(powerSaveId)) {
    powerSaveBlocker.stop(powerSaveId);
    powerSaveId = null;
  }
  if (discordRpc) discordRpc.destroy();
  if (serverProcess) {
    try {
      serverProcess.kill();
    } catch {}
    serverProcess = null;
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
