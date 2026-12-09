import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { execa } from 'execa';
import { afterEach, describe, expect, it } from 'vitest';
import { findFreePort, isPortInUse } from '../../src/process/port.js';
import { killProcessTree } from '../../src/process/tree-kill.js';
import { createFixtureRepo, type FixtureRepo } from './helpers/fixture-repo.js';

const CLI_PATH = resolve(process.cwd(), 'dist/cli.js');
const activeFixtures: FixtureRepo[] = [];

afterEach(() => {
  while (activeFixtures.length > 0) {
    activeFixtures.pop()!.cleanup();
  }
});

describe('Visect MCP Stdio Server E2E', () => {
  it('lists tools, inspects live element, runs visual bisect with progress notifications, and resets cleanly', async () => {
    const fixture = createFixtureRepo({ totalCommits: 6, regressionIndex: 3 });
    activeFixtures.push(fixture);

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [CLI_PATH, 'mcp'],
      stderr: 'pipe',
    });

    const client = new Client(
      { name: 'visect-test-inspector', version: '1.0.0' },
      { capabilities: {} },
    );

    await client.connect(transport);

    try {
      // 1. Verify exposed MCP tool surface
      const toolsList = await client.listTools();
      const toolNames = toolsList.tools.map((t) => t.name).sort();
      expect(toolNames).toEqual(['inspect_element', 'reset_bisect', 'run_visual_bisect']);

      // 2. Test inspect_element against a live local server
      const inspectPort = await findFreePort();
      const liveServer = execa(process.execPath, ['server.mjs'], {
        cwd: fixture.dir,
        detached: process.platform !== 'win32',
        env: { ...process.env, PORT: String(inspectPort) },
        stdio: 'ignore',
        reject: false,
      });

      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && !(await isPortInUse(inspectPort))) {
        await new Promise((r) => setTimeout(r, 100));
      }

      try {
        const inspectRes = await client.callTool({
          name: 'inspect_element',
          arguments: {
            url: `http://127.0.0.1:${inspectPort}`,
            selector: '#checkout-button',
            outputDir: resolve(fixture.dir, '.visect', 'inspect-test'),
          },
        });

        expect(inspectRes.isError).toBeFalsy();
        const inspectContent = inspectRes.content as Array<{ type: string; text?: string }>;
        const inspectData = JSON.parse(inspectContent[0]!.text!);
        expect(inspectData.exists).toBe(true);
        expect(inspectData.visible).toBe(true);
        expect(inspectData.boundingBox.width).toBe(160);
        expect(existsSync(inspectData.screenshotPath)).toBe(true);
      } finally {
        if (liveServer.pid) {
          await killProcessTree(liveServer.pid);
        }
      }

      // 3. Test run_visual_bisect with progress notifications
      const progressEvents: Array<{ progress: number; total?: number; message?: string }> = [];
      const bisectRes = await client.callTool(
        {
          name: 'run_visual_bisect',
          arguments: {
            repoPath: fixture.dir,
            goodCommit: fixture.goodCommit,
            badCommit: fixture.badCommit,
            url: 'http://127.0.0.1:4173',
            autoPort: true,
            selector: '#checkout-button',
            devCommand: 'node server.mjs',
            assertion: { mode: 'structural', expression: 'visible,boundingBox.x<=58' },
            retries: 0,
            waitMs: 50,
          },
        },
        undefined,
        {
          onprogress: (p) => {
            progressEvents.push({
              progress: p.progress,
              total: p.total,
              message: p.message,
            });
          },
        },
      );

      expect(bisectRes.isError).toBeFalsy();
      const bisectContent = bisectRes.content as Array<{ type: string; text?: string }>;
      const bisectData = JSON.parse(bisectContent[0]!.text!);
      expect(bisectData.status).toBe('culprit_found');
      expect(bisectData.culprit.hash).toBe(fixture.expectedCulprit);
      expect(bisectData.evidence.goodScreenshotPath).toBeTruthy();
      expect(progressEvents.length).toBeGreaterThanOrEqual(3);

      // 4. Test reset_bisect
      const resetRes = await client.callTool({
        name: 'reset_bisect',
        arguments: { repoPath: fixture.dir },
      });
      expect(resetRes.isError).toBeFalsy();
      const resetContent = resetRes.content as Array<{ type: string; text?: string }>;
      const resetData = JSON.parse(resetContent[0]!.text!);
      expect(resetData.restoredBranch).toBe('main');
    } finally {
      await client.close();
    }
  });
});
