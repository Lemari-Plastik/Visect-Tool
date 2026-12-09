import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { afterEach, describe, expect, it } from 'vitest';
import { computeConfidence } from '../../src/bisect/engine.js';
import { parseBisectOutput } from '../../src/git/git.js';
import { detectLockfile } from '../../src/process/deps.js';
import { buildJsonOutput } from '../../src/report/format.js';
import { generateHtmlReport } from '../../src/report/html.js';
import type { BisectResult } from '../../src/types.js';
import { parseEnvContent, parseMockRouteFlag, parseViewport } from '../../src/utils/env.js';

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('git bisect output parsing', () => {
  it('parses a single culprit commit (Git <2.50 and Git >=2.50 formats)', () => {
    const legacyOut = `
Bisecting: 0 revisions left to test after this (roughly 0 steps)
a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2 is the first bad commit
commit a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2
Author: Jane Doe <jane@example.com>
`;
    expect(parseBisectOutput(legacyOut)).toMatchObject({
      kind: 'culprit',
      culpritHash: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
    });

    const modernOut = `
1557a3c8a9c28c03d068849ecb7351ac71377a9b is the first 'bad' commit
bisect found first 'bad' commit
`;
    expect(parseBisectOutput(modernOut)).toMatchObject({
      kind: 'culprit',
      culpritHash: '1557a3c8a9c28c03d068849ecb7351ac71377a9b',
    });
  });

  it('parses an ambiguous skipped range (Git <2.50 and Git >=2.50 formats)', () => {
    const out = `
There are only 'skip'ped commits left to test.
The first 'bad' commit could be any of:
1111111111111111111111111111111111111111
2222222222222222222222222222222222222222
We cannot bisect more!
`;
    const parsed = parseBisectOutput(out);
    expect(parsed.kind).toBe('range');
    expect(parsed.candidateHashes).toEqual([
      '1111111111111111111111111111111111111111',
      '2222222222222222222222222222222222222222',
    ]);
  });
});

describe('confidence calculation', () => {
  it('assigns high, medium, and low confidence properly', () => {
    expect(
      computeConfidence({
        status: 'culprit_found',
        verified: true,
        disagreementCount: 0,
        commitsSkipped: 0,
        diffRatio: 0.05,
        noiseFloor: 0.001,
      }),
    ).toBe('high');

    expect(
      computeConfidence({
        status: 'culprit_found',
        verified: true,
        disagreementCount: 1,
        commitsSkipped: 0,
      }),
    ).toBe('medium');

    expect(
      computeConfidence({
        status: 'culprit_found',
        verified: true,
        disagreementCount: 1,
        commitsSkipped: 2,
      }),
    ).toBe('low');

    expect(
      computeConfidence({
        status: 'inconclusive',
        verified: false,
        disagreementCount: 0,
        commitsSkipped: 0,
      }),
    ).toBe('low');
  });
});

describe('env, viewport, mock route, lockfile, and reporting utilities', () => {
  it('parses .env content accurately', () => {
    const env = parseEnvContent(`
# comment
PORT=4000
export API_URL="http://localhost:9000"
SINGLE='hello world'
`);
    expect(env).toEqual({
      PORT: '4000',
      API_URL: 'http://localhost:9000',
      SINGLE: 'hello world',
    });
  });

  it('parses viewport and mock route flags', () => {
    expect(parseViewport('1440x900')).toEqual({ width: 1440, height: 900 });
    expect(() => parseViewport('invalid')).toThrow();
    expect(parseMockRouteFlag('**/api/test=201:{"ok":true}')).toEqual({
      pattern: '**/api/test',
      status: 201,
      body: '{"ok":true}',
    });
  });

  it('detects lockfiles and computes stable SHA-256 hash', () => {
    const dir = mkdtempSync(join(tmpdir(), 'visect-lock-'));
    tempDirs.push(dir);
    writeFileSync(join(dir, 'package-lock.json'), '{"lockfileVersion":3}\n', 'utf8');

    const info1 = detectLockfile(dir, dir);
    expect(info1?.packageManager).toBe('npm');
    expect(info1?.defaultInstallCommand).toBe('npm ci');
    expect(info1?.hash).toHaveLength(64);

    writeFileSync(join(dir, 'package-lock.json'), '{"lockfileVersion":3,"changed":true}\n', 'utf8');
    const info2 = detectLockfile(dir, dir);
    expect(info2?.hash).not.toBe(info1?.hash);
  });

  it('generates HTML report and controls base64 inclusion in JSON output', () => {
    const dir = mkdtempSync(join(tmpdir(), 'visect-report-'));
    tempDirs.push(dir);
    const png = new PNG({ width: 4, height: 4 });
    const pngBuf = PNG.sync.write(png);
    const goodPath = join(dir, 'good.png');
    const badPath = join(dir, 'bad.png');
    writeFileSync(goodPath, pngBuf);
    writeFileSync(badPath, pngBuf);

    const sample: BisectResult = {
      status: 'culprit_found',
      confidence: 'high',
      culprit: {
        hash: 'a1b2c3d4e5f6',
        author: 'Jane Doe',
        message: 'feat: shift button',
        changedFiles: ['src/Button.tsx'],
      },
      range: null,
      evidence: {
        mode: 'visual',
        diffRatio: 0.043,
        effectiveThreshold: 0.012,
        noiseFloor: 0.002,
        goodScreenshotPath: 'good.png',
        badScreenshotPath: 'bad.png',
        diffImagePath: null,
      },
      stats: { commitsTested: 5, commitsSkipped: 0, retriesUsed: 0, durationMs: 12000 },
      environment: { playwright: '1.51.1', node: 'v20.0.0', os: 'linux' },
      commitLog: [],
    };

    const jsonNoImg = buildJsonOutput(sample, { includeImages: false, repoRoot: dir });
    expect(jsonNoImg.evidence.goodScreenshotBase64).toBeUndefined();

    const jsonWithImg = buildJsonOutput(sample, { includeImages: true, repoRoot: dir });
    expect(jsonWithImg.evidence.goodScreenshotBase64).toBeTruthy();

    const htmlPath = join(dir, 'report.html');
    generateHtmlReport(sample, dir, htmlPath);
    expect(existsSync(htmlPath)).toBe(true);
    const html = readFileSync(htmlPath, 'utf8');
    expect(html).toContain('culprit_found');
    expect(html).toContain('Jane Doe');
    expect(html).toContain('data:image/png;base64,');
  });
});
