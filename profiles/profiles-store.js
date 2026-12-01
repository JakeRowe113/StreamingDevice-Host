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

    const DEFAULT_PROFILE = {
        id: 'default',
        name: 'Primary',
        color: '#38BDF8',
        partition: '' // Uses Electron's default session so existing logins are preserved
    };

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

    function getProfiles() {
        try {
            const raw = localStorage.getItem(PROFILES_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed) && parsed.length > 0) {
                    return parsed.map((p, idx) => ({
                        id: String(p.id || (idx === 0 ? 'default' : `p_${idx}`)),
                        name: String(p.name || 'Profile').trim() || 'Profile',
                        color: String(p.color || DEFAULT_COLORS[idx % DEFAULT_COLORS.length]),
                        partition: p.id === 'default' ? '' : String(p.partition || `persist:profile_${p.id}`)
                    }));
                }
            }
        } catch (e) {}
        return [Object.assign({}, DEFAULT_PROFILE)];
    }

    function saveProfiles(list) {
        const clean = Array.isArray(list) && list.length > 0 ? list : [Object.assign({}, DEFAULT_PROFILE)];
        localStorage.setItem(PROFILES_KEY, JSON.stringify(clean));
        return clean;
    }

    function getActiveProfileId() {
        const saved = localStorage.getItem(ACTIVE_KEY);
        if (saved === 'guest') return 'guest';
        const list = getProfiles();
        if (saved && list.some(p => p.id === saved)) return saved;
        return list[0].id;
    }

    function getActiveProfile() {
        const activeId = getActiveProfileId();
        if (activeId === 'guest') return Object.assign({}, GUEST_PROFILE);
        const list = getProfiles();
        return list.find(p => p.id === activeId) || list[0];
    }

    function setActiveProfile(id) {
        if (id === 'guest') {
            localStorage.setItem(ACTIVE_KEY, 'guest');
            return Object.assign({}, GUEST_PROFILE);
        }
        const list = getProfiles();
        const found = list.find(p => p.id === id) || list[0];
        localStorage.setItem(ACTIVE_KEY, found.id);
        return found;
    }

    function addProfile(name, color) {
        const trimmed = String(name || '').trim();
        if (!trimmed) return null;
        const list = getProfiles();
        const id = `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const profile = {
            id,
            name: trimmed.slice(0, 24),
            color: color || DEFAULT_COLORS[list.length % DEFAULT_COLORS.length],
            partition: `persist:profile_${id}`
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
        saveProfiles(list);
        return item;
    }

    async function deleteProfile(id) {
        const list = getProfiles();
        if (list.length <= 1) return false;
        const target = list.find(p => p.id === id);
        if (!target) return false;

        const remaining = list.filter(p => p.id !== id);
        saveProfiles(remaining);

        // Remove per-profile Home screen layout, banner preferences, API keys, & Twitch link
        if (target.id !== 'default') {
            localStorage.removeItem(getAppsStorageKey(target.id));
            localStorage.removeItem(getBannerSettingsKey(target.id));
            localStorage.removeItem(getApiConfigKey(target.id));
            localStorage.removeItem(getRoweApiUrlKey(target.id));
            localStorage.removeItem(getRoweApiKeyKey(target.id));
            localStorage.removeItem(getTwitchAuthKey(target.id));
        }

        // Clear isolated Electron cookies/logins for deleted profile
        if (target.partition) {
            try {
                const { ipcRenderer } = require('electron');
                await ipcRenderer.invoke('clear-profile-session', target.partition);
            } catch (e) {}
        }

        if (getActiveProfileId() === id) {
            setActiveProfile(remaining[0].id);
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
        getAppsStorageKey,
        getBannerSettingsKey,
        getTwitchAuthKey,
        getApiConfigKey,
        getRoweApiUrlKey,
        getRoweApiKeyKey,
        getInitial
    };
})();
