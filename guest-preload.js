const { webFrame, ipcRenderer } = require('electron');

let castDeviceName = 'Rowe TV';
try {
  const fromMain = ipcRenderer.sendSync('get-cast-device-name');
  if (typeof fromMain === 'string' && fromMain.trim()) {
    castDeviceName = fromMain.trim();
  }
} catch (e) {}

const castNameJson = JSON.stringify(castDeviceName);

const shim = `
(function() {
  try {
    const ua = navigator.userAgent || '';
    const CAST_NAME = ${castNameJson};

    // For Smart TV mode (YouTube TV / Leanback), override the Cast/Lounge display name
    if (ua.includes('SMART-TV') || ua.includes('Cobalt/')) {
      // If the configured Cast name changed, clear cached YouTube Lounge screen IDs
      // so YouTube registers a fresh screen under the new name.
      try {
        if (window.localStorage) {
          const prevName = window.localStorage.getItem('__rowe_cast_name');
          if (prevName !== CAST_NAME) {
            const keysToRemove = [];
            for (let i = 0; i < window.localStorage.length; i++) {
              const k = window.localStorage.key(i);
              if (k && /yt-remote|lounge|mdx|screen_?id/i.test(k)) {
                keysToRemove.push(k);
              }
            }
            keysToRemove.forEach(k => {
              try { window.localStorage.removeItem(k); } catch (e) {}
            });
            window.localStorage.setItem('__rowe_cast_name', CAST_NAME);
          }
        }
      } catch (e) {}

      const toUrlString = (u) => {
        if (typeof u === 'string') return u;
        if (u && typeof u.href === 'string') return u.href;
        if (u && typeof u.toString === 'function') return String(u.toString());
        return '';
      };

      const isLoungeUrl = (u) => {
        const s = toUrlString(u);
        return s.includes('/api/lounge/') || s.includes('/youtubei/v1/mdx');
      };

      const rewriteDeviceJsonString = (str) => {
        try {
          if (typeof str !== 'string') return str;
          let out = str;
          if (/Samsung Smart TV/i.test(out)) {
            out = out.replace(/Samsung Smart TV/gi, CAST_NAME);
          }
          if (out.startsWith('{') && out.endsWith('}')) {
            const obj = JSON.parse(out);
            let changed = false;
            ['name', 'screenName', 'screen_name', 'deviceName', 'device_name', 'friendlyName', 'friendly_name'].forEach(k => {
              if (typeof obj[k] === 'string' && obj[k]) {
                obj[k] = CAST_NAME;
                changed = true;
              }
            });
            if (obj.brand && /samsung/i.test(String(obj.brand))) {
              obj.brand = CAST_NAME;
              if (typeof obj.model === 'string') obj.model = '';
              changed = true;
            }
            if (changed) return JSON.stringify(obj);
          }
          return out;
        } catch (e) {
          return str;
        }
      };

      const rewriteLoungeUrl = (u) => {
        try {
          const s = toUrlString(u);
          if (!isLoungeUrl(s)) return u;
          const parsed = new URL(s, window.location.origin);
          let changed = false;
          ['name', 'screen_name', 'device_name', 'friendly_name'].forEach(key => {
            if (parsed.searchParams.has(key)) {
              parsed.searchParams.set(key, CAST_NAME);
              changed = true;
            }
          });
          if (parsed.searchParams.has('deviceInfo')) {
            parsed.searchParams.set('deviceInfo', rewriteDeviceJsonString(parsed.searchParams.get('deviceInfo')));
            changed = true;
          }
          return changed ? parsed.toString() : u;
        } catch (e) {
          return u;
        }
      };

      const rewriteLoungeBody = (body) => {
        try {
          if (typeof body === 'string') {
            const trimmed = body.trim();
            if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
              return rewriteDeviceJsonString(body);
            }
            if (!body.includes('=')) return body;
            const params = new URLSearchParams(body);
            let changed = false;
            for (const [k, v] of Array.from(params.entries())) {
              if (/^(screen_name|name|device_name|friendly_name)$/i.test(k) || /_(screen_name|name|device_name|friendly_name)$/i.test(k)) {
                params.set(k, CAST_NAME);
                changed = true;
              } else if (/deviceInfo/i.test(k) || /Samsung Smart TV/i.test(v)) {
                const updated = rewriteDeviceJsonString(v);
                if (updated !== v) {
                  params.set(k, updated);
                  changed = true;
                }
              }
            }
            return changed ? params.toString() : body;
          }
          if (body instanceof URLSearchParams) {
            for (const [k, v] of Array.from(body.entries())) {
              if (/^(screen_name|name|device_name|friendly_name)$/i.test(k) || /_(screen_name|name|device_name|friendly_name)$/i.test(k)) {
                body.set(k, CAST_NAME);
              } else if (/deviceInfo/i.test(k) || /Samsung Smart TV/i.test(v)) {
                body.set(k, rewriteDeviceJsonString(v));
              }
            }
            return body;
          }
        } catch (e) {}
        return body;
      };

      if (typeof window.fetch === 'function') {
        const origFetch = window.fetch;
        window.fetch = function(input, init) {
          try {
            const inputUrl = (input && typeof input === 'object' && 'url' in input) ? input.url : input;
            if (isLoungeUrl(inputUrl)) {
              const newUrl = rewriteLoungeUrl(inputUrl);
              if (input && typeof input === 'object' && 'url' in input) {
                if (toUrlString(newUrl) !== toUrlString(input.url)) {
                  input = new Request(toUrlString(newUrl), input);
                }
              } else {
                input = toUrlString(newUrl);
              }
              if (init && init.body) {
                init = Object.assign({}, init, { body: rewriteLoungeBody(init.body) });
              }
            }
          } catch (e) {}
          return origFetch.call(this, input, init);
        };
      }

      if (typeof XMLHttpRequest !== 'undefined') {
        const origOpen = XMLHttpRequest.prototype.open;
        const origSend = XMLHttpRequest.prototype.send;
        XMLHttpRequest.prototype.open = function(method, url) {
          try {
            if (isLoungeUrl(url)) {
              this.__ytLoungeReq = true;
              arguments[1] = toUrlString(rewriteLoungeUrl(url));
            } else {
              this.__ytLoungeReq = false;
            }
          } catch (e) {}
          return origOpen.apply(this, arguments);
        };
        XMLHttpRequest.prototype.send = function(body) {
          try {
            if (this.__ytLoungeReq && body) {
              arguments[0] = rewriteLoungeBody(body);
            }
          } catch (e) {}
          return origSend.apply(this, arguments);
        };
      }

      if (navigator && typeof navigator.sendBeacon === 'function') {
        const origBeacon = navigator.sendBeacon.bind(navigator);
        navigator.sendBeacon = function(url, data) {
          try {
            if (isLoungeUrl(url)) {
              url = toUrlString(rewriteLoungeUrl(url));
              if (data) data = rewriteLoungeBody(data);
            }
          } catch (e) {}
          return origBeacon(url, data);
        };
      }

      return;
    }

    const m = ua.match(/Chrome\\/(\\d+(?:\\.\\d+)*)/);
    const chromeVer = m ? m[1] : '134.0.0.0';
    const chromeMajor = chromeVer.split('.')[0] || '134';

    try {
      Object.defineProperty(navigator, 'webdriver', {
        get: () => false,
        configurable: true
      });
    } catch (e) {}

    if (typeof window.chrome === 'undefined') {
      try {
        Object.defineProperty(window, 'chrome', {
          value: {
            app: {
              isInstalled: false,
              InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
              RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' }
            },
            runtime: {
              OnInstalledReason: { CHROME_UPDATE: 'chrome_update', INSTALL: 'install', SHARED_MODULE_UPDATE: 'shared_module_update', UPDATE: 'update' },
              OnRestartRequiredReason: { APP_UPDATE: 'app_update', OS_UPDATE: 'os_update', PERIODIC: 'periodic' },
              PlatformArch: { ARM: 'arm', ARM64: 'arm64', MIPS: 'mips', MIPS64: 'mips64', X86_32: 'x86-32', X86_64: 'x86-64' },
              PlatformOs: { ANDROID: 'android', CROS: 'cros', LINUX: 'linux', MAC: 'mac', OPENBSD: 'openbsd', WIN: 'win' }
            },
            csi: function() { return {}; },
            loadTimes: function() { return {}; }
          },
          writable: true,
          configurable: true
        });
      } catch (e) {}
    }

    if (navigator.userAgentData) {
      const origUad = navigator.userAgentData;
      const brands = [
        { brand: 'Google Chrome', version: chromeMajor },
        { brand: 'Chromium', version: chromeMajor },
        { brand: 'Not_A Brand', version: '24' }
      ];
      const fullVersionList = [
        { brand: 'Google Chrome', version: chromeVer },
        { brand: 'Chromium', version: chromeVer },
        { brand: 'Not_A Brand', version: '24.0.0.0' }
      ];
      const patchedUad = {
        get brands() { return brands.map(b => ({ brand: b.brand, version: b.version })); },
        get mobile() { return false; },
        get platform() { return origUad.platform || 'Linux'; },
        toJSON() {
          return {
            brands: brands.map(b => ({ brand: b.brand, version: b.version })),
            mobile: false,
            platform: origUad.platform || 'Linux'
          };
        },
        async getHighEntropyValues(hints) {
          let base = {};
          try {
            if (typeof origUad.getHighEntropyValues === 'function') {
              base = await origUad.getHighEntropyValues(hints);
            }
          } catch (e) {}
          const out = Object.assign({}, base, {
            brands: brands.map(b => ({ brand: b.brand, version: b.version })),
            mobile: false,
            platform: base.platform || origUad.platform || 'Linux'
          });
          if (Array.isArray(hints) && hints.includes('fullVersionList')) {
            out.fullVersionList = fullVersionList.map(b => ({ brand: b.brand, version: b.version }));
          }
          if (Array.isArray(hints) && hints.includes('uaFullVersion')) {
            out.uaFullVersion = chromeVer;
          }
          return out;
        }
      };
      try {
        Object.defineProperty(navigator, 'userAgentData', {
          get: () => patchedUad,
          configurable: true
        });
      } catch (e) {}
    }
  } catch (e) {}
})();
`;

try {
  webFrame.executeJavaScript(shim, false).catch(() => {});
} catch (e) {}

// --- Watch Together HTML5 <video> Sync Bridge ---
let watchSyncBridgeInjected = false;
const watchSyncBridgeCode = `
(function() {
  if (window.__roweWatchSyncBridge) return;
  let active = false;
  let trackedVideo = null;
  let suppressUntil = 0;
  let driftTimer = null;
  let heartbeatTimer = null;
  let scanTimer = null;
  let baseRate = 1;

  function findPrimaryVideo() {
    const vids = Array.from(document.querySelectorAll('video'));
    if (vids.length === 0) return null;
    let best = null;
    let bestScore = -1;
    for (const v of vids) {
      const rect = v.getBoundingClientRect();
      const area = Math.max(0, rect.width) * Math.max(0, rect.height);
      const readyBonus = v.readyState >= 1 ? 1000000 : 0;
      const score = area + readyBonus + (v.duration > 0 ? 500000 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
    return best;
  }

  function emitVideoEvent(eventName, video) {
    if (!active || !video) return;
    if (Date.now() < suppressUntil && eventName !== 'heartbeat') return;
    try {
      window.postMessage({
        __roweWatchSyncOut: true,
        event: eventName,
        url: window.location.href,
        playing: !video.paused && !video.ended,
        currentTime: Number(video.currentTime) || 0,
        playbackRate: Number(baseRate || video.playbackRate) || 1
      }, '*');
    } catch (e) {}
  }

  const onPlay = (e) => emitVideoEvent('play', e.target);
  const onPause = (e) => emitVideoEvent('pause', e.target);
  const onSeeked = (e) => emitVideoEvent('seek', e.target);
  const onRateChange = (e) => {
    if (Date.now() < suppressUntil) return;
    baseRate = Number(e.target.playbackRate) || 1;
    emitVideoEvent('rate', e.target);
  };

  function bindVideo(v) {
    if (trackedVideo === v) return;
    if (trackedVideo) {
      trackedVideo.removeEventListener('play', onPlay);
      trackedVideo.removeEventListener('pause', onPause);
      trackedVideo.removeEventListener('seeked', onSeeked);
      trackedVideo.removeEventListener('ratechange', onRateChange);
    }
    trackedVideo = v;
    if (trackedVideo) {
      trackedVideo.addEventListener('play', onPlay);
      trackedVideo.addEventListener('pause', onPause);
      trackedVideo.addEventListener('seeked', onSeeked);
      trackedVideo.addEventListener('ratechange', onRateChange);
    }
  }

  function setActive(isActive) {
    active = Boolean(isActive);
    if (active) {
      bindVideo(findPrimaryVideo());
      if (!scanTimer) {
        scanTimer = setInterval(() => {
          if (!active) return;
          const v = findPrimaryVideo();
          if (v && v !== trackedVideo) bindVideo(v);
        }, 1200);
      }
      if (!heartbeatTimer) {
        heartbeatTimer = setInterval(() => {
          if (!active) return;
          const v = trackedVideo || findPrimaryVideo();
          if (v && !v.paused && !v.ended && v.readyState >= 2) {
            emitVideoEvent('heartbeat', v);
          }
        }, 2000);
      }
    } else {
      if (scanTimer) { clearInterval(scanTimer); scanTimer = null; }
      if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
      if (driftTimer) { clearTimeout(driftTimer); driftTimer = null; }
      if (trackedVideo && trackedVideo.playbackRate !== baseRate) {
        try { trackedVideo.playbackRate = baseRate || 1; } catch (e) {}
      }
      bindVideo(null);
    }
  }

  function applyState(payload) {
    if (!payload || !payload.state) return;
    const st = payload.state;
    const clockOffsetMs = Number(payload.clockOffsetMs) || 0;
    const v = findPrimaryVideo();
    if (!v) return;
    bindVideo(v);

    const rate = Number(st.playbackRate) || 1;
    baseRate = rate;
    const nowInHostClock = Date.now() + clockOffsetMs;
    const elapsedSec = st.playing && st.hostTimeMs
      ? Math.max(0, (nowInHostClock - Number(st.hostTimeMs)) / 1000)
      : 0;
    let targetTime = (Number(st.currentTime) || 0) + (elapsedSec * rate);
    if (Number.isFinite(v.duration) && v.duration > 0) {
      targetTime = Math.min(Math.max(0, targetTime), v.duration);
    }

    suppressUntil = Date.now() + 450;
    if (driftTimer) { clearTimeout(driftTimer); driftTimer = null; }

    const drift = targetTime - (Number(v.currentTime) || 0);
    const absDrift = Math.abs(drift);
    const forceSeek = st.event === 'seek' || !st.playing;

    if (absDrift > 0.35 || (forceSeek && absDrift > 0.12)) {
      try { v.currentTime = targetTime; } catch (e) {}
      try { v.playbackRate = rate; } catch (e) {}
    } else if (st.playing && absDrift > 0.06) {
      // Smooth micro-drift correction without audio/video seek stutter
      const nudge = drift > 0 ? Math.min(rate * 1.05, rate + 0.05) : Math.max(rate * 0.95, rate - 0.05);
      try { v.playbackRate = nudge; } catch (e) {}
      driftTimer = setTimeout(() => {
        suppressUntil = Date.now() + 180;
        try { if (trackedVideo) trackedVideo.playbackRate = rate; } catch (e) {}
      }, Math.min(1400, Math.max(300, Math.round((absDrift / 0.05) * 1000))));
    } else {
      try { if (Math.abs(v.playbackRate - rate) > 0.005) v.playbackRate = rate; } catch (e) {}
    }

    if (st.playing && v.paused) {
      try {
        const p = v.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch (e) {}
    } else if (!st.playing && !v.paused) {
      try { v.pause(); } catch (e) {}
    }
  }

  window.__roweWatchSyncBridge = { setActive, applyState };
})();
`;

function ensureWatchSyncBridge() {
  if (watchSyncBridgeInjected) return Promise.resolve();
  watchSyncBridgeInjected = true;
  return webFrame.executeJavaScript(watchSyncBridgeCode, false).catch(() => {
    watchSyncBridgeInjected = false;
  });
}

window.addEventListener('message', (event) => {
  if (event.source !== window || !event.data || !event.data.__roweWatchSyncOut) return;
  try {
    ipcRenderer.send('watch-sync-video-event', {
      event: event.data.event,
      url: event.data.url,
      playing: event.data.playing,
      currentTime: event.data.currentTime,
      playbackRate: event.data.playbackRate
    });
  } catch (e) {}
});

ipcRenderer.on('watch-sync-active', (_e, isActive) => {
  ensureWatchSyncBridge().then(() => {
    webFrame.executeJavaScript(
      `window.__roweWatchSyncBridge && window.__roweWatchSyncBridge.setActive(${Boolean(isActive)});`,
      false
    ).catch(() => {});
  });
});

ipcRenderer.on('watch-sync-command', (_e, payload) => {
  ensureWatchSyncBridge().then(() => {
    webFrame.executeJavaScript(
      `window.__roweWatchSyncBridge && window.__roweWatchSyncBridge.applyState(${JSON.stringify(payload)});`,
      false
    ).catch(() => {});
  });
});
