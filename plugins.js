/**
 * plugins.js
 * Modular Plugin Manager for StreamingDevice-Host.
 * Manages optional native & system add-ons (starting with Valve's official Steam Link Flatpak)
 * with live install/uninstall log streaming and automatic Home Screen app integration.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');
const travelRouter = require('./travel-router');

const CONFIG_DIR = path.join(os.homedir(), '.config', 'streaming-device');
const PLUGINS_STATE_FILE = path.join(CONFIG_DIR, 'plugins.json');
const FLATHUB_URL = 'https://dl.flathub.org/repo/flathub.flatpakrepo';

const STEAM_LINK_APP_ID = 'com.valvesoftware.SteamLink';

const PLUGIN_CATALOG = [
    {
        id: 'steam-link',
        name: 'Steam Link',
        category: 'Gaming',
        version: 'Valve Official (Flathub)',
        author: 'Valve Corporation',
        description: 'Stream games from your gaming PC over your local network with Intel VA-API hardware decoding, PipeWire HDMI audio, and full USB/Bluetooth controller & rumble support.',
        logo: 'https://upload.wikimedia.org/wikipedia/commons/8/83/Steam_icon_logo.svg',
        brand: '#1b2838',
        tags: ['Gaming', 'Low-Latency Stream', 'Controller Ready'],
        homeApp: {
            id: 'plugin_steam_link',
            pluginId: 'steam-link',
            name: 'Steam Link',
            url: 'plugin://steam-link',
            brand: '#66c0f4',
            logo: 'https://upload.wikimedia.org/wikipedia/commons/8/83/Steam_icon_logo.svg'
        }
    },
    {
        id: 'travel-router',
        name: 'Travel Router (PIA VPN)',
        category: 'Networking & Security',
        version: 'OpenVPN + Kill Switch',
        author: 'Rowe Network',
        description: 'Turn your device into a secure mini travel router. Choose WAN & LAN interfaces, broadcast a custom WPA2 Wi-Fi SSID & password (or shared Ethernet LAN), and tunnel all connected devices through Private Internet Access VPN with a strict Kill Switch.',
        svgIcon: 'router',
        brand: '#2ed573',
        tags: ['PIA VPN Tunnel', 'Wi-Fi Hotspot', 'Kill Switch'],
        pageUrl: 'travel-router.html',
        homeApp: {
            id: 'plugin_travel_router',
            pluginId: 'travel-router',
            name: 'Travel Router',
            url: 'travel-router.html',
            brand: '#2ed573',
            svgIcon: 'router'
        }
    }
];

function loadPluginState() {
    try {
        if (fs.existsSync(PLUGINS_STATE_FILE)) {
            const parsed = JSON.parse(fs.readFileSync(PLUGINS_STATE_FILE, 'utf8'));
            if (parsed && typeof parsed === 'object') return parsed;
        }
    } catch (e) {}
    return {};
}

function savePluginState(partial) {
    const merged = Object.assign({}, loadPluginState(), partial || {});
    try {
        if (!fs.existsSync(CONFIG_DIR)) {
            fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
        }
        fs.writeFileSync(PLUGINS_STATE_FILE, JSON.stringify(merged, null, 2), { mode: 0o600 });
    } catch (e) {
        console.error('Failed to save plugin state:', e);
    }
    return merged;
}

function getBaseEnv() {
    const env = Object.assign({}, process.env, {
        LC_ALL: 'C',
        DEBIAN_FRONTEND: 'noninteractive'
    });
    if (!env.XDG_RUNTIME_DIR && typeof process.getuid === 'function') {
        const candidate = `/run/user/${process.getuid()}`;
        if (fs.existsSync(candidate)) env.XDG_RUNTIME_DIR = candidate;
    }
    if (!env.DBUS_SESSION_BUS_ADDRESS && env.XDG_RUNTIME_DIR && fs.existsSync(`${env.XDG_RUNTIME_DIR}/bus`)) {
        env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${env.XDG_RUNTIME_DIR}/bus`;
    }
    return env;
}

function execCmd(bin, args, timeout = 15000) {
    return new Promise((resolve) => {
        execFile(bin, args, { env: getBaseEnv(), timeout }, (error, stdout, stderr) => {
            resolve({
                ok: !error,
                stdout: (stdout || '').toString(),
                stderr: (stderr || '').toString(),
                error
            });
        });
    });
}

function runStreamingCmd(bin, args, onLog, timeoutMs = 600000) {
    return new Promise((resolve) => {
        let stdoutBuf = '';
        let stderrBuf = '';
        let finished = false;

        let child;
        try {
            child = spawn(bin, args, { env: getBaseEnv() });
        } catch (err) {
            resolve({ ok: false, stdout: '', stderr: err.message, code: -1 });
            return;
        }

        const timer = setTimeout(() => {
            if (!finished) {
                finished = true;
                try { child.kill('SIGTERM'); } catch (e) {}
                resolve({ ok: false, stdout: stdoutBuf, stderr: stderrBuf + '\nOperation timed out.', code: -1 });
            }
        }, timeoutMs);

        const handleChunk = (chunk) => {
            const text = chunk.toString();
            if (typeof onLog === 'function') {
                // Clean carriage-return progress bars into readable lines
                const lines = text.split(/[\r\n]+/).map(l => l.trim()).filter(Boolean);
                lines.forEach(line => onLog(line));
            }
        };

        child.stdout.on('data', (d) => {
            stdoutBuf += d.toString();
            handleChunk(d);
        });
        child.stderr.on('data', (d) => {
            stderrBuf += d.toString();
            handleChunk(d);
        });
        child.on('error', (err) => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            resolve({ ok: false, stdout: stdoutBuf, stderr: err.message, code: -1 });
        });
        child.on('close', (code) => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            resolve({ ok: code === 0, stdout: stdoutBuf, stderr: stderrBuf, code });
        });
    });
}

/**
 * Fast synchronous check used by index.html on render so plugin cards appear with zero flicker.
 */
function isSteamLinkInstalledSync() {
    try {
        const userAppDir = path.join(os.homedir(), '.local', 'share', 'flatpak', 'app', STEAM_LINK_APP_ID);
        const sysAppDir = path.join('/var/lib/flatpak/app', STEAM_LINK_APP_ID);
        if (fs.existsSync(userAppDir) || fs.existsSync(sysAppDir)) {
            return { installed: true, scope: fs.existsSync(userAppDir) ? 'user' : 'system' };
        }
    } catch (e) {}
    return { installed: false, scope: null };
}

function isPluginInstalledSync(pluginId) {
    if (pluginId === 'steam-link') {
        return isSteamLinkInstalledSync().installed;
    }
    if (pluginId === 'travel-router') {
        const state = loadPluginState();
        return !!(state['travel-router'] && state['travel-router'].installed && travelRouter.hasPiaProfilesSync());
    }
    const state = loadPluginState();
    return !!(state[pluginId] && state[pluginId].installed);
}

function getInstalledHomeApps() {
    const apps = [];
    PLUGIN_CATALOG.forEach(plugin => {
        if (plugin.homeApp && isPluginInstalledSync(plugin.id)) {
            apps.push(Object.assign({}, plugin.homeApp));
        }
    });
    return apps;
}

async function getPluginStatuses() {
    const flatpakCheck = await execCmd('which', ['flatpak'], 3000);
    const hasFlatpak = flatpakCheck.ok && !!flatpakCheck.stdout.trim();
    const results = [];

    for (const item of PLUGIN_CATALOG) {
        if (item.id === 'steam-link') {
            const syncCheck = isSteamLinkInstalledSync();
            let installed = syncCheck.installed;
            let scope = syncCheck.scope;
            let version = item.version;
            let sizeText = '';

            if (hasFlatpak) {
                const infoArgs = scope === 'system'
                    ? ['info', '--system', STEAM_LINK_APP_ID]
                    : ['info', '--user', STEAM_LINK_APP_ID];
                const infoRes = await execCmd('flatpak', infoArgs, 4000);
                if (infoRes.ok) {
                    installed = true;
                    const verMatch = infoRes.stdout.match(/Version:\s*(.+)/i);
                    const sizeMatch = infoRes.stdout.match(/Installed(?:\s+size)?:\s*(.+)/i);
                    if (verMatch) version = verMatch[1].trim();
                    if (sizeMatch) sizeText = sizeMatch[1].trim();
                } else if (!syncCheck.installed) {
                    // Check system scope fallback
                    const sysRes = await execCmd('flatpak', ['info', '--system', STEAM_LINK_APP_ID], 4000);
                    if (sysRes.ok) {
                        installed = true;
                        scope = 'system';
                        const verMatch = sysRes.stdout.match(/Version:\s*(.+)/i);
                        const sizeMatch = sysRes.stdout.match(/Installed(?:\s+size)?:\s*(.+)/i);
                        if (verMatch) version = verMatch[1].trim();
                        if (sizeMatch) sizeText = sizeMatch[1].trim();
                    }
                }
            }

            results.push(Object.assign({}, item, {
                installed,
                scope,
                installedVersion: version,
                installedSize: sizeText,
                flatpakAvailable: hasFlatpak
            }));
        } else if (item.id === 'travel-router') {
            const installed = isPluginInstalledSync('travel-router');
            const regionCount = installed ? travelRouter.listPiaRegions().length : 0;
            const rtStatus = installed ? await travelRouter.getRouterStatus().catch(() => null) : null;
            results.push(Object.assign({}, item, {
                installed,
                installedVersion: rtStatus && rtStatus.running
                    ? `Active Tunnel (${regionCount} PIA Regions)`
                    : (installed ? `Ready (${regionCount} PIA Regions)` : item.version),
                installedSize: ''
            }));
        } else {
            results.push(Object.assign({}, item, {
                installed: isPluginInstalledSync(item.id)
            }));
        }
    }

    return results;
}

async function ensureFlatpakAvailable(onLog) {
    const check = await execCmd('which', ['flatpak'], 3000);
    if (check.ok && check.stdout.trim()) {
        return { ok: true };
    }

    if (onLog) onLog('Flatpak not found — attempting non-interactive apt install...');
    await runStreamingCmd('sudo', ['-n', 'apt-get', 'update', '-y'], onLog, 120000);
    const installRes = await runStreamingCmd('sudo', ['-n', 'apt-get', 'install', '-y', 'flatpak'], onLog, 180000);
    if (installRes.ok) {
        return { ok: true };
    }

    return {
        ok: false,
        message: 'Flatpak is not installed on this system. Run "sudo apt-get install -y flatpak" once on the device, then click Install again.'
    };
}

async function installPlugin(pluginId, onLog = null) {
    const log = (msg) => { if (typeof onLog === 'function') onLog(msg); };

    if (pluginId === 'travel-router') {
        log('Checking OpenVPN, iptables, dnsmasq-base, and unzip dependencies...');
        const [ovpnCheck, unzipCheck] = await Promise.all([
            execCmd('which', ['openvpn'], 3000),
            execCmd('which', ['unzip'], 3000)
        ]);

        if (!ovpnCheck.ok || !unzipCheck.ok) {
            log('Installing required networking packages (openvpn, iptables, dnsmasq-base, unzip)...');
            let depRes = await runStreamingCmd('sudo', ['-n', travelRouter.HELPER_SCRIPT, 'install-deps'], log, 240000);
            if (!depRes.ok) {
                depRes = await runStreamingCmd('sudo', ['-n', 'apt-get', 'install', '-y', 'openvpn', 'iptables', 'dnsmasq-base', 'curl', 'unzip'], log, 240000);
            }
            const recheck = await execCmd('which', ['openvpn'], 3000);
            if (!recheck.ok) {
                return {
                    ok: false,
                    message: 'OpenVPN/unzip not installed yet. Run "sudo apt-get install -y openvpn iptables dnsmasq-base unzip" once on the device, then click Install again.'
                };
            }
        }

        const dlRes = await travelRouter.downloadPiaProfiles(log);
        if (!dlRes.ok) {
            return dlRes;
        }

        savePluginState({
            'travel-router': {
                installed: true,
                installedAt: new Date().toISOString()
            }
        });

        log('Travel Router (PIA VPN) installed successfully!');
        return {
            ok: true,
            message: `Travel Router installed with ${dlRes.count} PIA VPN regions and added to your Home screen.`
        };
    }

    if (pluginId !== 'steam-link') {
        return { ok: false, message: `Unknown plugin: ${pluginId}` };
    }

    log('Checking Flatpak package runtime...');
    const fpReady = await ensureFlatpakAvailable(log);
    if (!fpReady.ok) {
        return fpReady;
    }

    log('Configuring Flathub repository for user...');
    const remoteRes = await runStreamingCmd(
        'flatpak',
        ['--user', 'remote-add', '--if-not-exists', 'flathub', FLATHUB_URL],
        log,
        45000
    );
    if (!remoteRes.ok) {
        return {
            ok: false,
            message: (remoteRes.stderr || 'Failed to add Flathub repository. Check internet connection.').trim()
        };
    }

    log('Downloading and installing Valve Steam Link from Flathub (first install includes runtime)...');
    const instRes = await runStreamingCmd(
        'flatpak',
        ['--user', 'install', '-y', '--noninteractive', 'flathub', STEAM_LINK_APP_ID],
        log,
        900000 // up to 15 min on slow connections for initial Freedesktop runtime
    );

    if (!instRes.ok) {
        return {
            ok: false,
            message: (instRes.stderr || instRes.stdout || 'Failed to install Steam Link from Flathub.').trim().split('\n').slice(-2).join(' ')
        };
    }

    log('Applying hardware GPU (VA-API), PipeWire audio, and controller permissions...');
    await execCmd('flatpak', [
        '--user', 'override', STEAM_LINK_APP_ID,
        '--socket=x11',
        '--socket=pulseaudio',
        '--filesystem=xdg-run/pipewire-0',
        '--device=all'
    ], 10000);

    savePluginState({
        'steam-link': {
            installed: true,
            installedAt: new Date().toISOString()
        }
    });

    log('Steam Link installed successfully!');
    return {
        ok: true,
        message: 'Steam Link installed and added to your Home screen.'
    };
}

async function uninstallPlugin(pluginId, onLog = null) {
    const log = (msg) => { if (typeof onLog === 'function') onLog(msg); };

    if (pluginId === 'travel-router') {
        log('Stopping active Travel Router tunnel & hotspot (if running)...');
        await travelRouter.stopRouter(log).catch(() => {});

        log('Removing PIA OpenVPN profiles & Travel Router configuration...');
        travelRouter.removeLocalData();

        savePluginState({
            'travel-router': {
                installed: false,
                uninstalledAt: new Date().toISOString()
            }
        });

        log('Travel Router plugin uninstalled cleanly.');
        return {
            ok: true,
            message: 'Travel Router has been uninstalled and removed from the Home screen.'
        };
    }

    if (pluginId !== 'steam-link') {
        return { ok: false, message: `Unknown plugin: ${pluginId}` };
    }

    const syncCheck = isSteamLinkInstalledSync();
    let removedAny = false;

    if (syncCheck.scope === 'user' || fs.existsSync(path.join(os.homedir(), '.local', 'share', 'flatpak', 'app', STEAM_LINK_APP_ID))) {
        log('Removing Steam Link (user installation & app data)...');
        const userRm = await runStreamingCmd(
            'flatpak',
            ['--user', 'uninstall', '-y', '--noninteractive', '--delete-data', STEAM_LINK_APP_ID],
            log,
            180000
        );
        if (userRm.ok) removedAny = true;

        log('Cleaning up unused Flatpak runtimes...');
        await runStreamingCmd('flatpak', ['--user', 'uninstall', '-y', '--noninteractive', '--unused'], log, 180000);
    }

    if (fs.existsSync(path.join('/var/lib/flatpak/app', STEAM_LINK_APP_ID))) {
        log('Removing system-wide Steam Link installation...');
        const sysRm = await runStreamingCmd(
            'sudo',
            ['-n', 'flatpak', 'uninstall', '-y', '--noninteractive', '--delete-data', STEAM_LINK_APP_ID],
            log,
            180000
        );
        if (sysRm.ok) removedAny = true;
    }

    const stillThere = isSteamLinkInstalledSync().installed;
    if (stillThere && !removedAny) {
        return {
            ok: false,
            message: 'Could not uninstall Steam Link (it may be installed system-wide without sudo privileges).'
        };
    }

    savePluginState({
        'steam-link': {
            installed: false,
            uninstalledAt: new Date().toISOString()
        }
    });

    log('Steam Link uninstalled cleanly.');
    return {
        ok: true,
        message: 'Steam Link has been uninstalled and removed from the Home screen.'
    };
}

function getLaunchSpec(pluginId) {
    if (pluginId === 'steam-link') {
        const syncCheck = isSteamLinkInstalledSync();
        if (!syncCheck.installed) return null;
        const scopeFlag = syncCheck.scope === 'system' ? '--system' : '--user';
        return {
            bin: 'flatpak',
            args: [
                'run',
                scopeFlag,
                '--socket=x11',
                '--socket=pulseaudio',
                '--filesystem=xdg-run/pipewire-0',
                '--device=all',
                STEAM_LINK_APP_ID
            ],
            flatpakAppId: STEAM_LINK_APP_ID
        };
    }
    return null;
}

module.exports = {
    STEAM_LINK_APP_ID,
    PLUGIN_CATALOG,
    loadPluginState,
    savePluginState,
    isPluginInstalledSync,
    getInstalledHomeApps,
    getPluginStatuses,
    installPlugin,
    uninstallPlugin,
    getLaunchSpec
};
