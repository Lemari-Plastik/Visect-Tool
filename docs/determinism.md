# Determinism and Flakiness Guide

Flaky visual checks are the #1 risk in automated visual bisecting. Visect applies an 8-part determinism strategy (`DET-01` through `DET-08`) to keep false culprits at zero.

## 1. Stabilized Browser Environment (`DET-01`)

Every evaluation launches Playwright's bundled Chromium (`DET-07`) with:
- Fixed viewport (default `1280x720`, configurable via `--viewport`)
- `deviceScaleFactor: 1`
- `locale: 'en-US'` and `timezoneId: 'UTC'`
- `reducedMotion: 'reduce'`
- Injected CSS disabling all animations, transitions, smooth scrolling, and text carets
- Wait for `domcontentloaded`, best-effort `networkidle`, `document.fonts.ready`, optional `--wait-for`, and `--wait-ms`

## 2. Baseline Noise Floor (`DET-03`)

At the start of a visual run on the `--good` commit, Visect captures the target element multiple times (`--baseline-captures`, default `3`) and computes the maximum pairwise pixel diff ratio (`noiseFloor`).

```
effectiveThreshold = max(--threshold, noiseFloor * --safety-factor)
```

- Default `--threshold`: `0.01` (1%)
- Default `--safety-factor`: `3.0`
- Both `noiseFloor` and `effectiveThreshold` are reported in JSON and HTML outputs.

## 3. Double-Capture Stability Check (`DET-02`)

Before trusting a visual diff on any tested commit, Visect captures the element **twice** in succession and compares capture 1 vs. capture 2. If the self-diff exceeds the stability limit, Visect retries with an extended settle delay. If the element remains unstable (e.g., an unmasked animation or ticker), the attempt is marked `unstable` rather than producing a false `bad` vote.

## 4. Retries and Majority Vote (`DET-04`)

Use `--retries N` (default `1`):
- If attempt 1 evaluates `good`, Visect moves on immediately (fast path).
- If attempt 1 evaluates `bad` or `unstable`, Visect re-evaluates and uses majority vote (running a tie-breaker if good and bad tie).
- Any disagreement across attempts is recorded and lowers the reported `confidence`.

## 5. Masking & Network Mocking (`DET-05`)

### Masking Dynamic DOM Regions

Mask clocks, avatars, ads, or live counters so they paint as solid blocks before diffing:

```bash
npx visect run ... --mask ".timestamp" --mask "[data-testid='live-badge']"
```

### Mocking API Responses

Use `--mock-route` to serve deterministic JSON or fixture files:

```bash
npx visect run ... \
  --mock-route "**/api/user=./mocks/user.json" \
  --mock-route "**/api/status=200:{\"ok\":true}"
```

Or replay a recorded Playwright HAR archive:

```bash
npx visect run ... --har ./mocks/session.har
```

## 6. Single-Machine Rule (`DET-06`)

Baselines are always captured fresh on `--good` within the same run on the same machine, OS, font set, and Chromium build. Visect never compares screenshots across different machines or operating systems.

## 7. Verification & Confidence Scoring (`FR-07`, `DET-08`)

After Git bisect selects a candidate commit `C`, Visect checks out `C^1` (parent) and `C` again:
- `C^1` must evaluate `good`, and `C` must evaluate `bad`.
- If verification fails, Visect downgrades the result to `inconclusive` (exit code `3`).
- `confidence` (`high`, `medium`, `low`) reflects verification status, retry agreement, skip count, and signal-to-noise ratio (`diffRatio` vs `noiseFloor`).
