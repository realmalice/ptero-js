import { ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';

export interface GroupUsage { rssBytes: number; cpuTicks: number }

/** One /proc scan for all servers: memory and CPU summed per process group (main process + shards etc). */
export async function readGroupUsage(groupIds: Set<number>): Promise<Map<number, GroupUsage>> {
    const usage = new Map<number, GroupUsage>();
    const pids = (await fs.promises.readdir('/proc').catch(() => [] as string[])).filter((n) => /^\d+$/.test(n));
    await Promise.all(pids.map(async (pid) => {
        try {
            const stat = await fs.promises.readFile(`/proc/${pid}/stat`, 'utf8');
            const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
            const group = Number(f[2]);
            if (!groupIds.has(group)) return;
            const total = usage.get(group) || { rssBytes: 0, cpuTicks: 0 };
            total.cpuTicks += Number(f[11]) + Number(f[12]);
            total.rssBytes += Number(f[21]) * 4096;
            usage.set(group, total);
        } catch {
            // process exited during the scan
        }
    }));
    return usage;
}

/** Hard RAM ceiling in bytes (0 = unlimited). Java gets headroom for off-heap memory. */
export function memoryCeiling(memoryMb: number, isJava: boolean): number {
    if (!memoryMb || memoryMb <= 0) return 0;
    const mb = isJava ? memoryMb * 1.25 + 256 : memoryMb * 1.1;
    return Math.floor(mb * 1024 * 1024);
}

/** Caps CPU for a server and its sub-processes. 100 = one full core, 0 = unlimited. Needs `cpulimit`. */
export function limitCpu(child: ChildProcess, percent: number, warn: (msg: string) => void): void {
    if (!child.pid || !percent || percent <= 0 || process.platform !== 'linux') return;
    const limiter = spawn('cpulimit', ['-l', String(Math.round(percent)), '-p', String(child.pid), '-i', '-z'], { stdio: 'ignore' });
    let ended = false;
    limiter.on('error', () => warn('CPU limit NOT applied: install cpulimit (apt install cpulimit).'));
    limiter.on('exit', (code) => {
        if (!ended && code) warn(`CPU limiter stopped (code ${code}); CPU is no longer capped.`);
    });
    // SIGTERM lets cpulimit resume anything it had paused.
    child.once('exit', () => {
        ended = true;
        limiter.kill('SIGTERM');
    });
}
