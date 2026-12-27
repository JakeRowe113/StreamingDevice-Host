/**
 * plugin-host.js
 * Generic main-process plugin backend loader for StreamingDevice-Host.
 * Loads any installed plugin that declares "mainModule" in its plugin.json
 * and provides a clean, decoupled Host API so plugins own all their own backend
 * logic (IPC handlers, background runners, native fullscreen launches, etc.).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const PLUGINS_ROOT = path.join(os.homedir(), '.config', 'streaming-device', 'plugins');

class PluginHost {
  constructor(hostApiFactory) {
    this.hostApiFactory = hostApiFactory;
    this.loaded = new Map(); // pluginId -> { handles, listeners, cleanups }
    this.handlers = new Map(); // channel -> handler fn (for main-process / mobile remote calls)
  }

  isLoaded(pluginId) {
    return this.loaded.has(pluginId);
  }

  async invoke(channel, payload) {
    const fn = this.handlers.get(channel);
    if (typeof fn !== 'function') {
      return { ok: false, error: 'Plugin action unavailable' };
    }
    return await fn(null, payload);
  }

  _readInstalledList() {
    const out = [];
    try {
      if (!fs.existsSync(PLUGINS_ROOT)) return out;
      for (const entry of fs.readdirSync(PLUGINS_ROOT, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const recPath = path.join(PLUGINS_ROOT, entry.name, 'installed.json');
        if (!fs.existsSync(recPath)) continue;
        try {
          const parsed = JSON.parse(fs.readFileSync(recPath, 'utf8'));
          if (parsed && (parsed.id || entry.name)) {
            out.push(Object.assign({ id: entry.name }, parsed));
          }
        } catch (e) {}
      }
    } catch (e) {}
    return out;
  }

  _buildScopedApi(pluginId, pluginDir, record) {
    const base = this.hostApiFactory(pluginId, pluginDir);
    const handlers = this.handlers;
    return Object.assign({}, base, {
      pluginId,
      pluginDir,
      handle(channel, handler) {
        try { base.ipcMain.removeHandler(channel); } catch (e) {}
        base.ipcMain.handle(channel, handler);
        handlers.set(channel, handler);
        record.handles.push(channel);
      },
      on(channel, listener) {
        base.ipcMain.on(channel, listener);
        record.listeners.push({ channel, listener });
      },
      onCleanup(fn) {
        if (typeof fn === 'function') record.cleanups.push(fn);
      }
    });
  }

  unloadPlugin(pluginId) {
    const rec = this.loaded.get(pluginId);
    if (!rec) return;
    this.loaded.delete(pluginId);

    for (const fn of rec.cleanups) {
      try { fn(); } catch (e) {}
    }
    const base = this.hostApiFactory(pluginId, rec.pluginDir);
    for (const ch of rec.handles) {
      try { base.ipcMain.removeHandler(ch); } catch (e) {}
      this.handlers.delete(ch);
    }
    for (const { channel, listener } of rec.listeners) {
      try { base.ipcMain.removeListener(channel, listener); } catch (e) {}
    }
  }

  loadPlugin(pluginId, manifest) {
    if (!pluginId || !manifest || !manifest.mainModule) return false;
    const pluginDir = path.join(PLUGINS_ROOT, pluginId);
    const modPath = path.join(pluginDir, manifest.mainModule);
    if (!fs.existsSync(modPath)) return false;

    this.unloadPlugin(pluginId);

    // Clear require cache inside this plugin directory so updates take effect live
    try {
      const prefix = pluginDir + path.sep;
      for (const key of Object.keys(require.cache)) {
        if (key === modPath || key.startsWith(prefix)) {
          delete require.cache[key];
        }
      }
    } catch (e) {}

    const record = { pluginDir, handles: [], listeners: [], cleanups: [] };
    try {
      const mod = require(modPath);
      const initFn = typeof mod === 'function' ? mod : (mod && typeof mod.init === 'function' ? mod.init : null);
      if (!initFn) return false;
      const api = this._buildScopedApi(pluginId, pluginDir, record);
      const teardown = initFn(api);
      if (typeof teardown === 'function') record.cleanups.push(teardown);
      this.loaded.set(pluginId, record);
      return true;
    } catch (err) {
      console.error(`[PluginHost] Failed to load backend for ${pluginId}:`, err);
      this.loaded.set(pluginId, record);
      this.unloadPlugin(pluginId);
      return false;
    }
  }

  syncInstalled() {
    const installed = this._readInstalledList();
    const activeIds = new Set();

    for (const rec of installed) {
      const id = rec && rec.id;
      if (!id) continue;
      let manifest = rec.manifest || null;
      const manifestPath = path.join(PLUGINS_ROOT, id, 'plugin.json');
      if (fs.existsSync(manifestPath)) {
        try { manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); } catch (e) {}
      }
      if (manifest && manifest.mainModule) {
        activeIds.add(id);
        this.loadPlugin(id, manifest);
      }
    }

    for (const loadedId of Array.from(this.loaded.keys())) {
      if (!activeIds.has(loadedId)) {
        this.unloadPlugin(loadedId);
      }
    }
  }

  unloadAll() {
    for (const id of Array.from(this.loaded.keys())) {
      this.unloadPlugin(id);
    }
  }
}

module.exports = { PluginHost };
