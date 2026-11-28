/**
 * updater.js
 * Private GitHub Repository Self-Updater for StreamingDevice-Host
 * Supports Read-Only SSH Deploy Keys (ed25519) and Fine-Grained GitHub PATs (HTTPS)
 * without leaking credentials into .git/config or blocking on terminal prompts.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const REPO_DIR = __dirname;
const CONFIG_DIR = path.join(os.homedir(), '.config', 'streaming-device');
const CONFIG_FILE = path.join(CONFIG_DIR, 'updater.json');
const DEFAULT_SSH_KEY_PATH = path.join(os.homedir(), '.ssh', 'streaming_device_deploy_ed25519');
const DEFAULT_REPO_URL = 'https://github.com/JakeRowe113/StreamingDevice-Host.git';

const DEFAULT_CONFIG = {
    repoUrl: DEFAULT_REPO_URL,
    branch: 'main',
    authMethod: 'ssh',       // 'ssh' | 'pat' | 'system'
    pat: '',
    sshKeyPath: DEFAULT_SSH_KEY_PATH,
    autoUpdateOnBoot: false,
    lastCheckedAt: null
};

function loadConfig() {
    try {
        if (fs.existsSync(CONFIG_FILE)) {
            const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
            return Object.assign({}, DEFAULT_CONFIG, raw);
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
        try { fs.chmodSync(CONFIG_FILE, 0o600); } catch (e) {}
    } catch (e) {
        console.error('Failed to save updater config:', e);
    }
    return merged;
}

function parseGithubRepo(repoUrl) {
    const raw = (repoUrl || DEFAULT_REPO_URL).trim();
    const httpsMatch = raw.match(/github\.com[/:]([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i);
    if (httpsMatch) {
        const owner = httpsMatch[1];
        const repo = httpsMatch[2];
        return {
            owner,
            repo,
            httpsUrl: `https://github.com/${owner}/${repo}.git`,
            sshUrl: `git@github.com:${owner}/${repo}.git`,
            webUrl: `https://github.com/${owner}/${repo}`
        };
    }
    return {
        owner: 'JakeRowe113',
        repo: 'StreamingDevice-Host',
        httpsUrl: raw,
        sshUrl: raw,
        webUrl: 'https://github.com/JakeRowe113/StreamingDevice-Host'
    };
}

function buildGitAuthContext(cfgOverride = null) {
    const cfg = cfgOverride || loadConfig();
    const parsed = parseGithubRepo(cfg.repoUrl);
    const env = Object.assign({}, process.env, {
        GIT_TERMINAL_PROMPT: '0',
        GCM_INTERACTIVE: 'never',
        LC_ALL: 'C'
    });
    const argsPrefix = [];
    let targetUrl = cfg.repoUrl || parsed.httpsUrl;

    if (cfg.authMethod === 'ssh') {
        targetUrl = parsed.sshUrl;
        const keyPath = cfg.sshKeyPath || DEFAULT_SSH_KEY_PATH;
        env.GIT_SSH_COMMAND = `ssh -i "${keyPath}" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o BatchMode=yes -o ConnectTimeout=10`;
    } else if (cfg.authMethod === 'pat') {
        targetUrl = parsed.httpsUrl;
        const token = (cfg.pat || '').trim();
        if (token) {
            const basic = Buffer.from(`x-access-token:${token}`, 'utf8').toString('base64');
            argsPrefix.push('-c', `http.https://github.com/.extraheader=Authorization: Basic ${basic}`);
        }
    } else {
        // 'system' credentials mode
        env.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10';
    }

    return { cfg, parsed, targetUrl, argsPrefix, env };
}

function execGit(gitArgs, ctx = null, timeout = 15000) {
    const context = ctx || buildGitAuthContext();
    const fullArgs = [...context.argsPrefix, ...gitArgs];
    return new Promise((resolve) => {
        execFile('git', fullArgs, { cwd: REPO_DIR, env: context.env, timeout }, (error, stdout, stderr) => {
            resolve({
                ok: !error,
                stdout: (stdout || '').toString(),
                stderr: (stderr || '').toString(),
                error
            });
        });
    });
}

function execBin(bin, args, env = process.env, timeout = 10000) {
    return new Promise((resolve) => {
        execFile(bin, args, { cwd: REPO_DIR, env, timeout }, (error, stdout, stderr) => {
            resolve({
                ok: !error,
                stdout: (stdout || '').toString(),
                stderr: (stderr || '').toString(),
                error
            });
        });
    });
}

function formatGitAuthError(stderr, authMethod, parsed) {
    const msg = (stderr || '').trim();
    if (/Permission denied \(publickey\)/i.test(msg) || /Host key verification failed/i.test(msg)) {
        return `SSH key not authorized yet. Copy your Device Deploy Key below and add it at ${parsed.webUrl}/settings/keys`;
    }
    if (/Authentication failed|403|401|could not read Username|terminal prompts disabled/i.test(msg)) {
        if (authMethod === 'pat') {
            return 'GitHub Personal Access Token was rejected or is empty. Ensure the Fine-Grained PAT has "Contents: Read-only" access to this repository.';
        }
        return 'Private repository requires authentication. Set up an SSH Deploy Key or Personal Access Token below.';
    }
    if (/Repository not found/i.test(msg)) {
        return 'Repository not found or credentials do not have read permission for this private repo.';
    }
    return msg || 'Failed to reach GitHub repository.';
}

async function getSshDeployKeyInfo() {
    const cfg = loadConfig();
    const keyPath = cfg.sshKeyPath || DEFAULT_SSH_KEY_PATH;
    const pubPath = `${keyPath}.pub`;
    const exists = fs.existsSync(keyPath) && fs.existsSync(pubPath);
    if (!exists) {
        return { exists: false, keyPath, publicKey: '', fingerprint: '' };
    }
    let publicKey = '';
    try { publicKey = fs.readFileSync(pubPath, 'utf8').trim(); } catch (e) {}
    const fpRes = await execBin('ssh-keygen', ['-lf', pubPath]);
    return {
        exists: true,
        keyPath,
        publicKey,
        fingerprint: fpRes.ok ? fpRes.stdout.trim() : ''
    };
}

async function generateSshDeployKey(overwrite = false) {
    const cfg = loadConfig();
    const keyPath = cfg.sshKeyPath || DEFAULT_SSH_KEY_PATH;
    const sshDir = path.dirname(keyPath);

    try {
        if (!fs.existsSync(sshDir)) {
            fs.mkdirSync(sshDir, { recursive: true, mode: 0o700 });
        }
        try { fs.chmodSync(sshDir, 0o700); } catch (e) {}

        if (overwrite) {
            try { if (fs.existsSync(keyPath)) fs.unlinkSync(keyPath); } catch (e) {}
            try { if (fs.existsSync(`${keyPath}.pub`)) fs.unlinkSync(`${keyPath}.pub`); } catch (e) {}
        }

        if (!fs.existsSync(keyPath) || !fs.existsSync(`${keyPath}.pub`)) {
            const comment = `streaming-device@${os.hostname()}`;
            const genRes = await execBin('ssh-keygen', ['-t', 'ed25519', '-N', '', '-f', keyPath, '-C', comment]);
            if (!genRes.ok) {
                return { ok: false, message: genRes.stderr.trim() || 'ssh-keygen failed' };
            }
            try { fs.chmodSync(keyPath, 0o600); } catch (e) {}
        }

        const info = await getSshDeployKeyInfo();
        return Object.assign({ ok: true }, info);
    } catch (e) {
        return { ok: false, message: e.message };
    }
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

async function testConnection(cfgOverride = null) {
    const ctx = buildGitAuthContext(cfgOverride);
    if (ctx.cfg.authMethod === 'ssh') {
        const keyInfo = await getSshDeployKeyInfo();
        if (!keyInfo.exists) {
            return {
                ok: false,
                branches: [],
                message: 'No SSH Deploy Key generated yet. Click "Generate SSH Deploy Key" first.'
            };
        }
    } else if (ctx.cfg.authMethod === 'pat' && !(ctx.cfg.pat || '').trim()) {
        return {
            ok: false,
            branches: [],
            message: 'Enter a GitHub Personal Access Token first.'
        };
    }

    const res = await execGit(['ls-remote', '--heads', ctx.targetUrl], ctx, 15000);
    if (!res.ok) {
        return {
            ok: false,
            branches: [],
            message: formatGitAuthError(res.stderr, ctx.cfg.authMethod, ctx.parsed)
        };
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
        message: `Authenticated with ${ctx.parsed.owner}/${ctx.parsed.repo} (${branches.length} branch${branches.length === 1 ? '' : 'es'} accessible)`
    };
}

async function checkForUpdates(cfgOverride = null) {
    const ctx = buildGitAuthContext(cfgOverride);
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
            message: formatGitAuthError(fetchRes.stderr, ctx.cfg.authMethod, ctx.parsed)
        };
    }

    saveConfig({ lastCheckedAt: new Date().toISOString() });

    const [countsRes, incomingRes, remoteHeadRes] = await Promise.all([
        execGit(['rev-list', '--left-right', '--count', `HEAD...refs/remotes/origin/${branch}`], ctx),
        execGit(['log', `HEAD..refs/remotes/origin/${branch}`, '--format=%h — %s (%cr)', '-n', '8'], ctx),
        execGit(['log', '-1', '--format=%h|%s|%cr', `refs/remotes/origin/${branch}`], ctx)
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
    const ctx = buildGitAuthContext();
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
            message: formatGitAuthError(fetchRes.stderr, ctx.cfg.authMethod, ctx.parsed)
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

    // If package.json exists and changed, install production dependencies automatically
    if (fs.existsSync(path.join(REPO_DIR, 'package.json')) && beforeInfo.commitHash !== 'unknown') {
        const diffPkg = await execGit(['diff', '--name-only', beforeInfo.commitHash, 'HEAD', '--', 'package.json'], ctx, 5000);
        if (diffPkg.ok && diffPkg.stdout.includes('package.json')) {
            await execBin('npm', ['install', '--omit=dev'], process.env, 60000);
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
    getSshDeployKeyInfo,
    generateSshDeployKey,
    getLocalRepoStatus,
    testConnection,
    checkForUpdates,
    installUpdate
};
