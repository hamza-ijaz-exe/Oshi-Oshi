'use strict';
/**
 * Oshi Oshi desktop shell.
 *
 * Deliberately dumb: it only knows the server URL, fullscreen, retry and
 * updates. Every piece of game UI lives on the server, so deploying a game
 * update means players get it on their next launch with no re-install.
 */
const { app, BrowserWindow, session, ipcMain, shell, Menu, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const http = require('http');

const APP_KEY = 'oshi-oshi-native-client-2026-v1';
const USER_DIR = path.join(app.getPath('userData'), 'Oshi Oshi');
const BUNDLED_CONFIG = path.join(__dirname, '..', 'config.json');

let mainWindow = null;
let offlineWindow = null;
let config = null;
let latestVersion = null;
let updater = null;
let updateState = { status: 'idle', version: '', percent: 0, error: '' };

function broadcastUpdateState(patch) {
  updateState = { ...updateState, ...patch };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('shell:update-state', updateState);
  }
  return updateState;
}

// ---------------------------------------------------------------------------
// Config: --url flag > %APPDATA%\Oshi Oshi\config.json > bundled template
// ---------------------------------------------------------------------------
function readConfig() {
  const args = process.argv.slice(1);
  const flag = args.find((arg) => arg.startsWith('--url='));
  const bundled = JSON.parse(fs.readFileSync(BUNDLED_CONFIG, 'utf8'));

  try {
    fs.mkdirSync(USER_DIR, { recursive: true });
  } catch (_) { /* read-only profile */ }

  const userConfigPath = path.join(USER_DIR, 'config.json');
  let userConfig = {};
  if (fs.existsSync(userConfigPath)) {
    try {
      userConfig = JSON.parse(fs.readFileSync(userConfigPath, 'utf8'));
    } catch (error) {
      console.error('config.json is malformed, falling back to defaults:', error.message);
    }
  } else {
    try {
      fs.writeFileSync(userConfigPath, JSON.stringify(bundled, null, 2));
      userConfig = {};
    } catch (_) { /* keep defaults */ }
  }

  const merged = { ...bundled, ...userConfig };
  if (flag) merged.appUrl = flag.slice('--url='.length);
  return merged;
}

// ---------------------------------------------------------------------------
// Native-shell identity: the server blocks every browser/curl request unless it
// sees this key, so the whole app (and its sub-resources) carries it.
// ---------------------------------------------------------------------------
function attachAppHeaders() {
  const ses = session.fromPartition('persist:oshi');
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    details.requestHeaders['X-Oshi-App-Key'] = APP_KEY;
    details.requestHeaders['X-Oshi-Client'] = 'electron';
    callback({ requestHeaders: details.requestHeaders });
  });
  return ses;
}

function clearShellCaches(ses) {
  // The service worker would pin stale assets and defeat live updates; the
  // native shell manages its own cache instead. Also drop the HTTP disk cache:
  // older servers sent max-age=1h for JS/CSS, so a client could keep running
  // stale UI for an hour after a deploy even on a fresh launch.
  // Cookies/localStorage survive so nobody gets logged out.
  return Promise.allSettled([
    ses.clearCache(),
    ses.clearStorageData({ storages: ['serviceworkers', 'cachestorage'] })
  ]);
}

// ---------------------------------------------------------------------------
// Version polling -> soft "update available" signal to the page
// ---------------------------------------------------------------------------
function fetchJson(url, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http;
    const request = lib.get(url, (response) => {
      let body = '';
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (error) { reject(error); }
      });
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error('timeout')));
    request.on('error', reject);
  });
}

async function pollServerVersion() {
  if (!config?.appUrl) return;
  try {
    const data = await fetchJson(`${config.appUrl.replace(/\/$/, '')}/api/version`);
    latestVersion = data;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('shell:version', data);
    }
  } catch (_) {
    /* silent: never block the player over a version probe */
  }
}

// ---------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------
async function createMainWindow() {
  const ses = attachAppHeaders();
  await clearShellCaches(ses);

  mainWindow = new BrowserWindow({
    show: false,
    fullscreen: true,
    autoHideMenuBar: true,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#0d0f14',
    title: 'Oshi Oshi',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      partition: 'persist:oshi',
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      devTools: Boolean(config.allowDevTools)
    }
  });

  Menu.setApplicationMenu(null);

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('did-fail-load', (_event, code, description, isMainFrame) => {
    if (!isMainFrame || code === -3) return; // -3 = aborted (navigation swap)
    showOffline(description);
  });

  mainWindow.webContents.on('did-finish-load', () => {
    if (offlineWindow && !offlineWindow.isDestroyed()) offlineWindow.close();
    offlineWindow = null;
    pollServerVersion();
  });

  mainWindow.on('enter-full-screen', () => broadcastFullscreen(true));
  mainWindow.on('leave-full-screen', () => broadcastFullscreen(false));

  mainWindow.on('close', (event) => {
    if (config.confirmQuit && !app.isQuitting && updateState.status !== 'installing') {
      event.preventDefault();
      dialog.showMessageBox(mainWindow, {
        type: 'question',
        buttons: ['Quit', 'Stay'],
        defaultId: 1,
        cancelId: 1,
        title: 'Oshi Oshi',
        message: 'Quit the game?',
        detail: 'Your progress is saved on the server.'
      }).then(({ response }) => {
        if (response === 0) { app.isQuitting = true; app.quit(); }
      });
    }
  });

  mainWindow.loadURL(config.appUrl);
  return mainWindow;
}

function broadcastFullscreen(active) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('shell:fullscreen', active);
  }
}

function showOffline(reason) {
  if (offlineWindow && !offlineWindow.isDestroyed()) { offlineWindow.focus(); return; }
  offlineWindow = new BrowserWindow({
    width: 520,
    height: 360,
    resizable: false,
    autoHideMenuBar: true,
    backgroundColor: '#0d0f14',
    title: 'Oshi Oshi — offline',
    parent: mainWindow || undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  });
  offlineWindow.setMenu(null);
  offlineWindow.loadFile(path.join(__dirname, 'offline.html'), {
    query: { reason: String(reason || 'Cannot reach the game server').slice(0, 120) }
  });
  offlineWindow.on('closed', () => { offlineWindow = null; });
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------
ipcMain.handle('shell:enter', () => {
  if (!mainWindow) createMainWindow();
  return true;
});

ipcMain.handle('shell:retry', () => {
  if (offlineWindow && !offlineWindow.isDestroyed()) offlineWindow.close();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.loadURL(config.appUrl);
    return true;
  }
  createMainWindow();
  return true;
});

ipcMain.handle('shell:toggle-fullscreen', () => {
  if (!mainWindow) return false;
  const next = !mainWindow.isFullScreen();
  mainWindow.setFullScreen(next);
  return next;
});

ipcMain.handle('shell:fullscreen-state', () => Boolean(mainWindow && mainWindow.isFullScreen()));

// Best-effort presence drop so the moderation console drops the "online" dot
// immediately on close instead of waiting for the server-side TTL.
function notifyLeave() {
  if (!mainWindow || mainWindow.isDestroyed()) return Promise.resolve();
  try {
    return mainWindow.webContents.executeJavaScript(
      'window.oshiLeave && window.oshiLeave()'
    ).catch(() => {});
  } catch (_) {
    return Promise.resolve();
  }
}

// Topbar ✕ button: mark as a deliberate quit (skips the confirm dialog) and
// tell the page to drop its online presence before the window goes away.
ipcMain.handle('shell:minimize', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
  return true;
});
ipcMain.handle('shell:quit', async () => {
  await notifyLeave();
  app.isQuitting = true;
  app.quit();
  return true;
});
ipcMain.handle('shell:version', () => latestVersion);
ipcMain.handle('shell:update-state', () => updateState);
ipcMain.handle('shell:config', () => ({ appUrl: config.appUrl, allowDevTools: Boolean(config.allowDevTools) }));

ipcMain.handle('shell:open-config', () => {
  try { shell.openPath(path.join(USER_DIR, 'config.json')); } catch (_) {}
  return true;
});

ipcMain.handle('shell:retry-update', async () => {
  if (!updater) return false;
  broadcastUpdateState({ status: 'available', error: '', percent: 0 });
  try {
    await updater.checkForUpdates();
    return true;
  } catch (error) {
    console.error('update check failed:', error?.message || error);
    broadcastUpdateState({ status: 'error', error: error?.message || 'Could not reach the update server.' });
    return false;
  }
});

ipcMain.handle('shell:install-update', async () => {
  if (!updater) return false;
  try {
    // Tell the page to show "Installing update, please wait..." for a moment,
    // then quit into the silent NSIS installer, which relaunches the app.
    broadcastUpdateState({ status: 'installing', percent: 100, error: '' });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    app.isQuitting = true;
    updater.quitAndInstall(true, true);
    return true;
  } catch (error) {
    console.error('update install failed:', error.message);
    broadcastUpdateState({ status: 'error', error: error?.message || 'Install failed.' });
    return false;
  }
});

// ---------------------------------------------------------------------------
// Auto-update (electron-updater against GitHub Releases)
// ---------------------------------------------------------------------------
function setupUpdates() {
  if (!config.updates?.enabled) return;
  try {
    const { autoUpdater } = require('electron-updater');
    updater = autoUpdater;
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.logger = null;
    autoUpdater.on('update-available', (info) => {
      broadcastUpdateState({
        status: 'available',
        version: info?.version || '',
        percent: 0,
        error: ''
      });
    });
    autoUpdater.on('download-progress', (progress) => {
      const percent = Math.max(0, Math.min(100, Number(progress?.percent) || 0));
      broadcastUpdateState({ status: 'downloading', percent });
    });
    autoUpdater.on('update-downloaded', (info) => {
      broadcastUpdateState({
        status: 'downloaded',
        version: info?.version || updateState.version || '',
        percent: 100,
        error: ''
      });
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('shell:update-ready', { version: info?.version || '' });
      }
    });
    autoUpdater.on('update-not-available', () => {
      if (updateState.status === 'idle') return;
      if (updateState.status === 'available' || updateState.status === 'downloading') {
        broadcastUpdateState({ status: 'idle', percent: 0, error: '' });
      }
    });
    autoUpdater.on('error', (error) => {
      // A broken update feed must never break the game; only surface an error
      // after an update was actually found (otherwise silent background check).
      console.error('auto-updater:', error?.message || error);
      if (['available', 'downloading', 'downloaded'].includes(updateState.status)) {
        broadcastUpdateState({
          status: 'error',
          error: error?.message || 'The update could not be downloaded.'
        });
      }
    });
    autoUpdater.checkForUpdates().catch(() => {});
    setInterval(() => autoUpdater.checkForUpdates().catch(() => {}), 10 * 60 * 1000).unref?.();
  } catch (error) {
    console.error('updater unavailable:', error.message);
  }
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    config = readConfig();
    createMainWindow();
    setupUpdates();
    setInterval(pollServerVersion, 5 * 60 * 1000).unref?.();
    app.on('browser-window-focus', pollServerVersion);
  });

  app.on('before-quit', () => { notifyLeave(); app.isQuitting = true; });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && !mainWindow) createMainWindow();
  });
}
