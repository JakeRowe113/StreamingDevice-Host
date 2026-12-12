const { webFrame } = require('electron');

const shim = `
(function() {
  try {
    const ua = navigator.userAgent || '';
    if (ua.includes('SMART-TV')) return;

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
