# AI Agent & MCP Integration

Visect is designed to be AI-agent native via two surfaces:

1. A local **Model Context Protocol (MCP)** server over `stdio` (`visect mcp`).
2. A strict **`--json --no-interactive`** CLI mode.

## MCP Server Configuration

### Claude Desktop

Add to your `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "visect": {
      "command": "npx",
      "args": ["-y", "visect", "mcp"]
    }
  }
}
```

### Cursor

Add to `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "visect": {
      "command": "npx",
      "args": ["-y", "visect", "mcp"]
    }
  }
}
```

### Windsurf

Add to `~/.codeium/windsurf/mcp_config.json`:

```json
{
  "mcpServers": {
    "visect": {
      "command": "npx",
      "args": ["-y", "visect", "mcp"]
    }
  }
}
```

## Available MCP Tools

| Tool | Purpose | Key Inputs |
| --- | --- | --- |
| `inspect_element` | Inspect visibility, bounding box, computed CSS, and capture a screenshot on a live URL before bisecting. | `url`, `selector`, `viewport?`, `mask?`, `mockRoutes?`, `harPath?`, `includeImage?` |
| `run_visual_bisect` | Run a full visual or structural git bisect with sanity pre-checks, retries, and culprit verification. | `repoPath`, `goodCommit`, `badCommit`, `url`, `selector`, `devCommand`, `setupCommand?`, `assertion?`, `retries?`, `includeImages?`, `timeoutMs?` |
| `reset_bisect` | Recover a stuck or aborted bisect session (kills server PIDs, runs `git bisect reset`, restores original branch). | `repoPath` |

### Progress Notifications, Cancellation & Timeouts

- **Progress:** When the MCP client includes a `progressToken`, `run_visual_bisect` emits `notifications/progress` events at each phase (`init`, `precheck_good`, `precheck_bad`, each `bisect` commit, `verify`, `cleanup`, `done`).
- **Cancellation:** Cancelling an in-flight MCP tool call aborts the bisect immediately, kills any running dev server process tree, runs `git bisect reset`, and restores the original branch.
- **Timeout:** Default overall timeout is `900000` ms (15 minutes), configurable via `timeoutMs`.
- **Token efficiency:** Screenshots are returned as **file paths** by default. Set `includeImages: true` only when the agent wants inline base64 PNG image blocks.

## Example Agent Prompts

**Prompt 1 — Structural Regression Hunt**
> The checkout button at `http://localhost:5173` shifted off-screen sometime since `v1.2.0`. First call `inspect_element` on `#checkout-button` to see its current bounding box, then call `run_visual_bisect` with a structural assertion to find the culprit commit and explain what changed.

**Prompt 2 — Visual Diff Regression Hunt**
> Our `.hero` banner looks broken compared to commit `a1b2c3d`. Run `run_visual_bisect` in visual mode masking `.timestamp` with `retries: 2`, and summarize the culprit commit and changed files.

**Prompt 3 — Recovery**
> A previous bisect run was interrupted. Call `reset_bisect` on `/path/to/repo` to restore the branch and ensure no dev servers remain running.

## `--json` Output Schema Reference

When running `visect run ... --json --no-interactive`, Visect writes **one valid JSON object to `stdout`** and routes all logs to `stderr`.

### Outcome: `culprit_found` (Exit Code `0`)

```json
{
  "status": "culprit_found",
  "confidence": "high",
  "culprit": {
    "hash": "a1b2c3d4e5f6...",
    "shortHash": "a1b2c3d",
    "author": "Jane Doe",
    "date": "2026-12-05T09:30:00Z",
    "message": "refactor: update button layout",
    "changedFiles": ["src/components/Button.tsx", "src/styles/button.css"]
  },
  "range": null,
  "evidence": {
    "mode": "visual",
    "diffRatio": 0.043,
    "effectiveThreshold": 0.012,
    "noiseFloor": 0.002,
    "goodScreenshotPath": ".visect/runs/2026-12-05T10-00-00-abcd/good.png",
    "badScreenshotPath": ".visect/runs/2026-12-05T10-00-00-abcd/bad.png",
    "diffImagePath": ".visect/runs/2026-12-05T10-00-00-abcd/diff.png",
    "reportHtmlPath": ".visect/runs/2026-12-05T10-00-00-abcd/report.html"
  },
  "stats": {
    "commitsTested": 7,
    "commitsSkipped": 1,
    "retriesUsed": 2,
    "durationMs": 94210
  },
  "environment": {
    "playwright": "1.51.1",
    "chromium": "134.0.6998.35",
    "node": "v20.18.0",
    "os": "linux"
  }
}
```

### Outcome: `range_found` (Exit Code `3`)

When unbuildable or unstable skipped commits prevent narrowing to a single commit:

```json
{
  "status": "range_found",
  "confidence": "low",
  "reason": "Skipped commits prevented isolating a single culprit. 2 candidate commit(s) remain.",
  "culprit": null,
  "range": {
    "firstBad": ["c3d4e5f...", "d4e5f6a..."],
    "lastGood": "b2c3d4e...",
    "skipped": [
      { "hash": "c3d4e5f...", "reason": "install_failed" }
    ]
  },
  "evidence": { "...": "..." },
  "stats": { "...": "..." },
  "environment": { "...": "..." }
}
```

### Outcome: `inconclusive` (Exit Code `3`)

Returned when `--good` fails its pre-check, `--bad` passes its pre-check, or candidate verification fails (`culprit` is `null`, `range` is `null`, and `reason` describes why).
