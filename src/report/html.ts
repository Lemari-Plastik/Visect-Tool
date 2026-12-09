import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { BisectResult } from '../types.js';

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function readImageDataUri(filePath: string | null | undefined, repoRoot: string): string | null {
  if (!filePath) return null;
  const resolved = resolve(repoRoot, filePath);
  if (!existsSync(resolved)) return null;
  const b64 = readFileSync(resolved).toString('base64');
  return `data:image/png;base64,${b64}`;
}

export function generateHtmlReport(result: BisectResult, repoRoot: string, outputPath: string): string {
  const goodUri = readImageDataUri(result.evidence.goodScreenshotPath, repoRoot);
  const badUri = readImageDataUri(result.evidence.badScreenshotPath, repoRoot);
  const diffUri = readImageDataUri(result.evidence.diffImagePath, repoRoot);

  const statusColor =
    result.status === 'culprit_found'
      ? '#16a34a'
      : result.status === 'range_found'
        ? '#d97706'
        : '#dc2626';

  const confidenceColor =
    result.confidence === 'high'
      ? '#16a34a'
      : result.confidence === 'medium'
        ? '#d97706'
        : '#dc2626';

  const culpritSection = result.culprit
    ? `
    <section class="card">
      <h2>Culprit Commit</h2>
      <div class="kv-grid">
        <div><span class="label">Hash</span><code>${escapeHtml(result.culprit.hash)}</code></div>
        <div><span class="label">Author</span><span>${escapeHtml(result.culprit.author)}</span></div>
        <div><span class="label">Message</span><strong>${escapeHtml(result.culprit.message)}</strong></div>
      </div>
      <h3>Changed Files (${result.culprit.changedFiles.length})</h3>
      <ul class="file-list">
        ${result.culprit.changedFiles.map((f) => `<li><code>${escapeHtml(f)}</code></li>`).join('\n')}
      </ul>
    </section>`
    : result.range
      ? `
    <section class="card">
      <h2>Candidate Range (Skipped Commits Prevented Single Culprit)</h2>
      <p><strong>Last Good:</strong> <code>${escapeHtml(result.range.lastGood ?? 'unknown')}</code></p>
      <h3>First Bad Candidates (${result.range.firstBad.length})</h3>
      <ul class="file-list">
        ${result.range.firstBad.map((h) => `<li><code>${escapeHtml(h)}</code></li>`).join('\n')}
      </ul>
      <h3>Skipped Commits (${result.range.skipped.length})</h3>
      <ul class="file-list">
        ${result.range.skipped
          .map((s) => `<li><code>${escapeHtml(s.hash)}</code> — ${escapeHtml(s.reason)}</li>`)
          .join('\n')}
      </ul>
    </section>`
      : `
    <section class="card">
      <h2>Inconclusive Result</h2>
      <p>${escapeHtml(result.reason ?? 'Visect could not isolate a verified culprit commit.')}</p>
    </section>`;

  const screenshotsSection =
    goodUri || badUri || diffUri
      ? `
    <section class="card">
      <h2>Visual Evidence (Good vs. Bad)</h2>
      <div class="screenshots-grid">
        ${
          goodUri
            ? `<figure><figcaption>Good Baseline</figcaption><img src="${goodUri}" alt="Good screenshot" /></figure>`
            : ''
        }
        ${
          badUri
            ? `<figure><figcaption>Bad / Culprit</figcaption><img src="${badUri}" alt="Bad screenshot" /></figure>`
            : ''
        }
        ${
          diffUri
            ? `<figure><figcaption>Pixel Diff</figcaption><img src="${diffUri}" alt="Diff screenshot" /></figure>`
            : ''
        }
      </div>
      ${
        goodUri && badUri
          ? `
      <div class="overlay-box">
        <h3>Interactive Overlay Comparison</h3>
        <label>Good <input type="range" id="opacitySlider" min="0" max="100" value="50" /> Bad (<span id="opacityVal">50%</span>)</label>
        <div class="overlay-stage">
          <img src="${goodUri}" alt="Good base" class="overlay-base" />
          <img src="${badUri}" alt="Bad overlay" id="badOverlay" class="overlay-top" style="opacity: 0.5;" />
        </div>
      </div>`
          : ''
      }
    </section>`
      : '';

  const commitRows = (result.commitLog ?? [])
    .map(
      (rec) => `
      <tr>
        <td><code>${escapeHtml(rec.hash.slice(0, 10))}</code></td>
        <td>${escapeHtml(rec.phase)}</td>
        <td><span class="pill pill-${escapeHtml(rec.outcome)}">${escapeHtml(rec.outcome)}</span></td>
        <td>${rec.diffRatio !== undefined ? `${(rec.diffRatio * 100).toFixed(2)}%` : '—'}</td>
        <td>${rec.attempts} (${rec.retriesUsed} retries)</td>
        <td>${(rec.durationMs / 1000).toFixed(1)}s</td>
        <td>${escapeHtml(rec.skipReason ?? rec.reason ?? '')}</td>
      </tr>`,
    )
    .join('\n');

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Visect Report — ${escapeHtml(result.status)}</title>
  <style>
    :root { --bg: #0f172a; --card: #1e293b; --border: #334155; --text: #f1f5f9; --muted: #94a3b8; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); line-height: 1.5; padding: 24px; }
    .container { max-width: 1180px; margin: 0 auto; display: flex; flex-direction: column; gap: 20px; }
    header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; border-bottom: 1px solid var(--border); padding-bottom: 16px; }
    h1 { margin: 0; font-size: 1.6rem; }
    h2 { margin: 0 0 12px; font-size: 1.15rem; }
    h3 { margin: 16px 0 8px; font-size: 0.95rem; color: var(--muted); }
    .badges { display: flex; gap: 8px; flex-wrap: wrap; }
    .badge { padding: 4px 10px; border-radius: 999px; font-size: 0.85rem; font-weight: 600; color: #fff; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 18px; }
    .kv-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
    .label { display: block; font-size: 0.78rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
    code { background: #0b1220; padding: 2px 6px; border-radius: 4px; font-size: 0.88em; }
    .file-list { margin: 0; padding-left: 20px; }
    .screenshots-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 14px; }
    figure { margin: 0; background: #0b1220; border: 1px solid var(--border); border-radius: 8px; padding: 10px; }
    figcaption { font-size: 0.85rem; color: var(--muted); margin-bottom: 8px; }
    figure img { max-width: 100%; height: auto; display: block; border: 1px solid #475569; background: #fff; }
    .overlay-box { margin-top: 18px; padding-top: 14px; border-top: 1px solid var(--border); }
    .overlay-stage { position: relative; display: inline-block; margin-top: 10px; border: 1px solid #475569; background: #fff; }
    .overlay-base { display: block; max-width: 100%; }
    .overlay-top { position: absolute; inset: 0; max-width: 100%; pointer-events: none; }
    table { width: 100%; border-collapse: collapse; font-size: 0.88rem; }
    th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }
    th { color: var(--muted); font-weight: 600; }
    .pill { padding: 2px 8px; border-radius: 999px; font-size: 0.78rem; font-weight: 600; text-transform: uppercase; }
    .pill-good { background: #14532d; color: #bbf7d0; }
    .pill-bad { background: #7f1d1d; color: #fecaca; }
    .pill-skip { background: #78350f; color: #fde68a; }
    footer { color: var(--muted); font-size: 0.82rem; text-align: center; padding-top: 8px; }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div>
        <h1>Visect Regression Report</h1>
        <div style="color: var(--muted); font-size: 0.9rem;">Mode: <code>${escapeHtml(result.evidence.mode)}</code> • Duration: ${(result.stats.durationMs / 1000).toFixed(1)}s</div>
      </div>
      <div class="badges">
        <span class="badge" style="background: ${statusColor};">Status: ${escapeHtml(result.status)}</span>
        <span class="badge" style="background: ${confidenceColor};">Confidence: ${escapeHtml(result.confidence)}</span>
      </div>
    </header>

    ${culpritSection}
    ${screenshotsSection}

    <section class="card">
      <h2>Determinism &amp; Run Stats</h2>
      <div class="kv-grid">
        <div><span class="label">Commits Tested</span><strong>${result.stats.commitsTested}</strong></div>
        <div><span class="label">Commits Skipped</span><strong>${result.stats.commitsSkipped}</strong></div>
        <div><span class="label">Retries Used</span><strong>${result.stats.retriesUsed}</strong></div>
        ${
          result.evidence.diffRatio !== undefined
            ? `<div><span class="label">Diff Ratio</span><strong>${(result.evidence.diffRatio * 100).toFixed(3)}%</strong></div>`
            : ''
        }
        ${
          result.evidence.effectiveThreshold !== undefined
            ? `<div><span class="label">Effective Threshold</span><strong>${(result.evidence.effectiveThreshold * 100).toFixed(3)}%</strong></div>`
            : ''
        }
        ${
          result.evidence.noiseFloor !== undefined
            ? `<div><span class="label">Noise Floor</span><strong>${(result.evidence.noiseFloor * 100).toFixed(3)}%</strong></div>`
            : ''
        }
        <div><span class="label">Environment</span><code>Playwright ${escapeHtml(result.environment.playwright)} / Node ${escapeHtml(result.environment.node)} / ${escapeHtml(result.environment.os)}</code></div>
      </div>
    </section>

    <section class="card">
      <h2>Per-Commit Evaluation Log</h2>
      <table>
        <thead>
          <tr>
            <th>Commit</th>
            <th>Phase</th>
            <th>Outcome</th>
            <th>Diff</th>
            <th>Attempts</th>
            <th>Time</th>
            <th>Details</th>
          </tr>
        </thead>
        <tbody>
          ${commitRows || '<tr><td colspan="7">No commits evaluated.</td></tr>'}
        </tbody>
      </table>
    </section>

    <footer>Generated by Visect • Local single-machine evaluation report</footer>
  </div>
  <script>
    const slider = document.getElementById('opacitySlider');
    const overlay = document.getElementById('badOverlay');
    const val = document.getElementById('opacityVal');
    if (slider && overlay && val) {
      slider.addEventListener('input', () => {
        overlay.style.opacity = String(Number(slider.value) / 100);
        val.textContent = slider.value + '%';
      });
    }
  </script>
</body>
</html>
`;

  writeFileSync(outputPath, html, 'utf8');
  return outputPath;
}
