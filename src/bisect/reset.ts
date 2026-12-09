import {
  bisectReset as gitBisectReset,
  checkoutRef,
  getCurrentBranch,
  isBisectActive,
  resolveGitDir,
  resolveRepoRoot,
} from '../git/git.js';
import { clearSessionState, readSessionState } from '../git/state.js';
import { waitForPortFree } from '../process/port.js';
import { killProcessTree } from '../process/tree-kill.js';
import type { ResetResult } from '../types.js';
import type { Logger } from '../utils/logger.js';

/**
 * FR-10: Crash recovery (`visect reset` and MCP `reset_bisect`).
 * Kills any recorded dev server process tree, ends an active git bisect,
 * restores the original branch/HEAD, and removes `.git/visect/state.json`.
 */
export async function resetBisect(repoPath: string, logger?: Logger): Promise<ResetResult> {
  const repoRoot = await resolveRepoRoot(repoPath);
  const gitDir = await resolveGitDir(repoRoot);
  const state = readSessionState(gitDir);
  const hadStateFile = state !== null;

  const killedPids: number[] = [];

  if (state?.activeServerPid) {
    logger?.info(`Terminating recorded dev server PID ${state.activeServerPid}...`);
    const killed = await killProcessTree(state.activeServerPid);
    if (killed) {
      killedPids.push(state.activeServerPid);
    }
    if (state.activeServerPort) {
      await waitForPortFree(state.activeServerPort, 5000);
    }
  }

  let bisectWasReset = false;
  const targetRef = state?.originalBranch ?? state?.originalHead ?? undefined;

  if (isBisectActive(gitDir)) {
    logger?.info('Resetting active git bisect session...');
    await gitBisectReset(repoRoot, targetRef);
    bisectWasReset = true;
  }

  let restoredRef: string | null = null;
  if (targetRef) {
    try {
      await checkoutRef(repoRoot, targetRef);
      restoredRef = targetRef;
    } catch (err) {
      logger?.warn(
        `Could not checkout original ref "${targetRef}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  clearSessionState(gitDir);

  const currentBranch = await getCurrentBranch(repoRoot);
  const summaryParts: string[] = [];
  if (killedPids.length > 0) {
    summaryParts.push(`killed PID(s) ${killedPids.join(', ')}`);
  }
  if (bisectWasReset) {
    summaryParts.push('reset active git bisect');
  }
  if (restoredRef) {
    summaryParts.push(`restored ${restoredRef}`);
  }
  if (hadStateFile) {
    summaryParts.push('cleared session state');
  }

  const message =
    summaryParts.length > 0
      ? `Visect reset complete: ${summaryParts.join(', ')}.`
      : 'No active visect or git bisect session found; repository is clean.';

  return {
    repoPath: repoRoot,
    restoredBranch: currentBranch,
    restoredRef: restoredRef ?? currentBranch,
    bisectReset: bisectWasReset,
    killedPids,
    hadStateFile,
    message,
  };
}
