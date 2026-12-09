import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { runVisualBisect } from '../bisect/engine.js';
import { resetBisect } from '../bisect/reset.js';
import { inspectElement } from '../eval/browser.js';
import { buildJsonOutput } from '../report/format.js';
import type { BisectOptions } from '../types.js';
import { createLogger } from '../utils/logger.js';
import {
  InspectElementInputShape,
  ResetBisectInputShape,
  RunVisualBisectInputShape,
  type RunVisualBisectInput,
} from './schemas.js';

const require = createRequire(import.meta.url);

function getPackageVersion(): string {
  try {
    const pkg = require('../../package.json') as { version?: string };
    return pkg.version ?? '1.0.0';
  } catch {
    return '1.0.0';
  }
}

const DEFAULT_MCP_BISECT_TIMEOUT_MS = 900_000; // 15 minutes

function mapAssertionToOptions(input: RunVisualBisectInput): Partial<BisectOptions> {
  const assertion = input.assertion;
  if (!assertion) {
    return { mode: 'visual' };
  }
  if (typeof assertion === 'string') {
    if (assertion.trim().toLowerCase() === 'visual') {
      return { mode: 'visual' };
    }
    return { mode: 'structural', assert: assertion };
  }
  if (assertion.mode === 'structural') {
    return { mode: 'structural', assert: assertion.expression };
  }
  return {
    mode: 'visual',
    threshold: assertion.threshold,
    safetyFactor: assertion.safetyFactor,
    baselineCaptures: assertion.baselineCaptures,
    mask: assertion.mask ?? input.mask,
    mockRoutes: assertion.mockRoutes ?? input.mockRoutes,
    harPath: assertion.harPath ?? input.harPath,
  };
}

function readPngBase64(filePath: string | null | undefined, baseDir: string): string | null {
  if (!filePath) return null;
  const resolved = resolve(baseDir, filePath);
  if (!existsSync(resolved)) return null;
  return readFileSync(resolved).toString('base64');
}

export function createVisectMcpServer(): McpServer {
  const server = new McpServer(
    {
      name: 'visect',
      version: getPackageVersion(),
    },
    {
      capabilities: {
        tools: {},
      },
    },
  );

  // -------------------------------------------------------------------------
  // Tool 1: run_visual_bisect
  // -------------------------------------------------------------------------
  server.registerTool(
    'run_visual_bisect',
    {
      title: 'Run Visual Git Bisect',
      description:
        'Automate visual or structural git bisect across commit history using headless Playwright Chromium. Returns culprit_found, range_found, or inconclusive with file paths to visual evidence.',
      inputSchema: RunVisualBisectInputShape,
    },
    async (args, extra): Promise<CallToolResult> => {
      const controller = new AbortController();
      const timeoutMs = args.timeoutMs ?? DEFAULT_MCP_BISECT_TIMEOUT_MS;
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      const onCancel = () => controller.abort();
      extra.signal?.addEventListener('abort', onCancel, { once: true });

      const progressToken = extra._meta?.progressToken;

      try {
        const assertionOpts = mapAssertionToOptions(args);
        const bisectOptions: BisectOptions = {
          repoPath: args.repoPath,
          goodCommit: args.goodCommit,
          badCommit: args.badCommit,
          url: args.url,
          selector: args.selector,
          devCommand: args.devCommand,
          setupCommand: args.setupCommand,
          retries: args.retries,
          cwd: args.cwd,
          lockfile: args.lockfile,
          installCommand: args.installCommand,
          envFile: args.envFile,
          viewport: args.viewport,
          mask: args.mask,
          mockRoutes: args.mockRoutes,
          harPath: args.harPath,
          serverTimeoutMs: args.serverTimeoutMs,
          installTimeoutMs: args.installTimeoutMs,
          setupTimeoutMs: args.setupTimeoutMs,
          waitMs: args.waitMs,
          waitForSelector: args.waitForSelector,
          autoPort: args.autoPort,
          includeImages: false,
          json: true,
          noInteractive: true,
          signal: controller.signal,
          ...assertionOpts,
          onProgress: (event) => {
            if (progressToken !== undefined) {
              void extra
                .sendNotification({
                  method: 'notifications/progress',
                  params: {
                    progressToken,
                    progress: event.completed ?? 0,
                    ...(event.total !== undefined ? { total: event.total } : {}),
                    message: `[${event.phase}] ${event.message}`,
                  },
                })
                .catch(() => {
                  // Ignore notification transport errors
                });
            }
          },
        };

        const rawResult = await runVisualBisect(bisectOptions);
        const repoRoot = resolve(args.repoPath);
        const output = buildJsonOutput(rawResult, {
          includeImages: false,
          repoRoot,
        });

        const content: CallToolResult['content'] = [
          {
            type: 'text',
            text: JSON.stringify(output, null, 2),
          },
        ];

        if (args.includeImages) {
          for (const imgPath of [
            output.evidence.goodScreenshotPath,
            output.evidence.badScreenshotPath,
            output.evidence.diffImagePath,
          ]) {
            const b64 = readPngBase64(imgPath, repoRoot);
            if (b64) {
              content.push({
                type: 'image',
                data: b64,
                mimeType: 'image/png',
              });
            }
          }
        }

        return { content };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify({ error: message }, null, 2) }],
        };
      } finally {
        clearTimeout(timer);
        extra.signal?.removeEventListener('abort', onCancel);
      }
    },
  );

  // -------------------------------------------------------------------------
  // Tool 2: inspect_element
  // -------------------------------------------------------------------------
  server.registerTool(
    'inspect_element',
    {
      title: 'Inspect Live UI Element',
      description:
        'Capture visibility, bounding box, computed CSS styles, and a screenshot of a selector on a live URL before starting a bisect.',
      inputSchema: InspectElementInputShape,
    },
    async (args): Promise<CallToolResult> => {
      try {
        const result = await inspectElement({
          url: args.url,
          selector: args.selector,
          viewport: args.viewport,
          mask: args.mask,
          mockRoutes: args.mockRoutes,
          harPath: args.harPath,
          waitMs: args.waitMs,
          waitForSelector: args.waitForSelector,
          outputDir: args.outputDir,
          includeImage: false,
        });

        const content: CallToolResult['content'] = [
          {
            type: 'text',
            text: JSON.stringify(result, null, 2),
          },
        ];

        if (args.includeImage && result.screenshotPath && existsSync(result.screenshotPath)) {
          content.push({
            type: 'image',
            data: readFileSync(result.screenshotPath).toString('base64'),
            mimeType: 'image/png',
          });
        }

        return { content };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify({ error: message }, null, 2) }],
        };
      }
    },
  );

  // -------------------------------------------------------------------------
  // Tool 3: reset_bisect
  // -------------------------------------------------------------------------
  server.registerTool(
    'reset_bisect',
    {
      title: 'Reset Stuck Bisect Session',
      description:
        'Abort and recover a stuck Visect or git bisect session: kills recorded dev server PIDs, runs git bisect reset, and restores the original branch.',
      inputSchema: ResetBisectInputShape,
    },
    async (args): Promise<CallToolResult> => {
      try {
        const logger = createLogger({ jsonMode: true });
        const result = await resetBisect(args.repoPath, logger);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify({ error: message }, null, 2) }],
        };
      }
    },
  );

  return server;
}

export async function startMcpStdioServer(): Promise<void> {
  const server = createVisectMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write('[visect] MCP server listening on stdio\n');
}
