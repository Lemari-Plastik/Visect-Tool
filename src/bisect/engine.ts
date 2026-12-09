import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa } from 'execa';
import { parseStructuralAssertions } from '../eval/assertions.js';
import { getEnvironmentInfo } from '../eval/browser.js';
import { evaluateCurrentCheckout, resolveEvaluationMode } from '../eval/evaluate.js';
import {
  bisectReset,
  bisectStart,
  checkoutRef,
  countCommitsBetween,
  getCommitMetadata,
  getCurrentBranch,
  getHeadCommit,
  getParentCommit,
  isBisectActive,
  isWorkingTreeClean,
  parseBisectOutput,
  resolveCommit,
  resolveGitDir,
  resolveRepoRoot,
} from '../git/git.js';
import {
  appendCommitRecord,
  clearSessionState,
  getStateFilePath,
  readCommitRecords,
  readSessionState,
  updateSessionState,
  writeSessionState,
} from '../git/state.js';
import { killProcessTree } from '../process/tree-kill.js';
import { generateHtmlReport } from '../report/html.js';
import type {
  BisectOptions,
  BisectResult,
  BisectStatus,
  CommitEvaluationRecord,
  CommitMetadata,
  ConfidenceLevel,
  EnvironmentInfo,
  ProgressEvent,
  SkippedCommit,
  VisectSessionState,
} from '../types.js';
import { AbortedError, DirtyWorkingTreeError, InvalidArgumentError } from '../utils/errors.js';
import { createLogger, type Logger } from '../utils/logger.js';

export interface ConfidenceInput {
  status: BisectStatus;
  verified: boolean;
  disagreementCount: number;
  commitsSkipped: number;
  diffRatio?: number;
  noiseFloor?: number;
}

export function computeConfidence(input: ConfidenceInput): ConfidenceLevel {
  if (input.status !== 'culprit_found' || !input.verified) {
    return 'low';
  }

  let risk = 0;
  if (input.disagreementCount >= 2) {
    risk += 2;
  } else if (input.disagreementCount === 1) {
    risk += 1;
  }

  if (input.commitsSkipped >= 3) {
    risk += 2;
  } else if (input.commitsSkipped > 0) {
    risk += 1;
  }

  if (
    input.noiseFloor !== undefined &&
    input.diffRatio !== undefined &&
    input.noiseFloor > 0 &&
    input.diffRatio < input.noiseFloor * 5
  ) {
    risk += 1;
  }

  if (risk === 0) return 'high';
  if (risk === 1) return 'medium';
  return 'low';
}

function toDisplayPath(filePath: string | null | undefined, repoRoot: string): string | null {
  if (!filePath) return null;
  const rel = relative(repoRoot, filePath);
  if (rel && !rel.startsWith('..') && !rel.startsWith(sep)) {
    return rel.split(sep).join('/');
  }
  return filePath;
}

function resolveCliEntryPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, '../cli.js'),
    resolve(here, '../../dist/cli.js'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(
    `Could not locate built Visect CLI entry at ${candidates.join(' or ')}. Run "npm run build" first.`,
  );
}

function validateOptions(options: BisectOptions): void {
  if (!options.goodCommit?.trim()) {
    throw new InvalidArgumentError('--good commit is required.');
  }
  if (!options.badCommit?.trim()) {
    throw new InvalidArgumentError('--bad commit is required.');
  }
  if (!options.url?.trim()) {
    throw new InvalidArgumentError('--url is required.');
  }
  try {
    const parsed = new URL(options.url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Unsupported protocol');
    }
  } catch {
    throw new InvalidArgumentError(`Invalid --url "${options.url}". Expected http:// or https:// URL.`);
  }
  if (!options.selector?.trim()) {
    throw new InvalidArgumentError('--selector is required.');
  }
  if (!options.devCommand?.trim()) {
    throw new InvalidArgumentError('--dev-command is required.');
  }

  const mode = resolveEvaluationMode(options);
  if (mode === 'structural') {
    if (!options.assert?.trim()) {
      throw new InvalidArgumentError('Structural mode requires --assert <expression>.');
    }
    parseStructuralAssertions(options.assert);
  }

  if (options.threshold !== undefined && (options.threshold < 0 || options.threshold > 1)) {
    throw new InvalidArgumentError('--threshold must be between 0 and 1.');
  }

  if (options.retries !== undefined && (!Number.isInteger(options.retries) || options.retries < 0)) {
    throw new InvalidArgumentError('--retries must be a non-negative integer.');
  }
}

function makeRunSlug(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const base = `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}T${pad(now.getUTCHours())}-${pad(now.getUTCMinutes())}-${pad(now.getUTCSeconds())}`;
  const rand = Math.random().toString(36).slice(2, 6);
  return `${base}-${rand}`;
}

export async function runVisualBisect(options: BisectOptions): Promise<BisectResult> {
  const runStartedAt = Date.now();
  validateOptions(options);

  const logger: Logger = createLogger({
    verbose: options.verbose,
    jsonMode: options.json,
  });

  const emit = (event: ProgressEvent) => {
    options.onProgress?.(event);
  };

  const repoRoot = await resolveRepoRoot(options.repoPath);
  const gitDir = await resolveGitDir(repoRoot);

  // FR-01: Require a clean working tree; abort with exit code 2 if dirty.
  const cleanCheck = await isWorkingTreeClean(repoRoot);
  if (!cleanCheck.clean) {
    throw new DirtyWorkingTreeError(
      `Git working tree is dirty (${cleanCheck.dirtyEntries.length} change(s)). Commit or stash your changes before running visect.`,
    );
  }

  if (isBisectActive(gitDir) || readSessionState(gitDir)) {
    throw new InvalidArgumentError(
      'An active git bisect or visect session already exists in this repository. Run "visect reset" first.',
    );
  }

  const goodHash = await resolveCommit(repoRoot, options.goodCommit);
  const badHash = await resolveCommit(repoRoot, options.badCommit);

  if (goodHash === badHash) {
    throw new InvalidArgumentError('--good and --bad resolve to the same commit.');
  }

  const totalCommits = await countCommitsBetween(repoRoot, goodHash, badHash);
  const estimatedSteps = Math.max(1, Math.ceil(Math.log2(Math.max(2, totalCommits))));
  const mode = resolveEvaluationMode(options);

  logger.info(
    `Starting Visect (${mode} mode): good=${goodHash.slice(0, 7)}..bad=${badHash.slice(0, 7)} (~${totalCommits} commits, ~${estimatedSteps} bisect step(s))`,
  );
  emit({
    phase: 'init',
    message: `Range ${goodHash.slice(0, 7)}..${badHash.slice(0, 7)} (~${estimatedSteps} steps)`,
    completed: 0,
    total: estimatedSteps + 4,
  });

  const originalBranch = await getCurrentBranch(repoRoot);
  const originalHead = await getHeadCommit(repoRoot);
  const originalRef = originalBranch ?? originalHead;

  const runDir = options.outputDir
    ? resolve(repoRoot, options.outputDir)
    : join(repoRoot, '.visect', 'runs', makeRunSlug());
  mkdirSync(runDir, { recursive: true });
  const logFile = join(runDir, 'commit-log.jsonl');

  const { signal: externalSignal, onProgress: _onProgress, ...serializableOptions } = options;

  const initialState: VisectSessionState = {
    version: 1,
    repoPath: repoRoot,
    gitDir,
    originalRef,
    originalBranch,
    originalHead,
    bisectActive: false,
    activeServerPid: null,
    activeServerPort: null,
    runDir,
    logFile,
    startedAt: new Date().toISOString(),
    goodCommit: goodHash,
    badCommit: badHash,
    lastLockfileHash: null,
    baselinePath: null,
    noiseFloor: null,
    effectiveThreshold: null,
    options: {
      ...serializableOptions,
      repoPath: repoRoot,
      mode,
    },
  };

  const statePath = writeSessionState(gitDir, initialState);

  let lastLockfileHash: string | null = null;
  let baselinePath: string | null = null;
  let noiseFloor: number | null = null;
  let effectiveThreshold: number | null = null;
  let environment: EnvironmentInfo = getEnvironmentInfo();
  let lastBadScreenshotPath: string | null = null;
  let lastBadDiffPath: string | null = null;
  let lastBadDiffRatio: number | undefined;
  let lastBadAssertionDetails: string[] | undefined;

  const checkAborted = () => {
    if (externalSignal?.aborted) {
      throw new AbortedError();
    }
  };

  const onPidChange = (pid: number | null, port: number | null) => {
    updateSessionState(gitDir, {
      activeServerPid: pid,
      activeServerPort: port,
    });
  };

  const finalizeResult = (params: {
    status: BisectStatus;
    verified: boolean;
    reason?: string;
    culprit: CommitMetadata | null;
    range: BisectResult['range'];
  }): BisectResult => {
    const commitLog = readCommitRecords(logFile);
    const commitsTested = commitLog.filter((r) => r.outcome !== 'skip').length;
    const commitsSkipped = commitLog.filter((r) => r.outcome === 'skip').length;
    const retriesUsed = commitLog.reduce((sum, r) => sum + r.retriesUsed, 0);
    const disagreementCount = commitLog.filter((r) => r.hadDisagreement).length;

    const confidence = computeConfidence({
      status: params.status,
      verified: params.verified,
      disagreementCount,
      commitsSkipped,
      diffRatio: lastBadDiffRatio,
      noiseFloor: noiseFloor ?? undefined,
    });

    const result: BisectResult = {
      status: params.status,
      confidence,
      ...(params.reason ? { reason: params.reason } : {}),
      culprit: params.culprit,
      range: params.range,
      evidence: {
        mode,
        ...(mode === 'visual' && lastBadDiffRatio !== undefined ? { diffRatio: lastBadDiffRatio } : {}),
        ...(mode === 'visual' && effectiveThreshold !== null ? { effectiveThreshold } : {}),
        ...(mode === 'visual' && noiseFloor !== null ? { noiseFloor } : {}),
        ...(mode === 'structural' && options.assert ? { assertion: options.assert } : {}),
        ...(mode === 'structural' && lastBadAssertionDetails ? { assertionDetails: lastBadAssertionDetails } : {}),
        goodScreenshotPath: toDisplayPath(baselinePath, repoRoot),
        badScreenshotPath: toDisplayPath(lastBadScreenshotPath, repoRoot),
        diffImagePath: toDisplayPath(lastBadDiffPath, repoRoot),
        reportHtmlPath: null,
      },
      stats: {
        commitsTested,
        commitsSkipped,
        retriesUsed,
        durationMs: Date.now() - runStartedAt,
      },
      environment,
      commitLog,
    };

    if (!options.noHtmlReport) {
      const reportPath = join(runDir, 'report.html');
      generateHtmlReport(result, repoRoot, reportPath);
      result.evidence.reportHtmlPath = toDisplayPath(reportPath, repoRoot);
    }

    writeFileSync(join(runDir, 'result.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    emit({ phase: 'done', message: `Finished with status: ${result.status}` });
    return result;
  };

  try {
    // -----------------------------------------------------------------------
    // FR-09: Sanity pre-check on --good commit (and visual baseline / DET-03)
    // -----------------------------------------------------------------------
    checkAborted();
    logger.info(`Pre-checking --good commit ${goodHash.slice(0, 7)}...`);
    emit({
      phase: 'precheck_good',
      message: `Pre-checking --good commit ${goodHash.slice(0, 7)}`,
      completed: 1,
      total: estimatedSteps + 4,
      commit: goodHash,
    });

    await checkoutRef(repoRoot, goodHash);
    const goodEval = await evaluateCurrentCheckout({
      repoRoot,
      commitHash: goodHash,
      phase: 'precheck_good',
      options: initialState.options,
      runDir,
      lastLockfileHash,
      baselinePath,
      noiseFloor,
      effectiveThreshold,
      signal: externalSignal,
      logger,
      onPidChange,
    });

    environment = goodEval.environment;
    lastLockfileHash = goodEval.lockfileHash;
    appendCommitRecord(logFile, goodEval.record);

    if (goodEval.baselineCaptured) {
      baselinePath = goodEval.baselineCaptured.baselinePath;
      noiseFloor = goodEval.baselineCaptured.noiseFloor;
      effectiveThreshold = goodEval.baselineCaptured.effectiveThreshold;
    } else if (goodEval.record.screenshotPath) {
      baselinePath = goodEval.record.screenshotPath;
    }

    updateSessionState(gitDir, {
      lastLockfileHash,
      baselinePath,
      noiseFloor,
      effectiveThreshold,
    });

    if (goodEval.record.outcome !== 'good') {
      const reason = `Sanity pre-check failed: --good commit ${goodHash.slice(0, 7)} evaluated as "${goodEval.record.outcome}" (${goodEval.record.reason ?? goodEval.record.skipReason ?? 'unknown reason'}).`;
      logger.warn(reason);
      return finalizeResult({
        status: 'inconclusive',
        verified: false,
        reason,
        culprit: null,
        range: null,
      });
    }

    // -----------------------------------------------------------------------
    // FR-09: Sanity pre-check on --bad commit
    // -----------------------------------------------------------------------
    checkAborted();
    logger.info(`Pre-checking --bad commit ${badHash.slice(0, 7)}...`);
    emit({
      phase: 'precheck_bad',
      message: `Pre-checking --bad commit ${badHash.slice(0, 7)}`,
      completed: 2,
      total: estimatedSteps + 4,
      commit: badHash,
    });

    await checkoutRef(repoRoot, badHash);
    const badEval = await evaluateCurrentCheckout({
      repoRoot,
      commitHash: badHash,
      phase: 'precheck_bad',
      options: initialState.options,
      runDir,
      lastLockfileHash,
      baselinePath,
      noiseFloor,
      effectiveThreshold,
      signal: externalSignal,
      logger,
      onPidChange,
    });

    environment = badEval.environment;
    lastLockfileHash = badEval.lockfileHash;
    appendCommitRecord(logFile, badEval.record);
    updateSessionState(gitDir, { lastLockfileHash });

    if (badEval.record.screenshotPath && existsSync(badEval.record.screenshotPath)) {
      lastBadScreenshotPath = join(runDir, 'bad.png');
      copyFileSync(badEval.record.screenshotPath, lastBadScreenshotPath);
    }
    if (badEval.record.diffImagePath && existsSync(badEval.record.diffImagePath)) {
      lastBadDiffPath = join(runDir, 'diff.png');
      copyFileSync(badEval.record.diffImagePath, lastBadDiffPath);
    }
    lastBadDiffRatio = badEval.record.diffRatio;
    lastBadAssertionDetails = badEval.record.assertionDetails;

    if (badEval.record.outcome !== 'bad') {
      const reason = `Sanity pre-check failed: --bad commit ${badHash.slice(0, 7)} evaluated as "${badEval.record.outcome}" instead of failing (${badEval.record.reason ?? badEval.record.skipReason ?? 'no regression detected'}).`;
      logger.warn(reason);
      return finalizeResult({
        status: 'inconclusive',
        verified: false,
        reason,
        culprit: null,
        range: null,
      });
    }

    // -----------------------------------------------------------------------
    // FR-01: Git bisect start & git bisect run
    // -----------------------------------------------------------------------
    checkAborted();
    updateSessionState(gitDir, { bisectActive: true });
    logger.info('Starting git bisect...');
    const startRes = await bisectStart(repoRoot, badHash, goodHash);
    let parsedOutcome = parseBisectOutput(startRes.stdout, startRes.stderr);

    if (parsedOutcome.kind === 'unknown') {
      const cliEntry = resolveCliEntryPath();
      const normalizeForGit = (p: string) => (process.platform === 'win32' ? p.replace(/\\/g, '/') : p);
      const stepCmdArgs = [
        'bisect',
        'run',
        normalizeForGit(process.execPath),
        normalizeForGit(cliEntry),
        '__bisect-step',
        '--state',
        normalizeForGit(statePath),
      ];

      let completedSteps = 0;
      const bisectProc = execa('git', stepCmdArgs, {
        cwd: repoRoot,
        reject: false,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const onAbort = () => {
        if (bisectProc.pid) {
          void killProcessTree(bisectProc.pid);
        }
        const liveState = readSessionState(gitDir);
        if (liveState?.activeServerPid) {
          void killProcessTree(liveState.activeServerPid);
        }
      };
      externalSignal?.addEventListener('abort', onAbort, { once: true });

      let bisectStdout = '';
      let bisectStderr = '';

      bisectProc.stdout?.on('data', (chunk: Buffer | string) => {
        const text = String(chunk);
        bisectStdout += text;
        logger.debug(text.trimEnd());
      });

      bisectProc.stderr?.on('data', (chunk: Buffer | string) => {
        const text = String(chunk);
        bisectStderr += text;
        for (const line of text.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          if (trimmed.startsWith('[visect-step]')) {
            completedSteps += 1;
            logger.info(trimmed);
            emit({
              phase: 'bisect',
              message: trimmed,
              completed: 2 + completedSteps,
              total: estimatedSteps + 4,
            });
          } else if (options.verbose) {
            logger.debug(trimmed);
          }
        }
      });

      let finalStdout = bisectStdout;
      let finalStderr = bisectStderr;
      try {
        const bisectRes = await bisectProc;
        finalStdout = String(bisectRes.stdout || bisectStdout);
        finalStderr = String(bisectRes.stderr || bisectStderr);
      } finally {
        externalSignal?.removeEventListener('abort', onAbort);
      }

      checkAborted();

      const updatedState = readSessionState(gitDir);
      if (updatedState) {
        lastLockfileHash = updatedState.lastLockfileHash;
      }

      parsedOutcome = parseBisectOutput(finalStdout, finalStderr);
    }

    // End git bisect cleanly before verification checkouts
    if (isBisectActive(gitDir)) {
      await bisectReset(repoRoot);
      updateSessionState(gitDir, { bisectActive: false });
    }

    // -----------------------------------------------------------------------
    // FR-08: Handle range_found or unknown outcome
    // -----------------------------------------------------------------------
    if (parsedOutcome.kind === 'range') {
      const records = readCommitRecords(logFile);
      const skippedMap = new Map<string, SkippedCommit>();
      for (const rec of records) {
        if (rec.outcome === 'skip') {
          skippedMap.set(rec.hash, {
            hash: rec.hash,
            reason: rec.skipReason ?? 'server_failed',
            ...(rec.reason ? { detail: rec.reason } : {}),
          });
        }
      }

      const goodRecords = records.filter((r) => r.outcome === 'good');
      const lastGood = goodRecords.length > 0 ? goodRecords[goodRecords.length - 1]!.hash : goodHash;

      return finalizeResult({
        status: 'range_found',
        verified: false,
        reason: `Skipped commits prevented isolating a single culprit. ${parsedOutcome.candidateHashes?.length ?? 0} candidate commit(s) remain.`,
        culprit: null,
        range: {
          firstBad: parsedOutcome.candidateHashes ?? [],
          lastGood,
          skipped: [...skippedMap.values()],
        },
      });
    }

    if (parsedOutcome.kind !== 'culprit' || !parsedOutcome.culpritHash) {
      return finalizeResult({
        status: 'inconclusive',
        verified: false,
        reason: 'Git bisect did not identify a culprit commit.',
        culprit: null,
        range: null,
      });
    }

    // -----------------------------------------------------------------------
    // FR-07: Result verification (re-check candidate parent = good, candidate = bad)
    // -----------------------------------------------------------------------
    checkAborted();
    const culpritHash = await resolveCommit(repoRoot, parsedOutcome.culpritHash);
    const parentHash = await getParentCommit(repoRoot, culpritHash);

    logger.info(`Verifying candidate culprit ${culpritHash.slice(0, 7)} and its parent...`);
    emit({
      phase: 'verify',
      message: `Verifying candidate ${culpritHash.slice(0, 7)} and parent`,
      completed: estimatedSteps + 3,
      total: estimatedSteps + 4,
      commit: culpritHash,
    });

    if (parentHash) {
      await checkoutRef(repoRoot, parentHash);
      const parentEval = await evaluateCurrentCheckout({
        repoRoot,
        commitHash: parentHash,
        phase: 'verify_parent',
        options: initialState.options,
        runDir,
        lastLockfileHash,
        baselinePath,
        noiseFloor,
        effectiveThreshold,
        signal: externalSignal,
        logger,
        onPidChange,
      });
      environment = parentEval.environment;
      lastLockfileHash = parentEval.lockfileHash;
      appendCommitRecord(logFile, parentEval.record);

      if (parentEval.record.outcome !== 'good') {
        const reason = `Verification failed: parent commit ${parentHash.slice(0, 7)} of candidate ${culpritHash.slice(0, 7)} evaluated as "${parentEval.record.outcome}" instead of "good" (${parentEval.record.reason ?? parentEval.record.skipReason ?? 'unstable'}).`;
        logger.warn(reason);
        return finalizeResult({
          status: 'inconclusive',
          verified: false,
          reason,
          culprit: null,
          range: null,
        });
      }
    }

    checkAborted();
    await checkoutRef(repoRoot, culpritHash);
    const culpritEval = await evaluateCurrentCheckout({
      repoRoot,
      commitHash: culpritHash,
      phase: 'verify_culprit',
      options: initialState.options,
      runDir,
      lastLockfileHash,
      baselinePath,
      noiseFloor,
      effectiveThreshold,
      signal: externalSignal,
      logger,
      onPidChange,
    });
    environment = culpritEval.environment;
    lastLockfileHash = culpritEval.lockfileHash;
    appendCommitRecord(logFile, culpritEval.record);

    if (culpritEval.record.screenshotPath && existsSync(culpritEval.record.screenshotPath)) {
      lastBadScreenshotPath = join(runDir, 'bad.png');
      copyFileSync(culpritEval.record.screenshotPath, lastBadScreenshotPath);
    }
    if (culpritEval.record.diffImagePath && existsSync(culpritEval.record.diffImagePath)) {
      lastBadDiffPath = join(runDir, 'diff.png');
      copyFileSync(culpritEval.record.diffImagePath, lastBadDiffPath);
    }
    if (culpritEval.record.diffRatio !== undefined) {
      lastBadDiffRatio = culpritEval.record.diffRatio;
    }
    if (culpritEval.record.assertionDetails) {
      lastBadAssertionDetails = culpritEval.record.assertionDetails;
    }

    if (culpritEval.record.outcome !== 'bad') {
      const reason = `Verification failed: candidate culprit ${culpritHash.slice(0, 7)} evaluated as "${culpritEval.record.outcome}" instead of "bad" (${culpritEval.record.reason ?? culpritEval.record.skipReason ?? 'flaky'}).`;
      logger.warn(reason);
      return finalizeResult({
        status: 'inconclusive',
        verified: false,
        reason,
        culprit: null,
        range: null,
      });
    }

    const culpritMeta = await getCommitMetadata(repoRoot, culpritHash);
    logger.info(`Verified culprit: ${culpritMeta.hash.slice(0, 7)} — ${culpritMeta.message}`);

    return finalizeResult({
      status: 'culprit_found',
      verified: true,
      culprit: culpritMeta,
      range: null,
    });
  } finally {
    // Goal 1 & 4: Guaranteed cleanup on completion, failure, or abort
    emit({ phase: 'cleanup', message: 'Restoring repository and cleaning up processes...' });
    try {
      const liveState = readSessionState(gitDir);
      if (liveState?.activeServerPid) {
        await killProcessTree(liveState.activeServerPid);
      }
    } catch {
      // Best-effort process cleanup
    }

    try {
      if (isBisectActive(gitDir)) {
        await bisectReset(repoRoot, originalRef);
      }
      await checkoutRef(repoRoot, originalRef);
    } catch (err) {
      logger.error(
        `Cleanup warning: could not restore "${originalRef}": ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      clearSessionState(gitDir);
    }
  }
}
