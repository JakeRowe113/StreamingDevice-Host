/**
 * clock-service.js
 * Persistent background Alarm, Timer, and Stopwatch engine.
 * Runs across all pages (Home, Settings, Sports, Lists, Clock, and Viewer webviews)
 * so alarms and timers continue tracking and ring reliably with audio + overlay.
 */
(function () {
    'use strict';

    if (window.ClockService) return;

    const KEYS = {
        alarms: 'clock_alarms_v1',
        timer: 'clock_timer_v1',
        stopwatch: 'clock_stopwatch_v1'
    };

    const MAX_RING_MS = 120000; // Auto-stop after 2 minutes if unattended

    let ringInterval = null;
    let ringAutoStopTimer = null;
    let activeRingInfo = null;
    let audioCtx = null;
    let activePaplayProc = null;
    let alertOverlayEl = null;
    let lastScheduledWakeEpoch = null;

    // --- Hardware RTC Wake Scheduling (wakes Linux from Sleep before next alarm/timer) ---
    function getNextAlarmEpochMs(hhmm) {
        const [targetH, targetM] = String(hhmm || '').split(':').map(n => parseInt(n, 10));
        if (isNaN(targetH) || isNaN(targetM)) return null;
        const tz = (localStorage.getItem('system_timezone') || '').trim();
        const nowMs = Date.now();

        // Get current wall-clock hour/minute/second in active timezone
        let curH, curM, curS;
        try {
            const fmt = new Intl.DateTimeFormat('en-CA', {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
                hourCycle: 'h23',
                ...(tz ? { timeZone: tz } : {})
            });
            const parts = {};
            fmt.formatToParts(new Date(nowMs)).forEach(p => { parts[p.type] = p.value; });
            curH = parseInt(parts.hour === '24' ? '0' : parts.hour, 10);
            curM = parseInt(parts.minute, 10);
            curS = parseInt(parts.second, 10);
        } catch (e) {
            const d = new Date(nowMs);
            curH = d.getHours();
            curM = d.getMinutes();
            curS = d.getSeconds();
        }

        const nowSecOfDay = curH * 3600 + curM * 60 + curS;
        let targetSecOfDay = targetH * 3600 + targetM * 60;
        let deltaSec = targetSecOfDay - nowSecOfDay;
        if (deltaSec <= 0) deltaSec += 86400; // Schedule for tomorrow
        return nowMs + (deltaSec * 1000);
    }

    function computeNextWakeEpochSec() {
        const nowMs = Date.now();
        let earliestMs = Infinity;

        // 1. Check active running timer
        const t = getTimer();
        if (t.running && t.endTimeMs > nowMs) {
            earliestMs = Math.min(earliestMs, t.endTimeMs);
        }

        // 2. Check all enabled alarms
        const alarms = getAlarms();
        for (const alm of alarms) {
            if (!alm.enabled) continue;
            const nextMs = getNextAlarmEpochMs(alm.time);
            if (nextMs && nextMs > nowMs) {
                earliestMs = Math.min(earliestMs, nextMs);
            }
        }

        if (!isFinite(earliestMs)) return 0;

        // Wake 12 seconds early so the PC & audio stack finish resuming before the alarm fires
        const leadMs = 12000;
        const wakeMs = Math.max(nowMs + 5000, earliestMs - leadMs);
        return Math.floor(wakeMs / 1000);
    }

    async function syncRtcWake(force = false) {
        const wakeEpoch = computeNextWakeEpochSec();
        if (!force && wakeEpoch === lastScheduledWakeEpoch) return;
        lastScheduledWakeEpoch = wakeEpoch;
        try {
            const { ipcRenderer } = require('electron');
            await ipcRenderer.invoke('run-power-helper', {
                action: 'set-rtc-wake',
                value: String(wakeEpoch)
            });
        } catch (e) {
            // Non-Electron or permission unavailable — ignore silently
        }
    }

    function safeRead(key, fallback) {
        try {
            const raw = localStorage.getItem(key);
            if (!raw) return fallback;
            const parsed = JSON.parse(raw);
            return parsed !== null && parsed !== undefined ? parsed : fallback;
        } catch (e) {
            return fallback;
        }
    }

    function safeWrite(key, val) {
        try {
            localStorage.setItem(key, JSON.stringify(val));
        } catch (e) {}
        emitUpdate();
        if (key === KEYS.alarms || key === KEYS.timer) {
            syncRtcWake(false);
        }
    }

    function emitUpdate() {
        try {
            window.dispatchEvent(new CustomEvent('clock-service-update'));
        } catch (e) {}
    }

    // --- Timezone-aware current time helpers ---
    function getNowParts() {
        const now = new Date();
        const tz = (localStorage.getItem('system_timezone') || '').trim();
        try {
            const fmt = new Intl.DateTimeFormat('en-CA', {
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
                hourCycle: 'h23',
                ...(tz ? { timeZone: tz } : {})
            });
            const parts = {};
            fmt.formatToParts(now).forEach(p => { parts[p.type] = p.value; });
            const hh = parts.hour === '24' ? '00' : parts.hour;
            return {
                dateKey: `${parts.year}-${parts.month}-${parts.day}`,
                hhmm: `${hh}:${parts.minute}`,
                minuteKey: `${parts.year}-${parts.month}-${parts.day} ${hh}:${parts.minute}`
            };
        } catch (e) {
            const y = now.getFullYear();
            const mo = String(now.getMonth() + 1).padStart(2, '0');
            const d = String(now.getDate()).padStart(2, '0');
            const h = String(now.getHours()).padStart(2, '0');
            const m = String(now.getMinutes()).padStart(2, '0');
            return {
                dateKey: `${y}-${mo}-${d}`,
                hhmm: `${h}:${m}`,
                minuteKey: `${y}-${mo}-${d} ${h}:${m}`
            };
        }
    }

    function formatHHMMForDisplay(hhmm) {
        const [hStr, mStr] = String(hhmm || '00:00').split(':');
        const h = parseInt(hStr, 10) || 0;
        const m = String(parseInt(mStr, 10) || 0).padStart(2, '0');
        const fmt = localStorage.getItem('system_time_format') || '12h';
        if (fmt.startsWith('24h')) {
            return `${String(h).padStart(2, '0')}:${m}`;
        }
        const ampm = h >= 12 ? 'PM' : 'AM';
        const h12 = h % 12 || 12;
        return `${h12}:${m} ${ampm}`;
    }

    // --- Alarms ---
    function getAlarms() {
        const raw = safeRead(KEYS.alarms, []);
        if (!Array.isArray(raw)) return [];
        return raw.map((a, i) => {
            if (typeof a === 'string') {
                return { id: `alm_${i}_${a}`, time: a, enabled: true, lastFiredKey: '' };
            }
            return {
                id: a.id || `alm_${i}_${a.time}`,
                time: String(a.time || '07:00'),
                enabled: a.enabled !== false,
                lastFiredKey: String(a.lastFiredKey || '')
            };
        }).sort((a, b) => a.time.localeCompare(b.time));
    }

    function saveAlarms(list) {
        safeWrite(KEYS.alarms, list);
    }

    function addAlarm(hhmm) {
        if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm)) return false;
        const list = getAlarms();
        const existing = list.find(a => a.time === hhmm);
        if (existing) {
            existing.enabled = true;
            existing.lastFiredKey = '';
            saveAlarms(list);
            return true;
        }
        list.push({
            id: `alm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            time: hhmm,
            enabled: true,
            lastFiredKey: ''
        });
        list.sort((a, b) => a.time.localeCompare(b.time));
        saveAlarms(list);
        return true;
    }

    function toggleAlarm(id, enabled) {
        const list = getAlarms();
        const item = list.find(a => a.id === id);
        if (!item) return;
        item.enabled = !!enabled;
        if (item.enabled) item.lastFiredKey = '';
        saveAlarms(list);
    }

    function deleteAlarm(id) {
        const list = getAlarms().filter(a => a.id !== id);
        saveAlarms(list);
    }

    // --- Timer ---
    function getTimer() {
        const t = safeRead(KEYS.timer, null);
        if (!t || typeof t !== 'object') {
            return { running: false, endTimeMs: 0, remainingMs: 0, totalMs: 0 };
        }
        const running = !!t.running;
        const endTimeMs = Number(t.endTimeMs) || 0;
        const totalMs = Number(t.totalMs) || 0;
        const remainingMs = running
            ? Math.max(0, endTimeMs - Date.now())
            : Math.max(0, Number(t.remainingMs) || 0);
        return { running, endTimeMs, remainingMs, totalMs };
    }

    function startTimer(durationMs) {
        const ms = Math.max(1000, Math.round(durationMs));
        const now = Date.now();
        safeWrite(KEYS.timer, {
            running: true,
            endTimeMs: now + ms,
            remainingMs: ms,
            totalMs: ms
        });
    }

    function pauseTimer() {
        const t = getTimer();
        if (!t.running) return;
        safeWrite(KEYS.timer, {
            running: false,
            endTimeMs: 0,
            remainingMs: t.remainingMs,
            totalMs: t.totalMs
        });
    }

    function resumeTimer() {
        const t = getTimer();
        if (t.running || t.remainingMs <= 0) return;
        safeWrite(KEYS.timer, {
            running: true,
            endTimeMs: Date.now() + t.remainingMs,
            remainingMs: t.remainingMs,
            totalMs: t.totalMs || t.remainingMs
        });
    }

    function resetTimer() {
        safeWrite(KEYS.timer, {
            running: false,
            endTimeMs: 0,
            remainingMs: 0,
            totalMs: 0
        });
    }

    // --- Stopwatch ---
    function getStopwatch() {
        const sw = safeRead(KEYS.stopwatch, null);
        if (!sw || typeof sw !== 'object') {
            return { running: false, startTimeMs: 0, elapsedMs: 0, laps: [] };
        }
        const running = !!sw.running;
        const startTimeMs = Number(sw.startTimeMs) || 0;
        const baseElapsed = Math.max(0, Number(sw.elapsedMs) || 0);
        const currentMs = running ? baseElapsed + Math.max(0, Date.now() - startTimeMs) : baseElapsed;
        const laps = Array.isArray(sw.laps) ? sw.laps : [];
        return { running, startTimeMs, elapsedMs: baseElapsed, currentMs, laps };
    }

    function toggleStopwatch() {
        const sw = getStopwatch();
        if (sw.running) {
            safeWrite(KEYS.stopwatch, {
                running: false,
                startTimeMs: 0,
                elapsedMs: sw.currentMs,
                laps: sw.laps
            });
        } else {
            safeWrite(KEYS.stopwatch, {
                running: true,
                startTimeMs: Date.now(),
                elapsedMs: sw.elapsedMs,
                laps: sw.laps
            });
        }
    }

    function lapStopwatch() {
        const sw = getStopwatch();
        if (!sw.running) return;
        const laps = [sw.currentMs, ...sw.laps].slice(0, 50);
        safeWrite(KEYS.stopwatch, {
            running: true,
            startTimeMs: sw.startTimeMs,
            elapsedMs: sw.elapsedMs,
            laps
        });
    }

    function resetStopwatch() {
        safeWrite(KEYS.stopwatch, {
            running: false,
            startTimeMs: 0,
            elapsedMs: 0,
            laps: []
        });
    }

    // --- Reliable Audio Chime (Web Audio + Linux paplay fallback) ---
    function findSystemAlarmSound() {
        try {
            const fs = require('fs');
            const path = require('path');
            const candidates = [
                '/usr/share/sounds/freedesktop/stereo/alarm-clock-elapsed.oga',
                '/usr/share/sounds/Yaru/stereo/alarm-clock-elapsed.oga',
                '/usr/share/sounds/ubuntu/stereo/bell.ogg',
                '/usr/share/sounds/freedesktop/stereo/complete.oga',
                path.join(__dirname, 'bass.mp3'),
                path.join(__dirname, '..', 'bass.mp3')
            ];
            return candidates.find(p => fs.existsSync(p)) || '';
        } catch (e) {
            return '';
        }
    }

    function playChimeOnce() {
        let playedWebAudio = false;
        try {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (Ctx) {
                if (!audioCtx) audioCtx = new Ctx();
                if (audioCtx.state === 'suspended') {
                    audioCtx.resume().catch(() => {});
                }
                if (audioCtx.state === 'running') {
                    const now = audioCtx.currentTime;
                    const notes = [523.25, 659.25, 783.99, 1046.5]; // C5 E5 G5 C6
                    notes.forEach((freq, idx) => {
                        const osc = audioCtx.createOscillator();
                        const gain = audioCtx.createGain();
                        osc.type = 'sine';
                        osc.frequency.setValueAtTime(freq, now + idx * 0.14);
                        gain.gain.setValueAtTime(0.001, now + idx * 0.14);
                        gain.gain.exponentialRampToValueAtTime(0.28, now + idx * 0.14 + 0.03);
                        gain.gain.exponentialRampToValueAtTime(0.0008, now + idx * 0.14 + 0.55);
                        osc.connect(gain);
                        gain.connect(audioCtx.destination);
                        osc.start(now + idx * 0.14);
                        osc.stop(now + idx * 0.14 + 0.58);
                    });
                    playedWebAudio = true;
                }
            }
        } catch (e) {}

        // Also trigger Linux paplay when Web Audio is blocked/suspended (e.g. before user gesture)
        if (!playedWebAudio) {
            try {
                const { execFile } = require('child_process');
                const soundFile = findSystemAlarmSound();
                if (soundFile) {
                    stopPaplay();
                    activePaplayProc = execFile('paplay', [soundFile], { timeout: 6000 }, () => {
                        activePaplayProc = null;
                    });
                }
            } catch (e) {}
        }
    }

    function stopPaplay() {
        if (activePaplayProc) {
            try { activePaplayProc.kill('SIGTERM'); } catch (e) {}
            activePaplayProc = null;
        }
    }

    // --- Global Alert Overlay (works on every page & over viewer.html) ---
    function injectAlertStyles() {
        if (document.getElementById('clock-service-styles')) return;
        const style = document.createElement('style');
        style.id = 'clock-service-styles';
        style.textContent = `
            #clock-global-alert {
                position: fixed;
                inset: 0;
                z-index: 2147483647;
                background: rgba(0, 0, 0, 0.78);
                backdrop-filter: blur(18px);
                -webkit-backdrop-filter: blur(18px);
                display: none;
                align-items: center;
                justify-content: center;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            }
            .clock-alert-box {
                background: #0a0a0c;
                border: 1px solid rgba(255, 255, 255, 0.18);
                border-radius: 18px;
                padding: 28px 32px;
                width: 90%;
                max-width: 400px;
                text-align: center;
                box-shadow: 0 24px 64px rgba(0, 0, 0, 0.95);
                display: flex;
                flex-direction: column;
                align-items: center;
                gap: 14px;
            }
            .clock-alert-icon {
                width: 52px;
                height: 52px;
                border-radius: 14px;
                background: rgba(255, 255, 255, 0.08);
                border: 1px solid rgba(255, 255, 255, 0.14);
                color: #ffffff;
                display: flex;
                align-items: center;
                justify-content: center;
                animation: clockBellPulse 1.2s ease-in-out infinite;
            }
            @keyframes clockBellPulse {
                0%, 100% { transform: scale(1); opacity: 1; }
                50% { transform: scale(1.08); opacity: 0.75; }
            }
            .clock-alert-title {
                margin: 0;
                font-size: 1.4rem;
                font-weight: 600;
                color: #ffffff;
                letter-spacing: -0.02em;
            }
            .clock-alert-sub {
                margin: 0;
                font-size: 0.92rem;
                color: #8e8e93;
            }
            .clock-alert-actions {
                display: flex;
                gap: 10px;
                width: 100%;
                margin-top: 8px;
            }
            .clock-alert-btn {
                flex: 1;
                padding: 11px 16px;
                border-radius: 10px;
                font-size: 0.92rem;
                font-weight: 600;
                cursor: pointer;
                border: 1px solid rgba(255, 255, 255, 0.12);
                background: rgba(255, 255, 255, 0.06);
                color: #e4e4e7;
                transition: background 0.15s ease;
            }
            .clock-alert-btn:hover { background: rgba(255, 255, 255, 0.14); color: #ffffff; }
            .clock-alert-btn.primary {
                background: #ffffff;
                border-color: #ffffff;
                color: #000000;
            }
            .clock-alert-btn.primary:hover { background: #e4e4e7; }
        `;
        document.head.appendChild(style);
    }

    function ensureAlertOverlay() {
        if (!document.body) return null;
        injectAlertStyles();
        if (!alertOverlayEl) {
            alertOverlayEl = document.createElement('div');
            alertOverlayEl.id = 'clock-global-alert';
            document.body.appendChild(alertOverlayEl);
        }
        return alertOverlayEl;
    }

    function triggerRing(type, title, subtitle) {
        stopRing();
        activeRingInfo = { type, title, subtitle };

        playChimeOnce();
        ringInterval = setInterval(playChimeOnce, 2200);
        ringAutoStopTimer = setTimeout(stopRing, MAX_RING_MS);

        const overlay = ensureAlertOverlay();
        if (!overlay) return;

        const showSnooze = type === 'alarm';
        overlay.innerHTML = `
            <div class="clock-alert-box" onclick="event.stopPropagation()">
                <div class="clock-alert-icon">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path>
                        <path d="M13.73 21a2 2 0 0 1-3.46 0"></path>
                    </svg>
                </div>
                <h3 class="clock-alert-title">${title}</h3>
                <p class="clock-alert-sub">${subtitle}</p>
                <div class="clock-alert-actions">
                    ${showSnooze ? `<button class="clock-alert-btn" id="clock-alert-snooze">Snooze 5m</button>` : ''}
                    <button class="clock-alert-btn primary" id="clock-alert-dismiss">Dismiss</button>
                </div>
            </div>
        `;
        overlay.style.display = 'flex';

        const dismissBtn = overlay.querySelector('#clock-alert-dismiss');
        const snoozeBtn = overlay.querySelector('#clock-alert-snooze');
        if (dismissBtn) {
            dismissBtn.onclick = () => stopRing();
            setTimeout(() => dismissBtn.focus(), 50);
        }
        if (snoozeBtn) {
            snoozeBtn.onclick = () => {
                stopRing();
                startTimer(5 * 60 * 1000);
                if (window.ControllerManager && typeof window.ControllerManager.showToast === 'function') {
                    window.ControllerManager.showToast('Snoozed', 'Alarm will ring again in 5 minutes');
                }
            };
        }
    }

    function stopRing() {
        if (ringInterval) { clearInterval(ringInterval); ringInterval = null; }
        if (ringAutoStopTimer) { clearTimeout(ringAutoStopTimer); ringAutoStopTimer = null; }
        stopPaplay();
        activeRingInfo = null;
        if (alertOverlayEl) {
            alertOverlayEl.style.display = 'none';
        }
    }

    // Dismiss ringing alert with Escape or Enter key
    window.addEventListener('keydown', (e) => {
        if (!activeRingInfo) return;
        if (e.key === 'Escape' || e.key === 'Backspace') {
            e.preventDefault();
            stopRing();
        }
    }, true);

    // --- Background 1-second monitor ---
    function tickBackground() {
        // 1. Check alarms
        const nowParts = getNowParts();
        const alarms = getAlarms();
        let alarmsChanged = false;
        for (const alm of alarms) {
            if (alm.enabled && alm.time === nowParts.hhmm && alm.lastFiredKey !== nowParts.minuteKey) {
                alm.lastFiredKey = nowParts.minuteKey;
                alarmsChanged = true;
                triggerRing('alarm', formatHHMMForDisplay(alm.time), 'Alarm');
            }
        }
        if (alarmsChanged) {
            saveAlarms(alarms);
        }

        // 2. Check timer
        const t = getTimer();
        if (t.running && t.remainingMs <= 0) {
            resetTimer();
            triggerRing('timer', 'Timer Finished', 'Time is up');
        }
    }

    setInterval(tickBackground, 1000);
    setTimeout(() => {
        tickBackground();
        syncRtcWake(false);
    }, 400);

    window.addEventListener('storage', (e) => {
        if (e && (e.key === KEYS.alarms || e.key === KEYS.timer)) {
            emitUpdate();
            syncRtcWake(false);
        }
    });

    window.ClockService = {
        getAlarms,
        addAlarm,
        toggleAlarm,
        deleteAlarm,
        getTimer,
        startTimer,
        pauseTimer,
        resumeTimer,
        resetTimer,
        getStopwatch,
        toggleStopwatch,
        lapStopwatch,
        resetStopwatch,
        formatHHMMForDisplay,
        syncRtcWake,
        testSound: playChimeOnce,
        stopRing,
        isRinging: () => !!activeRingInfo
    };
})();
