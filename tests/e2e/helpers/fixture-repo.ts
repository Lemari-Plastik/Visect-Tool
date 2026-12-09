import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execaSync } from 'execa';

export interface FixtureRepoOptions {
  totalCommits?: number;
  /** 0-based commit index where the 10px layout regression is introduced; null means no regression */
  regressionIndex: number | null;
  /** 0-based commit indices where the dev server fails to boot (exit 1) */
  brokenIndices?: number[];
  /** Include a live random timestamp inside .hero to test --mask */
  includeDynamicTimestamp?: boolean;
  /** Require a generated file from --setup-command before the server returns 200 */
  requireSetupGeneratedFile?: boolean;
  /** Fetch /api/banner from client JS to test --mock-route */
  fetchApiBanner?: boolean;
}

export interface FixtureRepo {
  dir: string;
  commits: string[];
  goodCommit: string;
  badCommit: string;
  expectedCulprit: string | null;
  cleanup: () => void;
}

function git(cwd: string, args: string[]): string {
  const res = execaSync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Fixture Author',
      GIT_AUTHOR_EMAIL: 'fixture@example.com',
      GIT_COMMITTER_NAME: 'Fixture Author',
      GIT_COMMITTER_EMAIL: 'fixture@example.com',
    },
  });
  return res.stdout.trim();
}

function buildHtml(opts: {
  commitIndex: number;
  regressed: boolean;
  includeDynamicTimestamp: boolean;
  fetchApiBanner: boolean;
}): string {
  const marginLeft = opts.regressed ? 30 : 20; // 10px shift
  const bg = opts.regressed ? '#b91c1c' : '#1d4ed8';
  const tsHtml = opts.includeDynamicTimestamp
    ? `<div class="timestamp" id="ts"></div><script>document.getElementById('ts').textContent = String(Date.now()) + '-' + Math.random();</script>`
    : '';
  const apiHtml = opts.fetchApiBanner
    ? `<div id="api-banner">loading</div><script>fetch('/api/banner').then(r => r.json()).then(d => { document.getElementById('api-banner').textContent = d.label; });</script>`
    : '';

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Visect Fixture Commit ${opts.commitIndex}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: #ffffff; font-family: sans-serif; padding: 16px; }
    .hero {
      width: 320px;
      height: 120px;
      background: #f1f5f9;
      border: 2px solid #0f172a;
      padding: 16px;
      position: relative;
    }
    #checkout-button {
      display: inline-block;
      margin-left: ${marginLeft}px;
      margin-top: 12px;
      width: 160px;
      height: 40px;
      line-height: 40px;
      text-align: center;
      background: ${bg};
      color: #ffffff;
      font-weight: 700;
    }
    .timestamp {
      position: absolute;
      right: 8px;
      bottom: 8px;
      font-size: 12px;
      color: #334155;
    }
  </style>
</head>
<body>
  <main class="hero">
    <button id="checkout-button">Checkout</button>
    ${apiHtml}
    ${tsHtml}
  </main>
</body>
</html>
`;
}

function buildServerJs(opts: { broken: boolean; requireSetupFile: boolean }): string {
  if (opts.broken) {
    return `console.error('Simulated broken commit'); process.exit(1);\n`;
  }
  const setupGuard = opts.requireSetupFile
    ? `if (!fs.existsSync(path.join(process.cwd(), 'generated-config.json'))) {
  console.error('Missing generated-config.json');
  process.exit(1);
}`
    : '';

  return `import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

${setupGuard}

const port = Number(process.env.PORT || 4173);
const html = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');

const server = http.createServer((req, res) => {
  if (req.url === '/api/banner') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ label: 'live-' + Math.random() }));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(html);
});

server.listen(port, '127.0.0.1', () => {
  console.log('Fixture server listening on ' + port);
});
`;
}

export function createFixtureRepo(options: FixtureRepoOptions): FixtureRepo {
  const totalCommits = options.totalCommits ?? 10;
  const brokenSet = new Set(options.brokenIndices ?? []);
  const dir = mkdtempSync(join(tmpdir(), 'visect-fixture-'));

  git(dir, ['init', '-b', 'main']);
  git(dir, ['config', 'user.name', 'Fixture Author']);
  git(dir, ['config', 'user.email', 'fixture@example.com']);

  writeFileSync(join(dir, '.gitignore'), '.visect/\ngenerated-config.json\n', 'utf8');
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'visect-fixture', version: '1.0.0', type: 'module' }, null, 2) + '\n',
    'utf8',
  );

  const commits: string[] = [];

  for (let i = 0; i < totalCommits; i += 1) {
    const regressed = options.regressionIndex !== null && i >= options.regressionIndex;
    const broken = brokenSet.has(i);

    writeFileSync(
      join(dir, 'index.html'),
      buildHtml({
        commitIndex: i,
        regressed,
        includeDynamicTimestamp: Boolean(options.includeDynamicTimestamp),
        fetchApiBanner: Boolean(options.fetchApiBanner),
      }),
      'utf8',
    );
    writeFileSync(
      join(dir, 'server.mjs'),
      buildServerJs({
        broken,
        requireSetupFile: Boolean(options.requireSetupGeneratedFile),
      }),
      'utf8',
    );
    writeFileSync(join(dir, 'commit-note.txt'), `commit ${i} regressed=${regressed} broken=${broken}\n`, 'utf8');

    git(dir, ['add', '.']);
    const msg = regressed && i === options.regressionIndex
      ? `feat: introduce 10px layout shift at commit ${i}`
      : broken
        ? `wip: broken build at commit ${i}`
        : `chore: commit ${i}`;
    git(dir, ['commit', '-m', msg]);
    commits.push(git(dir, ['rev-parse', 'HEAD']));
  }

  return {
    dir,
    commits,
    goodCommit: commits[0]!,
    badCommit: commits[commits.length - 1]!,
    expectedCulprit: options.regressionIndex !== null ? commits[options.regressionIndex]! : null,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}
