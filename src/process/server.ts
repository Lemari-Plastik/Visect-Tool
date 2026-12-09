import { execa, type ResultPromise } from 'execa';
import { PortBusyError } from '../utils/errors.js';
import type { Logger } from '../utils/logger.js';
import { findFreePort, isPortInUse, parseUrlPort, replaceUrlPort, waitForPortFree } from './port.js';
import { killProcessTree } from './tree-kill.js';

export interface DevServerOptions {
  command: string;
  url: string;
  cwd: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  autoPort?: boolean;
  signal?: AbortSignal;
  logger?: Logger;
  onPidChange?: (pid: number | null, port: number | null) => void;
}

export interface RunningDevServer {
  pid: number;
  url: string;
  port: number;
  stop: () => Promise<void>;
  getLogs: () => string;
}

export class DevServerBootError extends Error {
  public readonly reason: 'server_failed' | 'server_timeout' | 'port_busy';
  public readonly logs: string;

  constructor(reason: 'server_failed' | 'server_timeout' | 'port_busy', message: string, logs = '') {
    super(message);
    this.name = 'DevServerBootError';
    this.reason = reason;
    this.logs = logs;
  }
}

const MAX_LOG_CHARS = 6000;

function appendBounded(current: string, chunk: string): string {
  const next = current + chunk;
  return next.length > MAX_LOG_CHARS ? next.slice(next.length - MAX_LOG_CHARS) : next;
}

async function pollUrlReady(
  url: string,
  timeoutMs: number,
  isExited: () => { exited: boolean; code: number | null },
  signal?: AbortSignal,
): Promise<{ ready: boolean; exitCode?: number | null }> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (signal?.aborted) {
      throw new Error('Aborted while waiting for dev server.');
    }

    const exitState = isExited();
    if (exitState.exited) {
      return { ready: false, exitCode: exitState.code };
    }

    try {
      const controller = new AbortController();
      const reqTimer = setTimeout(() => controller.abort(), 2000);
      try {
        const res = await fetch(url, {
          method: 'GET',
          redirect: 'follow',
          signal: controller.signal,
        });
        if (res.status === 200) {
          return { ready: true };
        }
      } finally {
        clearTimeout(reqTimer);
      }
    } catch {
      // Server not listening yet
    }

    await new Promise((r) => setTimeout(r, 250));
  }

  return { ready: false };
}

export async function startDevServer(options: DevServerOptions): Promise<RunningDevServer> {
  const timeoutMs = options.timeoutMs ?? 60_000;
  let targetUrl = options.url;
  let targetPort = parseUrlPort(options.url);

  if (options.autoPort || targetPort === 0) {
    targetPort = await findFreePort();
    targetUrl = replaceUrlPort(options.url, targetPort);
    options.logger?.debug(`Allocated free port ${targetPort} -> ${targetUrl}`);
  } else {
    const busy = await isPortInUse(targetPort);
    if (busy) {
      throw new PortBusyError(targetPort);
    }
  }

  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: String(targetPort),
    ...options.env,
  };
  if (options.autoPort || parseUrlPort(options.url) === 0) {
    childEnv.PORT = String(targetPort);
  }

  let logs = '';
  let exited = false;
  let exitCode: number | null = null;

  const subprocess: ResultPromise = execa(options.command, {
    cwd: options.cwd,
    shell: true,
    detached: process.platform !== 'win32',
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    reject: false,
  });

  const pid = subprocess.pid;
  if (!pid) {
    throw new DevServerBootError('server_failed', `Failed to spawn dev server command: ${options.command}`);
  }

  options.onPidChange?.(pid, targetPort);

  subprocess.stdout?.on('data', (chunk: Buffer | string) => {
    logs = appendBounded(logs, String(chunk));
  });
  subprocess.stderr?.on('data', (chunk: Buffer | string) => {
    logs = appendBounded(logs, String(chunk));
  });

  void subprocess.then((res) => {
    exited = true;
    exitCode = res.exitCode ?? null;
  });

  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    try {
      await killProcessTree(pid);
    } finally {
      options.onPidChange?.(null, null);
    }
    await waitForPortFree(targetPort, 5000);
  };

  try {
    const pollResult = await pollUrlReady(
      targetUrl,
      timeoutMs,
      () => ({ exited, code: exitCode }),
      options.signal,
    );

    if (!pollResult.ready) {
      await stop();
      if (exited) {
        throw new DevServerBootError(
          'server_failed',
          `Dev server exited early with code ${exitCode ?? 'unknown'} before ${targetUrl} returned HTTP 200.`,
          logs,
        );
      }
      throw new DevServerBootError(
        'server_timeout',
        `Dev server timed out after ${timeoutMs}ms waiting for HTTP 200 at ${targetUrl}.`,
        logs,
      );
    }
  } catch (err) {
    await stop();
    throw err;
  }

  return {
    pid,
    url: targetUrl,
    port: targetPort,
    stop,
    getLogs: () => logs,
  };
}
