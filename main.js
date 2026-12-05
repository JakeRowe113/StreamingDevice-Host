const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');
const { app, BrowserWindow, session, ipcMain, components } = require('electron');
const updater = require('./updater');
const plugins = require('./plugins');
const { createPhoneRemoteServer } = require('./remote/remote-server');

// Enable full gamepad, HID, and media playback support for Linux/LightDM kiosk
// Note: Do NOT enable PlatformHEVCDecoderSupport on Linux where VA-API may fail —
// otherwise Disney+/Prime Video serve HEVC streams that fail with "Video Unavailable".
app.commandLine.appendSwitch('enable-features', 'GamepadButtonAxisEvents');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// Allow CastLabs Widevine CDM on Linux without EVS/VMP binary signing
app.commandLine.appendSwitch('no-verify-widevine-cdm');

// Strip "Electron" & app name from default User-Agent so Disney+, Hulu, Netflix, Max, etc. don't reject the player
const CHROME_VER = (process.versions && process.versions.chrome) ? process.versions.chrome : '134.0.0.0';
const CHROME_MAJOR = CHROME_VER.split('.')[0] || '134';
const CLEAN_CHROME_UA = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_VER} Safari/537.36`;
const CHROME_SEC_CH_UA = `"Google Chrome";v="${CHROME_MAJOR}", "Chromium";v="${CHROME_MAJOR}", "Not_A Brand";v="24"`;
app.userAgentFallback = CLEAN_CHROME_UA;

// Fallback: if not running CastLabs Widevine Electron, auto-load system Widevine CDM (from Chrome/Chromium) if installed
if (!components && process.platform === 'linux') {
  const archDir = process.arch === 'arm64' ? 'linux_arm64' : 'linux_x64';
  const cdmCandidates = [
    path.join(os.homedir(), '.config', 'streaming-device', 'widevine', '_platform_specific', archDir, 'libwidevinecdm.so'),
    path.join(os.homedir(), '.config', 'streaming-device', 'widevine', 'libwidevinecdm.so'),
    `/opt/google/chrome/WidevineCdm/_platform_specific/${archDir}/libwidevinecdm.so`,
    `/opt/google/chrome-beta/WidevineCdm/_platform_specific/${archDir}/libwidevinecdm.so`,
    `/opt/brave.com/brave/WidevineCdm/_platform_specific/${archDir}/libwidevinecdm.so`,
    `/usr/lib/chromium/WidevineCdm/_platform_specific/${archDir}/libwidevinecdm.so`,
    `/usr/lib/chromium-browser/WidevineCdm/_platform_specific/${archDir}/libwidevinecdm.so`,
    `/usr/lib64/chromium-browser/WidevineCdm/_platform_specific/${archDir}/libwidevinecdm.so`
  ];
  const foundCdm = cdmCandidates.find(p => {
    try { return fs.existsSync(p); } catch (e) { return false; }
  });
  if (foundCdm) {
    let cdmVersion = '4.10.2830.0';
    try {
      const manifestCandidates = [
        path.join(path.dirname(foundCdm), '..', '..', 'manifest.json'),
        path.join(path.dirname(foundCdm), 'manifest.json')
      ];
      for (const mf of manifestCandidates) {
        if (fs.existsSync(mf)) {
          const parsed = JSON.parse(fs.readFileSync(mf, 'utf8'));
          if (parsed && parsed.version) { cdmVersion = String(parsed.version); break; }
        }
      }
    } catch (e) {}
    app.commandLine.appendSwitch('widevine-cdm-path', foundCdm);
    app.commandLine.appendSwitch('widevine-cdm-version', cdmVersion);
  }
}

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

const configuredSessions = new WeakSet();

function configurePermissions(ses) {
  if (!ses || configuredSessions.has(ses)) return;
  configuredSessions.add(ses);
  const allowedPermissions = new Set([
    'hid',
    'usb',
    'serial',
    'bluetooth',
    'BluetoothScanning',
    'media',
    'mediaKeySystem',
    'pointerLock',
    'fullscreen'
  ]);

  ses.setUserAgent(CLEAN_CHROME_UA);

  // Ensure Sec-CH-UA & User-Agent headers match official Linux Google Chrome consistently
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = details.requestHeaders || {};
    const uaKey = Object.keys(headers).find(k => k.toLowerCase() === 'user-agent') || 'User-Agent';
    const ua = headers[uaKey] || '';
    if (!ua.includes('SMART-TV') && (ua.includes('Electron') || ua.includes('streaming-device-host'))) {
      headers[uaKey] = CLEAN_CHROME_UA;
    }

    const secChUaKey = Object.keys(headers).find(k => k.toLowerCase() === 'sec-ch-ua');
    if (secChUaKey && !/Google Chrome/i.test(headers[secChUaKey] || '')) {
      headers[secChUaKey] = CHROME_SEC_CH_UA;
    }

    const fullListKey = Object.keys(headers).find(k => k.toLowerCase() === 'sec-ch-ua-full-version-list');
    if (fullListKey && !/Google Chrome/i.test(headers[fullListKey] || '')) {
      headers[fullListKey] = `"Google Chrome";v="${CHROME_VER}", "Chromium";v="${CHROME_VER}", "Not_A Brand";v="24.0.0.0"`;
    }

    callback({ requestHeaders: headers });
  });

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
let activeGuestWebContents = null;
let viewerFlyoutOpen = false;
let phoneRemoteServer = null;
const phoneCursor = { x: 640, y: 360, initialized: false };

function getPhoneInputTarget(x) {
  if (activeGuestWebContents && !activeGuestWebContents.isDestroyed()) {
    if (viewerFlyoutOpen && typeof x === 'number' && x < 96) {
      return mainWindow.webContents;
    }
    return activeGuestWebContents;
  }
  return mainWindow.webContents;
}

function isOnLoginScreen() {
  if (!mainWindow || mainWindow.isDestroyed()) return true;
  try {
    const curUrl = mainWindow.webContents.getURL() || '';
    return /\/profiles\/profiles\.html/i.test(curUrl);
  } catch (e) {
    return false;
  }
}

function runXdotool(args) {
  if (process.platform !== 'linux') return;
  try {
    execFile('xdotool', args, { env: getLinuxGuiEnv(), timeout: 1500 }, () => {});
  } catch (e) {}
}

function stopActivePluginSync() {
  const hadPlugin = Boolean(activePluginProc || activePluginSpec);
  const spec = activePluginSpec;
  const proc = activePluginProc;
  try {
    if (spec && spec.flatpakAppId) {
      execFile('flatpak', ['kill', spec.flatpakAppId], { timeout: 3000 }, () => {});
    }
    if (proc) proc.kill('SIGTERM');
  } catch (e) {}
  restoreKioskAfterPlugin();
  return hadPlugin;
}

function handlePhoneRemoteInput(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const hostWc = mainWindow.webContents;
  if (!hostWc || hostWc.isDestroyed()) return;
  const inNativeApp = Boolean(activePluginProc || activePluginSpec);

  try {
    if (msg.type === 'nav') {
      const action = String(msg.action || '');

      // Home: if a native plugin / Chrome Kiosk (e.g. Disney+) is active, kill it and return Home
      if (action === 'home') {
        if (inNativeApp) {
          stopActivePluginSync();
          if (!isOnLoginScreen()) {
            mainWindow.loadFile(path.join(__dirname, 'index.html')).catch(() => {});
          }
          return;
        }
        if (isOnLoginScreen()) return;
        hostWc.send('remote-nav-action', 'home');
        return;
      }

      if (['volume-up', 'volume-down', 'volume-mute'].includes(action)) {
        hostWc.send('remote-nav-action', action);
        return;
      }

      if (action === 'back') {
        if (inNativeApp) {
          runXdotool(['key', 'Escape']);
          return;
        }
        hostWc.send('remote-nav-action', 'back');
        return;
      }

      if (inNativeApp) {
        const xdoMap = {
          up: 'Up',
          down: 'Down',
          left: 'Left',
          right: 'Right',
          enter: 'Return',
          'play-pause': 'space'
        };
        if (xdoMap[action]) runXdotool(['key', xdoMap[action]]);
        return;
      }

      const keyMap = {
        up: 'Up',
        down: 'Down',
        left: 'Left',
        right: 'Right',
        enter: 'Return',
        'play-pause': 'Space'
      };
      const keyCode = keyMap[action];
      if (keyCode) {
        try { if (!mainWindow.isFocused()) mainWindow.focus(); } catch (e) {}
        const targetWc = getPhoneInputTarget();
        if (targetWc !== hostWc && typeof targetWc.focus === 'function') {
          try { targetWc.focus(); } catch (e) {}
        }
        targetWc.sendInputEvent({ type: 'keyDown', keyCode });
        if (keyCode === 'Space') targetWc.sendInputEvent({ type: 'char', keyCode: ' ' });
        targetWc.sendInputEvent({ type: 'keyUp', keyCode });
      }
      return;
    }

    if (msg.type === 'mouse') {
      if (inNativeApp) {
        if (msg.action === 'move') {
          const dx = Math.round(Number(msg.dx) || 0);
          const dy = Math.round(Number(msg.dy) || 0);
          if (dx !== 0 || dy !== 0) runXdotool(['mousemove_relative', '--', String(dx), String(dy)]);
        } else if (msg.action === 'click') {
          runXdotool(['click', msg.button === 'right' ? '3' : '1']);
        } else if (msg.action === 'scroll') {
          const dy = Number(msg.dy) || 0;
          if (dy !== 0) runXdotool(['click', dy > 0 ? '4' : '5']);
        }
        return;
      }

      const [w, h] = mainWindow.getContentSize();
      if (!phoneCursor.initialized) {
        phoneCursor.x = Math.round(w / 2);
        phoneCursor.y = Math.round(h / 2);
        phoneCursor.initialized = true;
      }
      if (msg.action === 'move') {
        const dx = Number(msg.dx) || 0;
        const dy = Number(msg.dy) || 0;
        phoneCursor.x = Math.max(0, Math.min(w - 1, Math.round(phoneCursor.x + dx)));
        phoneCursor.y = Math.max(0, Math.min(h - 1, Math.round(phoneCursor.y + dy)));
        hostWc.sendInputEvent({ type: 'mouseMove', x: phoneCursor.x, y: phoneCursor.y });
        if (activeGuestWebContents && !activeGuestWebContents.isDestroyed()) {
          activeGuestWebContents.sendInputEvent({ type: 'mouseMove', x: phoneCursor.x, y: phoneCursor.y });
        }
        hostWc.send('phone-cursor-move', { x: phoneCursor.x, y: phoneCursor.y });
      } else if (msg.action === 'click') {
        const button = msg.button === 'right' ? 'right' : 'left';
        const cx = phoneCursor.x;
        const cy = phoneCursor.y;
        const targetWc = getPhoneInputTarget(cx);
        try {
          if (!mainWindow.isFocused()) mainWindow.focus();
          if (typeof targetWc.focus === 'function') targetWc.focus();
        } catch (e) {}
        targetWc.sendInputEvent({ type: 'mouseMove', x: cx, y: cy });
        targetWc.sendInputEvent({ type: 'mouseDown', x: cx, y: cy, button, clickCount: 1 });
        hostWc.send('phone-cursor-move', { x: cx, y: cy, click: true });
        setTimeout(() => {
          try {
            if (!targetWc.isDestroyed()) {
              targetWc.sendInputEvent({ type: 'mouseUp', x: cx, y: cy, button, clickCount: 1 });
            }
          } catch (e) {}
        }, 35);
      } else if (msg.action === 'scroll') {
        const deltaX = Math.round(Number(msg.dx) || 0);
        const deltaY = Math.round(Number(msg.dy) || 0);
        const targetWc = getPhoneInputTarget(phoneCursor.x);
        targetWc.sendInputEvent({
          type: 'mouseWheel',
          x: phoneCursor.x,
          y: phoneCursor.y,
          deltaX,
          deltaY,
          canScroll: true
        });
      }
      return;
    }

    if (msg.type === 'key') {
      const key = String(msg.key || '');
      if (!key) return;
      if (inNativeApp) {
        const xdoKeyMap = { Backspace: 'BackSpace', Return: 'Return', Space: 'space', Escape: 'Escape', Tab: 'Tab' };
        runXdotool(['key', xdoKeyMap[key] || key]);
        return;
      }
      try { if (!mainWindow.isFocused()) mainWindow.focus(); } catch (e) {}
      const targetWc = getPhoneInputTarget();
      targetWc.sendInputEvent({ type: 'keyDown', keyCode: key });
      if (key === 'Space') {
        targetWc.sendInputEvent({ type: 'char', keyCode: ' ' });
      } else if (key.length === 1) {
        targetWc.sendInputEvent({ type: 'char', keyCode: key });
      }
      targetWc.sendInputEvent({ type: 'keyUp', keyCode: key });
      return;
    }

    if (msg.type === 'text') {
      const text = String(msg.text || '').slice(0, 500);
      if (inNativeApp) {
        if (text) runXdotool(['type', '--delay', '12', '--', text]);
        return;
      }
      try { if (!mainWindow.isFocused()) mainWindow.focus(); } catch (e) {}
      const targetWc = getPhoneInputTarget();
      for (const ch of text) {
        if (ch === '\n' || ch === '\r') {
          targetWc.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
          targetWc.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
        } else {
          targetWc.sendInputEvent({ type: 'keyDown', keyCode: ch });
          targetWc.sendInputEvent({ type: 'char', keyCode: ch });
          targetWc.sendInputEvent({ type: 'keyUp', keyCode: ch });
        }
      }
    }
  } catch (e) {
    console.warn('Phone remote input error:', e && e.message);
  }
}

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
      webviewTag: true,
      plugins: true
    }
  });

  function attachRemoteKeyIntercept(wc, isGuestWebview) {
    if (!wc) return;
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const key = input.key || '';
      const code = input.code || '';

      const isWinKey =
        (key === 'Meta' || key === 'OS' || code === 'MetaLeft' || code === 'MetaRight' || code === 'OSLeft' || code === 'OSRight') &&
        !input.control && !input.alt && !input.shift;

      const isHomeKey =
        isWinKey ||
        key === 'BrowserHome' || code === 'BrowserHome' ||
        key === 'GoHome' || key === 'XF86HomePage' || key === 'ACHome' ||
        (key === 'Home' && (input.alt || isGuestWebview));

      const isBackKey =
        key === 'BrowserBack' || code === 'BrowserBack' ||
        key === 'GoBack' || key === 'XF86Back' ||
        (key === 'ArrowLeft' && input.alt);

      if (isHomeKey) {
        event.preventDefault();
        if (mainWindow && !mainWindow.isDestroyed() && !isOnLoginScreen()) {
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
    activeGuestWebContents = wc;
    wc.once('destroyed', () => {
      if (activeGuestWebContents === wc) activeGuestWebContents = null;
    });
    configurePermissions(wc.session);
    const curUa = typeof wc.getUserAgent === 'function' ? wc.getUserAgent() : '';
    if (!curUa.includes('SMART-TV') && !curUa.includes('Windows NT 10.0')) {
      wc.setUserAgent(CLEAN_CHROME_UA);
    }
    attachRemoteKeyIntercept(wc, true);
  });

  mainWindow.on('closed', () => {
    activeGuestWebContents = null;
    viewerFlyoutOpen = false;
    mainWindow = null;
  });

  mainWindow.loadFile(path.join(__dirname, 'profiles', 'profiles.html'), { query: { boot: '1' } });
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
let activePluginProc = null;
let activePluginSpec = null;

function buildNativeSessionEnv() {
  const env = Object.assign({}, process.env);
  if (!env.DISPLAY) env.DISPLAY = ':0';
  if (!env.XAUTHORITY) {
    const homeXauth = path.join(os.homedir(), '.Xauthority');
    if (fs.existsSync(homeXauth)) env.XAUTHORITY = homeXauth;
  }
  if (!env.XDG_RUNTIME_DIR && typeof process.getuid === 'function') {
    const rtDir = `/run/user/${process.getuid()}`;
    if (fs.existsSync(rtDir)) env.XDG_RUNTIME_DIR = rtDir;
  }
  if (!env.DBUS_SESSION_BUS_ADDRESS && env.XDG_RUNTIME_DIR && fs.existsSync(`${env.XDG_RUNTIME_DIR}/bus`)) {
    env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${env.XDG_RUNTIME_DIR}/bus`;
  }
  return env;
}

function restoreKioskAfterPlugin() {
  activePluginProc = null;
  activePluginSpec = null;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show();
    mainWindow.setKiosk(true);
    mainWindow.setAlwaysOnTop(true);
    mainWindow.focus();
    mainWindow.webContents.send('native-plugin-state', { active: false, pluginId: null });
  }
}

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return;

  ipcMain.handle('consume-startup-sound', () => {
    if (startupSoundPlayed) return false;
    startupSoundPlayed = true;
    return true;
  });

  ipcMain.handle('clear-profile-session', async (_event, partitionName) => {
    const part = String(partitionName || '').trim();
    const isGuestPart = part === 'guest_ephemeral';
    if (!part || (!part.startsWith('persist:profile_') && !isGuestPart)) {
      return { ok: false };
    }
    try {
      const ses = session.fromPartition(part);
      await ses.clearStorageData();
      await ses.clearCache();
      const profId = isGuestPart ? 'guest' : part.replace(/^persist:/, '').replace(/[^a-z0-9_-]/gi, '');
      const chromeDir = path.join(os.homedir(), '.config', 'streaming-device', 'chrome-profiles', profId);
      if (profId && fs.existsSync(chromeDir)) {
        fs.rmSync(chromeDir, { recursive: true, force: true });
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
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

  ipcMain.handle('run-power-helper', async (_event, payload = {}) => {
    const action = String(payload.action || '').trim();
    const value = String(payload.value || '').trim();
    const valid =
      (action === 'apply-power-key' && ['suspend', 'hibernate', 'poweroff'].includes(value)) ||
      (action === 'set-usb-wake' && ['enabled', 'disabled'].includes(value)) ||
      (action === 'set-rtc-wake' && /^\d+$/.test(value));
    if (!valid) {
      return { ok: false, stdout: '', stderr: 'Invalid power helper request.' };
    }
    const helperPath = path.join(__dirname, 'power-helper.sh');
    if (!fs.existsSync(helperPath)) {
      return { ok: false, stdout: '', stderr: `Helper script not found: ${helperPath}` };
    }
    return new Promise((resolve) => {
      execFile('sudo', ['-n', helperPath, action, value], { timeout: 10000, env: Object.assign({}, process.env, { LC_ALL: 'C' }) }, (error, stdout, stderr) => {
        resolve({
          ok: !error,
          stdout: (stdout || '').toString(),
          stderr: (stderr || '').toString()
        });
      });
    });
  });

  ipcMain.handle('run-plugin-helper', async (_event, payload = {}) => {
    const pluginId = String(payload.pluginId || '').trim();
    const scriptName = String(payload.scriptName || '').trim();
    const args = Array.isArray(payload.args) ? payload.args.map(String) : [];

    // Restrict to valid plugin helper scripts inside ~/.config/streaming-device/plugins/<id>/
    if (!/^[a-z0-9_-]+$/i.test(pluginId) || !/^[a-z0-9._-]+\.sh$/i.test(scriptName)) {
      return { ok: false, stdout: '', stderr: 'Invalid plugin helper target.' };
    }
    const scriptPath = path.join(plugins.PLUGINS_DIR, pluginId, scriptName);
    if (!fs.existsSync(scriptPath)) {
      return { ok: false, stdout: '', stderr: `Helper script not found: ${scriptPath}` };
    }

    return new Promise((resolve) => {
      let stdoutBuf = '';
      let stderrBuf = '';
      let done = false;
      let child;
      try {
        child = spawn('sudo', ['-n', scriptPath, ...args], {
          env: Object.assign({}, process.env, { LC_ALL: 'C', DEBIAN_FRONTEND: 'noninteractive' })
        });
      } catch (err) {
        resolve({ ok: false, stdout: '', stderr: err.message });
        return;
      }

      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          try { child.kill('SIGTERM'); } catch (e) {}
          resolve({ ok: false, stdout: stdoutBuf, stderr: stderrBuf + '\nOperation timed out.' });
        }
      }, 120000);

      const emitChunk = (chunk) => {
        const lines = chunk.toString().split(/[\r\n]+/).map(s => s.trim()).filter(Boolean);
        if (mainWindow && !mainWindow.isDestroyed()) {
          lines.forEach(line => mainWindow.webContents.send('plugin-helper-log', { pluginId, line }));
        }
      };

      child.stdout.on('data', (d) => { stdoutBuf += d.toString(); emitChunk(d); });
      child.stderr.on('data', (d) => { stderrBuf += d.toString(); emitChunk(d); });
      child.on('error', (err) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ ok: false, stdout: stdoutBuf, stderr: err.message });
      });
      child.on('close', (code) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ ok: code === 0, stdout: stdoutBuf, stderr: stderrBuf });
      });
    });
  });

  function findGoogleChromeBinary() {
    const candidates = [
      '/usr/bin/google-chrome-stable',
      '/usr/bin/google-chrome',
      '/usr/local/bin/google-chrome'
    ];
    return candidates.find(p => {
      try { return fs.existsSync(p); } catch (e) { return false; }
    }) || null;
  }

  ipcMain.handle('launch-chrome-kiosk', async (_event, payload = {}) => {
    const targetUrl = String(payload.url || '').trim();
    const profileId = String(payload.profileId || 'default').replace(/[^a-z0-9_-]/gi, '') || 'default';
    if (!/^https?:\/\//i.test(targetUrl)) {
      return { ok: false, message: 'Invalid URL for Chrome Kiosk.' };
    }
    const chromeBin = findGoogleChromeBinary();
    if (!chromeBin) {
      return { ok: false, missingChrome: true, message: 'Google Chrome is not installed on this device.' };
    }
    if (activePluginProc) {
      try { activePluginProc.kill('SIGTERM'); } catch (e) {}
      activePluginProc = null;
      activePluginSpec = null;
    }

    try {
      const chromeProfileDir = path.join(os.homedir(), '.config', 'streaming-device', 'chrome-profiles', profileId);
      if (!fs.existsSync(chromeProfileDir)) {
        fs.mkdirSync(chromeProfileDir, { recursive: true, mode: 0o700 });
      }

      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('native-plugin-state', { active: true, pluginId: 'chrome-kiosk' });
        mainWindow.setAlwaysOnTop(false);
        mainWindow.setKiosk(false);
        mainWindow.hide();
      }

      const chromeArgs = [
        `--user-data-dir=${chromeProfileDir}`,
        '--kiosk',
        `--app=${targetUrl}`,
        '--start-fullscreen',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-infobars',
        '--disable-session-crashed-bubble',
        '--disable-features=TranslateUI',
        '--autoplay-policy=no-user-gesture-required',
        '--enable-features=GamepadButtonAxisEvents'
      ];

      const logDir = path.join(os.homedir(), '.config', 'streaming-device');
      let logFd = 'ignore';
      try {
        if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true, mode: 0o700 });
        logFd = fs.openSync(path.join(logDir, 'chrome-kiosk.log'), 'w');
      } catch (e) {}

      const child = spawn(chromeBin, chromeArgs, {
        env: buildNativeSessionEnv(),
        stdio: ['ignore', logFd, logFd]
      });
      if (typeof logFd === 'number') {
        child.on('close', () => { try { fs.closeSync(logFd); } catch (e) {} });
        child.on('error', () => { try { fs.closeSync(logFd); } catch (e) {} });
      }

      activePluginProc = child;
      activePluginSpec = { id: 'chrome-kiosk', chromeProfileDir };

      child.on('error', () => {
        restoreKioskAfterPlugin();
      });
      child.on('close', () => {
        restoreKioskAfterPlugin();
      });

      return { ok: true };
    } catch (err) {
      restoreKioskAfterPlugin();
      return { ok: false, message: err.message || 'Failed to launch Google Chrome.' };
    }
  });

  ipcMain.handle('launch-plugin', async (_event, pluginId) => {
    if (activePluginProc) {
      return { ok: false, message: 'Another native plugin is already running.' };
    }
    const spec = plugins.getLaunchSpec(pluginId);
    if (!spec) {
      return { ok: false, message: 'Plugin is not installed yet. Open Settings → Plugins to install it.' };
    }

    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('native-plugin-state', { active: true, pluginId });
        mainWindow.setAlwaysOnTop(false);
        mainWindow.setKiosk(false);
        mainWindow.hide();
      }

      const logDir = path.join(os.homedir(), '.config', 'streaming-device');
      let logFd = 'ignore';
      try {
        if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true, mode: 0o700 });
        logFd = fs.openSync(path.join(logDir, `plugin-${pluginId}.log`), 'w');
      } catch (e) {}

      const child = spawn(spec.bin, spec.args, {
        env: buildNativeSessionEnv(),
        stdio: ['ignore', logFd, logFd]
      });
      if (typeof logFd === 'number') {
        child.on('close', () => { try { fs.closeSync(logFd); } catch (e) {} });
        child.on('error', () => { try { fs.closeSync(logFd); } catch (e) {} });
      }
      activePluginProc = child;
      activePluginSpec = spec;

      child.on('error', () => {
        restoreKioskAfterPlugin();
      });
      child.on('close', () => {
        restoreKioskAfterPlugin();
      });

      return { ok: true };
    } catch (err) {
      restoreKioskAfterPlugin();
      return { ok: false, message: err.message || 'Failed to launch plugin.' };
    }
  });

  ipcMain.handle('stop-active-plugin', async () => {
    stopActivePluginSync();
    return { ok: true };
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

  // Initialize CastLabs Widevine CDM (DRM) if running Widevine-enabled Electron (safe 15s timeout for offline boot)
  if (components) {
    try {
      const initFn = typeof components.start === 'function'
        ? () => components.start()
        : (typeof components.whenReady === 'function' ? () => components.whenReady() : null);
      if (initFn) {
        await Promise.race([
          initFn(),
          new Promise(resolve => setTimeout(resolve, 15000))
        ]);
      }
      if (typeof components.status === 'function') {
        console.log('Widevine components status:', components.status());
      }
    } catch (e) {
      console.warn('Widevine components init warning:', e.message);
    }
  }

  // Re-apply saved display resolution, refresh rate, and orientation on every LightDM/system boot
  await applySavedDisplaySettings();

  function isPhoneRemoteEnabledOnDisk() {
    try {
      const settingsPath = path.join(os.homedir(), '.config', 'streaming-device', 'settings.json');
      if (fs.existsSync(settingsPath)) {
        const saved = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
        if (saved && saved.system_phone_remote_enabled === 'false') return false;
      }
    } catch (e) {}
    return true;
  }

  let phoneRemoteEnabled = isPhoneRemoteEnabledOnDisk();

  ipcMain.on('viewer-flyout-state', (_event, isVisible) => {
    viewerFlyoutOpen = Boolean(isVisible);
  });

  ipcMain.handle('get-phone-remote-info', async () => {
    if (!phoneRemoteServer) return { ok: false, enabled: false, running: false, clients: 0 };
    if (!phoneRemoteEnabled) {
      return { ok: true, enabled: false, running: false, clients: 0, qrSvg: '', url: '', hasNetwork: false };
    }
    const info = await phoneRemoteServer.getInfo();
    return Object.assign({ enabled: true }, info);
  });

  ipcMain.handle('set-phone-remote-enabled', async (_event, enabled) => {
    phoneRemoteEnabled = Boolean(enabled);
    if (!phoneRemoteServer) return { ok: false, enabled: phoneRemoteEnabled, running: false };
    if (phoneRemoteEnabled) {
      await phoneRemoteServer.start();
      const info = await phoneRemoteServer.getInfo();
      return Object.assign({ enabled: true }, info);
    } else {
      phoneRemoteServer.stop();
      return { ok: true, enabled: false, running: false, clients: 0, qrSvg: '', url: '', hasNetwork: false };
    }
  });

  let tvSleepTimerHandle = null;
  let tvSleepTimerEndMs = 0;

  function getTvSleepTimerState() {
    if (!tvSleepTimerHandle || tvSleepTimerEndMs <= Date.now()) {
      tvSleepTimerHandle = null;
      tvSleepTimerEndMs = 0;
      return { active: false, endTimeMs: 0, remainingMs: 0 };
    }
    return {
      active: true,
      endTimeMs: tvSleepTimerEndMs,
      remainingMs: Math.max(0, tvSleepTimerEndMs - Date.now())
    };
  }

  async function executeTvPowerAction(action) {
    if (action === 'reload') {
      if (activePluginProc || activePluginSpec) {
        stopActivePluginSync();
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (isOnLoginScreen()) {
          await mainWindow.loadFile(path.join(__dirname, 'profiles', 'profiles.html'));
        } else {
          await mainWindow.loadFile(path.join(__dirname, 'index.html'));
        }
        return { ok: true };
      }
      return { ok: false, error: 'No active window' };
    }

    const runPowerCmd = (bin, args) => new Promise((resolve) => {
      execFile(bin, args, { timeout: 5000 }, (err, _out, stderr) => {
        resolve({ ok: !err, stderr: (stderr || '').toString() });
      });
    });

    if (action === 'sleep') {
      let pref = 'suspend';
      let usbWake = false;
      try {
        const settingsPath = path.join(os.homedir(), '.config', 'streaming-device', 'settings.json');
        if (fs.existsSync(settingsPath)) {
          const saved = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
          if (saved && saved.system_power_action === 'hibernate') pref = 'hibernate';
          if (saved && saved.system_usb_wake_enabled === 'true') usbWake = true;
        }
      } catch (e) {}

      if (usbWake) {
        const helperPath = path.join(__dirname, 'power-helper.sh');
        if (fs.existsSync(helperPath)) {
          await runPowerCmd('sudo', ['-n', helperPath, 'set-usb-wake', 'enabled']);
        }
      }

      setTimeout(async () => {
        let res = await runPowerCmd('systemctl', [pref]);
        if (!res.ok) await runPowerCmd('sudo', ['-n', 'systemctl', pref]);
      }, 250);
      return { ok: true, mode: pref };
    }

    if (action === 'reboot') {
      setTimeout(async () => {
        let res = await runPowerCmd('systemctl', ['reboot']);
        if (!res.ok) res = await runPowerCmd('sudo', ['-n', 'systemctl', 'reboot']);
        if (!res.ok) await runPowerCmd('shutdown', ['-r', 'now']);
      }, 250);
      return { ok: true };
    }

    if (action === 'shutdown') {
      setTimeout(async () => {
        let res = await runPowerCmd('systemctl', ['poweroff']);
        if (!res.ok) res = await runPowerCmd('sudo', ['-n', 'systemctl', 'poweroff']);
        if (!res.ok) await runPowerCmd('shutdown', ['-h', 'now']);
      }, 250);
      return { ok: true };
    }

    return { ok: false, error: 'Unknown power action' };
  }

  function setTvSleepTimer(minutes) {
    if (tvSleepTimerHandle) {
      clearTimeout(tvSleepTimerHandle);
      tvSleepTimerHandle = null;
      tvSleepTimerEndMs = 0;
    }
    const mins = Number(minutes) || 0;
    if (mins <= 0) {
      return { active: false, endTimeMs: 0, remainingMs: 0 };
    }
    const ms = Math.round(mins * 60 * 1000);
    tvSleepTimerEndMs = Date.now() + ms;
    tvSleepTimerHandle = setTimeout(() => {
      tvSleepTimerHandle = null;
      tvSleepTimerEndMs = 0;
      executeTvPowerAction('sleep');
    }, ms);
    return getTvSleepTimerState();
  }

  async function launchUrlOnTv({ url }) {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: 'TV window unavailable' };
    if (isOnLoginScreen()) {
      return { ok: false, locked: true, error: 'Please sign in on the TV first.' };
    }
    if (activePluginProc || activePluginSpec) {
      stopActivePluginSync();
    }
    let target = String(url || '').trim();
    if (!target) return { ok: false, error: 'Empty URL' };

    if (target.startsWith('plugin://')) {
      const pluginId = target.replace('plugin://', '').trim();
      const res = await plugins.launchPlugin(pluginId);
      return res && res.ok ? { ok: true } : { ok: false, error: (res && res.message) || 'Plugin launch failed' };
    }

    // Direct web URL (e.g. from Send URL input)
    if (/^https?:\/\//i.test(target) || (!target.endsWith('.html') && !target.includes('.html?') && /^[a-z0-9.-]+\.[a-z]{2,}/i.test(target))) {
      if (!/^https?:\/\//i.test(target)) target = 'https://' + target;
      await mainWindow.loadFile(path.join(__dirname, 'viewer.html'), { query: { url: target } });
      return { ok: true };
    }

    // Internal host page (e.g. viewer.html?url=...&ua=tv, stats/stats.html, settings.html)
    const [relPath, queryStr] = target.split('?');
    const resolved = path.resolve(__dirname, relPath);
    if (!resolved.startsWith(__dirname + path.sep) || !fs.existsSync(resolved)) {
      return { ok: false, error: 'App target not found' };
    }
    const query = {};
    if (queryStr) {
      const sp = new URLSearchParams(queryStr);
      for (const [k, v] of sp.entries()) query[k] = v;
    }
    await mainWindow.loadFile(resolved, Object.keys(query).length ? { query } : undefined);
    return { ok: true };
  }

  const pushStorageSync = (key, value) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('sync-storage-key', { key, value });
    }
  };

  phoneRemoteServer = createPhoneRemoteServer({
    onInput: handlePhoneRemoteInput,
    onReservationsChanged: (serialized) => pushStorageSync('device_reservations_v1', serialized),
    onStorageKeyChanged: pushStorageSync,
    onLaunchUrl: launchUrlOnTv,
    onPowerAction: executeTvPowerAction,
    getSleepTimerState: getTvSleepTimerState,
    setSleepTimer: setTvSleepTimer,
    isLoggedIn: () => !isOnLoginScreen()
  });
  if (phoneRemoteEnabled) {
    phoneRemoteServer.start().then((res) => {
      if (res && res.ok) {
        console.log(`Phone remote server listening on port ${res.port}`);
      }
    });
  }

  createWindow();

  // Run installed plugins' background onBoot hooks (e.g. Travel Router auto-start) without delaying UI
  plugins.runInstalledPluginBootHooks();

  // Re-apply saved USB wakeup & power key preferences on boot (non-blocking)
  if (process.platform === 'linux') {
    try {
      const settingsPath = path.join(os.homedir(), '.config', 'streaming-device', 'settings.json');
      const helperPath = path.join(__dirname, 'power-helper.sh');
      if (fs.existsSync(settingsPath) && fs.existsSync(helperPath)) {
        const saved = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
        if (saved && saved.system_usb_wake_enabled === 'true') {
          execFile('sudo', ['-n', helperPath, 'set-usb-wake', 'enabled'], { timeout: 8000 }, () => {});
        }
        if (saved && ['suspend', 'hibernate', 'poweroff'].includes(saved.system_power_action)) {
          execFile('sudo', ['-n', helperPath, 'apply-power-key', saved.system_power_action], { timeout: 8000 }, () => {});
        }
      }
    } catch (e) {}
  }
});

app.on('before-quit', () => {
  if (phoneRemoteServer) {
    phoneRemoteServer.stop();
  }
});

// Quit when all windows are closed
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
