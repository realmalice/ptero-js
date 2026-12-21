import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseCommandArgs, renderStartupCommand } from '../utils/startup';

/**
 * Generic (non-Java) runtimes, used by eggs such as the "Discord Bots" nest.
 * Commands are always executed WITHOUT a shell: the egg's startup string is rendered,
 * tokenised and passed to spawn() as an argv array.
 */
export const GENERIC_SOFTWARE = ['nodejs', 'python'] as const;
export type GenericSoftware = (typeof GENERIC_SOFTWARE)[number];

export function isGenericSoftware(software: string | null | undefined): software is GenericSoftware {
    return GENERIC_SOFTWARE.includes(software as GenericSoftware);
}

/** Only env-style names are forwarded to the child process. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const BLOCKED_ENV = new Set(['PATH', 'HOME', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'NODE_OPTIONS', 'PYTHONPATH', 'PYTHONSTARTUP']);

export function buildChildEnv(
    base: Record<string, string>,
    envMap: Record<string, string>,
    software: GenericSoftware
): Record<string, string> {
    const env: Record<string, string> = { ...base };
    for (const [key, value] of Object.entries(envMap)) {
        if (!ENV_NAME.test(key) || BLOCKED_ENV.has(key.toUpperCase())) continue;
        env[key] = value ?? '';
    }
    if (software === 'python') env.PYTHONUNBUFFERED = '1';
    if (software === 'nodejs') env.NODE_ENV = env.NODE_ENV || 'production';
    return env;
}

/** Resolves START_DIR inside the server directory; throws on path traversal. */
export function resolveWorkDir(serverDir: string, startDir: string | undefined): string {
    const root = path.resolve(serverDir);
    const target = path.resolve(root, (startDir || '').trim() || '.');
    if (target !== root && !target.startsWith(root + path.sep)) {
        throw new Error('START_DIR must stay inside the server directory.');
    }
    return target;
}

/**
 * Renders the startup template ("node {{MAIN_FILE}}") into [command, ...args].
 * `python`/`python3` transparently uses the server's .venv when the installer created one.
 */
export function buildGenericLaunch(
    template: string,
    variables: Record<string, string | number | undefined>,
    workDir: string
): { command: string; args: string[] } {
    const argv = parseCommandArgs(renderStartupCommand(template, variables)).filter((a) => a.length > 0);
    if (argv.length === 0) throw new Error('Startup command is empty.');
    let [command, ...args] = argv;
    if (command === 'python' || command === 'python3') {
        const venvPython = path.join(workDir, '.venv', 'bin', 'python');
        if (fs.existsSync(venvPython)) command = venvPython;
        else command = 'python3';
    }
    return { command, args };
}

const SAFE_BRANCH = /^[A-Za-z0-9._\/-]{1,100}$/;

export function validateGitAddress(address: string): string {
    const trimmed = address.trim();
    if (!/^https:\/\/[A-Za-z0-9.-]+\/[A-Za-z0-9._~\/%+-]+$/.test(trimmed)) {
        throw new Error('Git Repo Address must be a plain https:// URL (e.g. https://github.com/user/repo).');
    }
    return trimmed.endsWith('.git') ? trimmed : `${trimmed}.git`;
}

const redact = (text: string) => text.replace(/\/\/[^/@\s]+@/g, '//***@');

/** Space-separated npm package names; anything that looks like an option or URL is rejected. */
function packageList(value: string | undefined): string[] {
    const names = (value || '').split(/\s+/).filter(Boolean);
    for (const name of names) {
        if (!/^(@[a-z0-9._~-]+\/)?[a-z0-9][a-z0-9._~-]*(@[A-Za-z0-9.^~-]+)?$/i.test(name)) {
            throw new Error(`Invalid package name: ${name}`);
        }
    }
    return names;
}

function run(
    command: string,
    args: string[],
    cwd: string,
    env: Record<string, string>,
    onLog: (line: string) => void,
    timeoutMs = 10 * 60_000
): Promise<void> {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
        const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
        const forward = (chunk: Buffer) => {
            for (const line of chunk.toString('utf8').split(/\r?\n/)) {
                if (line.trim()) onLog(redact(line));
            }
        };
        child.stdout.on('data', forward);
        child.stderr.on('data', forward);
        child.on('error', (err) => {
            clearTimeout(timer);
            reject(new Error(`Could not run "${command}": ${err.message}`));
        });
        child.on('close', (code) => {
            clearTimeout(timer);
            if (code === 0) resolve();
            else reject(new Error(redact(`"${command} ${args.join(' ')}" exited with code ${code}`)));
        });
    });
}

/** True when package.json lists a dependency that is not in node_modules. */
export function hasMissingNodeDependencies(workDir: string): boolean {
    try {
        const pkg = JSON.parse(fs.readFileSync(path.join(workDir, 'package.json'), 'utf8'));
        return Object.keys(pkg.dependencies || {}).some(
            (name) => !fs.existsSync(path.join(workDir, 'node_modules', name))
        );
    } catch {
        return false;
    }
}

/** Uses MAIN_FILE if it exists, otherwise finds the entry file automatically. */
export function detectMainFile(workDir: string, software: GenericSoftware, preferred?: string): string {
    const exists = (f: string) => !!f && fs.existsSync(path.join(workDir, f)) && fs.statSync(path.join(workDir, f)).isFile();
    const candidates: string[] = [(preferred || '').trim()];
    if (software === 'nodejs') {
        try {
            const pkg = JSON.parse(fs.readFileSync(path.join(workDir, 'package.json'), 'utf8'));
            const script = /^node\s+([^\s-]\S*)$/.exec(pkg.scripts?.start || '');
            candidates.push(script?.[1] || '', pkg.main || '');
        } catch {
            // no readable package.json
        }
        candidates.push('src/shard.js', 'src/index.js', 'index.js', 'bot.js');
    } else {
        candidates.push('bot.py', 'main.py', 'app.py');
    }
    return candidates.find(exists) || (preferred || '').trim();
}

export interface GenericInstallOptions {
    serverDir: string;
    software: GenericSoftware;
    envMap: Record<string, string>;
    baseEnv: Record<string, string>;
    onLog: (line: string) => void;
}

/** Clones the bot repo (unless USER_UPLOAD is on) and installs its dependencies. */
export async function installGenericServer(opts: GenericInstallOptions): Promise<void> {
    const { serverDir, software, envMap, baseEnv, onLog } = opts;
    fs.mkdirSync(serverDir, { recursive: true });
    const env = buildChildEnv(baseEnv, {}, software);
    const upload = ['1', 'true'].includes((envMap.USER_UPLOAD || '0').toLowerCase());

    if (!upload && envMap.GIT_ADDRESS?.trim()) {
        const url = validateGitAddress(envMap.GIT_ADDRESS);
        const branch = (envMap.BRANCH || '').trim();
        if (branch && !SAFE_BRANCH.test(branch)) throw new Error('Install Branch contains invalid characters.');

        if (fs.existsSync(path.join(serverDir, '.git'))) {
            onLog('Repository already present — pulling latest changes');
            await run('git', ['pull', '--ff-only'], serverDir, env, onLog);
        } else if (fs.readdirSync(serverDir).length === 0) {
            onLog(`Cloning ${url}`);
            const user = (envMap.USERNAME || '').trim();
            const token = (envMap.ACCESS_TOKEN || '').trim();
            const cloneUrl = user && token
                ? url.replace('https://', `https://${encodeURIComponent(user)}:${encodeURIComponent(token)}@`)
                : url;
            const args = ['clone', '--depth', '1'];
            if (branch) args.push('--branch', branch);
            args.push('--', cloneUrl, '.');
            await run('git', args, serverDir, env, onLog);
        } else {
            onLog('Server directory is not empty and has no .git — skipping clone.');
        }
    } else {
        onLog(upload ? 'USER_UPLOAD is on — upload your files in the File Manager.' : 'No Git Repo Address set — upload your files in the File Manager.');
    }

    const workDir = resolveWorkDir(serverDir, envMap.START_DIR);
    if (!fs.existsSync(workDir)) {
        onLog(`Start directory "${envMap.START_DIR || '.'}" does not exist yet; skipping dependency install.`);
        return;
    }

    if (software === 'nodejs') {
        const remove = packageList(envMap.UNNODE_PACKAGES);
        if (remove.length) await run('npm', ['uninstall', ...remove], workDir, env, onLog);
        const add = packageList(envMap.NODE_PACKAGES);
        if (add.length) await run('npm', ['install', ...add], workDir, env, onLog);
    }

    if (software === 'nodejs' && fs.existsSync(path.join(workDir, 'package.json'))) {
        onLog('Installing Node.js dependencies (npm install --omit=dev)');
        await run('npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], workDir, env, onLog);
    }

    if (software === 'python') {
        const requirements = (envMap.REQUIREMENTS_FILE || '').trim() || 'requirements.txt';
        const hasRequirements = fs.existsSync(resolveWorkDir(workDir, requirements));
        const extra = (envMap.PY_PACKAGES || '').split(/\s+/).filter(Boolean);
        for (const name of extra) {
            if (!/^[A-Za-z0-9][A-Za-z0-9._-]*(\[[A-Za-z0-9,._-]+\])?([<>=!~]=?[A-Za-z0-9.*]+)?$/.test(name)) {
                throw new Error(`Invalid package name: ${name}`);
            }
        }
        if (hasRequirements || extra.length) {
            onLog('Creating Python virtual environment (.venv)');
            await run('python3', ['-m', 'venv', '.venv'], workDir, env, onLog);
            const pip = path.join(workDir, '.venv', 'bin', 'pip');
            if (extra.length) await run(pip, ['install', '--no-cache-dir', ...extra], workDir, env, onLog);
            if (hasRequirements) await run(pip, ['install', '--no-cache-dir', '-r', requirements], workDir, env, onLog);
            fs.writeFileSync(path.join(workDir, '.venv', '.installed'), '');
        }
    }
    onLog('Install complete.');
}
