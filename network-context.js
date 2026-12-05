/**
 * network-context.js
 * Single source of truth for StreamingDevice-Host network topology & router plugin state.
 * Completely plugin-agnostic: discovers active router/hotspot state via generic OS checks
 * (iw dev AP mode, NetworkManager shared connections, hostapd) merged with any optional
 * standardized plugin network state (~/.config/streaming-device/network-state.json or
 * plugin lifecycleScript.getNetworkState()).
 */
const os = require('os');
const { execFile } = require('child_process');
const plugins = require('./plugins');

const VIRTUAL_OR_VPN_RE = /^(lo|docker\d*|veth|br-[0-9a-f]{12}|virbr|cni|flannel|podman|tun\d*|tap\d*|wg\d*|ppp\d*|tailscale\d*|zt|utun)/i;
const VPN_IFACE_RE = /^(tun\d*|wg\d*)$/i;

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
        execFile(bin, args, { timeout, env: Object.assign({}, process.env, { LC_ALL: 'C' }) }, (err, stdout) => {
            resolve({ ok: !err, stdout: (stdout || '').toString() });
        });
    });
}

function splitNmcliLine(line) {
    const fields = [];
    let cur = '';
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '\\' && i + 1 < line.length && line[i + 1] === ':') {
            cur += ':';
            i++;
        } else if (ch === ':') {
            fields.push(cur);
            cur = '';
        } else {
            cur += ch;
        }
    }
    fields.push(cur);
    return fields;
}

function getAllIPv4Interfaces() {
    const raw = os.networkInterfaces();
    const list = [];
    for (const [name, addrs] of Object.entries(raw)) {
        if (VIRTUAL_OR_VPN_RE.test(name)) continue;
        for (const a of (addrs || [])) {
            if ((a.family === 'IPv4' || a.family === 4) && !a.internal && isUsableIPv4(a.address)) {
                list.push({
                    iface: name,
                    ip: a.address,
                    mac: a.mac && a.mac !== '00:00:00:00:00:00' ? a.mac.toUpperCase() : '',
                    isPrivate: isPrivateIPv4(a.address)
                });
            }
        }
    }
    return list;
}

function getIfaceIpv4(rawIfaces, dev) {
    if (!dev || !rawIfaces[dev]) return null;
    for (const a of rawIfaces[dev]) {
        if ((a.family === 'IPv4' || a.family === 4) && !a.internal && isUsableIPv4(a.address)) {
            return {
                ip: a.address,
                mac: a.mac && a.mac !== '00:00:00:00:00:00' ? a.mac.toUpperCase() : ''
            };
        }
    }
    return null;
}

async function detectDefaultRoute() {
    if (process.platform !== 'linux') return { iface: '', gateway: '--' };
    const res = await execCmd('ip', ['route', 'show', 'default'], 2500);
    if (!res.ok || !res.stdout.trim()) return { iface: '', gateway: '--' };
    const firstLine = res.stdout.trim().split('\n')[0];
    const gwMatch = firstLine.match(/default via\s+([0-9.]+)/);
    const devMatch = firstLine.match(/\bdev\s+(\S+)/);
    return {
        iface: devMatch ? devMatch[1] : '',
        gateway: gwMatch ? gwMatch[1] : '--'
    };
}

async function detectWirelessApAndNmConnections() {
    const apIfaces = [];
    let lanSsid = '';
    const activeConnsByDev = {};

    if (process.platform !== 'linux') {
        return { apIfaces, lanSsid, activeConnsByDev };
    }

    const [iwRes, nmConnRes] = await Promise.all([
        execCmd('iw', ['dev'], 2500),
        execCmd('nmcli', ['-t', '-f', 'NAME,TYPE,DEVICE', 'connection', 'show', '--active'], 3500)
    ]);

    if (iwRes.ok && iwRes.stdout) {
        let curIface = null;
        let curSsid = '';
        for (const line of iwRes.stdout.split('\n')) {
            const im = line.match(/^\s*Interface\s+(\S+)/);
            if (im) {
                curIface = im[1];
                curSsid = '';
            }
            const sm = line.match(/^\s*ssid\s+(.+)$/);
            if (sm) curSsid = sm[1].trim();
            const tm = line.match(/^\s*type\s+(\S+)/);
            if (tm && curIface && tm[1].toUpperCase() === 'AP') {
                if (!apIfaces.includes(curIface)) apIfaces.push(curIface);
                if (curSsid && !lanSsid) lanSsid = curSsid;
            }
        }
    }

    if (nmConnRes.ok && nmConnRes.stdout.trim()) {
        const lines = nmConnRes.stdout.trim().split('\n').filter(Boolean);
        for (const line of lines) {
            if (line.includes(':loopback:')) continue;
            const [cName, cType, cDev] = splitNmcliLine(line);
            if (cDev && cDev !== '--') {
                activeConnsByDev[cDev] = { name: cName, type: cType };
            }
        }
        for (const [dev, info] of Object.entries(activeConnsByDev)) {
            if (VIRTUAL_OR_VPN_RE.test(dev)) continue;
            const meth = await execCmd('nmcli', ['-g', 'ipv4.method', 'connection', 'show', info.name], 2500);
            if (meth.ok && meth.stdout.trim().toLowerCase() === 'shared') {
                if (!apIfaces.includes(dev)) apIfaces.push(dev);
                if (!lanSsid && info.name) lanSsid = info.name;
            }
        }
    }

    return { apIfaces, lanSsid, activeConnsByDev };
}

async function isApDaemonRunning() {
    if (process.platform !== 'linux') return false;
    const res = await execCmd('pgrep', ['-x', 'hostapd'], 2000);
    return !!(res.ok && res.stdout.trim());
}

/**
 * Computes the complete host network context, merging OS state with any router plugin's
 * published network state.
 */
async function getNetworkContext() {
    const rawIfaces = os.networkInterfaces();
    const usableIfaces = getAllIPv4Interfaces();

    const [pluginState, routeInfo, apAndNm, hostapdRunning] = await Promise.all([
        plugins.getPluginNetworkState(),
        detectDefaultRoute(),
        detectWirelessApAndNmConnections(),
        isApDaemonRunning()
    ]);

    const state = (pluginState && typeof pluginState === 'object') ? pluginState : {};
    const routerPlugin = plugins.getNetworkRouterPlugin(state.pluginId || null);

    const apIfaces = [...apAndNm.apIfaces];
    const stateLanIface = typeof state.lanIface === 'string' ? state.lanIface.trim() : '';
    const stateLanIp = typeof state.lanIp === 'string' && isUsableIPv4(state.lanIp.trim()) ? state.lanIp.trim() : '';
    const stateWanIface = typeof state.wanIface === 'string' ? state.wanIface.trim() : '';
    const stateVpnIface = typeof state.vpnIface === 'string' ? state.vpnIface.trim() : '';
    const stateLanSsid = typeof state.lanSsid === 'string' ? state.lanSsid.trim() : '';

    // Detect VPN tunnel (tun*, wg*)
    let vpnIface = '';
    let vpnIp = '';
    if (stateVpnIface) {
        const vInfo = getIfaceIpv4(rawIfaces, stateVpnIface);
        if (vInfo) {
            vpnIface = stateVpnIface;
            vpnIp = vInfo.ip;
        }
    }
    if (!vpnIface) {
        for (const dev of Object.keys(rawIfaces)) {
            if (VPN_IFACE_RE.test(dev)) {
                const vInfo = getIfaceIpv4(rawIfaces, dev);
                if (vInfo) {
                    vpnIface = dev;
                    vpnIp = vInfo.ip;
                    break;
                }
            }
        }
    }

    // Determine whether router/hotspot mode is currently active
    const osHotspotActive = hostapdRunning || apIfaces.length > 0;
    let routerActive = osHotspotActive;
    if (typeof state.active === 'boolean') {
        routerActive = state.active || osHotspotActive;
    }

    // Determine WAN interface (if default route goes through VPN tunnel, resolve underlying physical WAN)
    let wanIface = stateWanIface || routeInfo.iface || '';
    if (VPN_IFACE_RE.test(wanIface)) {
        const physicalWan = usableIfaces.find(x =>
            !apIfaces.includes(x.iface) &&
            x.iface !== stateLanIface
        );
        if (physicalWan) wanIface = physicalWan.iface;
    }
    // Never treat an active AP interface as WAN
    if (wanIface && apIfaces.includes(wanIface)) {
        const nonAp = usableIfaces.find(x => !apIfaces.includes(x.iface) && x.iface !== stateLanIface);
        wanIface = nonAp ? nonAp.iface : '';
    }

    // Determine LAN/Hotspot interface when router is active
    let lanMatch = null;
    if (routerActive) {
        // Priority 1: Explicit plugin-reported LAN interface
        if (stateLanIface) {
            lanMatch = usableIfaces.find(x => x.iface === stateLanIface) || null;
        }
        // Priority 2: Explicit plugin-reported LAN IP
        if (!lanMatch && stateLanIp) {
            lanMatch = usableIfaces.find(x => x.ip === stateLanIp) || null;
        }
        // Priority 3: OS-detected AP / shared hotspot interface
        if (!lanMatch) {
            for (const apDev of apIfaces) {
                const m = usableIfaces.find(x => x.iface === apDev);
                if (m) {
                    lanMatch = m;
                    break;
                }
            }
        }
        // Priority 4: Any private non-WAN interface while router is active
        if (!lanMatch) {
            const nonWan = usableIfaces.filter(x => x.isPrivate && x.iface !== wanIface);
            if (nonWan.length > 0) {
                const lanScore = (name) => {
                    if (/^(ap|uap|hotspot)/i.test(name)) return 100;
                    if (/^(br0|lan)/i.test(name)) return 90;
                    if (/^(wl|wlan)/i.test(name)) return 80;
                    if (/^(eth|en)/i.test(name)) return 70;
                    return 50;
                };
                nonWan.sort((a, b) => lanScore(b.iface) - lanScore(a.iface));
                lanMatch = nonWan[0];
            }
        }
    }

    const lanIface = (lanMatch && lanMatch.iface) || (routerActive ? (apIfaces[0] || stateLanIface || '') : '');
    const lanIp = (lanMatch && lanMatch.ip) || (routerActive ? stateLanIp : '');
    const lanMac = (lanMatch && lanMatch.mac) || '';
    const lanSsid = stateLanSsid || apAndNm.lanSsid || '';

    const wanInfo = wanIface ? getIfaceIpv4(rawIfaces, wanIface) : null;
    const wanIp = wanInfo ? wanInfo.ip : '';
    const wanMac = wanInfo ? wanInfo.mac : '';
    const wanConn = (wanIface && apAndNm.activeConnsByDev[wanIface]) ? apAndNm.activeConnsByDev[wanIface] : null;

    // Protected Wi-Fi interfaces that host Wi-Fi settings must never scan/disconnect
    const protectedSet = new Set(apIfaces);
    if (routerActive && lanIface) protectedSet.add(lanIface);
    if (Array.isArray(state.protectedWifiIfaces)) {
        state.protectedWifiIfaces.forEach(d => {
            if (typeof d === 'string' && d.trim()) protectedSet.add(d.trim());
        });
    }

    // By default, whenever router mode is active, isolate WAN so the device is inaccessible via WAN
    const isolateWan = routerActive && state.isolateWan !== false;

    // Resolve best Phone Remote target (strictly LAN when router is active)
    let remoteMatch = null;
    if (routerActive) {
        if (lanIp) {
            remoteMatch = { iface: lanIface, ip: lanIp };
        }
    } else {
        if (wanIface) {
            const defMatch = usableIfaces.find(x => x.iface === wanIface && x.isPrivate);
            if (defMatch) remoteMatch = defMatch;
        }
        if (!remoteMatch) {
            remoteMatch = usableIfaces.find(x => x.isPrivate) || usableIfaces[0] || null;
        }
    }

    const routerPluginName = (typeof state.pluginName === 'string' && state.pluginName.trim())
        ? state.pluginName.trim()
        : (routerPlugin ? routerPlugin.name : 'Router / Hotspot');

    return {
        routerPluginInstalled: Boolean(routerPlugin),
        routerPluginId: (routerPlugin && routerPlugin.id) || (typeof state.pluginId === 'string' ? state.pluginId : ''),
        routerPluginName,
        routerPluginPageUrl: (routerPlugin && routerPlugin.pageUrl) || '',
        routerActive,
        isolateWan,
        mode: routerActive ? 'router-lan' : 'lan',
        wanIface,
        wanIp,
        wanMac,
        wanGateway: routeInfo.gateway || '--',
        wanConn,
        lanIface,
        lanIp,
        lanMac,
        lanSsid,
        apIfaces,
        protectedWifiIfaces: Array.from(protectedSet),
        vpnIface,
        vpnIp,
        hasWanUplink: Boolean(wanIp),
        remoteIp: remoteMatch ? remoteMatch.ip : '127.0.0.1',
        remoteIface: remoteMatch ? remoteMatch.iface : '',
        hasRemoteNetwork: Boolean(remoteMatch)
    };
}

module.exports = {
    getNetworkContext,
    readNetworkStateFileSync: plugins.readNetworkStateFileSync,
    NETWORK_STATE_FILE: plugins.NETWORK_STATE_FILE,
    isPrivateIPv4,
    isUsableIPv4
};
