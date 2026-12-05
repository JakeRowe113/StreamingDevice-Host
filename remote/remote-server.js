/**
 * remote/remote-server.js
 * Zero-dependency HTTP + WebSocket Phone Remote server for StreamingDevice-Host.
 * - Serves the mobile remote UI (remote/remote.html)
 * - Accepts low-latency WebSocket (/ws) and HTTP POST (/api/input) control messages
 * - Smartly resolves the LAN IP (preferring Travel Router AP/LAN interface over WAN when installed/running)
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { execFile } = require('child_process');
const qr = require('./qr');

const DEFAULT_PORT = 8787;
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const CONFIG_DIR = path.join(os.homedir(), '.config', 'streaming-device');
const SETTINGS_FILE = path.join(CONFIG_DIR, 'settings.json');
const TRAVEL_ROUTER_DIR = path.join(CONFIG_DIR, 'plugins', 'travel-router');

const VIRTUAL_OR_VPN_RE = /^(lo|docker\d*|veth|br-[0-9a-f]{12}|virbr|cni|flannel|podman|tun\d*|tap\d*|wg\d*|ppp\d*|tailscale\d*|zt|utun)/i;

function isPrivateIPv4(ip) {
    if (!ip || typeof ip !== 'string') return false;
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some(n => isNaN(n) || n < 0 || n > 255)) return false;
    if (parts[0] === 10) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    return false;
}

function isUsableIPv4(ip) {
    if (!ip || typeof ip !== 'string') return false;
    if (ip.startsWith('127.') || ip.startsWith('169.254.') || ip === '0.0.0.0') return false;
    return /^\d{1,3}(\.\d{1,3}){3}$/.test(ip);
}

function execCmd(bin, args, timeout = 2500) {
    return new Promise((resolve) => {
        execFile(bin, args, { timeout }, (err, stdout) => {
            resolve({ ok: !err, stdout: (stdout || '').toString() });
        });
    });
}

function getAllIPv4Interfaces() {
    const raw = os.networkInterfaces();
    const list = [];
    for (const [name, addrs] of Object.entries(raw)) {
        if (VIRTUAL_OR_VPN_RE.test(name)) continue;
        for (const a of (addrs || [])) {
            if ((a.family === 'IPv4' || a.family === 4) && !a.internal && isUsableIPv4(a.address)) {
                list.push({ iface: name, ip: a.address, isPrivate: isPrivateIPv4(a.address) });
            }
        }
    }
    return list;
}

function isTravelRouterInstalled() {
    try {
        return fs.existsSync(TRAVEL_ROUTER_DIR) && (
            fs.existsSync(path.join(TRAVEL_ROUTER_DIR, 'installed.json')) ||
            fs.existsSync(path.join(TRAVEL_ROUTER_DIR, 'travel-router-helper.sh')) ||
            fs.readdirSync(TRAVEL_ROUTER_DIR).length > 0
        );
    } catch (e) {
        return false;
    }
}

function readTravelRouterConfigHints() {
    const hints = { iface: null, ip: null };
    const jsonCandidates = [
        path.join(TRAVEL_ROUTER_DIR, 'config.json'),
        path.join(TRAVEL_ROUTER_DIR, 'settings.json'),
        path.join(TRAVEL_ROUTER_DIR, 'state.json'),
        path.join(os.homedir(), '.config', 'streaming-device', 'travel-router.json')
    ];
    for (const p of jsonCandidates) {
        try {
            if (!fs.existsSync(p)) continue;
            const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
            if (!parsed || typeof parsed !== 'object') continue;
            const ifaceVal = parsed.lanInterface || parsed.lan_interface || parsed.apInterface || parsed.ap_interface || parsed.hotspotInterface || parsed.hotspot_interface;
            const ipVal = parsed.lanIp || parsed.lan_ip || parsed.apIp || parsed.ap_ip || parsed.gatewayIp || parsed.gateway || parsed.hotspotIp;
            if (!hints.iface && typeof ifaceVal === 'string' && ifaceVal.trim()) hints.iface = ifaceVal.trim();
            if (!hints.ip && typeof ipVal === 'string' && isUsableIPv4(ipVal.trim())) hints.ip = ipVal.trim();
        } catch (e) {}
    }

    const confCandidates = [
        path.join(TRAVEL_ROUTER_DIR, 'hostapd.conf'),
        path.join(TRAVEL_ROUTER_DIR, 'dnsmasq.conf'),
        '/etc/hostapd/hostapd.conf',
        '/etc/dnsmasq.d/travel-router.conf',
        '/tmp/travel-router-hostapd.conf',
        '/tmp/travel-router-dnsmasq.conf'
    ];
    for (const p of confCandidates) {
        try {
            if (!fs.existsSync(p)) continue;
            const txt = fs.readFileSync(p, 'utf8');
            if (!hints.iface) {
                const m = txt.match(/^\s*interface\s*=\s*([a-zA-Z0-9._-]+)/m);
                if (m) hints.iface = m[1].trim();
            }
            if (!hints.ip) {
                const m = txt.match(/^\s*listen-address\s*=\s*([0-9.]+)/m);
                if (m && isUsableIPv4(m[1])) hints.ip = m[1].trim();
            }
        } catch (e) {}
    }
    return hints;
}

async function detectDefaultWanInterface() {
    if (process.platform !== 'linux') return null;
    const res = await execCmd('ip', ['route', 'show', 'default']);
    if (!res.ok) return null;
    const m = res.stdout.match(/\bdev\s+(\S+)/);
    return m ? m[1] : null;
}

async function detectApInterfaces() {
    const apIfaces = [];
    if (process.platform !== 'linux') return apIfaces;

    // 1. Check `iw dev` for interfaces in AP mode
    const iw = await execCmd('iw', ['dev']);
    if (iw.ok && iw.stdout) {
        let curIface = null;
        for (const line of iw.stdout.split('\n')) {
            const im = line.match(/^\s*Interface\s+(\S+)/);
            if (im) curIface = im[1];
            const tm = line.match(/^\s*type\s+(\S+)/);
            if (tm && curIface && tm[1].toUpperCase() === 'AP') {
                if (!apIfaces.includes(curIface)) apIfaces.push(curIface);
            }
        }
    }

    // 2. Check NetworkManager for active `ipv4.method=shared` hotspot/LAN connections
    const nm = await execCmd('nmcli', ['-t', '-f', 'NAME,DEVICE', 'connection', 'show', '--active']);
    if (nm.ok && nm.stdout) {
        const lines = nm.stdout.split('\n').map(l => l.trim()).filter(Boolean);
        for (const line of lines) {
            const idx = line.lastIndexOf(':');
            if (idx <= 0) continue;
            const connName = line.slice(0, idx).replace(/\\:/g, ':');
            const dev = line.slice(idx + 1).trim();
            if (!dev || dev === '--' || VIRTUAL_OR_VPN_RE.test(dev)) continue;
            const meth = await execCmd('nmcli', ['-g', 'ipv4.method', 'connection', 'show', connName]);
            if (meth.ok && meth.stdout.trim().toLowerCase() === 'shared') {
                if (!apIfaces.includes(dev)) apIfaces.push(dev);
            }
        }
    }

    return apIfaces;
}

async function isRouterDaemonRunning() {
    if (process.platform !== 'linux') return false;
    const res = await execCmd('pgrep', ['-x', 'hostapd']);
    if (res.ok && res.stdout.trim()) return true;
    const dm = await execCmd('pgrep', ['-f', 'dnsmasq.*(travel|hotspot|ap0|uap0|wlan|br0)']);
    return !!(dm.ok && dm.stdout.trim());
}

/**
 * Resolves the best LAN IP for phones to connect to.
 * When Travel Router is installed/running, strictly prefers the LAN/AP interface over WAN.
 */
async function resolveNetworkInfo(port) {
    const ifaces = getAllIPv4Interfaces();
    const travelRouterInstalled = isTravelRouterInstalled();
    const [wanIface, apIfaces, daemonRunning] = await Promise.all([
        detectDefaultWanInterface(),
        detectApInterfaces(),
        isRouterDaemonRunning()
    ]);

    const hints = travelRouterInstalled ? readTravelRouterConfigHints() : { iface: null, ip: null };
    const travelRouterActive = daemonRunning || apIfaces.length > 0;

    let chosen = null;
    let mode = 'lan';

    // Priority 1: Active AP / NetworkManager shared hotspot interface (guaranteed Travel Router LAN)
    for (const apDev of apIfaces) {
        const match = ifaces.find(x => x.iface === apDev);
        if (match) {
            chosen = match;
            mode = 'travel-router-lan';
            break;
        }
    }

    // Priority 2: Explicit Travel Router config/hostapd/dnsmasq hint
    if (!chosen && (travelRouterInstalled || travelRouterActive)) {
        if (hints.iface) {
            const byIface = ifaces.find(x => x.iface === hints.iface);
            if (byIface) {
                chosen = byIface;
                mode = 'travel-router-lan';
            }
        }
        if (!chosen && hints.ip) {
            const byIp = ifaces.find(x => x.ip === hints.ip);
            if (byIp) {
                chosen = byIp;
                mode = 'travel-router-lan';
            }
        }
    }

    // Priority 3: Travel Router installed/running -> pick non-WAN private LAN interface (ap*, uap*, br*, lan*, secondary wlan/eth)
    if (!chosen && (travelRouterInstalled || travelRouterActive)) {
        const nonWan = ifaces.filter(x => x.isPrivate && x.iface !== wanIface);
        if (nonWan.length > 0) {
            const lanScore = (name) => {
                if (/^(ap|uap|hotspot)/i.test(name)) return 100;
                if (/^(br0|lan)/i.test(name)) return 90;
                if (/^(wl|wlan)/i.test(name)) return 80;
                if (/^(eth|en)/i.test(name)) return 70;
                return 50;
            };
            nonWan.sort((a, b) => lanScore(b.iface) - lanScore(a.iface));
            chosen = nonWan[0];
            mode = 'travel-router-lan';
        }
    }

    // Priority 4: Standard home network -> default route interface if private, else best private IPv4
    if (!chosen) {
        if (wanIface) {
            const defMatch = ifaces.find(x => x.iface === wanIface && x.isPrivate);
            if (defMatch) chosen = defMatch;
        }
        if (!chosen) {
            chosen = ifaces.find(x => x.isPrivate) || ifaces[0] || null;
        }
        mode = 'lan';
    }

    const ip = chosen ? chosen.ip : '127.0.0.1';
    const iface = chosen ? chosen.iface : '';
    const url = `http://${ip}:${port}`;

    return {
        ip,
        iface,
        port,
        url,
        mode,
        wanIface: wanIface || '',
        travelRouterInstalled,
        travelRouterActive: travelRouterActive || mode === 'travel-router-lan',
        hasNetwork: !!chosen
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
    const settingsFile = options.settingsFile || SETTINGS_FILE;
    const htmlPath = path.join(__dirname, 'remote.html');
    const clients = new Set();
    let actualPort = port;
    let started = false;

    const server = http.createServer((req, res) => {
        const urlPath = (req.url || '/').split('?')[0];

        if (req.method === 'GET' && (urlPath === '/' || urlPath === '/index.html' || urlPath === '/remote')) {
            try {
                const html = fs.readFileSync(htmlPath, 'utf8');
                res.writeHead(200, {
                    'Content-Type': 'text/html; charset=utf-8',
                    'Cache-Control': 'no-store'
                });
                res.end(html);
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'text/plain' });
                res.end('Remote UI not found');
            }
            return;
        }

        if (req.method === 'GET' && urlPath === '/api/info') {
            resolveNetworkInfo(actualPort).then(info => {
                res.writeHead(200, {
                    'Content-Type': 'application/json',
                    'Cache-Control': 'no-store'
                });
                res.end(JSON.stringify(Object.assign({}, info, { clients: clients.size })));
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

        if (req.method === 'POST' && urlPath === '/api/power') {
            readJsonBody(req).then(async (body) => {
                const action = String(body.action || '').trim().toLowerCase();
                if (!['sleep', 'reboot', 'shutdown', 'reload'].includes(action)) {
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

    function start() {
        return new Promise((resolve) => {
            if (started) {
                resolve({ ok: true, port: actualPort });
                return;
            }
            const tryListen = (p, retriesLeft) => {
                const onErr = (err) => {
                    if (err && err.code === 'EADDRINUSE' && retriesLeft > 0) {
                        tryListen(p + 1, retriesLeft - 1);
                    } else {
                        console.warn('Phone remote server listen error:', err && err.message);
                        resolve({ ok: false, error: err && err.message });
                    }
                };
                server.once('error', onErr);
                server.listen(p, '0.0.0.0', () => {
                    server.removeListener('error', onErr);
                    actualPort = p;
                    started = true;
                    resolve({ ok: true, port: actualPort });
                });
            };
            tryListen(port, 5);
        });
    }

    function stop() {
        for (const s of clients) {
            try { s.destroy(); } catch (e) {}
        }
        clients.clear();
        try { server.close(); } catch (e) {}
        started = false;
    }

    async function getInfo() {
        const net = await resolveNetworkInfo(actualPort);
        let qrSvg = '';
        try {
            qrSvg = qr.toSvg(net.url, { quietZone: 2, fg: '#000000', bg: '#ffffff' });
        } catch (e) {}
        return Object.assign({ ok: true, running: started, clients: clients.size, qrSvg }, net);
    }

    return { start, stop, getInfo, getClientCount: () => clients.size };
}

module.exports = {
    createPhoneRemoteServer,
    resolveNetworkInfo,
    DEFAULT_PORT
};
