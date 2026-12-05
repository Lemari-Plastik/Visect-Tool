# Contributing to Visect

Thank you for considering contributing to **Visect**! Whether you are fixing a bug, improving visual determinism, expanding cross-OS support, or polishing documentation, your help is welcome.

## Prerequisites

- **Node.js 20+**
- **Git**
- **Playwright Chromium** (installed via `npx playwright install chromium`)

## Local Development Setup

```bash
# 1. Clone and install dependencies
git clone <your-fork-url>
cd visect
npm install

# 2. Install Playwright's bundled Chromium binary
npx playwright install chromium

# 3. Typecheck and build
npm run typecheck
npm run build
```

## Running Tests

```bash
# Run all unit and E2E tests
npm test

# Run unit tests only (fast, no browser)
npm run test:unit

# Run E2E fixture and MCP server tests (requires `npm run build` first)
npm run test:e2e
```

## Project Structure

- `src/cli.ts` — CLI entry point (`run`, `inspect`, `reset`, `mcp`, internal `__bisect-step`)
- `src/bisect/` — Core bisect orchestrator, step runner, and crash recovery (`reset.ts`)
- `src/eval/` — Structural assertion parser, `pixelmatch` visual diffing, noise floor, Playwright Chromium evaluator
- `src/git/` — `execa`-based Git wrapper and `.git/visect/state.json` persistence
- `src/process/` — Dev server lifecycle, port checks, cross-platform process-tree termination, lockfile hashing
- `src/report/` — Interactive HTML report and strict `--json` output formatting
- `src/mcp/` — Thin MCP stdio server adapter and Zod schemas
- `tests/unit/` — Unit tests
- `tests/e2e/` — End-to-end fixture repository and MCP stdio tests
- `docs/` — CLI, agent integration, determinism, architecture, and troubleshooting guides

## Engineering Guidelines

Please keep Visect's core invariants in mind when making changes:

1. **Repository safety first:** Never leave a target repository dirty, mid-bisect, or on a detached `HEAD`, including on error or `SIGINT`/`SIGTERM`.
2. **No orphaned processes:** Any spawned dev server or helper subprocess must be cleaned up via process-tree termination (`src/process/tree-kill.ts`), and tests should verify that ports are freed.
3. **Cross-OS compatibility:** Use `node:path` for paths and `execa` for subprocesses. Avoid hardcoded Unix-only shell commands (`rm`, `kill`, etc.).
4. **Strict stdout hygiene:** In `--json` and `visect mcp` modes, `stdout` is strictly reserved for JSON/MCP protocol messages. Route all diagnostic logs to `stderr`.
5. **Thin MCP adapter:** Keep MCP SDK protocol details confined to `src/mcp/` so engine logic stays decoupled.
6. **Trustworthy results over guesses:** Prefer downgrading to `range_found` or `inconclusive` rather than reporting an unverified culprit.

## Pull Request Process

1. Fork the repository and create a feature branch from `main` (e.g. `fix/windows-port-cleanup` or `feat/har-replay`).
2. Add or update unit and/or E2E tests covering your changes.
3. Update documentation in `README.md` or `docs/` if you add or change flags, exit codes, MCP schemas, or behavior.
4. Ensure all checks pass before opening a PR:
   ```bash
   npm run typecheck
   npm run build
   npm test
   ```
5. Open a pull request with a clear description of the problem, solution, and any edge cases tested.

## Reporting Bugs & Requesting Features

When opening an issue, please include:
- Visect version, Node.js version, Git version, and OS (`linux`, `darwin`, or `win32`)
- The exact command or MCP tool payload used (with any sensitive values redacted)
- Full `stderr` logs (ideally with `--verbose`) and the JSON output if available
- Minimal reproduction steps or fixture repo details

## License

By contributing to Visect, you agree that your contributions will be licensed under the [MIT License](LICENSE).
