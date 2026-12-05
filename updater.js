/**
 * updater.js
 * GitHub Repository Self-Updater for StreamingDevice-Host (Public HTTPS)
 * Pulls updates directly from https://github.com/JakeRowe113/StreamingDevice-Host.git
 * Automatically initializes git if the app was deployed without a .git directory
 * and preserves untracked local files (like bass.mp3) and ~/.config/streaming-device settings.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const REPO_DIR = __dirname;
const CONFIG_DIR = path.join(os.homedir(), '.config', 'streaming-device');
const PLUGINS_DIR = path.join(CONFIG_DIR, 'plugins');
const ROOT_LIBEXEC_DIR = '/usr/local/libexec/streaming-device';
const HOST_HELPER_FILES = ['power-helper.sh', 'network-helper.sh'];
const CONFIG_FILE = path.join(CONFIG_DIR, 'updater.json');
const DEFAULT_REPO_URL = 'https://github.com/JakeRowe113/StreamingDevice-Host.git';

const DEFAULT_CONFIG = {
    repoUrl: DEFAULT_REPO_URL,
    branch: 'main',
    autoUpdateOnBoot: false,
    lastCheckedAt: null
};

function loadConfig() {
    try {
        if (fs.existsSync(CONFIG_FILE)) {
            const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
            return {
                repoUrl: (raw.repoUrl || DEFAULT_REPO_URL).trim(),
                branch: (raw.branch || 'main').trim(),
                autoUpdateOnBoot: !!raw.autoUpdateOnBoot,
                lastCheckedAt: raw.lastCheckedAt || null
            };
        }
    } catch (e) {}
    return Object.assign({}, DEFAULT_CONFIG);
}

function saveConfig(partial) {
    const merged = Object.assign({}, loadConfig(), partial || {});
    try {
        if (!fs.existsSync(CONFIG_DIR)) {
            fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
        }
        fs.writeFileSync(CONFIG_FILE, JSON.stringify(merged, null, 2), { mode: 0o600 });
    } catch (e) {
        console.error('Failed to save updater config:', e);
    }
    return merged;
}

function parseGithubRepo(repoUrl) {
    const raw = (repoUrl || DEFAULT_REPO_URL).trim();
    const match = raw.match(/github\.com[/:]([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i);
    if (match) {
        const owner = match[1];
        const repo = match[2];
        return {
            owner,
            repo,
            httpsUrl: `https://github.com/${owner}/${repo}.git`,
            webUrl: `https://github.com/${owner}/${repo}`
        };
    }
    return {
        owner: 'JakeRowe113',
        repo: 'StreamingDevice-Host',
        httpsUrl: raw,
        webUrl: 'https://github.com/JakeRowe113/StreamingDevice-Host'
    };
}

function buildGitContext(cfgOverride = null) {
    const cfg = cfgOverride || loadConfig();
    const parsed = parseGithubRepo(cfg.repoUrl);
    const env = Object.assign({}, process.env, {
        GIT_TERMINAL_PROMPT: '0',
        GCM_INTERACTIVE: 'never',
        LC_ALL: 'C'
    });
    return { cfg, parsed, targetUrl: parsed.httpsUrl, env };
}

function execGit(gitArgs, ctx = null, timeout = 15000) {
    const context = ctx || buildGitContext();
    const safeArgs = ['-c', `safe.directory=${REPO_DIR}`, ...gitArgs];
    return new Promise((resolve) => {
        execFile('git', safeArgs, { cwd: REPO_DIR, env: context.env, timeout }, (error, stdout, stderr) => {
            resolve({
                ok: !error,
                stdout: (stdout || '').toString(),
                stderr: (stderr || '').toString(),
                error
            });
        });
    });
}

function execBin(bin, args, timeout = 60000) {
    return new Promise((resolve) => {
        execFile(bin, args, { cwd: REPO_DIR, env: process.env, timeout }, (error, stdout, stderr) => {
            resolve({
                ok: !error,
                stdout: (stdout || '').toString(),
                stderr: (stderr || '').toString(),
                error
            });
        });
    });
}

function formatGitError(stderr) {
    const msg = (stderr || '').trim();
    if (/Could not resolve host|Failed to connect|unable to access/i.test(msg)) {
        return 'Could not reach GitHub. Check your internet connection and try again.';
    }
    if (/Repository not found/i.test(msg)) {
        return 'Repository not found. Verify the GitHub repository URL.';
    }
    if (/Permission denied|Read-only file system|EACCES/i.test(msg)) {
        return `App folder (${REPO_DIR}) is not writable by the current user. Check folder permissions.`;
    }
    return msg || 'Failed to communicate with GitHub.';
}

function sha256FileSync(filePath) {
    try {
        if (!fs.existsSync(filePath)) return '';
        return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
    } catch (e) {
        return '';
    }
}

/**
 * Checks whether local privileged helper scripts (host + installed plugins) match the
 * root-owned copies in /usr/local/libexec/streaming-device/.
 */
function getPrivilegedSyncStatus() {
    if (process.platform !== 'linux') {
        return { needsHelperSync: false, outOfSyncHelpers: [] };
    }
    const candidates = [];
    for (const name of HOST_HELPER_FILES) {
        const srcPath = path.join(REPO_DIR, name);
        if (fs.existsSync(srcPath)) {
            candidates.push({ name, srcPath, destPath: path.join(ROOT_LIBEXEC_DIR, name), source: 'host' });
        }
    }
    try {
        if (fs.existsSync(PLUGINS_DIR)) {
            for (const dirName of fs.readdirSync(PLUGINS_DIR)) {
                const pDir = path.join(PLUGINS_DIR, dirName);
                if (!fs.statSync(pDir).isDirectory()) continue;
                for (const fname of fs.readdirSync(pDir)) {
                    if (/^[a-z0-9._-]+-helper\.sh$/i.test(fname)) {
                        candidates.push({
                            name: fname,
                            srcPath: path.join(pDir, fname),
                            destPath: path.join(ROOT_LIBEXEC_DIR, fname),
                            source: dirName
                        });
                    }
                }
            }
        }
    } catch (e) {}

    const outOfSyncHelpers = [];
    for (const item of candidates) {
        const srcHash = sha256FileSync(item.srcPath);
        const destHash = sha256FileSync(item.destPath);
        if (srcHash && srcHash !== destHash) {
            outOfSyncHelpers.push(item);
        }
    }
    return {
        needsHelperSync: outOfSyncHelpers.length > 0,
        outOfSyncHelpers
    };
}

function hasLocalGitDir() {
    try {
        return fs.existsSync(path.join(REPO_DIR, '.git'));
    } catch (e) {
        return false;
    }
}

async function ensureGitInitialized(ctx) {
    if (hasLocalGitDir()) {
        const inside = await execGit(['rev-parse', '--is-inside-work-tree'], ctx, 5000);
        if (inside.ok && inside.stdout.trim() === 'true') {
            // Ensure origin remote points to configured URL
            const curOrigin = await execGit(['remote', 'get-url', 'origin'], ctx, 4000);
            if (!curOrigin.ok) {
                await execGit(['remote', 'add', 'origin', ctx.targetUrl], ctx, 4000);
            }
            return { ok: true, initializedNow: false };
        }
    }

    const initRes = await execGit(['init'], ctx, 10000);
    if (!initRes.ok) {
        return { ok: false, message: formatGitError(initRes.stderr) };
    }

    const curOrigin = await execGit(['remote', 'get-url', 'origin'], ctx, 4000);
    if (curOrigin.ok) {
        await execGit(['remote', 'set-url', 'origin', ctx.targetUrl], ctx, 4000);
    } else {
        await execGit(['remote', 'add', 'origin', ctx.targetUrl], ctx, 4000);
    }

    return { ok: true, initializedNow: true };
}

async function getLocalRepoStatus() {
    if (!hasLocalGitDir()) {
        return {
            isGitRepo: false,
            branch: 'standalone',
            commitHash: 'unlinked',
            commitSubject: 'Installed without .git (click Pull Latest to link & update)',
            commitRelativeTime: '',
            dirtyCount: 0,
            isClean: true
        };
    }

    const [branchRes, logRes, statusRes] = await Promise.all([
        execGit(['rev-parse', '--abbrev-ref', 'HEAD']),
        execGit(['log', '-1', '--format=%h|%s|%cr']),
        execGit(['status', '--porcelain', '--untracked-files=no'])
    ]);

    if (!branchRes.ok || !logRes.ok) {
        return {
            isGitRepo: false,
            branch: 'standalone',
            commitHash: 'unlinked',
            commitSubject: 'Not linked to GitHub yet (click Pull Latest to sync)',
            commitRelativeTime: '',
            dirtyCount: 0,
            isClean: true
        };
    }

    const parts = (logRes.stdout || '').trim().split('|');
    const dirtyLines = (statusRes.stdout || '').trim().split('\n').filter(Boolean);

    return {
        isGitRepo: true,
        branch: (branchRes.stdout || '').trim() || 'main',
        commitHash: parts[0] || 'unknown',
        commitSubject: parts[1] || '',
        commitRelativeTime: parts[2] || '',
        dirtyCount: dirtyLines.length,
        isClean: dirtyLines.length === 0
    };
}

async function listRemoteBranches(cfgOverride = null) {
    const ctx = buildGitContext(cfgOverride);
    const res = await execGit(['ls-remote', '--heads', ctx.targetUrl], ctx, 12000);
    if (!res.ok) {
        return { ok: false, branches: [], refs: {}, message: formatGitError(res.stderr) };
    }
    const branches = [];
    const refs = {};
    res.stdout.split('\n').forEach(l => {
        const m = l.match(/^([0-9a-f]{7,40})\s+refs\/heads\/(.+)$/i);
        if (m) {
            const name = m[2].trim();
            branches.push(name);
            refs[name] = m[1].slice(0, 7);
        }
    });
    return {
        ok: true,
        branches,
        refs,
        message: `Connected to ${ctx.parsed.owner}/${ctx.parsed.repo}`
    };
}

async function checkForUpdates(cfgOverride = null) {
    const ctx = buildGitContext(cfgOverride);
    const branch = (ctx.cfg.branch || 'main').trim();
    const localInfo = await getLocalRepoStatus();

    // If app was copied/extracted without .git, check GitHub directly using ls-remote (needs no local .git!)
    if (!localInfo.isGitRepo) {
        const remote = await listRemoteBranches(ctx.cfg);
        if (!remote.ok) {
            return {
                ok: false,
                localInfo,
                branch,
                message: remote.message
            };
        }
        saveConfig({ lastCheckedAt: new Date().toISOString() });
        const latestHash = remote.refs[branch] || '';
        return {
            ok: true,
            needsGitInit: true,
            branch,
            branches: remote.branches,
            localInfo,
            aheadCount: 0,
            behindCount: 1,
            updateAvailable: true,
            incomingCommits: latestHash
                ? [`Latest GitHub ${branch} build is ${latestHash} — click "Pull Latest & Restart App" to link and update.`]
                : [`Click "Pull Latest & Restart App" to link this device to GitHub (${branch}).`],
            remoteHead: {
                hash: latestHash,
                subject: 'Latest GitHub release',
                relativeTime: ''
            }
        };
    }

    const fetchRes = await execGit(
        ['fetch', '--quiet', ctx.targetUrl, `+refs/heads/${branch}:refs/remotes/origin/${branch}`],
        ctx,
        20000
    );

    if (!fetchRes.ok) {
        return {
            ok: false,
            localInfo,
            branch,
            message: formatGitError(fetchRes.stderr)
        };
    }

    saveConfig({ lastCheckedAt: new Date().toISOString() });

    const [countsRes, incomingRes, remoteHeadRes, branchesRes, diffFilesRes] = await Promise.all([
        execGit(['rev-list', '--left-right', '--count', `HEAD...refs/remotes/origin/${branch}`], ctx),
        execGit(['log', `HEAD..refs/remotes/origin/${branch}`, '--format=%h — %s (%cr)', '-n', '8'], ctx),
        execGit(['log', '-1', '--format=%h|%s|%cr', `refs/remotes/origin/${branch}`], ctx),
        listRemoteBranches(ctx.cfg),
        execGit(['diff', '--name-only', `HEAD..refs/remotes/origin/${branch}`], ctx)
    ]);

    let aheadCount = 0;
    let behindCount = 0;
    if (countsRes.ok && countsRes.stdout.trim()) {
        const [aheadStr, behindStr] = countsRes.stdout.trim().split(/\s+/);
        aheadCount = parseInt(aheadStr, 10) || 0;
        behindCount = parseInt(behindStr, 10) || 0;
    }

    const incomingCommits = incomingRes.ok
        ? incomingRes.stdout.trim().split('\n').filter(Boolean)
        : [];
    const rParts = (remoteHeadRes.stdout || '').trim().split('|');

    const changedFiles = diffFilesRes.ok
        ? diffFilesRes.stdout.trim().split('\n').map(s => s.trim()).filter(Boolean)
        : [];
    const changedInstaller = changedFiles.includes('install.sh');
    const changedHelpers = changedFiles.filter(f => HOST_HELPER_FILES.includes(f));
    const syncStatus = getPrivilegedSyncStatus();
    const needsFullInstaller = changedInstaller;
    const needsHelperSync = changedHelpers.length > 0 || syncStatus.needsHelperSync;
    const needsRoot = needsFullInstaller || needsHelperSync;
    const rootReason = needsFullInstaller ? 'installer' : (needsHelperSync ? 'helpers' : '');
    const changedRootFiles = Array.from(new Set([
        ...(changedInstaller ? ['install.sh'] : []),
        ...changedHelpers,
        ...syncStatus.outOfSyncHelpers.map(h => h.name)
    ]));

    return {
        ok: true,
        branch,
        branches: branchesRes.ok ? branchesRes.branches : [],
        localInfo,
        aheadCount,
        behindCount,
        updateAvailable: behindCount > 0 || localInfo.branch !== branch || syncStatus.needsHelperSync,
        needsRoot,
        rootReason,
        changedRootFiles,
        outOfSyncHelpers: syncStatus.outOfSyncHelpers,
        incomingCommits,
        remoteHead: {
            hash: rParts[0] || '',
            subject: rParts[1] || '',
            relativeTime: rParts[2] || ''
        }
    };
}

async function installUpdate(options = {}) {
    const forceStashLocal = !!options.forceStashLocal;
    const ctx = buildGitContext();
    const branch = (ctx.cfg.branch || 'main').trim();
    const beforeInfo = await getLocalRepoStatus();

    // Auto-initialize git if the device installation has no .git directory
    const initCheck = await ensureGitInitialized(ctx);
    if (!initCheck.ok) {
        return { ok: false, message: initCheck.message };
    }

    if (!initCheck.initializedNow && beforeInfo.isGitRepo && !beforeInfo.isClean && !forceStashLocal) {
        return {
            ok: false,
            needsForceConfirm: true,
            dirtyCount: beforeInfo.dirtyCount,
            message: `${beforeInfo.dirtyCount} local file(s) have uncommitted modifications.`
        };
    }

    const fetchRes = await execGit(
        ['fetch', '--quiet', ctx.targetUrl, `+refs/heads/${branch}:refs/remotes/origin/${branch}`],
        ctx,
        25000
    );
    if (!fetchRes.ok) {
        return {
            ok: false,
            message: formatGitError(fetchRes.stderr)
        };
    }

    const mainJsPath = path.join(REPO_DIR, 'main.js');
    let mainJsBefore = '';
    try {
        if (fs.existsSync(mainJsPath)) mainJsBefore = fs.readFileSync(mainJsPath, 'utf8');
    } catch (e) {}

    let stashedBackup = false;
    if (!initCheck.initializedNow && beforeInfo.isGitRepo && !beforeInfo.isClean && forceStashLocal) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        // Never pass -u/--include-untracked: local runtime files like package.json, node_modules/, and bass.mp3 are untracked and must stay on disk
        const stashRes = await execGit(['stash', 'push', '-m', `pre-ota-backup-${stamp}`], ctx, 15000);
        stashedBackup = stashRes.ok;
    }

    let applyRes;
    if (initCheck.initializedNow || !beforeInfo.isGitRepo) {
        // Freshly initialized .git: force-checkout tracked files from GitHub while preserving untracked files (e.g. bass.mp3)
        applyRes = await execGit(['checkout', '-f', '-B', branch, `refs/remotes/origin/${branch}`], ctx, 20000);
    } else if (beforeInfo.branch !== branch) {
        applyRes = await execGit(['checkout', '-B', branch, `refs/remotes/origin/${branch}`], ctx, 15000);
    } else if (forceStashLocal) {
        applyRes = await execGit(['reset', '--hard', `refs/remotes/origin/${branch}`], ctx, 15000);
    } else {
        applyRes = await execGit(['merge', '--ff-only', `refs/remotes/origin/${branch}`], ctx, 15000);
        if (!applyRes.ok) {
            return {
                ok: false,
                needsForceConfirm: true,
                dirtyCount: beforeInfo.dirtyCount,
                message: 'Local branch history diverged from GitHub remote. Confirm force-sync to reset cleanly to GitHub.'
            };
        }
    }

    if (!applyRes.ok) {
        return {
            ok: false,
            message: formatGitError(applyRes.stderr || applyRes.stdout)
        };
    }

    if (fs.existsSync(path.join(REPO_DIR, 'package.json')) && beforeInfo.isGitRepo && beforeInfo.commitHash !== 'unknown') {
        const diffPkg = await execGit(['diff', '--name-only', beforeInfo.commitHash, 'HEAD', '--', 'package.json'], ctx, 5000);
        if (diffPkg.ok && diffPkg.stdout.includes('package.json')) {
            await execBin('npm', ['install', '--omit=dev'], 60000);
        }
    }

    let mainJsAfter = '';
    try {
        if (fs.existsSync(mainJsPath)) mainJsAfter = fs.readFileSync(mainJsPath, 'utf8');
    } catch (e) {}
    const mainProcessChanged = mainJsBefore !== mainJsAfter;

    const afterInfo = await getLocalRepoStatus();
    return {
        ok: true,
        initializedGit: initCheck.initializedNow,
        stashedBackup,
        mainProcessChanged,
        beforeHash: beforeInfo.commitHash,
        afterHash: afterInfo.commitHash,
        afterInfo,
        message: initCheck.initializedNow
            ? `Linked to GitHub & updated to ${branch} (${afterInfo.commitHash})`
            : (beforeInfo.commitHash === afterInfo.commitHash
                ? `Already on latest ${branch} (${afterInfo.commitHash})`
                : `Updated ${beforeInfo.commitHash} → ${afterInfo.commitHash}`)
    };
}

module.exports = {
    REPO_DIR,
    CONFIG_FILE,
    ROOT_LIBEXEC_DIR,
    DEFAULT_REPO_URL,
    loadConfig,
    saveConfig,
    parseGithubRepo,
    getLocalRepoStatus,
    getPrivilegedSyncStatus,
    listRemoteBranches,
    checkForUpdates,
    installUpdate
};
