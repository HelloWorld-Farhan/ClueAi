const { app, BrowserWindow, ipcMain, desktopCapturer, session, screen, globalShortcut } = require('electron');
const path = require('path');

const GITHUB_OWNER = 'HelloWorld-Farhan';
const GITHUB_REPO = 'ClueAi';
const GITHUB_API_BASE = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}`;
const DEV_SERVER_URL = process.env.CLUEAI_DEV_URL || 'http://localhost:5173';

// 1. Ultra-fast single instance guard: exit immediately in <2ms if another instance exists
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}

process.on('uncaughtException', (err) => {
  console.error('ClueAI uncaught exception:', err);
});

// 2. High-performance & high-refresh-rate Chromium/V8 flags (60Hz-240Hz+)
app.commandLine.appendSwitch('high-dpi-support', '1');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-fast-unload');
app.commandLine.appendSwitch('v8-cache-options', 'code');
if (process.platform === 'win32') {
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,SpareRendererForSitePerProcess');
}

// 3. Lazy-loaded electron-updater to avoid blocking cold-boot
let autoUpdater = null;
let autoUpdaterInitialized = false;

function getAutoUpdater() {
  if (!autoUpdaterInitialized) {
    autoUpdaterInitialized = true;
    try {
      const updaterModule = require('electron-updater');
      autoUpdater = updaterModule.autoUpdater;
      // USER-CONTROLLED: Never auto-download or auto-install without consent
      autoUpdater.autoDownload = false;
      autoUpdater.autoInstallOnAppQuit = false;
      autoUpdater.allowPrerelease = false;
      autoUpdater.disableDifferentialDownload = true;
      try {
        autoUpdater.setFeedURL({
          provider: 'github',
          owner: GITHUB_OWNER,
          repo: GITHUB_REPO,
          releaseType: 'release'
        });
      } catch (feedErr) {
        console.warn('setFeedURL notice:', feedErr.message);
      }

      autoUpdater.on('checking-for-update', () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('updater-status', { status: 'checking' });
        }
      });

      autoUpdater.on('update-available', (info) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('updater-status', {
            status: 'available',
            version: info.version,
            releaseDate: info.releaseDate,
            releaseNotes: info.releaseNotes,
          });
        }
      });

      autoUpdater.on('update-not-available', (info) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('updater-status', {
            status: 'not-available',
            version: info.version,
          });
        }
      });

      autoUpdater.on('download-progress', (progressObj) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          const bps = progressObj.bytesPerSecond || 0;
          const remaining = Math.max(0, (progressObj.total || 0) - (progressObj.transferred || 0));
          const etaSeconds = bps > 0 ? Math.ceil(remaining / bps) : null;
          mainWindow.webContents.send('updater-status', {
            status: 'downloading',
            percent: Math.round(progressObj.percent || 0),
            bytesPerSecond: bps,
            transferred: progressObj.transferred || 0,
            total: progressObj.total || 0,
            etaSeconds,
            connections: 1,
          });
        }
      });

      autoUpdater.on('update-downloaded', (info) => {
        if (info && info.downloadedFile) {
          directDownloadedInstallerPath = info.downloadedFile;
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('updater-status', {
            status: 'downloaded',
            version: info.version,
            releaseNotes: info.releaseNotes,
          });
        }
      });

      autoUpdater.on('before-quit-for-update', () => {
        try {
          const fs = require('fs');
          const tokenPath = path.join(app.getPath('userData'), '.in_app_update');
          fs.writeFileSync(tokenPath, Date.now().toString(), 'utf8');
        } catch (err) {
          console.warn('Failed to write .in_app_update token in before-quit-for-update:', err.message);
        }
      });

      autoUpdater.on('error', (err) => {
        console.warn('Updater background notice:', err ? err.message : err);
        if (isActivelyDownloadingUpdate && mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('updater-status', {
            status: 'error',
            message: err ? err.message : 'Update check failed',
          });
        }
      });
    } catch (e) {
      console.warn('electron-updater lazy-load notice:', e.message);
    }
  }
  return autoUpdater;
}

// 4. Lazy-loaded audio module to defer native C++ and COM loading
let audio = null;
function getAudioModule() {
  if (audio === null) {
    if (process.platform === 'win32') {
      try {
        audio = require('win-audio');
      } catch (e) {
        audio = false;
        console.warn('win-audio module not available:', e.message);
      }
    } else {
      audio = false;
    }
  }
  return audio || null;
}

let mainWindow;
let splashWindow = null;
let isStealthMode = true;
let isCustomMaximized = false;
let preMaximizeBounds = { width: 1000, height: 600, x: 0, y: 0 };

function terminateAllClueAiProcesses() {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.destroy();
    }
  } catch (e) {}

  try {
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.destroy();
    }
  } catch (e) {}

  app.exit(0);
}

function applyStealthProtection(win, enabled) {
  if (!win || win.isDestroyed()) return;
  try {
    win.setContentProtection(Boolean(enabled));
  } catch (err) {
    console.warn('setContentProtection non-fatal notice:', err.message);
  }
}



function createSplashWindow() {
  if (splashWindow && !splashWindow.isDestroyed()) return;
  try {
    const splashWidth = 640;
    const splashHeight = 360;

    splashWindow = new BrowserWindow({
      width: splashWidth,
      height: splashHeight,
      center: true,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      alwaysOnTop: true,
      skipTaskbar: false,
      hasShadow: true,
      backgroundColor: '#00000000',
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true
      }
    });

    const splashPath = path.join(__dirname, 'splash.html');
    if (fs.existsSync(splashPath)) {
      splashWindow.loadFile(splashPath);
    }

    splashWindow.once('ready-to-show', () => {
      if (splashWindow && !splashWindow.isDestroyed()) {
        splashWindow.setAlwaysOnTop(true, 'screen-saver', 1);
        splashWindow.show();
      }
    });
  } catch (err) {
    console.warn('Splash window notice:', err.message);
  }
}

function createWindow() {
  createSplashWindow();

  mainWindow = new BrowserWindow({
    width: 1000,
    height: 600,
    center: true,
    show: false,
    transparent: true,
    frame: false,
    hasShadow: true,
    minWidth: 100,
    minHeight: 100,
    thickFrame: false,
    roundedCorners: true,
    resizable: false,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    focusable: true,
    skipTaskbar: true,
    type: 'toolbar',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      backgroundThrottling: false,
    },
  });

  const splashStartTime = Date.now();
  const MIN_SPLASH_TIME = 1400; // Guarantee live preview display so the user never sees a blank screen!

  let isTransitioning = false;
  const transitionToMainWindow = () => {
    if (isTransitioning) return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      const elapsed = Date.now() - splashStartTime;
      const remaining = Math.max(0, MIN_SPLASH_TIME - elapsed);

      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
          isTransitioning = true;
          mainWindow.show();
          mainWindow.focus();
          mainWindow.setAlwaysOnTop(true, 'screen-saver', 1);
          applyStealthProtection(mainWindow, isStealthMode);

          setTimeout(() => {
            if (splashWindow && !splashWindow.isDestroyed()) {
              try {
                splashWindow.destroy();
                splashWindow = null;
              } catch (e) {}
            }
          }, 150);
        }
      }, remaining);
    }
  };

  mainWindow.webContents.once('did-finish-load', () => {
    setTimeout(transitionToMainWindow, 100);
  });
  mainWindow.once('ready-to-show', () => {
    setTimeout(transitionToMainWindow, 50);
  });

  // Safety fallback if ready-to-show delays
  setTimeout(transitionToMainWindow, 2600);

  // Allow React to trigger immediate transition when mounted
  ipcMain.once('app-mounted', () => {
    transitionToMainWindow();
  });

  // Force the window to the absolute highest z-level, above all fullscreen apps
  // 'screen-saver' is the highest level on Windows, bypasses exclusive fullscreen apps
  mainWindow.setAlwaysOnTop(true, 'screen-saver', 1);
  mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  mainWindow.setIgnoreMouseEvents(false);

  function registerRestartShortcut() {
    try {
      globalShortcut.unregister('CommandOrControl+Shift+R');
      globalShortcut.register('CommandOrControl+Shift+R', () => {
        try {
          if (mainWindow && !mainWindow.isDestroyed()) {
            // Graceful reload preserving all localStorage & settings
            mainWindow.webContents.reload();
            return;
          }
        } catch (e) { }
        try {
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
        } catch (e) { }
        app.relaunch();
        app.quit();
      });
    } catch (e) {
      console.warn('Failed to register CommandOrControl+Shift+R:', e.message);
    }
  }

  function unregisterRestartShortcut() {
    try {
      globalShortcut.unregister('CommandOrControl+Shift+R');
    } catch (e) { }
  }

  function registerCloseShortcut() {
    try {
      globalShortcut.unregister('CommandOrControl+Shift+X');
      globalShortcut.register('CommandOrControl+Shift+X', () => {
        terminateAllClueAiProcesses(false);
      });
    } catch (e) {
      console.warn('Failed to register CommandOrControl+Shift+X:', e.message);
    }
  }

  function unregisterCloseShortcut() {
    try {
      globalShortcut.unregister('CommandOrControl+Shift+X');
    } catch (e) { }
  }

  mainWindow.on('minimize', () => {
    unregisterAllHotkeys();
    unregisterRestartShortcut();
    unregisterCloseShortcut();
  });

  mainWindow.on('restore', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      applyStealthProtection(mainWindow, isStealthMode);
      mainWindow.setIgnoreMouseEvents(false);
      mainWindow.setAlwaysOnTop(true, 'screen-saver', 1);
      mainWindow.webContents.send('window-shown');
    }
    registerRestartShortcut();
    registerCloseShortcut();
    if (hotkeysActive) {
      registerAllHotkeys();
    }
  });

  mainWindow.on('hide', () => {
    unregisterAllHotkeys();
    unregisterRestartShortcut();
    unregisterCloseShortcut();
  });

  mainWindow.on('show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      applyStealthProtection(mainWindow, isStealthMode);
      mainWindow.setIgnoreMouseEvents(false);
      mainWindow.setAlwaysOnTop(true, 'screen-saver', 1);
      mainWindow.webContents.send('window-shown');
    }
    registerRestartShortcut();
    registerCloseShortcut();
    if (hotkeysActive) {
      registerAllHotkeys();
    }
  });

  // --- AUDIO API IPC HANDLERS (Asynchronously initialized to maximize startup speed) ---
  setImmediate(() => {
    const audioMod = getAudioModule();
    if (audioMod && audioMod.mic) {
      try {
        audioMod.mic.start(250);
        audioMod.mic.on('change', (val) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            const vol = (typeof val === 'object' && val !== null && 'new' in val) ? val.new : val;
            mainWindow.webContents.send('mic-state-changed', {
              volume: typeof vol === 'number' ? vol : audioMod.mic.get(),
              muted: audioMod.mic.isMuted()
            });
          }
        });
        audioMod.mic.on('toggle', (val) => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            const isM = (typeof val === 'object' && val !== null && 'new' in val) ? val.new : val;
            mainWindow.webContents.send('mic-state-changed', {
              volume: audioMod.mic.get(),
              muted: Boolean(isM)
            });
          }
        });
      } catch (err) {
        console.warn('Failed to start audio.mic listener:', err.message);
      }
    }
  });

  ipcMain.handle('get-mic-state', () => {
    try {
      const audioMod = getAudioModule();
      if (audioMod && audioMod.mic) {
        return { volume: audioMod.mic.get(), muted: audioMod.mic.isMuted() };
      }
      return { volume: 100, muted: false };
    } catch (e) {
      return { volume: 100, muted: false };
    }
  });

  ipcMain.handle('set-mic-volume', (event, volume) => {
    try {
      const audioMod = getAudioModule();
      if (audioMod && audioMod.mic) {
        audioMod.mic.set(volume);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('mic-state-changed', {
            volume: audioMod.mic.get(),
            muted: audioMod.mic.isMuted()
          });
        }
        return { volume: audioMod.mic.get(), muted: audioMod.mic.isMuted() };
      }
    } catch (e) { }
    return { volume: 100, muted: false };
  });

  ipcMain.handle('toggle-mic-mute', (event, muteState) => {
    try {
      const audioMod = getAudioModule();
      if (audioMod && audioMod.mic) {
        if (muteState !== undefined) {
          if (muteState) audioMod.mic.mute();
          else audioMod.mic.unmute();
        } else {
          audioMod.mic.toggle();
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('mic-state-changed', {
            volume: audioMod.mic.get(),
            muted: audioMod.mic.isMuted()
          });
        }
        return { volume: audioMod.mic.get(), muted: audioMod.mic.isMuted() };
      }
    } catch (e) { }
    return { volume: 100, muted: false };
  });


  // Stealth Mode: Hide window from screen sharing software - always on by default
  applyStealthProtection(mainWindow, isStealthMode); // Hide from OBS, screen sharing, etc.

  ipcMain.handle('focus-window', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isVisible()) mainWindow.show();
      mainWindow.setIgnoreMouseEvents(false);
      mainWindow.setAlwaysOnTop(true, 'screen-saver', 1);
      mainWindow.focus();
    }
  });

  ipcMain.handle('set-stealth', (event, enable) => {
    isStealthMode = Boolean(enable);
    if (mainWindow && !mainWindow.isDestroyed()) {
      applyStealthProtection(mainWindow, isStealthMode);
      if (!isStealthMode) {
        mainWindow.setIgnoreMouseEvents(false);
      }
    }
  });

  ipcMain.handle('set-ignore-mouse-events', (event, ignore) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      // If stealth mode is OFF or window is in fullscreen answer mode, NEVER ignore mouse events - window must be 100% clickable!
      if (!isStealthMode || isCustomMaximized) {
        mainWindow.setIgnoreMouseEvents(false);
        return;
      }
      if (ignore) {
        mainWindow.setIgnoreMouseEvents(true, { forward: true });
      } else {
        mainWindow.setIgnoreMouseEvents(false);
      }
    }
  });

  // Also support ipcRenderer.send (fire-and-forget variant)
  ipcMain.on('set-ignore-mouse-events', (event, ignore) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      // If stealth mode is OFF or window is in fullscreen answer mode, NEVER ignore mouse events - window must be 100% clickable!
      if (!isStealthMode || isCustomMaximized) {
        mainWindow.setIgnoreMouseEvents(false);
        return;
      }
      if (ignore) {
        mainWindow.setIgnoreMouseEvents(true, { forward: true });
      } else {
        mainWindow.setIgnoreMouseEvents(false);
      }
    }
  });

  ipcMain.handle('set-focusable', (event, focusable) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setFocusable(focusable);
      if (focusable) {
        mainWindow.focus();
        mainWindow.webContents.focus();
      }
      // Always re-assert screen-saver level so we stay above fullscreen apps
      mainWindow.setAlwaysOnTop(true, 'screen-saver', 1);
    }
  });

  let hotkeysActive = false;
  const rawKeys = [
    'NUM0', 'NUM1', 'NUM2', 'NUM3', 'NUM4', 'NUM5', 'NUM6', 'NUM7', 'NUM8',
    'Alt+0', 'Alt+1', 'Alt+2', 'Alt+3', 'Alt+4', 'Alt+5', 'Alt+6', 'Alt+7', 'Alt+8',
    'Alt+Z', 'Alt+X', 'Alt+C', 'Alt+A', 'Alt+S', 'Alt+D', 'Alt+Q', 'Alt+H'
  ];
  const windowKeys = ['Alt+=', 'Alt+Plus', 'Alt+-', 'Alt+Up', 'Alt+Down', 'Alt+Left', 'Alt+Right', 'Alt+PageUp', 'Alt+PageDown'];

  const unregisterAllHotkeys = () => {
    [...rawKeys, ...windowKeys].forEach(k => {
      try { globalShortcut.unregister(k); } catch (e) { }
    });
  };

  const registerAllHotkeys = () => {
    const shortcuts = {
      'NUM0': 'toggle-color', 'Alt+0': 'toggle-color',
      'NUM1': 'toggle-pause', 'Alt+1': 'toggle-pause', 'Alt+Z': 'toggle-pause',
      'NUM2': 'force-ai', 'Alt+2': 'force-ai', 'Alt+X': 'force-ai',
      'NUM3': 'clear-all', 'Alt+3': 'clear-all', 'Alt+C': 'clear-all',
      'NUM4': 'snapshot', 'Alt+4': 'snapshot', 'Alt+A': 'snapshot',
      'NUM5': 'switch-model', 'Alt+5': 'switch-model', 'Alt+S': 'switch-model',
      'NUM6': 'stop-generation', 'Alt+6': 'stop-generation', 'Alt+D': 'stop-generation',
      'NUM7': 'edit-transcript', 'Alt+7': 'edit-transcript', 'Alt+Q': 'edit-transcript',
      'NUM8': 'toggle-history', 'Alt+8': 'toggle-history', 'Alt+H': 'toggle-history'
    };

    for (const [key, action] of Object.entries(shortcuts)) {
      try {
        globalShortcut.register(key, () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('trigger-hotkey', action);
          }
        });
      } catch (e) {
        console.error('Failed to register global shortcut:', key);
      }
    }

    const moveWindow = (dx, dy) => {
      if (mainWindow) {
        const [currX, currY] = mainWindow.getPosition();
        mainWindow.setPosition(currX + dx, currY + dy);
      }
    };

    const resizeWindow = (dw, dh) => {
      if (mainWindow) {
        const bounds = mainWindow.getBounds();
        let newW = bounds.width + dw;
        let newH = bounds.height + dh;

        // Horizontal layout is roughly w: 1000, h: 300
        // Vertical layout is roughly w: 400, h: 700
        // We'll enforce a generic safe minimum here based on aspect ratio approximation
        if (newW < 380 || newH < 300) {
          mainWindow.webContents.send('show-size-warning');
          return;
        }

        if (newW < 200) newW = 200;
        if (newH < 200) newH = 200;
        mainWindow.setBounds({ width: newW, height: newH });
      }
    };

    const windowActions = {
      'Alt+=': () => resizeWindow(50, 50),
      'Alt+Plus': () => resizeWindow(50, 50),
      'Alt+numadd': () => resizeWindow(50, 50),
      'Alt+]': () => resizeWindow(50, 50),
      'Alt+-': () => resizeWindow(-50, -50),
      'Alt+_': () => resizeWindow(-50, -50),
      'Alt+[': () => resizeWindow(-50, -50),
      'CommandOrControl+-': () => resizeWindow(-50, -50),
      'Alt+numsub': () => resizeWindow(-50, -50),
      'Shift+Alt+-': () => resizeWindow(-50, -50),
      'Alt+Subtract': () => resizeWindow(-50, -50),
      'Alt+Minus': () => resizeWindow(-50, -50),
      'CommandOrControl+Minus': () => resizeWindow(-50, -50),
      'CommandOrControl+Subtract': () => resizeWindow(-50, -50),
      'Alt+Up': () => moveWindow(0, -50),
      'Alt+Down': () => moveWindow(0, 50),
      'Alt+Left': () => moveWindow(-50, 0),
      'Alt+Right': () => moveWindow(50, 0),
      'Alt+PageUp': () => moveWindow(0, -50),
      'Alt+PageDown': () => moveWindow(0, 50)
    };

    for (const [key, action] of Object.entries(windowActions)) {
      try {
        globalShortcut.register(key, action);
      } catch (e) {
        // Silently ignore speculative minus bindings that Electron might reject on some OS versions
        if (!key.toLowerCase().includes('minus') && !key.toLowerCase().includes('subtract')) {
          console.error('Failed to register window shortcut:', key);
        }
      }
    }
  };

  ipcMain.handle('toggle-global-hotkeys', (event, enable) => {
    hotkeysActive = enable;
    unregisterAllHotkeys();
    if (enable && mainWindow && !mainWindow.isMinimized() && mainWindow.isVisible()) {
      registerAllHotkeys();
    }
  });

  ipcMain.handle('is-cursor-inside-window', () => {
    if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible()) return false;
    const cursor = screen.getCursorScreenPoint();
    const bounds = mainWindow.getBounds();
    return (
      cursor.x >= bounds.x &&
      cursor.x <= bounds.x + bounds.width &&
      cursor.y >= bounds.y &&
      cursor.y <= bounds.y + bounds.height
    );
  });

  ipcMain.on('app-quit', () => {
    app.quit();
  });

  ipcMain.on('toggle-fullscreen', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (isCustomMaximized) {
        isCustomMaximized = false;
        mainWindow.setBounds(preMaximizeBounds);
        mainWindow.setResizable(false);
      } else {
        isCustomMaximized = true;
        mainWindow.setIgnoreMouseEvents(false);
        try { mainWindow.focus(); } catch (e) {}
        preMaximizeBounds = mainWindow.getBounds();
        const currentDisplay = screen.getDisplayNearestPoint(preMaximizeBounds);
        mainWindow.setResizable(true);
        mainWindow.setBounds(currentDisplay.bounds);
      }
    }
  });

  ipcMain.on('set-window-maximized', (event, maximize) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (maximize) {
        isCustomMaximized = true;
        mainWindow.setIgnoreMouseEvents(false);
        try { mainWindow.focus(); } catch (e) {}
        preMaximizeBounds = mainWindow.getBounds();
        const currentDisplay = screen.getDisplayNearestPoint(preMaximizeBounds);
        mainWindow.setResizable(true);
        mainWindow.setBounds(currentDisplay.bounds);
      } else {
        if (isCustomMaximized) {
          isCustomMaximized = false;
          mainWindow.setBounds(preMaximizeBounds);
          mainWindow.setResizable(false);
          mainWindow.center();
        }
      }
    }
  });

  let dragInterval = null;
  let dragOffset = { x: 0, y: 0 };
  let dragSize = { width: 0, height: 0 };

  ipcMain.on('start-drag', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const cursorPos = screen.getCursorScreenPoint();
    const bounds = mainWindow.getBounds();
    dragOffset = { x: cursorPos.x - bounds.x, y: cursorPos.y - bounds.y };
    dragSize = { width: bounds.width, height: bounds.height };

    if (dragInterval) clearInterval(dragInterval);
    const dragStartTime = Date.now();
    const displayHz = Math.max(60, Math.min(240, screen.getDisplayNearestPoint(cursorPos).displayFrequency || 60));
    const frameIntervalMs = Math.max(4, Math.floor(1000 / displayHz));
    let lastX = cursorPos.x;
    let lastY = cursorPos.y;

    dragInterval = setInterval(() => {
      // Safety auto-abort after 12s if stop-drag was missed, or if window destroyed
      if (!mainWindow || mainWindow.isDestroyed() || Date.now() - dragStartTime > 12000) {
        if (dragInterval) clearInterval(dragInterval);
        dragInterval = null;
        return;
      }
      const currentCursor = screen.getCursorScreenPoint();
      if (currentCursor.x === lastX && currentCursor.y === lastY) return;
      lastX = currentCursor.x;
      lastY = currentCursor.y;
      mainWindow.setBounds({
        x: currentCursor.x - dragOffset.x,
        y: currentCursor.y - dragOffset.y,
        width: dragSize.width,
        height: dragSize.height
      });
    }, frameIntervalMs); // Adaptive to display refresh rate (60Hz-240Hz+)
  });

  ipcMain.on('stop-drag', () => {
    if (dragInterval) {
      clearInterval(dragInterval);
      dragInterval = null;
    }
  });

  ipcMain.on('resize-window', (event, { width, height }) => {
    if (mainWindow) {
      const bounds = mainWindow.getBounds();
      mainWindow.setBounds({
        x: bounds.x,
        y: bounds.y,
        width: Math.max(300, bounds.width + width),
        height: Math.max(200, bounds.height + height)
      });
    }
  });

  ipcMain.on('move-window-by', (event, { x, y }) => {
    if (mainWindow) {
      const bounds = mainWindow.getBounds();
      mainWindow.setBounds({
        x: bounds.x + x,
        y: bounds.y + y,
        width: bounds.width,
        height: bounds.height
      });
    }
  });

  // Handle get-desktop-sources IPC: thumbnailSize 0x0 eliminates multi-second screenshot freeze on laptops
  ipcMain.handle('get-desktop-sources', async () => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
      return sources.map(source => ({
        id: source.id,
        name: source.name,
        display_id: source.display_id,
      }));
    } catch (err) {
      console.warn('Error fetching desktop sources:', err);
      return [];
    }
  });

  const fs = require('fs');
  const pdfParse = require('pdf-parse');

  ipcMain.handle('parse-pdf', async (event, filePath) => {
    try {
      const dataBuffer = fs.readFileSync(filePath);
      const data = await pdfParse(dataBuffer);
      return data.text;
    } catch (err) {
      console.error(err);
      return null;
    }
  });

  ipcMain.handle('parse-pdf-buffer', async (event, arrayBuffer) => {
    try {
      const uint8Array = new Uint8Array(arrayBuffer);

      // Handle different versions of pdf-parse exports (v1.x function vs v2.x class)
      if (typeof pdfParse === 'function') {
        const data = await pdfParse(Buffer.from(arrayBuffer));
        const isScanned = data.numpages > 2 && (data.text.trim().length / data.numpages) < 100;
        return { text: data.text, isScanned };
      } else if (pdfParse.default && typeof pdfParse.default === 'function') {
        const data = await pdfParse.default(Buffer.from(arrayBuffer));
        const isScanned = data.numpages > 2 && (data.text.trim().length / data.numpages) < 100;
        return { text: data.text, isScanned };
      } else if (pdfParse.PDFParse) {
        const parser = new pdfParse.PDFParse(uint8Array);
        await parser.load();
        const data = await parser.getText();
        return { text: data.text, isScanned: false }; // v2 doesn't easily expose numpages
      } else {
        throw new Error('Could not identify pdf-parse API.');
      }
    } catch (err) {
      console.error('PDF Parse Error:', err);
      return null;
    }
  });

  ipcMain.handle('set-opacity', (event, opacity) => {
    if (mainWindow) {
      mainWindow.setOpacity(opacity);
    }
  });

  ipcMain.handle('set-layout', (event, layout) => {
    if (mainWindow) {
      if (layout === 'horizontal') {
        mainWindow.setSize(1000, 800);
      } else {
        mainWindow.setSize(450, 800);
      }
    }
  });

  let preInterviewBounds = null;

  ipcMain.handle('start-interview-window', (event, layout) => {
    if (mainWindow) {
      // Save pre-interview dashboard bounds so stop-interview-window returns to exact size
      const currentB = mainWindow.getBounds();
      if (currentB && currentB.height > 350) {
        preInterviewBounds = currentB;
      }

      const { screen } = require('electron');
      const primaryDisplay = screen.getPrimaryDisplay();
      const { width } = primaryDisplay.workAreaSize;

      const w = layout === 'horizontal' ? 1080 : 450;
      // Low profile compact dock height while listening/transcribing: 215px fits two-tier controls & live transcript perfectly!
      const h = 215;

      mainWindow.setBounds({
        width: w,
        height: h,
        x: Math.round((width - w) / 2),
        y: 0
      });

      // Re-assert the highest possible always-on-top level to punch through fullscreen apps
      mainWindow.setAlwaysOnTop(true, 'screen-saver', 1);
      mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    }
  });

  ipcMain.handle('set-ai-fullscreen-bounds', (event, isFullscreen, options = {}) => {
    if (mainWindow) {
      const { screen } = require('electron');
      const primaryDisplay = screen.getPrimaryDisplay();
      const { width, height } = primaryDisplay.workAreaSize;
      const w = Math.min(1150, width - 20);

      if (isFullscreen) {
        // Expand window downwards to display the full view / snapshot preview / AI answer
        const h = Math.min(860, height - 20);
        mainWindow.setBounds({
          width: w,
          height: h,
          x: Math.round((width - w) / 2),
          y: 0
        });
      } else {
        // Shrink back to low-profile transcription dock at the top
        // Dynamically accommodate snapshots and expanded transcript comfortably without clipping
        let h = 215;
        if (options && options.hasSnapshots) {
          h += 68; // 283px total: guarantees all 4 corners, borders, and shadows of snapshot cards are 100% visible
        }
        if (options && options.isTranscriptTall) {
          h += 45; // extra room for multiline transcript expansion
        }
        mainWindow.setBounds({
          width: w,
          height: Math.min(h, height - 20),
          x: Math.round((width - w) / 2),
          y: 0
        });
      }
    }
  });

  ipcMain.handle('stop-interview-window', (event) => {
    if (mainWindow) {
      const { screen } = require('electron');
      const primaryDisplay = screen.getPrimaryDisplay();
      const { width, height } = primaryDisplay.workAreaSize;

      // Restore exact dashboard window size (1000x600) so content fits neatly above taskbar
      if (preInterviewBounds && preInterviewBounds.width > 300 && preInterviewBounds.height > 500) {
        mainWindow.setBounds(preInterviewBounds);
      } else {
        const w = 1000;
        const h = 600;
        mainWindow.setBounds({
          width: w,
          height: h,
          x: Math.round((width - w) / 2),
          y: Math.max(10, Math.round((height - h) / 2))
        });
      }
      preInterviewBounds = null;
    }
  });

  ipcMain.handle('set-window-size', (event, width, height) => {
    if (mainWindow) {
      mainWindow.setSize(width, height);
      mainWindow.center(); // Re-center after resetting size

    }
  });

  ipcMain.handle('resize-window', (event, dw, dh) => {
    if (mainWindow) {
      const bounds = mainWindow.getBounds();
      let newW = bounds.width + dw;
      let newH = bounds.height + dh;
      if (newW < 200) newW = 200;
      if (newH < 200) newH = 200;
      mainWindow.setBounds({ width: newW, height: newH });
    }
  });

  ipcMain.handle('minimize-window', () => {
    unregisterAllHotkeys();
    if (mainWindow) {
      mainWindow.minimize();
    }
  });

  ipcMain.handle('close-window', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.close();
    }
  });

  ipcMain.on('close-window', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.close();
    }
  });

  ipcMain.handle('kill-all-processes', () => {
    terminateAllClueAiProcesses(false);
  });

  ipcMain.on('kill-all-processes', () => {
    terminateAllClueAiProcesses(false);
  });

  
let directDownloadedInstallerPath = null;
let isActivelyDownloadingUpdate = false;

async function downloadReleaseAssetDirect(latestVersion) {
  const https = require('https');
  const http = require('http');
  const fs = require('fs');
  const keepAliveHttps = new https.Agent({ keepAlive: true, maxSockets: 16, keepAliveMsecs: 30000 });
  const keepAliveHttp = new http.Agent({ keepAlive: true, maxSockets: 16, keepAliveMsecs: 30000 });

  const requestModule = (targetUrl) => (targetUrl.startsWith('https:') ? https : http);
  const agentFor = (targetUrl) => (targetUrl.startsWith('https:') ? keepAliveHttps : keepAliveHttp);

  const fetchJson = (url) => new Promise((resolve, reject) => {
    requestModule(url).get(url, { agent: agentFor(url), headers: { 'User-Agent': 'ClueAI-Client' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return fetchJson(res.headers.location).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('GitHub API HTTP ' + res.statusCode));
      }
      let raw = '';
      res.on('data', c => raw += c);
      res.on('end', () => {
        try { resolve(JSON.parse(raw)); } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });

  const resolveRedirectAndMeta = (url, hops = 0) => new Promise((resolve, reject) => {
    if (hops > 8) return reject(new Error('Too many redirects'));
    const req = requestModule(url).request(url, {
      method: 'HEAD',
      agent: agentFor(url),
      headers: { 'User-Agent': 'ClueAI-Client' }
    }, (res) => {
      res.resume();
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        const nextUrl = new URL(res.headers.location, url).toString();
        return resolveRedirectAndMeta(nextUrl, hops + 1).then(resolve, reject);
      }
      const total = parseInt(res.headers['content-length'] || '0', 10) || 0;
      const acceptRanges = (res.headers['accept-ranges'] || '').toLowerCase().includes('bytes');
      resolve({ finalUrl: url, total, acceptRanges });
    });
    req.on('error', () => resolve({ finalUrl: url, total: 0, acceptRanges: false }));
    req.end();
  });

  const tag = latestVersion ? (latestVersion.startsWith('v') ? latestVersion : 'v' + latestVersion) : 'latest';
  const apiUrl = tag === 'latest'
    ? `${GITHUB_API_BASE}/releases/latest`
    : `${GITHUB_API_BASE}/releases/tags/${tag}`;

  try {
    let release = null;
    try {
      release = await fetchJson(apiUrl);
    } catch {
      release = null;
    }
    if ((!release || !release.assets || release.assets.length === 0) && tag !== 'latest') {
      release = await fetchJson(`${GITHUB_API_BASE}/releases/latest`);
    }
    if (!release || !release.assets || release.assets.length === 0) {
      throw new Error('No binary release assets found for ' + tag);
    }
    const isWin = process.platform === 'win32';
    const targetAsset = release.assets.find(a => isWin ? (a.name.toLowerCase().includes('v') && a.name.endsWith('.exe')) : (a.name.toLowerCase().includes('v') && a.name.endsWith('.dmg')))
      || release.assets.find(a => isWin ? a.name.endsWith('.exe') : (a.name.endsWith('.dmg') || a.name.endsWith('.zip')));
    if (!targetAsset) {
      throw new Error('No executable installer asset in release ' + (release.tag_name || tag));
    }

    const destPath = path.join(app.getPath('temp'), targetAsset.name);
    try { if (fs.existsSync(destPath)) fs.unlinkSync(destPath); } catch {}

    const meta = await resolveRedirectAndMeta(targetAsset.browser_download_url);
    const total = meta.total || targetAsset.size || 0;
    const PARALLEL_STREAMS = (meta.acceptRanges && total > 2 * 1024 * 1024) ? 8 : 1;

    let transferred = 0;
    let lastTime = Date.now();
    let lastTransferred = 0;
    let smoothedBps = 0;

    const emitProgress = (force = false) => {
      const now = Date.now();
      const dt = now - lastTime;
      if (!force && dt < 150) return;
      const instantBps = dt > 0 ? ((transferred - lastTransferred) / dt) * 1000 : smoothedBps;
      smoothedBps = smoothedBps === 0 ? instantBps : (smoothedBps * 0.6 + instantBps * 0.4);
      lastTime = now;
      lastTransferred = transferred;
      const bps = Math.max(0, Math.round(smoothedBps));
      const percent = total > 0 ? Math.min(100, Math.round((transferred / total) * 100)) : 0;
      const etaSeconds = (bps > 0 && total > 0) ? Math.max(0, Math.ceil((total - transferred) / bps)) : null;

      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('updater-status', {
          status: 'downloading',
          percent,
          bytesPerSecond: bps,
          transferred,
          total,
          etaSeconds,
          connections: PARALLEL_STREAMS
        });
      }
    };

    const progressTimer = setInterval(() => emitProgress(true), 150);

    try {
      if (PARALLEL_STREAMS > 1) {
        const fd = await fs.promises.open(destPath, 'w');
        try {
          await fd.truncate(total);
          const chunkSize = Math.ceil(total / PARALLEL_STREAMS);

          const downloadRange = (start, end, retries = 3) => new Promise((resolve, reject) => {
            let offset = start;
            const attempt = (url, left) => {
              const req = requestModule(url).get(url, {
                agent: agentFor(url),
                headers: {
                  'User-Agent': 'ClueAI-Client',
                  'Range': `bytes=${offset}-${end}`
                }
              }, (res) => {
                if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                  res.resume();
                  return attempt(new URL(res.headers.location, url).toString(), left);
                }
                if (res.statusCode !== 206 && res.statusCode !== 200) {
                  res.resume();
                  if (left > 0) return attempt(url, left - 1);
                  return reject(new Error('Range HTTP status: ' + res.statusCode));
                }

                let writeChain = Promise.resolve();
                res.on('data', (buf) => {
                  const writePos = offset;
                  offset += buf.length;
                  transferred += buf.length;
                  writeChain = writeChain.then(() => fd.write(buf, 0, buf.length, writePos));
                });
                res.on('end', () => writeChain.then(resolve, reject));
                res.on('error', (err) => {
                  if (left > 0) return attempt(url, left - 1);
                  reject(err);
                });
              });
              req.on('error', (err) => {
                if (left > 0) return attempt(url, left - 1);
                reject(err);
              });
            };
            attempt(meta.finalUrl, retries);
          });

          const tasks = [];
          for (let i = 0; i < PARALLEL_STREAMS; i++) {
            const start = i * chunkSize;
            const end = Math.min(total - 1, (i + 1) * chunkSize - 1);
            if (start <= end) tasks.push(downloadRange(start, end));
          }
          await Promise.all(tasks);
        } finally {
          await fd.close();
        }
      } else {
        await new Promise((resolve, reject) => {
          const fileStream = fs.createWriteStream(destPath, { highWaterMark: 1024 * 1024 });
          const downloadSingle = (url) => {
            requestModule(url).get(url, { agent: agentFor(url), headers: { 'User-Agent': 'ClueAI-Client' } }, (dlRes) => {
              if (dlRes.statusCode >= 300 && dlRes.statusCode < 400 && dlRes.headers.location) {
                dlRes.resume();
                return downloadSingle(new URL(dlRes.headers.location, url).toString());
              }
              if (dlRes.statusCode !== 200) {
                dlRes.resume();
                return reject(new Error('Download HTTP status: ' + dlRes.statusCode));
              }
              dlRes.on('data', chunk => { transferred += chunk.length; });
              dlRes.pipe(fileStream);
              fileStream.on('finish', () => { fileStream.close(); resolve(); });
              fileStream.on('error', err => { fs.unlink(destPath, () => {}); reject(err); });
            }).on('error', reject);
          };
          downloadSingle(meta.finalUrl);
        });
      }
    } finally {
      clearInterval(progressTimer);
      keepAliveHttps.destroy();
      keepAliveHttp.destroy();
    }

    directDownloadedInstallerPath = destPath;
    isActivelyDownloadingUpdate = false;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('updater-status', {
        status: 'downloaded',
        version: release.tag_name || tag
      });
    }
    return { success: true, path: destPath };
  } catch (err) {
    isActivelyDownloadingUpdate = false;
    throw err;
  }
}

  // --- AUTO-UPDATER IPC HANDLERS ---
  ipcMain.handle('check-for-updates', async () => {
    try {
      const updater = getAutoUpdater();
      if (updater) {
        const res = await updater.checkForUpdates();
        return { success: true, updateInfo: res ? res.updateInfo : null };
      }
    } catch (e) {
      console.warn('Native check-for-updates notice:', e.message);
    }
    // Fallback directly to GitHub release metadata
    return new Promise((resolve) => {
      const https = require('https');
      https.get(`${GITHUB_API_BASE}/releases/latest`, { headers: { 'User-Agent': 'ClueAI-Client' } }, (res) => {
        let raw = '';
        res.on('data', c => raw += c);
        res.on('end', () => {
          try {
            const release = JSON.parse(raw);
            if (release && release.tag_name) {
              const version = release.tag_name.replace(/^v/, '');
              resolve({
                success: true,
                updateInfo: {
                  version,
                  releaseNotes: release.body,
                  releaseDate: release.published_at
                }
              });
            } else {
              resolve({ success: false, error: 'No releases available' });
            }
          } catch {
            resolve({ success: false, error: 'Failed to parse releases' });
          }
        });
      }).on('error', err => resolve({ success: false, error: err.message }));
    });
  });

  ipcMain.handle('download-update', async (_event, targetVersion) => {
    isActivelyDownloadingUpdate = true;
    try {
      await downloadReleaseAssetDirect(targetVersion);
      return { success: true };
    } catch (directErr) {
      console.warn('Parallel multi-stream download fallback to autoUpdater:', directErr.message);
    }
    try {
      const updater = getAutoUpdater();
      if (updater) {
        await updater.downloadUpdate();
        return { success: true };
      }
    } catch (e) {
      console.error('All update download methods failed:', e.message);
      isActivelyDownloadingUpdate = false;
      return { error: e.message };
    }
    isActivelyDownloadingUpdate = false;
    return { error: 'Update downloader unavailable' };
  });

  ipcMain.handle('quit-and-install-update', () => {
    try {
      if (snipWindow && !snipWindow.isDestroyed()) {
        snipWindow.destroy();
        snipWindow = null;
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.destroy();
        mainWindow = null;
      }
    } catch (e) { }

    const fs = require('fs');
    try {
      const tokenPath = path.join(app.getPath('userData'), '.in_app_update');
      fs.writeFileSync(tokenPath, Date.now().toString(), 'utf8');
    } catch (err) { }

    // Priority 1: Check validated freshly downloaded installer
    let targetInstaller = null;
    if (directDownloadedInstallerPath && fs.existsSync(directDownloadedInstallerPath)) {
      targetInstaller = directDownloadedInstallerPath;
    } else {
      // Priority 2: Check electron-updater pending folder FIRST
      try {
        const updaterPendingDir = path.join(app.getPath('userData'), '..', 'clueai-updater', 'pending');
        if (fs.existsSync(updaterPendingDir)) {
          const pendingFiles = fs.readdirSync(updaterPendingDir);
          const pendingMatches = pendingFiles
            .filter(f => f.toLowerCase().endsWith('.exe'))
            .map(f => path.join(updaterPendingDir, f))
            .filter(p => fs.existsSync(p))
            .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
          if (pendingMatches.length > 0) {
            targetInstaller = pendingMatches[0];
          }
        }
      } catch (e) { }

      // Priority 3: Check temp directory strictly for installers modified in the last 15 minutes
      if (!targetInstaller) {
        try {
          const tempDir = app.getPath('temp');
          const files = fs.readdirSync(tempDir);
          const fifteenMinsAgo = Date.now() - 15 * 60 * 1000;
          const matches = files
            .filter(f => f.toLowerCase().includes('clueai') && f.toLowerCase().endsWith('.exe'))
            .map(f => path.join(tempDir, f))
            .filter(p => fs.existsSync(p) && fs.statSync(p).mtimeMs > fifteenMinsAgo)
            .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
          if (matches.length > 0) {
            targetInstaller = matches[0];
          }
        } catch (e) { }
      }
    }

    if (targetInstaller && fs.existsSync(targetInstaller)) {
      console.log('Preparing reliable detached installer execution:', targetInstaller);
      if (process.platform === 'win32') {
        const appExe = process.execPath;
        const vbsPath = path.join(app.getPath('temp'), `clueai_silent_updater_${Date.now()}.vbs`);

        // Fully headless VBScript runner: WshShell.Run with SW_HIDE (0) completely eliminates console flashing
        const escapedInstaller = targetInstaller.replace(/"/g, '""');
        const escapedAppExe = appExe.replace(/"/g, '""');

        const vbsContent = [
          'Set WshShell = CreateObject("WScript.Shell")',
          'Set fso = CreateObject("Scripting.FileSystemObject")',
          'WScript.Sleep 1500',
          `WshShell.Run """" & "${escapedInstaller}" & """ /S --updated", 0, True`,
          'WScript.Sleep 1000',
          'Set objWMIService = GetObject("winmgmts:\\\\.\\root\\cimv2")',
          'Set colProcesses = objWMIService.ExecQuery("Select * from Win32_Process Where Name = \'ClueAI.exe\'")',
          'If colProcesses.Count = 0 Then',
          `  If fso.FileExists("${escapedAppExe}") Then`,
          `    WshShell.Run """" & "${escapedAppExe}" & """", 1, False`,
          '  Else',
          '    fb1 = WshShell.ExpandEnvironmentStrings("%LOCALAPPDATA%\\Programs\\ClueAI\\ClueAI.exe")',
          '    If fso.FileExists(fb1) Then',
          '      WshShell.Run """" & fb1 & """", 1, False',
          '    Else',
          '      fb2 = WshShell.ExpandEnvironmentStrings("%LOCALAPPDATA%\\Programs\\clueai\\ClueAI.exe")',
          '      If fso.FileExists(fb2) Then WshShell.Run """" & fb2 & """", 1, False',
          '    End If',
          '  End If',
          'End If',
          'On Error Resume Next',
          'fso.DeleteFile WScript.ScriptFullName, True'
        ].join('\r\n');

        try {
          fs.writeFileSync(vbsPath, vbsContent, 'utf8');
          const { spawn } = require('child_process');
          const child = spawn('wscript.exe', [vbsPath], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true
          });
          child.unref();
          app.exit(0);
          return;
        } catch (scriptErr) {
          console.error('Failed to launch silent updater script:', scriptErr);
        }
      } else if (process.platform === 'darwin') {
        const { spawn } = require('child_process');
        const child = spawn('open', [targetInstaller], {
          detached: true,
          stdio: 'ignore'
        });
        child.unref();
        app.exit(0);
        return;
      }
    }

    // Priority 2: Use electron-updater native quitAndInstall if active
    const updater = getAutoUpdater();
    if (updater) {
      try {
        updater.quitAndInstall(true, true);
        return;
      } catch (err) {
        console.error('autoUpdater.quitAndInstall error:', err);
      }
    }

    // Fallback: Relaunch app
    app.relaunch();
    app.exit(0);
  });

  ipcMain.handle('get-app-version', () => {
    return app.getVersion();
  });

  ipcMain.handle('restart-app', () => {
    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.close();
      }
    } catch (e) { }
    app.relaunch();
    app.quit();
  });

  // --- DIRECT PDF EXPORT HANDLER (No System Print Window, Zero Freezing) ---
  ipcMain.handle('generate-pdf-buffer', async (_event, htmlContent) => {
    let pdfWin = null;
    try {
      pdfWin = new BrowserWindow({
        show: false,
        width: 800,
        height: 1000,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true
        }
      });
      await pdfWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(htmlContent)}`);
      // Brief pause to allow DOM styles to calculate before rendering PDF
      await new Promise(r => setTimeout(r, 120));
      const pdfBuffer = await pdfWin.webContents.printToPDF({
        marginsType: 0,
        printBackground: true,
        landscape: false,
        pageSize: 'A4'
      });
      return { success: true, base64: pdfBuffer.toString('base64') };
    } catch (err) {
      console.error('generate-pdf-buffer error:', err);
      return { success: false, error: err.message };
    } finally {
      if (pdfWin && !pdfWin.isDestroyed()) {
        try { pdfWin.destroy(); } catch (e) { }
      }
    }
  });

  // --- STORAGE INFORMATION & CLEANUP HANDLERS ---
  function getDirectorySize(dirPath) {
    let size = 0;
    try {
      if (!fs.existsSync(dirPath)) return 0;
      const entries = fs.readdirSync(dirPath, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dirPath, entry.name);
        try {
          if (entry.isDirectory()) {
            size += getDirectorySize(fullPath);
          } else if (entry.isFile()) {
            size += fs.statSync(fullPath).size;
          }
        } catch (e) { }
      }
    } catch (e) { }
    return size;
  }

  ipcMain.handle('get-storage-info', () => {
    try {
      const userDataPath = app.getPath('userData');
      const appInstallPath = path.dirname(app.getPath('exe'));

      // 1. Laptop Drive Storage via fs.statfsSync
      let totalGB = 0;
      let freeGB = 0;
      let usedGB = 0;
      let usedPercent = 0;

      if (fs.statfsSync) {
        const stats = fs.statfsSync(userDataPath);
        const totalBytes = stats.bsize * stats.blocks;
        const freeBytes = stats.bsize * stats.bfree;
        const usedBytes = totalBytes - freeBytes;
        totalGB = Number((totalBytes / (1024 ** 3)).toFixed(1));
        freeGB = Number((freeBytes / (1024 ** 3)).toFixed(1));
        usedGB = Number((usedBytes / (1024 ** 3)).toFixed(1));
        usedPercent = totalBytes > 0 ? Number(((usedBytes / totalBytes) * 100).toFixed(1)) : 0;
      }

      // 2. ClueAI Software Installation & UserData Breakdown
      const userDataBytes = getDirectorySize(userDataPath);
      let appBytes = 0;
      if (app.isPackaged) {
        appBytes = getDirectorySize(appInstallPath);
      } else {
        appBytes = 820 * 1024 * 1024;
      }

      const softwareSizeMB = Math.round(appBytes / (1024 ** 2));
      const softwareStorageFormatted = softwareSizeMB >= 1024 ? (softwareSizeMB / 1024).toFixed(1) + ' GB' : softwareSizeMB + ' MB';

      const userDataSizeMB = Math.round(userDataBytes / (1024 ** 2));
      const userDataStorageFormatted = userDataSizeMB >= 1024 ? (userDataSizeMB / 1024).toFixed(1) + ' GB' : userDataSizeMB + ' MB';

      const totalClueBytes = userDataBytes + appBytes;
      const appSizeMB = Math.round(totalClueBytes / (1024 ** 2));
      let appStorageFormatted = appSizeMB >= 1024 ? (appSizeMB / 1024).toFixed(2) + ' GB' : appSizeMB + ' MB';

      const isFilling = usedPercent >= 90;
      const isFull = usedPercent >= 98 || (totalGB > 0 && freeGB < 0.8);

      return {
        appSizeMB,
        appStorageFormatted,
        softwareSizeMB,
        softwareStorageFormatted,
        userDataSizeMB,
        userDataStorageFormatted,
        totalStorageGB: totalGB,
        freeStorageGB: freeGB,
        usedStorageGB: usedGB,
        usedPercent,
        isFilling,
        isFull
      };
    } catch (err) {
      console.warn('get-storage-info error:', err.message);
      return {
        appSizeMB: 875,
        appStorageFormatted: '875 MB',
        softwareSizeMB: 830,
        softwareStorageFormatted: '830 MB',
        userDataSizeMB: 45,
        userDataStorageFormatted: '45 MB',
        totalStorageGB: 500,
        freeStorageGB: 150,
        usedStorageGB: 350,
        usedPercent: 70,
        isFilling: false,
        isFull: false
      };
    }
  });

  ipcMain.handle('clear-clueai-cache', () => {
    try {
      const userDataPath = app.getPath('userData');
      const cacheFolders = ['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'blob_storage'];
      for (const folder of cacheFolders) {
        const p = path.join(userDataPath, folder);
        try {
          if (fs.existsSync(p)) {
            fs.rmSync(p, { recursive: true, force: true });
          }
        } catch (e) { }
      }
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('delete-user-data', async () => {
    try {
      const userDataPath = app.getPath('userData');

      // Clear session web storage (IndexedDB, LocalStorage, Cookies, etc.)
      try {
        const ses = session.defaultSession;
        if (ses && ses.clearStorageData) {
          await ses.clearStorageData({
            storages: ['appcache', 'cookies', 'filesystem', 'indexdb', 'localstorage', 'shadercache', 'websql', 'serviceworkers', 'cachestorage']
          });
        }
      } catch (e) { }

      const targetFolders = [
        'Cache',
        'Code Cache',
        'GPUCache',
        'DawnGraphiteCache',
        'DawnWebGPUCache',
        'blob_storage',
        'Local Storage',
        'IndexedDB',
        'Session Storage',
        'logs',
        'Crashpad'
      ];

      for (const folder of targetFolders) {
        const p = path.join(userDataPath, folder);
        try {
          if (fs.existsSync(p)) {
            fs.rmSync(p, { recursive: true, force: true });
          }
        } catch (e) { }
      }

      return { success: true };
    } catch (err) {
      console.warn('delete-user-data error:', err.message);
      return { success: false, error: err.message };
    }
  });

  let snipWindow = null;

  ipcMain.handle('start-snipping', async (event, sourceId) => {
    try {
      if (snipWindow) return; // Already snipping

      const { screen } = require('electron');
      const primaryDisplay = screen.getPrimaryDisplay();
      const scaleFactor = primaryDisplay.scaleFactor;
      const { x, y, width, height } = primaryDisplay.bounds;

      const physicalWidth = Math.round(width * scaleFactor);
      const physicalHeight = Math.round(height * scaleFactor);

      // STEP 1: Capture screen FIRST, while everything looks normal.
      // This avoids any OS-level window focus change before capture.
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: physicalWidth, height: physicalHeight },
        fetchWindowIcons: false
      });

      let targetSource = sources.find(s => s.id === sourceId) || sources[0];
      if (!targetSource) return null;

      const base64Image = targetSource.thumbnail.toDataURL();

      // STEP 2: NOW hide the main window — after capture is already done.
      if (mainWindow && !mainWindow.isMinimized()) {
        mainWindow.setOpacity(0);
      }

      snipWindow = new BrowserWindow({
        x: x,
        y: y,
        width: width,
        height: height,
        frame: false,
        transparent: true,
        alwaysOnTop: true,
        focusable: true,
        skipTaskbar: true,
        show: false,
        type: 'toolbar',
        enableLargerThanScreen: true,
        roundedCorners: false,
        hasShadow: false,
        thickFrame: false,
        webPreferences: {
          nodeIntegration: true,
          contextIsolation: false
        }
      });

      snipWindow.setAlwaysOnTop(true, 'screen-saver');
      // Critical: snip window must also be content-protected
      applyStealthProtection(snipWindow, isStealthMode);
      snipWindow.loadFile(path.join(__dirname, 'snipping.html'));

      // Instant Escape cancellation hook at the window level
      snipWindow.webContents.on('before-input-event', (event, input) => {
        if (input.key === 'Escape') {
          event.preventDefault();
          if (snipWindow) { snipWindow.close(); snipWindow = null; }
          if (mainWindow) mainWindow.setOpacity(1);
        }
      });

      snipWindow.webContents.once('did-finish-load', () => {
        snipWindow.show();
        snipWindow.focus();
        snipWindow.webContents.send('snip-image', base64Image);
      });

      return new Promise((resolve) => {
        // Auto-abort after 15 seconds to prevent freezing
        const timeout = setTimeout(() => {
          if (snipWindow) { snipWindow.close(); snipWindow = null; }
          if (mainWindow) mainWindow.setOpacity(1);
          resolve(null);
        }, 15000);

        ipcMain.once('snip-complete', (e, b64) => {
          clearTimeout(timeout);
          if (snipWindow) { snipWindow.close(); snipWindow = null; }
          if (mainWindow) mainWindow.setOpacity(1);
          resolve(b64);
        });

        ipcMain.once('snip-cancel', () => {
          clearTimeout(timeout);
          if (snipWindow) { snipWindow.close(); snipWindow = null; }
          if (mainWindow) mainWindow.setOpacity(1);
          resolve(null);
        });

        snipWindow.on('closed', () => {
          clearTimeout(timeout);
          snipWindow = null;
          if (mainWindow) mainWindow.setOpacity(1);
          resolve(null);
        });
      });

    } catch (err) {
      console.error('Snipping error:', err);
      if (snipWindow) { snipWindow.close(); snipWindow = null; }
      if (mainWindow) mainWindow.setOpacity(1);
      return null;
    }
  });

  // Automatically allow media access
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    if (permission === 'media') {
      callback(true);
    } else {
      callback(false);
    }
  });
  session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    if (permission === 'media') {
      return true;
    }
    return false;
  });

  // In production, load the built index.html. In dev, load Vite's dev server.
  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL) => {
    console.error('Failed to load URL:', errorCode, errorDescription, validatedURL);
    if (app.isPackaged) {
      mainWindow.loadFile(path.join(app.getAppPath(), 'dist/index.html')).catch(() => { });
    }
  });

  if (app.isPackaged) {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  } else {
    mainWindow.loadURL(DEV_SERVER_URL);
  }
}

app.on('second-instance', (event, commandLine, workingDirectory) => {
  // Bring active window to front and focus immediately
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.setIgnoreMouseEvents(false);
    mainWindow.setAlwaysOnTop(true, 'screen-saver', 1);
    applyStealthProtection(mainWindow, isStealthMode);
    mainWindow.webContents.send('window-shown');
    mainWindow.focus();
  }
});

app.whenReady().then(() => {
  createWindow();

  // Fast startup background update check (300ms) for instant realtime update availability
  setTimeout(() => {
    try {
      const updater = getAutoUpdater();
      if (updater) {
        updater.checkForUpdates().catch(e => console.warn('Quiet update check notice:', e.message));
      }
    } catch (e) { }
  }, 300);

    globalShortcut.register('CommandOrControl+Shift+K', () => {
      try {
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (!mainWindow.isVisible() || mainWindow.isMinimized()) {
            try {
              if (mainWindow.isMinimized()) mainWindow.restore();
            } catch (e) { }
            mainWindow.show();
            try { mainWindow.setIgnoreMouseEvents(false); } catch (e) { }
            try { mainWindow.setAlwaysOnTop(true, 'screen-saver', 1); } catch (e) { }
            applyStealthProtection(mainWindow, isStealthMode);
            try { mainWindow.focus(); } catch (e) { }
            try { mainWindow.webContents.send('window-shown'); } catch (e) { }
            if (hotkeysActive) {
              registerAllHotkeys();
            }
          } else {
            mainWindow.hide();
          }
        }
      } catch (err) {
        console.warn('CommandOrControl+Shift+K handler non-fatal notice:', err.message);
      }
    });

    registerRestartShortcut();
    registerCloseShortcut();
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
