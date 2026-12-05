/**
 * profiles/profiles-store.js
 * Manages user profiles, active profile selection, isolated webview partitions,
 * and per-profile Home screen app layout keys.
 */
(function () {
    'use strict';

    if (window.ProfileStore) return;

    const PROFILES_KEY = 'streaming_profiles_v1';
    const ACTIVE_KEY = 'streaming_active_profile_v1';

    const DEFAULT_COLORS = [
        '#38BDF8', // Sky
        '#A78BFA', // Violet
        '#34D399', // Emerald
        '#F87171', // Coral
        '#FB923C', // Orange
        '#F472B6', // Pink
        '#FACC15', // Amber
        '#FFFFFF'  // Monochrome White
    ];

    const GUEST_PROFILE = {
        id: 'guest',
        name: 'Guest',
        color: '#71717A',
        partition: 'guest_ephemeral', // In-memory (non-persistent) Electron partition
        isGuest: true
    };

    function isGuestProfile(profileOrId) {
        if (!profileOrId) return getActiveProfileId() === 'guest';
        if (typeof profileOrId === 'string') return profileOrId === 'guest';
        return profileOrId.id === 'guest' || !!profileOrId.isGuest;
    }

    async function resetGuestSession() {
        ['streaming_pc_apps_v3_guest', 'streaming_banner_settings_v1_guest', 'streaming_api_config_v1_guest', 'roweApiUrl_guest', 'roweApiKey_guest', 'twitch_auth_v1_guest'].forEach(k => {
            try { localStorage.removeItem(k); } catch (e) {}
        });
        try {
            const { ipcRenderer } = require('electron');
            await ipcRenderer.invoke('clear-profile-session', GUEST_PROFILE.partition);
        } catch (e) {}
    }

    let nodeCrypto = null;
    try { nodeCrypto = require('crypto'); } catch (e) {}

    function normalizePin(pin) {
        return String(pin || '').replace(/\D/g, '').slice(0, 8);
    }

    function isHashedPin(val) {
        return typeof val === 'string' && /^scrypt:[0-9a-f]{32}:[0-9a-f]{64}$/i.test(val);
    }

    function hashPin(rawPin) {
        const clean = normalizePin(rawPin);
        if (clean.length < 4) return '';
        if (!nodeCrypto || typeof nodeCrypto.scryptSync !== 'function') return clean;
        const salt = nodeCrypto.randomBytes(16).toString('hex');
        const derived = nodeCrypto.scryptSync(clean, salt, 32).toString('hex');
        return `scrypt:${salt}:${derived}`;
    }

    function parseStoredPin(rawVal) {
        if (isHashedPin(rawVal)) return rawVal;
        const clean = normalizePin(rawVal);
        return clean.length >= 4 ? clean : '';
    }

    function getProfiles() {
        try {
            const raw = localStorage.getItem(PROFILES_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed)) {
                    let migrated = false;
                    const mapped = parsed.map((p, idx) => {
                        let storedPin = parseStoredPin(p.pin);
                        // Transparently migrate legacy plaintext PINs to salted scrypt hashes
                        if (storedPin && !isHashedPin(storedPin) && nodeCrypto) {
                            storedPin = hashPin(storedPin);
                            migrated = true;
                        }
                        return {
                            id: String(p.id || `p_${idx}`),
                            name: String(p.name || 'Profile').trim() || 'Profile',
                            color: String(p.color || DEFAULT_COLORS[idx % DEFAULT_COLORS.length]),
                            partition: p.id === 'default' ? '' : String(p.partition || `persist:profile_${p.id}`),
                            pin: storedPin
                        };
                    });
                    if (migrated) saveProfiles(mapped);
                    return mapped;
                }
            }
        } catch (e) {}
        return [];
    }

    function saveProfiles(list) {
        const clean = Array.isArray(list) ? list : [];
        localStorage.setItem(PROFILES_KEY, JSON.stringify(clean));
        return clean;
    }

    function getActiveProfileId() {
        const saved = localStorage.getItem(ACTIVE_KEY);
        if (saved === 'guest') return 'guest';
        const list = getProfiles();
        if (saved && list.some(p => p.id === saved)) return saved;
        return list.length > 0 ? list[0].id : 'guest';
    }

    function getActiveProfile() {
        const activeId = getActiveProfileId();
        if (activeId === 'guest') return Object.assign({}, GUEST_PROFILE);
        const list = getProfiles();
        return list.find(p => p.id === activeId) || Object.assign({}, GUEST_PROFILE);
    }

    function setActiveProfile(id) {
        if (id === 'guest') {
            localStorage.setItem(ACTIVE_KEY, 'guest');
            return Object.assign({}, GUEST_PROFILE);
        }
        const list = getProfiles();
        const found = list.find(p => p.id === id);
        if (!found) {
            localStorage.setItem(ACTIVE_KEY, 'guest');
            return Object.assign({}, GUEST_PROFILE);
        }
        localStorage.setItem(ACTIVE_KEY, found.id);
        return found;
    }

    function addProfile(name, color, pin) {
        const trimmed = String(name || '').trim();
        if (!trimmed) return null;
        const list = getProfiles();
        const id = `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const profile = {
            id,
            name: trimmed.slice(0, 24),
            color: color || DEFAULT_COLORS[list.length % DEFAULT_COLORS.length],
            partition: `persist:profile_${id}`,
            pin: hashPin(pin)
        };
        list.push(profile);
        saveProfiles(list);
        return profile;
    }

    function updateProfile(id, updates) {
        const list = getProfiles();
        const item = list.find(p => p.id === id);
        if (!item) return null;
        if (updates && typeof updates.name === 'string' && updates.name.trim()) {
            item.name = updates.name.trim().slice(0, 24);
        }
        if (updates && typeof updates.color === 'string' && updates.color.trim()) {
            item.color = updates.color.trim();
        }
        if (updates && Object.prototype.hasOwnProperty.call(updates, 'pin')) {
            item.pin = hashPin(updates.pin);
        }
        saveProfiles(list);
        return item;
    }

    function resolveProfile(profileOrId) {
        if (!profileOrId) return null;
        if (typeof profileOrId === 'string') {
            return getProfiles().find(p => p.id === profileOrId) || null;
        }
        if (profileOrId.id) {
            return getProfiles().find(p => p.id === profileOrId.id) || profileOrId;
        }
        return profileOrId;
    }

    function hasPin(profileOrId) {
        const p = resolveProfile(profileOrId);
        return Boolean(p && p.pin && (isHashedPin(p.pin) || p.pin.length >= 4));
    }

    function verifyPin(profileOrId, attempt) {
        const p = resolveProfile(profileOrId);
        const clean = normalizePin(attempt);
        if (!p || !p.pin || clean.length < 4) return false;
        if (isHashedPin(p.pin) && nodeCrypto && typeof nodeCrypto.scryptSync === 'function') {
            const parts = p.pin.split(':');
            const salt = parts[1];
            const expectedHex = parts[2];
            try {
                const derived = nodeCrypto.scryptSync(clean, salt, 32);
                const expected = Buffer.from(expectedHex, 'hex');
                if (derived.length !== expected.length) return false;
                return nodeCrypto.timingSafeEqual(derived, expected);
            } catch (e) {
                return false;
            }
        }
        return clean === p.pin;
    }

    function findProfileByReservation(reservation) {
        if (!reservation) return null;
        const list = getProfiles();
        if (reservation.ownerId) {
            const byId = list.find(p => p.id === reservation.ownerId);
            if (byId) return byId;
        }
        const ownerLower = String(reservation.owner || '').trim().toLowerCase();
        if (!ownerLower) return null;
        return list.find(p => p.name.trim().toLowerCase() === ownerLower) || null;
    }

    function normalizeHexColor(hex, fallback = '#f59e0b') {
        const raw = String(hex || '').trim();
        if (/^#[0-9a-f]{6}$/i.test(raw)) return raw;
        if (/^#[0-9a-f]{3}$/i.test(raw)) {
            return '#' + raw[1] + raw[1] + raw[2] + raw[2] + raw[3] + raw[3];
        }
        return fallback;
    }

    function getReservationColor(reservation, fallback = '#f59e0b') {
        const profile = findProfileByReservation(reservation);
        if (profile && profile.color) return normalizeHexColor(profile.color, fallback);
        if (reservation && reservation.ownerColor) return normalizeHexColor(reservation.ownerColor, fallback);
        return fallback;
    }

    function hexToRgbString(hex, fallback = '245, 158, 11') {
        const clean = normalizeHexColor(hex, '');
        if (!clean) return fallback;
        const r = parseInt(clean.slice(1, 3), 16);
        const g = parseInt(clean.slice(3, 5), 16);
        const b = parseInt(clean.slice(5, 7), 16);
        return `${r}, ${g}, ${b}`;
    }

    function getContrastTextColor(hex) {
        const clean = normalizeHexColor(hex, '#f59e0b');
        const r = parseInt(clean.slice(1, 3), 16);
        const g = parseInt(clean.slice(3, 5), 16);
        const b = parseInt(clean.slice(5, 7), 16);
        const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        return lum > 0.56 ? '#000000' : '#ffffff';
    }

    async function deleteProfile(id) {
        const list = getProfiles();
        const target = list.find(p => p.id === id);
        if (!target) return false;

        const remaining = list.filter(p => p.id !== id);
        saveProfiles(remaining);

        // Remove per-profile Home screen layout, banner preferences, API keys, & Twitch link
        localStorage.removeItem(getAppsStorageKey(target.id));
        localStorage.removeItem(getBannerSettingsKey(target.id));
        localStorage.removeItem(getApiConfigKey(target.id));
        localStorage.removeItem(getRoweApiUrlKey(target.id));
        localStorage.removeItem(getRoweApiKeyKey(target.id));
        localStorage.removeItem(getTwitchAuthKey(target.id));

        // Clear isolated Electron cookies/logins for deleted profile
        if (target.partition) {
            try {
                const { ipcRenderer } = require('electron');
                await ipcRenderer.invoke('clear-profile-session', target.partition);
            } catch (e) {}
        }

        if (getActiveProfileId() === id) {
            setActiveProfile(remaining.length > 0 ? remaining[0].id : 'guest');
        }
        return true;
    }

    function getAppsStorageKey(profileId) {
        const pid = profileId || getActiveProfileId();
        return pid === 'default' ? 'streaming_pc_apps_v3' : `streaming_pc_apps_v3_${pid}`;
    }

    function getBannerSettingsKey(profileId) {
        const pid = profileId || getActiveProfileId();
        return pid === 'default' ? 'streaming_banner_settings_v1' : `streaming_banner_settings_v1_${pid}`;
    }

    function getTwitchAuthKey(profileId) {
        const pid = profileId || getActiveProfileId();
        return pid === 'default' ? 'twitch_auth_v1' : `twitch_auth_v1_${pid}`;
    }

    function getApiConfigKey(profileId) {
        const pid = profileId || getActiveProfileId();
        return pid === 'default' ? 'streaming_api_config_v1' : `streaming_api_config_v1_${pid}`;
    }

    function getRoweApiUrlKey(profileId) {
        const pid = profileId || getActiveProfileId();
        return pid === 'default' ? 'roweApiUrl' : `roweApiUrl_${pid}`;
    }

    function getRoweApiKeyKey(profileId) {
        const pid = profileId || getActiveProfileId();
        return pid === 'default' ? 'roweApiKey' : `roweApiKey_${pid}`;
    }

    function getInitial(name) {
        const clean = String(name || 'P').trim();
        return clean ? clean.charAt(0).toUpperCase() : 'P';
    }

    window.ProfileStore = {
        COLORS: DEFAULT_COLORS,
        GUEST_PROFILE,
        isGuestProfile,
        resetGuestSession,
        getProfiles,
        getActiveProfileId,
        getActiveProfile,
        setActiveProfile,
        addProfile,
        updateProfile,
        deleteProfile,
        hasPin,
        verifyPin,
        findProfileByReservation,
        getReservationColor,
        hexToRgbString,
        getContrastTextColor,
        getAppsStorageKey,
        getBannerSettingsKey,
        getTwitchAuthKey,
        getApiConfigKey,
        getRoweApiUrlKey,
        getRoweApiKeyKey,
        getInitial
    };
})();
