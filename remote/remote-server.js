/**
 * remote/remote-server.js
 * Zero-dependency HTTP + WebSocket Phone Remote server for StreamingDevice-Host.
 * - Serves the mobile remote UI (remote/remote.html)
 * - Accepts low-latency WebSocket (/ws) and HTTP POST (/api/input) control messages
 * - Uses host network-context.js to bind strictly to the LAN/AP IP when a router/hotspot
 *   plugin is active so the server is completely unreachable via WAN.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const qr = require('./qr');
const networkContext = require('../network-context');

const DEFAULT_PORT = 8787;
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const CONFIG_DIR = path.join(os.homedir(), '.config', 'streaming-device');
const SETTINGS_FILE = path.join(CONFIG_DIR, 'settings.json');
const REMOTE_AUTH_FILE = path.join(CONFIG_DIR, 'remote-auth.json');

function generateRemoteAuth() {
    const token = crypto.randomBytes(16).toString('hex');
    const codeNum = crypto.randomInt(0, 1000000);
    const pairingCode = String(codeNum).padStart(6, '0');
    return { token, pairingCode };
}

function loadOrCreateRemoteAuth() {
    try {
        if (fs.existsSync(REMOTE_AUTH_FILE)) {
            const parsed = JSON.parse(fs.readFileSync(REMOTE_AUTH_FILE, 'utf8'));
            if (parsed && typeof parsed.token === 'string' && parsed.token.length >= 16 &&
                typeof parsed.pairingCode === 'string' && /^\d{6}$/.test(parsed.pairingCode)) {
                return { token: parsed.token, pairingCode: parsed.pairingCode };
            }
        }
    } catch (e) {}
    return saveRemoteAuth(generateRemoteAuth());
}

function saveRemoteAuth(auth) {
    try {
        if (!fs.existsSync(CONFIG_DIR)) fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
        const tmp = `${REMOTE_AUTH_FILE}.tmp.${process.pid}`;
        fs.writeFileSync(tmp, JSON.stringify(auth, null, 2), { mode: 0o600 });
        fs.renameSync(tmp, REMOTE_AUTH_FILE);
    } catch (e) {}
    return auth;
}

function safeEqualString(a, b) {
    const bufA = Buffer.from(String(a || ''), 'utf8');
    const bufB = Buffer.from(String(b || ''), 'utf8');
    if (bufA.length !== bufB.length || bufA.length === 0) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

function parseCookies(cookieHeader) {
    const out = {};
    if (!cookieHeader || typeof cookieHeader !== 'string') return out;
    cookieHeader.split(';').forEach(part => {
        const idx = part.indexOf('=');
        if (idx <= 0) return;
        const k = part.slice(0, idx).trim();
        const v = part.slice(idx + 1).trim();
        if (k) out[k] = decodeURIComponent(v);
    });
    return out;
}

/**
 * Resolves the best LAN IP for phones to connect to using the shared host network context.
 * When a router/hotspot plugin is active, strictly targets the LAN/AP interface and isolates WAN.
 */
async function resolveNetworkInfo(port) {
    const ctx = await networkContext.getNetworkContext();
    const ip = ctx.remoteIp || '127.0.0.1';
    const iface = ctx.remoteIface || '';
    const url = `http://${ip}:${port}`;

    return {
        ip,
        iface,
        port,
        url,
        mode: ctx.mode,
        wanIface: ctx.wanIface || '',
        wanIp: ctx.wanIp || '',
        routerActive: ctx.routerActive,
        routerName: ctx.routerPluginName || 'Router / Hotspot',
        isolateWan: ctx.isolateWan,
        hasNetwork: ctx.hasRemoteNetwork,
        context: ctx
    };
}

// ==========================================
// Minimal RFC 6455 WebSocket helpers
// ==========================================
function wsSendFrame(socket, opcode, payloadBuf) {
    if (!socket || socket.destroyed) return;
    const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(String(payloadBuf || ''), 'utf8');
    const len = payload.length;
    let header;
    if (len < 126) {
        header = Buffer.alloc(2);
        header[0] = 0x80 | (opcode & 0x0f);
        header[1] = len;
    } else if (len < 65536) {
        header = Buffer.alloc(4);
        header[0] = 0x80 | (opcode & 0x0f);
        header[1] = 126;
        header.writeUInt16BE(len, 2);
    } else {
        header = Buffer.alloc(10);
        header[0] = 0x80 | (opcode & 0x0f);
        header[1] = 127;
        header.writeUInt32BE(0, 2);
        header.writeUInt32BE(len, 6);
    }
    try {
        socket.write(Buffer.concat([header, payload]));
    } catch (e) {}
}

function wsSendText(socket, objOrStr) {
    const str = typeof objOrStr === 'string' ? objOrStr : JSON.stringify(objOrStr);
    wsSendFrame(socket, 0x01, Buffer.from(str, 'utf8'));
}

function attachWebSocketClient(socket, clients, onMessage) {
    clients.add(socket);
    let buffer = Buffer.alloc(0);

    const cleanup = () => {
        clients.delete(socket);
    };
    socket.on('close', cleanup);
    socket.on('error', cleanup);
    socket.on('end', cleanup);

    socket.on('data', (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        while (buffer.length >= 2) {
            const firstByte = buffer[0];
            const secondByte = buffer[1];
            const opcode = firstByte & 0x0f;
            const masked = (secondByte & 0x80) !== 0;
            let payloadLen = secondByte & 0x7f;
            let offset = 2;

            if (payloadLen === 126) {
                if (buffer.length < 4) return;
                payloadLen = buffer.readUInt16BE(2);
                offset = 4;
            } else if (payloadLen === 127) {
                if (buffer.length < 10) return;
                const hi = buffer.readUInt32BE(2);
                const lo = buffer.readUInt32BE(6);
                payloadLen = hi * 4294967296 + lo;
                offset = 10;
            }

            if (payloadLen > 65536) {
                socket.destroy();
                return;
            }

            const maskLen = masked ? 4 : 0;
            if (buffer.length < offset + maskLen + payloadLen) return;

            let maskKey = null;
            if (masked) {
                maskKey = buffer.subarray(offset, offset + 4);
                offset += 4;
            }

            const payload = Buffer.from(buffer.subarray(offset, offset + payloadLen));
            buffer = buffer.subarray(offset + payloadLen);

            if (masked && maskKey) {
                for (let i = 0; i < payload.length; i++) {
                    payload[i] ^= maskKey[i & 3];
                }
            }

            if (opcode === 0x08) {
                // Close
                wsSendFrame(socket, 0x08, Buffer.alloc(0));
                socket.end();
                return;
            } else if (opcode === 0x09) {
                // Ping -> Pong
                wsSendFrame(socket, 0x0a, payload);
            } else if (opcode === 0x01) {
                try {
                    const msg = JSON.parse(payload.toString('utf8'));
                    if (msg && msg.type === 'ping') {
                        wsSendText(socket, { type: 'pong' });
                    } else if (typeof onMessage === 'function') {
                        onMessage(msg, socket);
                    }
                } catch (e) {}
            }
        }
    });

    wsSendText(socket, { type: 'hello', ok: true });
}

function readSettingsDisk(settingsPathOverride) {
    const file = settingsPathOverride || SETTINGS_FILE;
    try {
        if (fs.existsSync(file)) {
            const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (parsed && typeof parsed === 'object') return parsed;
        }
    } catch (e) {}
    return {};
}

function writeSettingsKeyDisk(key, valStr, settingsPathOverride) {
    const file = settingsPathOverride || SETTINGS_FILE;
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const data = readSettingsDisk(file);
    data[key] = String(valStr);
    const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
}

function getReservationsBundle(settingsPathOverride) {
    const disk = readSettingsDisk(settingsPathOverride);
    let reservations = [];
    try {
        const parsed = JSON.parse(disk.device_reservations_v1 || '[]');
        if (Array.isArray(parsed)) reservations = parsed;
    } catch (e) {}

    let profiles = [];
    try {
        const parsed = JSON.parse(disk.streaming_profiles_v1 || '[]');
        if (Array.isArray(parsed)) {
            profiles = parsed.map(p => ({ id: p.id, name: p.name, color: p.color || '#38bdf8' }));
        }
    } catch (e) {}

    const activeProfileId = disk.streaming_active_profile_v1 || (profiles[0] && profiles[0].id) || 'default';
    const timeFormat = disk.system_time_format || '12h';
    return { reservations, profiles, activeProfileId, timeFormat };
}

function parseResRangeMs(dateStr, startStr, endStr, allDay) {
    if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
    const isAllDay = Boolean(allDay || (startStr === '00:00' && endStr === '23:59'));
    const sStr = isAllDay ? '00:00' : String(startStr || '').slice(0, 5);
    const eStr = isAllDay ? '23:59' : String(endStr || '').slice(0, 5);
    if (!/^\d{2}:\d{2}$/.test(sStr) || !/^\d{2}:\d{2}$/.test(eStr)) return null;
    const startMs = new Date(`${dateStr}T${sStr}:00`).getTime();
    const endMs = isAllDay
        ? new Date(`${dateStr}T23:59:59.999`).getTime()
        : new Date(`${dateStr}T${eStr}:00`).getTime();
    if (isNaN(startMs) || isNaN(endMs) || endMs <= startMs) return null;
    return { startMs, endMs, startTime: sStr, endTime: eStr, allDay: isAllDay };
}

function readJsonBody(req, maxBytes = 32768) {
    return new Promise((resolve, reject) => {
        let body = '';
        req.on('data', chunk => {
            body += chunk.toString('utf8');
            if (body.length > maxBytes) {
                req.destroy();
                reject(new Error('Payload too large'));
            }
        });
        req.on('end', () => {
            try {
                resolve(JSON.parse(body || '{}'));
            } catch (e) {
                reject(new Error('Invalid JSON'));
            }
        });
        req.on('error', reject);
    });
}

const DEFAULT_APPS_FALLBACK = {
    movies_tv: [
        { id: 'jellyfin', name: 'Jellyfin', url: 'viewer.html?url=https://library.rowenetwork.com', brand: '#8B51A5' },
        { id: 'youtube', name: 'YouTube', url: 'viewer.html?url=https://www.youtube.com/tv&ua=tv', brand: '#FF0000' },
        { id: 'netflix', name: 'Netflix', url: 'viewer.html?url=https://www.netflix.com', brand: '#E50914' },
        { id: 'hulu', name: 'Hulu', url: 'viewer.html?url=https://www.hulu.com', brand: '#1CE783' },
        { id: 'max', name: 'Max', url: 'viewer.html?url=https://www.max.com', brand: '#022CE7' },
        { id: 'disneyplus', name: 'Disney+', url: 'viewer.html?url=https://www.disneyplus.com', brand: '#113CCF' },
        { id: 'primevideo', name: 'Prime Video', url: 'viewer.html?url=https://www.primevideo.com', brand: '#00A8E1' },
        { id: 'appletv', name: 'Apple TV+', url: 'viewer.html?url=https://tv.apple.com', brand: '#FFFFFF' },
        { id: 'peacock', name: 'Peacock', url: 'viewer.html?url=https://www.peacocktv.com', brand: '#FFFFFF' },
        { id: 'paramountplus', name: 'Paramount+', url: 'viewer.html?url=https://www.paramountplus.com', brand: '#0064FF' }
    ],
    live: [
        { id: 'youtubetv', name: 'YouTube TV', url: 'viewer.html?url=https://tv.youtube.com', brand: '#FF0000' },
        { id: 'plutotv_live', name: 'Pluto TV', url: 'viewer.html?url=https://pluto.tv', brand: '#F5D211' },
        { id: 'tubi_live', name: 'Tubi', url: 'viewer.html?url=https://tubitv.com/live', brand: '#FA382F' },
        { id: 'espn_live', name: 'ESPN', url: 'viewer.html?url=https://www.espn.com/watch/', brand: '#CC0000' },
        { id: 'twitch_live', name: 'Twitch', url: 'viewer.html?url=https://www.twitch.tv', brand: '#9146FF' }
    ],
    music: [
        { id: 'spotify', name: 'Spotify', url: 'viewer.html?url=https://open.spotify.com', brand: '#1DB954' },
        { id: 'ytmusic', name: 'YouTube Music', url: 'viewer.html?url=https://music.youtube.com', brand: '#FF0000' },
        { id: 'applemusic', name: 'Apple Music', url: 'viewer.html?url=https://music.apple.com', brand: '#FA243C' }
    ],
    gaming: [
        { id: 'xcloud', name: 'Xbox Cloud', url: 'viewer.html?url=https://www.xbox.com/play', brand: '#107C10' },
        { id: 'geforcenow', name: 'GeForce NOW', url: 'viewer.html?url=https://play.geforcenow.com', brand: '#76B900' }
    ],
    utilities: [
        { id: 'chrome', name: 'Web Browser', url: 'viewer.html?url=https://www.google.com', brand: '#38BDF8' },
        { id: 'stats', name: 'Live Sports', url: 'stats/stats.html', brand: '#EF4444' },
        { id: 'lists', name: 'Lists', url: 'lists/lists.html', brand: '#34D399' },
        { id: 'clock', name: 'Clock', url: 'clock/clock.html', brand: '#A78BFA' },
        { id: 'settings', name: 'Settings', url: 'settings.html', brand: '#FFFFFF' }
    ]
};

function getAppsBundle(settingsPathOverride) {
    const disk = readSettingsDisk(settingsPathOverride);
    const activeId = disk.streaming_active_profile_v1 || 'default';
    const key = activeId === 'default' ? 'streaming_pc_apps_v3' : `streaming_pc_apps_v3_${activeId}`;
    let appData = null;
    try {
        if (disk[key]) appData = JSON.parse(disk[key]);
    } catch (e) {}
    if (!appData || typeof appData !== 'object') {
        appData = DEFAULT_APPS_FALLBACK;
    }
    const sections = [
        { key: 'movies_tv', title: 'Movies & TV', items: Array.isArray(appData.movies_tv) ? appData.movies_tv : DEFAULT_APPS_FALLBACK.movies_tv },
        { key: 'live', title: 'Live TV', items: Array.isArray(appData.live) ? appData.live : DEFAULT_APPS_FALLBACK.live },
        { key: 'music', title: 'Music & Audio', items: Array.isArray(appData.music) ? appData.music : DEFAULT_APPS_FALLBACK.music },
        { key: 'gaming', title: 'Cloud Gaming', items: Array.isArray(appData.gaming) ? appData.gaming : DEFAULT_APPS_FALLBACK.gaming },
        { key: 'utilities', title: 'Utilities', items: Array.isArray(appData.utilities) ? appData.utilities : DEFAULT_APPS_FALLBACK.utilities }
    ].map(sec => ({
        key: sec.key,
        title: sec.title,
        items: sec.items.map(a => ({ id: a.id, name: a.name, url: a.url, brand: a.brand || '#ffffff' }))
    }));
    return { activeProfileId: activeId, sections };
}

function getAlarmsBundle(settingsPathOverride) {
    const disk = readSettingsDisk(settingsPathOverride);
    let alarms = [];
    try {
        const parsed = JSON.parse(disk.clock_alarms_v1 || '[]');
        if (Array.isArray(parsed)) {
            alarms = parsed.filter(a => a && typeof a.time === 'string' && /^\d{2}:\d{2}$/.test(a.time)).map(a => ({
                id: String(a.id || `alm_${Math.random().toString(36).slice(2, 8)}`),
                time: a.time,
                enabled: a.enabled !== false,
                lastFiredKey: String(a.lastFiredKey || '')
            })).sort((a, b) => a.time.localeCompare(b.time));
        }
    } catch (e) {}
    const timeFormat = disk.system_time_format || '12h';
    return { alarms, timeFormat };
}

function createPhoneRemoteServer(options = {}) {
    const port = Number(options.port) || DEFAULT_PORT;
    const onInput = typeof options.onInput === 'function' ? options.onInput : () => {};
    const onReservationsChanged = typeof options.onReservationsChanged === 'function' ? options.onReservationsChanged : () => {};
    const onStorageKeyChanged = typeof options.onStorageKeyChanged === 'function' ? options.onStorageKeyChanged : () => {};
    const onLaunchUrl = typeof options.onLaunchUrl === 'function' ? options.onLaunchUrl : async () => ({ ok: false, error: 'Unsupported' });
    const onPowerAction = typeof options.onPowerAction === 'function' ? options.onPowerAction : async () => ({ ok: false, error: 'Unsupported' });
    const getSleepTimerState = typeof options.getSleepTimerState === 'function' ? options.getSleepTimerState : () => ({ active: false, endTimeMs: 0, remainingMs: 0 });
    const setSleepTimer = typeof options.setSleepTimer === 'function' ? options.setSleepTimer : () => ({ active: false, endTimeMs: 0, remainingMs: 0 });
    const isLoggedIn = typeof options.isLoggedIn === 'function' ? options.isLoggedIn : () => true;
    const isPluginLoaded = typeof options.isPluginLoaded === 'function' ? options.isPluginLoaded : () => false;
    const invokePlugin = typeof options.invokePlugin === 'function' ? options.invokePlugin : async () => ({ ok: false, error: 'Unsupported' });
    const onNetworkContextUpdate = typeof options.onNetworkContextUpdate === 'function' ? options.onNetworkContextUpdate : () => {};
    const settingsFile = options.settingsFile || SETTINGS_FILE;
    const htmlPath = path.join(__dirname, 'remote.html');
    const clients = new Set();
    const openSockets = new Set();
    const pairFailByIp = new Map();
    let remoteAuth = loadOrCreateRemoteAuth();
    let actualPort = port;
    let started = false;
    let currentBindHost = null;
    let rebinding = false;
    let cachedNetInfo = null;
    let netRefreshTimer = null;

    function normalizeIp(addr) {
        if (!addr) return '';
        return String(addr).replace(/^::ffff:/i, '');
    }

    function isOriginAllowed(req) {
        const origin = req && req.headers && req.headers.origin;
        if (!origin) return true;
        try {
            const parsed = new URL(origin);
            const reqHost = String((req.headers && req.headers.host) || '').trim().toLowerCase();
            return Boolean(reqHost && parsed.host.toLowerCase() === reqHost);
        } catch (e) {
            return false;
        }
    }

    function extractTokenFromReq(req) {
        const headerToken = req && req.headers && req.headers['x-remote-token'];
        if (typeof headerToken === 'string' && headerToken.trim()) return headerToken.trim();
        const cookies = parseCookies(req && req.headers && req.headers.cookie);
        if (cookies.sd_remote_token) return cookies.sd_remote_token;
        try {
            const qs = (req.url || '').split('?')[1] || '';
            const sp = new URLSearchParams(qs);
            const qTok = sp.get('token');
            if (qTok) return qTok.trim();
        } catch (e) {}
        return '';
    }

    function isRequestAuthorized(req) {
        const supplied = extractTokenFromReq(req);
        return safeEqualString(supplied, remoteAuth.token);
    }

    function rotateAuth() {
        remoteAuth = saveRemoteAuth(generateRemoteAuth());
        for (const s of clients) {
            try { s.destroy(); } catch (e) {}
        }
        clients.clear();
        return remoteAuth;
    }

    function getDesiredBindHost(netInfo) {
        if (netInfo && netInfo.isolateWan) {
            // Strictly bind to the router LAN IP (or fail-closed to loopback until LAN IP is up)
            return (netInfo.hasNetwork && netInfo.ip && netInfo.ip !== '127.0.0.1')
                ? netInfo.ip
                : '127.0.0.1';
        }
        return '0.0.0.0';
    }

    function isSocketAllowed(socket) {
        if (!cachedNetInfo || !cachedNetInfo.isolateWan) {
            return true;
        }
        const localIp = normalizeIp(socket && socket.localAddress);
        if (!localIp) return false;
        if (cachedNetInfo.wanIp && localIp === cachedNetInfo.wanIp) return false;
        if (localIp === '127.0.0.1' || localIp === '::1') return true;
        return Boolean(cachedNetInfo.hasNetwork && cachedNetInfo.ip && localIp === cachedNetInfo.ip);
    }

    function listenOnHost(targetPort, bindHost, retriesLeft = 0) {
        return new Promise((resolve) => {
            const onErr = (err) => {
                if (err && err.code === 'EADDRINUSE' && retriesLeft > 0) {
                    listenOnHost(targetPort + 1, bindHost, retriesLeft - 1).then(resolve);
                } else if (err && err.code === 'EADDRNOTAVAIL' && bindHost !== '127.0.0.1' && bindHost !== '0.0.0.0') {
                    // Fail-closed to loopback if LAN IP disappeared mid-rebind
                    listenOnHost(targetPort, '127.0.0.1', 0).then(resolve);
                } else {
                    console.warn(`Phone remote server listen error (${bindHost}:${targetPort}):`, err && err.message);
                    resolve({ ok: false, error: err && err.message });
                }
            };
            server.once('error', onErr);
            server.listen(targetPort, bindHost, () => {
                server.removeListener('error', onErr);
                actualPort = targetPort;
                currentBindHost = bindHost;
                resolve({ ok: true, port: actualPort, bindHost });
            });
        });
    }

    async function rebindIfNeeded(netInfo) {
        if (!started || rebinding) return;
        const desiredHost = getDesiredBindHost(netInfo);
        if (desiredHost === currentBindHost) return;

        rebinding = true;
        try {
            for (const s of openSockets) {
                try { s.destroy(); } catch (e) {}
            }
            openSockets.clear();
            clients.clear();

            await new Promise((resolve) => {
                try {
                    server.close(() => resolve());
                } catch (e) {
                    resolve();
                }
            });

            if (started) {
                await listenOnHost(actualPort, desiredHost, 0);
            }
        } finally {
            rebinding = false;
        }
    }

    async function refreshCachedNetInfo() {
        try {
            cachedNetInfo = await resolveNetworkInfo(actualPort);
            try { onNetworkContextUpdate(cachedNetInfo.context); } catch (e) {}
            if (cachedNetInfo && cachedNetInfo.isolateWan) {
                for (const s of clients) {
                    if (!isSocketAllowed(s)) {
                        try { s.destroy(); } catch (e) {}
                    }
                }
            }
            await rebindIfNeeded(cachedNetInfo);
        } catch (e) {}
        return cachedNetInfo;
    }

    const server = http.createServer((req, res) => {
        if (!isSocketAllowed(req.socket)) {
            try { req.socket.destroy(); } catch (e) {}
            return;
        }
        const urlPath = (req.url || '/').split('?')[0];

        if (req.method === 'GET' && (urlPath === '/' || urlPath === '/index.html' || urlPath === '/remote')) {
            try {
                const html = fs.readFileSync(htmlPath, 'utf8');
                const headers = {
                    'Content-Type': 'text/html; charset=utf-8',
                    'Cache-Control': 'no-store'
                };
                if (isRequestAuthorized(req)) {
                    headers['Set-Cookie'] = `sd_remote_token=${encodeURIComponent(remoteAuth.token)}; Path=/; SameSite=Strict; HttpOnly`;
                }
                res.writeHead(200, headers);
                res.end(html);
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'text/plain' });
                res.end('Remote UI not found');
            }
            return;
        }

        // Reject cross-origin browser requests on all mutating API routes (CSRF defense)
        if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method) && !isOriginAllowed(req)) {
            res.writeHead(403, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Cross-origin request blocked' }));
            return;
        }

        // Public pairing endpoint: exchange 6-digit TV code for full token (rate-limited per client IP)
        if (req.method === 'POST' && urlPath === '/api/pair') {
            const clientIp = normalizeIp(req.socket && req.socket.remoteAddress) || 'unknown';
            const rec = pairFailByIp.get(clientIp) || { fails: 0, lockedUntil: 0 };
            if (rec.lockedUntil > Date.now()) {
                const waitSec = Math.ceil((rec.lockedUntil - Date.now()) / 1000);
                res.writeHead(429, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: `Too many attempts. Try again in ${waitSec}s.` }));
                return;
            }
            readJsonBody(req, 4096).then((body) => {
                const code = String(body.code || '').replace(/\D/g, '').slice(0, 6);
                if (safeEqualString(code, remoteAuth.pairingCode)) {
                    pairFailByIp.delete(clientIp);
                    res.writeHead(200, {
                        'Content-Type': 'application/json',
                        'Cache-Control': 'no-store',
                        'Set-Cookie': `sd_remote_token=${encodeURIComponent(remoteAuth.token)}; Path=/; SameSite=Strict; HttpOnly`
                    });
                    res.end(JSON.stringify({ ok: true, token: remoteAuth.token }));
                } else {
                    rec.fails += 1;
                    if (rec.fails >= 5) {
                        rec.lockedUntil = Date.now() + 30000;
                        rec.fails = 0;
                    }
                    pairFailByIp.set(clientIp, rec);
                    res.writeHead(401, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ ok: false, error: 'Incorrect 6-digit pairing code.' }));
                }
            }).catch(() => {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: 'Invalid request' }));
            });
            return;
        }

        // All other /api/* endpoints require valid pairing token
        if (urlPath.startsWith('/api/') && !isRequestAuthorized(req)) {
            res.writeHead(401, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify({ ok: false, authRequired: true, error: 'Pairing required. Scan the TV QR code or enter the 6-digit pairing code.' }));
            return;
        }

        if (req.method === 'GET' && urlPath === '/api/info') {
            resolveNetworkInfo(actualPort).then(info => {
                let deviceName = os.hostname() || 'Rowe TV';
                try {
                    const disk = readSettingsDisk(settingsFile);
                    const savedName = (disk.system_device_name || disk.system_cast_device_name || '').trim();
                    if (savedName) deviceName = savedName;
                } catch (e) {}
                res.writeHead(200, {
                    'Content-Type': 'application/json',
                    'Cache-Control': 'no-store'
                });
                res.end(JSON.stringify(Object.assign({}, info, { clients: clients.size, deviceName })));
            }).catch(() => {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false }));
            });
            return;
        }

        if (req.method === 'GET' && urlPath === '/api/reservations') {
            try {
                const bundle = getReservationsBundle(settingsFile);
                res.writeHead(200, {
                    'Content-Type': 'application/json',
                    'Cache-Control': 'no-store'
                });
                res.end(JSON.stringify(Object.assign({ ok: true }, bundle)));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: 'Failed to load reservations' }));
            }
            return;
        }

        if (req.method === 'POST' && urlPath === '/api/reservations') {
            readJsonBody(req).then((body) => {
                const bundle = getReservationsBundle(settingsFile);
                const list = bundle.reservations;
                const title = String(body.title || '').trim().slice(0, 60);
                const date = String(body.date || '').trim();
                const allDay = Boolean(body.allDay);
                const notes = String(body.notes || '').trim().slice(0, 200);
                const editId = body.id ? String(body.id).trim() : null;

                if (!title) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ ok: false, error: 'Please enter a title.' }));
                    return;
                }

                const range = parseResRangeMs(date, body.startTime, body.endTime, allDay);
                if (!range) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ ok: false, error: 'End time must be after start time.' }));
                    return;
                }

                const conflict = list.find(r => {
                    if (!r || (editId && r.id === editId)) return false;
                    const rr = parseResRangeMs(r.date, r.startTime, r.endTime, r.allDay);
                    return rr && range.startMs < rr.endMs && range.endMs > rr.startMs;
                });
                if (conflict) {
                    res.writeHead(409, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ ok: false, error: `Conflicts with "${conflict.title}" (${conflict.owner || 'Reserved'}).` }));
                    return;
                }

                const requestedOwnerId = String(body.ownerId || '').trim();
                const matchedProfile = bundle.profiles.find(p => p.id === requestedOwnerId)
                    || bundle.profiles.find(p => p.id === bundle.activeProfileId)
                    || bundle.profiles[0]
                    || null;
                const ownerName = String(body.owner || (matchedProfile && matchedProfile.name) || 'Default').trim().slice(0, 24);
                const ownerId = (matchedProfile && matchedProfile.id) || requestedOwnerId || 'default';
                const ownerColor = (matchedProfile && matchedProfile.color) || String(body.ownerColor || '#38bdf8');

                let savedItem = null;
                if (editId) {
                    const idx = list.findIndex(r => r && r.id === editId);
                    if (idx >= 0) {
                        savedItem = Object.assign({}, list[idx], {
                            title,
                            owner: ownerName,
                            ownerId,
                            ownerColor,
                            date,
                            startTime: range.startTime,
                            endTime: range.endTime,
                            allDay: range.allDay,
                            notes
                        });
                        list[idx] = savedItem;
                    }
                }
                if (!savedItem) {
                    savedItem = {
                        id: 'res_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
                        title,
                        owner: ownerName,
                        ownerId,
                        ownerColor,
                        date,
                        startTime: range.startTime,
                        endTime: range.endTime,
                        allDay: range.allDay,
                        notes,
                        createdAt: Date.now()
                    };
                    list.push(savedItem);
                }

                const serialized = JSON.stringify(list);
                writeSettingsKeyDisk('device_reservations_v1', serialized, settingsFile);
                onReservationsChanged(serialized);

                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, reservation: savedItem, reservations: list }));
            }).catch((err) => {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: err.message || 'Invalid request' }));
            });
            return;
        }

        if (req.method === 'DELETE' && urlPath.startsWith('/api/reservations/')) {
            try {
                const targetId = decodeURIComponent(urlPath.slice('/api/reservations/'.length)).trim();
                const bundle = getReservationsBundle(settingsFile);
                const nextList = bundle.reservations.filter(r => r && r.id !== targetId);
                const serialized = JSON.stringify(nextList);
                writeSettingsKeyDisk('device_reservations_v1', serialized, settingsFile);
                onReservationsChanged(serialized);

                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, reservations: nextList }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: 'Failed to delete reservation' }));
            }
            return;
        }

        if (req.method === 'GET' && urlPath === '/api/apps') {
            try {
                const bundle = getAppsBundle(settingsFile);
                res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                res.end(JSON.stringify(Object.assign({ ok: true, loggedIn: Boolean(isLoggedIn()) }, bundle)));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: 'Failed to load apps' }));
            }
            return;
        }

        if (req.method === 'POST' && urlPath === '/api/launch') {
            if (!isLoggedIn()) {
                res.writeHead(403, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, locked: true, error: 'Please sign in on the TV first.' }));
                return;
            }
            readJsonBody(req).then(async (body) => {
                const rawUrl = String(body.url || '').trim();
                if (!rawUrl) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ ok: false, error: 'Missing URL' }));
                    return;
                }
                const result = await onLaunchUrl({ url: rawUrl, name: String(body.name || '').trim() });
                const status = result && result.ok ? 200 : (result && result.locked ? 403 : 400);
                res.writeHead(status, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(result || { ok: false }));
            }).catch((err) => {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: err.message || 'Invalid request' }));
            });
            return;
        }

        if (req.method === 'GET' && urlPath === '/api/alarms') {
            try {
                const bundle = getAlarmsBundle(settingsFile);
                const sleepTimer = getSleepTimerState();
                res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                res.end(JSON.stringify(Object.assign({ ok: true, sleepTimer }, bundle)));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: 'Failed to load alarms' }));
            }
            return;
        }

        if (req.method === 'POST' && urlPath === '/api/alarms') {
            readJsonBody(req).then((body) => {
                const time = String(body.time || '').trim().slice(0, 5);
                if (!/^\d{2}:\d{2}$/.test(time)) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ ok: false, error: 'Invalid time format (HH:MM).' }));
                    return;
                }
                const bundle = getAlarmsBundle(settingsFile);
                const list = bundle.alarms;
                const existing = list.find(a => a.time === time);
                if (existing) {
                    existing.enabled = true;
                    existing.lastFiredKey = '';
                } else {
                    list.push({
                        id: `alm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                        time,
                        enabled: true,
                        lastFiredKey: ''
                    });
                    list.sort((a, b) => a.time.localeCompare(b.time));
                }
                const serialized = JSON.stringify(list);
                writeSettingsKeyDisk('clock_alarms_v1', serialized, settingsFile);
                onStorageKeyChanged('clock_alarms_v1', serialized);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, alarms: list }));
            }).catch((err) => {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: err.message || 'Invalid request' }));
            });
            return;
        }

        if (req.method === 'PATCH' && urlPath.startsWith('/api/alarms/')) {
            const targetId = decodeURIComponent(urlPath.slice('/api/alarms/'.length)).trim();
            readJsonBody(req).then((body) => {
                const bundle = getAlarmsBundle(settingsFile);
                const item = bundle.alarms.find(a => a.id === targetId);
                if (!item) {
                    res.writeHead(404, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ ok: false, error: 'Alarm not found' }));
                    return;
                }
                item.enabled = Boolean(body.enabled);
                if (item.enabled) item.lastFiredKey = '';
                const serialized = JSON.stringify(bundle.alarms);
                writeSettingsKeyDisk('clock_alarms_v1', serialized, settingsFile);
                onStorageKeyChanged('clock_alarms_v1', serialized);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, alarms: bundle.alarms }));
            }).catch((err) => {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: err.message || 'Invalid request' }));
            });
            return;
        }

        if (req.method === 'DELETE' && urlPath.startsWith('/api/alarms/')) {
            try {
                const targetId = decodeURIComponent(urlPath.slice('/api/alarms/'.length)).trim();
                const bundle = getAlarmsBundle(settingsFile);
                const nextList = bundle.alarms.filter(a => a.id !== targetId);
                const serialized = JSON.stringify(nextList);
                writeSettingsKeyDisk('clock_alarms_v1', serialized, settingsFile);
                onStorageKeyChanged('clock_alarms_v1', serialized);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, alarms: nextList }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: 'Failed to delete alarm' }));
            }
            return;
        }

        if (req.method === 'GET' && urlPath === '/api/sleep-timer') {
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify(Object.assign({ ok: true }, getSleepTimerState())));
            return;
        }

        if (req.method === 'POST' && urlPath === '/api/sleep-timer') {
            readJsonBody(req).then((body) => {
                const minutes = body.cancel ? 0 : Math.max(0, Math.min(480, Number(body.minutes) || 0));
                const state = setSleepTimer(minutes);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(Object.assign({ ok: true }, state)));
            }).catch((err) => {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: err.message || 'Invalid request' }));
            });
            return;
        }

        if (req.method === 'GET' && urlPath === '/api/discord/status') {
            const installed = Boolean(isPluginLoaded('discord-stream'));
            if (!installed) {
                res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                res.end(JSON.stringify({ ok: true, installed: false, state: null }));
                return;
            }
            Promise.resolve(invokePlugin('discord-stream-get-state')).then((state) => {
                res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                res.end(JSON.stringify({ ok: true, installed: true, state: state || null }));
            }).catch((err) => {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, installed: true, error: err && err.message ? err.message : 'Failed' }));
            });
            return;
        }

        if (req.method === 'POST' && urlPath === '/api/discord/action') {
            if (!isPluginLoaded('discord-stream')) {
                res.writeHead(404, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: 'Discord Stream plugin is not installed.' }));
                return;
            }
            readJsonBody(req).then(async (body) => {
                const action = String(body.action || '').trim().toLowerCase();
                let result = { ok: false, error: 'Unknown Discord action' };
                if (action === 'ensure-bg') result = await invokePlugin('discord-stream-ensure-bg');
                else if (action === 'list-guilds') result = await invokePlugin('discord-stream-list-guilds');
                else if (action === 'list-channels') result = await invokePlugin('discord-stream-list-channels', String(body.guildId || ''));
                else if (action === 'connect') result = await invokePlugin('discord-stream-connect-channel', {
                    guildId: String(body.guildId || ''),
                    channelId: String(body.channelId || ''),
                    channelName: String(body.channelName || ''),
                    autoStream: Boolean(body.autoStream)
                });
                else if (action === 'go-live') result = await invokePlugin('discord-stream-go-live');
                else if (action === 'stop-stream') result = await invokePlugin('discord-stream-stop-stream');
                else if (action === 'mute') result = await invokePlugin('discord-stream-toggle-mute');
                else if (action === 'camera') result = await invokePlugin('discord-stream-toggle-camera');
                else if (action === 'deafen') result = await invokePlugin('discord-stream-toggle-deafen');
                else if (action === 'flyout') result = await invokePlugin('discord-stream-toggle-flyout', typeof body.expanded === 'boolean' ? body.expanded : undefined);
                else if (action === 'disconnect') result = await invokePlugin('discord-stream-disconnect');
                else if (action === 'open-page') result = await invokePlugin('discord-stream-open-page');

                const state = await invokePlugin('discord-stream-get-state').catch(() => null);
                res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                res.end(JSON.stringify(Object.assign({ ok: Boolean(result && result.ok) }, result || {}, { state })));
            }).catch((err) => {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: err && err.message ? err.message : 'Invalid request' }));
            });
            return;
        }

        if (req.method === 'POST' && urlPath === '/api/power') {
            readJsonBody(req).then(async (body) => {
                const action = String(body.action || '').trim().toLowerCase();
                if (!['shutdown', 'reload', 'reboot', 'restart'].includes(action)) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ ok: false, error: 'Invalid power action' }));
                    return;
                }
                const result = await onPowerAction(action);
                res.writeHead(result && result.ok ? 200 : 500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(result || { ok: false }));
            }).catch((err) => {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: err.message || 'Invalid request' }));
            });
            return;
        }

        if (req.method === 'POST' && urlPath === '/api/input') {
            let body = '';
            req.on('data', chunk => {
                body += chunk.toString('utf8');
                if (body.length > 16384) req.destroy();
            });
            req.on('end', () => {
                try {
                    const msg = JSON.parse(body || '{}');
                    onInput(msg);
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end('{"ok":true}');
                } catch (e) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    res.end('{"ok":false}');
                }
            });
            return;
        }

        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not found');
    });

    server.on('upgrade', (req, socket) => {
        if (!isSocketAllowed(socket) || !isOriginAllowed(req) || !isRequestAuthorized(req)) {
            try {
                socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
            } catch (e) {}
            socket.destroy();
            return;
        }
        const urlPath = (req.url || '/').split('?')[0];
        if (urlPath !== '/ws') {
            socket.destroy();
            return;
        }
        const key = req.headers['sec-websocket-key'];
        if (!key) {
            socket.destroy();
            return;
        }
        const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
        socket.write(
            'HTTP/1.1 101 Switching Protocols\r\n' +
            'Upgrade: websocket\r\n' +
            'Connection: Upgrade\r\n' +
            `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
        );
        socket.setNoDelay(true);
        attachWebSocketClient(socket, clients, (msg) => onInput(msg));
    });

    server.on('connection', (socket) => {
        openSockets.add(socket);
        socket.on('close', () => openSockets.delete(socket));
    });

    async function start() {
        if (started) {
            return { ok: true, port: actualPort, bindHost: currentBindHost };
        }
        // Resolve network context BEFORE listening so WAN is never exposed even briefly
        cachedNetInfo = await resolveNetworkInfo(port);
        try { onNetworkContextUpdate(cachedNetInfo.context); } catch (e) {}
        const initialHost = getDesiredBindHost(cachedNetInfo);

        const res = await listenOnHost(port, initialHost, 5);
        if (res.ok) {
            started = true;
            clearInterval(netRefreshTimer);
            netRefreshTimer = setInterval(refreshCachedNetInfo, 5000);
        }
        return res;
    }

    function stop() {
        clearInterval(netRefreshTimer);
        netRefreshTimer = null;
        started = false;
        currentBindHost = null;
        for (const s of openSockets) {
            try { s.destroy(); } catch (e) {}
        }
        openSockets.clear();
        for (const s of clients) {
            try { s.destroy(); } catch (e) {}
        }
        clients.clear();
        try { server.close(); } catch (e) {}
    }

    async function getInfo() {
        const net = (await refreshCachedNetInfo()) || (await resolveNetworkInfo(actualPort));
        const pairUrl = `${net.url}/?token=${encodeURIComponent(remoteAuth.token)}`;
        let qrSvg = '';
        try {
            qrSvg = qr.toSvg(pairUrl, { quietZone: 2, fg: '#000000', bg: '#ffffff' });
        } catch (e) {}
        const cleanNet = Object.assign({}, net);
        delete cleanNet.context;
        return Object.assign({
            ok: true,
            running: started,
            bindHost: currentBindHost,
            clients: clients.size,
            pairingCode: remoteAuth.pairingCode,
            qrSvg
        }, cleanNet);
    }

    return { start, stop, getInfo, rotateAuth, refreshNetwork: refreshCachedNetInfo, getClientCount: () => clients.size };
}

module.exports = {
    createPhoneRemoteServer,
    resolveNetworkInfo,
    DEFAULT_PORT
};
