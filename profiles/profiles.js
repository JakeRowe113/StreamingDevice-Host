let isManageMode = false;
let editingProfileId = null;
let selectedColor = window.ProfileStore.COLORS[0];

function formatResTime(timeStr) {
    if (!timeStr) return '';
    const [hhStr, mmStr] = String(timeStr).split(':');
    const hh = parseInt(hhStr, 10);
    const mm = parseInt(mmStr, 10);
    if (isNaN(hh) || isNaN(mm)) return timeStr;
    const fmt = localStorage.getItem('system_time_format') || '12h';
    const pad = (n) => String(n).padStart(2, '0');
    if (fmt.startsWith('24h')) return `${pad(hh)}:${pad(mm)}`;
    const ampm = hh >= 12 ? 'PM' : 'AM';
    return `${hh % 12 || 12}:${pad(mm)} ${ampm}`;
}

function getActiveReservationNow() {
    try {
        const raw = localStorage.getItem('device_reservations_v1');
        const list = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(list)) return null;
        const nowMs = Date.now();
        return list.find(r => {
            if (!r || !r.date || !r.startTime || !r.endTime) return false;
            const s = new Date(`${r.date}T${r.startTime}:00`).getTime();
            const e = new Date(`${r.date}T${r.endTime}:00`).getTime();
            return !isNaN(s) && !isNaN(e) && nowMs >= s && nowMs < e;
        }) || null;
    } catch (e) {
        return null;
    }
}

function updateReservationIndicator(activeRes) {
    const banner = document.getElementById('reserved-banner');
    const textEl = document.getElementById('reserved-banner-text');
    if (!banner || !textEl) return;
    if (activeRes) {
        const owner = activeRes.owner || 'a user';
        const titlePart = activeRes.title ? ` — ${activeRes.title}` : '';
        textEl.textContent = `Screen reserved for ${owner}${titlePart} until ${formatResTime(activeRes.endTime)}`;
        banner.classList.add('visible');
    } else {
        banner.classList.remove('visible');
        textEl.textContent = '';
    }
}

function renderProfiles() {
    const grid = document.getElementById('profiles-grid');
    const profiles = window.ProfileStore.getProfiles();
    const activeRes = getActiveReservationNow();
    updateReservationIndicator(activeRes);
    const activeOwnerLower = activeRes && activeRes.owner ? activeRes.owner.trim().toLowerCase() : '';

    const cardsHtml = profiles.map(p => {
        const isReservedForThis = !!activeOwnerLower && p.name.trim().toLowerCase() === activeOwnerLower;
        return `
        <button class="profile-card existing ${isReservedForThis ? 'reserved-owner' : ''}" onclick="onProfileClick('${p.id}')">
            <div class="profile-avatar" style="--avatar-color: ${p.color};">
                <span class="profile-initial">${window.ProfileStore.getInitial(p.name)}</span>
                <div class="profile-edit-overlay">
                    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M12 20h9"></path>
                        <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
                    </svg>
                </div>
            </div>
            <span class="profile-name">${escapeText(p.name)}</span>
            ${isReservedForThis ? `<span class="profile-reserved-pill">Reserved</span>` : ''}
        </button>
    `;
    }).join('');

    const guestHtml = !isManageMode ? `
        <button class="profile-card" onclick="onGuestClick()">
            <div class="profile-avatar" style="--avatar-color: #71717A;">
                <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="#e4e4e7" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" style="z-index: 2;">
                    <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path>
                    <circle cx="12" cy="7" r="4"></circle>
                </svg>
            </div>
            <span class="profile-name">Guest</span>
        </button>
    ` : '';

    const addHtml = profiles.length < 8 ? `
        <button class="profile-card" onclick="openProfileModal(null)">
            <div class="profile-avatar add-avatar">
                <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#d4d4d8" stroke-width="1.65" stroke-linecap="round">
                    <line x1="12" y1="5" x2="12" y2="19"></line>
                    <line x1="5" y1="12" x2="19" y2="12"></line>
                </svg>
            </div>
            <span class="profile-name">Add Profile</span>
        </button>
    ` : '';

    grid.innerHTML = cardsHtml + guestHtml + addHtml;
}

async function onGuestClick() {
    if (window.ProfileStore && typeof window.ProfileStore.resetGuestSession === 'function') {
        await window.ProfileStore.resetGuestSession();
    }
    window.ProfileStore.setActiveProfile('guest');
    window.location.href = '../index.html';
}

function escapeText(str) {
    return String(str || '').replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
}

function onProfileClick(id) {
    if (isManageMode) {
        openProfileModal(id);
        return;
    }
    window.ProfileStore.setActiveProfile(id);
    window.location.href = '../index.html';
}

function toggleManageMode() {
    isManageMode = !isManageMode;
    document.body.classList.toggle('manage-mode', isManageMode);
    document.getElementById('page-title').innerText = isManageMode ? 'Manage Profiles' : "Who's Watching?";
    const btn = document.getElementById('manage-btn');
    btn.innerText = isManageMode ? 'Done' : 'Manage Profiles';
    btn.classList.toggle('primary', isManageMode);
    renderProfiles();
}

function renderColorSwatches() {
    const wrap = document.getElementById('color-swatches');
    wrap.innerHTML = window.ProfileStore.COLORS.map(hex => `
        <button type="button" class="color-swatch ${hex.toLowerCase() === selectedColor.toLowerCase() ? 'selected' : ''}"
                style="background: ${hex};"
                onclick="selectColor('${hex}')"
                aria-label="Color ${hex}"></button>
    `).join('');
}

function selectColor(hex) {
    selectedColor = hex;
    renderColorSwatches();
}

function openProfileModal(profileId) {
    editingProfileId = profileId;
    const profiles = window.ProfileStore.getProfiles();
    const existing = profileId ? profiles.find(p => p.id === profileId) : null;

    document.getElementById('modal-title').innerText = existing ? 'Edit Profile' : 'Add Profile';
    const input = document.getElementById('profile-name-input');
    input.value = existing ? existing.name : '';
    selectedColor = existing ? existing.color : window.ProfileStore.COLORS[profiles.length % window.ProfileStore.COLORS.length];
    renderColorSwatches();

    const delBtn = document.getElementById('delete-profile-btn');
    delBtn.style.display = (existing && profiles.length > 1) ? 'inline-block' : 'none';

    document.getElementById('profile-modal').style.display = 'flex';
    setTimeout(() => input.focus(), 40);
}

function closeProfileModal() {
    document.getElementById('profile-modal').style.display = 'none';
    editingProfileId = null;
}

function saveProfileModal() {
    const name = document.getElementById('profile-name-input').value.trim();
    if (!name) return;

    if (editingProfileId) {
        window.ProfileStore.updateProfile(editingProfileId, { name, color: selectedColor });
    } else {
        window.ProfileStore.addProfile(name, selectedColor);
    }
    closeProfileModal();
    renderProfiles();
}

async function confirmDeleteProfile() {
    if (!editingProfileId) return;
    const profiles = window.ProfileStore.getProfiles();
    const target = profiles.find(p => p.id === editingProfileId);
    if (!target) return;

    const ok = typeof window.showThemedConfirm === 'function'
        ? await window.showThemedConfirm({
            title: 'Delete Profile',
            message: `Delete "${target.name}" and clear its saved logins and layout?`,
            confirmText: 'Delete',
            danger: true
        })
        : confirm(`Delete "${target.name}"?`);

    if (!ok) return;
    await window.ProfileStore.deleteProfile(editingProfileId);
    closeProfileModal();
    renderProfiles();
}

async function playStartupSoundOnBoot() {
    const params = new URLSearchParams(window.location.search);
    if (params.get('boot') !== '1') return;
    if (localStorage.getItem('system_startup_sound') === 'false') return;
    let shouldPlay = false;
    try {
        const { ipcRenderer } = require('electron');
        shouldPlay = await ipcRenderer.invoke('consume-startup-sound');
    } catch (e) {}
    if (!shouldPlay) return;

    let soundPath = localStorage.getItem('system_startup_sound_file') || '';
    try {
        const fs = require('fs');
        const path = require('path');
        if (!soundPath || !fs.existsSync(soundPath)) {
            const defaults = [
                '/usr/share/sounds/Yaru/stereo/desktop-login.oga',
                '/usr/share/sounds/ubuntu/stereo/desktop-login.ogg',
                '/usr/share/sounds/freedesktop/stereo/service-login.oga',
                '/usr/share/sounds/freedesktop/stereo/complete.oga',
                path.join(__dirname, '..', 'bass.mp3')
            ];
            soundPath = defaults.find(p => fs.existsSync(p)) || '';
        }
    } catch (e) {}
    if (!soundPath) return;

    try {
        const src = soundPath.startsWith('/') ? `file://${encodeURI(soundPath)}` : soundPath;
        const audio = new Audio(src);
        audio.preload = 'auto';
        await audio.play();
    } catch (e) {
        try {
            const { execFile } = require('child_process');
            execFile('paplay', [soundPath], { timeout: 5000 }, () => {});
        } catch (err) {}
    }
}

window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeProfileModal();
});

document.addEventListener('DOMContentLoaded', () => {
    renderProfiles();
    playStartupSoundOnBoot();
    setInterval(() => {
        if (!isManageMode && document.getElementById('profile-modal').style.display !== 'flex') {
            renderProfiles();
        }
    }, 30000);
});
