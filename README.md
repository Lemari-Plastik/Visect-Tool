<div align="center">

# Visect

### Visual `git bisect` for UI regressions

**Find the exact commit that broke your UI, automatically.**
Available as a **CLI** for developers and a local **MCP server** for AI coding agents.

<br>

![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)
![Playwright](https://img.shields.io/badge/Playwright-Chromium-2EAD33?style=for-the-badge&logo=playwright&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-Server-7C3AED?style=for-the-badge)
![Git](https://img.shields.io/badge/Git-Bisect-F05032?style=for-the-badge&logo=git&logoColor=white)
![License](https://img.shields.io/badge/License-MIT-blue?style=for-the-badge)

<br>

[Quickstart](#quickstart) · [Guarantees](#safety--determinism-guarantees) · [Docs](#documentation) · [Contributing](#contributing)

</div>

---

## What is Visect?

Visect automates hunting down the exact commit that **broke a button alignment**, **hid an element**, **changed computed styles**, or **introduced a pixel regression** across your Git history, using headless Playwright Chromium.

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

### How it works

```mermaid
flowchart LR
    A([Good commit]) --> B[Check out commit]
    B --> C[Install deps and<br/>start dev server]
    C --> D[Capture with<br/>Playwright]
    D --> E{Regression?}
    E -- yes --> F[Mark bad]
    E -- no --> G[Mark good]
    E -- build fails --> H[Skip 125]
    F --> I[Narrow range]
    G --> I
    H --> I
    I --> J{One commit left?}
    J -- no --> B
    J -- yes --> K[Verify candidate<br/>and its parent]
    K --> L([Culprit found])

    style A fill:#22c55e,stroke:#15803d,color:#fff
    style F fill:#ef4444,stroke:#b91c1c,color:#fff
    style G fill:#22c55e,stroke:#15803d,color:#fff
    style H fill:#9ca3af,stroke:#4b5563,color:#fff
    style K fill:#3b82f6,stroke:#1d4ed8,color:#fff
    style L fill:#8b5cf6,stroke:#6d28d9,color:#fff
```

---

## Installation

> [!NOTE]
> Requires **Node.js 20+** and **Git**.

```bash
npm install -g visect
npx playwright install chromium
```

Or run it directly with `npx`:

```bash
npx visect --help
```

---

## Quickstart

Pick the mode that fits your problem:

| Mode | Best for | Speed |
|------|----------|:-----:|
| **Structural** | You know the layout or style invariant that broke | Very fast |
| **Visual Diff** | You want to catch *any* visual change vs. the baseline | Fast |
| **Agent / MCP** | AI agents and scripts that need structured output | Fast |

### 1. Structural Mode

*Bounding box, visibility, computed CSS.* Fast and immune to font rendering noise.

```bash
npx visect run \
  --good v1.2.0 --bad HEAD \
  --url http://localhost:5173 \
  --selector "#checkout-button" \
  --dev-command "npm run dev" \
  --assert "visible,boundingBox.x>=0,boundingBox.y<=120,css.display==flex"
```

### 2. Visual Diff Mode

*`pixelmatch` + determinism engine.* Detects any visual change against the `--good` commit baseline.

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

---

## Safety & Determinism Guarantees

<table>
<tr>
<td width="50%" valign="top">

### Repository safety
- Requires a **clean working tree** (exit code `2` if dirty)
- Persists session state in `.git/visect/state.json`
- Handles `SIGINT` / `SIGTERM`
- `visect reset` recovers even after a hard `SIGKILL`

### Reliable process cleanup
- Dev servers run in **dedicated process groups**
- The entire process tree is terminated after every commit check

</td>
<td width="50%" valign="top">

### Determinism controls
- Disables CSS animations, transitions and carets
- Waits for `document.fonts.ready` and network idle
- Measures a **baseline noise floor**
- Double-capture stability checks
- `--retries` majority voting
- `--mask`, `--mock-route` and `--har` replay

</td>
</tr>
</table>

### Trustworthy three-outcome model

| Outcome | Meaning |
|---------|---------|
| **`culprit_found`** | A single commit, reported **only after** re-verifying the candidate and its parent |
| **`range_found`** | Skipped commits prevented narrowing to one commit, so you get a range |
| **`inconclusive`** | Flaky or non-monotonic checks, so Visect refuses to guess |

---

## What Visect Can and Cannot Do

### Supported (v1.0)

- Single-package **JS/TS web projects** with a Node lockfile (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`) and a local dev server command
- Frontend apps that render meaningfully **without a live backend**, or whose backend is mocked (`--mock-route` / `--har`) or prepared via `--setup-command`

### Best Effort

| Scenario | How it works |
|----------|--------------|
| **Monorepos** | Explicit `--cwd <package-dir>` and `--lockfile <path>` (no automatic workspace discovery) |
| **Full-stack apps** | Databases, auth or external APIs via `--setup-command` and `--env-file`. Visect does **not** provision services |

### Known Limitations

<details>
<summary><b>Non-monotonic regressions</b></summary>

<br>

`git bisect` assumes a single good-to-bad transition. Visect verifies the candidate culprit and its parent to catch common non-monotonic cases and reports `inconclusive` instead of guessing.

</details>

<details>
<summary><b>Unbuildable old commits</b></summary>

<br>

Commits that fail dependency install, setup, or server boot are automatically skipped (`125`) with recorded reasons, which may widen the answer to `range_found`.

</details>

<details>
<summary><b>Node version drift</b></summary>

<br>

Visect uses the Node binary on `PATH`. It warns when `.nvmrc` or `engines.node` differs but does not switch Node versions automatically.

</details>

<details>
<summary><b>Single-machine baselines</b></summary>

<br>

Visual baselines are captured fresh per run on the same machine, OS, font set, and pinned Playwright Chromium version.

</details>

---

## Documentation

| Guide | What's inside |
|-------|---------------|
| [CLI Reference](docs/cli-reference.md) | All flags, defaults, assertion syntax, and exit codes |
| [AI Agent & MCP Integration](docs/agent-integration.md) | MCP configs for Claude Desktop, Cursor, Windsurf, prompts, and JSON schema |
| [Determinism Guide](docs/determinism.md) | Stabilization, noise floor, retries, masks, and network mocking |
| [Architecture](docs/architecture.md) | Engine lifecycle, process cleanup, crash recovery, and MCP adapter |
| [Troubleshooting](docs/troubleshooting.md) | Port conflicts, Playwright install, monorepos, and OS notes |

---

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) for local setup instructions, testing commands, engineering guidelines, and the pull request process.

## License

Visect is licensed under the [MIT License](LICENSE).

<div align="center">
<br>

**Made for developers (and their AI agents) who are tired of guessing which commit broke the UI.**

</div>
