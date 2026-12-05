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
const TRAVEL_ROUTER_DIR = path.join(os.homedir(), '.config', 'streaming-device', 'plugins', 'travel-router');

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

function createPhoneRemoteServer(options = {}) {
    const port = Number(options.port) || DEFAULT_PORT;
    const onInput = typeof options.onInput === 'function' ? options.onInput : () => {};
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
