# CLI Reference

## Commands

| Command | Description |
| --- | --- |
| `visect run [options]` | Run a visual or structural git bisect across commit history. |
| `visect inspect [options]` | Inspect an element on a live URL (visibility, bounding box, computed CSS, screenshot). |
| `visect reset [options]` | Recover a stuck or aborted bisect session (kills server PIDs, resets bisect, restores branch). |
| `visect mcp` | Start the local MCP server over `stdio`. |

---

## `visect run` Flags

### Required Flags

| Flag | Description |
| --- | --- |
| `--good <ref>` | Known good Git commit, tag, or branch. |
| `--bad <ref>` | Known bad Git commit, tag, or branch (e.g. `HEAD`). |
| `--url <url>` | Local URL served by `--dev-command` (e.g. `http://localhost:5173`). |
| `--selector <selector>` | CSS or Playwright selector for the target element. |
| `--dev-command <cmd>` | Shell command to start the local dev server. |

### Project & Lifecycle Flags

| Flag | Default | Description |
| --- | --- | --- |
| `--repo <path>` | `process.cwd()` | Path to the target Git repository. |
| `--cwd <dir>` | repo root | Subdirectory relative to repo root (for monorepos). |
| `--lockfile <path>` | auto-detect | Explicit lockfile path (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`). |
| `--install-command <cmd>` | inferred | Override the dependency install command. |
| `--setup-command <cmd>` | none | Command run after checkout/install and before starting the dev server. Non-zero exit skips commit (`125`). |
| `--env-file <path>` | none | Load environment variables from a `.env` file for setup and dev commands. |
| `--auto-port` | `false` | Pick a free ephemeral port, pass `PORT=<port>` to `--dev-command`, and rewrite `--url` port. |
| `--server-timeout <ms>` | `60000` | Max wait for HTTP 200 on `--url`. |
| `--install-timeout <ms>` | `180000` | Max duration for dependency installation. |
| `--setup-timeout <ms>` | `120000` | Max duration for `--setup-command`. |

### Evaluation & Determinism Flags

| Flag | Default | Description |
| --- | --- | --- |
| `--mode <visual\|structural>` | auto | Evaluation mode (`structural` if `--assert` is passed, otherwise `visual`). |
| `--assert <expression>` | none | Comma-separated structural assertions (see below). |
| `--threshold <ratio>` | `0.01` | Visual diff ratio threshold (`0` to `1`). |
| `--safety-factor <num>` | `3` | Multiplier applied to baseline `noiseFloor` to compute `effectiveThreshold`. |
| `--baseline-captures <n>` | `3` | Number of captures taken on `--good` to measure baseline noise floor. |
| `--retries <n>` | `1` | Retries on failure with majority vote. |
| `--mask <selector>` | `[]` | Repeatable selector to mask out dynamic regions during visual diff. |
| `--mock-route <spec>` | `[]` | Repeatable route mock: `<pattern>=<file\|json>` or `<pattern>=<status>:<file\|json>`. |
| `--har <path>` | none | Replay network traffic from a HAR file. |
| `--viewport <WxH>` | `1280x720` | Fixed browser viewport (`deviceScaleFactor: 1`, `en-US`, `UTC`). |
| `--wait-ms <ms>` | `100` | Extra settle delay after fonts and network idle. |
| `--wait-for <selector>` | none | Optional selector that must be visible before capture. |

### Output & Scripting Flags

| Flag | Default | Description |
| --- | --- | --- |
| `--output-dir <path>` | `.visect/runs/<timestamp>` | Directory for screenshots, logs, and HTML report. |
| `--no-html-report` | `false` | Skip generating `report.html`. |
| `--json` | `false` | Emit a single JSON object to `stdout`; all logs go to `stderr`. |
| `--include-images` | `false` | Include base64 PNG strings in `--json` output (paths only by default). |
| `--no-interactive` | `false` | Disable prompts and ANSI formatting. |
| `--verbose` | `false` | Enable verbose debug logs on `stderr`. |

---

## Structural Assertion Syntax (`--assert`)

Comma-separated rules (commas inside parentheses such as `rgb(255, 0, 0)` are preserved):

- **Visibility / DOM presence:** `visible`, `hidden` (or `!visible`), `exists`, `!exists`
- **Bounding box:** `boundingBox.x`, `boundingBox.y`, `boundingBox.width`, `boundingBox.height` with `==`, `!=`, `>=`, `<=`, `>`, `<`, `~=` (±1px tolerance)
- **Computed CSS:** `css.<property>` or `style.<property>` (camelCase or kebab-case) with `==`, `!=`, `~=` (substring), and numeric comparisons (`>=`, `<=`, `>`, `<`)
- **Text content:** `text==...`, `text!=...`, `text~=...`

Example:
```bash
--assert "visible,boundingBox.x>=0,boundingBox.width>=120,css.color==rgb(255, 255, 255)"
```

---

## Exit Codes

### Visect CLI Process Exit Codes

| Code | Meaning |
| --- | --- |
| `0` | `culprit_found` (single verified culprit commit) |
| `1` | Execution or runtime error (e.g. port busy, browser crash, abort) |
| `2` | Invalid arguments, dirty Git working tree, or active session conflict |
| `3` | `range_found` or `inconclusive` (no single verified culprit) |

### Internal `git bisect run` Step Codes

Internally, Visect's per-commit step runner adheres strictly to Git's `git bisect run` contract:
- `0` — good
- `1` — bad
- `125` — skip (install failed/timeout, setup failed/timeout, server failed/timeout, or unstable rendering)

---

## Environment Variables

- `PORT`: Automatically passed to `--dev-command` with the target URL's port (or allocated ephemeral port when `--auto-port` is used).
- `GIT_TERMINAL_PROMPT=0`: Automatically set for Git subprocesses so runs never hang on credential prompts.
- Custom project variables can be injected per run using `--env-file <path>`.
