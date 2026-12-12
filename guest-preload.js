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
    if (ua.includes('SMART-TV')) {
      const isLoungeUrl = (u) => typeof u === 'string' && u.includes('/api/lounge/');

      const rewriteLoungeUrl = (u) => {
        try {
          if (!isLoungeUrl(u)) return u;
          const parsed = new URL(u, window.location.origin);
          if (parsed.searchParams.has('name')) {
            parsed.searchParams.set('name', CAST_NAME);
          }
          if (parsed.searchParams.has('screen_name')) {
            parsed.searchParams.set('screen_name', CAST_NAME);
          }
          return parsed.toString();
        } catch (e) {
          return u;
        }
      };

      const rewriteLoungeBody = (body) => {
        try {
          if (typeof body === 'string') {
            if (!body.includes('screen_name=') && !body.includes('name=')) return body;
            const params = new URLSearchParams(body);
            let changed = false;
            if (params.has('screen_name')) {
              params.set('screen_name', CAST_NAME);
              changed = true;
            }
            if (params.has('name')) {
              params.set('name', CAST_NAME);
              changed = true;
            }
            return changed ? params.toString() : body;
          }
          if (body instanceof URLSearchParams) {
            if (body.has('screen_name')) body.set('screen_name', CAST_NAME);
            if (body.has('name')) body.set('name', CAST_NAME);
            return body;
          }
        } catch (e) {}
        return body;
      };

      if (typeof window.fetch === 'function') {
        const origFetch = window.fetch;
        window.fetch = function(input, init) {
          try {
            if (typeof input === 'string' && isLoungeUrl(input)) {
              input = rewriteLoungeUrl(input);
              if (init && init.body) {
                init = Object.assign({}, init, { body: rewriteLoungeBody(init.body) });
              }
            } else if (input && typeof input.url === 'string' && isLoungeUrl(input.url)) {
              const newUrl = rewriteLoungeUrl(input.url);
              if (newUrl !== input.url) {
                input = new Request(newUrl, input);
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
            if (typeof url === 'string' && isLoungeUrl(url)) {
              this.__ytLoungeReq = true;
              arguments[1] = rewriteLoungeUrl(url);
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
            if (typeof url === 'string' && isLoungeUrl(url)) {
              url = rewriteLoungeUrl(url);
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
