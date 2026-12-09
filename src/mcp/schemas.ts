import { z } from 'zod';

export const ViewportSchema = z.object({
  width: z.number().int().min(100).max(7680),
  height: z.number().int().min(100).max(4320),
});

export const MockRouteSchema = z.object({
  pattern: z.string().min(1),
  body: z.string().optional(),
  filePath: z.string().optional(),
  status: z.number().int().min(100).max(599).optional(),
  contentType: z.string().optional(),
});

export const AssertionSchema = z.union([
  z.object({
    mode: z.literal('structural'),
    expression: z.string().min(1).describe('Comma-separated structural assertions, e.g. "visible,boundingBox.x>=0"'),
  }),
  z.object({
    mode: z.literal('visual'),
    threshold: z.number().min(0).max(1).optional(),
    safetyFactor: z.number().positive().optional(),
    baselineCaptures: z.number().int().min(2).max(10).optional(),
    mask: z.array(z.string().min(1)).optional(),
    mockRoutes: z.array(MockRouteSchema).optional(),
    harPath: z.string().min(1).optional(),
  }),
  z.string().min(1).describe('Shorthand: "visual" or a structural assertion string such as "visible,boundingBox.x>=0"'),
]);

export const RunVisualBisectInputShape = {
  repoPath: z.string().min(1).describe('Absolute or relative path to the target Git repository.'),
  goodCommit: z.string().min(1).describe('Known good Git commit, tag, or branch.'),
  badCommit: z.string().min(1).describe('Known bad Git commit, tag, or branch (e.g. HEAD).'),
  url: z.string().url().describe('Local URL served by devCommand (e.g. http://localhost:5173).'),
  selector: z.string().min(1).describe('CSS or Playwright selector for the target UI element.'),
  devCommand: z.string().min(1).describe('Shell command to start the local dev server.'),
  setupCommand: z.string().min(1).optional().describe('Optional setup command run per commit before starting the dev server.'),
  assertion: AssertionSchema.optional().describe('Assertion specification: structural expression or visual diff configuration (defaults to visual mode).'),
  retries: z.number().int().min(0).max(5).optional().describe('Retries on failure with majority vote (default: 1).'),
  cwd: z.string().min(1).optional().describe('Package subdirectory relative to repoPath (for monorepos).'),
  lockfile: z.string().min(1).optional().describe('Explicit lockfile path relative to cwd or repoPath.'),
  installCommand: z.string().min(1).optional().describe('Override dependency install command.'),
  envFile: z.string().min(1).optional().describe('Path to a .env file loaded for setup and dev commands.'),
  viewport: ViewportSchema.optional().describe('Fixed viewport dimensions (default: 1280x720).'),
  mask: z.array(z.string().min(1)).optional().describe('Selectors to mask out during visual comparison.'),
  mockRoutes: z.array(MockRouteSchema).optional().describe('Network routes to mock for deterministic rendering.'),
  harPath: z.string().min(1).optional().describe('Path to a HAR file for network replay.'),
  serverTimeoutMs: z.number().int().min(1000).max(300_000).optional().describe('Dev server startup timeout in ms (default: 60000).'),
  installTimeoutMs: z.number().int().min(1000).max(600_000).optional().describe('Dependency install timeout in ms (default: 180000).'),
  setupTimeoutMs: z.number().int().min(1000).max(600_000).optional().describe('Setup command timeout in ms (default: 120000).'),
  waitMs: z.number().int().min(0).max(30_000).optional().describe('Extra settle delay after fonts/network idle in ms (default: 100).'),
  waitForSelector: z.string().min(1).optional().describe('Optional selector to wait for before capturing.'),
  autoPort: z.boolean().optional().describe('Allocate a free ephemeral port via PORT env var instead of using the URL port directly.'),
  includeImages: z.boolean().optional().describe('Include base64 PNG image blocks in addition to file paths (default: false).'),
  timeoutMs: z.number().int().min(5000).max(3_600_000).optional().describe('Overall bisect tool call timeout in ms (default: 900000).'),
};

export const RunVisualBisectInputSchema = z.object(RunVisualBisectInputShape);
export type RunVisualBisectInput = z.infer<typeof RunVisualBisectInputSchema>;

export const InspectElementInputShape = {
  url: z.string().url().describe('Live URL to inspect.'),
  selector: z.string().min(1).describe('CSS or Playwright selector for the element to inspect.'),
  viewport: ViewportSchema.optional().describe('Fixed viewport dimensions (default: 1280x720).'),
  mask: z.array(z.string().min(1)).optional().describe('Optional selectors to mask in the screenshot.'),
  mockRoutes: z.array(MockRouteSchema).optional().describe('Optional mocked network routes.'),
  harPath: z.string().min(1).optional().describe('Optional HAR file for network replay.'),
  waitMs: z.number().int().min(0).max(30_000).optional().describe('Extra settle delay in ms (default: 100).'),
  waitForSelector: z.string().min(1).optional().describe('Optional selector to wait for before inspecting.'),
  outputDir: z.string().min(1).optional().describe('Directory where the element screenshot PNG is saved.'),
  includeImage: z.boolean().optional().describe('Include base64 PNG image block in response (default: false).'),
};

export const InspectElementInputSchema = z.object(InspectElementInputShape);
export type InspectElementInput = z.infer<typeof InspectElementInputSchema>;

export const ResetBisectInputShape = {
  repoPath: z.string().min(1).describe('Path to the Git repository to recover.'),
};

export const ResetBisectInputSchema = z.object(ResetBisectInputShape);
export type ResetBisectInput = z.infer<typeof ResetBisectInputSchema>;
