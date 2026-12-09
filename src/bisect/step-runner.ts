import { existsSync, readFileSync } from 'node:fs';
import { evaluateCurrentCheckout } from '../eval/evaluate.js';
import { getHeadCommit } from '../git/git.js';
import { appendCommitRecord, updateSessionState } from '../git/state.js';
import { GIT_BISECT_EXIT, type VisectSessionState } from '../types.js';
import { createLogger } from '../utils/logger.js';

/**
 * Internal per-commit check invoked by `git bisect run`.
 * Follows Git's exact exit code contract:
 *   0   -> good
 *   1   -> bad
 *   125 -> skip (unbuildable, server boot failure, or unstable)
 */
export async function runBisectStep(stateFilePath: string): Promise<number> {
  if (!existsSync(stateFilePath)) {
    process.stderr.write(`[visect] ERROR: State file not found: ${stateFilePath}\n`);
    return GIT_BISECT_EXIT.SKIP;
  }

  const state = JSON.parse(readFileSync(stateFilePath, 'utf8')) as VisectSessionState;
  const logger = createLogger({
    verbose: state.options.verbose,
    jsonMode: state.options.json,
  });

  const commitHash = await getHeadCommit(state.repoPath);
  const short = commitHash.slice(0, 7);
  logger.info(`[step] Evaluating commit ${short}...`);

  try {
    const res = await evaluateCurrentCheckout({
      repoRoot: state.repoPath,
      commitHash,
      phase: 'bisect',
      options: state.options,
      runDir: state.runDir,
      lastLockfileHash: state.lastLockfileHash,
      baselinePath: state.baselinePath,
      noiseFloor: state.noiseFloor,
      effectiveThreshold: state.effectiveThreshold,
      logger,
      onPidChange: (pid, port) => {
        updateSessionState(state.gitDir, {
          activeServerPid: pid,
          activeServerPort: port,
        });
      },
    });

    updateSessionState(state.gitDir, {
      lastLockfileHash: res.lockfileHash,
      activeServerPid: null,
      activeServerPort: null,
    });

    appendCommitRecord(state.logFile, res.record);

    const statusLine = `[visect-step] ${short} outcome=${res.record.outcome}${
      res.record.diffRatio !== undefined ? ` diff=${res.record.diffRatio.toFixed(4)}` : ''
    }${res.record.skipReason ? ` skipReason=${res.record.skipReason}` : ''}`;
    process.stderr.write(`${statusLine}\n`);

    if (res.record.outcome === 'good') {
      return GIT_BISECT_EXIT.GOOD;
    }
    if (res.record.outcome === 'bad') {
      return GIT_BISECT_EXIT.BAD;
    }
    return GIT_BISECT_EXIT.SKIP;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    appendCommitRecord(state.logFile, {
      hash: commitHash,
      phase: 'bisect',
      outcome: 'skip',
      skipReason: 'server_failed',
      reason: message,
      attempts: 0,
      retriesUsed: 0,
      hadDisagreement: false,
      durationMs: 0,
      timestamp: new Date().toISOString(),
    });
    logger.error(`[step] ${short} failed unexpectedly -> skipping (125): ${message}`);
    return GIT_BISECT_EXIT.SKIP;
  }
}
