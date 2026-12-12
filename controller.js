/**
 * controller.js
 * Universal Gamepad, USB, 2.4GHz Wireless & Bluetooth Controller Engine
 * Supports Web Gamepad API + Linux /dev/input/js* fallback + BlueZ bluetoothctl manager,
 * 2D spatial TV navigation, virtual air-mouse cursor (with Electron <webview> input forwarding),
 * controller-friendly <select> & On-Screen Keyboard overlays, haptic rumble, and button remapping.
 */
(function () {
    'use strict';

    if (window.ControllerManager) return;

    // Optional Node.js integrations (available in Electron kiosk renderer)
    let fs = null;
    let path = null;
    let childProcess = null;
    try {
        fs = require('fs');
        path = require('path');
        childProcess = require('child_process');
    } catch (e) {
        // Browser-only fallback mode
    }

    const STORAGE_KEY = 'streaming_controller_settings_v1';

    const DEFAULT_BUTTON_MAP = {
        confirm: 0,    // South: A (Xbox) / Cross (PS) / B (Switch)
        back: 1,       // East:  B (Xbox) / Circle (PS) / A (Switch)
        actionX: 2,    // West:  X (Xbox) / Square (PS) / Y (Switch)
        actionY: 3,    // North: Y (Xbox) / Triangle (PS) / X (Switch)
        lb: 4,         // L1 / LB
        rb: 5,         // R1 / RB
        lt: 6,         // L2 / LT
        rt: 7,         // R2 / RT
        select: 8,     // View / Share / Back / Minus
        start: 9,      // Menu / Options / Start / Plus
        l3: 10,        // Left Stick Press
        r3: 11,        // Right Stick Press
        dpadUp: 12,
        dpadDown: 13,
        dpadLeft: 14,
        dpadRight: 15,
        guide: 16      // Xbox / PS / Home Button
    };

    const DEFAULT_REMOTE_KEY_MAP = {
        up: 'ArrowUp',
        down: 'ArrowDown',
        left: 'ArrowLeft',
        right: 'ArrowRight',
        confirm: 'Enter',
        back: 'Escape',
        home: 'BrowserHome',
        menu: 'ContextMenu',
        prevTab: 'PageUp',
        nextTab: 'PageDown'
    };

    const DEFAULT_SETTINGS = {
        enabled: true,
        remoteEnabled: true,
        remoteMediaKeys: true,
        oskMode: 'auto',          // 'auto' | 'physical' | 'always'
        profile: 'auto',          // 'auto' | 'xbox' | 'playstation' | 'switch' | 'generic'
        confirmLayout: 'auto',    // 'auto' | 'standard' | 'nintendo'
        vibration: true,
        vibrationIntensity: 70,   // 0 - 100
        showHud: true,
        uiSounds: true,
        leftDeadzone: 18,         // 5 - 45 (%)
        rightDeadzone: 15,        // 5 - 45 (%)
        cursorMode: 'auto',       // 'auto' | 'toggle' | 'viewer_only' | 'off'
        cursorSpeed: 100,         // 30 - 250 (%)
        scrollSpeed: 100,         // 30 - 250 (%)
        bluetoothControllersOnly: false,
        buttonMap: Object.assign({}, DEFAULT_BUTTON_MAP),
        remoteKeyMap: Object.assign({}, DEFAULT_REMOTE_KEY_MAP)
    };

    const GLYPH_PROFILES = {
        xbox: {
            name: 'Xbox',
            confirm: 'A', back: 'B', actionX: 'X', actionY: 'Y',
            lb: 'LB', rb: 'RB', lt: 'LT', rt: 'RT',
            select: 'View', start: 'Menu', l3: 'L3', r3: 'R3', guide: 'Xbox'
        },
        playstation: {
            name: 'PlayStation',
            confirm: '✕', back: '○', actionX: '□', actionY: '△',
            lb: 'L1', rb: 'R1', lt: 'L2', rt: 'R2',
            select: 'Share', start: 'Options', l3: 'L3', r3: 'R3', guide: 'PS'
        },
        switch: {
            name: 'Nintendo Switch',
            confirm: 'A', back: 'B', actionX: 'Y', actionY: 'X',
            lb: 'L', rb: 'R', lt: 'ZL', rt: 'ZR',
            select: '−', start: '+', l3: 'L3', r3: 'R3', guide: 'Home'
        },
        generic: {
            name: 'Gamepad',
            confirm: 'A', back: 'B', actionX: 'X', actionY: 'Y',
            lb: 'L1', rb: 'R1', lt: 'L2', rt: 'R2',
            select: 'Select', start: 'Start', l3: 'L3', r3: 'R3', guide: 'Home'
        }
    };

    const CONTROLLER_KEYWORDS = [
        'controller', 'gamepad', 'joystick', 'joypad', 'xbox', 'x-box',
        'playstation', 'dualsense', 'dualshock', 'wireless controller',
        'pro controller', 'joy-con', 'joycon', '8bitdo',
        'stadia', 'luna', 'steam controller', 'steam deck', 'gamesir', 'gulikit',
        'hori', 'powera', 'scuf', 'thrustmaster', 'mad catz', 'nyko',
        'shanwan', 'betop', 'mayflash', 'arcade stick', 'fightstick'
    ];

    const REMOTE_KEYWORDS = [
        'remote', 'air mouse', 'airmouse', 'flirc', 'wechip', 'g20', 'g10',
        'mx3', 'rii', 'osmc', 'mce', 'ir receiver', 'infrared', 'tv box',
        'smart tv', 'pepper jobs', 'minix', 'harmony', 'sofabaton', 'bqeel',
        'media center', 'hid remote', '2.4g rf', '2.4g wireless', 'wireless receiver'
    ];

    const IGNORE_SUBDEVICE_KEYWORDS = [
        'motion sensors', 'touchpad', 'accelerometer', 'gyroscope',
        'power button', 'sleep button', 'video bus', 'hda ', 'hdmi',
        'webcam', 'camera', 'microphone', 'headset', 'speaker',
        'system control', 'consumer control', 'keyboard', 'mouse'
    ];

    function loadSettings() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                return Object.assign({}, DEFAULT_SETTINGS, parsed, {
                    buttonMap: Object.assign({}, DEFAULT_BUTTON_MAP, parsed.buttonMap || {}),
                    remoteKeyMap: Object.assign({}, DEFAULT_REMOTE_KEY_MAP, parsed.remoteKeyMap || {})
                });
            }
        } catch (e) {}
        return Object.assign({}, DEFAULT_SETTINGS, {
            buttonMap: Object.assign({}, DEFAULT_BUTTON_MAP),
            remoteKeyMap: Object.assign({}, DEFAULT_REMOTE_KEY_MAP)
        });
    }

    let settings = loadSettings();

    function saveSettings(partial) {
        if (partial) {
            if (partial.buttonMap) {
                settings.buttonMap = Object.assign({}, settings.buttonMap, partial.buttonMap);
                delete partial.buttonMap;
            }
            if (partial.remoteKeyMap) {
                settings.remoteKeyMap = Object.assign({}, settings.remoteKeyMap, partial.remoteKeyMap);
                delete partial.remoteKeyMap;
            }
            Object.assign(settings, partial);
        }
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
        } catch (e) {}
        updateHudVisibility();
        emitEvent('settings-changed', settings);
    }

    window.addEventListener('storage', (e) => {
        if (e.key === STORAGE_KEY) {
            settings = loadSettings();
            updateHudVisibility();
            emitEvent('settings-changed', settings);
        }
    });

    // Event emitter for UI listeners (e.g., settings.html live tester & device list)
    const listeners = {};
    function onEvent(name, fn) {
        if (!listeners[name]) listeners[name] = new Set();
        listeners[name].add(fn);
        return () => listeners[name].delete(fn);
    }
    function emitEvent(name, payload) {
        if (!listeners[name]) return;
        listeners[name].forEach(fn => {
            try { fn(payload); } catch (err) { console.error(err); }
        });
    }

    // Subtle synthesized UI audio feedback (no external files required)
    let audioCtx = null;
    function playUiTone(type) {
        if (!settings.uiSounds) return;
        try {
            if (!audioCtx) {
                const Ctx = window.AudioContext || window.webkitAudioContext;
                if (!Ctx) return;
                audioCtx = new Ctx();
            }
            if (audioCtx.state === 'suspended') audioCtx.resume();
            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();
            const now = audioCtx.currentTime;

            if (type === 'move') {
                osc.type = 'sine';
                osc.frequency.setValueAtTime(420, now);
                osc.frequency.exponentialRampToValueAtTime(520, now + 0.03);
                gain.gain.setValueAtTime(0.035, now);
                gain.gain.exponentialRampToValueAtTime(0.001, now + 0.035);
                osc.connect(gain);
                gain.connect(audioCtx.destination);
                osc.start(now);
                osc.stop(now + 0.04);
            } else if (type === 'confirm') {
                osc.type = 'triangle';
                osc.frequency.setValueAtTime(520, now);
                osc.frequency.exponentialRampToValueAtTime(780, now + 0.07);
                gain.gain.setValueAtTime(0.06, now);
                gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
                osc.connect(gain);
                gain.connect(audioCtx.destination);
                osc.start(now);
                osc.stop(now + 0.085);
            } else if (type === 'back') {
                osc.type = 'sine';
                osc.frequency.setValueAtTime(440, now);
                osc.frequency.exponentialRampToValueAtTime(290, now + 0.07);
                gain.gain.setValueAtTime(0.05, now);
                gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
                osc.connect(gain);
                gain.connect(audioCtx.destination);
                osc.start(now);
                osc.stop(now + 0.085);
            }
        } catch (e) {}
    }

    // Detect brand profile from controller ID / name
    function detectBrandFromName(idStr) {
        const s = (idStr || '').toLowerCase();
        if (s.includes('054c') || s.includes('playstation') || s.includes('dualsense') || s.includes('dualshock') || s.includes('sony') || s.includes('wireless controller')) {
            return 'playstation';
        }
        if (s.includes('057e') || s.includes('nintendo') || s.includes('pro controller') || s.includes('joy-con') || s.includes('switch')) {
            return 'switch';
        }
        if (s.includes('045e') || s.includes('xbox') || s.includes('x-box') || s.includes('microsoft') || s.includes('xinput')) {
            return 'xbox';
        }
        return 'xbox'; // Standard XInput style legends by default
    }

    function isLikelyRemoteName(name) {
        const lower = (name || '').toLowerCase();
        if (!lower) return false;
        if (lower.includes('power button') || lower.includes('sleep button') || lower.includes('video bus') || lower.includes('hda ') || lower.includes('webcam') || lower.includes('camera')) {
            return false;
        }
        return REMOTE_KEYWORDS.some(k => lower.includes(k));
    }

    function isLikelyControllerName(name, icon) {
        const lower = (name || '').toLowerCase();
        const iconLower = (icon || '').toLowerCase();
        if (iconLower.includes('gaming') || iconLower.includes('joypad') || iconLower.includes('joystick') || iconLower.includes('gamepad')) {
            return true;
        }
        if (isLikelyRemoteName(name)) return true;
        if (IGNORE_SUBDEVICE_KEYWORDS.some(k => lower.includes(k))) return false;
        return CONTROLLER_KEYWORDS.some(k => lower.includes(k));
    }

    // =========================================================================
    // LINUX HARDWARE DETECTION (USB, BLUETOOTH, 2.4GHZ, BATTERY, /dev/input/js*)
    // =========================================================================
    let cachedOsDevices = [];
    let lastOsScanTime = 0;

    function readPowerSupplies() {
        const batteries = [];
        if (!fs) return batteries;
        try {
            const base = '/sys/class/power_supply';
            if (!fs.existsSync(base)) return batteries;
            const entries = fs.readdirSync(base);
            entries.forEach(entry => {
                try {
                    const dir = path.join(base, entry);
                    const real = fs.realpathSync(dir);
                    const capFile = path.join(dir, 'capacity');
                    if (!fs.existsSync(capFile)) return;
                    const capacity = parseInt(fs.readFileSync(capFile, 'utf8').trim(), 10);
                    if (isNaN(capacity)) return;
                    let status = '';
                    try { status = fs.readFileSync(path.join(dir, 'status'), 'utf8').trim(); } catch (e) {}
                    let uevent = '';
                    try { uevent = fs.readFileSync(path.join(dir, 'uevent'), 'utf8'); } catch (e) {}
                    batteries.push({
                        id: entry,
                        realPath: real.toLowerCase(),
                        capacity,
                        status,
                        uevent: uevent.toLowerCase()
                    });
                } catch (e) {}
            });
        } catch (e) {}
        return batteries;
    }

    function evdevBitmapHasBit(hexStr, bit) {
        if (!hexStr) return false;
        const words = hexStr.trim().split(/\s+/).filter(Boolean);
        const bitsPerWord = (typeof process !== 'undefined' && (process.arch === 'x64' || process.arch === 'arm64' || process.arch === 'ppc64' || process.arch === 's390x')) ? 64 : 32;
        const wordIdxFromRight = Math.floor(bit / bitsPerWord);
        const bitInWord = bit % bitsPerWord;
        const arrIdx = words.length - 1 - wordIdxFromRight;
        if (arrIdx < 0 || arrIdx >= words.length) return false;
        try {
            const val = BigInt('0x' + words[arrIdx]);
            return ((val >> BigInt(bitInWord)) & 1n) === 1n;
        } catch (e) {
            return false;
        }
    }

    function scanSystemControllers(force = false) {
        const now = Date.now();
        if (!force && now - lastOsScanTime < 2500) {
            return cachedOsDevices;
        }
        lastOsScanTime = now;
        const results = [];
        if (!fs) return results;

        const batteries = readPowerSupplies();

        try {
            if (fs.existsSync('/proc/bus/input/devices')) {
                const content = fs.readFileSync('/proc/bus/input/devices', 'utf8');
                const blocks = content.split(/\n\s*\n/);

                blocks.forEach(block => {
                    if (!block.trim()) return;
                    let bus = '', vendor = '', product = '', name = '', phys = '', uniq = '', handlers = '', sysfs = '', ev = '', keyBitmap = '';
                    block.split('\n').forEach(line => {
                        if (line.startsWith('I:')) {
                            const mBus = line.match(/Bus=([0-9a-fA-F]+)/);
                            const mVen = line.match(/Vendor=([0-9a-fA-F]+)/);
                            const mPrd = line.match(/Product=([0-9a-fA-F]+)/);
                            if (mBus) bus = mBus[1].toLowerCase();
                            if (mVen) vendor = mVen[1].toLowerCase();
                            if (mPrd) product = mPrd[1].toLowerCase();
                        } else if (line.startsWith('N:')) {
                            const m = line.match(/Name="([^"]*)"/);
                            if (m) name = m[1];
                        } else if (line.startsWith('P:')) {
                            phys = line.slice(2).trim().replace(/^Phys=/, '');
                        } else if (line.startsWith('U:')) {
                            uniq = line.slice(2).trim().replace(/^Uniq=/, '');
                        } else if (line.startsWith('S:')) {
                            sysfs = line.slice(2).trim().replace(/^Sysfs=/, '');
                        } else if (line.startsWith('H:')) {
                            handlers = line.slice(2).trim().replace(/^Handlers=/, '');
                        } else if (line.startsWith('B: EV=')) {
                            ev = line.replace('B: EV=', '').trim();
                        } else if (line.startsWith('B: KEY=')) {
                            keyBitmap = line.replace('B: KEY=', '').trim();
                        }
                    });

                    const lowerName = name.toLowerCase();
                    const jsMatch = handlers.match(/\b(js\d+)\b/);
                    const hasJsHandler = !!jsMatch;
                    const isMouseOrSysKbd = /\b(mouse\d+|sysrq)\b/.test(handlers);
                    const hasKbdHandler = /\bkbd\b/.test(handlers);

                    // Detect USB / 2.4GHz / IR / Bluetooth TV Remotes by name OR by advertised evdev remote key capabilities
                    // (KEY_HOMEPAGE=172, KEY_BACK=158, KEY_EXIT=174, KEY_OK=352, KEY_CHANNELUP=402)
                    const isUsbOrBtOrIr = (bus === '0003' || bus === '0005' || bus === '0018' || bus === '0019');
                    const hasRemoteEvdevKeys =
                        evdevBitmapHasBit(keyBitmap, 172) ||
                        evdevBitmapHasBit(keyBitmap, 158) ||
                        evdevBitmapHasBit(keyBitmap, 174) ||
                        evdevBitmapHasBit(keyBitmap, 352) ||
                        evdevBitmapHasBit(keyBitmap, 402);
                    const looksLikeRemote = isUsbOrBtOrIr && (
                        isLikelyRemoteName(name) ||
                        hasRemoteEvdevKeys ||
                        (bus === '0003' && lowerName.includes('consumer control') && hasKbdHandler)
                    );

                    if (!looksLikeRemote && IGNORE_SUBDEVICE_KEYWORDS.some(k => lowerName.includes(k))) return;

                    const matchesKnownGamepad = !isMouseOrSysKbd && !looksLikeRemote && isLikelyControllerName(name, '');

                    if (!hasJsHandler && !matchesKnownGamepad && !looksLikeRemote) return;

                    const deviceKind = (!hasJsHandler && looksLikeRemote) ? 'remote' : 'gamepad';

                    // Collapse multi-interface USB remotes (e.g. Keyboard + Mouse + Consumer Control on same dongle) into one clean entry
                    if (deviceKind === 'remote') {
                        const vpKeyCheck = `${vendor}:${product}`;
                        const physBase = phys.replace(/\/input\d+$/i, '');
                        const evMatch = handlers.match(/\b(event\d+)\b/);
                        const evPath = evMatch ? `/dev/input/${evMatch[1]}` : null;
                        const cleanRemoteName = (name || 'USB TV Remote')
                            .replace(/\s*(Consumer Control|System Control|Keyboard|Mouse)\s*$/i, '')
                            .trim() || 'USB TV Remote';
                        const existingRemote = results.find(r =>
                            r.deviceKind === 'remote' &&
                            ((vpKeyCheck !== '0000:0000' && r.vpId === vpKeyCheck) || (physBase && r.physBase === physBase))
                        );
                        if (existingRemote) {
                            if (evPath && !existingRemote.eventDevices.includes(evPath)) {
                                existingRemote.eventDevices.push(evPath);
                            }
                            if (cleanRemoteName.length > existingRemote.name.length && !/consumer control/i.test(cleanRemoteName)) {
                                existingRemote.name = cleanRemoteName;
                            }
                            return;
                        }
                        let remoteConn = 'USB TV Remote';
                        if (bus === '0005' || phys.toLowerCase().includes('bluetooth')) {
                            remoteConn = 'Bluetooth Remote';
                        } else if (lowerName.includes('2.4g') || lowerName.includes('wireless') || lowerName.includes('air')) {
                            remoteConn = '2.4GHz USB Remote';
                        }
                        results.push({
                            name: cleanRemoteName,
                            deviceKind: 'remote',
                            bus,
                            vendor,
                            product,
                            vpId: vpKeyCheck,
                            phys,
                            physBase,
                            mac: /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i.test(uniq) ? uniq.toUpperCase() : '',
                            jsDevice: null,
                            eventDevices: evPath ? [evPath] : [],
                            connectionType: remoteConn,
                            brand: 'remote',
                            battery: null,
                            batteryStatus: ''
                        });
                        return;
                    }

                    // Determine connection transport
                    let connectionType = 'USB Wired';
                    if (bus === '0005' || phys.toLowerCase().includes('bluetooth') || /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i.test(uniq) && sysfs.includes('uhid')) {
                        connectionType = 'Bluetooth';
                    } else if (bus === '0003') {
                        if (lowerName.includes('2.4g') || lowerName.includes('receiver') || lowerName.includes('dongle') || lowerName.includes('adapter') || (vendor === '045e' && (product === '02fe' || product === '02e6' || product === '0b12'))) {
                            if (lowerName.includes('2.4g') || lowerName.includes('receiver') || lowerName.includes('dongle') || lowerName.includes('adapter')) {
                                connectionType = '2.4GHz Wireless USB';
                            } else {
                                connectionType = 'USB Wired';
                            }
                        } else {
                            connectionType = 'USB Wired';
                        }
                    } else if (bus === '0018' || bus === '0019') {
                        connectionType = 'Integrated HID';
                    }

                    // Match battery if available
                    let battery = null;
                    let batteryStatus = '';
                    const vpKey = `${vendor}:${product}`;
                    const uniqLower = uniq.toLowerCase();
                    for (const b of batteries) {
                        if ((uniqLower && uniqLower.length >= 6 && (b.uevent.includes(uniqLower) || b.realPath.includes(uniqLower))) ||
                            (vendor !== '0000' && b.realPath.includes(vpKey))) {
                            battery = b.capacity;
                            batteryStatus = b.status;
                            break;
                        }
                    }

                    results.push({
                        name: name || 'Linux Controller',
                        bus,
                        vendor,
                        product,
                        vpId: `${vendor}:${product}`,
                        phys,
                        mac: /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i.test(uniq) ? uniq.toUpperCase() : '',
                        jsDevice: jsMatch ? `/dev/input/${jsMatch[1]}` : null,
                        connectionType,
                        brand: detectBrandFromName(`${name} ${vendor}:${product}`),
                        battery,
                        batteryStatus
                    });
                });
            }
        } catch (e) {}

        cachedOsDevices = results;
        return results;
    }

    // =========================================================================
    // LINUX /dev/input/js* RAW JOYDEV FALLBACK READER (Non-Blocking O_NONBLOCK)
    // Uses O_NONBLOCK + fs.readSync so Node's libuv threadpool is NEVER blocked
    // and Electron page navigation never freezes on teardown.
    // =========================================================================
    const rawJoypads = new Map(); // path -> { fd, name, axes: [], buttons: [], timestamp }
    const joydevScratchBuf = (typeof Buffer !== 'undefined') ? Buffer.alloc(64) : null;

    function pollRawJoypads() {
        if (!fs || rawJoypads.size === 0 || !joydevScratchBuf) return;
        for (const [devPath, padState] of rawJoypads.entries()) {
            let guard = 0;
            while (guard++ < 32) {
                let bytesRead = 0;
                try {
                    bytesRead = fs.readSync(padState.fd, joydevScratchBuf, 0, joydevScratchBuf.length, null);
                } catch (err) {
                    if (err && (err.code === 'EAGAIN' || err.code === 'EWOULDBLOCK')) break;
                    try { fs.closeSync(padState.fd); } catch (e) {}
                    rawJoypads.delete(devPath);
                    emitEvent('controllers-changed', getConnectedControllers());
                    break;
                }
                if (bytesRead <= 0) break;
                let offset = 0;
                while (offset + 8 <= bytesRead) {
                    const value = joydevScratchBuf.readInt16LE(offset + 4);
                    const type = joydevScratchBuf.readUInt8(offset + 6) & ~0x80; // strip JS_EVENT_INIT
                    const number = joydevScratchBuf.readUInt8(offset + 7);
                    if (type === 0x01 && number < 24) {
                        while (padState.buttons.length <= number) {
                            padState.buttons.push({ pressed: false, value: 0 });
                        }
                        const pressed = value !== 0;
                        padState.buttons[number] = { pressed, value: pressed ? 1 : 0 };
                        padState.timestamp = performance.now();
                    } else if (type === 0x02 && number < 12) {
                        const norm = Math.max(-1, Math.min(1, value / 32767));
                        if (number === 6) {
                            padState.buttons[14] = { pressed: norm < -0.5, value: norm < -0.5 ? 1 : 0 };
                            padState.buttons[15] = { pressed: norm > 0.5, value: norm > 0.5 ? 1 : 0 };
                        } else if (number === 7) {
                            padState.buttons[12] = { pressed: norm < -0.5, value: norm < -0.5 ? 1 : 0 };
                            padState.buttons[13] = { pressed: norm > 0.5, value: norm > 0.5 ? 1 : 0 };
                        } else {
                            while (padState.axes.length <= number) padState.axes.push(0);
                            padState.axes[number] = norm;
                        }
                        padState.timestamp = performance.now();
                    }
                    offset += 8;
                }
            }
        }
    }

    function closeAllRawJoypads() {
        for (const pad of rawJoypads.values()) {
            try { fs.closeSync(pad.fd); } catch (e) {}
        }
        rawJoypads.clear();
    }

    function syncLinuxJoydevFallback() {
        if (!fs) return;
        const webPads = getNativeWebGamepads();
        // If native Web Gamepad API already sees active controllers, close raw readers to avoid duplicate events
        if (webPads.length > 0) {
            if (rawJoypads.size > 0) closeAllRawJoypads();
            return;
        }

        const osDevs = scanSystemControllers();
        const activePaths = new Set();

        osDevs.forEach((dev, idx) => {
            if (!dev.jsDevice) return;
            activePaths.add(dev.jsDevice);
            if (rawJoypads.has(dev.jsDevice)) return;

            try {
                if (!fs.existsSync(dev.jsDevice)) return;
                const fd = fs.openSync(dev.jsDevice, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
                const padState = {
                    index: 100 + idx,
                    id: `${dev.name} (${dev.vpId} Linux Joydev)`,
                    mapping: 'Linux Joydev',
                    connected: true,
                    axes: [0, 0, 0, 0, 0, 0],
                    buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
                    timestamp: performance.now(),
                    osMeta: dev,
                    fd
                };

                rawJoypads.set(dev.jsDevice, padState);
                showToast(`${dev.name}`, `Connected via ${dev.connectionType}`);
                emitEvent('controllers-changed', getConnectedControllers());
            } catch (e) {}
        });

        // Clean up unplugged js* devices
        Array.from(rawJoypads.keys()).forEach(devPath => {
            if (!activePaths.has(devPath)) {
                const p = rawJoypads.get(devPath);
                if (p) {
                    try { fs.closeSync(p.fd); } catch (e) {}
                    showToast(p.osMeta ? p.osMeta.name : 'Controller', 'Disconnected');
                }
                rawJoypads.delete(devPath);
                emitEvent('controllers-changed', getConnectedControllers());
            }
        });
    }

    function getNativeWebGamepads() {
        if (!navigator.getGamepads) return [];
        try {
            const raw = navigator.getGamepads();
            const list = [];
            for (let i = 0; i < raw.length; i++) {
                if (raw[i] && raw[i].connected) list.push(raw[i]);
            }
            return list;
        } catch (e) {
            return [];
        }
    }

    function getAllActiveGamepads() {
        const webPads = getNativeWebGamepads();
        if (webPads.length > 0) return webPads;
        return Array.from(rawJoypads.values());
    }

    // Match a Web Gamepad object with Linux OS metadata (USB vs Bluetooth vs 2.4GHz, battery, MAC)
    function enrichGamepadInfo(pad, slotIdx) {
        const osDevs = scanSystemControllers();
        const idLower = (pad.id || '').toLowerCase();
        let matchedOs = pad.osMeta || null;

        if (!matchedOs && osDevs.length > 0) {
            matchedOs = osDevs.find(d => {
                if (d.vendor && d.product && idLower.includes(d.vendor) && idLower.includes(d.product)) return true;
                const firstWord = d.name.toLowerCase().split(/\s+/)[0];
                return firstWord && firstWord.length > 3 && idLower.includes(firstWord);
            }) || osDevs[slotIdx] || null;
        }

        // Clean display name from Chromium's verbose gamepad.id string
        let cleanName = pad.id || 'Gamepad';
        cleanName = cleanName.replace(/\s*\((STANDARD GAMEPAD\s*)?Vendor:\s*[0-9a-fA-F]+\s*Product:\s*[0-9a-fA-F]+\)/i, '').trim();
        if (matchedOs && matchedOs.name && cleanName.length < 3) {
            cleanName = matchedOs.name;
        }

        let connectionType = matchedOs ? matchedOs.connectionType : 'USB / Wireless HID';
        if (!matchedOs) {
            if (idLower.includes('bluetooth')) connectionType = 'Bluetooth';
            else if (idLower.includes('2.4g') || idLower.includes('receiver')) connectionType = '2.4GHz Wireless USB';
            else if (idLower.includes('usb')) connectionType = 'USB Wired';
        }

        const hasRumble = !!(pad.vibrationActuator || (pad.hapticActuators && pad.hapticActuators.length > 0));

        return {
            index: pad.index,
            slot: slotIdx + 1,
            id: pad.id,
            name: cleanName,
            brand: detectBrandFromName(pad.id),
            mapping: pad.mapping || 'custom',
            connectionType,
            mac: matchedOs ? matchedOs.mac : '',
            vpId: matchedOs ? matchedOs.vpId : '',
            battery: matchedOs ? matchedOs.battery : null,
            batteryStatus: matchedOs ? matchedOs.batteryStatus : '',
            axesCount: pad.axes ? pad.axes.length : 0,
            buttonsCount: pad.buttons ? pad.buttons.length : 0,
            hasRumble,
            activeInWebApi: pad.index < 100
        };
    }

    function getConnectedControllers() {
        const activePads = getAllActiveGamepads();
        const enriched = activePads.map((p, idx) => enrichGamepadInfo(p, idx));

        // Also surface OS-connected controllers that haven't woken Web Gamepad API yet (until a button is pressed)
        const osDevs = scanSystemControllers();
        osDevs.forEach(dev => {
            const alreadyListed = enriched.some(e =>
                (dev.vpId && dev.vpId !== '0000:0000' && e.vpId === dev.vpId) ||
                (e.name.toLowerCase().includes(dev.name.toLowerCase().slice(0, 8)))
            );
            if (!alreadyListed) {
                const isRemote = dev.deviceKind === 'remote';
                enriched.push({
                    index: -1,
                    slot: enriched.length + 1,
                    id: `${dev.name} (${dev.vpId})`,
                    name: dev.name,
                    deviceKind: isRemote ? 'remote' : 'gamepad',
                    brand: dev.brand,
                    mapping: isRemote ? 'HID TV Remote' : 'standby (press any button)',
                    connectionType: dev.connectionType,
                    mac: dev.mac,
                    vpId: dev.vpId,
                    battery: dev.battery,
                    batteryStatus: dev.batteryStatus,
                    axesCount: 0,
                    buttonsCount: 0,
                    hasRumble: false,
                    activeInWebApi: false
                });
            }
        });

        return enriched;
    }

    // Trigger haptic vibration on active gamepad(s)
    function triggerRumble(durationMs = 80, weakMagnitude = 0.5, strongMagnitude = 0.5, targetIndex = null) {
        if (!settings.vibration && targetIndex === null) return false;
        const scale = (settings.vibrationIntensity || 70) / 100;
        const pads = getNativeWebGamepads();
        let triggered = false;

        pads.forEach(pad => {
            if (targetIndex !== null && pad.index !== targetIndex) return;
            try {
                if (pad.vibrationActuator && typeof pad.vibrationActuator.playEffect === 'function') {
                    pad.vibrationActuator.playEffect('dual-rumble', {
                        startDelay: 0,
                        duration: durationMs,
                        weakMagnitude: Math.min(1, weakMagnitude * scale),
                        strongMagnitude: Math.min(1, strongMagnitude * scale)
                    }).catch(() => {});
                    triggered = true;
                } else if (pad.hapticActuators && pad.hapticActuators[0] && typeof pad.hapticActuators[0].pulse === 'function') {
                    pad.hapticActuators[0].pulse(Math.min(1, strongMagnitude * scale), durationMs);
                    triggered = true;
                }
            } catch (e) {}
        });
        return triggered;
    }

    // =========================================================================
    // BLUEZ BLUETOOTH CONTROLLER PAIRING & MANAGEMENT (Async Non-Blocking)
    // =========================================================================
    function execAsync(cmd, timeout = 8000) {
        return new Promise((resolve) => {
            if (!childProcess) {
                resolve({ ok: false, stdout: '', stderr: 'Node child_process unavailable' });
                return;
            }
            childProcess.exec(cmd, { timeout }, (error, stdout, stderr) => {
                resolve({
                    ok: !error,
                    stdout: (stdout || '').toString(),
                    stderr: (stderr || '').toString(),
                    error
                });
            });
        });
    }

    let btScanProcess = null;
    let btScanTimer = null;
    let btScanPollInterval = null;

    const bluetoothManager = {
        isScanning() {
            return !!btScanProcess;
        },

        async getAdapterStatus() {
            if (!childProcess) {
                return { available: false, powered: false, discovering: false, name: 'Unavailable', address: '' };
            }
            const res = await execAsync('bluetoothctl show 2>/dev/null');
            if (!res.stdout || res.stdout.includes('No default controller')) {
                return { available: false, powered: false, discovering: false, name: 'No Bluetooth Adapter Detected', address: '' };
            }
            const out = res.stdout;
            const addrMatch = out.match(/Controller\s+([0-9A-Fa-f:]{17})/);
            const nameMatch = out.match(/Alias:\s*(.+)/) || out.match(/Name:\s*(.+)/);
            const powered = /Powered:\s*yes/i.test(out);
            const discovering = /Discovering:\s*yes/i.test(out) || !!btScanProcess;
            return {
                available: true,
                powered,
                discovering,
                name: nameMatch ? nameMatch[1].trim() : 'System Bluetooth Adapter',
                address: addrMatch ? addrMatch[1].toUpperCase() : ''
            };
        },

        async setPower(turnOn) {
            if (!childProcess) return { ok: false, message: 'Bluetooth CLI unavailable' };
            if (turnOn) {
                await execAsync('rfkill unblock bluetooth 2>/dev/null');
            }
            const res = await execAsync(`bluetoothctl power ${turnOn ? 'on' : 'off'}`, 6000);
            const status = await this.getAdapterStatus();
            return { ok: status.powered === turnOn || res.ok, status, message: res.stdout.trim() || res.stderr.trim() };
        },

        async getDevices() {
            if (!childProcess) return [];
            const [allRes, pairedRes, connRes] = await Promise.all([
                execAsync('bluetoothctl devices 2>/dev/null'),
                execAsync('bluetoothctl devices Paired 2>/dev/null'),
                execAsync('bluetoothctl devices Connected 2>/dev/null')
            ]);

            const parseLines = (txt) => {
                const map = new Map();
                (txt || '').split('\n').forEach(line => {
                    const m = line.match(/Device\s+([0-9A-Fa-f:]{17})\s*(.*)/);
                    if (m) {
                        const mac = m[1].toUpperCase();
                        const name = (m[2] || '').trim();
                        map.set(mac, name);
                    }
                });
                return map;
            };

            const allMap = parseLines(allRes.stdout);
            let pairedSet = new Set(parseLines(pairedRes.stdout).keys());
            let connSet = new Set(parseLines(connRes.stdout).keys());

            // Fallback for older BlueZ < 5.65 if `devices Paired` returned empty error
            if (pairedSet.size === 0 && allMap.size > 0 && pairedRes.stderr) {
                const legacyPaired = await execAsync('bluetoothctl paired-devices 2>/dev/null');
                pairedSet = new Set(parseLines(legacyPaired.stdout).keys());
            }

            const macList = Array.from(allMap.keys());
            // Enrich up to 20 devices with `bluetoothctl info` in parallel
            const detailed = await Promise.all(macList.slice(0, 20).map(async (mac) => {
                const rawName = allMap.get(mac) || mac;
                // Filter out unnamed random BLE beacons (e.g. "5A-12-34-...") unless paired
                const isUnnamedMac = /^[0-9A-F]{2}([-:][0-9A-F]{2}){5}$/i.test(rawName);

                const infoRes = await execAsync(`bluetoothctl info ${mac} 2>/dev/null`, 3000);
                const info = infoRes.stdout || '';
                const iconMatch = info.match(/Icon:\s*(\S+)/i);
                const aliasMatch = info.match(/Alias:\s*(.+)/i);
                const battMatch = info.match(/Battery Percentage:.*\((\d+)\)/i);
                const paired = pairedSet.has(mac) || /Paired:\s*yes/i.test(info);
                const connected = connSet.has(mac) || /Connected:\s*yes/i.test(info);
                const trusted = /Trusted:\s*yes/i.test(info);
                const icon = iconMatch ? iconMatch[1].trim() : '';
                const displayName = (aliasMatch ? aliasMatch[1].trim() : rawName) || mac;

                if (isUnnamedMac && !paired && !connected && !icon) {
                    return null;
                }

                const isController = isLikelyControllerName(displayName, icon);

                return {
                    mac,
                    name: displayName,
                    icon,
                    paired,
                    connected,
                    trusted,
                    isController,
                    brand: detectBrandFromName(displayName),
                    battery: battMatch ? parseInt(battMatch[1], 10) : null
                };
            }));

            return detailed
                .filter(Boolean)
                .sort((a, b) => {
                    if (a.connected !== b.connected) return a.connected ? -1 : 1;
                    if (a.paired !== b.paired) return a.paired ? -1 : 1;
                    if (a.isController !== b.isController) return a.isController ? -1 : 1;
                    return a.name.localeCompare(b.name);
                });
        },

        async startScan(durationMs = 14000, onUpdate = null) {
            if (!childProcess) return { ok: false, message: 'Bluetooth CLI unavailable' };
            this.stopScan();

            await this.setPower(true);

            try {
                btScanProcess = childProcess.spawn('bluetoothctl', [], { stdio: ['pipe', 'ignore', 'ignore'] });
                btScanProcess.stdin.write('agent on\ndefault-agent\nscan on\n');
            } catch (e) {
                btScanProcess = null;
                return { ok: false, message: e.message };
            }

            emitEvent('bt-scan-state', { scanning: true });

            if (onUpdate) {
                this.getDevices().then(devs => onUpdate(devs, true));
                btScanPollInterval = setInterval(async () => {
                    const devs = await this.getDevices();
                    onUpdate(devs, !!btScanProcess);
                }, 2200);
            }

            btScanTimer = setTimeout(() => {
                this.stopScan();
                if (onUpdate) {
                    this.getDevices().then(devs => onUpdate(devs, false));
                }
            }, durationMs);

            return { ok: true };
        },

        stopScan() {
            if (btScanTimer) {
                clearTimeout(btScanTimer);
                btScanTimer = null;
            }
            if (btScanPollInterval) {
                clearInterval(btScanPollInterval);
                btScanPollInterval = null;
            }
            if (btScanProcess) {
                try {
                    btScanProcess.stdin.write('scan off\nquit\n');
                    btScanProcess.kill();
                } catch (e) {}
                btScanProcess = null;
                emitEvent('bt-scan-state', { scanning: false });
            }
        },

        async pairAndConnect(mac) {
            if (!mac || !/^[0-9A-Fa-f:]{17}$/.test(mac)) {
                return { ok: false, message: 'Invalid Bluetooth MAC address' };
            }
            await execAsync(`bluetoothctl trust ${mac} 2>/dev/null`, 5000);
            await execAsync(`bluetoothctl --timeout 15 pair ${mac} 2>/dev/null`, 16000);
            const connRes = await execAsync(`bluetoothctl --timeout 12 connect ${mac} 2>/dev/null`, 14000);
            const infoRes = await execAsync(`bluetoothctl info ${mac} 2>/dev/null`, 4000);
            const connected = /Connected:\s*yes/i.test(infoRes.stdout);
            const paired = /Paired:\s*yes/i.test(infoRes.stdout);
            scanSystemControllers(true);
            return {
                ok: connected || paired,
                connected,
                paired,
                message: connected ? 'Connected successfully' : (connRes.stdout.trim() || connRes.stderr.trim() || 'Connection attempt finished')
            };
        },

        async disconnect(mac) {
            if (!mac || !/^[0-9A-Fa-f:]{17}$/.test(mac)) return { ok: false };
            const res = await execAsync(`bluetoothctl disconnect ${mac} 2>/dev/null`, 8000);
            scanSystemControllers(true);
            return { ok: res.ok, message: res.stdout.trim() };
        },

        async remove(mac) {
            if (!mac || !/^[0-9A-Fa-f:]{17}$/.test(mac)) return { ok: false };
            const res = await execAsync(`bluetoothctl remove ${mac} 2>/dev/null`, 8000);
            scanSystemControllers(true);
            return { ok: res.ok, message: res.stdout.trim() };
        }
    };

    // =========================================================================
    // UI INJECTION: FOCUS STYLES, VIRTUAL CURSOR, HUD HINTS, TOAST, OSK & SELECT
    // =========================================================================
    let uiInjected = false;
    let cursorEl = null;
    let hudEl = null;
    let toastContainer = null;
    let selectOverlayEl = null;
    let oskOverlayEl = null;

    function injectControllerUI() {
        if (uiInjected || !document.body) return;
        uiInjected = true;

        const style = document.createElement('style');
        style.id = 'gp-controller-styles';
        style.textContent = `
            /* Controller Focus Ring */
            body.gp-nav-active .gp-focused {
                outline: 2px solid #ffffff !important;
                outline-offset: 2px !important;
                box-shadow: 0 0 0 4px rgba(255, 255, 255, 0.16), 0 8px 24px rgba(0, 0, 0, 0.75) !important;
                z-index: 50 !important;
            }
            body.gp-nav-active .app-wrapper.gp-focused {
                outline: none !important;
                box-shadow: none !important;
                transform: translateY(-12px) scale(1.05) !important;
            }
            body.gp-nav-active .app-wrapper.gp-focused .card {
                border: 2.5px solid #ffffff !important;
                background: rgba(255, 255, 255, 0.08) !important;
                box-shadow: 0 12px 32px rgba(0, 0, 0, 0.85), 0 0 24px rgba(255, 255, 255, 0.25) !important;
            }
            body.gp-nav-active .app-wrapper.gp-focused .card .glow {
                opacity: 0.65 !important;
            }
            body.gp-nav-active .app-wrapper.gp-focused .card-label {
                color: #ffffff !important;
            }

            /* Virtual Air-Mouse Cursor */
            #gp-virtual-cursor {
                position: fixed;
                top: 0;
                left: 0;
                width: 24px;
                height: 24px;
                margin-left: -12px;
                margin-top: -12px;
                border-radius: 50%;
                border: 2px solid #ffffff;
                background: rgba(0, 0, 0, 0.55);
                box-shadow: 0 0 0 1.5px rgba(0, 0, 0, 0.9), 0 4px 14px rgba(0, 0, 0, 0.65);
                pointer-events: none;
                z-index: 2147483646;
                display: none;
                align-items: center;
                justify-content: center;
                transition: transform 0.08s ease, background-color 0.1s ease;
            }
            #gp-virtual-cursor::after {
                content: '';
                width: 5px;
                height: 5px;
                border-radius: 50%;
                background: #ffffff;
            }
            #gp-virtual-cursor.clicking {
                transform: scale(0.78);
                background: rgba(255, 255, 255, 0.55);
            }

            /* Controller Toast Notifications */
            #gp-toast-container {
                position: fixed;
                top: 24px;
                right: 24px;
                z-index: 2147483645;
                display: flex;
                flex-direction: column;
                gap: 10px;
                pointer-events: none;
            }
            .gp-toast {
                background: rgba(10, 10, 12, 0.94);
                border: 1px solid rgba(255, 255, 255, 0.14);
                backdrop-filter: blur(16px);
                -webkit-backdrop-filter: blur(16px);
                color: #fff;
                padding: 12px 16px;
                border-radius: 12px;
                box-shadow: 0 12px 32px rgba(0, 0, 0, 0.8);
                display: flex;
                align-items: center;
                gap: 12px;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                animation: gpToastIn 0.22s cubic-bezier(0.2, 0.8, 0.2, 1);
            }
            @keyframes gpToastIn {
                from { opacity: 0; transform: translateX(24px); }
                to { opacity: 1; transform: translateX(0); }
            }
            .gp-toast-icon {
                width: 32px;
                height: 32px;
                border-radius: 8px;
                background: rgba(255, 255, 255, 0.08);
                color: #ffffff;
                display: flex;
                align-items: center;
                justify-content: center;
                flex-shrink: 0;
            }
            .gp-toast-title { font-size: 0.9rem; font-weight: 600; color: #fff; letter-spacing: -0.01em; }
            .gp-toast-sub { font-size: 0.78rem; color: #8e8e93; margin-top: 2px; }

            /* Bottom-Right Controller Button Legend HUD */
            #gp-hud-bar {
                position: fixed;
                bottom: 18px;
                right: 24px;
                z-index: 2147483640;
                background: rgba(8, 8, 10, 0.88);
                border: 1px solid rgba(255, 255, 255, 0.1);
                backdrop-filter: blur(16px);
                -webkit-backdrop-filter: blur(16px);
                padding: 7px 14px;
                border-radius: 999px;
                display: none;
                align-items: center;
                gap: 14px;
                pointer-events: none;
                box-shadow: 0 8px 24px rgba(0, 0, 0, 0.7);
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                font-size: 0.78rem;
                color: #a1a1aa;
            }
            .gp-hud-item {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                white-space: nowrap;
            }
            .gp-key-pill {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                min-width: 20px;
                height: 20px;
                padding: 0 6px;
                border-radius: 6px;
                background: rgba(255, 255, 255, 0.1);
                border: 1px solid rgba(255, 255, 255, 0.2);
                color: #ffffff;
                font-weight: 600;
                font-size: 0.72rem;
                line-height: 1;
            }

            /* Controller Select Option Picker & Themed Dialog Modals */
            :root { color-scheme: dark; }
            #gp-select-overlay, #gp-osk-overlay, #gp-dialog-overlay {
                position: fixed;
                inset: 0;
                background: rgba(0, 0, 0, 0.84);
                backdrop-filter: blur(16px);
                -webkit-backdrop-filter: blur(16px);
                z-index: 2147483645;
                display: none;
                align-items: center;
                justify-content: center;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            }
            .gp-picker-box, .gp-dialog-box {
                background: #0a0a0c;
                border: 1px solid rgba(255, 255, 255, 0.12);
                border-radius: 16px;
                width: 90%;
                max-width: 460px;
                max-height: 74vh;
                display: flex;
                flex-direction: column;
                overflow: hidden;
                box-shadow: 0 24px 64px rgba(0, 0, 0, 0.95);
            }
            .gp-dialog-box {
                max-width: 440px;
                padding: 24px 26px;
                gap: 14px;
            }
            .gp-dialog-title {
                margin: 0;
                font-size: 1.15rem;
                font-weight: 600;
                color: #ffffff;
                letter-spacing: -0.02em;
            }
            .gp-dialog-msg {
                margin: 0;
                font-size: 0.92rem;
                line-height: 1.5;
                color: #a1a1aa;
                white-space: pre-line;
            }
            .gp-dialog-actions {
                display: flex;
                justify-content: flex-end;
                gap: 10px;
                margin-top: 8px;
            }
            .gp-dialog-btn {
                background: rgba(255, 255, 255, 0.06);
                border: 1px solid rgba(255, 255, 255, 0.1);
                color: #e4e4e7;
                padding: 9px 18px;
                border-radius: 10px;
                font-size: 0.9rem;
                font-weight: 500;
                cursor: pointer;
                transition: background 0.15s ease, border-color 0.15s ease;
            }
            .gp-dialog-btn:hover {
                background: rgba(255, 255, 255, 0.12);
                border-color: rgba(255, 255, 255, 0.2);
                color: #ffffff;
            }
            .gp-dialog-btn.primary {
                background: #ffffff;
                border-color: #ffffff;
                color: #000000;
                font-weight: 600;
            }
            .gp-dialog-btn.primary:hover {
                background: #e4e4e7;
                border-color: #e4e4e7;
                color: #000000;
            }
            .gp-dialog-btn.danger {
                background: #ef4444;
                border-color: #ef4444;
                color: #ffffff;
                font-weight: 600;
            }
            .gp-dialog-btn.danger:hover {
                background: #dc2626;
            }
            .gp-picker-header {
                padding: 16px 20px;
                border-bottom: 1px solid rgba(255, 255, 255, 0.08);
                font-size: 1rem;
                font-weight: 600;
                color: #ffffff;
                display: flex;
                justify-content: space-between;
                align-items: center;
                letter-spacing: -0.01em;
            }
            .gp-picker-list {
                padding: 10px;
                overflow-y: auto;
                display: flex;
                flex-direction: column;
                gap: 4px;
            }
            .gp-picker-opt {
                background: transparent;
                border: 1px solid transparent;
                color: #d4d4d8;
                padding: 11px 14px;
                border-radius: 10px;
                font-size: 0.92rem;
                text-align: left;
                cursor: pointer;
                display: flex;
                justify-content: space-between;
                align-items: center;
                transition: background 0.14s ease, color 0.14s ease;
            }
            .gp-picker-opt:hover {
                background: rgba(255, 255, 255, 0.07);
                color: #ffffff;
            }
            .gp-picker-opt.selected {
                background: rgba(255, 255, 255, 0.11);
                border-color: rgba(255, 255, 255, 0.16);
                color: #ffffff;
                font-weight: 600;
            }

            /* On-Screen Keyboard (OSK) */
            #gp-osk-overlay {
                align-items: flex-end;
                padding-bottom: 32px;
            }
            .gp-osk-box {
                background: #0a0a0c;
                border: 1px solid rgba(255, 255, 255, 0.12);
                border-radius: 18px;
                padding: 18px 20px;
                width: 92%;
                max-width: 820px;
                box-shadow: 0 24px 64px rgba(0, 0, 0, 0.95);
                display: flex;
                flex-direction: column;
                gap: 10px;
            }
            .gp-osk-preview {
                display: flex;
                gap: 12px;
                align-items: center;
            }
            .gp-osk-input-mirror {
                flex: 1;
                background: #000000;
                border: 1px solid rgba(255, 255, 255, 0.12);
                color: #fff;
                padding: 11px 14px;
                border-radius: 10px;
                font-size: 1.05rem;
                min-height: 24px;
            }
            .gp-osk-row {
                display: flex;
                gap: 6px;
                justify-content: center;
            }
            .gp-osk-key {
                flex: 1;
                min-width: 42px;
                height: 44px;
                background: #141418;
                border: 1px solid rgba(255, 255, 255, 0.08);
                color: #f4f4f5;
                border-radius: 9px;
                font-size: 0.95rem;
                font-weight: 500;
                cursor: pointer;
                display: flex;
                align-items: center;
                justify-content: center;
            }
            .gp-osk-key:hover { background: #1f1f25; }
            .gp-osk-key.wide { flex: 2.2; }
            .gp-osk-key.space { flex: 4.5; }
            .gp-osk-key.done { background: #ffffff; color: #000000; font-weight: 600; border-color: #ffffff; }

            /* Unified TV Volume Bar OSD */
            #gp-volume-osd {
                position: fixed;
                top: 28px;
                left: 50%;
                transform: translate(-50%, -14px) scale(0.97);
                width: min(440px, 86vw);
                padding: 16px 20px 14px 20px;
                border-radius: 16px;
                background: rgba(10, 10, 14, 0.92);
                backdrop-filter: blur(20px);
                -webkit-backdrop-filter: blur(20px);
                border: 1px solid rgba(255, 255, 255, 0.16);
                box-shadow: 0 20px 50px rgba(0, 0, 0, 0.78);
                color: #f4f4f5;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                z-index: 999999;
                pointer-events: none;
                opacity: 0;
                transition: opacity 0.18s ease, transform 0.2s cubic-bezier(0.22, 1, 0.36, 1);
            }
            #gp-volume-osd.visible {
                opacity: 1;
                transform: translate(-50%, 0) scale(1);
            }
            .gp-vol-top {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
                margin-bottom: 10px;
            }
            .gp-vol-label-wrap {
                display: flex;
                align-items: center;
                gap: 10px;
                font-size: 0.96rem;
                font-weight: 700;
                letter-spacing: 0.01em;
            }
            .gp-vol-icon {
                width: 22px;
                height: 22px;
                display: flex;
                align-items: center;
                justify-content: center;
                color: #ffffff;
            }
            #gp-volume-osd.muted .gp-vol-icon {
                color: #ff4757;
            }
            .gp-vol-pct {
                font-size: 1.05rem;
                font-weight: 800;
                font-variant-numeric: tabular-nums;
                color: #ffffff;
            }
            #gp-volume-osd.muted .gp-vol-pct {
                color: #ff6b81;
            }
            .gp-vol-track {
                width: 100%;
                height: 8px;
                border-radius: 999px;
                background: rgba(255, 255, 255, 0.14);
                overflow: hidden;
                margin-bottom: 10px;
            }
            .gp-vol-fill {
                height: 100%;
                width: 0%;
                border-radius: 999px;
                background: linear-gradient(90deg, #e4e4e7 0%, #ffffff 100%);
                box-shadow: 0 0 12px rgba(255, 255, 255, 0.45);
                transition: width 0.12s ease-out, background 0.15s ease;
            }
            #gp-volume-osd.muted .gp-vol-fill {
                background: linear-gradient(90deg, #ff4757 0%, #ff6b81 100%);
                box-shadow: none;
            }
            .gp-vol-tip {
                font-size: 0.78rem;
                color: #a1a1aa;
                text-align: center;
                line-height: 1.35;
                transition: color 0.15s ease;
            }
            #gp-volume-osd.high-vol .gp-vol-tip {
                color: #fde68a;
            }
        `;
        document.head.appendChild(style);

        cursorEl = document.createElement('div');
        cursorEl.id = 'gp-virtual-cursor';
        document.body.appendChild(cursorEl);

        toastContainer = document.createElement('div');
        toastContainer.id = 'gp-toast-container';
        document.body.appendChild(toastContainer);

        hudEl = document.createElement('div');
        hudEl.id = 'gp-hud-bar';
        document.body.appendChild(hudEl);

        selectOverlayEl = document.createElement('div');
        selectOverlayEl.id = 'gp-select-overlay';
        selectOverlayEl.addEventListener('click', (e) => {
            if (e.target === selectOverlayEl) closeSelectPicker();
        });
        document.body.appendChild(selectOverlayEl);

        oskOverlayEl = document.createElement('div');
        oskOverlayEl.id = 'gp-osk-overlay';
        oskOverlayEl.addEventListener('click', (e) => {
            if (e.target === oskOverlayEl) closeOsk(true);
        });
        document.body.appendChild(oskOverlayEl);

        // Hide controller focus ring when user interacts via physical mouse/touch
        window.addEventListener('mousedown', (e) => {
            if (e.isTrusted && navActive && !cursorVisible) {
                setNavActive(false);
            }
        }, { passive: true });
    }

    function showToast(title, subtitle) {
        if (!document.body) return;
        injectControllerUI();
        const el = document.createElement('div');
        el.className = 'gp-toast';
        el.innerHTML = `
            <div class="gp-toast-icon">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                    <rect x="2" y="6" width="20" height="12" rx="5"></rect>
                    <path d="M6 12h4M8 10v4M15 11h.01M18 13h.01"></path>
                </svg>
            </div>
            <div>
                <div class="gp-toast-title">${escapeHtml(title)}</div>
                <div class="gp-toast-sub">${escapeHtml(subtitle)}</div>
            </div>
        `;
        toastContainer.appendChild(el);
        setTimeout(() => {
            el.style.opacity = '0';
            el.style.transition = 'opacity 0.3s ease';
            setTimeout(() => el.remove(), 320);
        }, 3400);
    }

    function escapeHtml(s) {
        return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function getActiveGlyphs() {
        let prof = settings.profile;
        if (prof === 'auto') {
            const pads = getAllActiveGamepads();
            prof = pads.length > 0 ? detectBrandFromName(pads[0].id) : 'xbox';
        }
        const base = Object.assign({}, GLYPH_PROFILES[prof] || GLYPH_PROFILES.xbox);
        const swap = isConfirmSwapped();
        if (prof !== 'switch' && swap) {
            const tmp = base.confirm;
            base.confirm = base.back;
            base.back = tmp;
        } else if (prof === 'switch' && !swap) {
            // Standard layout forced on Switch controller: South (B) = Confirm, East (A) = Back
            base.confirm = 'B';
            base.back = 'A';
        }
        return base;
    }

    function isConfirmSwapped() {
        if (settings.confirmLayout === 'nintendo') return true;
        if (settings.confirmLayout === 'standard') return false;
        // 'auto': swap South/East when a Nintendo Switch controller is primary
        const pads = getAllActiveGamepads();
        if (pads.length > 0 && detectBrandFromName(pads[0].id) === 'switch') {
            return true;
        }
        return false;
    }

    const isViewerPage = () => !!document.getElementById('viewer-frame');
    const isTvWebview = () => {
        if (!isViewerPage()) return false;
        try {
            const params = new URLSearchParams(window.location.search);
            if (params.get('ua') === 'tv') return true;
            const target = (params.get('url') || '').toLowerCase();
            if (target.includes('youtube.com/tv')) return true;
            const viewer = document.getElementById('viewer-frame');
            const cur = viewer && typeof viewer.getURL === 'function' ? (viewer.getURL() || '').toLowerCase() : '';
            return cur.includes('youtube.com/tv');
        } catch (e) {
            return false;
        }
    };

    function updateHudVisibility() {
        if (!hudEl) return;
        if (!settings.enabled || !settings.showHud || !navActive) {
            hudEl.style.display = 'none';
            return;
        }
        const g = getActiveGlyphs();
        const page = window.location.pathname;
        let extra = '';
        if (isTvWebview()) {
            extra = `
                <span class="gp-hud-item"><span class="gp-key-pill">${g.actionX}</span> Play/Pause</span>
                <span class="gp-hud-item"><span class="gp-key-pill">${g.actionY}</span> Keyboard</span>
                <span class="gp-hud-item"><span class="gp-key-pill">${g.start}</span> Menu</span>
            `;
        } else if (isViewerPage()) {
            extra = `
                <span class="gp-hud-item"><span class="gp-key-pill">${g.actionY}</span> Keyboard</span>
                <span class="gp-hud-item"><span class="gp-key-pill">R-Stick</span> Cursor</span>
                <span class="gp-hud-item"><span class="gp-key-pill">${g.start}</span> Flyout Menu</span>
            `;
        } else if (page.endsWith('settings.html') || page.endsWith('stats.html')) {
            extra = `<span class="gp-hud-item"><span class="gp-key-pill">${g.lb}/${g.rb}</span> Switch Tab</span>`;
        } else if (page.endsWith('index.html') || page === '/' || page === '') {
            if (!isGuestActive()) {
                extra = `<span class="gp-hud-item"><span class="gp-key-pill">${g.actionX}</span> Customize</span>`;
            }
        }
        hudEl.innerHTML = `
            <span class="gp-hud-item"><span class="gp-key-pill">${g.confirm}</span> Select</span>
            <span class="gp-hud-item"><span class="gp-key-pill">${g.back}</span> Back</span>
            ${extra}
        `;
        hudEl.style.display = 'flex';
    }

    // =========================================================================
    // CONTROLLER-FRIENDLY <select> PICKER & ON-SCREEN KEYBOARD (OSK)
    // =========================================================================
    let activeSelectTarget = null;
    let activeOskInput = null;
    let oskCaps = false;
    let oskBuffer = '';

    function isGuestActive() {
        return Boolean(window.ProfileStore && typeof window.ProfileStore.isGuestProfile === 'function' && window.ProfileStore.isGuestProfile());
    }

    let dialogOverlayEl = null;
    let activeDialogResolve = null;

    function ensureDialogOverlay() {
        injectControllerUI();
        if (!dialogOverlayEl) {
            dialogOverlayEl = document.createElement('div');
            dialogOverlayEl.id = 'gp-dialog-overlay';
            dialogOverlayEl.addEventListener('click', (e) => {
                if (e.target === dialogOverlayEl) closeThemedDialog(false);
            });
            document.body.appendChild(dialogOverlayEl);
        }
        return dialogOverlayEl;
    }

    function closeThemedDialog(result = false) {
        if (!dialogOverlayEl || dialogOverlayEl.style.display === 'none') return false;
        dialogOverlayEl.style.display = 'none';
        const res = activeDialogResolve;
        activeDialogResolve = null;
        if (typeof res === 'function') res(result);
        return true;
    }

    function showThemedConfirm(opts) {
        const cfg = typeof opts === 'string' ? { message: opts } : (opts || {});
        const overlay = ensureDialogOverlay();
        const title = cfg.title || 'Confirm';
        const message = cfg.message || '';
        const confirmText = cfg.confirmText || 'Confirm';
        const cancelText = cfg.cancelText || 'Cancel';
        const confirmCls = cfg.danger ? 'danger' : 'primary';

        return new Promise((resolve) => {
            activeDialogResolve = resolve;
            overlay.innerHTML = `
                <div class="gp-dialog-box" onclick="event.stopPropagation()">
                    <h3 class="gp-dialog-title">${escapeHtml(title)}</h3>
                    <p class="gp-dialog-msg">${escapeHtml(message)}</p>
                    <div class="gp-dialog-actions">
                        <button class="gp-dialog-btn" id="gp-dialog-cancel">${escapeHtml(cancelText)}</button>
                        <button class="gp-dialog-btn ${confirmCls}" id="gp-dialog-ok">${escapeHtml(confirmText)}</button>
                    </div>
                </div>
            `;
            overlay.style.display = 'flex';
            const cancelBtn = overlay.querySelector('#gp-dialog-cancel');
            const okBtn = overlay.querySelector('#gp-dialog-ok');
            cancelBtn.onclick = () => closeThemedDialog(false);
            okBtn.onclick = () => closeThemedDialog(true);
            if (navActive) setFocus(okBtn, false);
            else okBtn.focus();
        });
    }

    function showThemedAlert(opts) {
        const cfg = typeof opts === 'string' ? { message: opts } : (opts || {});
        const overlay = ensureDialogOverlay();
        const title = cfg.title || 'Notice';
        const message = cfg.message || '';
        const okText = cfg.okText || 'OK';

        return new Promise((resolve) => {
            activeDialogResolve = () => resolve();
            overlay.innerHTML = `
                <div class="gp-dialog-box" onclick="event.stopPropagation()">
                    <h3 class="gp-dialog-title">${escapeHtml(title)}</h3>
                    <p class="gp-dialog-msg">${escapeHtml(message)}</p>
                    <div class="gp-dialog-actions">
                        <button class="gp-dialog-btn primary" id="gp-dialog-ok">${escapeHtml(okText)}</button>
                    </div>
                </div>
            `;
            overlay.style.display = 'flex';
            const okBtn = overlay.querySelector('#gp-dialog-ok');
            okBtn.onclick = () => closeThemedDialog(true);
            if (navActive) setFocus(okBtn, false);
            else okBtn.focus();
        });
    }

    window.showThemedConfirm = showThemedConfirm;
    window.showThemedAlert = showThemedAlert;

    function openSelectPicker(selectEl) {
        injectControllerUI();
        activeSelectTarget = selectEl;
        const options = Array.from(selectEl.options);
        const label = selectEl.getAttribute('aria-label') || 'Select Option';

        selectOverlayEl.innerHTML = `
            <div class="gp-picker-box" onclick="event.stopPropagation()">
                <div class="gp-picker-header">
                    <span>${escapeHtml(label)}</span>
                    <button class="gp-picker-opt" style="padding: 6px 12px; font-size: 0.85rem;" id="gp-picker-close">Close</button>
                </div>
                <div class="gp-picker-list">
                    ${options.map((opt, idx) => `
                        <button class="gp-picker-opt ${opt.selected ? 'selected' : ''}" data-opt-idx="${idx}">
                            <span>${escapeHtml(opt.text)}</span>
                            ${opt.selected ? '<span>&#10003;</span>' : ''}
                        </button>
                    `).join('')}
                </div>
            </div>
        `;
        selectOverlayEl.style.display = 'flex';

        selectOverlayEl.querySelector('#gp-picker-close').onclick = () => closeSelectPicker();
        selectOverlayEl.querySelectorAll('[data-opt-idx]').forEach(btn => {
            btn.onclick = () => {
                const idx = parseInt(btn.getAttribute('data-opt-idx'), 10);
                selectEl.selectedIndex = idx;
                selectEl.dispatchEvent(new Event('input', { bubbles: true }));
                selectEl.dispatchEvent(new Event('change', { bubbles: true }));
                closeSelectPicker();
            };
        });

        const selectedBtn = selectOverlayEl.querySelector('.gp-picker-opt.selected') || selectOverlayEl.querySelector('[data-opt-idx]');
        if (selectedBtn) setFocus(selectedBtn);
    }

    function closeSelectPicker() {
        if (!selectOverlayEl || selectOverlayEl.style.display === 'none') return false;
        selectOverlayEl.style.display = 'none';
        const prev = activeSelectTarget;
        activeSelectTarget = null;
        if (prev) setFocus(prev);
        return true;
    }

    function openOsk(inputEl) {
        injectControllerUI();
        activeOskInput = inputEl;
        oskBuffer = String((inputEl && inputEl.value) || '');
        oskCaps = false;
        renderOsk();
        oskOverlayEl.style.display = 'flex';
        const firstKey = oskOverlayEl.querySelector('.gp-osk-key');
        if (firstKey) setFocus(firstKey);
    }

    function renderOsk() {
        if (!activeOskInput) return;
        const inputType = String(activeOskInput.type || 'text').toLowerCase();
        const inputMode = String(
            (typeof activeOskInput.getAttribute === 'function' ? activeOskInput.getAttribute('inputmode') : activeOskInput.inputMode) || ''
        ).toLowerCase();
        const isDate = inputType === 'date';
        const isTime = inputType === 'time';
        const isNumeric = !isDate && !isTime && (inputType === 'number' || inputMode === 'numeric');
        const isBufferedType = isDate || isTime;
        const isUrl = inputType === 'url' || (activeOskInput.placeholder || '').includes('http');
        const rows = isDate
            ? [
                ['1', '2', '3', '4', '5'],
                ['6', '7', '8', '9', '0'],
                ['-', 'BKSP', 'CLEAR', 'DONE']
            ]
            : (isTime
                ? [
                    ['1', '2', '3', '4', '5'],
                    ['6', '7', '8', '9', '0'],
                    [':', 'BKSP', 'CLEAR', 'DONE']
                ]
                : (isNumeric
                    ? [
                        ['1', '2', '3'],
                        ['4', '5', '6'],
                        ['7', '8', '9'],
                        ['CLEAR', '0', 'BKSP'],
                        ['DONE']
                    ]
                    : [
                        ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '_'],
                        ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p', '/', ':'],
                        ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', '.', '@', '?'],
                        ['CAPS', 'z', 'x', 'c', 'v', 'b', 'n', 'm', ',', 'BKSP'],
                        isUrl
                            ? ['https://', '.com', 'SPACE', 'CLEAR', 'DONE']
                            : ['SPACE', 'CLEAR', 'DONE']
                    ]));

        const curVal = isBufferedType ? oskBuffer : activeOskInput.value;
        const placeholderText = isDate
            ? 'YYYY-MM-DD'
            : (isTime ? 'HH:MM (24-hour)' : (activeOskInput.placeholder || 'Type with controller...'));
        const displayVal = inputType === 'password'
            ? '•'.repeat(curVal.length)
            : curVal;

        function switchOskToPhysicalKeyboard() {
            const target = activeOskInput;
            if (!target || target.__webviewTarget) return false;
            closeOsk(true);
            setNavActive(false);
            try {
                target.focus();
                if (typeof target.setSelectionRange === 'function') {
                    const t = String(target.type || 'text').toLowerCase();
                    if (!['number', 'date', 'time', 'email'].includes(t)) {
                        const len = String(target.value || '').length;
                        target.setSelectionRange(len, len);
                    }
                }
            } catch (e) {}
            return true;
        }

        oskOverlayEl.innerHTML = `
            <div class="gp-osk-box" onclick="event.stopPropagation()">
                <div class="gp-osk-preview" style="display:flex; align-items:center; gap:10px;">
                    <div class="gp-osk-input-mirror" id="gp-osk-mirror" style="flex:1; cursor:text;" title="Click to type with physical keyboard">${escapeHtml(displayVal) || `<span style="color:#666">${escapeHtml(placeholderText)}</span>`}</div>
                    ${!activeOskInput.__webviewTarget ? `<button type="button" class="gp-osk-key" id="gp-osk-physical-btn" style="flex:0 0 auto; padding:0 14px; font-size:0.82rem; color:#a1a1aa;" title="Switch to direct physical keyboard typing">⌨ Type with Keyboard</button>` : ''}
                </div>
                ${rows.map(row => `
                    <div class="gp-osk-row">
                        ${row.map(key => {
                            let label = key;
                            let cls = 'gp-osk-key';
                            if (key === 'CAPS') { label = oskCaps ? '⇧ CAPS ON' : '⇧ Shift'; cls += ' wide'; }
                            else if (key === 'BKSP') { label = '⌫ Delete'; cls += ' wide'; }
                            else if (key === 'SPACE') { label = 'Space'; cls += ' space'; }
                            else if (key === 'CLEAR') { label = 'Clear'; cls += ' wide'; }
                            else if (key === 'DONE') { label = 'Done ✓'; cls += ' wide done'; }
                            else if (key.length > 1) { cls += ' wide'; }
                            else if (oskCaps) { label = key.toUpperCase(); }
                            return `<button type="button" class="${cls}" data-osk-key="${escapeHtml(key)}">${escapeHtml(label)}</button>`;
                        }).join('')}
                    </div>
                `).join('')}
            </div>
        `;

        const mirrorEl = oskOverlayEl.querySelector('#gp-osk-mirror');
        if (mirrorEl && activeOskInput && !activeOskInput.__webviewTarget) {
            mirrorEl.onclick = () => switchOskToPhysicalKeyboard();
        }
        const physBtn = oskOverlayEl.querySelector('#gp-osk-physical-btn');
        if (physBtn) {
            physBtn.onclick = () => switchOskToPhysicalKeyboard();
        }

        oskOverlayEl.querySelectorAll('[data-osk-key]').forEach(btn => {
            btn.onclick = () => {
                const k = btn.getAttribute('data-osk-key');
                if (k === 'DONE') {
                    closeOsk(true);
                    return;
                }
                if (k === 'CAPS') {
                    oskCaps = !oskCaps;
                    renderOsk();
                    const capsBtn = oskOverlayEl.querySelector('[data-osk-key="CAPS"]');
                    if (capsBtn) setFocus(capsBtn);
                    return;
                }
                if (isBufferedType) {
                    if (k === 'BKSP') {
                        oskBuffer = oskBuffer.slice(0, -1);
                    } else if (k === 'CLEAR') {
                        oskBuffer = '';
                    } else if (k.length === 1) {
                        const maxLen = isDate ? 10 : 5;
                        if (oskBuffer.length < maxLen) oskBuffer += k;
                    }
                } else {
                    const maxLenAttr = (typeof activeOskInput.getAttribute === 'function')
                        ? parseInt(activeOskInput.getAttribute('maxlength') || '', 10)
                        : NaN;
                    if (k === 'BKSP') {
                        activeOskInput.value = activeOskInput.value.slice(0, -1);
                    } else if (k === 'CLEAR') {
                        activeOskInput.value = '';
                    } else if (k === 'SPACE') {
                        if (isNaN(maxLenAttr) || activeOskInput.value.length < maxLenAttr) {
                            activeOskInput.value += ' ';
                        }
                    } else if (k.length === 1) {
                        if (isNaN(maxLenAttr) || activeOskInput.value.length < maxLenAttr) {
                            activeOskInput.value += oskCaps ? k.toUpperCase() : k;
                        }
                    } else {
                        activeOskInput.value += k;
                    }
                    oskBuffer = activeOskInput.value;
                    if (!activeOskInput.__webviewTarget && typeof activeOskInput.dispatchEvent === 'function') {
                        activeOskInput.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                }
                const mirror = oskOverlayEl.querySelector('#gp-osk-mirror');
                if (mirror) {
                    const nextVal = isBufferedType ? oskBuffer : activeOskInput.value;
                    const v = inputType === 'password' ? '•'.repeat(nextVal.length) : nextVal;
                    mirror.innerHTML = escapeHtml(v) || `<span style="color:#666">${escapeHtml(placeholderText)}</span>`;
                }
            };
        });
    }

    function closeOsk(commit = true) {
        if (!oskOverlayEl || oskOverlayEl.style.display === 'none') return false;
        oskOverlayEl.style.display = 'none';
        const target = activeOskInput;
        const committedBuffer = oskBuffer;
        activeOskInput = null;
        oskBuffer = '';
        if (target && target.__webviewTarget) {
            const viewer = document.getElementById('viewer-frame');
            if (viewer) {
                try { viewer.focus(); } catch (e) {}
            }
            if (commit && target.value) {
                sendWebviewText(target.value);
            }
            return true;
        }
        if (target && commit) {
            const inputType = String(target.type || 'text').toLowerCase();
            if (inputType === 'time') {
                const m = committedBuffer.trim().match(/^(\d{1,2}):(\d{2})$/);
                if (m) {
                    const hh = Math.min(23, Math.max(0, parseInt(m[1], 10)));
                    const mm = Math.min(59, Math.max(0, parseInt(m[2], 10)));
                    target.value = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
                }
                target.dispatchEvent(new Event('input', { bubbles: true }));
            } else if (inputType === 'date') {
                if (/^\d{4}-\d{2}-\d{2}$/.test(committedBuffer.trim())) {
                    target.value = committedBuffer.trim();
                }
                target.dispatchEvent(new Event('input', { bubbles: true }));
            }
            target.dispatchEvent(new Event('change', { bubbles: true }));
            target.dispatchEvent(new Event('blur', { bubbles: true }));
            // Trigger Enter on single-line action inputs (like lists.html add item/list) if desired via button next to it
            setFocus(target);
        }
        return true;
    }

    // =========================================================================
    // 2D SPATIAL NAVIGATION ENGINE & FOCUS MANAGEMENT
    // =========================================================================
    let navActive = false;
    let focusedEl = null;

    function setNavActive(active) {
        navActive = active;
        if (document.body) {
            document.body.classList.toggle('gp-nav-active', active);
        }
        if (!active && focusedEl) {
            focusedEl.classList.remove('gp-focused');
        }
        updateHudVisibility();
    }

    function isVisible(el) {
        if (!el || !el.isConnected) return false;
        if (el.disabled) return false;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) return false;
        // Walk ancestors to verify none is display:none or non-active .view
        let cur = el.parentElement;
        while (cur && cur !== document.body) {
            const cs = window.getComputedStyle(cur);
            if (cs.display === 'none' || cs.visibility === 'hidden') return false;
            cur = cur.parentElement;
        }
        const rect = el.getBoundingClientRect();
        return rect.width > 4 && rect.height > 4;
    }

    function getActiveScopeRoot() {
        // Priority 1: Themed confirm/alert dialog, OSK, or Select Picker overlays
        if (dialogOverlayEl && dialogOverlayEl.style.display === 'flex') return dialogOverlayEl;
        if (oskOverlayEl && oskOverlayEl.style.display === 'flex') return oskOverlayEl;
        if (selectOverlayEl && selectOverlayEl.style.display === 'flex') return selectOverlayEl;

        // Priority 2: Custom remap, Wi-Fi connect, installer auth, or settings confirmation modals
        const installerModal = document.getElementById('installer-auth-modal');
        if (installerModal && window.getComputedStyle(installerModal).display !== 'none') return installerModal;

        const wifiModal = document.getElementById('wifi-connect-modal');
        if (wifiModal && window.getComputedStyle(wifiModal).display !== 'none') return wifiModal;

        const remapModal = document.getElementById('gp-remap-modal');
        if (remapModal && window.getComputedStyle(remapModal).display !== 'none') return remapModal;

        const confirmModal = document.getElementById('confirm-modal');
        if (confirmModal && window.getComputedStyle(confirmModal).display !== 'none') return confirmModal;

        const addAppModal = document.getElementById('add-app-modal');
        if (addAppModal && window.getComputedStyle(addAppModal).display !== 'none') return addAppModal;

        const bannerModal = document.getElementById('banner-settings-modal');
        if (bannerModal && window.getComputedStyle(bannerModal).display !== 'none') return bannerModal;

        const powerModal = document.getElementById('power-modal');
        if (powerModal && window.getComputedStyle(powerModal).display !== 'none') return powerModal;

        const pinModal = document.getElementById('pin-modal');
        if (pinModal && window.getComputedStyle(pinModal).display !== 'none') return pinModal;

        const profileModal = document.getElementById('profile-modal');
        if (profileModal && window.getComputedStyle(profileModal).display !== 'none') return profileModal;

        const statsModal = document.getElementById('stats-modal');
        if (statsModal && statsModal.classList.contains('active')) return statsModal;

        // Priority 3: Fullscreen game view in stats.html
        const fsView = document.getElementById('fs-view');
        if (fsView && fsView.classList.contains('active')) return fsView;

        // Priority 4: viewer.html flyout menu when expanded
        const flyout = document.getElementById('flyoutMenu');
        if (flyout && flyout.classList.contains('active')) return flyout;

        return document.body;
    }

    const FOCUSABLE_SELECTOR = [
        'a[href]',
        'button:not([disabled])',
        'input:not([disabled]):not([type="hidden"])',
        'select:not([disabled])',
        'textarea:not([disabled])',
        '.app-wrapper',
        '.game-card',
        '.task-content',
        '[data-gp-focusable="true"]',
        '[tabindex]:not([tabindex="-1"])'
    ].join(', ');

    function getFocusableElements() {
        const scope = getActiveScopeRoot();
        if (!scope) return [];

        // In viewer.html when flyout is closed, spatial DOM focus is inactive (viewer receives direct inputs)
        if (isViewerPage() && scope === document.body) {
            return [];
        }

        const candidates = Array.from(scope.querySelectorAll(FOCUSABLE_SELECTOR));
        return candidates.filter(el => {
            if (!isVisible(el)) return false;
            // On index.html, only focus active banner slide buttons, not inactive opacity:0 banner slides
            const slide = el.closest('.banner-slide');
            if (slide && !slide.classList.contains('active')) return false;
            // Inside non-edit mode on index.html, skip hidden delete/reorder buttons
            if (el.classList.contains('NoFocus')) return false;
            // Skip mouse-only carousel scroll arrows & banner indicator dots
            if (el.classList.contains('nav-arrow') || el.classList.contains('banner-dot')) return false;
            return true;
        });
    }

    function setFocus(el, playSound = false) {
        if (!el) return;
        setNavActive(true);
        if (focusedEl && focusedEl !== el) {
            focusedEl.classList.remove('gp-focused');
        }
        focusedEl = el;
        focusedEl.classList.add('gp-focused');

        // Smooth scroll into view (handle horizontal carousels cleanly too)
        const carousel = el.closest('.carousel-row');
        if (carousel) {
            const cRect = carousel.getBoundingClientRect();
            const eRect = el.getBoundingClientRect();
            if (eRect.left < cRect.left + 60 || eRect.right > cRect.right - 60) {
                const targetScroll = carousel.scrollLeft + (eRect.left - cRect.left) - (cRect.width / 2) + (eRect.width / 2);
                carousel.scrollTo({ left: Math.max(0, targetScroll), behavior: 'smooth' });
            }
        }
        try {
            el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
        } catch (e) {}

        if (playSound) playUiTone('move');
    }

    function ensureValidFocus() {
        const items = getFocusableElements();
        if (items.length === 0) {
            if (focusedEl) focusedEl.classList.remove('gp-focused');
            focusedEl = null;
            return null;
        }
        if (focusedEl && items.includes(focusedEl)) {
            return focusedEl;
        }
        // Pick sensible initial focus (first card/active tab/primary button)
        const preferred =
            items.find(el => el.classList.contains('selected')) ||
            items.find(el => el.classList.contains('app-wrapper')) ||
            items.find(el => el.classList.contains('tab-btn') && el.classList.contains('active')) ||
            items[0];
        setFocus(preferred, false);
        return preferred;
    }

    function moveFocus(dir) {
        injectControllerUI();
        const cur = ensureValidFocus();
        if (!cur) return false;

        // Special handling: Left / Right on focused <input type="range"> adjusts slider value!
        if (cur.tagName === 'INPUT' && cur.type === 'range' && (dir === 'left' || dir === 'right')) {
            const min = parseFloat(cur.min || '0');
            const max = parseFloat(cur.max || '100');
            const step = parseFloat(cur.step || String(Math.max(1, (max - min) / 20)));
            const val = parseFloat(cur.value || '0');
            const next = dir === 'right' ? Math.min(max, val + step) : Math.max(min, val - step);
            if (next !== val) {
                cur.value = String(next);
                cur.dispatchEvent(new Event('input', { bubbles: true }));
                cur.dispatchEvent(new Event('change', { bubbles: true }));
                playUiTone('move');
            }
            return true;
        }

        const items = getFocusableElements();
        if (items.length <= 1) return false;

        const curRect = cur.getBoundingClientRect();
        const cx = curRect.left + curRect.width / 2;
        const cy = curRect.top + curRect.height / 2;
        const curRow = cur.closest('.carousel-row, .tabs, .sidebar-lists, .gp-osk-row');

        let best = null;
        let bestScore = Infinity;

        for (const cand of items) {
            if (cand === cur) continue;
            // Avoid focusing tiny inner delete/reorder buttons when moving between cards unless already inside card
            if (!cur.contains(cand) && cand.closest('.app-wrapper') === cur && dir !== 'down') continue;

            const candRow = cand.closest('.carousel-row, .tabs, .sidebar-lists, .gp-osk-row');

            // Never move sideways within the same horizontal carousel row when pressing Up or Down!
            if ((dir === 'up' || dir === 'down') && curRow && candRow === curRow && curRow.matches('.carousel-row, .gp-osk-row')) {
                continue;
            }
            // Never move vertically within the same vertical tab/sidebar list when pressing Left or Right
            if ((dir === 'left' || dir === 'right') && curRow && candRow === curRow && curRow.matches('.tabs, .sidebar-lists')) {
                continue;
            }

            const r = cand.getBoundingClientRect();
            const tx = r.left + r.width / 2;
            const ty = r.top + r.height / 2;
            const dx = tx - cx;
            const dy = ty - cy;

            let primary = 0;
            let secondary = 0;
            const minVertStep = Math.max(20, Math.min(curRect.height, r.height) * 0.35);
            const vertOverlapTol = Math.min(24, curRect.height * 0.25);

            if (dir === 'right') {
                if (dx <= 4) continue;
                primary = dx;
                secondary = Math.abs(dy);
            } else if (dir === 'left') {
                if (dx >= -4) continue;
                primary = -dx;
                secondary = Math.abs(dy);
            } else if (dir === 'down') {
                // Require candidate to actually be below the current row (prevents jumping left/right to taller/shorter neighbors)
                if (dy < minVertStep || r.top < curRect.bottom - vertOverlapTol) continue;
                primary = dy;
                secondary = Math.abs(dx);
            } else if (dir === 'up') {
                if (-dy < minVertStep || r.bottom > curRect.top + vertOverlapTol) continue;
                primary = -dy;
                secondary = Math.abs(dx);
            }

            // Cone check: prefer items reasonably aligned, but allow wider cone when moving vertically between rows
            const crossWeight = (dir === 'left' || dir === 'right') ? 3.2 : 1.35;
            if ((dir === 'left' || dir === 'right') && secondary > Math.max(120, primary * 1.4)) {
                continue;
            }

            let score = primary + secondary * crossWeight;

            // Bonus for staying in the same horizontal carousel or vertical sidebar list along its axis
            if (curRow && candRow === curRow) {
                if ((dir === 'left' || dir === 'right') && curRow.matches('.carousel-row, .gp-osk-row')) {
                    score *= 0.35;
                } else if ((dir === 'up' || dir === 'down') && curRow.matches('.tabs, .sidebar-lists')) {
                    score *= 0.45;
                }
            }

            if (score < bestScore) {
                bestScore = score;
                best = cand;
            }
        }

        // Fallback when moving Up/Down between rows with wide horizontal offset (still never same horizontal row!)
        if (!best && (dir === 'up' || dir === 'down')) {
            const minVertStep = Math.max(20, curRect.height * 0.35);
            for (const cand of items) {
                if (cand === cur) continue;
                const candRow = cand.closest('.carousel-row, .tabs, .sidebar-lists, .gp-osk-row');
                if (curRow && candRow === curRow && curRow.matches('.carousel-row, .gp-osk-row')) continue;
                const r = cand.getBoundingClientRect();
                const ty = r.top + r.height / 2;
                const dy = ty - cy;
                if (dir === 'up' && dy < -minVertStep) {
                    const dist = Math.hypot((r.left + r.width / 2) - cx, dy);
                    if (dist < bestScore) { bestScore = dist; best = cand; }
                } else if (dir === 'down' && dy > minVertStep) {
                    const dist = Math.hypot((r.left + r.width / 2) - cx, dy);
                    if (dist < bestScore) { bestScore = dist; best = cand; }
                }
            }
        }

        if (best) {
            setFocus(best, true);
            // If moving up onto a fixed top <header>, also glide the page back to the top default view
            if (dir === 'up' && best.closest('header') && (window.scrollY > 2 || document.documentElement.scrollTop > 2)) {
                window.scrollTo({ top: 0, behavior: 'smooth' });
            }
            return true;
        }

        // Already on the topmost focusable element: one more Up press scrolls smoothly back to the default top-of-page view
        if (dir === 'up') {
            let didScroll = false;
            let parent = cur.parentElement;
            while (parent && parent !== document.body && parent !== document.documentElement) {
                if (parent.scrollTop > 2) {
                    parent.scrollTo({ top: 0, behavior: 'smooth' });
                    didScroll = true;
                }
                parent = parent.parentElement;
            }
            if (window.scrollY > 2 || document.documentElement.scrollTop > 2 || document.body.scrollTop > 2) {
                window.scrollTo({ top: 0, behavior: 'smooth' });
                didScroll = true;
            }
            if (didScroll) {
                playUiTone('move');
                return true;
            }
        }
        return false;
    }

    // =========================================================================
    // VIRTUAL CURSOR & ELECTRON <webview> INPUT FORWARDING
    // =========================================================================
    let cursorX = window.innerWidth / 2;
    let cursorY = window.innerHeight / 2;
    let cursorVisible = false;
    let cursorHideTimer = null;

    function showVirtualCursor() {
        injectControllerUI();
        cursorVisible = true;
        cursorEl.style.display = 'flex';
        cursorEl.style.transform = `translate3d(${cursorX}px, ${cursorY}px, 0)`;
        resetCursorHideTimer();
    }

    function hideVirtualCursor() {
        cursorVisible = false;
        if (cursorEl) cursorEl.style.display = 'none';
        if (cursorHideTimer) {
            clearTimeout(cursorHideTimer);
            cursorHideTimer = null;
        }
    }

    function resetCursorHideTimer() {
        if (cursorHideTimer) clearTimeout(cursorHideTimer);
        if (settings.cursorMode !== 'toggle') {
            cursorHideTimer = setTimeout(() => {
                hideVirtualCursor();
            }, 4500);
        }
    }

    function moveVirtualCursor(dx, dy) {
        cursorX = Math.max(2, Math.min(window.innerWidth - 2, cursorX + dx));
        cursorY = Math.max(2, Math.min(window.innerHeight - 2, cursorY + dy));
        if (!cursorVisible) showVirtualCursor();
        cursorEl.style.left = `${cursorX}px`;
        cursorEl.style.top = `${cursorY}px`;
        cursorEl.style.transform = '';
        resetCursorHideTimer();

        if (isViewerPage()) {
            const flyout = document.getElementById('flyoutMenu');
            // Wake viewer flyout when cursor approaches left edge
            if (cursorX < 48 && typeof window.resetHideTimer === 'function') {
                window.resetHideTimer();
            }
            const viewer = document.getElementById('viewer-frame');
            const overFlyout = flyout && !flyout.classList.contains('hidden') && isPointInElement(cursorX, cursorY, flyout);
            if (!overFlyout && viewer && typeof viewer.sendInputEvent === 'function') {
                const coords = toWebviewCoords(viewer, cursorX, cursorY);
                try {
                    viewer.sendInputEvent({ type: 'mouseMove', x: coords.x, y: coords.y });
                } catch (e) {}
            }
        }
    }

    function isPointInElement(x, y, el) {
        const r = el.getBoundingClientRect();
        return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    }

    function toWebviewCoords(viewer, clientX, clientY) {
        const r = viewer.getBoundingClientRect();
        return {
            x: Math.round(clientX - r.left),
            y: Math.round(clientY - r.top)
        };
    }

    function clickAtVirtualCursor() {
        if (!cursorVisible) return false;
        resetCursorHideTimer();
        if (cursorEl) {
            cursorEl.classList.add('clicking');
            setTimeout(() => cursorEl && cursorEl.classList.remove('clicking'), 120);
        }

        if (isViewerPage()) {
            const flyout = document.getElementById('flyoutMenu');
            const overFlyout = flyout && !flyout.classList.contains('hidden') && isPointInElement(cursorX, cursorY, flyout);
            if (!overFlyout) {
                const viewer = document.getElementById('viewer-frame');
                if (viewer && typeof viewer.sendInputEvent === 'function') {
                    const coords = toWebviewCoords(viewer, cursorX, cursorY);
                    try {
                        viewer.focus();
                        viewer.sendInputEvent({ type: 'mouseDown', x: coords.x, y: coords.y, button: 'left', clickCount: 1 });
                        setTimeout(() => {
                            try {
                                viewer.sendInputEvent({ type: 'mouseUp', x: coords.x, y: coords.y, button: 'left', clickCount: 1 });
                            } catch (e) {}
                        }, 45);
                        playUiTone('confirm');
                        triggerRumble(35, 0.25, 0.15);
                        return true;
                    } catch (e) {}
                }
            }
        }

        const hit = document.elementFromPoint(cursorX, cursorY);
        if (hit) {
            const actionable = hit.closest(FOCUSABLE_SELECTOR) || hit;
            activateElement(actionable);
            return true;
        }
        return false;
    }

    function sendWebviewKey(keyCode, charText = null) {
        const viewer = document.getElementById('viewer-frame');
        if (!viewer || typeof viewer.sendInputEvent !== 'function') return false;
        try {
            viewer.focus();
            viewer.sendInputEvent({ type: 'keyDown', keyCode });
            const ch = charText !== null ? charText : (keyCode === 'Return' ? '\r' : (keyCode === 'Space' ? ' ' : null));
            if (ch !== null) {
                viewer.sendInputEvent({ type: 'char', keyCode: ch });
            }
            setTimeout(() => {
                try { viewer.sendInputEvent({ type: 'keyUp', keyCode }); } catch (e) {}
            }, 35);
            return true;
        } catch (e) {
            return false;
        }
    }

    function sendWebviewText(text) {
        const viewer = document.getElementById('viewer-frame');
        if (!viewer || typeof viewer.sendInputEvent !== 'function' || !text) return false;
        try {
            viewer.focus();
            const chars = Array.from(String(text));
            chars.forEach((ch, idx) => {
                setTimeout(() => {
                    try {
                        const modifiers = (ch >= 'A' && ch <= 'Z') ? ['shift'] : [];
                        const keyCode = ch === ' ' ? 'Space' : ch;
                        viewer.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
                        viewer.sendInputEvent({ type: 'char', keyCode: ch, modifiers });
                        viewer.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
                    } catch (e) {}
                }, idx * 24);
            });
            return true;
        } catch (e) {
            return false;
        }
    }

    function scrollPageOrWebview(deltaY) {
        if (Math.abs(deltaY) < 0.5) return;
        const speedMult = (settings.scrollSpeed || 100) / 100;
        const dy = deltaY * speedMult;

        if (isViewerPage()) {
            const viewer = document.getElementById('viewer-frame');
            if (viewer && typeof viewer.sendInputEvent === 'function') {
                const coords = toWebviewCoords(viewer, cursorX, cursorY);
                try {
                    viewer.sendInputEvent({
                        type: 'mouseWheel',
                        x: coords.x,
                        y: coords.y,
                        deltaX: 0,
                        deltaY: Math.round(-dy)
                    });
                    return;
                } catch (e) {}
            }
        }

        // Scroll active scrollable container or window
        const target = (focusedEl && focusedEl.closest('.view.active, .modal-body, .gp-picker-list')) ||
            document.querySelector('.view.active') ||
            document.scrollingElement ||
            document.documentElement;
        if (target) {
            target.scrollTop += dy;
        } else {
            window.scrollBy(0, dy);
        }
    }

    // =========================================================================
    // ACTION EXECUTION (CONFIRM, BACK, BUMPERS, SHORTCUTS)
    // =========================================================================
    function activateElement(el) {
        if (!el) return;
        playUiTone('confirm');
        triggerRumble(45, 0.35, 0.2);

        if (el.tagName === 'SELECT') {
            openSelectPicker(el);
            return;
        }

        if (el.tagName === 'INPUT') {
            const t = (el.type || 'text').toLowerCase();
            if (t === 'checkbox' || t === 'radio') {
                el.click();
                return;
            }
            if (t === 'range') {
                // Range sliders adjust with Left/Right; subtle pulse
                return;
            }
            if (t === 'color') {
                el.click();
                return;
            }
            if (settings.oskMode === 'physical') {
                setNavActive(false);
                try {
                    el.focus();
                    if (typeof el.setSelectionRange === 'function' && !['number', 'date', 'time', 'email'].includes(t)) {
                        const len = String(el.value || '').length;
                        el.setSelectionRange(len, len);
                    }
                } catch (e) {}
                return;
            }
            openOsk(el);
            return;
        }

        if (el.tagName === 'TEXTAREA') {
            if (settings.oskMode === 'physical') {
                setNavActive(false);
                try { el.focus(); } catch (e) {}
                return;
            }
            openOsk(el);
            return;
        }

        el.click();
    }

    function handleConfirm() {
        const inTvViewer = isTvWebview() && getActiveScopeRoot() === document.body;
        if (inTvViewer) {
            if (cursorVisible) hideVirtualCursor();
            sendWebviewKey('Return');
            playUiTone('confirm');
            return;
        }

        if (cursorVisible) {
            if (clickAtVirtualCursor()) return;
        }

        if (isViewerPage() && getActiveScopeRoot() === document.body) {
            sendWebviewKey('Return');
            playUiTone('confirm');
            return;
        }

        const cur = ensureValidFocus();
        if (cur) activateElement(cur);
    }

    function handleBack() {
        playUiTone('back');
        triggerRumble(40, 0.2, 0.3);

        // 1. Close themed confirm/alert dialog, OSK, or Select Picker
        if (closeThemedDialog(false)) return;
        if (closeOsk(false)) return;
        if (closeSelectPicker()) return;

        // 2. Close active modals
        const installerModal = document.getElementById('installer-auth-modal');
        if (installerModal && window.getComputedStyle(installerModal).display !== 'none') {
            if (typeof window.closeInstallerAuthModal === 'function') window.closeInstallerAuthModal();
            else installerModal.style.display = 'none';
            return;
        }

        const wifiModal = document.getElementById('wifi-connect-modal');
        if (wifiModal && window.getComputedStyle(wifiModal).display !== 'none') {
            if (typeof window.closeWifiModal === 'function') window.closeWifiModal();
            else wifiModal.style.display = 'none';
            return;
        }

        const remapModal = document.getElementById('gp-remap-modal');
        if (remapModal && window.getComputedStyle(remapModal).display !== 'none') {
            remapModal.style.display = 'none';
            return;
        }

        const confirmModal = document.getElementById('confirm-modal');
        if (confirmModal && window.getComputedStyle(confirmModal).display !== 'none') {
            if (typeof window.revertDisplayChanges === 'function') window.revertDisplayChanges();
            else confirmModal.style.display = 'none';
            return;
        }

        const addAppModal = document.getElementById('add-app-modal');
        if (addAppModal && window.getComputedStyle(addAppModal).display !== 'none') {
            if (typeof window.closeAddModal === 'function') window.closeAddModal();
            else addAppModal.style.display = 'none';
            return;
        }

        const bannerModal = document.getElementById('banner-settings-modal');
        if (bannerModal && window.getComputedStyle(bannerModal).display !== 'none') {
            if (typeof window.closeBannerSettingsModal === 'function') window.closeBannerSettingsModal();
            else bannerModal.style.display = 'none';
            return;
        }

        const powerModal = document.getElementById('power-modal');
        if (powerModal && window.getComputedStyle(powerModal).display !== 'none') {
            if (typeof window.closePowerModal === 'function') window.closePowerModal();
            else powerModal.style.display = 'none';
            return;
        }

        const pinModal = document.getElementById('pin-modal');
        if (pinModal && window.getComputedStyle(pinModal).display !== 'none') {
            if (typeof window.closePinModal === 'function') window.closePinModal();
            else pinModal.style.display = 'none';
            return;
        }

        const profileModal = document.getElementById('profile-modal');
        if (profileModal && window.getComputedStyle(profileModal).display !== 'none') {
            if (typeof window.closeProfileModal === 'function') window.closeProfileModal();
            else profileModal.style.display = 'none';
            return;
        }

        // Exit Manage Profiles mode cleanly on Back button
        if (document.body.classList.contains('manage-mode') && typeof window.toggleManageMode === 'function') {
            window.toggleManageMode();
            return;
        }

        const statsModal = document.getElementById('stats-modal');
        if (statsModal && statsModal.classList.contains('active')) {
            statsModal.classList.remove('active');
            return;
        }

        // 3. Page-specific back actions
        const fsView = document.getElementById('fs-view');
        if (fsView && fsView.classList.contains('active') && typeof window.closeFullscreen === 'function') {
            window.closeFullscreen();
            setTimeout(() => ensureValidFocus(), 60);
            return;
        }

        if (document.body.classList.contains('edit-mode') && typeof window.toggleEditMode === 'function') {
            window.toggleEditMode();
            setTimeout(() => ensureValidFocus(), 60);
            return;
        }

        if (isViewerPage()) {
            const flyout = document.getElementById('flyoutMenu');
            if (flyout && flyout.classList.contains('active')) {
                flyout.classList.remove('active');
                return;
            }
            if (isTvWebview()) {
                // TV Leanback SPAs (e.g. YouTube TV) handle Back via Escape — never call viewer.goBack()
                if (cursorVisible) hideVirtualCursor();
                sendWebviewKey('Escape');
                return;
            }
            const viewer = document.getElementById('viewer-frame');
            try {
                if (viewer && typeof viewer.canGoBack === 'function' && viewer.canGoBack()) {
                    viewer.goBack();
                    return;
                }
            } catch (e) {}
            // Stay inside the sub-browser (send Escape for in-app SPA overlays/menus instead of exiting to Home)
            sendWebviewKey('Escape');
            return;
        }

        if (window.__RESERVATION_LOGIN_LOCKED) return;

        const pathName = window.location.pathname;
        if (!pathName.endsWith('index.html') && pathName !== '/' && pathName !== '') {
            window.location.href = window.__HOST_HOME_URL || (pathName.includes('/clock/') ? '../index.html' : 'index.html');
        }
    }

    function handleBumper(direction) {
        // Switch tabs on settings.html or stats.html
        const tabs = Array.from(document.querySelectorAll('.sidebar .tab-btn'));
        if (tabs.length > 1) {
            const activeIdx = tabs.findIndex(t => t.classList.contains('active'));
            const nextIdx = (activeIdx + direction + tabs.length) % tabs.length;
            tabs[nextIdx].click();
            setFocus(tabs[nextIdx], true);
            return;
        }

        // On lists.html: cycle lists
        const listBtns = Array.from(document.querySelectorAll('.sidebar .list-btn'));
        if (listBtns.length > 0) {
            const activeIdx = listBtns.findIndex(t => t.classList.contains('active'));
            const nextIdx = activeIdx < 0 ? 0 : (activeIdx + direction + listBtns.length) % listBtns.length;
            listBtns[nextIdx].click();
            setFocus(listBtns[nextIdx], true);
            return;
        }

        // On index.html: in Edit Mode move focused app card left/right; otherwise cycle hero banner slide!
        if (document.body.classList.contains('edit-mode') && focusedEl && focusedEl.classList.contains('app-wrapper')) {
            const reorderBtns = focusedEl.querySelectorAll('.reorder-btn');
            const targetBtn = direction < 0 ? reorderBtns[0] : reorderBtns[1];
            if (targetBtn && !targetBtn.disabled) {
                targetBtn.click();
                playUiTone('confirm');
                return;
            }
        }

        const slides = Array.from(document.querySelectorAll('.banner-slide'));
        if (slides.length > 1) {
            const curIdx = slides.findIndex(s => s.classList.contains('active'));
            if (curIdx >= 0) {
                slides[curIdx].classList.remove('active');
                const nextIdx = (curIdx + direction + slides.length) % slides.length;
                slides[nextIdx].classList.add('active');
                playUiTone('move');
                return;
            }
        }

        if (isTvWebview()) {
            sendWebviewKey(direction < 0 ? 'MediaTrackPrevious' : 'MediaTrackNext');
            return;
        }
        if (isViewerPage()) {
            scrollPageOrWebview(direction * 320);
        }
    }

    function handleActionX() {
        // Context / Secondary Action
        if (typeof window.toggleEditMode === 'function') {
            if (isGuestActive()) return;
            window.toggleEditMode();
            playUiTone('confirm');
            setTimeout(() => ensureValidFocus(), 60);
            return;
        }
        if (isViewerPage()) {
            sendWebviewKey('Space');
            return;
        }
        // In settings.html Controllers tab -> trigger Bluetooth scan if visible
        const btScanBtn = document.getElementById('bt-scan-btn');
        if (btScanBtn && isVisible(btScanBtn)) {
            btScanBtn.click();
        }
    }

    function handleActionY() {
        if (isViewerPage() && getActiveScopeRoot() === document.body) {
            if (cursorVisible) hideVirtualCursor();
            openOsk({
                __webviewTarget: true,
                type: 'text',
                value: '',
                placeholder: 'Type text to send to app (Done submits)...'
            });
            playUiTone('confirm');
            return;
        }
        const fsView = document.getElementById('fs-view');
        if (fsView && fsView.classList.contains('active') && typeof window.openStatsModal === 'function') {
            window.openStatsModal();
            setTimeout(() => ensureValidFocus(), 60);
            return;
        }
        const pathName = window.location.pathname;
        if (pathName.endsWith('index.html') || pathName === '/' || pathName === '') {
            if (isGuestActive()) {
                showToast('Guest Mode', 'Switch to a user profile to open Settings.');
                return;
            }
            window.location.href = 'settings.html#controllers';
        }
    }

    function handleStartOrGuide(isGuide) {
        if (isViewerPage()) {
            const flyout = document.getElementById('flyoutMenu');
            if (flyout) {
                if (typeof window.resetHideTimer === 'function') window.resetHideTimer();
                flyout.classList.toggle('active');
                if (flyout.classList.contains('active')) {
                    hideVirtualCursor();
                    setTimeout(() => ensureValidFocus(), 80);
                }
                playUiTone('confirm');
                return;
            }
        }
        if (window.__RESERVATION_LOGIN_LOCKED) return;

        if (isGuide) {
            if (!window.location.pathname.endsWith('index.html')) {
                window.location.href = window.__HOST_HOME_URL || (window.location.pathname.includes('/clock/') ? '../index.html' : 'index.html');
            }
            return;
        }
        if (isGuestActive()) {
            showToast('Guest Mode', 'Switch to a user profile to open Settings.');
            return;
        }
        if (!window.location.pathname.endsWith('settings.html')) {
            const prefix = window.__HOST_ROOT_PREFIX || ((window.location.pathname.includes('/clock/') || window.location.pathname.includes('/lists/')) ? '../' : '');
            window.location.href = `${prefix}settings.html#controllers`;
        }
    }

    // =========================================================================
    // MAIN 60FPS POLLING LOOP (BUTTONS, REPEAT, DEADZONES, CURSOR, REMAPPING)
    // =========================================================================
    let prevActions = {};
    let nativePluginSuspended = false;
    let nativePluginEvdevTimer = null;
    let dirRepeatState = { dir: null, nextFireTime: 0 };
    let guideHoldStart = 0;
    let guideHoldTriggered = false;
    let remapCaptureCallback = null;
    let prevRawButtonsForRemap = [];

    function applyDeadzone(val, dzPercent) {
        const dz = Math.max(0.02, Math.min(0.6, (dzPercent || 15) / 100));
        if (Math.abs(val) < dz) return 0;
        const sign = Math.sign(val);
        return sign * ((Math.abs(val) - dz) / (1 - dz));
    }

    function isButtonPressed(pad, idx) {
        if (!pad || !pad.buttons || idx === undefined || idx === null || idx < 0) return false;
        const b = pad.buttons[idx];
        if (!b) return false;
        return typeof b === 'object' ? (b.pressed || b.value > 0.55) : b > 0.55;
    }

    function getButtonValue(pad, idx) {
        if (!pad || !pad.buttons || idx === undefined || idx === null || idx < 0) return 0;
        const b = pad.buttons[idx];
        if (!b) return 0;
        return typeof b === 'object' ? (b.value !== undefined ? b.value : (b.pressed ? 1 : 0)) : Number(b);
    }

    function pollLoop(timestamp) {
        requestAnimationFrame(pollLoop);

        if (nativePluginSuspended) return;

        pollRawJoypads();
        pollRawRemoteEvdev();

        const pads = getAllActiveGamepads();
        emitEvent('frame', { pads, timestamp });

        if (pads.length === 0) return;

        // Button Remapping Capture Mode (used by Settings UI)
        if (remapCaptureCallback) {
            const p0 = pads[0];
            if (p0 && p0.buttons) {
                for (let i = 0; i < p0.buttons.length; i++) {
                    const pressed = isButtonPressed(p0, i);
                    if (pressed && !prevRawButtonsForRemap[i]) {
                        const cb = remapCaptureCallback;
                        remapCaptureCallback = null;
                        playUiTone('confirm');
                        triggerRumble(50, 0.4, 0.4);
                        cb(i);
                        prevActions = { __cooldown: timestamp + 250 };
                        break;
                    }
                    prevRawButtonsForRemap[i] = pressed;
                }
            }
            return;
        }

        if (!settings.enabled) return;
        if (prevActions.__cooldown && timestamp < prevActions.__cooldown) return;

        const map = settings.buttonMap || DEFAULT_BUTTON_MAP;
        const swap = isConfirmSwapped();
        const confirmIdx = swap ? map.back : map.confirm;
        const backIdx = swap ? map.confirm : map.back;

        // Aggregate across all connected controllers so any connected controller can drive the TV UI!
        const curActions = {
            confirm: false,
            back: false,
            actionX: false,
            actionY: false,
            lb: false,
            rb: false,
            select: false,
            start: false,
            l3: false,
            r3: false,
            guide: false,
            dpadUp: false,
            dpadDown: false,
            dpadLeft: false,
            dpadRight: false
        };

        let lx = 0, ly = 0, rx = 0, ry = 0, ltVal = 0, rtVal = 0;

        for (const pad of pads) {
            if (isButtonPressed(pad, confirmIdx)) curActions.confirm = true;
            if (isButtonPressed(pad, backIdx)) curActions.back = true;
            if (isButtonPressed(pad, map.actionX)) curActions.actionX = true;
            if (isButtonPressed(pad, map.actionY)) curActions.actionY = true;
            if (isButtonPressed(pad, map.lb)) curActions.lb = true;
            if (isButtonPressed(pad, map.rb)) curActions.rb = true;
            if (isButtonPressed(pad, map.select)) curActions.select = true;
            if (isButtonPressed(pad, map.start)) curActions.start = true;
            if (isButtonPressed(pad, map.l3)) curActions.l3 = true;
            if (isButtonPressed(pad, map.r3)) curActions.r3 = true;
            if (isButtonPressed(pad, map.guide)) curActions.guide = true;
            if (isButtonPressed(pad, map.dpadUp)) curActions.dpadUp = true;
            if (isButtonPressed(pad, map.dpadDown)) curActions.dpadDown = true;
            if (isButtonPressed(pad, map.dpadLeft)) curActions.dpadLeft = true;
            if (isButtonPressed(pad, map.dpadRight)) curActions.dpadRight = true;

            ltVal = Math.max(ltVal, getButtonValue(pad, map.lt));
            rtVal = Math.max(rtVal, getButtonValue(pad, map.rt));

            if (pad.axes && pad.axes.length >= 2) {
                const ax0 = applyDeadzone(pad.axes[0] || 0, settings.leftDeadzone);
                const ax1 = applyDeadzone(pad.axes[1] || 0, settings.leftDeadzone);
                if (Math.abs(ax0) > Math.abs(lx)) lx = ax0;
                if (Math.abs(ax1) > Math.abs(ly)) ly = ax1;
            }
            if (pad.axes && pad.axes.length >= 4) {
                const ax2 = applyDeadzone(pad.axes[2] || 0, settings.rightDeadzone);
                const ax3 = applyDeadzone(pad.axes[3] || 0, settings.rightDeadzone);
                if (Math.abs(ax2) > Math.abs(rx)) rx = ax2;
                if (Math.abs(ax3) > Math.abs(ry)) ry = ax3;
            }
        }

        const anyPressed = Object.values(curActions).some(Boolean) || Math.abs(lx) > 0.1 || Math.abs(ly) > 0.1 || Math.abs(rx) > 0.1 || Math.abs(ry) > 0.1;
        if (anyPressed && !navActive) {
            injectControllerUI();
            setNavActive(true);
            ensureValidFocus();
        }

        // Virtual Cursor movement via Right Stick
        const allowCursorHere = settings.cursorMode === 'auto' ||
            (settings.cursorMode === 'viewer_only' && isViewerPage()) ||
            (settings.cursorMode === 'toggle' && cursorVisible);

        if (settings.cursorMode !== 'off' && curActions.r3 && !prevActions.r3) {
            if (cursorVisible) hideVirtualCursor();
            else showVirtualCursor();
        }

        if (allowCursorHere && (Math.abs(rx) > 0.01 || Math.abs(ry) > 0.01)) {
            const speedScale = (settings.cursorSpeed || 100) / 100;
            // Smooth precision at small deflection + fast traversal at full deflection
            const stepX = Math.sign(rx) * Math.pow(Math.abs(rx), 1.55) * 14 * speedScale;
            const stepY = Math.sign(ry) * Math.pow(Math.abs(ry), 1.55) * 14 * speedScale;
            moveVirtualCursor(stepX, stepY);
        }

        // Smooth analog scrolling via L2 / R2 triggers
        if (rtVal > 0.15 || ltVal > 0.15) {
            scrollPageOrWebview((rtVal - ltVal) * 16);
        }

        // Directional navigation (D-Pad + Left Stick) with repeat
        let activeDir = null;
        if (curActions.dpadUp || ly < -0.48) activeDir = 'up';
        else if (curActions.dpadDown || ly > 0.48) activeDir = 'down';
        else if (curActions.dpadLeft || lx < -0.48) activeDir = 'left';
        else if (curActions.dpadRight || lx > 0.48) activeDir = 'right';

        if (activeDir) {
            if (cursorVisible && settings.cursorMode !== 'toggle' && !isViewerPage()) {
                hideVirtualCursor();
            }
            if (dirRepeatState.dir !== activeDir) {
                dirRepeatState.dir = activeDir;
                dirRepeatState.nextFireTime = timestamp + 340;
                dispatchDirection(activeDir);
            } else if (timestamp >= dirRepeatState.nextFireTime) {
                dirRepeatState.nextFireTime = timestamp + 125;
                dispatchDirection(activeDir);
            }
        } else {
            dirRepeatState.dir = null;
        }

        // Edge-triggered button actions
        if (curActions.confirm && !prevActions.confirm) handleConfirm();
        if (curActions.back && !prevActions.back) handleBack();
        if (curActions.actionX && !prevActions.actionX) handleActionX();
        if (curActions.actionY && !prevActions.actionY) handleActionY();
        if (curActions.lb && !prevActions.lb) handleBumper(-1);
        if (curActions.rb && !prevActions.rb) handleBumper(1);

        // Select + Start chord acts as universal Home shortcut for controllers without a Guide button
        if (curActions.select && curActions.start && (!prevActions.select || !prevActions.start)) {
            if (!window.__RESERVATION_LOGIN_LOCKED) {
                window.location.href = window.__HOST_HOME_URL || (window.location.pathname.includes('/clock/') ? '../index.html' : 'index.html');
            }
        } else if (curActions.start && !prevActions.start) {
            handleStartOrGuide(false);
        }

        // Guide button: tap toggles menu/home, hold 800ms forces Home from anywhere
        if (curActions.guide) {
            if (!prevActions.guide) {
                guideHoldStart = timestamp;
                guideHoldTriggered = false;
            } else if (!guideHoldTriggered && timestamp - guideHoldStart > 800) {
                guideHoldTriggered = true;
                triggerRumble(90, 0.6, 0.6);
                if (!window.__RESERVATION_LOGIN_LOCKED) {
                    window.location.href = window.__HOST_HOME_URL || (window.location.pathname.includes('/clock/') ? '../index.html' : 'index.html');
                }
            }
        } else if (prevActions.guide && !guideHoldTriggered) {
            handleStartOrGuide(true);
        }

        prevActions = curActions;
    }

    function dispatchDirection(dir) {
        if (isViewerPage() && getActiveScopeRoot() === document.body) {
            if (isTvWebview() && cursorVisible) hideVirtualCursor();
            const keyMap = { up: 'Up', down: 'Down', left: 'Left', right: 'Right' };
            sendWebviewKey(keyMap[dir]);
            return;
        }
        moveFocus(dir);
    }

    // =========================================================================
    // CONNECTION LIFECYCLE EVENTS
    // =========================================================================
    window.addEventListener('gamepadconnected', (e) => {
        scanSystemControllers(true);
        syncLinuxJoydevFallback();
        const info = enrichGamepadInfo(e.gamepad, 0);
        injectControllerUI();
        setNavActive(true);
        ensureValidFocus();
        showToast(info.name, `Connected via ${info.connectionType} • Player ${info.slot}`);
        triggerRumble(70, 0.4, 0.4, e.gamepad.index);
        emitEvent('controllers-changed', getConnectedControllers());
    });

    window.addEventListener('gamepaddisconnected', (e) => {
        scanSystemControllers(true);
        const cleanName = (e.gamepad.id || 'Controller').replace(/\s*\(.*\)/, '').trim();
        showToast(cleanName, 'Controller Disconnected');
        emitEvent('controllers-changed', getConnectedControllers());
    });

    // =========================================================================
    // USB TV REMOTE & MEDIA KEY NAVIGATION ENGINE
    // =========================================================================
    let remoteRemapCaptureCallback = null;
    let volumeOsdEl = null;
    let volumeOsdHideTimer = null;

    function getVolumeIconSvg(pct, muted) {
        if (muted || pct === 0) {
            return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><line x1="23" y1="9" x2="17" y2="15"></line><line x1="17" y1="9" x2="23" y2="15"></line></svg>`;
        }
        if (pct < 50) {
            return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path></svg>`;
        }
        return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path></svg>`;
    }

    function showVolumeOsd(pct, muted) {
        if (!document.body) return;
        injectControllerUI();
        if (!volumeOsdEl || !volumeOsdEl.isConnected) {
            volumeOsdEl = document.createElement('div');
            volumeOsdEl.id = 'gp-volume-osd';
            volumeOsdEl.innerHTML = `
                <div class="gp-vol-top">
                    <div class="gp-vol-label-wrap">
                        <span class="gp-vol-icon" id="gp-vol-icon"></span>
                        <span id="gp-vol-title">System Volume</span>
                    </div>
                    <span class="gp-vol-pct" id="gp-vol-pct">0%</span>
                </div>
                <div class="gp-vol-track">
                    <div class="gp-vol-fill" id="gp-vol-fill"></div>
                </div>
                <div class="gp-vol-tip">If it is still too quiet, turn up your soundbar or TV volume.</div>
            `;
            document.body.appendChild(volumeOsdEl);
        }

        const safePct = Math.max(0, Math.min(100, Number.isFinite(pct) ? Math.round(pct) : 0));
        volumeOsdEl.classList.toggle('muted', !!muted);
        volumeOsdEl.classList.toggle('high-vol', !muted && safePct >= 90);

        const iconEl = volumeOsdEl.querySelector('#gp-vol-icon');
        const titleEl = volumeOsdEl.querySelector('#gp-vol-title');
        const pctEl = volumeOsdEl.querySelector('#gp-vol-pct');
        const fillEl = volumeOsdEl.querySelector('#gp-vol-fill');

        if (iconEl) iconEl.innerHTML = getVolumeIconSvg(safePct, muted);
        if (titleEl) titleEl.textContent = muted ? 'Muted' : 'System Volume';
        if (pctEl) pctEl.textContent = muted ? `Muted (${safePct}%)` : `${safePct}%`;
        if (fillEl) fillEl.style.width = `${muted ? 0 : safePct}%`;

        volumeOsdEl.classList.add('visible');
        clearTimeout(volumeOsdHideTimer);
        volumeOsdHideTimer = setTimeout(() => {
            if (volumeOsdEl) volumeOsdEl.classList.remove('visible');
        }, 2800);
    }

    function getRemoteAudioEnv() {
        const env = Object.assign({}, typeof process !== 'undefined' && process.env ? process.env : {});
        if (!env.XDG_RUNTIME_DIR && typeof process !== 'undefined' && typeof process.getuid === 'function') {
            env.XDG_RUNTIME_DIR = `/run/user/${process.getuid()}`;
        }
        return env;
    }

    function adjustSystemVolumeFromRemote(action) {
        if (!childProcess) return;
        const env = getRemoteAudioEnv();
        const run = (bin, args) => new Promise(resolve => {
            childProcess.execFile(bin, args, { timeout: 2500, env }, (err, stdout) => {
                resolve({ ok: !err, stdout: (stdout || '').toString() });
            });
        });

        (async () => {
            let res;
            if (action === 'up') {
                res = await run('wpctl', ['set-volume', '-l', '1.0', '@DEFAULT_AUDIO_SINK@', '5%+']);
                if (!res.ok) res = await run('pactl', ['set-sink-volume', '@DEFAULT_SINK@', '+5%']);
            } else if (action === 'down') {
                res = await run('wpctl', ['set-volume', '@DEFAULT_AUDIO_SINK@', '5%-']);
                if (!res.ok) res = await run('pactl', ['set-sink-volume', '@DEFAULT_SINK@', '-5%']);
            } else if (action === 'mute') {
                res = await run('wpctl', ['set-mute', '@DEFAULT_AUDIO_SINK@', 'toggle']);
                if (!res.ok) res = await run('pactl', ['set-sink-mute', '@DEFAULT_SINK@', 'toggle']);
            }

            const wpVol = await run('wpctl', ['get-volume', '@DEFAULT_AUDIO_SINK@']);
            if (wpVol.ok && /Volume:\s*([0-9.]+)/i.test(wpVol.stdout)) {
                const m = wpVol.stdout.match(/Volume:\s*([0-9.]+)/i);
                const pct = Math.min(100, Math.round(parseFloat(m[1]) * 100));
                const muted = /\[MUTED\]/i.test(wpVol.stdout);
                showVolumeOsd(pct, muted);
                return;
            }

            // Fallback to pactl if wpctl isn't available
            const [paVol, paMute] = await Promise.all([
                run('pactl', ['get-sink-volume', '@DEFAULT_SINK@']),
                run('pactl', ['get-sink-mute', '@DEFAULT_SINK@'])
            ]);
            if (paVol.ok) {
                const m = paVol.stdout.match(/(\d+)%/);
                const pct = m ? Math.min(100, parseInt(m[1], 10)) : 0;
                const muted = paMute.ok && /yes/i.test(paMute.stdout);
                showVolumeOsd(pct, muted);
            } else if (action === 'mute') {
                showVolumeOsd(0, true);
            }
        })();
    }

    function isEditableElementFocused() {
        const el = document.activeElement;
        if (!el) return false;
        const tag = (el.tagName || '').toLowerCase();
        if (tag === 'textarea' || el.isContentEditable) return true;
        if (tag === 'input') {
            const t = (el.type || 'text').toLowerCase();
            return !['button', 'submit', 'checkbox', 'radio', 'range'].includes(t);
        }
        return false;
    }

    function matchesRemoteKey(e, mappedVal, extraFallbacks = []) {
        const key = e.key || '';
        const code = e.code || '';
        if (mappedVal && (key === mappedVal || code === mappedVal)) return true;
        return extraFallbacks.some(f => key === f || code === f);
    }

    function handleRemoteKeyDown(e) {
        if (nativePluginSuspended) return;
        const key = e.key || '';
        const code = e.code || '';

        // Always emit live key event for Settings diagnostics
        emitEvent('remote-key', { key, code, timestamp: Date.now() });

        // Remote key remapping capture mode (used by Settings modal)
        if (remoteRemapCaptureCallback) {
            if (key === 'Shift' || key === 'Control' || key === 'Alt' || key === 'Meta') return;
            e.preventDefault();
            e.stopPropagation();
            const cb = remoteRemapCaptureCallback;
            remoteRemapCaptureCallback = null;
            playUiTone('confirm');
            cb(key || code);
            return;
        }

        // System Volume & Media Keys from USB TV Remote
        if (settings.remoteMediaKeys !== false) {
            if (key === 'AudioVolumeUp' || code === 'AudioVolumeUp') {
                e.preventDefault();
                adjustSystemVolumeFromRemote('up');
                return;
            }
            if (key === 'AudioVolumeDown' || code === 'AudioVolumeDown') {
                e.preventDefault();
                adjustSystemVolumeFromRemote('down');
                return;
            }
            if (key === 'AudioVolumeMute' || code === 'AudioVolumeMute') {
                e.preventDefault();
                adjustSystemVolumeFromRemote('mute');
                return;
            }
            if (isViewerPage()) {
                if (key === 'MediaPlayPause' || key === 'MediaPlay' || key === 'MediaPause') {
                    e.preventDefault();
                    sendWebviewKey('Space');
                    return;
                }
                if (key === 'MediaFastForward' || key === 'MediaTrackNext') {
                    e.preventDefault();
                    sendWebviewKey('Right');
                    return;
                }
                if (key === 'MediaRewind' || key === 'MediaTrackPrevious') {
                    e.preventDefault();
                    sendWebviewKey('Left');
                    return;
                }
            }
        }

        if (settings.remoteEnabled === false) return;

        // If the On-Screen Keyboard is open and the user starts typing on a physical keyboard,
        // seamlessly dismiss the OSK and focus the real input so physical typing works naturally.
        if (oskOverlayEl && oskOverlayEl.style.display === 'flex' && activeOskInput && !activeOskInput.__webviewTarget && settings.oskMode !== 'always') {
            const isPrintable = key.length === 1 && !e.altKey && !e.ctrlKey && !e.metaKey;
            const isEditShortcut = (e.ctrlKey || e.metaKey) && ['a', 'c', 'v', 'x', 'z'].includes(key.toLowerCase());
            const isDirectEditKey = isPrintable || isEditShortcut || key === 'Backspace' || key === 'Delete';
            if (isDirectEditKey) {
                const target = activeOskInput;
                closeOsk(true);
                setNavActive(false);
                try {
                    target.focus();
                    if (typeof target.setSelectionRange === 'function') {
                        const t = String(target.type || 'text').toLowerCase();
                        if (!['number', 'date', 'time', 'email'].includes(t)) {
                            const len = String(target.value || '').length;
                            target.setSelectionRange(len, len);
                        }
                    }
                } catch (err) {}
                return;
            }
        }

        // Don't hijack typing inside text inputs (Escape unfocuses cleanly; Up/Down only escape when remote/gamepad nav is active)
        if (isEditableElementFocused()) {
            const active = document.activeElement;
            if (key === 'Escape') {
                e.preventDefault();
                if (active && active.blur) active.blur();
                return;
            }
            if (navActive && active && active.tagName === 'INPUT' && (key === 'ArrowUp' || key === 'ArrowDown')) {
                e.preventDefault();
                if (active.blur) active.blur();
                setFocus(active);
                moveFocus(key === 'ArrowUp' ? 'up' : 'down');
                return;
            }
            return;
        }

        const rmap = settings.remoteKeyMap || DEFAULT_REMOTE_KEY_MAP;

        let dir = null;
        if (matchesRemoteKey(e, rmap.up)) dir = 'up';
        else if (matchesRemoteKey(e, rmap.down)) dir = 'down';
        else if (matchesRemoteKey(e, rmap.left)) dir = 'left';
        else if (matchesRemoteKey(e, rmap.right)) dir = 'right';

        if (dir) {
            e.preventDefault();
            if (!navActive) {
                injectControllerUI();
                setNavActive(true);
                ensureValidFocus();
            }
            if (cursorVisible && settings.cursorMode !== 'toggle' && !isViewerPage()) {
                hideVirtualCursor();
            }
            dispatchDirection(dir);
            return;
        }

        if (matchesRemoteKey(e, rmap.confirm, ['NumpadEnter', 'Select'])) {
            // If the login PIN modal is open and user typed digits on a physical keyboard (not using D-pad/arrows),
            // let Enter submit the PIN instead of activating keypad button "1".
            const pinModal = document.getElementById('pin-modal');
            if (!navActive && pinModal && window.getComputedStyle(pinModal).display !== 'none') {
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            if (!navActive) {
                injectControllerUI();
                setNavActive(true);
                ensureValidFocus();
            }
            handleConfirm();
            return;
        }

        if (matchesRemoteKey(e, rmap.back, ['Escape', 'BrowserBack', 'GoBack', 'XF86Back', 'Backspace']) || (e.altKey && key === 'ArrowLeft')) {
            e.preventDefault();
            triggerDebouncedRemoteAction('back');
            return;
        }

        if (matchesRemoteKey(e, rmap.home, ['Home', 'GoHome', 'BrowserHome', 'XF86HomePage', 'ACHome', 'Meta', 'OS', 'MetaLeft', 'MetaRight'])) {
            e.preventDefault();
            triggerDebouncedRemoteAction('home');
            return;
        }

        if (matchesRemoteKey(e, rmap.menu, ['Info', 'Guide'])) {
            e.preventDefault();
            handleStartOrGuide(false);
            return;
        }

        if (matchesRemoteKey(e, rmap.prevTab, ['ChannelUp'])) {
            e.preventDefault();
            handleBumper(-1);
            return;
        }

        if (matchesRemoteKey(e, rmap.nextTab, ['ChannelDown'])) {
            e.preventDefault();
            handleBumper(1);
            return;
        }
    }

    function handleRemoteContextMenu(e) {
        if (nativePluginSuspended) return;
        if (settings.remoteEnabled === false) return;
        if (isEditableElementFocused()) return;
        // Many 2.4GHz USB TV remotes (G20, MX3, WeChip, etc.) emit Right-Click for their physical Back button
        e.preventDefault();
        e.stopPropagation();
        emitEvent('remote-key', { key: 'MouseBack', code: 'MouseBack', timestamp: Date.now() });
        if (remoteRemapCaptureCallback) {
            const cb = remoteRemapCaptureCallback;
            remoteRemapCaptureCallback = null;
            playUiTone('confirm');
            cb('MouseBack');
            return;
        }
        triggerDebouncedRemoteAction('back');
    }

    const lastRemoteActionTimes = {};
    function triggerDebouncedRemoteAction(action) {
        const now = Date.now();
        const cooldown = (action.startsWith('volume-')) ? 90 : 200;
        if (lastRemoteActionTimes[action] && now - lastRemoteActionTimes[action] < cooldown) return;
        lastRemoteActionTimes[action] = now;

        if (action === 'home') {
            if (settings.remoteEnabled === false || window.__RESERVATION_LOGIN_LOCKED) return;
            playUiTone('confirm');
            if (!window.location.pathname.endsWith('index.html')) {
                window.location.href = window.__HOST_HOME_URL || 'index.html';
            }
        } else if (action === 'back') {
            if (settings.remoteEnabled === false) return;
            handleBack();
        } else if (action === 'menu') {
            if (settings.remoteEnabled === false) return;
            handleStartOrGuide(false);
        } else if (action === 'confirm') {
            if (settings.remoteEnabled === false) return;
            if (!navActive) { injectControllerUI(); setNavActive(true); ensureValidFocus(); }
            handleConfirm();
        } else if (action === 'prevTab') {
            if (settings.remoteEnabled === false) return;
            handleBumper(-1);
        } else if (action === 'nextTab') {
            if (settings.remoteEnabled === false) return;
            handleBumper(1);
        } else if (action === 'volume-up' && settings.remoteMediaKeys !== false) {
            adjustSystemVolumeFromRemote('up');
        } else if (action === 'volume-down' && settings.remoteMediaKeys !== false) {
            adjustSystemVolumeFromRemote('down');
        } else if (action === 'volume-mute' && settings.remoteMediaKeys !== false) {
            adjustSystemVolumeFromRemote('mute');
        } else if (action === 'playpause' && settings.remoteMediaKeys !== false && isViewerPage()) {
            sendWebviewKey('Space');
        }
    }

    // Linux /dev/input/event* raw evdev reader for USB TV Remotes
    // Catches kernel remote keys (KEY_HOMEPAGE=172, KEY_BACK=158, KEY_EXIT=174, KEY_OK=352, etc.)
    // that X11 or Chromium otherwise drops or fails to deliver to the remap screen!
    const EVDEV_KEY_NAMES = {
        1: 'EV_ESC',
        14: 'EV_BACKSPACE',
        28: 'EV_ENTER',
        102: 'EV_HOME',
        103: 'EV_UP',
        105: 'EV_LEFT',
        106: 'EV_RIGHT',
        108: 'EV_DOWN',
        113: 'EV_MUTE',
        114: 'EV_VOLUMEDOWN',
        115: 'EV_VOLUMEUP',
        127: 'EV_COMPOSE',
        128: 'EV_STOP',
        139: 'EV_MENU',
        158: 'EV_BACK',
        163: 'EV_NEXTSONG',
        164: 'EV_PLAYPAUSE',
        165: 'EV_PREVIOUSSONG',
        168: 'EV_REWIND',
        172: 'EV_HOMEPAGE',
        174: 'EV_EXIT',
        208: 'EV_FASTFORWARD',
        273: 'MouseBack',
        352: 'EV_OK',
        353: 'EV_SELECT',
        358: 'EV_INFO',
        362: 'EV_EPG',
        402: 'EV_CHANNELUP',
        403: 'EV_CHANNELDOWN',
        438: 'EV_CONTEXT_MENU'
    };

    const rawRemoteEvdevFds = new Map(); // path -> { fd, eventSize, typeOff, codeOff, valOff }
    const evdevScratchBuf = (typeof Buffer !== 'undefined') ? Buffer.alloc(24 * 16) : null;

    function pollRawRemoteEvdev() {
        if (!fs || rawRemoteEvdevFds.size === 0 || !evdevScratchBuf) return;
        for (const [evPath, info] of rawRemoteEvdevFds.entries()) {
            let guard = 0;
            while (guard++ < 16) {
                let bytesRead = 0;
                try {
                    bytesRead = fs.readSync(info.fd, evdevScratchBuf, 0, evdevScratchBuf.length, null);
                } catch (err) {
                    if (err && (err.code === 'EAGAIN' || err.code === 'EWOULDBLOCK')) break;
                    try { fs.closeSync(info.fd); } catch (e) {}
                    rawRemoteEvdevFds.delete(evPath);
                    break;
                }
                if (bytesRead <= 0) break;
                let offset = 0;
                while (offset + info.eventSize <= bytesRead) {
                    const type = evdevScratchBuf.readUInt16LE(offset + info.typeOff);
                    const code = evdevScratchBuf.readUInt16LE(offset + info.codeOff);
                    const value = evdevScratchBuf.readInt32LE(offset + info.valOff);
                    if (type === 1 && (value === 1 || (value === 2 && (code === 114 || code === 115)))) {
                        handleRawEvdevKey(code);
                    }
                    offset += info.eventSize;
                }
            }
        }
    }

    function closeAllRawRemoteEvdev() {
        for (const info of rawRemoteEvdevFds.values()) {
            try { fs.closeSync(info.fd); } catch (e) {}
        }
        rawRemoteEvdevFds.clear();
    }

    function syncLinuxRemoteEvdev() {
        if (!fs) return;
        const osDevs = scanSystemControllers();
        const activePaths = new Set();

        osDevs.forEach(dev => {
            if (dev.deviceKind !== 'remote' || !Array.isArray(dev.eventDevices)) return;
            dev.eventDevices.forEach(evPath => {
                activePaths.add(evPath);
                if (rawRemoteEvdevFds.has(evPath)) return;
                try {
                    if (!fs.existsSync(evPath)) return;
                    const is64 = (typeof process !== 'undefined' && (process.arch === 'x64' || process.arch === 'arm64' || process.arch === 'ppc64' || process.arch === 's390x'));
                    const eventSize = is64 ? 24 : 16;
                    const typeOff = is64 ? 16 : 8;
                    const codeOff = is64 ? 18 : 10;
                    const valOff = is64 ? 20 : 12;

                    const fd = fs.openSync(evPath, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
                    rawRemoteEvdevFds.set(evPath, { fd, eventSize, typeOff, codeOff, valOff });
                } catch (e) {}
            });
        });

        // Clean up disconnected remote evdev fds
        for (const [evPath, info] of rawRemoteEvdevFds.entries()) {
            if (!activePaths.has(evPath)) {
                try { fs.closeSync(info.fd); } catch (e) {}
                rawRemoteEvdevFds.delete(evPath);
            }
        }
    }

    function handleRawEvdevKey(code) {
        if (nativePluginSuspended) {
            // While a native plugin (like Steam Link) is running fullscreen, keep physical TV remote Home & Volume active!
            if (code === 172 || code === 102 || code === 125 || code === 126) {
                try {
                    const { ipcRenderer } = require('electron');
                    ipcRenderer.invoke('stop-active-plugin');
                } catch (e) {}
            } else if (code === 115) {
                triggerDebouncedRemoteAction('volume-up');
            } else if (code === 114) {
                triggerDebouncedRemoteAction('volume-down');
            } else if (code === 113) {
                triggerDebouncedRemoteAction('volume-mute');
            }
            return;
        }

        const keyName = EVDEV_KEY_NAMES[code] || `EV_KEY_${code}`;
        emitEvent('remote-key', { key: keyName, code: keyName, timestamp: Date.now() });

        if (remoteRemapCaptureCallback) {
            const cb = remoteRemapCaptureCallback;
            remoteRemapCaptureCallback = null;
            playUiTone('confirm');
            cb(keyName);
            return;
        }

        const rmap = settings.remoteKeyMap || DEFAULT_REMOTE_KEY_MAP;

        // Check custom user-remapped EV_* keys first
        if (rmap.home === keyName) { triggerDebouncedRemoteAction('home'); return; }
        if (rmap.back === keyName) { triggerDebouncedRemoteAction('back'); return; }
        if (rmap.menu === keyName) { triggerDebouncedRemoteAction('menu'); return; }
        if (rmap.confirm === keyName) { triggerDebouncedRemoteAction('confirm'); return; }
        if (rmap.prevTab === keyName) { triggerDebouncedRemoteAction('prevTab'); return; }
        if (rmap.nextTab === keyName) { triggerDebouncedRemoteAction('nextTab'); return; }
        if (rmap.up === keyName) { dispatchDirection('up'); return; }
        if (rmap.down === keyName) { dispatchDirection('down'); return; }
        if (rmap.left === keyName) { dispatchDirection('left'); return; }
        if (rmap.right === keyName) { dispatchDirection('right'); return; }

        // Built-in handling for Linux TV Remote special evdev keys that X11/Chromium often drops
        if (code === 172 || code === 102 || code === 125 || code === 126) { // KEY_HOMEPAGE, KEY_HOME, KEY_LEFTMETA, KEY_RIGHTMETA
            triggerDebouncedRemoteAction('home');
        } else if (code === 158 || code === 174) { // KEY_BACK, KEY_EXIT
            triggerDebouncedRemoteAction('back');
        } else if (code === 139 || code === 358 || code === 438) { // KEY_MENU, KEY_INFO, KEY_CONTEXT_MENU
            triggerDebouncedRemoteAction('menu');
        } else if (code === 352 || code === 353) { // KEY_OK, KEY_SELECT
            triggerDebouncedRemoteAction('confirm');
        } else if (code === 402) { // KEY_CHANNELUP
            triggerDebouncedRemoteAction('prevTab');
        } else if (code === 403) { // KEY_CHANNELDOWN
            triggerDebouncedRemoteAction('nextTab');
        } else if (code === 115) { // KEY_VOLUMEUP
            triggerDebouncedRemoteAction('volume-up');
        } else if (code === 114) { // KEY_VOLUMEDOWN
            triggerDebouncedRemoteAction('volume-down');
        } else if (code === 113) { // KEY_MUTE
            triggerDebouncedRemoteAction('volume-mute');
        } else if (code === 164) { // KEY_PLAYPAUSE
            triggerDebouncedRemoteAction('playpause');
        }
    }

    function initMainRemoteIpc() {
        try {
            const { ipcRenderer } = require('electron');
            ipcRenderer.on('native-plugin-state', (_event, payload) => {
                nativePluginSuspended = !!(payload && payload.active);
                if (nativePluginEvdevTimer) {
                    clearInterval(nativePluginEvdevTimer);
                    nativePluginEvdevTimer = null;
                }
                if (nativePluginSuspended) {
                    // Poll USB TV remote evdev at 80ms while Electron window is hidden behind Steam Link
                    nativePluginEvdevTimer = setInterval(pollRawRemoteEvdev, 80);
                }
            });
            ipcRenderer.on('remote-nav-action', (_event, action) => {
                if (action === 'home') {
                    emitEvent('remote-key', { key: 'BrowserHome', code: 'BrowserHome', timestamp: Date.now() });
                    if (remoteRemapCaptureCallback) {
                        const cb = remoteRemapCaptureCallback;
                        remoteRemapCaptureCallback = null;
                        playUiTone('confirm');
                        cb('BrowserHome');
                        return;
                    }
                    triggerDebouncedRemoteAction('home');
                } else if (action === 'back') {
                    emitEvent('remote-key', { key: 'BrowserBack', code: 'BrowserBack', timestamp: Date.now() });
                    if (remoteRemapCaptureCallback) {
                        const cb = remoteRemapCaptureCallback;
                        remoteRemapCaptureCallback = null;
                        playUiTone('confirm');
                        cb('BrowserBack');
                        return;
                    }
                    triggerDebouncedRemoteAction('back');
                } else if (action === 'volume-up' || action === 'volume-down' || action === 'volume-mute') {
                    triggerDebouncedRemoteAction(action);
                }
            });

            let phoneCursorEl = null;
            let phoneCursorHideTimer = null;
            ipcRenderer.on('phone-cursor-move', (_event, pos) => {
                if (!pos || typeof pos.x !== 'number' || typeof pos.y !== 'number') return;
                if (!phoneCursorEl) {
                    phoneCursorEl = document.createElement('div');
                    phoneCursorEl.id = 'gp-phone-cursor';
                    phoneCursorEl.style.cssText = [
                        'position:fixed', 'top:0', 'left:0', 'width:18px', 'height:18px',
                        'margin-left:-9px', 'margin-top:-9px', 'border-radius:50%',
                        'background:rgba(255,255,255,0.92)', 'border:2px solid rgba(0,0,0,0.85)',
                        'box-shadow:0 2px 12px rgba(0,0,0,0.65)', 'pointer-events:none',
                        'z-index:999999', 'opacity:0', 'transition:opacity 0.18s ease, transform 0.08s ease'
                    ].join(';');
                    document.body.appendChild(phoneCursorEl);
                }
                let zoom = 1;
                try {
                    const { webFrame } = require('electron');
                    const z = webFrame.getZoomFactor();
                    if (z && z > 0) zoom = z;
                } catch (e) {}
                const cssX = pos.x / zoom;
                const cssY = pos.y / zoom;
                const scale = pos.click ? ' scale(0.78)' : '';
                phoneCursorEl.style.transform = `translate3d(${cssX}px, ${cssY}px, 0)${scale}`;
                phoneCursorEl.style.opacity = '1';
                clearTimeout(phoneCursorHideTimer);
                phoneCursorHideTimer = setTimeout(() => {
                    if (phoneCursorEl) phoneCursorEl.style.opacity = '0';
                }, 2600);
            });
        } catch (e) {}
    }

    function init() {
        injectControllerUI();
        scanSystemControllers(true);
        syncLinuxJoydevFallback();
        syncLinuxRemoteEvdev();
        window.addEventListener('keydown', handleRemoteKeyDown, true);
        window.addEventListener('contextmenu', handleRemoteContextMenu, true);
        // Replace ugly native OS/Electron <select> dropdown popups with our themed dark + gold picker on mouse click too
        window.addEventListener('mousedown', (e) => {
            if (e.button !== 0) return;
            const sel = e.target && e.target.closest ? e.target.closest('select') : null;
            if (sel && !sel.disabled) {
                e.preventDefault();
                openSelectPicker(sel);
            }
        }, true);
        window.addEventListener('beforeunload', () => {
            closeAllRawJoypads();
            closeAllRawRemoteEvdev();
        });
        initMainRemoteIpc();

        // Periodically check OS USB/Bluetooth input ports for newly plugged/paired Linux devices
        setInterval(() => {
            scanSystemControllers(true);
            syncLinuxJoydevFallback();
            syncLinuxRemoteEvdev();
        }, 4000);

        if (getAllActiveGamepads().length > 0) {
            setNavActive(true);
            setTimeout(() => ensureValidFocus(), 150);
        }

        requestAnimationFrame(pollLoop);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    // Public API for Settings UI and Page Hooks
    window.ControllerManager = {
        getSettings: () => Object.assign({}, settings, {
            buttonMap: Object.assign({}, settings.buttonMap),
            remoteKeyMap: Object.assign({}, settings.remoteKeyMap)
        }),
        updateSettings: saveSettings,
        resetButtonMap() {
            saveSettings({ buttonMap: Object.assign({}, DEFAULT_BUTTON_MAP) });
        },
        getDefaultButtonMap: () => Object.assign({}, DEFAULT_BUTTON_MAP),
        resetRemoteKeyMap() {
            saveSettings({ remoteKeyMap: Object.assign({}, DEFAULT_REMOTE_KEY_MAP) });
        },
        getDefaultRemoteKeyMap: () => Object.assign({}, DEFAULT_REMOTE_KEY_MAP),
        getConnectedControllers,
        scanSystemControllers: () => scanSystemControllers(true),
        getRawGamepads: getAllActiveGamepads,
        getGlyphs: getActiveGlyphs,
        triggerRumble,
        bluetooth: bluetoothManager,
        on: onEvent,
        focusFirst: ensureValidFocus,
        setFocus,
        captureNextButton(cb) {
            const pads = getAllActiveGamepads();
            prevRawButtonsForRemap = (pads[0] && pads[0].buttons) ? pads[0].buttons.map((_, i) => isButtonPressed(pads[0], i)) : [];
            remapCaptureCallback = cb;
        },
        cancelButtonCapture() {
            remapCaptureCallback = null;
        },
        captureNextRemoteKey(cb) {
            remoteRemapCaptureCallback = cb;
        },
        cancelRemoteKeyCapture() {
            remoteRemapCaptureCallback = null;
        },
        showToast
    };

    // Ensure background Clock / Alarm / Timer service runs across every page & streaming app
    if (!window.ClockService && typeof document !== 'undefined') {
        const injectClockService = () => {
            if (window.ClockService || document.querySelector('script[src*="clock-service.js"]')) return;
            const s = document.createElement('script');
            const prefix = window.__HOST_ROOT_PREFIX || ((window.location.pathname.includes('/clock/') || window.location.pathname.includes('/lists/')) ? '../' : '');
            s.src = window.location.pathname.includes('/clock/') ? 'clock-service.js' : `${prefix}clock/clock-service.js`;
            document.head.appendChild(s);
        };
        if (document.head) injectClockService();
        else window.addEventListener('DOMContentLoaded', injectClockService, { once: true });
    }
})();
