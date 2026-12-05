# Visect

**Visual `git bisect` for UI regressions** — available as both a **CLI** for developers and a local **Model Context Protocol (MCP) server** for AI coding agents.

Visect automates hunting down the exact commit that broke a button alignment, hid an element, changed computed styles, or introduced a pixel regression across your Git history using headless Playwright Chromium.

```
┌─────────────────────────────────────────────────────────────────────────┐
│ $ npx visect run --good v1.2.0 --bad HEAD --url http://localhost:5173   │
│     --selector ".hero" --dev-command "npm run dev" --threshold 0.01     │
│                                                                         │
│ [visect] Pre-checking --good (baseline + noise floor: 0.0000) ... GOOD  │
│ [visect] Pre-checking --bad  (diff: 4.30% > 1.00%) .............. BAD   │
│ [visect] [step] a82c1f0 outcome=good diff=0.0000                        │
│ [visect] [step] 4f9d21e outcome=bad  diff=0.0430                        │
│ [visect] [step] 9c11ab3 outcome=good diff=0.0000                        │
│ [visect] Verifying candidate 4f9d21e and parent 9c11ab3 ......... OK    │
│                                                                         │
│ Visect Result: CULPRIT_FOUND (confidence: high)                         │
│ Culprit: 4f9d21e — refactor: update hero layout                         │
│ Report:  .visect/runs/2026-12-05T10-00/report.html                      │
└─────────────────────────────────────────────────────────────────────────┘
```

## Installation

Requires **Node.js 20+** and **Git**.

```bash
npm install -g visect
npx playwright install chromium
```

Or run directly with `npx`:

```bash
npx visect --help
```

## Quickstart

### 1. Structural Mode (Bounding Box, Visibility, Computed CSS)

Best when you know the layout or style invariant that broke (fast and immune to font rendering noise):

```bash
npx visect run \
  --good v1.2.0 --bad HEAD \
  --url http://localhost:5173 \
  --selector "#checkout-button" \
  --dev-command "npm run dev" \
  --assert "visible,boundingBox.x>=0,boundingBox.y<=120,css.display==flex"
```

### 2. Visual Diff Mode (`pixelmatch` + Determinism Engine)

Best when you want to detect any visual change against the `--good` commit baseline:

```bash
npx visect run \
  --good v1.2.0 --bad HEAD \
  --url http://localhost:5173 \
  --selector ".hero" \
  --dev-command "npm run dev" \
  --setup-command "npm run codegen" \
  --threshold 0.01 \
  --retries 2 \
  --mask ".timestamp"
```

### 3. Structured Agent Mode & MCP Server

```bash
# Strict JSON output on stdout (all logs on stderr)
npx visect run --good v1.2.0 --bad HEAD \
  --url http://localhost:5173 \
  --selector "#checkout-button" \
  --dev-command "npm run dev" \
  --assert "visible,boundingBox.x>=0" \
  --json --no-interactive

# Inspect an element on an already-running dev server
npx visect inspect --url http://localhost:5173 --selector "#checkout-button" --json

# Recover a stuck or hard-killed session
npx visect reset

# Start the local MCP stdio server
npx visect mcp
```

## Key Safety & Determinism Guarantees

- **Repository safety:** Requires a clean working tree (exit code `2` if dirty), persists session state in `.git/visect/state.json`, handles `SIGINT`/`SIGTERM`, and provides `visect reset` to recover even after a hard `SIGKILL`.
- **Reliable process cleanup:** Runs dev servers in dedicated process groups and terminates the entire process tree after every commit check.
- **Trustworthy three-outcome model:** Reports `culprit_found` (only after re-verifying the candidate and its parent), `range_found` (when skipped commits prevent narrowing to one commit), or `inconclusive` (on flaky/non-monotonic checks).
- **Determinism controls:** Disables CSS animations/transitions and carets, waits for `document.fonts.ready` and network idle, measures a baseline noise floor, performs double-capture stability checks, supports `--retries` majority voting, `--mask`, `--mock-route`, and `--har` replay.

## What Visect Can and Cannot Do

### Supported (v1.0)
- Single-package JS/TS web projects with a Node lockfile (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`) and a local dev server command.
- Frontend apps that render meaningfully without a live backend, or whose backend is mocked (`--mock-route` / `--har`) or prepared via `--setup-command`.

### Best Effort
- **Monorepos:** Supported via explicit `--cwd <package-dir>` and `--lockfile <path>` (no automatic workspace discovery).
- **Full-stack apps:** Apps requiring databases, auth, or external APIs are supported via `--setup-command` and `--env-file`; Visect does not provision services.

### Known Limitations
- **Non-monotonic regressions:** `git bisect` assumes a single good-to-bad transition. Visect verifies the candidate culprit and its parent to catch common non-monotonic cases and reports `inconclusive` instead of guessing.
- **Unbuildable old commits:** Commits that fail dependency install, setup, or server boot are automatically skipped (`125`) with recorded reasons, which may widen the answer to `range_found`.
- **Node version drift:** Visect uses the Node binary on `PATH`. It warns when `.nvmrc` or `engines.node` differs but does not switch Node versions automatically.
- **Single-machine baselines:** Visual baselines are captured fresh per run on the same machine, OS, font set, and pinned Playwright Chromium version.

## Documentation

- [CLI Reference](docs/cli-reference.md) — All flags, defaults, assertion syntax, and exit codes
- [AI Agent & MCP Integration](docs/agent-integration.md) — MCP configs for Claude Desktop, Cursor, Windsurf, prompts, and JSON schema
- [Determinism Guide](docs/determinism.md) — Stabilization, noise floor, retries, masks, and network mocking
- [Architecture](docs/architecture.md) — Engine lifecycle, process cleanup, crash recovery, and MCP adapter
- [Troubleshooting](docs/troubleshooting.md) — Port conflicts, Playwright install, monorepos, and OS notes


## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) for local setup instructions, testing commands, engineering guidelines, and the pull request process.

## License

Visect is licensed under the [MIT License](LICENSE).
