const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { app, BrowserWindow, session, ipcMain } = require('electron');
const updater = require('./updater');

// Enable full gamepad, HID, and media playback support for Linux/LightDM kiosk
app.commandLine.appendSwitch('enable-features', 'GamepadButtonAxisEvents');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function configurePermissions(ses) {
  if (!ses) return;
  const allowedPermissions = new Set([
    'hid',
    'usb',
    'serial',
    'bluetooth',
    'BluetoothScanning',
    'media',
    'pointerLock',
    'fullscreen'
  ]);

  ses.setPermissionCheckHandler((webContents, permission) => {
    if (allowedPermissions.has(permission)) return true;
    return true;
  });

  ses.setPermissionRequestHandler((webContents, permission, callback) => {
    callback(true);
  });

  if (typeof ses.setDevicePermissionHandler === 'function') {
    ses.setDevicePermissionHandler(() => true);
  }
}

let mainWindow = null;

function createWindow () {
  configurePermissions(session.defaultSession);

  mainWindow = new BrowserWindow({
    kiosk: true,              // Locks to full screen
    autoHideMenuBar: true,    // Hides the top menu
    alwaysOnTop: true,        // Prevents other windows from overlapping
    backgroundColor: '#000000',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      webviewTag: true
    }
  });

  function attachRemoteKeyIntercept(wc, isGuestWebview) {
    if (!wc) return;
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const key = input.key || '';
      const code = input.code || '';

      const isHomeKey =
        key === 'BrowserHome' || code === 'BrowserHome' ||
        key === 'GoHome' || key === 'XF86HomePage' || key === 'ACHome' ||
        (key === 'Home' && (input.alt || isGuestWebview));

      const isBackKey =
        key === 'BrowserBack' || code === 'BrowserBack' ||
        key === 'GoBack' || key === 'XF86Back' ||
        (key === 'ArrowLeft' && input.alt);

      if (isHomeKey) {
        event.preventDefault();
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('remote-nav-action', 'home');
        }
        return;
      }

      if (isBackKey) {
        event.preventDefault();
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('remote-nav-action', 'back');
        }
        return;
      }

      if (isGuestWebview) {
        if (key === 'AudioVolumeUp' || code === 'AudioVolumeUp') {
          event.preventDefault();
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('remote-nav-action', 'volume-up');
        } else if (key === 'AudioVolumeDown' || code === 'AudioVolumeDown') {
          event.preventDefault();
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('remote-nav-action', 'volume-down');
        } else if (key === 'AudioVolumeMute' || code === 'AudioVolumeMute') {
          event.preventDefault();
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('remote-nav-action', 'volume-mute');
        }
      }
    });

    if (isGuestWebview) {
      // Many 2.4GHz USB TV remotes send Right-Click for the Back button
      wc.on('context-menu', (event) => {
        event.preventDefault();
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('remote-nav-action', 'back');
        }
      });
    }
  }

  attachRemoteKeyIntercept(mainWindow.webContents, false);

  mainWindow.on('app-command', (_event, cmd) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (cmd === 'browser-home') {
      mainWindow.webContents.send('remote-nav-action', 'home');
    } else if (cmd === 'browser-backward') {
      mainWindow.webContents.send('remote-nav-action', 'back');
    }
  });

  mainWindow.webContents.on('did-attach-webview', (_event, wc) => {
    configurePermissions(wc.session);
    attachRemoteKeyIntercept(wc, true);
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.loadFile(path.join(__dirname, 'index.html'));
}

function runXrandrBoot(args) {
  const env = Object.assign({}, process.env);
  if (!env.DISPLAY) env.DISPLAY = ':0';
  if (!env.XAUTHORITY) {
    const homeXauth = path.join(os.homedir(), '.Xauthority');
    if (fs.existsSync(homeXauth)) env.XAUTHORITY = homeXauth;
  }
  return new Promise((resolve) => {
    execFile('xrandr', args, { timeout: 3000, env }, (error) => {
      resolve(!error);
    });
  });
}

async function applySavedDisplaySettings() {
  if (process.platform !== 'linux') return;
  try {
    const settingsPath = path.join(os.homedir(), '.config', 'streaming-device', 'settings.json');
    if (!fs.existsSync(settingsPath)) return;
    const saved = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    if (!saved || typeof saved !== 'object') return;

    const output = (saved.system_display_output || '').trim();
    const mode = (saved.system_display_mode_name || saved.system_display_res || '').trim();
    const rate = (saved.system_display_rate || '').trim();
    const orient = (saved.system_display_orientation || 'normal').trim();
    if (!output || !mode || output === 'Primary-Display') return;

    const baseArgs = ['--output', output, '--mode', mode];
    const fullArgs = [...baseArgs];
    if (rate) fullArgs.push('--rate', rate);
    if (orient && orient !== 'normal') fullArgs.push('--rotate', orient);

    let ok = await runXrandrBoot(fullArgs);
    if (!ok && rate) {
      const noRateArgs = (orient && orient !== 'normal') ? [...baseArgs, '--rotate', orient] : baseArgs;
      ok = await runXrandrBoot(noRateArgs);
    }
    if (!ok && orient && orient !== 'normal') {
      await runXrandrBoot(baseArgs);
    }
  } catch (e) {
    console.warn('Boot display settings restore skipped:', e.message);
  }
}

let startupSoundPlayed = false;
let startupBootConsumed = false;

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return;

  ipcMain.on('consume-startup-boot', (event) => {
    if (startupBootConsumed) {
      event.returnValue = false;
      return;
    }
    startupBootConsumed = true;
    event.returnValue = true;
  });

  ipcMain.handle('consume-startup-sound', () => {
    if (startupSoundPlayed) return false;
    startupSoundPlayed = true;
    return true;
  });

  ipcMain.handle('clear-app-cache', async () => {
    const ses = session.defaultSession;
    const beforeBytes = await ses.getCacheSize().catch(() => 0);
    await ses.clearCache().catch(() => {});
    await ses.clearStorageData({
      storages: ['appcache', 'shadercache', 'cachestorage', 'serviceworkers']
    }).catch(() => {});
    const afterBytes = await ses.getCacheSize().catch(() => 0);
    return { clearedBytes: Math.max(0, beforeBytes - afterBytes), beforeBytes, afterBytes };
  });

  ipcMain.handle('restart-app', async (_event, options = {}) => {
    const needsRelaunch = !!(options && options.relaunchProcess);

    // When main.js didn't change, reload the window in-place so LightDM/Openbox never drops to a black desktop
    if (!needsRelaunch) {
      try {
        await session.defaultSession.clearCache();
      } catch (e) {}
      const targetWin = (mainWindow && !mainWindow.isDestroyed())
        ? mainWindow
        : BrowserWindow.getAllWindows()[0];
      if (targetWin && !targetWin.isDestroyed()) {
        await targetWin.loadFile(path.join(__dirname, 'index.html'));
        return { ok: true, mode: 'reload' };
      }
      createWindow();
      return { ok: true, mode: 'recreate' };
    }

    // Main process changed: finish IPC response first, then relaunch with cwd pinned to __dirname
    setTimeout(() => {
      app.relaunch({ cwd: __dirname });
      app.quit();
      setTimeout(() => app.exit(0), 2000);
    }, 150);
    return { ok: true, mode: 'relaunch' };
  });

  // Optional automatic GitHub fast-forward update on boot (only if enabled & working tree is clean)
  try {
    const cfg = updater.loadConfig();
    if (cfg.autoUpdateOnBoot) {
      const local = await updater.getLocalRepoStatus();
      if (local.isClean) {
        await updater.installUpdate({ forceStashLocal: false });
      }
    }
  } catch (e) {
    console.warn('Boot auto-update skipped:', e.message);
  }

  // Re-apply saved display resolution, refresh rate, and orientation on every LightDM/system boot
  await applySavedDisplaySettings();

  createWindow();
});

// Quit when all windows are closed
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
