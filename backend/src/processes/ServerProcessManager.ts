import { ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../config/index';
import { db } from '../database/connection';
import { ensureJavaRuntime } from '../minecraft/java';
import { installMinecraftServer, SupportedSoftware, writeEulaFile, writeServerProperties } from '../minecraft/software';
import { logger } from '../utils/logger';
import { buildSafeServerJavaArgs } from '../utils/startup';
import { buildChildEnv, buildGenericLaunch, installGenericServer, hasMissingNodeDependencies, detectMainFile, isGenericSoftware, resolveWorkDir } from './generic';
import { limitCpu, memoryCeiling, readGroupUsage } from './resources';

export type ServerPowerState = 'offline' | 'starting' | 'running' | 'stopping';

export interface ServerStats {
    memory_bytes: number;
    memory_limit_bytes: number;
    cpu_absolute: number;
    network: { rx_bytes: number; tx_bytes: number };
    uptime: number;
    state: ServerPowerState;
    disk_bytes: number;
}

interface ManagedServer {
    uuid: string;
    serverId: number;
    process: ChildProcess | null;
    state: ServerPowerState;
    startedAt: number | null;
    logs: string[];
    stopRequested: boolean;
    stopTimer: NodeJS.Timeout | null;
    restartTimestamps: number[];
    lastCpuTicks: number | null;
    lastSampleAt: number | null;
    diskSizeUpdatedAt: number;
    diskSizePromise: Promise<number> | null;
    pendingFileLogs: string[];
    memoryCeilingBytes: number;
    overMemorySamples: number;
    logFlushTimer: NodeJS.Timeout | null;
    stats: ServerStats;
}

type WsListener = (event: string, data: string) => void;

const MAX_LOG_BUFFER = 500;
// Walking node_modules is CPU-heavy; file operations invalidate this cache anyway.
const DISK_CACHE_TTL_MS = 5 * 60_000;
const LOG_TAIL_BYTES = 128 * 1024;
const MAX_LINE_LENGTH = 4000;
const LOG_FLUSH_INTERVAL_MS = 500;
const LOG_FLUSH_BATCH_SIZE = 64;

export const JTG_TERMINAL_PRELUDE = '\u001b[1m\u001b[33mcontainer@JTG STUDIO~ \u001b[0m';

export function formatJtgConsoleLine(message: string): string {
    return `${JTG_TERMINAL_PRELUDE}${message}\u001b[0m`;
}

export async function computeDirectorySizeAsync(dirPath: string): Promise<number> {
    try {
        await fs.promises.access(dirPath);
    } catch {
        return 0;
    }

    let total = 0;
    const stack: string[] = [dirPath];

    while (stack.length > 0) {
        const current = stack.pop()!;
        let entries: fs.Dirent[];
        try {
            entries = await fs.promises.readdir(current, { withFileTypes: true });
        } catch {
            continue;
        }

        const filePaths: string[] = [];
        for (const entry of entries) {
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) {
                stack.push(full);
            } else if (entry.isFile()) {
                filePaths.push(full);
            }
        }

        for (let i = 0; i < filePaths.length; i += 64) {
            const batch = filePaths.slice(i, i + 64);
            const sizes = await Promise.all(
                batch.map(async (filePath) => {
                    try {
                        const st = await fs.promises.stat(filePath);
                        return st.size;
                    } catch {
                        return 0;
                    }
                })
            );
            for (const sz of sizes) {
                total += sz;
            }
        }
    }

    return total;
}

async function readHostNetworkBytesAsync(): Promise<{ rx: number; tx: number }> {
    try {
        const netDev = await fs.promises.readFile('/proc/net/dev', 'utf8');
        let rx = 0;
        let tx = 0;
        for (const line of netDev.split('\n').slice(2)) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('lo:')) continue;
            const parts = trimmed.split(/[:\s]+/).filter(Boolean);
            if (parts.length >= 10) {
                rx += Number(parts[1] || 0);
                tx += Number(parts[9] || 0);
            }
        }
        return { rx, tx };
    } catch {
        return { rx: 0, tx: 0 };
    }
}

/**
 * Signals the server process AND everything it spawned (shards, npm, wrappers).
 * Children are spawned `detached`, so each one leads its own process group.
 */
export function signalTree(child: ChildProcess, signal: NodeJS.Signals): void {
    if (child.pid && process.platform !== 'win32') {
        try {
            process.kill(-child.pid, signal);
            return;
        } catch {
            // group already gone, fall back to the direct child
        }
    }
    child.kill(signal);
}

class ServerProcessManager {
    private servers = new Map<string, ManagedServer>();
    private listeners = new Map<string, Set<WsListener>>();
    private monitorInterval: NodeJS.Timeout | null = null;
    private isSampling = false;

    startMonitor(): void {
        if (this.monitorInterval) return;
        this.monitorInterval = setInterval(() => {
            this.sampleAllServers().catch((err) => logger.error('Monitor sample error', { err: String(err) }));
        }, 2000);
    }

    stopMonitor(): void {
        if (this.monitorInterval) {
            clearInterval(this.monitorInterval);
            this.monitorInterval = null;
        }
    }

    getServerDir(uuid: string): string {
        const dir = path.join(config.paths.serversDir, uuid);
        fs.mkdirSync(dir, { recursive: true });
        return dir;
    }

    private refreshDiskSize(managed: ManagedServer): Promise<number> {
        if (managed.diskSizePromise) return managed.diskSizePromise;
        const dirPath = this.getServerDir(managed.uuid);
        managed.diskSizePromise = computeDirectorySizeAsync(dirPath)
            .then((size) => {
                managed.stats.disk_bytes = size;
                managed.diskSizeUpdatedAt = Date.now();
                return size;
            })
            .catch(() => managed.stats.disk_bytes)
            .finally(() => {
                managed.diskSizePromise = null;
            });
        return managed.diskSizePromise;
    }

    invalidateDiskCache(uuid: string): void {
        const managed = this.servers.get(uuid);
        if (managed) {
            managed.diskSizeUpdatedAt = 0;
        }
    }

    private getOrCreateManaged(serverId: number, uuid: string, memoryMb: number): ManagedServer {
        let managed = this.servers.get(uuid);
        if (!managed) {
            const logFile = path.join(config.paths.logsDir, `server-${uuid}.log`);
            let initialLogs: string[] = [];
            if (fs.existsSync(logFile)) {
                try {
                    const size = fs.statSync(logFile).size;
                    const tail = Buffer.alloc(Math.min(size, LOG_TAIL_BYTES));
                    const fd = fs.openSync(logFile, 'r');
                    try {
                        fs.readSync(fd, tail, 0, tail.length, size - tail.length);
                    } finally {
                        fs.closeSync(fd);
                    }
                    initialLogs = tail.toString('utf8').split('\n').filter(Boolean).slice(-MAX_LOG_BUFFER);
                } catch {
                    initialLogs = [];
                }
            }
            managed = {
                uuid,
                serverId,
                process: null,
                state: 'offline',
                startedAt: null,
                logs: initialLogs,
                stopRequested: false,
                stopTimer: null,
                restartTimestamps: [],
                lastCpuTicks: null,
                lastSampleAt: null,
                diskSizeUpdatedAt: 0,
                diskSizePromise: null,
                pendingFileLogs: [],
                memoryCeilingBytes: 0,
                overMemorySamples: 0,
                logFlushTimer: null,
                stats: {
                    memory_bytes: 0,
                    memory_limit_bytes: memoryMb * 1024 * 1024,
                    cpu_absolute: 0,
                    network: { rx_bytes: 0, tx_bytes: 0 },
                    uptime: 0,
                    state: 'offline',
                    disk_bytes: 0,
                },
            };
            this.servers.set(uuid, managed);
            void this.refreshDiskSize(managed);
        }
        managed.stats.memory_limit_bytes = Math.max(0, Number(memoryMb || 0)) * 1024 * 1024;
        return managed;
    }

    subscribe(uuid: string, listener: WsListener): () => void {
        if (!this.listeners.has(uuid)) {
            this.listeners.set(uuid, new Set());
        }
        this.listeners.get(uuid)!.add(listener);
        return () => {
            const set = this.listeners.get(uuid);
            if (set) {
                set.delete(listener);
                if (set.size === 0) this.listeners.delete(uuid);
            }
        };
    }

    /** Scheduled auto-restarts, so Stop/Kill can cancel them. */
    private restartTimers = new Map<string, ReturnType<typeof setTimeout>>();
    /** Starts in progress, so two callers can never spawn two processes. */
    private pendingStarts = new Map<number, Promise<void>>();

    private cancelAutoRestart(uuid: string): void {
        clearTimeout(this.restartTimers.get(uuid));
        this.restartTimers.delete(uuid);
    }

    emit(uuid: string, event: string, data: string): void {
        const set = this.listeners.get(uuid);
        if (!set) return;
        for (const cb of set) {
            try {
                cb(event, data);
            } catch {
                // ignore listener failure
            }
        }
    }

    private async flushLogFile(managed: ManagedServer): Promise<void> {
        if (managed.logFlushTimer) {
            clearTimeout(managed.logFlushTimer);
            managed.logFlushTimer = null;
        }
        if (managed.pendingFileLogs.length === 0) return;
        const payload = managed.pendingFileLogs.join('');
        managed.pendingFileLogs.length = 0;
        try {
            await fs.promises.appendFile(path.join(config.paths.logsDir, `server-${managed.uuid}.log`), payload);
        } catch {
            // ignore
        }
    }

    private appendLog(uuid: string, managed: ManagedServer, line: string, wsEvent = 'console output'): void {
        const clean = line.replace(/\r?\n$/, '').slice(0, MAX_LINE_LENGTH);
        managed.logs.push(clean);
        if (managed.logs.length > MAX_LOG_BUFFER) {
            managed.logs.shift();
        }
        managed.pendingFileLogs.push(clean + '\n');
        if (managed.pendingFileLogs.length >= LOG_FLUSH_BATCH_SIZE) {
            void this.flushLogFile(managed);
        } else if (!managed.logFlushTimer) {
            managed.logFlushTimer = setTimeout(() => {
                void this.flushLogFile(managed);
            }, LOG_FLUSH_INTERVAL_MS);
        }
        this.emit(uuid, wsEvent, clean);
    }

    getLogs(uuid: string): string[] {
        return this.servers.get(uuid)?.logs || [];
    }

    async getStats(serverId: number, uuid: string, memoryMb: number): Promise<ServerStats> {
        const managed = this.getOrCreateManaged(serverId, uuid, memoryMb);
        if (managed.diskSizeUpdatedAt === 0) {
            await this.refreshDiskSize(managed);
        } else if (Date.now() - managed.diskSizeUpdatedAt > DISK_CACHE_TTL_MS) {
            void this.refreshDiskSize(managed);
        }
        managed.stats.uptime = managed.startedAt ? Date.now() - managed.startedAt : 0;
        managed.stats.state = managed.state;
        return { ...managed.stats };
    }

    getState(uuid: string): ServerPowerState {
        return this.servers.get(uuid)?.state || 'offline';
    }

    private async loadServerContext(serverId: number) {
        const server = await db.queryOne<any>(
            `SELECT s.*, e.software_type, e.config_stop, e.config_startup, a.port AS primary_port, a.ip AS primary_ip
             FROM servers s
             JOIN eggs e ON e.id = s.egg_id
             LEFT JOIN allocations a ON a.id = s.allocation_id
             WHERE s.id = ?`,
            [serverId]
        );
        if (!server) throw new Error('Server not found');
        const vars = await db.query<{ env_variable: string; variable_value: string }>(
            `SELECT ev.env_variable, COALESCE(sv.variable_value, ev.default_value) AS variable_value
             FROM egg_variables ev
             LEFT JOIN server_variables sv ON sv.variable_id = ev.id AND sv.server_id = ?
             WHERE ev.egg_id = ?`,
            [serverId, server.egg_id]
        );
        const envMap: Record<string, string> = {};
        for (const v of vars) {
            envMap[v.env_variable] = v.variable_value;
        }
        return { server, envMap };
    }

    async installServer(serverId: number): Promise<void> {
        const { server, envMap } = await this.loadServerContext(serverId);
        const managed = this.getOrCreateManaged(server.id, server.uuid, server.memory);
        const serverDir = this.getServerDir(server.uuid);

        await db.execute("UPDATE servers SET status = 'installing' WHERE id = ?", [server.id]);
        this.emit(server.uuid, 'install started', '');

        try {
            if (isGenericSoftware(server.software_type)) {
                await installGenericServer({
                    serverDir,
                    software: server.software_type,
                    envMap,
                    baseEnv: this.baseChildEnv(serverDir, server.primary_port),
                    onLog: (line) => this.appendLog(server.uuid, managed, line, 'install output'),
                });
                await db.execute('UPDATE servers SET status = NULL, installed_at = CURRENT_TIMESTAMP WHERE id = ?', [
                    server.id,
                ]);
                this.emit(server.uuid, 'install completed', '');
                return;
            }

            const software = (server.software_type || 'paper') as SupportedSoftware;
            const mcVersion = envMap.MINECRAFT_VERSION || 'latest';
            const jarFile = envMap.SERVER_JARFILE || 'server.jar';

            const { installedMcVersion } = await installMinecraftServer({
                serverDir,
                software,
                mcVersion,
                jarFile,
                buildNumber: envMap.BUILD_NUMBER,
                loaderVersion: envMap.LOADER_VERSION,
                forgeVersion: envMap.FORGE_VERSION,
                neoforgeVersion: envMap.NEOFORGE_VERSION,
                serverPort: server.primary_port || 25565,
                serverName: server.name,
                acceptEula: true,
                onLog: (line) => this.appendLog(server.uuid, managed, line, 'install output'),
            });

            try {
                fs.writeFileSync(path.join(serverDir, '.mc-version'), installedMcVersion + '\n');
            } catch {
                // ignore
            }

            await db.execute('UPDATE servers SET status = NULL, installed_at = CURRENT_TIMESTAMP WHERE id = ?', [
                server.id,
            ]);
            this.emit(server.uuid, 'install completed', '');
        } catch (err) {
            const msg = `Installation failed: ${(err as Error).message}`;
            this.appendLog(server.uuid, managed, msg, 'daemon error');
            await db.execute('UPDATE servers SET status = NULL WHERE id = ?', [server.id]);
            this.emit(server.uuid, 'install completed', '');
            throw err;
        }
    }

    async handlePowerAction(serverId: number, signal: 'start' | 'stop' | 'restart' | 'kill'): Promise<void> {
        const { server } = await this.loadServerContext(serverId);
        if (server.status === 'suspended') {
            throw new Error('Server is suspended');
        }
        if (server.status === 'installing') {
            throw new Error('Server is currently installing');
        }

        switch (signal) {
            case 'start':
                await this.startServer(serverId);
                break;
            case 'stop':
                await this.stopServer(serverId, false);
                break;
            case 'kill':
                await this.stopServer(serverId, true);
                break;
            case 'restart':
                await this.stopServer(serverId, false);
                await this.waitForOffline(server.uuid, 25000);
                if (this.getState(server.uuid) !== 'offline') {
                    throw new Error('Server did not stop in time; use Kill, then Start.');
                }
                await this.startServer(serverId);
                break;
        }
    }

    private async waitForOffline(uuid: string, timeoutMs: number): Promise<void> {
        const start = Date.now();
        while (Date.now() - start < timeoutMs) {
            if (this.getState(uuid) === 'offline') return;
            await new Promise((r) => setTimeout(r, 250));
        }
    }

    private markServerRunning(uuid: string, managed: ManagedServer): void {
        if (managed.state !== 'starting') return;
        managed.state = 'running';
        this.emit(uuid, 'status', 'running');
        this.appendLog(
            uuid,
            managed,
            formatJtgConsoleLine('Server marked as running!'),
            'console output'
        );
    }

    startServer(serverId: number): Promise<void> {
        let pending = this.pendingStarts.get(serverId);
        if (!pending) {
            pending = this.launchServer(serverId).finally(() => this.pendingStarts.delete(serverId));
            this.pendingStarts.set(serverId, pending);
        }
        return pending;
    }

    private async launchServer(serverId: number): Promise<void> {
        const [{ server, envMap }, defaultJavaSetting] = await Promise.all([
            this.loadServerContext(serverId),
            db.queryOne<{ value: string }>(
                "SELECT value FROM settings WHERE `key` = 'settings:java:default_path'"
            ),
        ]);
        const managed = this.getOrCreateManaged(server.id, server.uuid, server.memory);
        if (managed.process && managed.state !== 'offline') {
            return;
        }

        const serverDir = this.getServerDir(server.uuid);

        if (isGenericSoftware(server.software_type)) {
            await this.startGenericServer(server, envMap, managed, serverDir);
            return;
        }

        let mcVersion = envMap.MINECRAFT_VERSION || 'latest';
        if (mcVersion === 'latest' && fs.existsSync(path.join(serverDir, '.mc-version'))) {
            const detected = fs.readFileSync(path.join(serverDir, '.mc-version'), 'utf8').trim();
            if (detected) mcVersion = detected;
        }
        const jarFile = envMap.SERVER_JARFILE || 'server.jar';

        const javaCheck = await ensureJavaRuntime(
            {
                requestedImage: server.image,
                mcVersion,
                overridePath: server.java_path || undefined,
                defaultPath: defaultJavaSetting?.value || config.defaultJavaPath || undefined,
            },
            (msg) => this.appendLog(server.uuid, managed, msg, 'daemon message')
        );

        if (!javaCheck.runtime || !javaCheck.compatible) {
            const errMsg = javaCheck.reason || `Compatible Java (${javaCheck.requiredMajor}+) is required.`;
            this.appendLog(server.uuid, managed, errMsg, 'daemon error');
            throw new Error(errMsg);
        }

        // Ensure server.properties & eula.txt match allocation & EULA
        writeServerProperties(serverDir, server.primary_port || 25565, server.name);
        if (!fs.existsSync(path.join(serverDir, 'eula.txt'))) {
            writeEulaFile(serverDir, true);
        }

        // Auto-install server software if JAR does not exist yet
        const jarPath = path.join(serverDir, jarFile);
        if (!jarFile.startsWith('@') && !fs.existsSync(jarPath)) {
            this.appendLog(
                server.uuid,
                managed,
                `Server JAR "${jarFile}" missing — running automatic ${server.software_type} installer...`,
                'daemon message'
            );
            await this.installServer(serverId);
        }

        // Build safe Java arguments without shell execution; cap heap safely and disable JLine/ANSI for piped stdin
        const jvmArgs = buildSafeServerJavaArgs(
            server.startup,
            {
                ...envMap,
                SERVER_MEMORY: server.memory,
                SERVER_IP: server.primary_ip || '0.0.0.0',
                SERVER_PORT: server.primary_port || 25565,
            },
            Number(server.memory || 0),
            { disableJline: true }
        );

        managed.state = 'starting';
        managed.stopRequested = false;
        managed.startedAt = Date.now();
        this.emit(server.uuid, 'status', 'starting');
        this.appendLog(
            server.uuid,
            managed,
            `Starting Minecraft server using ${javaCheck.runtime.path} (Java ${javaCheck.runtime.rawVersion})`,
            'daemon message'
        );
        this.appendLog(
            server.uuid,
            managed,
            formatJtgConsoleLine(`Starting server runtime (Java ${javaCheck.runtime.rawVersion})...`),
            'console output'
        );

        const child = spawn(javaCheck.runtime.path, jvmArgs, {
            cwd: serverDir,
            stdio: ['pipe', 'pipe', 'pipe'],
            detached: process.platform !== 'win32',
            env: {
                PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
                HOME: serverDir,
                TMPDIR: process.env.TMPDIR || os.tmpdir(),
                USER: process.env.USER || 'ptero',
                SERVER_PORT: String(server.primary_port || 25565),
                TERM: 'dumb',
                LANG: process.env.LANG || 'C.UTF-8',
                LC_ALL: process.env.LC_ALL || 'C.UTF-8',
            },
        });

        this.attachChild(serverId, server, managed, child);
    }

    private baseChildEnv(serverDir: string, port?: number | null): Record<string, string> {
        return {
            PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
            HOME: serverDir,
            TMPDIR: process.env.TMPDIR || os.tmpdir(),
            USER: process.env.USER || 'ptero',
            SERVER_PORT: String(port || 25565),
            TERM: 'dumb',
            LANG: process.env.LANG || 'C.UTF-8',
            LC_ALL: process.env.LC_ALL || 'C.UTF-8',
        };
    }

    /** Wires logging, state tracking, exit handling and the auto-restart policy to a spawned child. */
    private attachChild(serverId: number, server: any, managed: ManagedServer, child: ChildProcess): void {
        managed.process = child;
        managed.overMemorySamples = 0;
        managed.lastCpuTicks = null;
        const isJava = !isGenericSoftware(server.software_type);
        managed.stats.memory_limit_bytes = Number(server.memory || 0) * 1024 * 1024;
        managed.memoryCeilingBytes = Number(server.oom_disabled) ? 0 : memoryCeiling(Number(server.memory), isJava);
        limitCpu(child, Number(server.cpu), (msg) => this.appendLog(server.uuid, managed, msg, 'daemon error'));

        let doneToken = ')! For help, type ';
        try {
            const parsedStartup = JSON.parse(server.config_startup || '{}');
            if (parsedStartup.done) doneToken = parsedStartup.done;
        } catch {
            // use default
        }

        let stdoutCarry = '';
        let stderrCarry = '';

        const processLine = (line: string) => {
            if (!line) return;
            this.appendLog(server.uuid, managed, line, 'console output');
            if (managed.state === 'starting' && line.includes(doneToken)) {
                this.markServerRunning(server.uuid, managed);
            }
        };

        const createChunkHandler = (isStderr: boolean) => (chunk: Buffer) => {
            const text = (isStderr ? stderrCarry : stdoutCarry) + chunk.toString('utf8');
            const parts = text.split(/\r?\n/);
            const carry = parts.pop() || '';
            if (isStderr) stderrCarry = carry;
            else stdoutCarry = carry;

            for (const line of parts) {
                processLine(line);
            }
        };

        child.stdout?.on('data', createChunkHandler(false));
        child.stderr?.on('data', createChunkHandler(true));

        // Fallback: transition starting -> running if process stays alive > 5s and emits logs
        setTimeout(() => {
            if (managed.process === child && managed.state === 'starting') {
                this.markServerRunning(server.uuid, managed);
            }
        }, 5000);

        child.on('error', (err) => {
            this.appendLog(server.uuid, managed, `Process error: ${err.message}`, 'daemon error');
            void this.flushLogFile(managed);
            managed.process = null;
            managed.state = 'offline';
            managed.startedAt = null;
            this.emit(server.uuid, 'status', 'offline');
        });

        // If the main process dies but a sub-process survives, it holds the pipes open and
        // 'close' never fires. Kill whatever is left after a short grace period.
        child.on('exit', () => {
            const reaper = setTimeout(() => signalTree(child, 'SIGKILL'), 3000);
            child.once('close', () => clearTimeout(reaper));
        });

        child.on('close', (code, signal) => {
            if (stdoutCarry) {
                processLine(stdoutCarry);
                stdoutCarry = '';
            }
            if (stderrCarry) {
                processLine(stderrCarry);
                stderrCarry = '';
            }
            void this.flushLogFile(managed);
            if (managed.stopTimer) {
                clearTimeout(managed.stopTimer);
                managed.stopTimer = null;
            }
            const wasStopRequested = managed.stopRequested;
            managed.process = null;
            managed.state = 'offline';
            managed.startedAt = null;
            managed.stats.cpu_absolute = 0;
            managed.stats.memory_bytes = 0;
            managed.stats.uptime = 0;
            this.emit(server.uuid, 'status', 'offline');
            this.appendLog(
                server.uuid,
                managed,
                `Server process exited (code=${code ?? 'null'}, signal=${signal ?? 'none'}).`,
                'daemon message'
            );

            // Auto-restart policy
            const policy = server.restart_policy || 'on-failure';
            const shouldRestart = !wasStopRequested && (policy === 'always' || (policy === 'on-failure' && code !== 0));
            if (shouldRestart) {
                const now = Date.now();
                managed.restartTimestamps = managed.restartTimestamps.filter((t) => now - t < 60_000);
                if (managed.restartTimestamps.length < 3) {
                    managed.restartTimestamps.push(now);
                    this.appendLog(server.uuid, managed, 'Auto-restarting server in 3 seconds...', 'daemon message');
                    this.cancelAutoRestart(server.uuid);
                    this.restartTimers.set(server.uuid, setTimeout(() => {
                        this.restartTimers.delete(server.uuid);
                        this.startServer(serverId).catch((e) =>
                            this.appendLog(server.uuid, managed, `Auto-restart failed: ${e.message}`, 'daemon error')
                        );
                    }, 3000));
                } else {
                    this.appendLog(
                        server.uuid,
                        managed,
                        'Crash loop detected (>3 exits in 60s); automatic restart paused.',
                        'daemon error'
                    );
                }
            }
        });
    }

    /** Node.js / Python (non-Java) servers, e.g. the Discord Bots nest. */
    private async startGenericServer(
        server: any,
        envMap: Record<string, string>,
        managed: ManagedServer,
        serverDir: string
    ): Promise<void> {
        const software = server.software_type as 'nodejs' | 'python';
        const workDir = resolveWorkDir(serverDir, envMap.START_DIR);
        const fail = (msg: string): never => {
            this.appendLog(server.uuid, managed, msg, 'daemon error');
            throw new Error(msg);
        };

        const empty = !fs.existsSync(workDir) || fs.readdirSync(workDir).length === 0;
        const missingDeps = software === 'nodejs' && hasMissingNodeDependencies(workDir);
        const autoUpdate = ['1', 'true'].includes((envMap.AUTO_UPDATE || '0').toLowerCase())
            && fs.existsSync(path.join(serverDir, '.git'));
        const extraPackages = !!(envMap.NODE_PACKAGES?.trim() || envMap.UNNODE_PACKAGES?.trim());
        const missingPython = software === 'python'
            && !fs.existsSync(path.join(workDir, '.venv', '.installed'))
            && (!!envMap.PY_PACKAGES?.trim()
                || fs.existsSync(path.join(workDir, envMap.REQUIREMENTS_FILE?.trim() || 'requirements.txt')));
        if (empty || missingDeps || missingPython || autoUpdate || extraPackages) {
            this.appendLog(server.uuid, managed, 'Running installer before start...', 'daemon message');
            await this.installServer(server.id);
        }
        if (!fs.existsSync(workDir)) fail(`Start directory "${envMap.START_DIR || '.'}" does not exist. Check the Startup tab.`);

        const auto = !server.startup?.trim() || server.startup.trim().toLowerCase() === 'auto';
        const template = auto ? (software === 'nodejs' ? 'node {{MAIN_FILE}} {{NODE_ARGS}}' : 'python3 {{MAIN_FILE}}') : server.startup;
        const { command, args } = buildGenericLaunch(
            template,
            {
                ...envMap,
                MAIN_FILE: detectMainFile(workDir, software, (software === 'python' && envMap.PY_FILE) || envMap.MAIN_FILE),
                SERVER_MEMORY: server.memory,
                SERVER_IP: server.primary_ip || '0.0.0.0',
                SERVER_PORT: server.primary_port || 25565,
            },
            workDir
        );

        managed.state = 'starting';
        managed.stopRequested = false;
        managed.startedAt = Date.now();
        this.emit(server.uuid, 'status', 'starting');
        this.appendLog(server.uuid, managed, `Starting ${software} process: ${command} ${args.join(' ')}`, 'daemon message');

        const childEnv = buildChildEnv(this.baseChildEnv(serverDir, server.primary_port), envMap, software);
        childEnv.MALLOC_ARENA_MAX ||= '2';
        const heapMb = Number(server.memory || 0);
        if (software === 'nodejs' && heapMb > 0) {
            childEnv.NODE_OPTIONS = `--max-old-space-size=${Math.max(64, Math.floor(heapMb * 0.75))}`;
        }

        const child = spawn(command, args, {
            cwd: workDir,
            stdio: ['pipe', 'pipe', 'pipe'],
            detached: process.platform !== 'win32',
            env: childEnv,
        });
        managed.process = child;
        this.attachChild(server.id, server, managed, child);
    }

    async stopServer(serverId: number, forceKill = false): Promise<void> {
        const { server } = await this.loadServerContext(serverId);
        // Stop/Kill during the 3s crash-restart delay must cancel that restart.
        this.cancelAutoRestart(server.uuid);
        const managed = this.servers.get(server.uuid);
        if (!managed || !managed.process) {
            if (managed) {
                managed.state = 'offline';
                this.emit(server.uuid, 'status', 'offline');
            }
            return;
        }

        // A second Stop click must not stack another kill timer.
        if (!forceKill && managed.state === 'stopping') return;

        managed.stopRequested = true;
        managed.state = 'stopping';
        this.emit(server.uuid, 'status', 'stopping');

        const child = managed.process;
        if (forceKill) {
            signalTree(child, 'SIGKILL');
            return;
        }

        const stopCmd = server.config_stop || 'stop';
        if (isGenericSoftware(server.software_type) || stopCmd.startsWith('^')) {
            // No console "stop" command for bots: SIGINT == Ctrl+C, escalate if it hangs.
            signalTree(child, 'SIGINT');
            managed.stopTimer = setTimeout(() => {
                if (managed.process === child) {
                    this.appendLog(server.uuid, managed, 'Graceful stop timed out; sending SIGKILL...', 'daemon message');
                    signalTree(child, 'SIGKILL');
                }
            }, 10000);
            return;
        }
        try {
            if (managed.process.stdin?.writable) {
                managed.process.stdin.write(stopCmd + '\n');
            }
        } catch {
            // ignore
        }

        managed.stopTimer = setTimeout(() => {
            if (managed.process === child) {
                this.appendLog(server.uuid, managed, 'Graceful stop timed out; sending SIGTERM...', 'daemon message');
                signalTree(child, 'SIGTERM');
                setTimeout(() => {
                    if (managed.process === child) {
                        signalTree(child, 'SIGKILL');
                    }
                }, 5000);
            }
        }, 15000);
    }

    sendCommand(uuid: string, command: string): void {
        const managed = this.servers.get(uuid);
        if (!managed || !managed.process || !managed.process.stdin?.writable) {
            throw new Error('Server is not running');
        }
        const cleanCmd = String(command ?? '').replace(/\r?\n$/, '');
        managed.process.stdin.write(cleanCmd + '\n');
    }

    async stopAllServers(): Promise<void> {
        for (const uuid of [...this.restartTimers.keys()]) this.cancelAutoRestart(uuid);
        const promises: Promise<void>[] = [];
        for (const managed of this.servers.values()) {
            if (managed.process) {
                promises.push(this.stopServer(managed.serverId, false));
            }
        }
        await Promise.allSettled(promises);
        // Detached children outlive the panel, so wait for them and force-kill stragglers.
        const deadline = Date.now() + 12000;
        const alive = () => Array.from(this.servers.values()).filter((m) => m.process);
        while (alive().length && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 250));
        }
        for (const m of alive()) signalTree(m.process!, 'SIGKILL');
        await Promise.allSettled(Array.from(this.servers.values()).map((m) => this.flushLogFile(m)));
    }

    private async sampleAllServers(): Promise<void> {
        if (this.isSampling) return;
        const activeServers = Array.from(this.servers.values()).filter(
            (m) => Boolean(m.process?.pid) && m.state !== 'offline'
        );
        if (activeServers.length === 0) return;

        this.isSampling = true;
        try {
            const [net, usage] = await Promise.all([
                readHostNetworkBytesAsync(),
                readGroupUsage(new Set(activeServers.map((m) => m.process!.pid!))),
            ]);
            const now = Date.now();

            for (const managed of activeServers) {
                const procStats = managed.process?.pid ? usage.get(managed.process.pid) : undefined;
                if (procStats) {
                    managed.stats.memory_bytes = procStats.rssBytes;
                    if (managed.lastCpuTicks !== null && managed.lastSampleAt !== null) {
                        const dtSec = Math.max(0.1, (now - managed.lastSampleAt) / 1000);
                        const dTicks = Math.max(0, procStats.cpuTicks - managed.lastCpuTicks);
                        // Linux USER_HZ is typically 100 ticks/sec
                        managed.stats.cpu_absolute = Number(((dTicks / 100 / dtSec) * 100).toFixed(2));
                    }
                    managed.lastCpuTicks = procStats.cpuTicks;
                    managed.lastSampleAt = now;

                    const over = managed.memoryCeilingBytes > 0 && procStats.rssBytes > managed.memoryCeilingBytes;
                    managed.overMemorySamples = over ? managed.overMemorySamples + 1 : 0;
                    // Three samples in a row (~6s), so short spikes are tolerated.
                    if (managed.overMemorySamples === 3 && managed.process) {
                        this.appendLog(managed.uuid, managed, 'Memory limit exceeded; killing server.', 'daemon error');
                        signalTree(managed.process, 'SIGKILL');
                    }
                }
                managed.stats.uptime = managed.startedAt ? now - managed.startedAt : 0;
                managed.stats.network = { rx_bytes: net.rx, tx_bytes: net.tx };
                managed.stats.state = managed.state;
                this.emit(managed.uuid, 'stats', JSON.stringify(managed.stats));
            }
        } finally {
            this.isSampling = false;
        }
    }
}

export const processManager = new ServerProcessManager();
