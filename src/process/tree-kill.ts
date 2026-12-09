import { execa } from 'execa';
import treeKill from 'tree-kill';

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
}

function treeKillAsync(pid: number, signal: string): Promise<void> {
  return new Promise((resolve) => {
    treeKill(pid, signal, () => {
      resolve();
    });
  });
}

async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) {
      return true;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return !isProcessAlive(pid);
}

/**
 * Terminate a process and its entire descendant tree across POSIX and Windows.
 * On POSIX, targets the negative PGID (process group) first, then uses tree-kill,
 * escalating from SIGTERM to SIGKILL if processes remain alive.
 * On Windows, uses tree-kill (taskkill /T /F) with direct taskkill fallback.
 */
export async function killProcessTree(pid: number, graceMs = 1500): Promise<boolean> {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  if (!isProcessAlive(pid)) {
    return false;
  }

  if (process.platform === 'win32') {
    await treeKillAsync(pid, 'SIGKILL');
    if (isProcessAlive(pid)) {
      await execa('taskkill', ['/PID', String(pid), '/T', '/F'], { reject: false });
    }
    await waitForExit(pid, graceMs);
    return true;
  }

  // POSIX: try process group SIGTERM first
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    // Process may not be a group leader or already exited
  }
  await treeKillAsync(pid, 'SIGTERM');

  const exitedGracefully = await waitForExit(pid, graceMs);
  if (!exitedGracefully) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // Ignore ESRCH
    }
    await treeKillAsync(pid, 'SIGKILL');
    await waitForExit(pid, 1500);
  }

  return true;
}
