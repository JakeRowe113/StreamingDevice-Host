const { app, BrowserWindow, session, ipcMain } = require('electron');
const updater = require('./updater');

// Enable full gamepad, HID, and media playback support for Linux/LightDM kiosk
app.commandLine.appendSwitch('enable-features', 'GamepadButtonAxisEvents');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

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

function createWindow () {
  configurePermissions(session.defaultSession);

  const mainWindow = new BrowserWindow({
    kiosk: true,              // Locks to full screen
    autoHideMenuBar: true,    // Hides the top menu
    alwaysOnTop: true,        // Prevents other windows from overlapping
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      webviewTag: true
    }
  });

  mainWindow.webContents.on('did-attach-webview', (_event, wc) => {
    configurePermissions(wc.session);
  });

  mainWindow.loadFile('index.html');
}

let startupSoundPlayed = false;

app.whenReady().then(async () => {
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

  ipcMain.handle('restart-app', () => {
    app.relaunch();
    app.exit(0);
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

  createWindow();
});

// Quit when all windows are closed
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
