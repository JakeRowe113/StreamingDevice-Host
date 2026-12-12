/**
 * storage.js
 * Persistent disk-backed settings store for StreamingDevice-Host.
 * Mirrors all app settings, API keys, custom apps, display preferences,
 * and controller configs to ~/.config/streaming-device/settings.json (chmod 600)
 * so settings survive GitHub updates, git resets, Electron restarts, and reboots.
 */
(function () {
    'use strict';

    if (window.PersistentSettings) return;

    let fs = null;
    let os = null;
    let path = null;
    try {
        fs = require('fs');
        os = require('os');
        path = require('path');
    } catch (e) {
        // Non-Electron browser fallback: localStorage continues working normally
        window.PersistentSettings = {
            backedByDisk: false,
            filePath: null,
            syncNow: () => {}
        };
        return;
    }

    const CONFIG_DIR = path.join(os.homedir(), '.config', 'streaming-device');
    const SETTINGS_FILE = path.join(CONFIG_DIR, 'settings.json');
    const BACKUP_FILE = path.join(CONFIG_DIR, 'settings.json.bak');

    const PERSISTENT_KEYS = new Set([
        'streaming_api_config_v1',
        'system_phone_remote_enabled',
        'roweApiUrl',
        'roweApiKey',
        'streaming_pc_apps_v3',
        'streaming_controller_settings_v1',
        'system_display_scale',
        'system_display_res',
        'system_display_mode_name',
        'system_display_aspect',
        'system_display_output',
        'system_display_rate',
        'system_display_orientation',
        'system_startup_sound',
        'system_startup_sound_file',
        'system_power_action',
        'system_usb_wake_enabled',
        'system_timezone',
        'system_time_format',
        'system_device_name',
        'system_device_name_sync_hostname',
        'system_cast_device_name',
        'clock_alarms_v1',
        'clock_timer_v1',
        'clock_stopwatch_v1',
        'device_reservations_v1',
        'streaming_profiles_v1',
        'streaming_active_profile_v1',
        'streaming_banner_settings_v1',
        'twitch_client_id',
        'twitch_auth_v1'
    ]);

    function isPersistentKey(key) {
        const k = String(key);
        if (k.endsWith('_guest')) return false;
        return PERSISTENT_KEYS.has(key) ||
            k.startsWith('streaming_pc_apps_v3_') ||
            k.startsWith('streaming_banner_settings_v1_') ||
            k.startsWith('streaming_api_config_v1_') ||
            k.startsWith('roweApiUrl_') ||
            k.startsWith('roweApiKey_') ||
            k.startsWith('twitch_auth_v1_');
    }

    function readDiskStore() {
        for (const candidate of [SETTINGS_FILE, BACKUP_FILE]) {
            try {
                if (fs.existsSync(candidate)) {
                    const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'));
                    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                        return parsed;
                    }
                }
            } catch (e) {}
        }
        return {};
    }

    function writeDiskStore(data) {
        try {
            if (!fs.existsSync(CONFIG_DIR)) {
                fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
            }
            const json = JSON.stringify(data, null, 2);
            const tmpFile = `${SETTINGS_FILE}.${process.pid}.tmp`;
            fs.writeFileSync(tmpFile, json, { mode: 0o600 });
            try { fs.chmodSync(tmpFile, 0o600); } catch (e) {}
            if (fs.existsSync(SETTINGS_FILE)) {
                try { fs.copyFileSync(SETTINGS_FILE, BACKUP_FILE); } catch (e) {}
                try { fs.chmodSync(BACKUP_FILE, 0o600); } catch (e) {}
            }
            fs.renameSync(tmpFile, SETTINGS_FILE);
            try { fs.chmodSync(SETTINGS_FILE, 0o600); } catch (e) {}
            return true;
        } catch (e) {
            console.warn('PersistentSettings write failed:', e.message);
            return false;
        }
    }

    // Preserve native Storage methods before hooking
    const nativeSetItem = Storage.prototype.setItem;
    const nativeRemoveItem = Storage.prototype.removeItem;
    const nativeClear = Storage.prototype.clear;

    // 1. Hydrate localStorage from disk (and migrate any existing localStorage-only keys to disk)
    let diskData = readDiskStore();
    let needsInitialWrite = false;

    for (const key of Object.keys(diskData)) {
        if (isPersistentKey(key) && diskData[key] !== null && diskData[key] !== undefined) {
            try {
                const cur = window.localStorage.getItem(key);
                if (cur !== String(diskData[key])) {
                    nativeSetItem.call(window.localStorage, key, String(diskData[key]));
                }
            } catch (e) {}
        }
    }

    for (const key of PERSISTENT_KEYS) {
        try {
            const lsVal = window.localStorage.getItem(key);
            if (lsVal !== null && diskData[key] === undefined) {
                diskData[key] = lsVal;
                needsInitialWrite = true;
            }
        } catch (e) {}
    }

    if (needsInitialWrite) {
        writeDiskStore(diskData);
    }

    // 2. Intercept localStorage mutations so every save automatically persists to disk
    Storage.prototype.setItem = function (key, value) {
        nativeSetItem.call(this, key, value);
        if (this === window.localStorage && isPersistentKey(key)) {
            diskData = readDiskStore();
            diskData[key] = String(value);
            writeDiskStore(diskData);
        }
    };

    Storage.prototype.removeItem = function (key) {
        nativeRemoveItem.call(this, key);
        if (this === window.localStorage && isPersistentKey(key)) {
            diskData = readDiskStore();
            if (Object.prototype.hasOwnProperty.call(diskData, key)) {
                delete diskData[key];
                writeDiskStore(diskData);
            }
        }
    };

    Storage.prototype.clear = function () {
        nativeClear.call(this);
        if (this === window.localStorage) {
            diskData = {};
            writeDiskStore(diskData);
        }
    };

    // 3. Receive live disk-store updates pushed from main process (e.g. Phone Remote reservations)
    try {
        const { ipcRenderer } = require('electron');
        ipcRenderer.on('sync-storage-key', (_event, payload) => {
            if (!payload || !payload.key) return;
            const valStr = String(payload.value !== undefined ? payload.value : '');
            nativeSetItem.call(window.localStorage, payload.key, valStr);
            try {
                window.dispatchEvent(new StorageEvent('storage', { key: payload.key, newValue: valStr }));
            } catch (e) {}
        });
    } catch (e) {}

    window.PersistentSettings = {
        backedByDisk: true,
        filePath: SETTINGS_FILE,
        keys: Array.from(PERSISTENT_KEYS),
        syncNow() {
            const latest = readDiskStore();
            for (const key of PERSISTENT_KEYS) {
                const v = window.localStorage.getItem(key);
                if (v !== null) latest[key] = v;
            }
            return writeDiskStore(latest);
        }
    };
})();
