const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { execFile, spawn } = require('child_process');
const { app, BrowserWindow, session, ipcMain, components, screen } = require('electron');
const updater = require('./updater');
const plugins = require('./plugins');
const networkContext = require('./network-context');
const { createPhoneRemoteServer } = require('./remote/remote-server');
const { WatchSyncEngine } = require('./watch-sync');
const { RipJobRunner } = require('./rip-job-runner');

const ROOT_LIBEXEC_DIR = '/usr/local/libexec/streaming-device';

function resolvePrivilegedHelperPath(scriptName, fallbackPath) {
  const rootCopy = path.join(ROOT_LIBEXEC_DIR, scriptName);
  try {
    if (fs.existsSync(rootCopy)) return rootCopy;
  } catch (e) {}
  return fallbackPath;
}

function isAllowedHostFileUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'file:') return false;
    const decodedPath = path.resolve(decodeURIComponent(parsed.pathname));
    const hostRoot = path.resolve(__dirname);
    const pluginsRoot = path.resolve(plugins.PLUGINS_DIR);
    return decodedPath === hostRoot ||
      decodedPath.startsWith(hostRoot + path.sep) ||
      decodedPath === pluginsRoot ||
      decodedPath.startsWith(pluginsRoot + path.sep);
  } catch (e) {
    return false;
  }
}

// Enable full gamepad, HID, and media playback support for Linux/LightDM kiosk
// Note: Do NOT enable PlatformHEVCDecoderSupport on Linux where VA-API may fail —
// otherwise Disney+/Prime Video serve HEVC streams that fail with "Video Unavailable".
app.commandLine.appendSwitch('enable-features', 'GamepadButtonAxisEvents');
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');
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
    const isTvUa = ua.includes('SMART-TV') || ua.includes('Cobalt/');
    if (!isTvUa && (ua.includes('Electron') || ua.includes('streaming-device-host'))) {
      headers[uaKey] = CLEAN_CHROME_UA;
    }

    if (isTvUa) {
      for (const k of Object.keys(headers)) {
        if (k.toLowerCase().startsWith('sec-ch-ua')) {
          delete headers[k];
        }
      }
    } else {
      const secChUaKey = Object.keys(headers).find(k => k.toLowerCase() === 'sec-ch-ua');
      if (secChUaKey && !/Google Chrome/i.test(headers[secChUaKey] || '')) {
        headers[secChUaKey] = CHROME_SEC_CH_UA;
      }

      const fullListKey = Object.keys(headers).find(k => k.toLowerCase() === 'sec-ch-ua-full-version-list');
      if (fullListKey && !/Google Chrome/i.test(headers[fullListKey] || '')) {
        headers[fullListKey] = `"Google Chrome";v="${CHROME_VER}", "Chromium";v="${CHROME_VER}", "Not_A Brand";v="24.0.0.0"`;
      }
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
let chromeFlyoutWindow = null;
let chromeFlyoutTimers = [];
let systemToastWindow = null;
let systemToastHideTimer = null;
let systemToastCloseTimer = null;
let activeGuestWebContents = null;
let watchSyncEngine = null;
let ripJobRunner = null;
let suppressRemoteNavUntil = 0;
let cachedDeviceName = null;

function slugifyHostname(rawName) {
  return String(rawName || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63);
}

function getDeviceName() {
  if (cachedDeviceName) return cachedDeviceName;
  try {
    const settingsPath = path.join(os.homedir(), '.config', 'streaming-device', 'settings.json');
    if (fs.existsSync(settingsPath)) {
      const saved = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      const raw = saved && typeof saved.system_device_name === 'string' && saved.system_device_name.trim()
        ? saved.system_device_name.trim()
        : (saved && typeof saved.system_cast_device_name === 'string' ? saved.system_cast_device_name.trim() : '');
      if (raw) {
        cachedDeviceName = raw;
        return cachedDeviceName;
      }
    }
  } catch (e) {}
  try {
    const host = (os.hostname() || '').trim();
    if (host && host.toLowerCase() !== 'localhost') return host;
  } catch (e) {}
  return 'Rowe TV';
}

function getCastDeviceName() {
  return getDeviceName();
}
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

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isAllowedHostFileUrl(targetUrl)) {
      console.warn('Blocked top-level navigation to untrusted URL:', targetUrl);
      event.preventDefault();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  mainWindow.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    // Never grant Node integration to guest webviews; attach only our trusted browser-compat preload
    webPreferences.preload = path.join(__dirname, 'guest-preload.js');
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    const src = String((params && params.src) || '').trim();
    if (src && src !== 'about:blank' && !/^https?:\/\//i.test(src)) {
      console.warn('Blocked guest webview with non-HTTP(S) URL:', src);
      event.preventDefault();
    }
  });

  mainWindow.webContents.on('did-attach-webview', (_event, wc) => {
    activeGuestWebContents = wc;
    wc.once('destroyed', () => {
      if (activeGuestWebContents === wc) activeGuestWebContents = null;
    });
    configurePermissions(wc.session);
    const curUa = typeof wc.getUserAgent === 'function' ? wc.getUserAgent() : '';
    if (!curUa.includes('SMART-TV') && !curUa.includes('Cobalt/') && !curUa.includes('Windows NT 10.0')) {
      wc.setUserAgent(CLEAN_CHROME_UA);
    }
    attachRemoteKeyIntercept(wc, true);

    // Watch Together sync hooks for guest webviews
    const reportGuestNav = (_e, navUrl) => {
      if (!watchSyncEngine || watchSyncEngine.role === 'idle') return;
      if (Date.now() < suppressRemoteNavUntil) return;
      if (!navUrl || !/^https?:\/\//i.test(navUrl)) return;
      const uaNow = typeof wc.getUserAgent === 'function' ? wc.getUserAgent() : '';
      const isTvMode = uaNow.includes('SMART-TV') || uaNow.includes('Cobalt/') || /youtube\.com\/tv/i.test(navUrl);
      watchSyncEngine.reportLocalUrlChange(navUrl, isTvMode ? 'tv' : '');
    };
    wc.on('did-navigate', reportGuestNav);
    wc.on('did-navigate-in-page', reportGuestNav);
    wc.on('dom-ready', () => {
      if (watchSyncEngine && watchSyncEngine.role !== 'idle') {
        try { wc.send('watch-sync-active', true); } catch (e) {}
        if (watchSyncEngine.roomState && watchSyncEngine.roomState.hostTimeMs) {
          setTimeout(() => {
            if (!wc.isDestroyed() && watchSyncEngine && watchSyncEngine.role !== 'idle') {
              try {
                wc.send('watch-sync-command', {
                  state: watchSyncEngine.roomState,
                  clockOffsetMs: watchSyncEngine.clockOffsetMs || 0
                });
              } catch (e) {}
            }
          }, 600);
        }
      }
    });
  });

  mainWindow.on('closed', () => {
    destroyChromeFlyoutWindow();
    if (watchSyncEngine) {
      try { watchSyncEngine.leaveRoom(); watchSyncEngine.stopDiscovery(); } catch (e) {}
    }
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

function destroyChromeFlyoutWindow() {
  chromeFlyoutTimers.forEach(t => clearTimeout(t));
  chromeFlyoutTimers = [];
  if (chromeFlyoutWindow && !chromeFlyoutWindow.isDestroyed()) {
    try { chromeFlyoutWindow.close(); } catch (e) {}
  }
  chromeFlyoutWindow = null;
}

function destroySystemToastWindow() {
  if (systemToastHideTimer) { clearTimeout(systemToastHideTimer); systemToastHideTimer = null; }
  if (systemToastCloseTimer) { clearTimeout(systemToastCloseTimer); systemToastCloseTimer = null; }
  if (systemToastWindow && !systemToastWindow.isDestroyed()) {
    try { systemToastWindow.destroy(); } catch (e) {}
  }
  systemToastWindow = null;
}

function showSystemToast({ eyebrow = 'System Notification', title = '', body = '', type = 'info', durationMs = 7500 } = {}) {
  destroySystemToastWindow();
  try {
    const primary = screen.getPrimaryDisplay();
    const bounds = (primary && primary.bounds) ? primary.bounds : { x: 0, y: 0, width: 1920, height: 1080 };
    const winWidth = 440;
    const winHeight = 132;
    systemToastWindow = new BrowserWindow({
      x: bounds.x + Math.max(0, bounds.width - winWidth - 16),
      y: bounds.y + 16,
      width: winWidth,
      height: winHeight,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      focusable: false,
      hasShadow: false,
      show: false,
      webPreferences: {
        nodeIntegration: true,
        contextIsolation: false
      }
    });
    systemToastWindow.setIgnoreMouseEvents(true);
    systemToastWindow.setAlwaysOnTop(true, 'screen-saver');
    if (typeof systemToastWindow.setVisibleOnAllWorkspaces === 'function') {
      systemToastWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    }
    systemToastWindow.loadFile(path.join(__dirname, 'system-toast.html'));
    systemToastWindow.webContents.once('did-finish-load', () => {
      if (!systemToastWindow || systemToastWindow.isDestroyed()) return;
      systemToastWindow.showInactive();
      systemToastWindow.setAlwaysOnTop(true, 'screen-saver');
      if (typeof systemToastWindow.moveTop === 'function') systemToastWindow.moveTop();
      systemToastWindow.webContents.send('toast-show', { eyebrow, title, body, type });

      const holdMs = Math.max(2500, Math.min(20000, Number(durationMs) || 7500));
      systemToastHideTimer = setTimeout(() => {
        if (systemToastWindow && !systemToastWindow.isDestroyed()) {
          try { systemToastWindow.webContents.send('toast-hide'); } catch (e) {}
        }
        systemToastCloseTimer = setTimeout(() => {
          destroySystemToastWindow();
        }, 480);
      }, holdMs);
    });
    systemToastWindow.on('closed', () => {
      systemToastWindow = null;
    });
  } catch (e) {
    systemToastWindow = null;
  }
}

function createChromeFlyoutWindow() {
  destroyChromeFlyoutWindow();
  try {
    const primary = screen.getPrimaryDisplay();
    const bounds = (primary && primary.bounds) ? primary.bounds : { x: 0, y: 0, width: 1920, height: 1080 };
    chromeFlyoutWindow = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: 96,
      height: bounds.height,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      focusable: false,
      hasShadow: false,
      show: false,
      webPreferences: {
        nodeIntegration: true,
        contextIsolation: false
      }
    });
    chromeFlyoutWindow.setAlwaysOnTop(true, 'screen-saver');
    if (typeof chromeFlyoutWindow.setVisibleOnAllWorkspaces === 'function') {
      chromeFlyoutWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    }
    chromeFlyoutWindow.loadFile(path.join(__dirname, 'chrome-flyout.html'));
    chromeFlyoutWindow.once('ready-to-show', () => {
      if (chromeFlyoutWindow && !chromeFlyoutWindow.isDestroyed()) {
        chromeFlyoutWindow.showInactive();
        chromeFlyoutWindow.setAlwaysOnTop(true, 'screen-saver');
        if (typeof chromeFlyoutWindow.moveTop === 'function') chromeFlyoutWindow.moveTop();
      }
    });
    chromeFlyoutWindow.on('closed', () => {
      chromeFlyoutWindow = null;
    });
    // Re-assert top stacking after Chrome finishes entering fullscreen
    [1000, 2500, 4500].forEach((ms) => {
      chromeFlyoutTimers.push(setTimeout(() => {
        if (chromeFlyoutWindow && !chromeFlyoutWindow.isDestroyed()) {
          chromeFlyoutWindow.setAlwaysOnTop(true, 'screen-saver');
          if (typeof chromeFlyoutWindow.moveTop === 'function') chromeFlyoutWindow.moveTop();
        }
      }, ms));
    });
  } catch (e) {
    chromeFlyoutWindow = null;
  }
}

function restoreKioskAfterPlugin() {
  destroyChromeFlyoutWindow();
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

  ipcMain.handle('smb-list-mounts', async () => {
    const byMountPoint = new Map();
    const unescapeOctal = (s) => String(s || '').replace(/\\040/g, ' ').replace(/\\011/g, '\t');

    // 1. Read saved fstab entries
    try {
      if (fs.existsSync('/etc/fstab')) {
        const lines = fs.readFileSync('/etc/fstab', 'utf8').split('\n');
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line || line.startsWith('#')) continue;
          const parts = line.split(/\s+/);
          if (parts.length >= 3 && parts[2] === 'cifs') {
            const share = unescapeOctal(parts[0]);
            const mp = unescapeOctal(parts[1]);
            const managed = rawLine.includes('# streaming-device-smb');
            byMountPoint.set(mp, {
              share,
              mountPoint: mp,
              mounted: false,
              persistent: true,
              managed,
              freeSpace: ''
            });
          }
        }
      }
    } catch (e) {}

    // 2. Read active CIFS/SMB mounts from /proc/mounts
    try {
      if (fs.existsSync('/proc/mounts')) {
        const lines = fs.readFileSync('/proc/mounts', 'utf8').split('\n');
        for (const line of lines) {
          const parts = line.trim().split(/\s+/);
          if (parts.length >= 3 && (parts[2] === 'cifs' || parts[2] === 'smb3')) {
            const share = unescapeOctal(parts[0]);
            const mp = unescapeOctal(parts[1]);
            const existing = byMountPoint.get(mp);
            if (existing) {
              existing.mounted = true;
              existing.share = share || existing.share;
            } else {
              byMountPoint.set(mp, {
                share,
                mountPoint: mp,
                mounted: true,
                persistent: false,
                managed: false,
                freeSpace: ''
              });
            }
          }
        }
      }
    } catch (e) {}

    const list = Array.from(byMountPoint.values());
    await Promise.all(list.map((item) => new Promise((resolve) => {
      if (!item.mounted) { resolve(); return; }
      execFile('df', ['-h', item.mountPoint], { timeout: 2500 }, (err, stdout) => {
        if (!err && stdout) {
          const rows = stdout.toString().trim().split('\n');
          if (rows.length >= 2) {
            const cols = rows[1].trim().split(/\s+/);
            if (cols.length >= 5) {
              item.freeSpace = `${cols[3]} free (${cols[4]} used)`;
            }
          }
        }
        resolve();
      });
    })));

    return { ok: true, mounts: list };
  });

  ipcMain.handle('smb-mount', async (_event, payload = {}) => {
    let share = String(payload.share || '').trim().replace(/\\/g, '/');
    if (share && !share.startsWith('//')) share = '//' + share.replace(/^\/+/, '');
    const mountPoint = String(payload.mountPoint || '').trim();
    const username = String(payload.username || '').replace(/[\r\n]/g, '');
    const password = String(payload.password || '').replace(/[\r\n]/g, '');
    const domain = String(payload.domain || '').replace(/[\r\n]/g, '');
    const persist = payload.persist !== false ? '1' : '0';

    if (!/^\/\/[^/\s]+\/.+$/.test(share) || share.includes('..')) {
      return { ok: false, stderr: 'Invalid SMB share path (expected //server/share).' };
    }
    if (!/^\/mnt\/[a-zA-Z0-9._-]+$/.test(mountPoint)) {
      return { ok: false, stderr: 'Mount point must be directly under /mnt/ (e.g. /mnt/nas).' };
    }

    const helperPath = resolvePrivilegedHelperPath('smb-helper.sh', path.join(__dirname, 'smb-helper.sh'));
    if (!fs.existsSync(helperPath)) {
      return { ok: false, stderr: `Helper script not found: ${helperPath}` };
    }

    const uid = typeof process.getuid === 'function' ? String(process.getuid()) : '1000';
    const gid = typeof process.getgid === 'function' ? String(process.getgid()) : '1000';

    return new Promise((resolve) => {
      let stdoutBuf = '';
      let stderrBuf = '';
      let done = false;
      const child = spawn('sudo', ['-n', helperPath, 'mount', share, mountPoint, uid, gid, persist], {
        env: Object.assign({}, process.env, { LC_ALL: 'C', DEBIAN_FRONTEND: 'noninteractive' }),
        stdio: ['pipe', 'pipe', 'pipe']
      });

      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          try { child.kill('SIGTERM'); } catch (e) {}
          resolve({ ok: false, stdout: stdoutBuf, stderr: stderrBuf || 'Mount timed out (check host IP and credentials).' });
        }
      }, 30000);

      child.stdout.on('data', d => { stdoutBuf += d.toString(); });
      child.stderr.on('data', d => { stderrBuf += d.toString(); });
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
        resolve({ ok: code === 0, stdout: stdoutBuf.trim(), stderr: stderrBuf.trim() });
      });

      try {
        child.stdin.write(`${username}\n${password}\n${domain}\n`);
        child.stdin.end();
      } catch (e) {}
    });
  });

  ipcMain.handle('smb-verify', async (_event, payload = {}) => {
    const mountPoint = String(payload.mountPoint || '').trim();
    if (!mountPoint || !mountPoint.startsWith('/')) {
      return { ok: false, mounted: false, readable: false, writable: false, message: 'Invalid mount point.' };
    }

    let mounted = false;
    try {
      if (fs.existsSync('/proc/mounts')) {
        const lines = fs.readFileSync('/proc/mounts', 'utf8').split('\n');
        for (const line of lines) {
          const parts = line.trim().split(/\s+/);
          if (parts.length >= 3 && (parts[2] === 'cifs' || parts[2] === 'smb3')) {
            const mp = parts[1].replace(/\\040/g, ' ');
            if (mp === mountPoint) { mounted = true; break; }
          }
        }
      }
    } catch (e) {}

    if (!mounted) {
      return { ok: false, mounted: false, readable: false, writable: false, message: `${mountPoint} is not currently mounted.` };
    }

    let readable = false;
    let entryCount = 0;
    try {
      const entries = fs.readdirSync(mountPoint);
      readable = true;
      entryCount = entries.length;
    } catch (err) {
      return { ok: false, mounted: true, readable: false, writable: false, message: `Mounted, but unreadable: ${err.message}` };
    }

    let writable = false;
    let writeError = '';
    const probePath = path.join(mountPoint, `.streaming_device_write_test_${process.pid}_${Date.now()}`);
    try {
      fs.writeFileSync(probePath, 'ok');
      fs.unlinkSync(probePath);
      writable = true;
    } catch (err) {
      writeError = err.code || err.message || 'Permission denied';
    }

    const message = writable
      ? `Online • Read/Write OK (${entryCount} items)`
      : `Online • Read-Only (${writeError})`;

    return {
      ok: readable,
      mounted,
      readable,
      writable,
      entryCount,
      message
    };
  });

  ipcMain.handle('smb-unmount', async (_event, payload = {}) => {
    const mountPoint = String(payload.mountPoint || '').trim();
    const action = payload.remove ? 'remove' : 'unmount';
    if (!/^\/mnt\/[a-zA-Z0-9._-]+$/.test(mountPoint)) {
      return { ok: false, stderr: 'Mount point must be directly under /mnt/.' };
    }
    const helperPath = resolvePrivilegedHelperPath('smb-helper.sh', path.join(__dirname, 'smb-helper.sh'));
    if (!fs.existsSync(helperPath)) {
      return { ok: false, stderr: `Helper script not found: ${helperPath}` };
    }
    return new Promise((resolve) => {
      execFile('sudo', ['-n', helperPath, action, mountPoint], { timeout: 15000, env: Object.assign({}, process.env, { LC_ALL: 'C' }) }, (err, stdout, stderr) => {
        resolve({
          ok: !err,
          stdout: (stdout || '').toString().trim(),
          stderr: (stderr || '').toString().trim()
        });
      });
    });
  });

  ipcMain.handle('run-power-helper', async (_event, payload = {}) => {
    const action = String(payload.action || '').trim();
    const value = String(payload.value || '').trim();
    const valid =
      (action === 'apply-power-key' && value === 'poweroff') ||
      (action === 'set-rtc-wake' && /^\d+$/.test(value));
    if (!valid) {
      return { ok: false, stdout: '', stderr: 'Invalid power helper request.' };
    }
    const helperPath = resolvePrivilegedHelperPath('power-helper.sh', path.join(__dirname, 'power-helper.sh'));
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
    const scriptPath = resolvePrivilegedHelperPath(
      scriptName,
      path.join(plugins.PLUGINS_DIR, pluginId, scriptName)
    );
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
        // Immediately re-evaluate WAN lockdown & Phone Remote binding after any plugin helper runs
        if (typeof triggerNetworkSync === 'function') {
          setTimeout(() => triggerNetworkSync(), 250);
        }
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

  ipcMain.handle('launch-disc-player', async (_event, payload = {}) => {
    const dev = String(payload.device || '/dev/sr0').trim();
    if (!/^\/dev\/(sr\d+|cdrom|dvd)$/.test(dev)) {
      return { ok: false, message: 'Invalid optical drive path.' };
    }
    const mediaType = ['dvd', 'bluray', 'uhd', 'cd'].includes(payload.mediaType) ? payload.mediaType : 'dvd';
    const useMenus = payload.menus !== false;

    const vlcBin = ['/usr/bin/vlc', '/usr/local/bin/vlc', '/snap/bin/vlc'].find(p => {
      try { return fs.existsSync(p); } catch (e) { return false; }
    });
    if (!vlcBin) {
      return { ok: false, message: 'VLC is not installed. Open Settings (⚙) to install VLC & disc playback libraries.' };
    }

    if (activePluginProc) {
      try { activePluginProc.kill('SIGTERM'); } catch (e) {}
      activePluginProc = null;
      activePluginSpec = null;
    }

    let mrl = `dvd://${dev}`;
    const vlcArgs = [
      '--fullscreen',
      '--no-video-title-show',
      '--play-and-exit',
      '--qt-minimal-view',
      '--avcodec-hw=any'
    ];
    if (mediaType === 'bluray' || mediaType === 'uhd') {
      mrl = `bluray://${dev}`;
      if (!useMenus) vlcArgs.push('--no-bluray-menu');
    } else if (mediaType === 'cd') {
      mrl = `cdda://${dev}`;
    } else {
      mrl = useMenus ? `dvd://${dev}` : `dvdsimple://${dev}`;
    }
    vlcArgs.push(mrl);

    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('native-plugin-state', { active: true, pluginId: 'disc-player' });
        mainWindow.setAlwaysOnTop(false);
        mainWindow.setKiosk(false);
        mainWindow.hide();
      }

      const logDir = path.join(os.homedir(), '.config', 'streaming-device');
      let logFd = 'ignore';
      try {
        if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true, mode: 0o700 });
        logFd = fs.openSync(path.join(logDir, 'disc-player.log'), 'w');
      } catch (e) {}

      const vlcEnv = buildNativeSessionEnv();
      // Enable 4K UHD & Blu-Ray AACS 2.0/2.1 + BD+ decryption via MakeMKV's libmmbd when available
      if (mediaType === 'bluray' || mediaType === 'uhd') {
        const mmbdPath = [
          '/snap/makemkv/current/usr/lib/libmmbd.so.0',
          '/usr/lib/libmmbd.so.0',
          '/usr/lib/x86_64-linux-gnu/libmmbd.so.0',
          '/usr/local/lib/libmmbd.so.0'
        ].find(p => {
          try { return fs.existsSync(p); } catch (e) { return false; }
        });
        if (mmbdPath) {
          try {
            const shimDir = path.join(logDir, 'mmbd-shim');
            fs.mkdirSync(shimDir, { recursive: true, mode: 0o755 });
            for (const linkName of ['libaacs.so.0', 'libbdplus.so.0']) {
              const linkPath = path.join(shimDir, linkName);
              try { fs.unlinkSync(linkPath); } catch (e) {}
              fs.symlinkSync(mmbdPath, linkPath);
            }
            const mmbdDir = path.dirname(mmbdPath);
            vlcEnv.LD_LIBRARY_PATH = [shimDir, mmbdDir, vlcEnv.LD_LIBRARY_PATH].filter(Boolean).join(':');
          } catch (e) {}
        }
      }

      const child = spawn(vlcBin, vlcArgs, {
        env: vlcEnv,
        stdio: ['ignore', logFd, logFd]
      });
      if (typeof logFd === 'number') {
        child.on('close', () => { try { fs.closeSync(logFd); } catch (e) {} });
        child.on('error', () => { try { fs.closeSync(logFd); } catch (e) {} });
      }

      activePluginProc = child;
      activePluginSpec = { id: 'disc-player', mrl };
      createChromeFlyoutWindow();

      child.on('error', () => { restoreKioskAfterPlugin(); });
      child.on('close', () => { restoreKioskAfterPlugin(); });

      return { ok: true, mrl };
    } catch (err) {
      restoreKioskAfterPlugin();
      return { ok: false, message: err.message || 'Failed to launch VLC disc player.' };
    }
  });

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
        '--start-fullscreen',
        '--ozone-platform=x11',
        '--disable-gpu-sandbox',
        '--password-store=basic',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-infobars',
        '--disable-session-crashed-bubble',
        '--disable-features=TranslateUI',
        '--autoplay-policy=no-user-gesture-required',
        '--enable-features=GamepadButtonAxisEvents',
        targetUrl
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
      createChromeFlyoutWindow();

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

  // ==========================================
  // Re-run latest install.sh from GUI (with sudo/admin auth)
  // ==========================================
  let installerRunning = false;

  function fetchHttpsText(url, timeoutMs = 15000, redirectsLeft = 4) {
    return new Promise((resolve) => {
      try {
        const req = https.get(url, { headers: { 'User-Agent': 'StreamingDevice-Host-Installer/1.0' } }, (res) => {
          if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirectsLeft > 0) {
            res.resume();
            resolve(fetchHttpsText(res.headers.location, timeoutMs, redirectsLeft - 1));
            return;
          }
          let data = '';
          res.setEncoding('utf8');
          res.on('data', chunk => { data += chunk; });
          res.on('end', () => {
            if (res.statusCode >= 200 && res.statusCode < 300) {
              resolve({ ok: true, text: data });
            } else {
              resolve({ ok: false, message: `HTTP ${res.statusCode}` });
            }
          });
        });
        req.setTimeout(timeoutMs, () => {
          req.destroy();
          resolve({ ok: false, message: 'Request timed out' });
        });
        req.on('error', (err) => resolve({ ok: false, message: err.message || 'Network error' }));
      } catch (err) {
        resolve({ ok: false, message: err.message || 'Request failed' });
      }
    });
  }

  function detectSudoAdminHint() {
    const currentUser = (() => {
      try { return os.userInfo().username || ''; } catch (e) { return process.env.USER || ''; }
    })();
    let sudoMembers = [];
    try {
      if (fs.existsSync('/etc/group')) {
        const lines = fs.readFileSync('/etc/group', 'utf8').split('\n');
        for (const line of lines) {
          if (/^(sudo|wheel):/.test(line)) {
            const membersStr = (line.split(':')[3] || '').trim();
            if (membersStr) {
              membersStr.split(',').map(s => s.trim()).filter(Boolean).forEach(u => {
                if (!sudoMembers.includes(u)) sudoMembers.push(u);
              });
            }
          }
        }
      }
    } catch (e) {}
    const currentIsSudo = Boolean(currentUser && sudoMembers.includes(currentUser));
    const suggestedAdmin = currentIsSudo ? currentUser : (sudoMembers[0] || currentUser || 'root');
    return { currentUser, currentIsSudo, suggestedAdmin, sudoMembers };
  }

  ipcMain.handle('get-sudo-admin-hint', async () => {
    return detectSudoAdminHint();
  });

  ipcMain.handle('verify-admin-password', async (_event, payload = {}) => {
    if (process.platform !== 'linux') {
      return { ok: false, message: 'Admin password verification is only supported on Linux.' };
    }
    const hint = detectSudoAdminHint();
    const kioskUser = hint.currentUser || 'kiosk';
    const adminUser = String(payload.username || hint.suggestedAdmin || kioskUser).trim();
    const password = String(payload.password || '');
    if (!/^[a-z_][a-z0-9_-]*[$]?$/i.test(adminUser)) {
      return { ok: false, message: 'Invalid Linux username.' };
    }
    if (!password) {
      return { ok: false, message: 'Please enter your admin password.' };
    }
    return await runElevatedCmd({
      adminUser,
      kioskUser,
      password,
      cmdArgs: ['true'],
      timeoutMs: 15000
    });
  });

  function runElevatedCmd({ adminUser, kioskUser, password, cmdArgs, emitLog, timeoutMs = 900000 }) {
    return new Promise((resolve) => {
      let stderrTail = '';
      let authFailed = false;
      let child;

      const handleData = (chunk, isErr) => {
        const text = chunk.toString('utf8');
        if (/sorry, try again|incorrect password|authentication failure|is not in the sudoers file/i.test(text)) {
          authFailed = true;
        }
        const lines = text.split(/[\r\n]+/);
        for (const l of lines) {
          const cleaned = l.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '').trim();
          if (!cleaned) continue;
          if (isErr) stderrTail = cleaned;
          if (typeof emitLog === 'function') emitLog(cleaned);
        }
      };

      const useDirectSudo = (adminUser === kioskUser);
      try {
        if (useDirectSudo) {
          child = spawn('sudo', ['-S', '-k', '-p', '', ...cmdArgs], {
            env: Object.assign({}, process.env, { LC_ALL: 'C', DEBIAN_FRONTEND: 'noninteractive' })
          });
          child.stdin.write(password + '\n');
          child.stdin.end();
        } else {
          const pyRunner = [
            'import os, pty, select, subprocess, sys',
            'admin = sys.argv[1]',
            'pw = sys.stdin.readline().rstrip("\\r\\n")',
            'cmd_args = sys.argv[2:]',
            'sh_quote = lambda s: "\'" + s.replace("\'", "\'\\"\'\\"\'") + "\'"',
            'inner = " ".join(sh_quote(a) for a in cmd_args)',
            'if admin == "root":',
            '    su_cmd = ["su", "-", "root", "-c", inner]',
            'else:',
            '    su_cmd = ["su", "-", admin, "-c", "sudo -S -k -p \'[SUDO_PW]\' " + inner]',
            'pid, fd = pty.fork()',
            'if pid == 0:',
            '    os.environ["DEBIAN_FRONTEND"] = "noninteractive"',
            '    os.environ["LC_ALL"] = "C"',
            '    os.execvp(su_cmd[0], su_cmd)',
            'sent_su = False',
            'sent_sudo = False',
            'buf = b""',
            'while True:',
            '    r, _, _ = select.select([fd], [], [], 0.2)',
            '    if fd in r:',
            '        try:',
            '            data = os.read(fd, 4096)',
            '        except OSError:',
            '            break',
            '        if not data:',
            '            break',
            '        buf = (buf + data)[-512:]',
            '        low = buf.lower()',
            '        if (not sent_su) and (b"password:" in low):',
            '            os.write(fd, (pw + "\\n").encode("utf-8"))',
            '            sent_su = True',
            '            buf = b""',
            '            continue',
            '        if (not sent_sudo) and (b"[sudo_pw]" in low):',
            '            os.write(fd, (pw + "\\n").encode("utf-8"))',
            '            sent_sudo = True',
            '            buf = b""',
            '            continue',
            '        sys.stdout.buffer.write(data.replace(b"[SUDO_PW]", b""))',
            '        sys.stdout.buffer.flush()',
            '    else:',
            '        wpid, status = os.waitpid(pid, os.WNOHANG)',
            '        if wpid == pid:',
            '            sys.exit(os.waitstatus_to_exitcode(status))',
            '_, status = os.waitpid(pid, 0)',
            'sys.exit(os.waitstatus_to_exitcode(status))'
          ].join('\n');

          child = spawn('python3', ['-u', '-c', pyRunner, adminUser, ...cmdArgs], {
            env: Object.assign({}, process.env, { LC_ALL: 'C', DEBIAN_FRONTEND: 'noninteractive' })
          });
          child.stdin.write(password + '\n');
          child.stdin.end();
        }
      } catch (err) {
        resolve({ ok: false, code: -1, message: err.message || 'Failed to start elevated process.' });
        return;
      }

      const timeout = setTimeout(() => {
        try { child.kill('SIGTERM'); } catch (e) {}
        resolve({ ok: false, code: -1, message: 'Operation timed out.' });
      }, timeoutMs);

      child.stdout.on('data', (d) => handleData(d, false));
      child.stderr.on('data', (d) => handleData(d, true));
      child.on('error', (err) => {
        clearTimeout(timeout);
        resolve({ ok: false, code: -1, message: err.message || 'Elevated process error.' });
      });
      child.on('close', (code) => {
        clearTimeout(timeout);
        if (code === 0) {
          resolve({ ok: true, code: 0, message: 'Completed successfully.' });
        } else if (authFailed) {
          resolve({ ok: false, code, authFailed: true, message: `Authentication failed for '${adminUser}'. Check username/password and sudo privileges.` });
        } else {
          resolve({ ok: false, code, message: stderrTail || `Command exited with code ${code}.` });
        }
      });
    });
  }

  ipcMain.handle('sync-root-helpers', async (_event, payload = {}) => {
    if (process.platform !== 'linux') {
      return { ok: false, message: 'Root helper sync is only supported on Linux.' };
    }
    const hint = detectSudoAdminHint();
    const kioskUser = hint.currentUser || 'kiosk';
    const adminUser = String(payload.username || hint.suggestedAdmin || kioskUser).trim();
    const password = String(payload.password || '');
    if (!/^[a-z_][a-z0-9_-]*[$]?$/i.test(adminUser)) {
      return { ok: false, message: 'Invalid Linux username.' };
    }

    const syncStatus = updater.getPrivilegedSyncStatus();
    const targets = syncStatus.outOfSyncHelpers || [];
    if (targets.length === 0) {
      return { ok: true, message: 'All root-owned helpers are already up to date.' };
    }

    const hostRoot = path.resolve(__dirname);
    const pluginsRoot = path.resolve(plugins.PLUGINS_DIR);
    const shellLines = [
      'set -euo pipefail',
      `mkdir -p '${ROOT_LIBEXEC_DIR}'`,
      `chown root:root '${ROOT_LIBEXEC_DIR}'`,
      `chmod 0755 '${ROOT_LIBEXEC_DIR}'`
    ];
    for (const h of targets) {
      if (!/^[a-z0-9._-]+-helper\.sh$/i.test(h.name)) continue;
      const resolvedSrc = path.resolve(h.srcPath);
      const allowed = resolvedSrc.startsWith(hostRoot + path.sep) || resolvedSrc.startsWith(pluginsRoot + path.sep);
      if (!allowed || !fs.existsSync(resolvedSrc)) continue;
      const safeSrc = resolvedSrc.replace(/'/g, "'\"'\"'");
      const safeDst = path.join(ROOT_LIBEXEC_DIR, h.name);
      shellLines.push(`install -o root -g root -m 0755 '${safeSrc}' '${safeDst}'`);
      shellLines.push(`echo "Synced ${h.name}"`);
    }

    const res = await runElevatedCmd({
      adminUser,
      kioskUser,
      password,
      cmdArgs: ['bash', '-c', shellLines.join('\n')],
      emitLog: (line) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('installer-log', { line });
        }
      },
      timeoutMs: 30000
    });

    if (res.ok && typeof triggerNetworkSync === 'function') {
      lastWanFirewallFailAt = 0;
      lastWanFirewallKey = null;
      triggerNetworkSync();
    }
    return res;
  });

  ipcMain.handle('run-system-installer', async (_event, payload = {}) => {
    if (process.platform !== 'linux') {
      return { ok: false, message: 'System installer is only supported on Linux.' };
    }
    if (installerRunning) {
      return { ok: false, message: 'Installer is already running.' };
    }

    const emitLog = (line) => {
      const clean = String(line || '').replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '').trim();
      if (!clean) return;
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('installer-log', { line: clean });
      }
    };

    const cfg = updater.loadConfig();
    const repoUrl = String(payload.repoUrl || cfg.repoUrl || updater.DEFAULT_REPO_URL).trim();
    const branch = String(payload.branch || cfg.branch || 'main').trim();
    const autoReboot = payload.reboot !== false;
    const hint = detectSudoAdminHint();
    const kioskUser = hint.currentUser || 'kiosk';
    const adminUser = String(payload.username || hint.suggestedAdmin || kioskUser).trim();
    const password = String(payload.password || '');

    if (!/^[a-z_][a-z0-9_-]*[$]?$/i.test(adminUser)) {
      return { ok: false, message: 'Invalid Linux username.' };
    }
    if (!/^[a-zA-Z0-9._/-]+$/.test(branch)) {
      return { ok: false, message: 'Invalid git branch name.' };
    }
    if (!/^https:\/\/github\.com\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+(?:\.git)?$/i.test(repoUrl)) {
      return { ok: false, message: 'Repository URL must be a valid https://github.com/<owner>/<repo> URL.' };
    }

    installerRunning = true;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-installer-'));
    try { fs.chmodSync(tmpDir, 0o711); } catch (e) {}
    const tmpScript = path.join(tmpDir, 'install.sh');

    try {
      // 1. Download latest install.sh directly from GitHub (resolving HEAD SHA to bypass raw CDN cache)
      const parsed = repoUrl.replace(/\/+$/, '').match(/github\.com[/:]([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i);
      let scriptText = '';
      if (parsed) {
        const owner = parsed[1];
        const repo = parsed[2];
        let ref = branch;
        emitLog(`Checking latest ${branch} commit on ${owner}/${repo}...`);
        const shaRes = await new Promise((resolve) => {
          execFile('git', ['ls-remote', '--heads', `https://github.com/${owner}/${repo}.git`, branch], { timeout: 10000 }, (err, stdout) => {
            const m = (!err && stdout) ? stdout.trim().match(/^([0-9a-f]{7,40})\s+/i) : null;
            resolve(m ? m[1] : null);
          });
        });
        if (shaRes) ref = shaRes;
        const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/install.sh?t=${Date.now()}`;
        emitLog(`Downloading latest install.sh (${ref.slice(0, 7)})...`);
        const dl = await fetchHttpsText(rawUrl, 15000);
        if (dl.ok && dl.text && dl.text.startsWith('#!/')) {
          scriptText = dl.text;
        } else {
          emitLog(`Remote download failed (${dl.message || 'invalid script'}), falling back to local install.sh...`);
        }
      }

      if (!scriptText) {
        const localScript = path.join(__dirname, 'install.sh');
        if (!fs.existsSync(localScript)) {
          return { ok: false, message: 'Could not download install.sh and no local copy was found.' };
        }
        scriptText = fs.readFileSync(localScript, 'utf8');
      }

      fs.writeFileSync(tmpScript, scriptText, { mode: 0o755 });
      emitLog(`Starting installer as '${adminUser}' for kiosk user '${kioskUser}' (${branch})...`);

      const scriptArgs = ['--user', kioskUser, '--repo', repoUrl, '--branch', branch];
      if (autoReboot) scriptArgs.push('--reboot');

      const result = await new Promise((resolve) => {
        let stderrTail = '';
        let authFailed = false;
        let child;

        const handleData = (chunk, isErr) => {
          const text = chunk.toString('utf8');
          if (/sorry, try again|incorrect password|authentication failure|is not in the sudoers file/i.test(text)) {
            authFailed = true;
          }
          const lines = text.split(/[\r\n]+/);
          for (const l of lines) {
            const cleaned = l.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '').trim();
            if (!cleaned) continue;
            if (isErr) stderrTail = cleaned;
            emitLog(cleaned);
          }
        };

        const useDirectSudo = (adminUser === kioskUser);
        try {
          if (useDirectSudo) {
            child = spawn('sudo', ['-S', '-k', '-p', '', 'bash', tmpScript, ...scriptArgs], {
              env: Object.assign({}, process.env, { LC_ALL: 'C', DEBIAN_FRONTEND: 'noninteractive' })
            });
            child.stdin.write(password + '\n');
            child.stdin.end();
          } else {
            // Authenticate as another admin user (e.g. when kiosk user is not in sudo group) via Python PTY
            const pyRunner = [
              'import os, pty, select, subprocess, sys, time',
              'admin = sys.argv[1]',
              'pw = sys.stdin.readline().rstrip("\\r\\n")',
              'cmd_args = sys.argv[2:]',
              'sh_quote = lambda s: "\'" + s.replace("\'", "\'\\"\'\\"\'") + "\'"',
              'inner = " ".join(sh_quote(a) for a in cmd_args)',
              'if admin == "root":',
              '    su_cmd = ["su", "-", "root", "-c", inner]',
              'else:',
              '    su_cmd = ["su", "-", admin, "-c", "sudo -S -k -p \'[SUDO_PW]\' " + inner]',
              'pid, fd = pty.fork()',
              'if pid == 0:',
              '    os.environ["DEBIAN_FRONTEND"] = "noninteractive"',
              '    os.environ["LC_ALL"] = "C"',
              '    os.execvp(su_cmd[0], su_cmd)',
              'sent_su = False',
              'sent_sudo = False',
              'buf = b""',
              'while True:',
              '    r, _, _ = select.select([fd], [], [], 0.2)',
              '    if fd in r:',
              '        try:',
              '            data = os.read(fd, 4096)',
              '        except OSError:',
              '            break',
              '        if not data:',
              '            break',
              '        buf = (buf + data)[-512:]',
              '        low = buf.lower()',
              '        if (not sent_su) and (b"password:" in low):',
              '            os.write(fd, (pw + "\\n").encode("utf-8"))',
              '            sent_su = True',
              '            buf = b""',
              '            continue',
              '        if (not sent_sudo) and (b"[sudo_pw]" in low):',
              '            os.write(fd, (pw + "\\n").encode("utf-8"))',
              '            sent_sudo = True',
              '            buf = b""',
              '            continue',
              '        sys.stdout.buffer.write(data.replace(b"[SUDO_PW]", b""))',
              '        sys.stdout.buffer.flush()',
              '    else:',
              '        wpid, status = os.waitpid(pid, os.WNOHANG)',
              '        if wpid == pid:',
              '            sys.exit(os.waitstatus_to_exitcode(status))',
              '_, status = os.waitpid(pid, 0)',
              'sys.exit(os.waitstatus_to_exitcode(status))'
            ].join('\n');

            child = spawn('python3', ['-u', '-c', pyRunner, adminUser, 'bash', tmpScript, ...scriptArgs], {
              env: Object.assign({}, process.env, { LC_ALL: 'C', DEBIAN_FRONTEND: 'noninteractive' })
            });
            child.stdin.write(password + '\n');
            child.stdin.end();
          }
        } catch (err) {
          resolve({ ok: false, code: -1, message: err.message || 'Failed to start installer process.' });
          return;
        }

        const timeout = setTimeout(() => {
          try { child.kill('SIGTERM'); } catch (e) {}
          resolve({ ok: false, code: -1, message: 'Installer timed out after 15 minutes.' });
        }, 900000);

        child.stdout.on('data', (d) => handleData(d, false));
        child.stderr.on('data', (d) => handleData(d, true));
        child.on('error', (err) => {
          clearTimeout(timeout);
          resolve({ ok: false, code: -1, message: err.message || 'Installer process error.' });
        });
        child.on('close', (code) => {
          clearTimeout(timeout);
          if (code === 0) {
            resolve({ ok: true, code: 0, message: 'System installer completed successfully.' });
          } else if (authFailed) {
            resolve({ ok: false, code, authFailed: true, message: `Authentication failed for '${adminUser}'. Check username/password and sudo privileges.` });
          } else {
            resolve({ ok: false, code, message: stderrTail || `Installer exited with code ${code}.` });
          }
        });
      });

      // After installer completes, force a fresh WAN firewall & network sync
      if (result.ok && typeof triggerNetworkSync === 'function') {
        lastWanFirewallFailAt = 0;
        lastWanFirewallKey = null;
        triggerNetworkSync();
      }

      return result;
    } catch (err) {
      return { ok: false, message: err.message || 'Unexpected installer error.' };
    } finally {
      installerRunning = false;
      try { if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
    }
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

  // Optional automatic GitHub fast-forward update on boot (only if enabled, clean, and requires no root changes)
  try {
    const cfg = updater.loadConfig();
    if (cfg.autoUpdateOnBoot) {
      const local = await updater.getLocalRepoStatus();
      if (local.isClean) {
        const check = await updater.checkForUpdates(cfg);
        if (check.ok && check.updateAvailable && !check.needsRoot) {
          await updater.installUpdate({ forceStashLocal: false });
        } else if (check.ok && check.needsRoot) {
          console.log('Boot auto-update skipped: system/helper update requires admin authentication.');
        }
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

  // ==========================================
  // Generic WAN Lockdown Firewall Sync
  // Automatically drops unsolicited inbound WAN traffic whenever any router/hotspot plugin is active.
  // ==========================================
  const wanFirewallState = {
    active: false,
    lockedIfaces: [],
    error: ''
  };
  let lastWanFirewallKey = null;
  let lastWanFirewallFailAt = 0;
  let wanFirewallSyncInFlight = false;
  let triggerNetworkSync = null;

  function runNetworkHelper(args) {
    return new Promise((resolve) => {
      if (process.platform !== 'linux') {
        resolve({ ok: false, stdout: '', stderr: 'Linux only' });
        return;
      }
      const helperPath = resolvePrivilegedHelperPath('network-helper.sh', path.join(__dirname, 'network-helper.sh'));
      if (!fs.existsSync(helperPath)) {
        resolve({ ok: false, stdout: '', stderr: 'network-helper.sh not found' });
        return;
      }
      execFile('sudo', ['-n', helperPath, ...args], {
        timeout: 10000,
        env: Object.assign({}, process.env, { LC_ALL: 'C' })
      }, (err, stdout, stderr) => {
        resolve({
          ok: !err,
          stdout: (stdout || '').toString().trim(),
          stderr: (stderr || '').toString().trim()
        });
      });
    });
  }

  async function syncWanFirewall(ctx) {
    if (process.platform !== 'linux' || !ctx || wanFirewallSyncInFlight) return wanFirewallState;
    wanFirewallSyncInFlight = true;
    try {
      const apSet = new Set(ctx.apIfaces || []);
      if (ctx.lanIface) apSet.add(ctx.lanIface);

      const shouldLock = Boolean(ctx.routerActive && ctx.isolateWan);
      const targetIfaces = [];
      if (shouldLock) {
        if (ctx.wanIface && !apSet.has(ctx.wanIface)) targetIfaces.push(ctx.wanIface);
        if (ctx.vpnIface && !apSet.has(ctx.vpnIface) && !targetIfaces.includes(ctx.vpnIface)) {
          targetIfaces.push(ctx.vpnIface);
        }
      }

      const desiredKey = (shouldLock && targetIfaces.length > 0)
        ? `locked:${targetIfaces.join(',')}`
        : 'unlocked';

      if (desiredKey === lastWanFirewallKey) {
        return wanFirewallState;
      }
      // Avoid hammering sudo every 5s if sudoers hasn't been updated yet
      if (desiredKey !== 'unlocked' && wanFirewallState.error && (Date.now() - lastWanFirewallFailAt) < 60000) {
        return wanFirewallState;
      }

      if (desiredKey.startsWith('locked:')) {
        const res = await runNetworkHelper(['lock-wan', ...targetIfaces]);
        if (res.ok) {
          wanFirewallState.active = true;
          wanFirewallState.lockedIfaces = targetIfaces;
          wanFirewallState.error = '';
          lastWanFirewallKey = desiredKey;
          console.log(`WAN lockdown enabled on: ${targetIfaces.join(', ')}`);
        } else {
          wanFirewallState.active = false;
          wanFirewallState.lockedIfaces = [];
          wanFirewallState.error = res.stderr || 'Unable to apply WAN firewall rules';
          lastWanFirewallFailAt = Date.now();
        }
      } else {
        const res = await runNetworkHelper(['unlock-wan']);
        if (res.ok || lastWanFirewallKey === null) {
          wanFirewallState.active = false;
          wanFirewallState.lockedIfaces = [];
          wanFirewallState.error = '';
          lastWanFirewallKey = 'unlocked';
        }
      }
    } finally {
      wanFirewallSyncInFlight = false;
    }
    return wanFirewallState;
  }

  async function refreshNetworkAndFirewall() {
    if (phoneRemoteServer && phoneRemoteEnabled) {
      const net = await phoneRemoteServer.refreshNetwork();
      if (net && net.context) {
        await syncWanFirewall(net.context);
        return Object.assign({}, net.context, {
          wanFirewallActive: wanFirewallState.active,
          wanFirewallIfaces: wanFirewallState.lockedIfaces,
          wanFirewallError: wanFirewallState.error
        });
      }
    }
    const ctx = await networkContext.getNetworkContext();
    await syncWanFirewall(ctx);
    return Object.assign({}, ctx, {
      wanFirewallActive: wanFirewallState.active,
      wanFirewallIfaces: wanFirewallState.lockedIfaces,
      wanFirewallError: wanFirewallState.error
    });
  }

  triggerNetworkSync = () => {
    refreshNetworkAndFirewall().catch(() => {});
  };

  ipcMain.handle('get-network-context', async () => {
    return await refreshNetworkAndFirewall();
  });

  ipcMain.handle('notify-network-state-changed', async () => {
    lastWanFirewallFailAt = 0;
    return await refreshNetworkAndFirewall();
  });

  ipcMain.on('viewer-flyout-state', (_event, isVisible) => {
    viewerFlyoutOpen = Boolean(isVisible);
  });

  ipcMain.on('get-device-name', (event) => {
    event.returnValue = getDeviceName();
  });

  ipcMain.on('get-cast-device-name', (event) => {
    event.returnValue = getDeviceName();
  });

  ipcMain.on('set-cast-device-name', (_event, name) => {
    const cleaned = String(name || '').trim();
    cachedDeviceName = cleaned || null;
  });

  ipcMain.handle('set-device-name', async (_event, payload = {}) => {
    const cleaned = String(payload && payload.name !== undefined ? payload.name : payload || '').trim();
    const syncHostname = Boolean(payload && payload.syncHostname);
    cachedDeviceName = cleaned || null;
    const effectiveName = getDeviceName();

    let hostnameSynced = false;
    let hostnameError = '';
    let currentHostname = '';
    try { currentHostname = os.hostname() || ''; } catch (e) {}

    if (syncHostname && process.platform === 'linux') {
      const slug = slugifyHostname(effectiveName);
      if (slug) {
        const tryHostnamectl = (bin, args) => new Promise((resolve) => {
          execFile(bin, args, { timeout: 5000 }, (err, _out, stderr) => {
            resolve({ ok: !err, stderr: (stderr || (err && err.message) || '').trim() });
          });
        });
        let res = await tryHostnamectl('hostnamectl', ['set-hostname', slug]);
        if (!res.ok) {
          res = await tryHostnamectl('sudo', ['-n', 'hostnamectl', 'set-hostname', slug]);
        }
        if (res.ok) {
          hostnameSynced = true;
          currentHostname = slug;
        } else {
          hostnameError = res.stderr || 'Insufficient permissions to change OS hostname.';
        }
      }
    }

    if (watchSyncEngine && typeof watchSyncEngine.setDeviceName === 'function') {
      watchSyncEngine.setDeviceName(effectiveName);
    }

    return {
      ok: true,
      deviceName: effectiveName,
      hostname: currentHostname,
      hostnameSynced,
      hostnameError
    };
  });

  ipcMain.on('chrome-flyout-state', (_event, isVisible) => {
    if (!chromeFlyoutWindow || chromeFlyoutWindow.isDestroyed()) return;
    try {
      const primary = screen.getPrimaryDisplay();
      const bounds = (primary && primary.bounds) ? primary.bounds : { x: 0, y: 0, width: 1920, height: 1080 };
      const targetWidth = isVisible ? 96 : 16;
      chromeFlyoutWindow.setBounds({
        x: bounds.x,
        y: bounds.y,
        width: targetWidth,
        height: bounds.height
      });
      if (isVisible) {
        chromeFlyoutWindow.setAlwaysOnTop(true, 'screen-saver');
        if (typeof chromeFlyoutWindow.moveTop === 'function') chromeFlyoutWindow.moveTop();
      }
    } catch (e) {}
  });

  ipcMain.handle('chrome-flyout-action', async (_event, action) => {
    const act = String(action || '');
    if (act === 'home') {
      stopActivePluginSync();
      if (mainWindow && !mainWindow.isDestroyed() && !isOnLoginScreen()) {
        mainWindow.loadFile(path.join(__dirname, 'index.html')).catch(() => {});
      }
      return { ok: true };
    }
    if (act === 'back') {
      runXdotool(['key', '--clearmodifiers', 'Alt+Left']);
      return { ok: true };
    }
    if (act === 'forward') {
      runXdotool(['key', '--clearmodifiers', 'Alt+Right']);
      return { ok: true };
    }
    if (act === 'refresh') {
      runXdotool(['key', '--clearmodifiers', 'F5']);
      return { ok: true };
    }
    return { ok: false };
  });

  // Watch Together LAN Sync Engine
  watchSyncEngine = new WatchSyncEngine({ deviceName: getDeviceName() });
  watchSyncEngine.on('status', (status) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      try { mainWindow.webContents.send('watch-sync-status', status); } catch (e) {}
    }
    if (activeGuestWebContents && !activeGuestWebContents.isDestroyed()) {
      try { activeGuestWebContents.send('watch-sync-active', Boolean(status && status.active)); } catch (e) {}
    }
  });
  watchSyncEngine.on('apply-state', (state) => {
    if (activeGuestWebContents && !activeGuestWebContents.isDestroyed()) {
      try {
        activeGuestWebContents.send('watch-sync-command', {
          state,
          clockOffsetMs: watchSyncEngine.clockOffsetMs || 0
        });
      } catch (e) {}
    }
  });
  watchSyncEngine.on('navigate', ({ url, ua }) => {
    if (!url || !/^https?:\/\//i.test(url)) return;
    if (!mainWindow || mainWindow.isDestroyed() || isOnLoginScreen()) return;
    suppressRemoteNavUntil = Date.now() + 2500;
    const query = { url };
    if (ua === 'tv' || /youtube\.com\/tv/i.test(url)) query.ua = 'tv';
    mainWindow.loadFile(path.join(__dirname, 'viewer.html'), { query }).catch(() => {});
  });

  ipcMain.handle('watch-sync-get-status', () => {
    watchSyncEngine.startDiscovery();
    return watchSyncEngine.getStatus();
  });

  ipcMain.handle('watch-sync-host', async (_event, opts = {}) => {
    return await watchSyncEngine.hostRoom(opts);
  });

  ipcMain.handle('watch-sync-join', async (_event, opts = {}) => {
    return await watchSyncEngine.joinRoom(opts);
  });

  ipcMain.handle('watch-sync-leave', () => {
    watchSyncEngine.leaveRoom();
    return { ok: true, status: watchSyncEngine.getStatus() };
  });

  ipcMain.handle('watch-sync-update-settings', (_event, opts = {}) => {
    return watchSyncEngine.updateRoomSettings(opts);
  });

  ipcMain.handle('watch-sync-launch-url', (_event, payload = {}) => {
    const url = String(payload.url || '').trim();
    const ua = String(payload.ua || '').trim();
    if (!/^https?:\/\//i.test(url)) return { ok: false, message: 'Invalid URL.' };
    if (watchSyncEngine && watchSyncEngine.role !== 'idle') {
      watchSyncEngine.reportLocalUrlChange(url, ua);
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      suppressRemoteNavUntil = Date.now() + 2500;
      const query = { url };
      if (ua === 'tv' || /youtube\.com\/tv/i.test(url)) query.ua = 'tv';
      mainWindow.loadFile(path.join(__dirname, 'viewer.html'), { query }).catch(() => {});
    }
    return { ok: true };
  });

  ipcMain.on('watch-sync-video-event', (_event, evt) => {
    if (!watchSyncEngine || watchSyncEngine.role === 'idle') return;
    watchSyncEngine.reportLocalVideoEvent(evt);
  });

  // Persistent Background RipDisc Runner
  ripJobRunner = new RipJobRunner();
  let lastRipActive = false;
  ripJobRunner.on('state', (st) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      try { mainWindow.webContents.send('rip-disc-state', st); } catch (e) {}
    }
    // Fire a systemwide notification overlay once when a background rip transitions to done
    if (lastRipActive && !st.active && st.done) {
      const wasCancelled = /cancel/i.test(String(st.doneSub || ''));
      if (!wasCancelled) {
        showSystemToast({
          eyebrow: 'Rowe Disc Ripper',
          title: st.doneTitle || (st.success ? 'Disc Rip Complete' : 'Disc Rip Failed'),
          body: st.doneSub || (st.success ? 'Added to your library.' : 'Open RipDisc for details.'),
          type: st.success ? 'success' : 'error',
          durationMs: st.success ? 8000 : 9500
        });
      }
    }
    lastRipActive = Boolean(st.active);
  });
  ipcMain.handle('show-system-toast', (_event, payload = {}) => {
    showSystemToast(payload);
    return { ok: true };
  });
  ipcMain.handle('rip-disc-get-state', () => ripJobRunner.getState());
  ipcMain.handle('rip-disc-hw-info', async () => await ripJobRunner.detectHardwareProfile());
  ipcMain.handle('rip-disc-scan-titles', async (_event, payload = {}) => await ripJobRunner.scanDiscTitles(payload));
  ipcMain.handle('rip-disc-start', async (_event, payload = {}) => await ripJobRunner.start(payload));
  ipcMain.handle('rip-disc-cancel', () => ripJobRunner.cancel());
  ipcMain.handle('rip-disc-clear-done', () => ripJobRunner.clearDone());
  ipcMain.handle('rip-disc-retry-transfer', async (_event, payload = {}) => await ripJobRunner.retryPendingTransfer(payload));
  ipcMain.handle('rip-disc-discard-pending', (_event, payload = {}) => ripJobRunner.discardPendingTransfer(Boolean(payload && payload.cleanTemp)));
  ipcMain.handle('rip-disc-clean-temp', () => ripJobRunner.cleanLastTempDir());

  ipcMain.handle('get-phone-remote-info', async () => {
    if (!phoneRemoteServer) return { ok: false, enabled: false, running: false, clients: 0 };
    if (!phoneRemoteEnabled) {
      return { ok: true, enabled: false, running: false, clients: 0, qrSvg: '', url: '', hasNetwork: false };
    }
    const info = await phoneRemoteServer.getInfo();
    return Object.assign({ enabled: true, wanFirewallActive: wanFirewallState.active }, info);
  });

  ipcMain.handle('rotate-phone-remote-token', async () => {
    if (!phoneRemoteServer || typeof phoneRemoteServer.rotateAuth !== 'function') {
      return { ok: false };
    }
    phoneRemoteServer.rotateAuth();
    const info = await phoneRemoteServer.getInfo();
    return Object.assign({ enabled: phoneRemoteEnabled, wanFirewallActive: wanFirewallState.active }, info);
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
      executeTvPowerAction('shutdown');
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
    isLoggedIn: () => !isOnLoginScreen(),
    onNetworkContextUpdate: (ctx) => {
      syncWanFirewall(ctx).catch(() => {});
    }
  });
  if (phoneRemoteEnabled) {
    phoneRemoteServer.start().then((res) => {
      if (res && res.ok) {
        console.log(`Phone remote server listening on ${res.bindHost || '0.0.0.0'}:${res.port}`);
      }
    });
  } else {
    // Still keep WAN lockdown firewall synchronized even if Phone Remote is disabled
    refreshNetworkAndFirewall().catch(() => {});
    setInterval(() => {
      if (!phoneRemoteEnabled) refreshNetworkAndFirewall().catch(() => {});
    }, 10000);
  }

  // Watch ~/.config/streaming-device/network-state.json for instant plugin router toggles
  try {
    if (!fs.existsSync(plugins.CONFIG_DIR)) {
      fs.mkdirSync(plugins.CONFIG_DIR, { recursive: true, mode: 0o700 });
    }
    let stateWatchDebounce = null;
    fs.watch(plugins.CONFIG_DIR, (_eventType, filename) => {
      if (filename && filename !== 'network-state.json') return;
      clearTimeout(stateWatchDebounce);
      stateWatchDebounce = setTimeout(() => {
        if (typeof triggerNetworkSync === 'function') triggerNetworkSync();
      }, 250);
    });
  } catch (e) {}

  createWindow();

  // Run installed plugins' background onBoot hooks without delaying UI
  plugins.runInstalledPluginBootHooks();

  // Ensure hardware power key is always configured to power off (non-blocking)
  if (process.platform === 'linux') {
    try {
      const helperPath = resolvePrivilegedHelperPath('power-helper.sh', path.join(__dirname, 'power-helper.sh'));
      if (fs.existsSync(helperPath)) {
        execFile('sudo', ['-n', helperPath, 'apply-power-key', 'poweroff'], { timeout: 8000 }, () => {});
      }
    } catch (e) {}
  }
});

app.on('before-quit', () => {
  destroySystemToastWindow();
  if (ripJobRunner) {
    try { ripJobRunner.cancel(); } catch (e) {}
  }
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
