let isManageMode = false;
let editingProfileId = null;
let selectedColor = window.ProfileStore.COLORS[0];

function renderProfiles() {
    const grid = document.getElementById('profiles-grid');
    const profiles = window.ProfileStore.getProfiles();

    const cardsHtml = profiles.map(p => `
        <button class="profile-card existing" onclick="onProfileClick('${p.id}')">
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
        </button>
    `).join('');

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

    grid.innerHTML = cardsHtml + addHtml;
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
});
