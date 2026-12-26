/**
 * plugins.js
 * Dynamic On-Demand Plugin Manager for StreamingDevice-Host.
 * Fetches a lightweight registry.json from a separate GitHub plugins repository
 * (default: https://github.com/JakeRowe113/StreamingDevice-Plugins) and downloads
 * plugin files ONLY when installed into ~/.config/streaming-device/plugins/<id>/.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');

const CONFIG_DIR = path.join(os.homedir(), '.config', 'streaming-device');
const PLUGINS_DIR = path.join(CONFIG_DIR, 'plugins');
const PLUGINS_CONFIG_FILE = path.join(CONFIG_DIR, 'plugins-config.json');
const REGISTRY_CACHE_FILE = path.join(CONFIG_DIR, 'plugins-registry-cache.json');
const NETWORK_STATE_FILE = path.join(CONFIG_DIR, 'network-state.json');
const FLATHUB_URL = 'https://dl.flathub.org/repo/flathub.flatpakrepo';

const DEFAULT_PLUGINS_REPO = 'https://github.com/JakeRowe113/StreamingDevice-Plugins';
const DEFAULT_PLUGINS_BRANCH = 'main';

function ensureDir(dirPath) {
    if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
    }
}

function loadPluginsConfig() {
    try {
        if (fs.existsSync(PLUGINS_CONFIG_FILE)) {
            const raw = JSON.parse(fs.readFileSync(PLUGINS_CONFIG_FILE, 'utf8'));
            return {
                repoUrl: (raw.repoUrl || DEFAULT_PLUGINS_REPO).trim(),
                branch: (raw.branch || DEFAULT_PLUGINS_BRANCH).trim()
            };
        }
    } catch (e) {}
    return {
        repoUrl: DEFAULT_PLUGINS_REPO,
        branch: DEFAULT_PLUGINS_BRANCH
    };
}

function savePluginsConfig(partial) {
    ensureDir(CONFIG_DIR);
    const merged = Object.assign({}, loadPluginsConfig(), partial || {});
    if (merged.repoUrl && !/^https:\/\/github\.com\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+(?:\.git)?$/i.test(merged.repoUrl.trim())) {
        merged.repoUrl = DEFAULT_PLUGINS_REPO;
    }
    try {
        fs.writeFileSync(PLUGINS_CONFIG_FILE, JSON.stringify(merged, null, 2), { mode: 0o600 });
    } catch (e) {}
    return merged;
}

function parseGithubRepo(cfgOverride = null) {
    const cfg = cfgOverride || loadPluginsConfig();
    const raw = (cfg.repoUrl || DEFAULT_PLUGINS_REPO).trim().replace(/\/+$/, '');
    const branch = (cfg.branch || DEFAULT_PLUGINS_BRANCH).trim();
    const m = raw.match(/github\.com[/:]([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i);
    if (m) {
        return {
            owner: m[1],
            repo: m[2],
            branch,
            httpsUrl: `https://github.com/${m[1]}/${m[2]}.git`,
            rawBase: (ref) => `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${ref || branch}`
        };
    }
    return {
        owner: null,
        repo: null,
        branch,
        httpsUrl: raw,
        rawBase: () => raw
    };
}

async function resolveLatestCommitSha(cfgOverride = null) {
    const parsed = parseGithubRepo(cfgOverride);
    if (!parsed.owner || !parsed.repo) return null;
    const res = await execCmd('git', ['ls-remote', '--heads', parsed.httpsUrl, parsed.branch], 8000);
    if (res.ok && res.stdout.trim()) {
        const m = res.stdout.trim().match(/^([0-9a-f]{7,40})\s+/i);
        if (m) return m[1];
    }
    return null;
}

function getRawBaseUrl(cfgOverride = null, refOverride = null) {
    const parsed = parseGithubRepo(cfgOverride);
    return parsed.rawBase(refOverride || parsed.branch);
}

function httpsGetText(url, timeoutMs = 12000, redirectsLeft = 4) {
    return new Promise((resolve) => {
        try {
            const req = https.get(url, { headers: { 'User-Agent': 'StreamingDevice-Host-PluginManager/1.0' } }, (res) => {
                if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirectsLeft > 0) {
                    res.resume();
                    resolve(httpsGetText(res.headers.location, timeoutMs, redirectsLeft - 1));
                    return;
                }
                let data = '';
                res.setEncoding('utf8');
                res.on('data', chunk => { data += chunk; });
                res.on('end', () => {
                    if (res.statusCode >= 200 && res.statusCode < 300) {
                        resolve({ ok: true, status: res.statusCode, text: data });
                    } else {
                        resolve({ ok: false, status: res.statusCode, message: `HTTP ${res.statusCode} fetching ${url}` });
                    }
                });
            });
            req.setTimeout(timeoutMs, () => {
                req.destroy();
                resolve({ ok: false, status: 0, message: `Timed out fetching ${url}` });
            });
            req.on('error', (err) => {
                resolve({ ok: false, status: 0, message: err.message || 'Network error' });
            });
        } catch (err) {
            resolve({ ok: false, status: 0, message: err.message || 'Request failed' });
        }
    });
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
            if (typeof onLog !== 'function') return;
            chunk.toString().split(/[\r\n]+/).map(l => l.trim()).filter(Boolean).forEach(line => onLog(line));
        };

        child.stdout.on('data', (d) => { stdoutBuf += d.toString(); handleChunk(d); });
        child.stderr.on('data', (d) => { stderrBuf += d.toString(); handleChunk(d); });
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

function getPluginDir(pluginId) {
    return path.join(PLUGINS_DIR, pluginId);
}

function readInstalledRecordSync(pluginId) {
    try {
        const recPath = path.join(getPluginDir(pluginId), 'installed.json');
        if (fs.existsSync(recPath)) {
            const parsed = JSON.parse(fs.readFileSync(recPath, 'utf8'));
            if (parsed && parsed.manifest) return parsed;
        }
    } catch (e) {}
    return null;
}

function isFlatpakAppInstalledSync(appId) {
    if (!appId) return { installed: false, scope: null };
    try {
        const userDir = path.join(os.homedir(), '.local', 'share', 'flatpak', 'app', appId);
        const sysDir = path.join('/var/lib/flatpak/app', appId);
        if (fs.existsSync(userDir)) return { installed: true, scope: 'user' };
        if (fs.existsSync(sysDir)) return { installed: true, scope: 'system' };
    } catch (e) {}
    return { installed: false, scope: null };
}

function listInstalledRecordsSync() {
    const records = [];
    try {
        if (!fs.existsSync(PLUGINS_DIR)) return records;
        const dirs = fs.readdirSync(PLUGINS_DIR);
        dirs.forEach(dirName => {
            const rec = readInstalledRecordSync(dirName);
            if (!rec || !rec.manifest) return;
            const m = rec.manifest;
            if (m.type === 'flatpak' && m.flatpak && m.flatpak.appId) {
                if (!isFlatpakAppInstalledSync(m.flatpak.appId).installed) return;
            }
            if (m.type === 'page' && m.entryPage) {
                if (!fs.existsSync(path.join(getPluginDir(dirName), m.entryPage))) return;
            }
            records.push(rec);
        });
    } catch (e) {}
    return records;
}

function getPluginPageUrl(recOrManifest, pluginIdOverride = null) {
    const m = (recOrManifest && recOrManifest.manifest) ? recOrManifest.manifest : recOrManifest;
    const id = pluginIdOverride || (recOrManifest && recOrManifest.id) || (m && m.id);
    if (!m || !id || m.type !== 'page' || !m.entryPage) return '';
    const pageFile = path.join(getPluginDir(id), m.entryPage);
    if (!fs.existsSync(pageFile)) return '';
    const appDirParam = encodeURIComponent(__dirname);
    const homeUrlParam = encodeURIComponent(`file://${encodeURI(path.join(__dirname, 'index.html'))}`);
    return `file://${encodeURI(pageFile)}?appDir=${appDirParam}&home=${homeUrlParam}`;
}

/**
 * Finds an installed plugin that provides router/hotspot networking capabilities.
 * Plugin-agnostic: matches manifest.capabilities ('network-router'), manifest.networkRouter,
 * or a router homeApp icon, or a specific pluginId from network-state.json.
 */
function getNetworkRouterPlugin(preferredPluginId = null) {
    const records = listInstalledRecordsSync();
    if (preferredPluginId) {
        const direct = records.find(r => r && (r.id === preferredPluginId || (r.manifest && r.manifest.id === preferredPluginId)));
        if (direct && direct.manifest) {
            return {
                id: direct.id || direct.manifest.id,
                name: direct.manifest.name || direct.id,
                pageUrl: getPluginPageUrl(direct),
                pluginDir: getPluginDir(direct.id || direct.manifest.id),
                manifest: direct.manifest
            };
        }
    }
    const match = records.find(r => {
        const m = r && r.manifest;
        if (!m) return false;
        if (m.networkRouter === true) return true;
        if (Array.isArray(m.capabilities) && m.capabilities.includes('network-router')) return true;
        if (m.homeApp && m.homeApp.svgIcon === 'router') return true;
        return false;
    });
    if (!match || !match.manifest) return null;
    const id = match.id || match.manifest.id;
    return {
        id,
        name: match.manifest.name || id,
        pageUrl: getPluginPageUrl(match),
        pluginDir: getPluginDir(id),
        manifest: match.manifest
    };
}

/**
 * Reads optional standardized runtime network state published by an installed router/hotspot plugin.
 * Plugins can write ~/.config/streaming-device/network-state.json and/or export getNetworkState()
 * from their lifecycleScript.
 */
function readNetworkStateFileSync() {
    try {
        if (!fs.existsSync(NETWORK_STATE_FILE)) return null;
        const parsed = JSON.parse(fs.readFileSync(NETWORK_STATE_FILE, 'utf8'));
        if (parsed && typeof parsed === 'object') return parsed;
    } catch (e) {}
    return null;
}

async function getPluginNetworkState() {
    const fileState = readNetworkStateFileSync();
    const records = listInstalledRecordsSync();
    for (const rec of records) {
        const m = rec && rec.manifest;
        if (!m || !m.lifecycleScript) continue;
        const pluginDir = getPluginDir(rec.id);
        const hookPath = path.join(pluginDir, m.lifecycleScript);
        if (!fs.existsSync(hookPath)) continue;
        try {
            const hookMod = require(hookPath);
            if (typeof hookMod.getNetworkState === 'function') {
                const hookState = await Promise.resolve(hookMod.getNetworkState({
                    pluginDir,
                    appDir: __dirname,
                    execCmd
                }));
                if (hookState && typeof hookState === 'object') {
                    return Object.assign(
                        { pluginId: rec.id, pluginName: m.name || rec.id },
                        fileState || {},
                        hookState
                    );
                }
            }
        } catch (e) {}
    }
    return fileState;
}

/**
 * Fast synchronous Home Screen app list read from ~/.config/streaming-device/plugins/<id>/installed.json
 */
function getInstalledHomeApps() {
    const apps = [];
    const records = listInstalledRecordsSync();
    records.forEach(rec => {
        const m = rec.manifest;
        if (!m || !m.homeApp) return;
        const app = Object.assign({}, m.homeApp, { pluginId: m.id });
        if (m.type === 'page' && m.entryPage) {
            const pageFile = path.join(getPluginDir(m.id), m.entryPage);
            const appDirParam = encodeURIComponent(__dirname);
            const homeUrlParam = encodeURIComponent(`file://${encodeURI(path.join(__dirname, 'index.html'))}`);
            app.url = `file://${encodeURI(pageFile)}?appDir=${appDirParam}&home=${homeUrlParam}`;
        } else if (m.type === 'flatpak') {
            app.url = `plugin://${m.id}`;
        }
        apps.push(app);
    });
    return apps;
}

function loadCachedRegistry() {
    try {
        if (fs.existsSync(REGISTRY_CACHE_FILE)) {
            const parsed = JSON.parse(fs.readFileSync(REGISTRY_CACHE_FILE, 'utf8'));
            if (parsed && Array.isArray(parsed.plugins)) return parsed;
        }
    } catch (e) {}
    return { plugins: [] };
}

async function fetchRegistry(forceRefresh = true) {
    if (forceRefresh) {
        // Resolve live HEAD commit SHA via git ls-remote to completely bypass GitHub's 5-min raw CDN cache!
        const latestSha = await resolveLatestCommitSha();
        const baseUrl = getRawBaseUrl(null, latestSha);
        const url = `${baseUrl}/registry.json?t=${Date.now()}`;
        const res = await httpsGetText(url, 10000);
        if (res.ok && res.text) {
            try {
                const parsed = JSON.parse(res.text);
                if (parsed && Array.isArray(parsed.plugins)) {
                    parsed._commitSha = latestSha || '';
                    ensureDir(CONFIG_DIR);
                    fs.writeFileSync(REGISTRY_CACHE_FILE, JSON.stringify(parsed, null, 2), { mode: 0o600 });
                    return { ok: true, fromCache: false, commitSha: latestSha || '', registry: parsed };
                }
            } catch (e) {
                return { ok: false, fromCache: true, commitSha: '', message: 'Invalid registry.json format in plugins repository.', registry: loadCachedRegistry() };
            }
        }
        return {
            ok: false,
            fromCache: true,
            commitSha: '',
            message: res.message || `Could not reach ${baseUrl}/registry.json`,
            registry: loadCachedRegistry()
        };
    }

    const cached = loadCachedRegistry();
    return { ok: true, fromCache: true, commitSha: cached._commitSha || '', registry: cached };
}

async function getPluginStatuses(forceRefresh = true) {
    const regResult = await fetchRegistry(forceRefresh);
    const catalog = (regResult.registry && Array.isArray(regResult.registry.plugins))
        ? regResult.registry.plugins
        : [];

    const installedMap = new Map();
    listInstalledRecordsSync().forEach(rec => installedMap.set(rec.id, rec));

    const mergedMap = new Map();
    catalog.forEach(item => {
        if (item && item.id) mergedMap.set(item.id, item);
    });
    installedMap.forEach((rec, id) => {
        if (!mergedMap.has(id) && rec.manifest) {
            mergedMap.set(id, rec.manifest);
        }
    });

    const compareSemver = (a, b) => {
        const pa = String(a || '').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
        const pb = String(b || '').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
        const len = Math.max(pa.length, pb.length, 3);
        for (let i = 0; i < len; i++) {
            const diff = (pa[i] || 0) - (pb[i] || 0);
            if (diff !== 0) return diff;
        }
        return 0;
    };

    const results = [];
    for (const [id, item] of mergedMap.entries()) {
        const rec = installedMap.get(id) || null;
        const installed = !!rec;
        const installedVersion = rec ? (rec.version || (rec.manifest && rec.manifest.version) || '') : '';
        const latestVersion = item.version || '';
        const updateAvailable = installed && !!latestVersion && !!installedVersion && compareSemver(latestVersion, installedVersion) > 0;

        let pageUrl = '';
        if (installed && rec.manifest && rec.manifest.type === 'page' && rec.manifest.entryPage) {
            const pageFile = path.join(getPluginDir(id), rec.manifest.entryPage);
            const appDirParam = encodeURIComponent(__dirname);
            const homeUrlParam = encodeURIComponent(`file://${encodeURI(path.join(__dirname, 'index.html'))}`);
            pageUrl = `file://${encodeURI(pageFile)}?appDir=${appDirParam}&home=${homeUrlParam}`;
        }

        results.push(Object.assign({}, item, {
            installed,
            installedVersion,
            latestVersion,
            updateAvailable,
            pageUrl
        }));
    }

    return {
        ok: regResult.ok,
        fromCache: regResult.fromCache,
        message: regResult.message || '',
        plugins: results
    };
}

async function ensureFlatpakAvailable(onLog) {
    const check = await execCmd('which', ['flatpak'], 3000);
    if (check.ok && check.stdout.trim()) return { ok: true };

    if (onLog) onLog('Flatpak not found — attempting non-interactive apt install...');
    await runStreamingCmd('sudo', ['-n', 'apt-get', 'update', '-y'], onLog, 120000);
    const inst = await runStreamingCmd('sudo', ['-n', 'apt-get', 'install', '-y', 'flatpak'], onLog, 180000);
    if (inst.ok) return { ok: true };
    return {
        ok: false,
        message: 'Flatpak is not installed. Run "sudo apt-get install -y flatpak" once on the device, then click Install again.'
    };
}

async function installPlugin(pluginId, onLog = null) {
    const log = (msg) => { if (typeof onLog === 'function') onLog(msg); };
    const latestSha = await resolveLatestCommitSha();
    const baseUrl = getRawBaseUrl(null, latestSha);

    log(`Fetching manifest for '${pluginId}' (${latestSha ? latestSha.slice(0, 7) : 'HEAD'})...`);
    const manifestUrl = `${baseUrl}/${pluginId}/plugin.json?t=${Date.now()}`;
    const mfRes = await httpsGetText(manifestUrl, 12000);
    if (!mfRes.ok) {
        return { ok: false, message: `Could not download ${pluginId}/plugin.json (${mfRes.message}).` };
    }

    let manifest;
    try {
        manifest = JSON.parse(mfRes.text);
    } catch (e) {
        return { ok: false, message: `Invalid plugin.json for ${pluginId}.` };
    }

    const pluginDir = getPluginDir(pluginId);
    ensureDir(PLUGINS_DIR);
    ensureDir(pluginDir);

    fs.writeFileSync(path.join(pluginDir, 'plugin.json'), JSON.stringify(manifest, null, 2), { mode: 0o644 });

    const files = Array.isArray(manifest.files) ? manifest.files : [];
    const expectedHashes = (manifest.sha256 && typeof manifest.sha256 === 'object') ? manifest.sha256 : null;
    for (const relPath of files) {
        if (!relPath || relPath.includes('..') || path.isAbsolute(relPath)) continue;
        log(`Downloading ${pluginId}/${relPath}...`);
        const fileUrl = `${baseUrl}/${pluginId}/${relPath}?t=${Date.now()}`;
        const fRes = await httpsGetText(fileUrl, 20000);
        if (!fRes.ok) {
            return { ok: false, message: `Failed to download ${relPath}: ${fRes.message}` };
        }
        if (expectedHashes && typeof expectedHashes[relPath] === 'string' && expectedHashes[relPath].trim()) {
            const actualHash = crypto.createHash('sha256').update(fRes.text, 'utf8').digest('hex');
            if (actualHash !== expectedHashes[relPath].trim().toLowerCase()) {
                return { ok: false, message: `SHA-256 verification failed for ${relPath}. Aborting install.` };
            }
        }
        const destPath = path.join(pluginDir, relPath);
        ensureDir(path.dirname(destPath));
        fs.writeFileSync(destPath, fRes.text, { mode: relPath.endsWith('.sh') ? 0o755 : 0o644 });
        if (relPath.endsWith('.sh')) {
            try { fs.chmodSync(destPath, 0o755); } catch (e) {}
        }
    }

    if (manifest.type === 'flatpak' && manifest.flatpak && manifest.flatpak.appId) {
        const appId = manifest.flatpak.appId;
        const fpReady = await ensureFlatpakAvailable(log);
        if (!fpReady.ok) return fpReady;

        log('Configuring Flathub user remote...');
        const remoteRes = await runStreamingCmd('flatpak', ['--user', 'remote-add', '--if-not-exists', 'flathub', FLATHUB_URL], log, 45000);
        if (!remoteRes.ok) {
            return { ok: false, message: (remoteRes.stderr || 'Failed to add Flathub remote.').trim() };
        }

        log(`Installing ${appId} from Flathub...`);
        const instRes = await runStreamingCmd('flatpak', ['--user', 'install', '-y', '--noninteractive', 'flathub', appId], log, 900000);
        if (!instRes.ok) {
            return { ok: false, message: (instRes.stderr || instRes.stdout || `Failed to install ${appId}`).trim().split('\n').slice(-2).join(' ') };
        }

        const overrides = Array.isArray(manifest.flatpak.overrides) ? manifest.flatpak.overrides : [];
        if (overrides.length > 0) {
            log('Applying hardware/audio/input Flatpak overrides...');
            await execCmd('flatpak', ['--user', 'override', appId, ...overrides], 10000);
        }
    }

    if (manifest.lifecycleScript) {
        const hookPath = path.join(pluginDir, manifest.lifecycleScript);
        if (fs.existsSync(hookPath)) {
            try {
                delete require.cache[require.resolve(hookPath)];
                const hookMod = require(hookPath);
                if (typeof hookMod.onInstall === 'function') {
                    const hookRes = await hookMod.onInstall({
                        pluginDir,
                        appDir: __dirname,
                        log,
                        execCmd,
                        runStreamingCmd
                    });
                    if (hookRes && hookRes.ok === false) {
                        return hookRes;
                    }
                }
            } catch (err) {
                return { ok: false, message: `Plugin install hook failed: ${err.message}` };
            }
        }
    }

    fs.writeFileSync(
        path.join(pluginDir, 'installed.json'),
        JSON.stringify({
            id: manifest.id || pluginId,
            version: manifest.version || '1.0.0',
            commitSha: latestSha || '',
            installedAt: new Date().toISOString(),
            manifest
        }, null, 2),
        { mode: 0o600 }
    );

    try {
        const { ipcRenderer } = require('electron');
        await ipcRenderer.invoke('plugins-reload-backends');
    } catch (e) {}

    log(`${manifest.name || pluginId} installed successfully!`);
    return {
        ok: true,
        message: `${manifest.name || pluginId} installed and added to your Home screen.`
    };
}

async function uninstallPlugin(pluginId, onLog = null) {
    const log = (msg) => { if (typeof onLog === 'function') onLog(msg); };
    const pluginDir = getPluginDir(pluginId);
    const rec = readInstalledRecordSync(pluginId);
    const manifest = (rec && rec.manifest) || {};

    if (manifest.lifecycleScript) {
        const hookPath = path.join(pluginDir, manifest.lifecycleScript);
        if (fs.existsSync(hookPath)) {
            try {
                delete require.cache[require.resolve(hookPath)];
                const hookMod = require(hookPath);
                if (typeof hookMod.onUninstall === 'function') {
                    await hookMod.onUninstall({
                        pluginDir,
                        appDir: __dirname,
                        log,
                        execCmd,
                        runStreamingCmd
                    });
                }
            } catch (e) {}
        }
    }

    if (manifest.type === 'flatpak' && manifest.flatpak && manifest.flatpak.appId) {
        const appId = manifest.flatpak.appId;
        const fpCheck = isFlatpakAppInstalledSync(appId);
        if (fpCheck.scope === 'user') {
            log(`Removing Flatpak app ${appId}...`);
            await runStreamingCmd('flatpak', ['--user', 'uninstall', '-y', '--noninteractive', '--delete-data', appId], log, 180000);
            await runStreamingCmd('flatpak', ['--user', 'uninstall', '-y', '--noninteractive', '--unused'], log, 180000);
        } else if (fpCheck.scope === 'system') {
            log(`Removing system Flatpak app ${appId}...`);
            await runStreamingCmd('sudo', ['-n', 'flatpak', 'uninstall', '-y', '--noninteractive', '--delete-data', appId], log, 180000);
        }
    }

    log(`Removing plugin folder ${pluginDir}...`);
    try {
        if (fs.existsSync(pluginDir)) {
            fs.rmSync(pluginDir, { recursive: true, force: true });
        }
    } catch (e) {}

    // Clean up standardized network state file if it belonged to this uninstalled plugin
    try {
        const netState = readNetworkStateFileSync();
        if (netState && netState.pluginId === pluginId && fs.existsSync(NETWORK_STATE_FILE)) {
            fs.unlinkSync(NETWORK_STATE_FILE);
        }
    } catch (e) {}

    try {
        const { ipcRenderer } = require('electron');
        await ipcRenderer.invoke('plugins-reload-backends');
    } catch (e) {}

    log(`${manifest.name || pluginId} uninstalled cleanly.`);
    return {
        ok: true,
        message: `${manifest.name || pluginId} has been uninstalled and removed from your device.`
    };
}

function getLaunchSpec(pluginId) {
    const rec = readInstalledRecordSync(pluginId);
    if (!rec || !rec.manifest) return null;
    const m = rec.manifest;
    if (m.type === 'flatpak' && m.flatpak && m.flatpak.appId) {
        const fpCheck = isFlatpakAppInstalledSync(m.flatpak.appId);
        if (!fpCheck.installed) return null;
        const scopeFlag = fpCheck.scope === 'system' ? '--system' : '--user';
        const overrides = Array.isArray(m.flatpak.overrides) ? m.flatpak.overrides : [];
        return {
            bin: 'flatpak',
            args: ['run', scopeFlag, ...overrides, m.flatpak.appId],
            flatpakAppId: m.flatpak.appId
        };
    }
    return null;
}

function getInstalledBannerProviders() {
    const records = listInstalledRecordsSync();
    const out = [];
    records.forEach(rec => {
        const m = rec && rec.manifest;
        if (!m || !m.bannerProvider) return;
        const pluginDir = getPluginDir(rec.id);
        const modPath = path.join(pluginDir, m.bannerProvider);
        if (fs.existsSync(modPath)) {
            out.push({
                id: rec.id,
                name: m.name || rec.id,
                filePath: modPath
            });
        }
    });
    return out;
}

function runInstalledPluginBootHooks() {
    const records = listInstalledRecordsSync();
    records.forEach(rec => {
        const m = rec && rec.manifest;
        if (!m || !m.lifecycleScript) return;
        const pluginDir = getPluginDir(rec.id);
        const hookPath = path.join(pluginDir, m.lifecycleScript);
        if (!fs.existsSync(hookPath)) return;
        try {
            const hookMod = require(hookPath);
            if (typeof hookMod.onBoot === 'function') {
                Promise.resolve(hookMod.onBoot({
                    pluginDir,
                    appDir: __dirname,
                    execCmd,
                    runStreamingCmd
                })).catch(err => console.warn(`Plugin ${rec.id} onBoot error:`, err.message));
            }
        } catch (e) {
            console.warn(`Plugin ${rec.id} boot load skipped:`, e.message);
        }
    });
}

module.exports = {
    CONFIG_DIR,
    PLUGINS_DIR,
    NETWORK_STATE_FILE,
    DEFAULT_PLUGINS_REPO,
    DEFAULT_PLUGINS_BRANCH,
    loadPluginsConfig,
    savePluginsConfig,
    getInstalledHomeApps,
    getInstalledBannerProviders,
    getPluginPageUrl,
    getNetworkRouterPlugin,
    readNetworkStateFileSync,
    getPluginNetworkState,
    getPluginStatuses,
    installPlugin,
    uninstallPlugin,
    getLaunchSpec,
    runInstalledPluginBootHooks
};
