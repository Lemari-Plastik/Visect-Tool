import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { execa } from 'execa';
import type { SkipReason } from '../types.js';
import type { Logger } from '../utils/logger.js';
import { killProcessTree } from './tree-kill.js';

export interface LockfileInfo {
  path: string;
  hash: string;
  packageManager: 'npm' | 'pnpm' | 'yarn' | 'custom';
  defaultInstallCommand: string;
}

export interface CommandStepResult {
  ok: boolean;
  ran: boolean;
  lockfileHash?: string | null;
  reason?: SkipReason;
  detail?: string;
}

const KNOWN_LOCKFILES: Array<{
  filename: string;
  pm: 'pnpm' | 'npm' | 'yarn';
  installCmd: string;
}> = [
  { filename: 'pnpm-lock.yaml', pm: 'pnpm', installCmd: 'pnpm install --frozen-lockfile' },
  { filename: 'package-lock.json', pm: 'npm', installCmd: 'npm ci' },
  { filename: 'yarn.lock', pm: 'yarn', installCmd: 'yarn install --frozen-lockfile' },
];

export function hashFileSha256(filePath: string): string {
  const buf = readFileSync(filePath);
  return createHash('sha256').update(buf).digest('hex');
}

export function detectLockfile(workDir: string, repoRoot: string, explicitLockfile?: string): LockfileInfo | null {
  if (explicitLockfile) {
    const resolvedFromWork = resolve(workDir, explicitLockfile);
    const resolvedFromRoot = resolve(repoRoot, explicitLockfile);
    const target = existsSync(resolvedFromWork)
      ? resolvedFromWork
      : existsSync(resolvedFromRoot)
        ? resolvedFromRoot
        : null;
    if (!target) {
      return null;
    }
    const name = basename(target);
    const known = KNOWN_LOCKFILES.find((k) => k.filename === name);
    return {
      path: target,
      hash: hashFileSha256(target),
      packageManager: known?.pm ?? 'custom',
      defaultInstallCommand: known?.installCmd ?? 'npm ci',
    };
  }

  for (const dir of [workDir, repoRoot]) {
    for (const candidate of KNOWN_LOCKFILES) {
      const fullPath = join(dir, candidate.filename);
      if (existsSync(fullPath)) {
        return {
          path: fullPath,
          hash: hashFileSha256(fullPath),
          packageManager: candidate.pm,
          defaultInstallCommand: candidate.installCmd,
        };
      }
    }
  }

  return null;
}

async function runShellCommandWithTimeout(
  command: string,
  cwd: string,
  env: Record<string, string> | undefined,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ ok: boolean; timedOut: boolean; exitCode: number | null; output: string }> {
  const child = execa(command, {
    cwd,
    shell: true,
    detached: process.platform !== 'win32',
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    reject: false,
  });

  let output = '';
  const append = (chunk: Buffer | string) => {
    output = (output + String(chunk)).slice(-4000);
  };
  child.stdout?.on('data', append);
  child.stderr?.on('data', append);

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    if (child.pid) {
      void killProcessTree(child.pid);
    }
  }, timeoutMs);

  const onAbort = () => {
    if (child.pid) {
      void killProcessTree(child.pid);
    }
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const res = await child;
    return {
      ok: !timedOut && res.exitCode === 0,
      timedOut,
      exitCode: res.exitCode ?? null,
      output,
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function syncDependencies(options: {
  workDir: string;
  repoRoot: string;
  explicitLockfile?: string;
  installCommand?: string;
  lastLockfileHash: string | null;
  timeoutMs?: number;
  env?: Record<string, string>;
  signal?: AbortSignal;
  logger?: Logger;
}): Promise<CommandStepResult> {
  const lockfile = detectLockfile(options.workDir, options.repoRoot, options.explicitLockfile);
  if (!lockfile) {
    return { ok: true, ran: false, lockfileHash: null };
  }

  const nodeModulesExists =
    existsSync(join(options.workDir, 'node_modules')) || existsSync(join(options.repoRoot, 'node_modules'));

  if (options.lastLockfileHash === lockfile.hash && nodeModulesExists) {
    options.logger?.debug(`Lockfile unchanged (${lockfile.hash.slice(0, 8)}); skipping install.`);
    return { ok: true, ran: false, lockfileHash: lockfile.hash };
  }

  const cmd = options.installCommand ?? lockfile.defaultInstallCommand;
  const timeoutMs = options.timeoutMs ?? 180_000;
  options.logger?.info(`Syncing dependencies (${cmd})...`);

  const res = await runShellCommandWithTimeout(cmd, options.workDir, options.env, timeoutMs, options.signal);
  if (!res.ok) {
    return {
      ok: false,
      ran: true,
      lockfileHash: options.lastLockfileHash,
      reason: res.timedOut ? 'install_timeout' : 'install_failed',
      detail: res.timedOut
        ? `Dependency install timed out after ${timeoutMs}ms.`
        : `Dependency install failed (exit ${res.exitCode ?? 'unknown'}): ${res.output.trim().slice(-500)}`,
    };
  }

  return { ok: true, ran: true, lockfileHash: lockfile.hash };
}

export async function runSetupCommand(options: {
  command: string;
  workDir: string;
  timeoutMs?: number;
  env?: Record<string, string>;
  signal?: AbortSignal;
  logger?: Logger;
}): Promise<CommandStepResult> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  options.logger?.info(`Running setup command: ${options.command}`);

  const res = await runShellCommandWithTimeout(
    options.command,
    options.workDir,
    options.env,
    timeoutMs,
    options.signal,
  );
  if (!res.ok) {
    return {
      ok: false,
      ran: true,
      reason: res.timedOut ? 'setup_timeout' : 'setup_failed',
      detail: res.timedOut
        ? `Setup command timed out after ${timeoutMs}ms.`
        : `Setup command failed (exit ${res.exitCode ?? 'unknown'}): ${res.output.trim().slice(-500)}`,
    };
  }

  return { ok: true, ran: true };
}
