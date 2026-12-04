import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { runChecks } from '../src/index.mjs';

const CLI_PATH = resolve('bin/repo-guard.mjs');

function makeTempRepo(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'repo-guard-test-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

function runCli(args, cwd) {
  try {
    const stdout = execFileSync(process.execPath, [CLI_PATH, ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      status: err.status ?? 1,
      stdout: err.stdout?.toString() ?? '',
      stderr: err.stderr?.toString() ?? '',
    };
  }
}

test('clean repository passes all four checks', () => {
  const dir = makeTempRepo({
    'src/app.ts': [
      'export function sum(a: number, b: number) {',
      '  return a + b;',
      '}',
      '',
    ].join('\n'),
    'src/ok.ts': [
      '// eslint-disable-next-line no-console',
      'console.log(1);',
      '// approved by the owner on 2026-12-04',
      '// kept intentionally after owner sign-off',
      'export const y = 2;',
      '',
    ].join('\n'),
    'scripts/tool.py': [
      '#!/usr/bin/env python3',
      'x = 1  # noqa: E501',
      'y = 2  # type: ignore',
      '',
    ].join('\n'),
    'supabase/migrations/20261204120000_init.sql': 'select 1;\n',
    'docs/urls.md': 'See https://example.com/home/2026/news and https://example.com/Users/profile\n',
    'AGENTS.md': '# Working here\n\n- Run repository checks before committing.\n',
  });

  try {
    const result = runChecks({ rootDir: dir, useLocalConfig: false });
    assert.equal(result.ok, true, JSON.stringify(result.violations, null, 2));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('red test: no-comments fails on JS, CSS, Astro, and Python comments', () => {
  const dir = makeTempRepo({
    'src/a.js': 'const a = 1; // explain\n',
    'src/b.css': '/* style note */\nbody { color: red; }\n',
    'src/c.astro': '---\nconst x = 1;\n---\n<!-- html note -->\n',
    'scripts/d.py': 'x = 1 # py note\n',
  });

  try {
    const result = runChecks({ rootDir: dir, useLocalConfig: false });
    assert.equal(result.ok, false);
    assert.deepEqual(
      result.violations.map((v) => `${v.rule}:${v.file}`).sort(),
      [
        'no-comments:scripts/d.py',
        'no-comments:src/a.js',
        'no-comments:src/b.css',
        'no-comments:src/c.astro',
      ],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('red test: no-dated-files fails on dated docs/tests and honors allowlist', () => {
  const dir = makeTempRepo({
    'docs/audit-2026-11-29.md': '# audit\n',
    'tests/fix-20261111.test.mjs': 'export const ok = true;\n',
    'fixtures/raw-2026-11-10.csv': 'a,b\n1,2\n',
    'repo-guard.json': JSON.stringify({
      datedFiles: { allow: ['fixtures/**'] },
    }),
  });

  try {
    const result = runChecks({ rootDir: dir, useLocalConfig: false });
    assert.equal(result.ok, false);
    assert.deepEqual(
      result.violations.map((v) => `${v.rule}:${v.file}`).sort(),
      [
        'no-dated-files:docs/audit-2026-11-29.md',
        'no-dated-files:tests/fix-20261111.test.mjs',
      ],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('red test: no-personal-leaks catches forbidden paths, generic leaks, and local overlay patterns', () => {
  const dir = makeTempRepo({
    'docs/agent-notes.md': '# notes\n',
    'docs/HANDOFF.md': '# handoff\n',
    '.agents/council/decisions.md': '# decisions\n',
    '.impeccable/shot.md': '# shot\n',
    'src/leak.ts': 'export const p = "/Users/alice/dev/app";\n',
    'README.md': 'Tracked at https://linear.app/acme/issue/ABC-12\n',
    'docs/note.md': 'Refers to ABC-99\n',
    'assets/blob.bin': Buffer.from([0, 1, 2, 3, 4]),
  });
  const localCfg = join(dir, '.local-overlay.json');
  writeFileSync(
    localCfg,
    JSON.stringify({
      personalLeaks: { extraPatterns: ['\\bABC-\\d+\\b'] },
    }),
  );

  try {
    const withLocal = runChecks({
      rootDir: dir,
      useLocalConfig: true,
      localConfigPath: localCfg,
    });
    assert.equal(withLocal.ok, false);
    const files = new Set(withLocal.violations.map((v) => v.file));
    assert.ok(files.has('docs/agent-notes.md'));
    assert.ok(files.has('docs/HANDOFF.md'));
    assert.ok(files.has('.agents/council/decisions.md'));
    assert.ok(files.has('.impeccable/shot.md'));
    assert.ok(files.has('src/leak.ts'));
    assert.ok(files.has('README.md'));
    assert.ok(files.has('docs/note.md'));

    const withoutLocal = runChecks({
      rootDir: dir,
      useLocalConfig: false,
      localConfigPath: localCfg,
    });
    assert.equal(
      withoutLocal.violations.some((v) => v.file === 'docs/note.md'),
      false,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('red test: thin-agents-md fails on root AGENTS.md, nested AGENTS.md, and CLAUDE.md', () => {
  const longBody = Array.from({ length: 35 }, (_, idx) => `- Rule ${idx + 1}`).join('\n');
  const dir = makeTempRepo({
    'AGENTS.md': `${longBody}\n\`\`\`bash\nnpm test\n\`\`\`\n`,
    'CLAUDE.md': '# Guide\n```sh\nnpm run build\n```\n',
    'packages/sub/AGENTS.md': `${longBody}\n`,
  });

  try {
    const result = runChecks({ rootDir: dir, useLocalConfig: false });
    assert.equal(result.ok, false);
    const rules = result.violations.filter((v) => v.rule === 'thin-agents-md');
    assert.equal(rules.length, 4);
    assert.deepEqual(
      [...new Set(rules.map((v) => v.file))].sort(),
      ['AGENTS.md', 'CLAUDE.md', 'packages/sub/AGENTS.md'],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI exit codes: 0 on pass, 1 on violation, 2 on bad usage or config', () => {
  const dir = makeTempRepo({ 'src/ok.js': 'export const a = 1;\n' });
  try {
    const okRes = runCli(['--root', dir, '--no-local-config', '--json'], dir);
    assert.equal(okRes.status, 0);
    assert.equal(JSON.parse(okRes.stdout).ok, true);

    writeFileSync(join(dir, 'src/bad.js'), 'const x = 1; // bad\n');
    const failRes = runCli(['--root', dir, '--no-local-config'], dir);
    assert.equal(failRes.status, 1);
    assert.match(failRes.stderr, /\[no-comments\]/);

    const errRes = runCli(['--unknown-flag'], dir);
    assert.equal(errRes.status, 2);

    const helpRes = runCli(['--help'], dir);
    assert.equal(helpRes.status, 0);
    assert.match(helpRes.stdout, /Usage: repo-guard/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
