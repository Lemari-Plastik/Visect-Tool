#!/usr/bin/env node
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { Command } from 'commander';
import { runVisualBisect } from './bisect/engine.js';
import { resetBisect } from './bisect/reset.js';
import { runBisectStep } from './bisect/step-runner.js';
import { inspectElement } from './eval/browser.js';
import { startMcpStdioServer } from './mcp/server.js';
import { buildJsonOutput, formatHumanResult } from './report/format.js';
import { EXIT_CODES, type BisectOptions, type EvaluationMode, type MockRouteSpec } from './types.js';
import { parseMockRouteFlag, parseViewport } from './utils/env.js';
import { InvalidArgumentError, VisectError } from './utils/errors.js';
import { createLogger } from './utils/logger.js';

const require = createRequire(import.meta.url);

function getVersion(): string {
  try {
    const pkg = require('../package.json') as { version?: string };
    return pkg.version ?? '1.0.0';
  } catch {
    return '1.0.0';
  }
}

function collectList(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function parseIntOption(value: string, flagName: string): number {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || String(parsed) !== value.trim()) {
    throw new InvalidArgumentError(`Invalid integer for ${flagName}: "${value}"`);
  }
  return parsed;
}

function parseFloatOption(value: string, flagName: string): number {
  const parsed = Number.parseFloat(value);
  if (!Number.isFinite(parsed)) {
    throw new InvalidArgumentError(`Invalid number for ${flagName}: "${value}"`);
  }
  return parsed;
}

function writeErrorAndExit(err: unknown, jsonMode: boolean): never {
  const exitCode = err instanceof VisectError ? err.exitCode : EXIT_CODES.RUNTIME_ERROR;
  const code = err instanceof VisectError ? err.code : 'RUNTIME_ERROR';
  const message = err instanceof Error ? err.message : String(err);

  if (jsonMode) {
    process.stdout.write(`${JSON.stringify({ status: 'error', code, error: message })}\n`);
  } else {
    process.stderr.write(`[visect] ERROR (${code}): ${message}\n`);
  }
  process.exit(exitCode);
}

const program = new Command();

program
  .name('visect')
  .description('Visual git bisect for UI regressions (CLI and MCP server)')
  .version(getVersion())
  .exitOverride((err) => {
    // Map Commander argument parse errors to Visect exit code 2
    if (err.code === 'commander.helpDisplayed' || err.code === 'commander.version') {
      process.exit(0);
    }
    process.exit(EXIT_CODES.INVALID_ARGS_OR_DIRTY);
  });

// ---------------------------------------------------------------------------
// visect run
// ---------------------------------------------------------------------------
program
  .command('run')
  .description('Run a visual or structural git bisect to find a UI regression culprit')
  .requiredOption('--good <ref>', 'Known good Git commit, tag, or branch')
  .requiredOption('--bad <ref>', 'Known bad Git commit, tag, or branch')
  .requiredOption('--url <url>', 'Local URL served by the dev server (e.g. http://localhost:5173)')
  .requiredOption('--selector <selector>', 'CSS or Playwright selector for the target element')
  .requiredOption('--dev-command <cmd>', 'Shell command to start the local dev server')
  .option('--repo <path>', 'Path to the Git repository', process.cwd())
  .option('--cwd <dir>', 'Package subdirectory relative to repo root (for monorepos)')
  .option('--lockfile <path>', 'Explicit lockfile path relative to --cwd or repo root')
  .option('--install-command <cmd>', 'Override dependency install command')
  .option('--setup-command <cmd>', 'Command run after checkout/install and before starting dev server')
  .option('--env-file <path>', 'Path to a .env file loaded for setup and dev commands')
  .option('--mode <mode>', 'Evaluation mode: visual or structural (auto-detected from --assert)')
  .option('--assert <expression>', 'Structural assertion expression (e.g. "visible,boundingBox.x>=0")')
  .option('--threshold <ratio>', 'Visual diff ratio threshold between 0 and 1', '0.01')
  .option('--safety-factor <num>', 'Noise-floor multiplier for effective threshold', '3')
  .option('--baseline-captures <n>', 'Number of baseline captures on --good for noise floor', '3')
  .option('--retries <n>', 'Retries on failure with majority vote', '1')
  .option('--mask <selector>', 'Selector to mask during visual diff (repeatable)', collectList, [])
  .option(
    '--mock-route <spec>',
    'Mock network route as <pattern>=<file|json> or <pattern>=<status>:<file|json> (repeatable)',
    collectList,
    [],
  )
  .option('--har <path>', 'Path to HAR file for deterministic network replay')
  .option('--viewport <WxH>', 'Fixed browser viewport (e.g. 1280x720)', '1280x720')
  .option('--server-timeout <ms>', 'Dev server boot timeout in ms', '60000')
  .option('--install-timeout <ms>', 'Dependency install timeout in ms', '180000')
  .option('--setup-timeout <ms>', 'Setup command timeout in ms', '120000')
  .option('--wait-ms <ms>', 'Settle delay after fonts/network idle in ms', '100')
  .option('--wait-for <selector>', 'Optional selector to wait for before capture')
  .option('--auto-port', 'Allocate a free ephemeral port and pass it via PORT env var', false)
  .option('--output-dir <path>', 'Custom directory for screenshots and reports')
  .option('--no-html-report', 'Skip generating report.html')
  .option('--json', 'Output a single JSON object to stdout; logs to stderr only', false)
  .option('--include-images', 'Include base64 PNG strings in --json output', false)
  .option('--no-interactive', 'Disable interactive prompts and ANSI formatting')
  .option('--verbose', 'Enable verbose diagnostic logging on stderr', false)
  .action(async (opts) => {
    const jsonMode = Boolean(opts.json);
    const controller = new AbortController();

    const onSignal = (sig: NodeJS.Signals) => {
      process.stderr.write(`\n[visect] Received ${sig}; aborting and restoring repository...\n`);
      controller.abort();
    };
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);

    try {
      const modeRaw = opts.mode as string | undefined;
      let mode: EvaluationMode | undefined;
      if (modeRaw !== undefined) {
        if (modeRaw !== 'visual' && modeRaw !== 'structural') {
          throw new InvalidArgumentError(`Invalid --mode "${modeRaw}". Expected "visual" or "structural".`);
        }
        mode = modeRaw;
      }

      const viewport = parseViewport(String(opts.viewport));
      const mockRoutes: MockRouteSpec[] = (opts.mockRoute as string[]).map((spec) =>
        parseMockRouteFlag(spec),
      );

      const bisectOptions: BisectOptions = {
        repoPath: resolve(String(opts.repo)),
        goodCommit: String(opts.good),
        badCommit: String(opts.bad),
        url: String(opts.url),
        selector: String(opts.selector),
        devCommand: String(opts.devCommand),
        cwd: opts.cwd ? String(opts.cwd) : undefined,
        lockfile: opts.lockfile ? String(opts.lockfile) : undefined,
        installCommand: opts.installCommand ? String(opts.installCommand) : undefined,
        setupCommand: opts.setupCommand ? String(opts.setupCommand) : undefined,
        envFile: opts.envFile ? String(opts.envFile) : undefined,
        mode,
        assert: opts.assert ? String(opts.assert) : undefined,
        threshold: parseFloatOption(String(opts.threshold), '--threshold'),
        safetyFactor: parseFloatOption(String(opts.safetyFactor), '--safety-factor'),
        baselineCaptures: parseIntOption(String(opts.baselineCaptures), '--baseline-captures'),
        retries: parseIntOption(String(opts.retries), '--retries'),
        mask: opts.mask as string[],
        mockRoutes: mockRoutes.length > 0 ? mockRoutes : undefined,
        harPath: opts.har ? String(opts.har) : undefined,
        viewport,
        serverTimeoutMs: parseIntOption(String(opts.serverTimeout), '--server-timeout'),
        installTimeoutMs: parseIntOption(String(opts.installTimeout), '--install-timeout'),
        setupTimeoutMs: parseIntOption(String(opts.setupTimeout), '--setup-timeout'),
        waitMs: parseIntOption(String(opts.waitMs), '--wait-ms'),
        waitForSelector: opts.waitFor ? String(opts.waitFor) : undefined,
        autoPort: Boolean(opts.autoPort),
        outputDir: opts.outputDir ? String(opts.outputDir) : undefined,
        noHtmlReport: opts.htmlReport === false,
        json: jsonMode,
        includeImages: Boolean(opts.includeImages),
        noInteractive: opts.interactive === false || jsonMode,
        verbose: Boolean(opts.verbose),
        signal: controller.signal,
      };

      const rawResult = await runVisualBisect(bisectOptions);
      const repoRoot = resolve(String(opts.repo));
      const payload = buildJsonOutput(rawResult, {
        includeImages: Boolean(opts.includeImages),
        repoRoot,
      });

      if (jsonMode) {
        process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
      } else {
        process.stdout.write(formatHumanResult(payload));
      }

      if (payload.status === 'culprit_found') {
        process.exit(EXIT_CODES.CULPRIT_FOUND);
      }
      process.exit(EXIT_CODES.INCONCLUSIVE_OR_RANGE);
    } catch (err) {
      writeErrorAndExit(err, jsonMode);
    } finally {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
    }
  });

// ---------------------------------------------------------------------------
// visect inspect
// ---------------------------------------------------------------------------
program
  .command('inspect')
  .description('Inspect an element on a live URL (bounding box, computed CSS, screenshot)')
  .requiredOption('--url <url>', 'Live URL to inspect')
  .requiredOption('--selector <selector>', 'CSS or Playwright selector')
  .option('--viewport <WxH>', 'Fixed browser viewport', '1280x720')
  .option('--mask <selector>', 'Selector to mask (repeatable)', collectList, [])
  .option('--mock-route <spec>', 'Mock network route (repeatable)', collectList, [])
  .option('--har <path>', 'HAR file path for network replay')
  .option('--wait-ms <ms>', 'Settle delay in ms', '100')
  .option('--wait-for <selector>', 'Optional selector to wait for')
  .option('--output-dir <path>', 'Directory to save element screenshot')
  .option('--include-images', 'Include base64 PNG in --json output', false)
  .option('--json', 'Output JSON to stdout', false)
  .action(async (opts) => {
    const jsonMode = Boolean(opts.json);
    try {
      const viewport = parseViewport(String(opts.viewport));
      const mockRoutes: MockRouteSpec[] = (opts.mockRoute as string[]).map((spec) =>
        parseMockRouteFlag(spec),
      );
      const result = await inspectElement({
        url: String(opts.url),
        selector: String(opts.selector),
        viewport,
        mask: opts.mask as string[],
        mockRoutes: mockRoutes.length > 0 ? mockRoutes : undefined,
        harPath: opts.har ? String(opts.har) : undefined,
        waitMs: parseIntOption(String(opts.waitMs), '--wait-ms'),
        waitForSelector: opts.waitFor ? String(opts.waitFor) : undefined,
        outputDir: opts.outputDir ? String(opts.outputDir) : undefined,
        includeImage: Boolean(opts.includeImages),
      });

      if (jsonMode) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        process.stdout.write(
          [
            `Selector: ${result.selector}`,
            `Exists:   ${result.exists}`,
            `Visible:  ${result.visible}`,
            `Box:      ${result.boundingBox ? JSON.stringify(result.boundingBox) : 'null'}`,
            `Text:     ${result.textContent ?? ''}`,
            `Image:    ${result.screenshotPath ?? 'none'}`,
            '',
          ].join('\n'),
        );
      }
      process.exit(0);
    } catch (err) {
      writeErrorAndExit(err, jsonMode);
    }
  });

// ---------------------------------------------------------------------------
// visect reset
// ---------------------------------------------------------------------------
program
  .command('reset')
  .description('Recover a stuck or aborted bisect session, restoring branch and killing server PIDs')
  .option('--repo <path>', 'Path to the Git repository', process.cwd())
  .option('--json', 'Output JSON to stdout', false)
  .action(async (opts) => {
    const jsonMode = Boolean(opts.json);
    try {
      const logger = createLogger({ jsonMode });
      const res = await resetBisect(resolve(String(opts.repo)), logger);
      if (jsonMode) {
        process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
      } else {
        process.stdout.write(`${res.message}\n`);
      }
      process.exit(0);
    } catch (err) {
      writeErrorAndExit(err, jsonMode);
    }
  });

// ---------------------------------------------------------------------------
// visect mcp
// ---------------------------------------------------------------------------
program
  .command('mcp')
  .description('Start the local Visect MCP server over stdio')
  .action(async () => {
    try {
      await startMcpStdioServer();
    } catch (err) {
      process.stderr.write(`[visect] MCP server error: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(EXIT_CODES.RUNTIME_ERROR);
    }
  });

// ---------------------------------------------------------------------------
// Internal worker command invoked by `git bisect run` (hidden from help)
// ---------------------------------------------------------------------------
program
  .command('__bisect-step', { hidden: true })
  .requiredOption('--state <path>', 'Path to .git/visect/state.json')
  .action(async (opts) => {
    const code = await runBisectStep(String(opts.state));
    process.exit(code);
  });

program.parseAsync(process.argv).catch((err) => {
  writeErrorAndExit(err, process.argv.includes('--json'));
});
