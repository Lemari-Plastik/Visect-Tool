import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execa } from 'execa';
import { afterEach, describe, expect, it } from 'vitest';
import { runVisualBisect } from '../../src/bisect/engine.js';
import { resetBisect } from '../../src/bisect/reset.js';
import {
  bisectStart,
  getCurrentBranch,
  isBisectActive,
  isWorkingTreeClean,
  resolveGitDir,
} from '../../src/git/git.js';
import { writeSessionState } from '../../src/git/state.js';
import { findFreePort, isPortInUse } from '../../src/process/port.js';
import { isProcessAlive } from '../../src/process/tree-kill.js';
import { EXIT_CODES } from '../../src/types.js';
import { createFixtureRepo, type FixtureRepo } from './helpers/fixture-repo.js';

const CLI_PATH = resolve(process.cwd(), 'dist/cli.js');
const activeFixtures: FixtureRepo[] = [];

afterEach(() => {
  while (activeFixtures.length > 0) {
    activeFixtures.pop()!.cleanup();
  }
});

describe('Visect E2E Bisect Suite', () => {
  it('finds a seeded 10px layout shift in structural mode, restores branch, and frees port', async () => {
    const fixture = createFixtureRepo({ totalCommits: 10, regressionIndex: 6 });
    activeFixtures.push(fixture);

    const port = await findFreePort();
    const result = await runVisualBisect({
      repoPath: fixture.dir,
      goodCommit: fixture.goodCommit,
      badCommit: fixture.badCommit,
      url: `http://127.0.0.1:${port}`,
      selector: '#checkout-button',
      devCommand: 'node server.mjs',
      assert: 'visible,boundingBox.x<=58',
      retries: 1,
      waitMs: 50,
      json: true,
    });

    expect(result.status).toBe('culprit_found');
    expect(result.confidence).toBe('high');
    expect(result.culprit?.hash).toBe(fixture.expectedCulprit);
    expect(result.culprit?.changedFiles).toContain('index.html');
    expect(result.evidence.mode).toBe('structural');
    expect(result.evidence.reportHtmlPath).toBeTruthy();

    // Repository safety & port freed assertions
    expect(await getCurrentBranch(fixture.dir)).toBe('main');
    expect((await isWorkingTreeClean(fixture.dir)).clean).toBe(true);
    expect(isBisectActive(await resolveGitDir(fixture.dir))).toBe(false);
    expect(await isPortInUse(port)).toBe(false);
  });

  it('finds a seeded 10px shift in visual mode with --mask, noise floor, and HTML report', async () => {
    const fixture = createFixtureRepo({
      totalCommits: 10,
      regressionIndex: 4,
      includeDynamicTimestamp: true,
    });
    activeFixtures.push(fixture);

    const port = await findFreePort();
    const result = await runVisualBisect({
      repoPath: fixture.dir,
      goodCommit: fixture.goodCommit,
      badCommit: fixture.badCommit,
      url: `http://127.0.0.1:${port}`,
      selector: '.hero',
      devCommand: 'node server.mjs',
      mode: 'visual',
      threshold: 0.01,
      baselineCaptures: 3,
      retries: 1,
      mask: ['.timestamp'],
      waitMs: 50,
      json: true,
    });

    expect(result.status).toBe('culprit_found');
    expect(result.confidence).toBe('high');
    expect(result.culprit?.hash).toBe(fixture.expectedCulprit);
    expect(result.evidence.mode).toBe('visual');
    expect(result.evidence.noiseFloor).toBeDefined();
    expect(result.evidence.effectiveThreshold).toBeGreaterThanOrEqual(0.01);
    expect(result.evidence.diffRatio).toBeGreaterThan(result.evidence.effectiveThreshold!);
    expect(existsSync(resolve(fixture.dir, result.evidence.goodScreenshotPath!))).toBe(true);
    expect(existsSync(resolve(fixture.dir, result.evidence.badScreenshotPath!))).toBe(true);
    expect(existsSync(resolve(fixture.dir, result.evidence.diffImagePath!))).toBe(true);
    expect(existsSync(resolve(fixture.dir, result.evidence.reportHtmlPath!))).toBe(true);

    expect(await getCurrentBranch(fixture.dir)).toBe('main');
    expect(await isPortInUse(port)).toBe(false);
  });

  it('returns range_found with skip reasons when adjacent commits fail to boot', async () => {
    const fixture = createFixtureRepo({
      totalCommits: 8,
      regressionIndex: 4,
      brokenIndices: [3, 4],
    });
    activeFixtures.push(fixture);

    const port = await findFreePort();
    const result = await runVisualBisect({
      repoPath: fixture.dir,
      goodCommit: fixture.goodCommit,
      badCommit: fixture.badCommit,
      url: `http://127.0.0.1:${port}`,
      selector: '#checkout-button',
      devCommand: 'node server.mjs',
      assert: 'visible,boundingBox.x<=58',
      retries: 0,
      waitMs: 50,
      json: true,
    });

    expect(result.status).toBe('range_found');
    expect(result.culprit).toBeNull();
    expect(result.range).not.toBeNull();
    expect(result.range!.firstBad.length).toBeGreaterThanOrEqual(2);
    expect(result.range!.firstBad).toContain(fixture.expectedCulprit);
    expect(result.range!.skipped.length).toBeGreaterThanOrEqual(1);
    expect(result.range!.skipped.every((s) => s.reason === 'server_failed')).toBe(true);

    expect(await getCurrentBranch(fixture.dir)).toBe('main');
    expect(await isPortInUse(port)).toBe(false);
  });

  it('returns inconclusive (zero false culprits) when there is no regression', async () => {
    const fixture = createFixtureRepo({
      totalCommits: 5,
      regressionIndex: null,
    });
    activeFixtures.push(fixture);

    const port = await findFreePort();
    const result = await runVisualBisect({
      repoPath: fixture.dir,
      goodCommit: fixture.goodCommit,
      badCommit: fixture.badCommit,
      url: `http://127.0.0.1:${port}`,
      selector: '.hero',
      devCommand: 'node server.mjs',
      mode: 'visual',
      threshold: 0.01,
      waitMs: 50,
      json: true,
    });

    expect(result.status).toBe('inconclusive');
    expect(result.culprit).toBeNull();
    expect(result.reason).toContain('pre-check failed');
    expect(await getCurrentBranch(fixture.dir)).toBe('main');
    expect(await isPortInUse(port)).toBe(false);
  });

  it('supports --setup-command, --mock-route, and --auto-port', async () => {
    const fixture = createFixtureRepo({
      totalCommits: 6,
      regressionIndex: 3,
      requireSetupGeneratedFile: true,
      fetchApiBanner: true,
    });
    activeFixtures.push(fixture);

    const result = await runVisualBisect({
      repoPath: fixture.dir,
      goodCommit: fixture.goodCommit,
      badCommit: fixture.badCommit,
      url: 'http://127.0.0.1:4173',
      autoPort: true,
      selector: '.hero',
      devCommand: 'node server.mjs',
      setupCommand: `node -e "require('fs').writeFileSync('generated-config.json', '{}')"`,
      mode: 'visual',
      threshold: 0.01,
      mockRoutes: [{ pattern: '**/api/banner', body: '{"label":"stable-mock"}' }],
      retries: 1,
      waitMs: 50,
      json: true,
    });

    expect(result.status).toBe('culprit_found');
    expect(result.culprit?.hash).toBe(fixture.expectedCulprit);
    expect(await getCurrentBranch(fixture.dir)).toBe('main');
  });

  it('enforces CLI exit codes (0 culprit, 2 dirty tree, 3 inconclusive) and strict --json stdout', async () => {
    const fixture = createFixtureRepo({ totalCommits: 5, regressionIndex: 2 });
    activeFixtures.push(fixture);

    // 1. Dirty tree -> exit code 2
    writeFileSync(join(fixture.dir, 'dirty.txt'), 'uncommitted\n', 'utf8');
    const dirtyRes = await execa(
      process.execPath,
      [
        CLI_PATH,
        'run',
        '--repo',
        fixture.dir,
        '--good',
        fixture.goodCommit,
        '--bad',
        fixture.badCommit,
        '--url',
        'http://127.0.0.1:4173',
        '--auto-port',
        '--selector',
        '#checkout-button',
        '--dev-command',
        'node server.mjs',
        '--assert',
        'visible,boundingBox.x<=58',
        '--json',
        '--no-interactive',
      ],
      { reject: false },
    );
    expect(dirtyRes.exitCode).toBe(EXIT_CODES.INVALID_ARGS_OR_DIRTY);
    expect(JSON.parse(dirtyRes.stdout).code).toBe('DIRTY_WORKING_TREE');

    // Clean up dirty file
    rmSync(join(fixture.dir, 'dirty.txt'), { force: true });

    // 2. Clean run -> exit code 0, single JSON object on stdout, file paths only
    const okRes = await execa(
      process.execPath,
      [
        CLI_PATH,
        'run',
        '--repo',
        fixture.dir,
        '--good',
        fixture.goodCommit,
        '--bad',
        fixture.badCommit,
        '--url',
        'http://127.0.0.1:4173',
        '--auto-port',
        '--selector',
        '#checkout-button',
        '--dev-command',
        'node server.mjs',
        '--assert',
        'visible,boundingBox.x<=58',
        '--retries',
        '0',
        '--wait-ms',
        '50',
        '--json',
        '--no-interactive',
      ],
      { reject: false },
    );
    expect(okRes.exitCode).toBe(EXIT_CODES.CULPRIT_FOUND);
    const parsed = JSON.parse(okRes.stdout);
    expect(parsed.status).toBe('culprit_found');
    expect(parsed.culprit.hash).toBe(fixture.expectedCulprit);
    expect(parsed.evidence.goodScreenshotBase64).toBeUndefined();

    // 3. Inconclusive run (good == bad check fails because both commits are good) -> exit code 3
    const incRes = await execa(
      process.execPath,
      [
        CLI_PATH,
        'run',
        '--repo',
        fixture.dir,
        '--good',
        fixture.commits[0]!,
        '--bad',
        fixture.commits[1]!,
        '--url',
        'http://127.0.0.1:4173',
        '--auto-port',
        '--selector',
        '#checkout-button',
        '--dev-command',
        'node server.mjs',
        '--assert',
        'visible,boundingBox.x<=58',
        '--retries',
        '0',
        '--wait-ms',
        '50',
        '--json',
        '--no-interactive',
      ],
      { reject: false },
    );
    expect(incRes.exitCode).toBe(EXIT_CODES.INCONCLUSIVE_OR_RANGE);
    expect(JSON.parse(incRes.stdout).status).toBe('inconclusive');
  });

  it('recovers cleanly via visect reset after a simulated hard kill (PID killed, port freed, branch restored)', async () => {
    const fixture = createFixtureRepo({ totalCommits: 4, regressionIndex: 2 });
    activeFixtures.push(fixture);

    const port = await findFreePort();
    const gitDir = await resolveGitDir(fixture.dir);

    // Simulate a stuck git bisect + orphaned detached dev server + persisted state file
    const orphanServer = execa(process.execPath, ['server.mjs'], {
      cwd: fixture.dir,
      detached: process.platform !== 'win32',
      env: { ...process.env, PORT: String(port) },
      stdio: 'ignore',
      reject: false,
    });
    orphanServer.unref();

    // Wait until the orphan server is actively listening on the port
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && !(await isPortInUse(port))) {
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(await isPortInUse(port)).toBe(true);
    expect(orphanServer.pid).toBeDefined();

    await bisectStart(fixture.dir, fixture.badCommit, fixture.goodCommit);
    expect(isBisectActive(gitDir)).toBe(true);

    writeSessionState(gitDir, {
      version: 1,
      repoPath: fixture.dir,
      gitDir,
      originalRef: 'main',
      originalBranch: 'main',
      originalHead: fixture.badCommit,
      bisectActive: true,
      activeServerPid: orphanServer.pid!,
      activeServerPort: port,
      runDir: join(fixture.dir, '.visect', 'runs', 'crash-test'),
      logFile: join(fixture.dir, '.visect', 'runs', 'crash-test', 'log.jsonl'),
      startedAt: new Date().toISOString(),
      goodCommit: fixture.goodCommit,
      badCommit: fixture.badCommit,
      lastLockfileHash: null,
      baselinePath: null,
      noiseFloor: null,
      effectiveThreshold: null,
      options: {
        repoPath: fixture.dir,
        goodCommit: fixture.goodCommit,
        badCommit: fixture.badCommit,
        url: `http://127.0.0.1:${port}`,
        selector: '#checkout-button',
        devCommand: 'node server.mjs',
      },
    });

    const resetResult = await resetBisect(fixture.dir);
    expect(resetResult.bisectReset).toBe(true);
    expect(resetResult.killedPids).toContain(orphanServer.pid!);
    expect(resetResult.restoredBranch).toBe('main');

    expect(isProcessAlive(orphanServer.pid!)).toBe(false);
    expect(await isPortInUse(port)).toBe(false);
    expect(isBisectActive(gitDir)).toBe(false);
    expect(await getCurrentBranch(fixture.dir)).toBe('main');
    expect(existsSync(join(gitDir, 'visect', 'state.json'))).toBe(false);
  });
});
