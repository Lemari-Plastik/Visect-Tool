# Architecture

Visect shares one core TypeScript engine across two thin interfaces: the CLI (`visect`) and the local MCP stdio server (`visect mcp`).

## High-Level Flow

```mermaid
flowchart TD
    User["Developer (CLI) or AI Agent (MCP stdio)"] --> Entry["CLI (src/cli.ts) / MCP Adapter (src/mcp/server.ts)"]
    Entry --> Engine["Bisect Orchestrator (src/bisect/engine.ts)"]

    Engine --> GitCheck["Clean Tree & Ref Validation (src/git/git.ts)"]
    Engine --> State["Persist State (.git/visect/state.json)"]
    Engine --> Precheck["Sanity Pre-Checks (--good baseline + --bad)"]
    Precheck --> GitBisect["git bisect start & git bisect run"]

    GitBisect --> Step["Internal Step Runner (__bisect-step)"]
    Step --> Deps["Lockfile Hash & Dependency Sync (src/process/deps.ts)"]
    Step --> Setup["Optional --setup-command"]
    Step --> Server["Dev Server Lifecycle & Process Group (src/process/server.ts)"]
    Step --> Eval["Playwright Chromium Evaluator (src/eval/*)"]
    Eval --> StepExit["Exit 0 (good) / 1 (bad) / 125 (skip)"]
    StepExit --> GitBisect

    GitBisect --> Verify["FR-07 Verification (C^1 = good, C = bad)"]
    Verify --> Report["HTML Report + JSON Evidence (src/report/*)"]
    Report --> Cleanup["Finally: Tree-Kill, git bisect reset, Restore Branch"]
```

## Core Subsystems

### 1. Git & State Management (`src/git/`)
- Uses `execa` with `GIT_TERMINAL_PROMPT=0` so Git operations never hang waiting for interactive input.
- Verifies a clean working tree (ignoring untracked `.visect/` output artifacts) before mutating HEAD.
- Persists `.git/visect/state.json` (resolved via `git rev-parse --git-dir`, supporting standard repos and worktrees) containing the original branch/HEAD, active server PID/port, lockfile hash cache, baseline path, noise floor, and effective threshold.

### 2. Process & Dependency Lifecycle (`src/process/`)
- **Dependency Sync (`deps.ts`):** Detects `pnpm-lock.yaml`, `package-lock.json`, `yarn.lock` (or `--lockfile`), computes SHA-256 hashes, and reinstalls only when the lockfile changes or `node_modules` is missing.
- **Dev Server (`server.ts`):** Checks port availability upfront (or allocates an ephemeral port with `--auto-port` and sets `PORT`). Spawns the dev command in its own process group (`detached: true` on POSIX), records the PID in `.git/visect/state.json`, polls for HTTP 200 while monitoring for early process crashes, and terminates the full process tree on completion.
- **Cross-OS Tree Kill (`tree-kill.ts`):** Uses POSIX negative PGID signals (`SIGTERM` -> `SIGKILL`) + `tree-kill`, and `taskkill /T /F` semantics on Windows, followed by port-freed verification (`port.ts`).

### 3. Evaluation & Determinism (`src/eval/`)
- **Structural Mode (`assertions.ts`):** Parses comma-separated expressions (`visible`, `boundingBox.*`, `css.*`, `text`) while preserving commas inside CSS functions like `rgb(255, 0, 0)`.
- **Visual Mode (`visual.ts`):** Decodes PNGs with `pngjs`, pads differing dimensions onto a shared canvas with contrasting out-of-bounds sentinels so element resizes always trigger diffs, and compares via `pixelmatch`.
- **Browser Engine (`browser.ts`):** Uses Playwright's pinned Chromium build with deterministic viewport/locale/timezone, injected animation-disabling CSS, font readiness, masks, `--mock-route`, and `--har`.

### 4. Crash Recovery (`src/bisect/reset.ts`)
- Both `visect reset` and MCP `reset_bisect` read `.git/visect/state.json`, kill any surviving server process tree, run `git bisect reset`, restore the original branch/HEAD, and remove the state file — even after a hard `SIGKILL` of a previous run.

### 5. Thin MCP Adapter (`src/mcp/`)
- Built on `@modelcontextprotocol/sdk` over `stdio` with Zod schemas in `src/mcp/schemas.ts`.
- Keeps MCP protocol concerns completely isolated from engine logic so SDK updates never require touching the bisect engine.
