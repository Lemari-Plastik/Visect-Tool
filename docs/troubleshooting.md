# Troubleshooting

## Port Conflicts (`Port XXXX is already in use`)

Visect checks whether the target URL's port is already listening before starting `--dev-command` so it never evaluates the wrong server.

**Fixes:**
- Stop any existing dev server running on that port, **or**
- Pass `--auto-port` if your dev server respects the `PORT` environment variable (e.g. `vite --port $PORT`, Next.js, Express, Node HTTP servers):
  ```bash
  npx visect run ... --url http://localhost:5173 --auto-port
  ```

## Playwright Browser Not Installed

If Playwright reports missing Chromium binaries:

```bash
npx playwright install chromium
```

On minimal Linux containers / CI runners, you may also need system libraries:

```bash
npx playwright install --with-deps chromium
```

## Dirty Working Tree (Exit Code `2`)

Visect refuses to start if `git status --porcelain` reports uncommitted changes (untracked `.visect/` run outputs are ignored).

**Fix:** Run `git stash` or commit your local edits, then re-run Visect.

## Stuck or Crashed Session

If a run was terminated with `kill -9`, power loss, or a terminal crash, run:

```bash
npx visect reset
```

This kills any dev server PID recorded in `.git/visect/state.json`, runs `git bisect reset`, and checks out your original branch.

## Unbuildable Old Commits (`range_found`, Exit Code `3`)

If historical commits fail `npm ci`, `--setup-command`, or dev server startup, Visect skips them (`125`) and records the skip reason (`install_failed`, `setup_failed`, `server_timeout`, etc.).

**Tips:**
- Use `--setup-command` to run codegen, migrations, or build steps needed at older commits.
- Use `--env-file .env.local` if older commits require environment variables.
- Override `--install-command "npm install"` if older lockfiles are incompatible with `npm ci`.
- Narrow `--good` to a more recent known-good commit if a major toolchain upgrade sits in the middle.

## Monorepos

Pass `--cwd` (package directory relative to repo root) and `--lockfile` (path to the workspace lockfile):

```bash
npx visect run \
  --cwd packages/web \
  --lockfile pnpm-lock.yaml \
  ...
```

## Node Version Drift Warnings

If Visect warns that `.nvmrc` or `package.json` `engines.node` differs from your active Node version, switch Node with `nvm use` / `fnm use` before invoking Visect.

## Windows & PowerShell Notes

- Visect uses `taskkill /T /F` semantics via `tree-kill` to clean up dev server trees on Windows.
- When passing JSON in `--mock-route` from PowerShell, wrap arguments in single quotes so PowerShell does not strip inner double quotes:
  ```powershell
  npx visect run ... --mock-route '**/api/data={"ok":true}'
  ```
- If `Ctrl+C` leaves a background process in an older Windows console host, run `npx visect reset` to kill the recorded PID and restore the branch.
- Ensure Git for Windows is installed and `git` is available on `PATH`.
