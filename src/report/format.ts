import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { BisectResult } from '../types.js';

function readBase64IfExists(filePath: string | null | undefined, repoRoot: string): string | undefined {
  if (!filePath) return undefined;
  const resolved = resolve(repoRoot, filePath);
  if (!existsSync(resolved)) return undefined;
  return readFileSync(resolved).toString('base64');
}

/**
 * Produce the Section 8.2 JSON output shape.
 * By default returns file paths only; base64 image payloads are included only
 * when `includeImages` is explicitly true.
 */
export function buildJsonOutput(
  result: BisectResult,
  options: { includeImages?: boolean; repoRoot: string },
): BisectResult {
  const evidence = { ...result.evidence };

  if (options.includeImages) {
    const goodB64 = readBase64IfExists(evidence.goodScreenshotPath, options.repoRoot);
    const badB64 = readBase64IfExists(evidence.badScreenshotPath, options.repoRoot);
    const diffB64 = readBase64IfExists(evidence.diffImagePath, options.repoRoot);
    if (goodB64) evidence.goodScreenshotBase64 = goodB64;
    if (badB64) evidence.badScreenshotBase64 = badB64;
    if (diffB64) evidence.diffImageBase64 = diffB64;
  } else {
    delete evidence.goodScreenshotBase64;
    delete evidence.badScreenshotBase64;
    delete evidence.diffImageBase64;
  }

  return {
    ...result,
    evidence,
  };
}

export function formatHumanResult(result: BisectResult): string {
  const lines: string[] = [];

  lines.push('');
  lines.push(`Visect Result: ${result.status.toUpperCase()} (confidence: ${result.confidence})`);
  lines.push('='.repeat(60));

  if (result.status === 'culprit_found' && result.culprit) {
    lines.push(`Culprit:  ${result.culprit.hash}`);
    lines.push(`Author:   ${result.culprit.author}`);
    lines.push(`Message:  ${result.culprit.message}`);
    if (result.culprit.changedFiles.length > 0) {
      lines.push(`Files:    ${result.culprit.changedFiles.join(', ')}`);
    }
  } else if (result.status === 'range_found' && result.range) {
    lines.push('Could not narrow to a single commit because of skipped commits.');
    if (result.range.lastGood) {
      lines.push(`Last good:   ${result.range.lastGood}`);
    }
    lines.push(`Candidates:  ${result.range.firstBad.join(', ')}`);
    if (result.range.skipped.length > 0) {
      lines.push('Skipped:');
      for (const s of result.range.skipped) {
        lines.push(`  - ${s.hash.slice(0, 10)}: ${s.reason}`);
      }
    }
  } else {
    lines.push(`Reason:   ${result.reason ?? 'Could not determine a verified culprit commit.'}`);
  }

  lines.push('');
  lines.push('Evidence:');
  lines.push(`  Mode: ${result.evidence.mode}`);
  if (result.evidence.diffRatio !== undefined) {
    lines.push(
      `  Diff ratio: ${(result.evidence.diffRatio * 100).toFixed(3)}% (effective threshold: ${((result.evidence.effectiveThreshold ?? 0) * 100).toFixed(3)}%, noise floor: ${((result.evidence.noiseFloor ?? 0) * 100).toFixed(3)}%)`,
    );
  }
  if (result.evidence.assertion) {
    lines.push(`  Assertion: ${result.evidence.assertion}`);
  }
  if (result.evidence.goodScreenshotPath) {
    lines.push(`  Good screenshot: ${result.evidence.goodScreenshotPath}`);
  }
  if (result.evidence.badScreenshotPath) {
    lines.push(`  Bad screenshot:  ${result.evidence.badScreenshotPath}`);
  }
  if (result.evidence.diffImagePath) {
    lines.push(`  Diff image:      ${result.evidence.diffImagePath}`);
  }
  if (result.evidence.reportHtmlPath) {
    lines.push(`  HTML report:     ${result.evidence.reportHtmlPath}`);
  }

  lines.push('');
  lines.push(
    `Stats: tested=${result.stats.commitsTested}, skipped=${result.stats.commitsSkipped}, retries=${result.stats.retriesUsed}, duration=${(result.stats.durationMs / 1000).toFixed(1)}s`,
  );
  lines.push(
    `Environment: Playwright ${result.environment.playwright}, Node ${result.environment.node}, OS ${result.environment.os}`,
  );
  lines.push('');

  return lines.join('\n');
}
