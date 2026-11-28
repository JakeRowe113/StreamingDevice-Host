/**
 * updater.js
 * GitHub Repository Self-Updater for StreamingDevice-Host (Public HTTPS)
 * Pulls updates directly from https://github.com/JakeRowe113/StreamingDevice-Host.git
 * with zero authentication required.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const REPO_DIR = __dirname;
const CONFIG_DIR = path.join(os.homedir(), '.config', 'streaming-device');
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
    return new Promise((resolve) => {
        execFile('git', gitArgs, { cwd: REPO_DIR, env: context.env, timeout }, (error, stdout, stderr) => {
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
    return msg || 'Failed to communicate with GitHub.';
}

async function getLocalRepoStatus() {
    const [branchRes, logRes, statusRes] = await Promise.all([
        execGit(['rev-parse', '--abbrev-ref', 'HEAD']),
        execGit(['log', '-1', '--format=%h|%s|%cr']),
        execGit(['status', '--porcelain'])
    ]);

    const parts = (logRes.stdout || '').trim().split('|');
    const dirtyLines = (statusRes.stdout || '').trim().split('\n').filter(Boolean);

    return {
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
        return { ok: false, branches: [], message: formatGitError(res.stderr) };
    }
    const branches = res.stdout
        .split('\n')
        .map(l => {
            const m = l.match(/refs\/heads\/(.+)$/);
            return m ? m[1].trim() : null;
        })
        .filter(Boolean);
    return {
        ok: true,
        branches,
        message: `Connected to ${ctx.parsed.owner}/${ctx.parsed.repo}`
    };
}

async function checkForUpdates(cfgOverride = null) {
    const ctx = buildGitContext(cfgOverride);
    const branch = (ctx.cfg.branch || 'main').trim();
    const localInfo = await getLocalRepoStatus();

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

    const [countsRes, incomingRes, remoteHeadRes, branchesRes] = await Promise.all([
        execGit(['rev-list', '--left-right', '--count', `HEAD...refs/remotes/origin/${branch}`], ctx),
        execGit(['log', `HEAD..refs/remotes/origin/${branch}`, '--format=%h — %s (%cr)', '-n', '8'], ctx),
        execGit(['log', '-1', '--format=%h|%s|%cr', `refs/remotes/origin/${branch}`], ctx),
        listRemoteBranches(ctx.cfg)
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

    return {
        ok: true,
        branch,
        branches: branchesRes.ok ? branchesRes.branches : [],
        localInfo,
        aheadCount,
        behindCount,
        updateAvailable: behindCount > 0 || localInfo.branch !== branch,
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

    if (!beforeInfo.isClean && !forceStashLocal) {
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

    let stashedBackup = false;
    if (!beforeInfo.isClean && forceStashLocal) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const stashRes = await execGit(['stash', 'push', '-u', '-m', `pre-ota-backup-${stamp}`], ctx, 15000);
        stashedBackup = stashRes.ok;
    }

    let applyRes;
    if (beforeInfo.branch !== branch) {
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
            message: applyRes.stderr.trim() || applyRes.stdout.trim() || 'Git update failed.'
        };
    }

    if (fs.existsSync(path.join(REPO_DIR, 'package.json')) && beforeInfo.commitHash !== 'unknown') {
        const diffPkg = await execGit(['diff', '--name-only', beforeInfo.commitHash, 'HEAD', '--', 'package.json'], ctx, 5000);
        if (diffPkg.ok && diffPkg.stdout.includes('package.json')) {
            await execBin('npm', ['install', '--omit=dev'], 60000);
        }
    }

    const afterInfo = await getLocalRepoStatus();
    return {
        ok: true,
        stashedBackup,
        beforeHash: beforeInfo.commitHash,
        afterHash: afterInfo.commitHash,
        afterInfo,
        message: beforeInfo.commitHash === afterInfo.commitHash
            ? `Already on latest ${branch} (${afterInfo.commitHash})`
            : `Updated ${beforeInfo.commitHash} → ${afterInfo.commitHash}`
    };
}

module.exports = {
    REPO_DIR,
    CONFIG_FILE,
    DEFAULT_REPO_URL,
    loadConfig,
    saveConfig,
    parseGithubRepo,
    getLocalRepoStatus,
    listRemoteBranches,
    checkForUpdates,
    installUpdate
};
