let isManageMode = false;
let editingProfileId = null;
let selectedColor = window.ProfileStore.COLORS[0];
let clearPinPending = false;
let unlockedReservationId = null;
let pinEntryBuffer = '';
let pinTargetProfileId = null;
let pinTargetReservationId = null;
let pinModalMode = 'reservation'; // 'reservation' | 'login' | 'edit'
let pinModalOpenedAt = 0;
const pinFailTracker = {}; // { [profileId]: { count, lockedUntil } }

function isControllerNavActive() {
    return document.body.classList.contains('gp-nav-active');
}

function focusElementSmart(el) {
    if (!el) return;
    if (isControllerNavActive() && window.ControllerManager && typeof window.ControllerManager.setFocus === 'function') {
        if (document.activeElement && document.activeElement !== document.body && typeof document.activeElement.blur === 'function') {
            document.activeElement.blur();
        }
        window.ControllerManager.setFocus(el);
    } else if (typeof el.focus === 'function') {
        el.focus();
    }
}

function restoreGridFocusIfController() {
    if (isControllerNavActive() && window.ControllerManager && typeof window.ControllerManager.focusFirst === 'function') {
        setTimeout(() => window.ControllerManager.focusFirst(), 30);
    }
}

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

function isReservationAllDay(r) {
    return Boolean(r && (r.allDay || (r.startTime === '00:00' && r.endTime === '23:59')));
}

function getActiveReservationNow() {
    try {
        const raw = localStorage.getItem('device_reservations_v1');
        const list = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(list)) return null;
        const nowMs = Date.now();
        return list.find(r => {
            if (!r || !r.date) return false;
            const allDay = isReservationAllDay(r);
            if (!allDay && (!r.startTime || !r.endTime)) return false;
            const s = new Date(`${r.date}T${allDay ? '00:00' : r.startTime}:00`).getTime();
            const e = allDay
                ? new Date(`${r.date}T23:59:59.999`).getTime()
                : new Date(`${r.date}T${r.endTime}:00`).getTime();
            return !isNaN(s) && !isNaN(e) && nowMs >= s && nowMs < e;
        }) || null;
    } catch (e) {
        return null;
    }
}

function applyReservationAccent(activeRes) {
    const color = (activeRes && window.ProfileStore && typeof window.ProfileStore.getReservationColor === 'function')
        ? window.ProfileStore.getReservationColor(activeRes, '#f59e0b')
        : '#f59e0b';
    const rgb = (window.ProfileStore && typeof window.ProfileStore.hexToRgbString === 'function')
        ? window.ProfileStore.hexToRgbString(color, '245, 158, 11')
        : '245, 158, 11';
    document.documentElement.style.setProperty('--res-accent', color);
    document.documentElement.style.setProperty('--res-accent-rgb', rgb);
}

function updateReservationIndicator(activeRes, isLockedView) {
    const banner = document.getElementById('reserved-banner');
    const textEl = document.getElementById('reserved-banner-text');
    applyReservationAccent(activeRes);
    if (!banner || !textEl) return;
    if (activeRes) {
        const endPart = isReservationAllDay(activeRes) ? 'All Day' : `Until ${formatResTime(activeRes.endTime)}`;
        if (isLockedView) {
            const parts = [];
            if (activeRes.title) parts.push(activeRes.title);
            parts.push(endPart);
            textEl.textContent = parts.join(' · ');
        } else {
            const owner = activeRes.owner || 'a user';
            const parts = [`Reserved for ${owner}`];
            if (activeRes.title) parts.push(activeRes.title);
            parts.push(endPart);
            textEl.textContent = parts.join(' · ');
        }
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

    const activeResKey = activeRes ? (activeRes.id || `${activeRes.date}_${activeRes.startTime}_${activeRes.endTime}`) : null;
    if (!activeResKey) {
        unlockedReservationId = null;
    }

    const reservedProfile = activeRes && typeof window.ProfileStore.findProfileByReservation === 'function'
        ? window.ProfileStore.findProfileByReservation(activeRes)
        : null;
    const activeOwnerLower = activeRes && activeRes.owner ? activeRes.owner.trim().toLowerCase() : '';
    const isReservationLocked = Boolean(activeRes && reservedProfile && unlockedReservationId !== activeResKey);
    window.__RESERVATION_LOGIN_LOCKED = isReservationLocked;

    updateReservationIndicator(activeRes, isReservationLocked);

    const guestBtn = document.getElementById('guest-btn');
    const manageBtn = document.getElementById('manage-btn');
    const unlockBtn = document.getElementById('unlock-res-btn');
    const lockNote = document.getElementById('reservation-lock-note');
    const pageTitle = document.getElementById('page-title');

    if ((profiles.length === 0 || isReservationLocked) && isManageMode) {
        isManageMode = false;
        document.body.classList.remove('manage-mode');
        if (manageBtn) {
            manageBtn.innerText = 'Manage Profiles';
            manageBtn.classList.remove('primary');
        }
    }

    const visibleProfiles = isReservationLocked ? [reservedProfile] : profiles;

    const cardsHtml = visibleProfiles.map(p => {
        const isReservedForThis = reservedProfile
            ? p.id === reservedProfile.id
            : (!!activeOwnerLower && p.name.trim().toLowerCase() === activeOwnerLower);
        const hasPinLock = typeof window.ProfileStore.hasPin === 'function' && window.ProfileStore.hasPin(p);
        return `
        <button class="profile-card existing ${isReservedForThis ? 'reserved-owner' : ''}" onclick="onProfileClick('${p.id}')">
            <div class="profile-avatar" style="--avatar-color: ${p.color};">
                <span class="profile-initial">${window.ProfileStore.getInitial(p.name)}</span>
                ${hasPinLock ? `
                    <span class="profile-pin-badge" title="PIN Protected" aria-label="PIN Protected">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
                            <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
                            <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
                        </svg>
                    </span>
                ` : ''}
                <div class="profile-edit-overlay">
                    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M12 20h9"></path>
                        <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
                    </svg>
                </div>
            </div>
            <span class="profile-name">${escapeText(p.name)}</span>
            ${(isReservedForThis && !isReservationLocked) ? `<span class="profile-reserved-pill">Reserved</span>` : ''}
        </button>
    `;
    }).join('');

    const addHtml = (!isReservationLocked && profiles.length < 8) ? `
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

    if (isReservationLocked) {
        if (pageTitle) pageTitle.innerText = `Reserved for ${reservedProfile.name}`;
        if (guestBtn) guestBtn.style.display = 'none';
        if (manageBtn) manageBtn.style.display = 'none';
        const ownerHasPin = typeof window.ProfileStore.hasPin === 'function' && window.ProfileStore.hasPin(reservedProfile);
        if (unlockBtn) unlockBtn.style.display = ownerHasPin ? '' : 'none';
        if (lockNote) {
            if (ownerHasPin) {
                lockNote.textContent = '';
                lockNote.classList.remove('visible');
            } else {
                const untilText = isReservationAllDay(activeRes) ? 'all day' : `until ${formatResTime(activeRes.endTime)}`;
                lockNote.textContent = `Other accounts hidden ${untilText}`;
                lockNote.classList.add('visible');
            }
        }
    } else {
        if (pageTitle) pageTitle.innerText = isManageMode ? 'Manage Profiles' : "Who's Watching?";
        if (unlockBtn) unlockBtn.style.display = 'none';
        if (lockNote) {
            lockNote.textContent = '';
            lockNote.classList.remove('visible');
        }
        if (guestBtn) guestBtn.style.display = isManageMode ? 'none' : '';
        if (manageBtn) manageBtn.style.display = profiles.length > 0 ? '' : 'none';
    }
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
    const profile = window.ProfileStore.getProfiles().find(p => p.id === id);
    const requiresPin = Boolean(profile && typeof window.ProfileStore.hasPin === 'function' && window.ProfileStore.hasPin(profile));

    if (isManageMode) {
        if (requiresPin) {
            openProfilePinChallenge(profile, 'edit');
            return;
        }
        openProfileModal(id);
        return;
    }

    if (requiresPin) {
        openProfilePinChallenge(profile, 'login');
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
    if (window.ControllerManager && typeof window.ControllerManager.focusFirst === 'function') {
        setTimeout(() => {
            if (isManageMode) {
                const firstProfile = document.querySelector('#profiles-grid .profile-card');
                if (firstProfile) window.ControllerManager.setFocus(firstProfile);
                else window.ControllerManager.focusFirst();
            } else if (isControllerNavActive()) {
                window.ControllerManager.focusFirst();
            }
        }, 30);
    }
}

function renderColorSwatches() {
    const wrap = document.getElementById('color-swatches');
    wrap.innerHTML = window.ProfileStore.COLORS.map(hex => `
        <button type="button" class="color-swatch ${hex.toLowerCase() === selectedColor.toLowerCase() ? 'selected' : ''}"
                data-color="${hex}"
                style="background: ${hex};"
                onclick="selectColor('${hex}')"
                aria-label="Color ${hex}"
                aria-pressed="${hex.toLowerCase() === selectedColor.toLowerCase() ? 'true' : 'false'}"></button>
    `).join('');
}

function selectColor(hex) {
    selectedColor = hex;
    const wrap = document.getElementById('color-swatches');
    if (!wrap) return;
    const buttons = wrap.querySelectorAll('.color-swatch[data-color]');
    if (buttons.length === 0) {
        renderColorSwatches();
        return;
    }
    const targetLower = String(hex || '').toLowerCase();
    buttons.forEach(btn => {
        const isSel = String(btn.getAttribute('data-color') || '').toLowerCase() === targetLower;
        btn.classList.toggle('selected', isSel);
        btn.setAttribute('aria-pressed', isSel ? 'true' : 'false');
    });
}

function onProfilePinInput(inputEl) {
    if (!inputEl) return;
    inputEl.value = String(inputEl.value || '').replace(/\D/g, '').slice(0, 8);
    if (inputEl.value.length > 0) {
        clearPinPending = false;
    }
    const errEl = document.getElementById('profile-pin-error');
    if (errEl) errEl.textContent = '';
}

function markClearProfilePin() {
    clearPinPending = true;
    const pinInput = document.getElementById('profile-pin-input');
    if (pinInput) {
        pinInput.value = '';
        pinInput.placeholder = 'PIN will be removed on save';
    }
    const statusEl = document.getElementById('profile-pin-status');
    if (statusEl) statusEl.textContent = 'Will Remove';
    const errEl = document.getElementById('profile-pin-error');
    if (errEl) errEl.textContent = '';
}

function openProfileModal(profileId) {
    editingProfileId = profileId;
    clearPinPending = false;
    const profiles = window.ProfileStore.getProfiles();
    const existing = profileId ? profiles.find(p => p.id === profileId) : null;

    document.getElementById('modal-title').innerText = existing ? 'Edit Profile' : 'Add Profile';
    const input = document.getElementById('profile-name-input');
    input.value = existing ? existing.name : '';
    selectedColor = existing ? existing.color : window.ProfileStore.COLORS[profiles.length % window.ProfileStore.COLORS.length];
    renderColorSwatches();

    const pinInput = document.getElementById('profile-pin-input');
    const pinStatusWrap = document.getElementById('profile-pin-status-wrap');
    const pinStatus = document.getElementById('profile-pin-status');
    const pinError = document.getElementById('profile-pin-error');
    const hasExistingPin = Boolean(existing && window.ProfileStore.hasPin(existing));
    if (pinInput) {
        pinInput.value = '';
        pinInput.placeholder = hasExistingPin ? 'Leave blank to keep current PIN' : '4–8 digits (optional)';
    }
    if (pinStatusWrap) pinStatusWrap.style.display = hasExistingPin ? 'inline-flex' : 'none';
    if (pinStatus) pinStatus.textContent = 'PIN Set';
    if (pinError) pinError.textContent = '';

    const delBtn = document.getElementById('delete-profile-btn');
    delBtn.style.display = existing ? 'inline-block' : 'none';

    document.getElementById('profile-modal').style.display = 'flex';
    // Never trap native DOM focus inside <input> on open — use ControllerManager focus so
    // D-pad / TV remote / Phone Remote can navigate freely and press A/Enter to open OSK.
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
    }
    setTimeout(() => {
        if (window.ControllerManager && typeof window.ControllerManager.setFocus === 'function') {
            window.ControllerManager.setFocus(input);
        }
    }, 35);
}

function closeProfileModal() {
    const modal = document.getElementById('profile-modal');
    if (modal && document.activeElement && modal.contains(document.activeElement) && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
    }
    if (modal) modal.style.display = 'none';
    editingProfileId = null;
    clearPinPending = false;
    restoreGridFocusIfController();
}

function saveProfileModal() {
    const nameInput = document.getElementById('profile-name-input');
    const name = nameInput ? nameInput.value.trim() : '';
    const pinInput = document.getElementById('profile-pin-input');
    const rawPin = pinInput ? String(pinInput.value || '').replace(/\D/g, '').slice(0, 8) : '';
    const pinError = document.getElementById('profile-pin-error');

    if (!name) {
        if (pinError) pinError.textContent = 'Please enter a profile name.';
        focusElementSmart(nameInput);
        return;
    }

    if (rawPin.length > 0 && rawPin.length < 4) {
        if (pinError) pinError.textContent = 'PIN must be 4–8 digits, or leave blank.';
        focusElementSmart(pinInput);
        return;
    }

    if (editingProfileId) {
        const updates = { name, color: selectedColor };
        if (clearPinPending) {
            updates.pin = '';
        } else if (rawPin.length >= 4) {
            updates.pin = rawPin;
        }
        window.ProfileStore.updateProfile(editingProfileId, updates);
    } else {
        window.ProfileStore.addProfile(name, selectedColor, rawPin);
    }
    closeProfileModal();
    renderProfiles();
}

function renderPinDots() {
    const wrap = document.getElementById('pin-dots');
    if (!wrap) return;
    const count = Math.max(4, pinEntryBuffer.length);
    let html = '';
    for (let i = 0; i < count; i++) {
        html += `<span class="pin-dot ${i < pinEntryBuffer.length ? 'filled' : ''}"></span>`;
    }
    wrap.innerHTML = html;
}

function openProfilePinChallenge(profile, mode) {
    if (!profile || !window.ProfileStore.hasPin(profile)) return;
    pinModalMode = mode === 'edit' ? 'edit' : 'login';
    pinTargetProfileId = profile.id;
    pinTargetReservationId = null;
    pinEntryBuffer = '';

    document.documentElement.style.setProperty('--pin-accent', profile.color || '#ffffff');
    const titleEl = document.getElementById('pin-modal-title');
    const subEl = document.getElementById('pin-modal-subtitle');
    const submitBtn = document.getElementById('pin-submit-btn');
    const errEl = document.getElementById('pin-error');

    if (pinModalMode === 'edit') {
        if (titleEl) titleEl.textContent = `Edit ${profile.name}`;
        if (subEl) subEl.textContent = `Enter ${profile.name}'s PIN to edit or delete this profile.`;
        if (submitBtn) submitBtn.textContent = 'Continue';
    } else {
        if (titleEl) titleEl.textContent = profile.name;
        if (subEl) subEl.textContent = `Enter ${profile.name}'s PIN to sign in.`;
        if (submitBtn) submitBtn.textContent = 'Sign In';
    }
    if (errEl) errEl.textContent = '';

    renderPinDots();
    pinModalOpenedAt = Date.now();
    const modal = document.getElementById('pin-modal');
    if (modal) {
        if (document.activeElement && typeof document.activeElement.blur === 'function') {
            document.activeElement.blur();
        }
        modal.style.display = 'flex';
        const firstKey = modal.querySelector('.pin-key');
        if (firstKey) {
            focusElementSmart(firstKey);
            setTimeout(() => focusElementSmart(firstKey), 40);
        }
    }
}

function openPinModal() {
    const activeRes = getActiveReservationNow();
    const reservedProfile = activeRes && typeof window.ProfileStore.findProfileByReservation === 'function'
        ? window.ProfileStore.findProfileByReservation(activeRes)
        : null;
    if (!activeRes || !reservedProfile || !window.ProfileStore.hasPin(reservedProfile)) {
        return;
    }

    pinModalMode = 'reservation';
    pinTargetProfileId = reservedProfile.id;
    pinTargetReservationId = activeRes.id || `${activeRes.date}_${activeRes.startTime}_${activeRes.endTime}`;
    pinEntryBuffer = '';

    document.documentElement.style.setProperty('--pin-accent', reservedProfile.color || '#f59e0b');
    const titleEl = document.getElementById('pin-modal-title');
    const subEl = document.getElementById('pin-modal-subtitle');
    const submitBtn = document.getElementById('pin-submit-btn');
    const errEl = document.getElementById('pin-error');
    if (titleEl) titleEl.textContent = 'Unlock Other Accounts';
    if (subEl) subEl.textContent = `Enter ${reservedProfile.name}'s PIN to show all profiles during this active reservation.`;
    if (submitBtn) submitBtn.textContent = 'Unlock';
    if (errEl) errEl.textContent = '';

    renderPinDots();
    pinModalOpenedAt = Date.now();
    const modal = document.getElementById('pin-modal');
    if (modal) {
        if (document.activeElement && typeof document.activeElement.blur === 'function') {
            document.activeElement.blur();
        }
        modal.style.display = 'flex';
        const firstKey = modal.querySelector('.pin-key');
        if (firstKey) {
            focusElementSmart(firstKey);
            setTimeout(() => focusElementSmart(firstKey), 40);
        }
    }
}

function closePinModal(skipRestoreFocus = false) {
    const modal = document.getElementById('pin-modal');
    if (modal) modal.style.display = 'none';
    const resetBox = document.getElementById('pin-admin-reset-box');
    if (resetBox) resetBox.style.display = 'none';
    const resetPass = document.getElementById('pin-reset-admin-pass');
    if (resetPass) resetPass.value = '';
    pinEntryBuffer = '';
    pinTargetProfileId = null;
    pinTargetReservationId = null;
    pinModalMode = 'reservation';
    const errEl = document.getElementById('pin-error');
    if (errEl) errEl.textContent = '';
    if (!skipRestoreFocus) restoreGridFocusIfController();
}

async function togglePinAdminReset() {
    const box = document.getElementById('pin-admin-reset-box');
    const userEl = document.getElementById('pin-reset-admin-user');
    const passEl = document.getElementById('pin-reset-admin-pass');
    if (!box) return;
    const opening = box.style.display !== 'flex';
    box.style.display = opening ? 'flex' : 'none';
    if (!opening) return;

    if (userEl && !userEl.value.trim()) {
        try {
            const { ipcRenderer } = require('electron');
            const hint = await ipcRenderer.invoke('get-sudo-admin-hint');
            if (hint && hint.suggestedAdmin) userEl.value = hint.suggestedAdmin;
        } catch (e) {}
    }
    focusElementSmart((userEl && userEl.value.trim()) ? passEl : userEl);
}

async function submitPinAdminReset() {
    const errEl = document.getElementById('pin-error');
    const userEl = document.getElementById('pin-reset-admin-user');
    const passEl = document.getElementById('pin-reset-admin-pass');
    const btn = document.getElementById('pin-reset-confirm-btn');
    if (!pinTargetProfileId) return;

    const username = userEl ? userEl.value.trim() : '';
    const password = passEl ? passEl.value : '';
    if (!username || !password) {
        if (errEl) errEl.textContent = 'Enter admin username and password.';
        return;
    }

    if (btn) { btn.disabled = true; btn.textContent = 'Verifying...'; }
    try {
        const { ipcRenderer } = require('electron');
        const res = await ipcRenderer.invoke('verify-admin-password', { username, password });
        if (btn) { btn.disabled = false; btn.textContent = 'Clear Profile PIN'; }
        if (!res || !res.ok) {
            if (errEl) errEl.textContent = (res && res.message) || 'Admin authentication failed.';
            return;
        }
        const targetId = pinTargetProfileId;
        window.ProfileStore.updateProfile(targetId, { pin: '' });
        delete pinFailTracker[targetId];
        closePinModal(true);
        renderProfiles();
        openProfileModal(targetId);
        if (window.ControllerManager) {
            window.ControllerManager.showToast('PIN Cleared', 'You can now set a new PIN for this profile.');
        }
    } catch (e) {
        if (btn) { btn.disabled = false; btn.textContent = 'Clear Profile PIN'; }
        if (errEl) errEl.textContent = 'Admin reset requires the Electron kiosk app.';
    }
}

function appendPinDigit(digit) {
    if (pinEntryBuffer.length >= 8) return;
    pinEntryBuffer += String(digit).replace(/\D/g, '').slice(0, 1);
    const errEl = document.getElementById('pin-error');
    if (errEl) errEl.textContent = '';
    renderPinDots();
}

function backspacePinDigit() {
    if (!pinEntryBuffer.length) return;
    pinEntryBuffer = pinEntryBuffer.slice(0, -1);
    const errEl = document.getElementById('pin-error');
    if (errEl) errEl.textContent = '';
    renderPinDots();
}

function clearPinEntry() {
    pinEntryBuffer = '';
    const errEl = document.getElementById('pin-error');
    if (errEl) errEl.textContent = '';
    renderPinDots();
}

function submitPinUnlock() {
    const errEl = document.getElementById('pin-error');
    const dotsEl = document.getElementById('pin-dots');

    const trackerKey = pinTargetProfileId || 'default';
    const rec = pinFailTracker[trackerKey] || { count: 0, lockedUntil: 0 };
    if (rec.lockedUntil > Date.now()) {
        const waitSec = Math.ceil((rec.lockedUntil - Date.now()) / 1000);
        pinEntryBuffer = '';
        renderPinDots();
        if (errEl) errEl.textContent = `Too many failed attempts. Try again in ${waitSec}s.`;
        return;
    }

    if (pinEntryBuffer.length < 4) {
        if (errEl) errEl.textContent = 'Enter at least 4 digits.';
        return;
    }

    if (pinTargetProfileId && window.ProfileStore.verifyPin(pinTargetProfileId, pinEntryBuffer)) {
        delete pinFailTracker[trackerKey];
        const verifiedProfileId = pinTargetProfileId;
        const verifiedMode = pinModalMode;
        const verifiedResId = pinTargetReservationId;
        closePinModal(verifiedMode === 'edit' || verifiedMode === 'login');

        if (verifiedMode === 'login') {
            window.ProfileStore.setActiveProfile(verifiedProfileId);
            window.location.href = '../index.html';
            return;
        }
        if (verifiedMode === 'edit') {
            openProfileModal(verifiedProfileId);
            return;
        }

        unlockedReservationId = verifiedResId;
        renderProfiles();
        if (window.ControllerManager && typeof window.ControllerManager.showToast === 'function') {
            window.ControllerManager.showToast('Accounts Unlocked', 'All profiles are now visible for this session.');
        }
        return;
    }

    rec.count += 1;
    let errMsg = 'Incorrect PIN. Please try again.';
    if (rec.count >= 5) {
        rec.lockedUntil = Date.now() + 30000;
        rec.count = 0;
        errMsg = 'Too many failed attempts. Locked for 30s.';
    }
    pinFailTracker[trackerKey] = rec;

    pinEntryBuffer = '';
    renderPinDots();
    if (errEl) errEl.textContent = errMsg;
    if (dotsEl) {
        dotsEl.classList.remove('shake');
        void dotsEl.offsetWidth;
        dotsEl.classList.add('shake');
    }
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
    const pinModal = document.getElementById('pin-modal');
    const pinModalOpen = pinModal && pinModal.style.display === 'flex';
    if (pinModalOpen) {
        if (e.key === 'Escape') {
            e.preventDefault();
            closePinModal();
            return;
        }
        if (document.activeElement && (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'TEXTAREA')) {
            return;
        }
        if (/^[0-9]$/.test(e.key)) {
            e.preventDefault();
            appendPinDigit(e.key);
            return;
        }
        if (e.key === 'Backspace') {
            e.preventDefault();
            backspacePinDigit();
            return;
        }
        if (e.key === 'Enter') {
            if (e.defaultPrevented || e.repeat || (Date.now() - pinModalOpenedAt) < 250) return;
            // If any button inside pin-modal has native focus OR controller spatial focus (.gp-focused),
            // Enter is selecting that button — never hijack it to submit the PIN.
            const hasFocusedBtn = Boolean(
                (document.activeElement && pinModal.contains(document.activeElement) && document.activeElement.tagName === 'BUTTON') ||
                pinModal.querySelector('.gp-focused')
            );
            if (hasFocusedBtn) return;
            e.preventDefault();
            submitPinUnlock();
            return;
        }
        return;
    }

    if (e.key === 'Escape') {
        const card = document.getElementById('phone-remote-card');
        if (card && card.classList.contains('open')) {
            card.classList.remove('open');
            return;
        }
        closeProfileModal();
    }
});

function togglePhoneRemoteQr() {
    const card = document.getElementById('phone-remote-card');
    if (card) card.classList.toggle('open');
}

async function refreshPhoneRemoteCornerCard() {
    const card = document.getElementById('phone-remote-card');
    const qrEl = document.getElementById('phone-remote-qr');
    const urlEl = document.getElementById('phone-remote-url');
    const badgeEl = document.getElementById('phone-remote-badge');
    if (!card || !qrEl || !urlEl) return;

    try {
        const { ipcRenderer } = require('electron');
        const info = await ipcRenderer.invoke('get-phone-remote-info');
        if (!info || !info.ok || !info.running || !info.qrSvg || !info.hasNetwork) {
            card.classList.remove('visible');
            return;
        }
        qrEl.innerHTML = info.qrSvg;
        urlEl.textContent = info.pairingCode
            ? `${info.ip}:${info.port} · Code ${info.pairingCode}`
            : `${info.ip}:${info.port}`;
        if (badgeEl) {
            if (info.mode === 'router-lan') {
                const label = info.routerName ? `${info.routerName} LAN` : 'Router LAN';
                badgeEl.textContent = info.iface ? `${label} (${info.iface})` : label;
                badgeEl.classList.add('visible');
            } else {
                badgeEl.classList.remove('visible');
            }
        }
        card.classList.add('visible');
    } catch (e) {
        card.classList.remove('visible');
    }
}

window.addEventListener('storage', (e) => {
    if (e && e.key === 'device_reservations_v1') {
        renderProfiles();
    }
});

document.addEventListener('DOMContentLoaded', () => {
    renderProfiles();
    playStartupSoundOnBoot();
    refreshPhoneRemoteCornerCard();
    setInterval(refreshPhoneRemoteCornerCard, 10000);
    setInterval(() => {
        const profileModalOpen = document.getElementById('profile-modal').style.display === 'flex';
        const pinModal = document.getElementById('pin-modal');
        const pinModalOpen = pinModal && pinModal.style.display === 'flex';
        if (!isManageMode && !profileModalOpen && !pinModalOpen) {
            renderProfiles();
        }
    }, 30000);
});
