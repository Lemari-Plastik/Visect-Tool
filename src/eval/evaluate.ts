import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { runSetupCommand, syncDependencies } from '../process/deps.js';
import { DevServerBootError, startDevServer } from '../process/server.js';
import type {
  BisectOptions,
  CommitEvaluationRecord,
  CommitOutcome,
  EnvironmentInfo,
  EvaluationMode,
  SkipReason,
} from '../types.js';
import { loadEnvFile, checkNodeVersionHint } from '../utils/env.js';
import { PortBusyError } from '../utils/errors.js';
import type { Logger } from '../utils/logger.js';
import {
  evaluateStructuralAssertions,
  extractRequiredCssProperties,
  parseStructuralAssertions,
} from './assertions.js';
import {
  captureElementSnapshot,
  captureMultipleElementScreenshots,
  getEnvironmentInfo,
} from './browser.js';
import { comparePngBuffers, computeNoiseFloor } from './visual.js';

export interface EvaluateCommitContext {
  repoRoot: string;
  commitHash: string;
  phase: CommitEvaluationRecord['phase'];
  options: Omit<BisectOptions, 'signal' | 'onProgress'>;
  runDir: string;
  lastLockfileHash: string | null;
  baselinePath: string | null;
  noiseFloor: number | null;
  effectiveThreshold: number | null;
  signal?: AbortSignal;
  logger?: Logger;
  onPidChange?: (pid: number | null, port: number | null) => void;
}

export interface EvaluateCommitResult {
  record: CommitEvaluationRecord;
  lockfileHash: string | null;
  environment: EnvironmentInfo;
  baselineCaptured?: {
    baselinePath: string;
    noiseFloor: number;
    effectiveThreshold: number;
  };
  latestScreenshotBuffer?: Buffer | null;
  latestDiffBuffer?: Buffer | null;
}

export function resolveEvaluationMode(options: Pick<BisectOptions, 'mode' | 'assert'>): EvaluationMode {
  if (options.mode) {
    return options.mode;
  }
  return options.assert ? 'structural' : 'visual';
}

export async function evaluateCurrentCheckout(
  ctx: EvaluateCommitContext,
): Promise<EvaluateCommitResult> {
  const startedAt = Date.now();
  const mode = resolveEvaluationMode(ctx.options);
  const workDir = ctx.options.cwd ? resolve(ctx.repoRoot, ctx.options.cwd) : ctx.repoRoot;
  const env = ctx.options.envFile ? loadEnvFile(ctx.options.envFile, ctx.repoRoot) : undefined;
  let environment = getEnvironmentInfo();

  checkNodeVersionHint(workDir, ctx.logger);

  // FR-03: Dependency sync based on lockfile hash
  const depsRes = await syncDependencies({
    workDir,
    repoRoot: ctx.repoRoot,
    explicitLockfile: ctx.options.lockfile,
    installCommand: ctx.options.installCommand,
    lastLockfileHash: ctx.lastLockfileHash,
    timeoutMs: ctx.options.installTimeoutMs,
    env,
    signal: ctx.signal,
    logger: ctx.logger,
  });

  const lockfileHash = depsRes.lockfileHash ?? ctx.lastLockfileHash;

  if (!depsRes.ok) {
    return {
      lockfileHash,
      environment,
      record: {
        hash: ctx.commitHash,
        phase: ctx.phase,
        outcome: 'skip',
        skipReason: depsRes.reason ?? 'install_failed',
        reason: depsRes.detail,
        attempts: 0,
        retriesUsed: 0,
        hadDisagreement: false,
        durationMs: Date.now() - startedAt,
        timestamp: new Date().toISOString(),
      },
    };
  }

  // FR-06: Setup command
  if (ctx.options.setupCommand) {
    const setupRes = await runSetupCommand({
      command: ctx.options.setupCommand,
      workDir,
      timeoutMs: ctx.options.setupTimeoutMs,
      env,
      signal: ctx.signal,
      logger: ctx.logger,
    });
    if (!setupRes.ok) {
      return {
        lockfileHash,
        environment,
        record: {
          hash: ctx.commitHash,
          phase: ctx.phase,
          outcome: 'skip',
          skipReason: setupRes.reason ?? 'setup_failed',
          reason: setupRes.detail,
          attempts: 0,
          retriesUsed: 0,
          hadDisagreement: false,
          durationMs: Date.now() - startedAt,
          timestamp: new Date().toISOString(),
        },
      };
    }
  }

  // FR-02: Start dev server and guarantee process-tree teardown
  let server;
  try {
    server = await startDevServer({
      command: ctx.options.devCommand,
      url: ctx.options.url,
      cwd: workDir,
      env,
      timeoutMs: ctx.options.serverTimeoutMs,
      autoPort: ctx.options.autoPort,
      signal: ctx.signal,
      logger: ctx.logger,
      onPidChange: ctx.onPidChange,
    });
  } catch (err) {
    if (err instanceof PortBusyError) {
      // Explicit port busy is a clear user/environment error unless during bisect skip
      if (ctx.phase === 'precheck_good' || ctx.phase === 'precheck_bad') {
        throw err;
      }
      return {
        lockfileHash,
        environment,
        record: {
          hash: ctx.commitHash,
          phase: ctx.phase,
          outcome: 'skip',
          skipReason: 'port_busy',
          reason: err.message,
          attempts: 0,
          retriesUsed: 0,
          hadDisagreement: false,
          durationMs: Date.now() - startedAt,
          timestamp: new Date().toISOString(),
        },
      };
    }

    const skipReason: SkipReason =
      err instanceof DevServerBootError ? err.reason : 'server_failed';
    return {
      lockfileHash,
      environment,
      record: {
        hash: ctx.commitHash,
        phase: ctx.phase,
        outcome: 'skip',
        skipReason,
        reason: err instanceof Error ? err.message : String(err),
        attempts: 0,
        retriesUsed: 0,
        hadDisagreement: false,
        durationMs: Date.now() - startedAt,
        timestamp: new Date().toISOString(),
      },
    };
  }

  try {
    // Baseline capture + DET-03 noise floor during precheck_good in visual mode
    if (mode === 'visual' && ctx.phase === 'precheck_good' && !ctx.baselinePath) {
      const captureCount = Math.max(2, ctx.options.baselineCaptures ?? 3);
      const userThreshold = ctx.options.threshold ?? 0.01;
      const safetyFactor = ctx.options.safetyFactor ?? 3.0;

      const { snapshot, captures } = await captureMultipleElementScreenshots(
        {
          url: server.url,
          selector: ctx.options.selector,
          viewport: ctx.options.viewport,
          mask: ctx.options.mask,
          mockRoutes: ctx.options.mockRoutes,
          harPath: ctx.options.harPath,
          waitMs: ctx.options.waitMs,
          waitForSelector: ctx.options.waitForSelector,
        },
        captureCount,
      );
      environment = snapshot.environment;

      if (!snapshot.exists || !snapshot.visible || captures.length === 0) {
        return {
          lockfileHash,
          environment,
          record: {
            hash: ctx.commitHash,
            phase: ctx.phase,
            outcome: 'bad',
            reason: !snapshot.exists
              ? `Selector "${ctx.options.selector}" not found on --good commit.`
              : `Selector "${ctx.options.selector}" is not visible on --good commit.`,
            attempts: 1,
            retriesUsed: 0,
            hadDisagreement: false,
            durationMs: Date.now() - startedAt,
            timestamp: new Date().toISOString(),
          },
        };
      }

      const noise = computeNoiseFloor(captures, userThreshold, safetyFactor);
      const baselinePath = join(ctx.runDir, 'good.png');
      mkdirSync(dirname(baselinePath), { recursive: true });
      writeFileSync(baselinePath, captures[0]!);

      return {
        lockfileHash,
        environment,
        baselineCaptured: {
          baselinePath,
          noiseFloor: noise.noiseFloor,
          effectiveThreshold: noise.effectiveThreshold,
        },
        latestScreenshotBuffer: captures[0]!,
        record: {
          hash: ctx.commitHash,
          phase: ctx.phase,
          outcome: 'good',
          reason: `Captured baseline (${captures.length} frames, noiseFloor=${noise.noiseFloor.toFixed(5)}, effectiveThreshold=${noise.effectiveThreshold.toFixed(5)}).`,
          attempts: 1,
          retriesUsed: 0,
          hadDisagreement: false,
          diffRatio: 0,
          selfDiffRatio: noise.noiseFloor,
          screenshotPath: baselinePath,
          durationMs: Date.now() - startedAt,
          timestamp: new Date().toISOString(),
        },
      };
    }

    // Standard evaluation with DET-04 retries & majority vote
    const maxRetries = Math.max(0, ctx.options.retries ?? 1);
    const rules = mode === 'structural' && ctx.options.assert
      ? parseStructuralAssertions(ctx.options.assert)
      : [];
    const extraCss = extractRequiredCssProperties(rules);
    const baselineBuffer = mode === 'visual' && ctx.baselinePath
      ? readFileSync(ctx.baselinePath)
      : null;

    const effectiveThreshold = ctx.effectiveThreshold ?? ctx.options.threshold ?? 0.01;
    const stabilityLimit = Math.max(
      (ctx.noiseFloor ?? 0) * (ctx.options.safetyFactor ?? 3.0),
      Math.min(effectiveThreshold, 0.005),
    );

    const runSingleAttempt = async (): Promise<{
      vote: 'good' | 'bad' | 'unstable';
      reason?: string;
      diffRatio?: number;
      selfDiffRatio?: number;
      assertionDetails?: string[];
      screenshotBuffer?: Buffer | null;
      diffBuffer?: Buffer | null;
    }> => {
      if (mode === 'structural') {
        const snap = await captureElementSnapshot(
          {
            url: server.url,
            selector: ctx.options.selector,
            viewport: ctx.options.viewport,
            mask: ctx.options.mask,
            mockRoutes: ctx.options.mockRoutes,
            harPath: ctx.options.harPath,
            waitMs: ctx.options.waitMs,
            waitForSelector: ctx.options.waitForSelector,
            extraCssProperties: extraCss,
          },
          true,
        );
        environment = snap.environment;

        const evalRes = evaluateStructuralAssertions(rules, snap);
        return {
          vote: evalRes.passed ? 'good' : 'bad',
          reason: evalRes.details.join('; '),
          assertionDetails: evalRes.details,
          screenshotBuffer: snap.screenshotBuffer,
        };
      }

      // Visual mode with DET-02 stability double-capture check
      let bestSelfDiff = 0;
      let stableCapture: Buffer | null = null;
      let unstable = false;

      for (let stabTry = 0; stabTry < 2; stabTry += 1) {
        const { snapshot, captures } = await captureMultipleElementScreenshots(
          {
            url: server.url,
            selector: ctx.options.selector,
            viewport: ctx.options.viewport,
            mask: ctx.options.mask,
            mockRoutes: ctx.options.mockRoutes,
            harPath: ctx.options.harPath,
            waitMs: (ctx.options.waitMs ?? 100) + stabTry * 250,
            waitForSelector: ctx.options.waitForSelector,
          },
          2,
          150,
        );
        environment = snapshot.environment;

        if (!snapshot.exists || !snapshot.visible || captures.length < 2) {
          return {
            vote: 'bad',
            reason: !snapshot.exists
              ? `Selector "${ctx.options.selector}" not found.`
              : `Selector "${ctx.options.selector}" is not visible.`,
            screenshotBuffer: snapshot.screenshotBuffer,
          };
        }

        const selfDiff = comparePngBuffers(captures[0]!, captures[1]!);
        bestSelfDiff = selfDiff.diffRatio;
        if (selfDiff.diffRatio <= stabilityLimit) {
          stableCapture = captures[1]!;
          unstable = false;
          break;
        }
        unstable = true;
      }

      if (unstable || !stableCapture) {
        return {
          vote: 'unstable',
          selfDiffRatio: bestSelfDiff,
          reason: `Element screenshot remained unstable between back-to-back captures (selfDiffRatio=${bestSelfDiff.toFixed(5)} > limit=${stabilityLimit.toFixed(5)}).`,
        };
      }

      if (!baselineBuffer) {
        throw new Error('Visual mode requires a captured baseline image.');
      }

      const diff = comparePngBuffers(baselineBuffer, stableCapture);
      const passed = diff.diffRatio <= effectiveThreshold;
      return {
        vote: passed ? 'good' : 'bad',
        diffRatio: diff.diffRatio,
        selfDiffRatio: bestSelfDiff,
        reason: passed
          ? `Visual diff ${diff.diffRatio.toFixed(5)} <= threshold ${effectiveThreshold.toFixed(5)}`
          : `Visual diff ${diff.diffRatio.toFixed(5)} > threshold ${effectiveThreshold.toFixed(5)}${diff.dimensionsChanged ? ' (dimensions changed)' : ''}`,
        screenshotBuffer: stableCapture,
        diffBuffer: diff.diffPngBuffer,
      };
    };

    const votes: Array<Awaited<ReturnType<typeof runSingleAttempt>>> = [];
    const first = await runSingleAttempt();
    votes.push(first);

    // DET-04: Re-evaluate on failure or instability; majority vote decides
    if (first.vote !== 'good' && maxRetries > 0) {
      for (let r = 0; r < maxRetries; r += 1) {
        votes.push(await runSingleAttempt());
      }
      // If good and bad are tied, run one tie-breaker evaluation
      const goodCount = votes.filter((v) => v.vote === 'good').length;
      const badCount = votes.filter((v) => v.vote === 'bad').length;
      if (goodCount === badCount && goodCount > 0) {
        votes.push(await runSingleAttempt());
      }
    }

    const goodVotes = votes.filter((v) => v.vote === 'good');
    const badVotes = votes.filter((v) => v.vote === 'bad');
    const unstableVotes = votes.filter((v) => v.vote === 'unstable');

    const hadDisagreement =
      (goodVotes.length > 0 && badVotes.length > 0) ||
      (unstableVotes.length > 0 && (goodVotes.length > 0 || badVotes.length > 0));

    let outcome: CommitOutcome;
    let skipReason: SkipReason | undefined;
    let chosen: Awaited<ReturnType<typeof runSingleAttempt>>;

    if (unstableVotes.length >= goodVotes.length && unstableVotes.length >= badVotes.length && unstableVotes.length > 0) {
      outcome = 'skip';
      skipReason = 'unstable';
      chosen = unstableVotes[unstableVotes.length - 1]!;
    } else if (goodVotes.length > badVotes.length) {
      outcome = 'good';
      chosen = goodVotes[goodVotes.length - 1]!;
    } else {
      outcome = 'bad';
      chosen = badVotes[badVotes.length - 1] ?? votes[votes.length - 1]!;
    }

    // Save per-commit screenshot artifact for traceability (and good/bad for structural prechecks)
    let screenshotPath: string | undefined;
    let diffImagePath: string | undefined;
    const commitsDir = join(ctx.runDir, 'commits');
    if (chosen.screenshotBuffer) {
      mkdirSync(commitsDir, { recursive: true });
      const fileName =
        ctx.phase === 'precheck_good'
          ? 'good.png'
          : `${ctx.commitHash.slice(0, 12)}-${ctx.phase}.png`;
      screenshotPath =
        ctx.phase === 'precheck_good' ? join(ctx.runDir, fileName) : join(commitsDir, fileName);
      writeFileSync(screenshotPath, chosen.screenshotBuffer);
    }
    if (chosen.diffBuffer) {
      mkdirSync(commitsDir, { recursive: true });
      diffImagePath = join(commitsDir, `${ctx.commitHash.slice(0, 12)}-${ctx.phase}-diff.png`);
      writeFileSync(diffImagePath, chosen.diffBuffer);
    }

    return {
      lockfileHash,
      environment,
      latestScreenshotBuffer: chosen.screenshotBuffer,
      latestDiffBuffer: chosen.diffBuffer,
      record: {
        hash: ctx.commitHash,
        phase: ctx.phase,
        outcome,
        skipReason,
        reason: chosen.reason,
        attempts: votes.length,
        retriesUsed: Math.max(0, votes.length - 1),
        hadDisagreement,
        diffRatio: chosen.diffRatio,
        selfDiffRatio: chosen.selfDiffRatio,
        assertionDetails: chosen.assertionDetails,
        screenshotPath,
        diffImagePath,
        durationMs: Date.now() - startedAt,
        timestamp: new Date().toISOString(),
      },
    };
  } finally {
    await server.stop();
  }
}
