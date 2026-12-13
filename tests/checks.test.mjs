import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

function runIsolated(opts) {
  return runChecks({ userConfigPath: null, env: {}, ...opts });
}

function runCli(args, cwd, extraEnv = {}) {
  try {
    const stdout = execFileSync(process.execPath, [CLI_PATH, ...args], {
      cwd,
      env: {
        ...process.env,
        REPO_GUARD_USER_CONFIG: '',
        REPO_GUARD_FORBIDDEN_WORDS: '',
        ...extraEnv,
      },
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

test('clean repository passes all checks', () => {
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
      'export const y = 2;',
      '',
    ].join('\n'),
    'scripts/tool.py': [
      '#!/usr/bin/env python3',
      'x = 1  # noqa: E501',
      'y = 2  # type: ignore',
      '',
    ].join('\n'),
    'scripts/run.sh': [
      '#!/usr/bin/env bash',
      '# shellcheck disable=SC2086',
      'echo "$# ${#HOME} foo#bar"',
      '',
    ].join('\n'),
    'bin/verify-tool': [
      '#!/usr/bin/env bash',
      '# shellcheck disable=SC2086',
      'echo ok',
      '',
    ].join('\n'),
    'scripts/cli.py': [
      '#!/usr/bin/env python3',
      '"""CLI help."""',
      'import sys',
      'sys.exit(__doc__)',
      '',
    ].join('\n'),
    '.github/workflows/ci.yml':
      '# yaml-language-server: $schema=https://json.schemastore.org/github-workflow.json\nname: CI\n',
    'supabase/migrations/20261204120000_init.sql': 'select 1;\n',
    'docs/urls.md': 'See https://example.com/home/2026/news and https://example.com/Users/profile\n',
    'docs/ticket.md': [
      'Generic team key ABC-42 is allowed unless configured',
      'See [urls](./urls.md#top), [root](../AGENTS.md?plain=1), [docs](.), and [route](/site/route).',
      '',
    ].join('\n'),
    'AGENTS.md': '# Working here\n\n- Run repository checks before committing.\n',
  });

  try {
    chmodSync(join(dir, 'bin/verify-tool'), 0o755);
    const result = runIsolated({ rootDir: dir });
    assert.equal(result.ok, true, JSON.stringify(result.violations, null, 2));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('red test: no-comments fails on JS, MTS, CTS, CSS, Astro, Python, shell, and YAML comments by default', () => {
  const dir = makeTempRepo({
    'src/a.js': 'const a = 1; // explain\n',
    'src/m.mts': 'export const m = 1; // mts note\n',
    'src/c.cts': 'const c = 1; // cts note\n',
    'src/b.css': '/* style note */\nbody { color: red; }\n',
    'src/c.astro': '---\nconst x = 1;\n---\n<!-- html note -->\n',
    'scripts/d.py': 'x = 1 # py note\n',
    'scripts/e.sh': '#!/usr/bin/env bash\necho ok # sh note\n',
    'scripts/doc.py': 'def f():\n    """Why."""\n    return 1\n',
    'bin/extless-sh': '#!/usr/bin/env bash\n# bad shell comment\necho ok\n',
    'bin/extless-py': '#!/usr/bin/env python3\n"""bad docstring"""\nprint(1)\n',
    'bin/extless-js': '#!/usr/bin/env node\n// bad js comment\nconsole.log(1);\n',
    '.agents/skills/verify-app/flows/open-privacy.yaml':
      '# Opens the privacy policy.\nappId: com.example.app\n---\n- tapOn: "Privacy"\n',
    '.github/workflows/ci.yml': '# workflow comment\nname: CI\n',
  });

  try {
    chmodSync(join(dir, 'bin/extless-sh'), 0o755);
    chmodSync(join(dir, 'bin/extless-py'), 0o755);
    chmodSync(join(dir, 'bin/extless-js'), 0o755);
    const result = runIsolated({ rootDir: dir });
    assert.equal(result.ok, false);
    assert.deepEqual(
      result.violations.map((v) => `${v.rule}:${v.file}`).sort(),
      [
        'no-comments:.agents/skills/verify-app/flows/open-privacy.yaml',
        'no-comments:.github/workflows/ci.yml',
        'no-comments:bin/extless-js',
        'no-comments:bin/extless-py',
        'no-comments:bin/extless-sh',
        'no-comments:scripts/d.py',
        'no-comments:scripts/doc.py',
        'no-comments:scripts/e.sh',
        'no-comments:src/a.js',
        'no-comments:src/b.css',
        'no-comments:src/c.astro',
        'no-comments:src/c.cts',
        'no-comments:src/m.mts',
      ],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('red test: default YAML comment directives, comments.ignore, comments.extraExtensions compatibility, and per-comment allowlist', () => {
  const dir = makeTempRepo({
    '.maestro/flow.yml': [
      '# yaml-language-server: $schema=https://example.com/schema.json',
      'appId: com.example.app',
      '# disallowed flow comment',
      '',
    ].join('\n'),
    '.github/workflows/ci.yml': '# ignored workflow comment\nname: CI\n',
    'render.yaml': '# Approved blueprint note.\nservices: []\n',
    'src/auth.ts': [
      '// Safari drops SameSite cookies on redirect.',
      'export const ok = true;',
      '// unapproved sibling comment in same file',
      '',
    ].join('\n'),
    'src/other.ts': '// Safari drops SameSite cookies on redirect.\nexport const x = 1;\n',
    'src/inline-legacy.ts': [
      '// approved by the owner on 2026-12-05',
      'export const legacy = 1;',
      '',
    ].join('\n'),
    'scripts/approved.py': [
      '"""Approved module docstring."""',
      'x = 1',
      '',
    ].join('\n'),
    'repo-guard.json': JSON.stringify({
      comments: {
        extraExtensions: ['.yml', '.yaml'],
        ignore: ['.github/**'],
        allow: [
          {
            file: 'render.yaml',
            text: 'Approved blueprint note.',
          },
          {
            file: 'src/auth.ts',
            text: 'Safari drops SameSite cookies on redirect.',
          },
          {
            file: 'scripts/approved.py',
            text: 'Approved module docstring.',
          },
        ],
      },
    }),
  });

  try {
    const result = runIsolated({ rootDir: dir });
    assert.equal(result.ok, false);
    assert.deepEqual(
      result.violations.map((v) => `${v.rule}:${v.file}:${v.line}`).sort(),
      [
        'no-comments:.maestro/flow.yml:3',
        'no-comments:src/auth.ts:3',
        'no-comments:src/inline-legacy.ts:1',
        'no-comments:src/other.ts:1',
      ],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('comments.checkShebangs and comments.pythonDocstrings can be disabled via config', () => {
  const dir = makeTempRepo({
    'bin/extless-sh': '#!/usr/bin/env bash\n# shell comment\necho ok\n',
    'scripts/doc.py': 'def f():\n    """Docstring."""\n    return 1\n',
    'repo-guard.json': JSON.stringify({
      comments: {
        checkShebangs: false,
        pythonDocstrings: false,
      },
    }),
  });

  try {
    chmodSync(join(dir, 'bin/extless-sh'), 0o755);
    const result = runIsolated({ rootDir: dir });
    assert.equal(result.ok, true, JSON.stringify(result.violations, null, 2));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('red test: no-dated-files fails on dated docs/tests (including YYYY-MM) and honors allowlist', () => {
  const dir = makeTempRepo({
    'docs/audit-2026-11-29.md': '# audit\n',
    'cards/scan/th/RECHECK-2026-12.md': '# recheck\n',
    'notes/2026_05.md': '# month note\n',
    'tests/fix-20261111.test.mjs': 'export const ok = true;\n',
    'docs/budget-2026.md': '# annual budget\n',
    'docs/invalid-2026-99.md': '# not a month\n',
    'fixtures/raw-2026-11-10.csv': 'a,b\n1,2\n',
    'repo-guard.json': JSON.stringify({
      datedFiles: { allow: ['fixtures/**'] },
    }),
  });

  try {
    const result = runIsolated({ rootDir: dir });
    assert.equal(result.ok, false);
    assert.deepEqual(
      result.violations.map((v) => `${v.rule}:${v.file}`).sort(),
      [
        'no-dated-files:cards/scan/th/RECHECK-2026-12.md',
        'no-dated-files:docs/audit-2026-11-29.md',
        'no-dated-files:notes/2026_05.md',
        'no-dated-files:tests/fix-20261111.test.mjs',
      ],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('red test: no-personal-leaks catches forbidden paths, built-in patterns, forbiddenWords, and extraPatterns', () => {
  const dir = makeTempRepo({
    'docs/agent-notes.md': '# notes\n',
    'cards/docs/agent-notes/general.md': '# card notes\n',
    'docs/HANDOFF.md': '# handoff\n',
    'docs/handoff/setup.md': '# setup handoff\n',
    'docs/resume-note.md': '# resume\n',
    '.agents/council/decisions.md': '# decisions\n',
    'e2e/council/capture.spec.ts': 'export const c = 1;\n',
    '.impeccable/shot.md': '# shot\n',
    'docs/research/competitors.md': '# research\n',
    'pitches/research/idea.md': '# pitch research\n',
    'docs/audits/launch.md': '# audit\n',
    'docs/plans/v2.md': '# plan\n',
    'docs/agents/domain.md': '# agent runbook\n',
    'docs/adr/0001-choice.md': '# adr\n',
    'docs/ideas.md': '# scratch ideas\n',
    'poc/index.html': '<h1>proto</h1>\n',
    'apps/ui-poc/index.html': '<h1>proto</h1>\n',
    'src/epoch.ts': 'export const epoch = 0;\n',
    'research_notes/dump.md': '# dump\n',
    'src/leak.ts': 'export const p = "/Users/alice/dev/app";\n',
    'scripts/check.mjs': 'const dir = "/tmp/dota2-trivia-council-polish/benchmark";\n',
    'README.md': 'Tracked at https://linear.app/acme/issue/ABC-12\n',
    'docs/wsl.md': 'Run wsl.exe -d Ubuntu -u devhandle -- systemctl start app\n',
    'docs/safe-substring.md': 'mydevhandleword should not match whole-word forbiddenWords\n',
    'docs/note.md': 'Refers to SECRET_TOKEN_X\n',
    'assets/blob.bin': Buffer.from([0, 1, 2, 3, 4]),
    'repo-guard.json': JSON.stringify({
      personalLeaks: {
        forbiddenWords: ['devhandle'],
        extraPatterns: ['SECRET_TOKEN_X'],
      },
    }),
  });

  try {
    const res = runIsolated({ rootDir: dir });
    assert.equal(res.ok, false);
    const files = new Set(res.violations.map((v) => v.file));
    for (const expected of [
      'docs/agent-notes.md',
      'cards/docs/agent-notes/general.md',
      'docs/HANDOFF.md',
      'docs/handoff/setup.md',
      'docs/resume-note.md',
      '.agents/council/decisions.md',
      'e2e/council/capture.spec.ts',
      '.impeccable/shot.md',
      'docs/research/competitors.md',
      'pitches/research/idea.md',
      'docs/audits/launch.md',
      'docs/plans/v2.md',
      'docs/agents/domain.md',
      'docs/adr/0001-choice.md',
      'docs/ideas.md',
      'poc/index.html',
      'apps/ui-poc/index.html',
      'research_notes/dump.md',
      'src/leak.ts',
      'scripts/check.mjs',
      'README.md',
      'docs/wsl.md',
      'docs/note.md',
    ]) {
      assert.ok(files.has(expected), `Expected violation for ${expected}`);
    }
    assert.equal(files.has('docs/safe-substring.md'), false);
    assert.equal(files.has('src/epoch.ts'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('user-local config and REPO_GUARD_FORBIDDEN_WORDS env var enforce personal terms without repo config', () => {
  const dir = makeTempRepo({
    'docs/ops.md': 'Run wsl.exe -d Ubuntu -u localuser -- systemctl start app\n',
    'docs/ticket.md': 'See ACME-42\n',
    'docs/email.md': 'Contact me.private+ops@example.internal\n',
  });
  const xdgDir = mkdtempSync(join(tmpdir(), 'repo-guard-xdg-'));
  const userCfgDir = join(xdgDir, 'repo-guard');
  mkdirSync(userCfgDir, { recursive: true });
  writeFileSync(
    join(userCfgDir, 'config.json'),
    JSON.stringify({
      personalLeaks: {
        forbiddenWords: ['localuser'],
        extraPatterns: ['\\bACME-\\d+\\b'],
      },
    }),
  );

  try {
    const cleanWithoutUserConfig = runIsolated({ rootDir: dir });
    assert.equal(cleanWithoutUserConfig.ok, true);

    const viaXdg = runChecks({
      rootDir: dir,
      env: {
        XDG_CONFIG_HOME: xdgDir,
        REPO_GUARD_FORBIDDEN_WORDS: 'me.private+ops@example.internal, ',
      },
    });
    assert.equal(viaXdg.ok, false);
    assert.deepEqual(
      viaXdg.violations.map((v) => v.file).sort(),
      ['docs/email.md', 'docs/ops.md', 'docs/ticket.md'],
    );

    const cliWithUserConfig = runCli(['--root', dir], dir, {
      REPO_GUARD_USER_CONFIG: join(userCfgDir, 'config.json'),
      REPO_GUARD_FORBIDDEN_WORDS: 'me.private+ops@example.internal',
    });
    assert.equal(cliWithUserConfig.status, 1);
    assert.match(cliWithUserConfig.stderr, /docs\/ops\.md:1 \[no-personal-leaks\]/);
    assert.match(cliWithUserConfig.stderr, /docs\/ticket\.md:1 \[no-personal-leaks\]/);
    assert.match(cliWithUserConfig.stderr, /docs\/email\.md:1 \[no-personal-leaks\]/);

    const cliMissingExplicitUserConfig = runCli(['--root', dir], dir, {
      REPO_GUARD_USER_CONFIG: join(xdgDir, 'missing.json'),
    });
    assert.equal(cliMissingExplicitUserConfig.status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(xdgDir, { recursive: true, force: true });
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
    const result = runIsolated({ rootDir: dir });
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

test('red test: no-broken-links catches missing files, case mismatches, root escapes, gitignored targets, and trailing slash on files', () => {
  const dir = makeTempRepo({
    '.gitignore': 'dist/\n',
    'README.md': [
      '# Project',
      'Valid: [guide](./docs/my%20guide.md#intro), [dir](./docs/), [dir2](./docs), [lock](./package-lock.json), [ext](https://example.com/404), [route](/app/home), [anchor](#project).',
      'Ignored in code: `[missing](./fake.md)`',
      '```md',
      '[fenced](./fake-fence.md)',
      '```',
      'Broken file: [audit](./docs/audits/deleted.md)',
      'Broken dir slash: [readme-dir](./README.md/)',
      'Broken gitignored: [build](./dist/bundle.js)',
      'Broken image: ![shot](./assets/missing.png)',
      '[broken-ref]: ./docs/gone.md',
      '',
    ].join('\n'),
    'docs/my guide.md': [
      '# Guide',
      'Valid parent: [readme](../README.md) and [root](..).',
      'Case mismatch: [wrong-case](../readme.md)',
      'Escapes root: [escape](../../outside.md)',
      '',
    ].join('\n'),
    'docs/ignored-fixture.md': '[broken](./does-not-exist.md)\n',
    'docs/page.mdx': '[missing-mdx](./nope.md)\n',
    'dist/bundle.js': 'export const built = 1;\n',
    'package-lock.json': '{}\n',
    'repo-guard.json': JSON.stringify({
      markdownLinks: {
        ignore: ['docs/ignored-fixture.md'],
      },
    }),
  });

  try {
    const result = runIsolated({ rootDir: dir });
    assert.equal(result.ok, false);
    assert.deepEqual(
      result.violations.map((v) => `${v.rule}:${v.file}:${v.line}`).sort(),
      [
        'no-broken-links:README.md:10',
        'no-broken-links:README.md:11',
        'no-broken-links:README.md:7',
        'no-broken-links:README.md:8',
        'no-broken-links:README.md:9',
        'no-broken-links:docs/my guide.md:3',
        'no-broken-links:docs/my guide.md:4',
      ],
    );
    const escapeViolation = result.violations.find(
      (v) => v.file === 'docs/my guide.md' && v.line === 4,
    );
    assert.match(escapeViolation.message, /escapes the repository root/);

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({
        markdownLinks: {
          ignore: ['docs/ignored-fixture.md'],
          extensions: ['.md', '.mdx'],
        },
      }),
    );
    const withMdx = runIsolated({ rootDir: dir });
    assert.ok(
      withMdx.violations.some((v) => v.rule === 'no-broken-links' && v.file === 'docs/page.mdx'),
    );

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({
        markdownLinks: { enabled: false },
      }),
    );
    const disabled = runIsolated({ rootDir: dir });
    assert.equal(disabled.ok, true, JSON.stringify(disabled.violations, null, 2));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI exit codes: 0 on pass, 1 on violation, 2 on bad usage or config', () => {
  const dir = makeTempRepo({ 'src/ok.js': 'export const a = 1;\n' });
  try {
    const okRes = runCli(['--root', dir, '--json'], dir);
    assert.equal(okRes.status, 0);
    assert.equal(JSON.parse(okRes.stdout).ok, true);

    writeFileSync(join(dir, 'src/bad.js'), 'const x = 1; // bad\n');
    const failRes = runCli(['--root', dir], dir);
    assert.equal(failRes.status, 1);
    assert.match(failRes.stderr, /\[no-comments\]/);

    const errRes = runCli(['--unknown-flag'], dir);
    assert.equal(errRes.status, 2);

    const helpRes = runCli(['--help'], dir);
    assert.equal(helpRes.status, 0);
    assert.match(helpRes.stdout, /Usage: repo-guard/);
    assert.match(helpRes.stdout, /REPO_GUARD_FORBIDDEN_WORDS/);

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({ comments: { allow: [{ file: 'src/ok.js', wrong: 'x' }] } }),
    );
    const badCfgRes = runCli(['--root', dir], dir);
    assert.equal(badCfgRes.status, 2);
    assert.match(badCfgRes.stderr, /comments\.allow/);

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({ markdownLinks: { enabled: 'yes' } }),
    );
    const badLinkCfgRes = runCli(['--root', dir], dir);
    assert.equal(badLinkCfgRes.status, 2);
    assert.match(badLinkCfgRes.stderr, /markdownLinks\.enabled/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('red test: no-large-files fails over maxBytes and honors allowlist and custom limit', () => {
  const dir = makeTempRepo({
    'fixtures/huge.bin': Buffer.alloc(300_000, 1),
    'assets/pack.bin': Buffer.alloc(300_000, 2),
    'src/small.ts': 'export const ok = true;\n',
    'repo-guard.json': JSON.stringify({
      largeFiles: { allow: ['assets/**'] },
    }),
  });

  try {
    const result = runIsolated({ rootDir: dir });
    assert.equal(result.ok, false);
    assert.deepEqual(
      result.violations.map((v) => `${v.rule}:${v.file}`),
      ['no-large-files:fixtures/huge.bin'],
    );

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({
        largeFiles: { maxBytes: 400_000 },
      }),
    );
    const higherLimit = runIsolated({ rootDir: dir });
    assert.equal(higherLimit.ok, true, JSON.stringify(higherLimit.violations, null, 2));

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({
        largeFiles: { maxBytes: 0 },
      }),
    );
    assert.throws(() => runIsolated({ rootDir: dir }), /largeFiles\.maxBytes/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('red test: no-round-tests fails on review-round test names and allows feature names', () => {
  const dir = makeTempRepo({
    'packages/billing/test/round2.test.ts': 'export const a = 1;\n',
    'tests/round-4.spec.mjs': 'export const b = 2;\n',
    'tests/round_10.test.js': 'export const c = 3;\n',
    'tests/round.test.ts': 'export const d = 4;\n',
    'tests/round-timer.test.ts': 'export const e = 5;\n',
    'tests/allowed/round1.test.ts': 'export const f = 6;\n',
    'repo-guard.json': JSON.stringify({
      roundTests: { allow: ['tests/allowed/**'] },
    }),
  });

  try {
    const result = runIsolated({ rootDir: dir });
    assert.equal(result.ok, false);
    assert.deepEqual(
      result.violations.map((v) => `${v.rule}:${v.file}`).sort(),
      [
        'no-round-tests:packages/billing/test/round2.test.ts',
        'no-round-tests:tests/round-4.spec.mjs',
        'no-round-tests:tests/round_10.test.js',
      ],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('red test: ci-main-only fails on PR, every-branch, and non-main push triggers and allows main, tags, schedules, and dispatch', () => {
  const dir = makeTempRepo({
    '.github/workflows/ci.yml': [
      'name: CI',
      'on:',
      '  push:',
      '    branches:',
      '      - main',
      '    paths-ignore:',
      "      - '**.md'",
      '  workflow_dispatch:',
      '    inputs:',
      '      note:',
      '        description: |',
      '          pull_request:',
      '          push:',
      '  schedule:',
      "    - cron: '0 3 * * *'",
      'jobs:',
      '  check:',
      '    runs-on: ubuntu-latest',
      '',
    ].join('\n'),
    '.github/workflows/release.yaml': 'on:\n  push:\n    tags: ["v*"]\n',
    '.github/workflows/quoted.yml': '"on":\n  push:\n    branches: [\'main\']\n  # pull_request:\n',
    '.github/workflows/bot.yml': 'on:\n  pull_request_target:\n',
    '.github/workflows/pr.yml': 'on:\n  pull_request:\n    paths: ["src/**"]\n  push:\n    branches: [main]\n',
    '.github/workflows/scalar.yml': 'on: push\n',
    '.github/workflows/flow.yml': 'on: [push, pull_request]\n',
    '.github/workflows/sequence.yml': 'on:\n- merge_group\n- workflow_dispatch\n',
    '.github/workflows/feature.yml': 'on:\n  push:\n    branches:\n    - main\n    - "feature/**"\n',
    '.github/workflows/ignore.yml': 'on:\n  push:\n    branches-ignore: [gh-pages]\n',
    '.github/workflows/paths.yml': 'on:\n  push:\n    paths: ["src/**"]\n',
    '.github/workflows/flowmap.yml': 'on: {push: {branches: [main]}}\n',
    '.github/workflows/legacy/old.yml': 'on: pull_request\n',
    '.github/workflows/labeler.yml': 'on: pull_request\n',
    'repo-guard.json': JSON.stringify({
      comments: { enabled: false },
      ciTriggers: { allow: ['.github/workflows/labeler.yml'] },
    }),
  });

  try {
    const result = runIsolated({ rootDir: dir });
    assert.equal(result.ok, false);
    assert.deepEqual(
      result.violations.map((v) => `${v.rule}:${v.file}:${v.line}`).sort(),
      [
        'ci-main-only:.github/workflows/bot.yml:2',
        'ci-main-only:.github/workflows/feature.yml:2',
        'ci-main-only:.github/workflows/flow.yml:1',
        'ci-main-only:.github/workflows/flow.yml:1',
        'ci-main-only:.github/workflows/flowmap.yml:1',
        'ci-main-only:.github/workflows/ignore.yml:2',
        'ci-main-only:.github/workflows/paths.yml:2',
        'ci-main-only:.github/workflows/pr.yml:2',
        'ci-main-only:.github/workflows/scalar.yml:1',
        'ci-main-only:.github/workflows/sequence.yml:2',
      ],
    );
    const prMessage = result.violations.find((v) => v.file === '.github/workflows/pr.yml').message;
    assert.match(prMessage, /pull_request/);
    assert.match(prMessage, /push to main/);
    const featureMessage = result.violations.find(
      (v) => v.file === '.github/workflows/feature.yml',
    ).message;
    assert.match(featureMessage, /feature\/\*\*/);

    for (const name of ['bot', 'pr', 'scalar', 'flow', 'sequence', 'ignore', 'paths', 'flowmap']) {
      rmSync(join(dir, `.github/workflows/${name}.yml`));
    }
    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({
        comments: { enabled: false },
        ciTriggers: { branches: ['main', 'feature/**'], allow: ['**/labeler.yml'] },
      }),
    );
    const customBranches = runIsolated({ rootDir: dir });
    assert.equal(customBranches.ok, true, JSON.stringify(customBranches.violations, null, 2));

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({ comments: { enabled: false }, ciTriggers: { enabled: false } }),
    );
    assert.equal(runIsolated({ rootDir: dir }).ok, true);

    writeFileSync(join(dir, 'repo-guard.json'), JSON.stringify({ ciTriggers: { branches: 'main' } }));
    assert.throws(() => runIsolated({ rootDir: dir }), /ciTriggers\.branches/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('no-blanket-knip-entries rejects blanket wildcards in default directories and respects overrides', () => {
  const dir = makeTempRepo({
    'knip.json': JSON.stringify(
      {
        entry: [
          'src/app/**/*.tsx',
          'scripts/*.{js,mjs}',
          'scripts/*.test.{ts,tsx,mjs,mts}',
          'scripts/fetch-content.mjs',
          'scripts/check-*.mjs',
          'plugins/*.js!',
          '!scripts/ignored.mjs',
          'e2e/*.{ts,mjs}',
          'e2e/*.e2e.ts',
          'e2e/*.config.ts',
        ],
        workspaces: {
          'apps/app': {
            entry: ['scripts/*.ts', 'server/*.mjs', 'src/app/**/*.{ts,tsx}'],
          },
          'packages/cli': {
            entry: '.agents/skills/*/scripts/*.mjs',
          },
        },
      },
      null,
      2,
    ),
    'package.json': JSON.stringify(
      {
        name: 'fixture',
        knip: {
          entry: ['scripts/**', 'bin/*.mjs', '.agents/skills/*/bin/*.ts', 'bin/cli.mjs'],
        },
      },
      null,
      2,
    ),
  });

  try {
    const result = runIsolated({ rootDir: dir });
    assert.equal(result.ok, false);
    assert.deepEqual(
      result.violations.map((v) => `${v.rule}:${v.file}:${v.line}`).sort(),
      [
        'no-blanket-knip-entries:knip.json:10',
        'no-blanket-knip-entries:knip.json:17',
        'no-blanket-knip-entries:knip.json:18',
        'no-blanket-knip-entries:knip.json:23',
        'no-blanket-knip-entries:knip.json:4',
        'no-blanket-knip-entries:knip.json:7',
        'no-blanket-knip-entries:knip.json:8',
        'no-blanket-knip-entries:package.json:5',
        'no-blanket-knip-entries:package.json:6',
        'no-blanket-knip-entries:package.json:7',
      ],
    );

    const scriptViolation = result.violations.find(
      (v) => v.file === 'knip.json' && v.line === 4,
    );
    assert.match(scriptViolation.message, /scripts\/\*\.{js,mjs}/);
    assert.match(scriptViolation.message, /knipEntries\.allow/);

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({
        knipEntries: {
          allow: [
            'scripts/*.{js,mjs}',
            'scripts/check-*.mjs',
            'plugins/*.js',
            'e2e/*.{ts,mjs}',
            'scripts/*.ts',
            'server/*.mjs',
            '.agents/skills/*/scripts/*.mjs',
            'scripts/**',
            'bin/*.mjs',
            '.agents/skills/*/bin/*.ts',
          ],
        },
      }),
    );
    const allowed = runIsolated({ rootDir: dir });
    assert.equal(allowed.ok, true, JSON.stringify(allowed.violations, null, 2));

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({
        knipEntries: {
          dirs: ['scripts'],
          allow: [
            'scripts/*.{js,mjs}',
            'scripts/check-*.mjs',
            'scripts/*.ts',
            '.agents/skills/*/scripts/*.mjs',
            'scripts/**',
          ],
        },
      }),
    );
    const customDirs = runIsolated({ rootDir: dir });
    assert.equal(customDirs.ok, true, JSON.stringify(customDirs.violations, null, 2));

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({ knipEntries: { enabled: false } }),
    );
    assert.equal(runIsolated({ rootDir: dir }).ok, true);

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({ knipEntries: { dirs: 'scripts' } }),
    );
    assert.throws(() => runIsolated({ rootDir: dir }), /knipEntries\.dirs/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('red test: no-blanket-knip-entries rejects prefix-scoped script wildcards by default while allowing tests and explicit paths', () => {
  const dir = makeTempRepo({
    'knip.json': JSON.stringify(
      {
        entry: [
          'scripts/check-*.mjs',
          'scripts/visual-*.{js,mjs}',
          'scripts/check-*',
          'scripts/check-*.test.ts',
          'e2e/*.e2e.ts',
          'scripts/fetch-content.mjs',
        ],
      },
      null,
      2,
    ),
  });

  try {
    const strictRes = runIsolated({ rootDir: dir });
    assert.equal(strictRes.ok, false);
    assert.deepEqual(
      strictRes.violations.map((v) => `${v.rule}:${v.file}:${v.line}`).sort(),
      [
        'no-blanket-knip-entries:knip.json:3',
        'no-blanket-knip-entries:knip.json:4',
        'no-blanket-knip-entries:knip.json:5',
      ],
    );

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({
        knipEntries: {
          allow: ['scripts/check-*.mjs', 'scripts/visual-*.{js,mjs}', 'scripts/check-*'],
        },
      }),
    );
    const allowed = runIsolated({ rootDir: dir });
    assert.equal(allowed.ok, true, JSON.stringify(allowed.violations, null, 2));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('red test: no-unused-env-example catches unread keys across env example files and respects allow, ignore, and whole-word boundaries', () => {
  const dir = makeTempRepo({
    '.env.example': [
      '# OPTIONAL_DEAD=1',
      'DATABASE_URL=postgres://localhost/app',
      'export CI_TOKEN=',
      'DB_PATH=/tmp/data.db',
      'OLD_FLAG=true',
      'ONLY_IN_DOCS=1',
      'ONLY_IN_RENDER=1',
      'ONLY_IN_SKILL=1',
      'SENTRY_ORG=acme',
      '',
    ].join('\n'),
    'apps/app/.env.native-release.example': 'RELEASE_KEY=\nDEAD_RELEASE_KEY=\n',
    'docs/browser-release.env.example': 'DOCKER_PORT=3000\n',
    'fixtures/.env.example': 'FIXTURE_ONLY_KEY=1\n',
    'src/db.ts': 'export const db = process.env.DATABASE_URL;\nexport const p = process.env.CAR_INDEX_DB_PATH;\n',
    'Dockerfile': 'ENV DOCKER_PORT=3000\n',
    '.github/workflows/ci.yml': 'on:\n  push:\n    branches: [main]\njobs:\n  build:\n    env:\n      TOKEN: ${{ secrets.CI_TOKEN }}\n',
    'scripts/release.sh': '#!/usr/bin/env bash\necho "$RELEASE_KEY"\n',
    'README.md': 'Set `ONLY_IN_DOCS` when needed.\n',
    'render.yaml': 'services:\n  - envVars:\n      - key: ONLY_IN_RENDER\n',
    '.agents/skills/verify/scripts/verify.mjs': 'export const x = process.env.ONLY_IN_SKILL;\n',
    'repo-guard.json': JSON.stringify({
      envExample: {
        allow: ['SENTRY_ORG'],
        ignore: ['fixtures/**'],
      },
    }),
  });

  try {
    const result = runIsolated({ rootDir: dir });
    assert.equal(result.ok, false);
    assert.deepEqual(
      result.violations.map((v) => `${v.rule}:${v.file}:${v.line}`).sort(),
      [
        'no-unused-env-example:.env.example:4',
        'no-unused-env-example:.env.example:5',
        'no-unused-env-example:.env.example:6',
        'no-unused-env-example:.env.example:7',
        'no-unused-env-example:.env.example:8',
        'no-unused-env-example:apps/app/.env.native-release.example:2',
      ],
    );
    const dbPathViolation = result.violations.find(
      (v) => v.file === '.env.example' && v.line === 4,
    );
    assert.match(dbPathViolation.message, /DB_PATH/);
    assert.match(dbPathViolation.message, /envExample\.allow/);

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({
        envExample: {
          allow: [
            'SENTRY_ORG',
            'DB_PATH',
            'OLD_FLAG',
            'ONLY_IN_DOCS',
            'ONLY_IN_RENDER',
            'ONLY_IN_SKILL',
            'DEAD_RELEASE_KEY',
          ],
          ignore: ['fixtures/**'],
        },
      }),
    );
    const allowed = runIsolated({ rootDir: dir });
    assert.equal(allowed.ok, true, JSON.stringify(allowed.violations, null, 2));

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({
        envExample: { files: ['docs/*.env.example'] },
      }),
    );
    const scoped = runIsolated({ rootDir: dir });
    assert.equal(scoped.ok, true, JSON.stringify(scoped.violations, null, 2));

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({ envExample: { enabled: false } }),
    );
    assert.equal(runIsolated({ rootDir: dir }).ok, true);

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({ envExample: { allow: 'SENTRY_ORG' } }),
    );
    assert.throws(() => runIsolated({ rootDir: dir }), /envExample\.allow/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('red test: dependency-patches rejects unapproved patch files, manifest entries, and stale allowlist entries', () => {
  const patchBody = 'diff --git a/index.js b/index.js\n-1\n+2\n';
  const dir = makeTempRepo({
    'patches/README.md': '# Patches\n',
    'patches/@scope__pkg@1.0.0.patch': patchBody,
    'patches/stray@1.0.0.patch': patchBody,
    'vendor/custom.patch': patchBody,
    'package.json': JSON.stringify(
      {
        name: 'fixture',
        pnpm: {
          patchedDependencies: {
            '@scope/pkg@1.0.0': './patches/@scope__pkg@1.0.0.patch',
            'custom@1.0.0': 'vendor/custom.patch',
          },
        },
      },
      null,
      2,
    ),
    'pnpm-workspace.yaml': 'packages:\n  - apps/*\npatchedDependencies:\n  ws-pkg@1.0.0: patches/stray@1.0.0.patch\n',
  });

  try {
    const unapproved = runIsolated({ rootDir: dir });
    assert.equal(unapproved.ok, false);
    assert.deepEqual(
      unapproved.violations.map((v) => `${v.rule}:${v.file}:${v.line}`).sort(),
      [
        'dependency-patches:package.json:5',
        'dependency-patches:package.json:6',
        'dependency-patches:patches/@scope__pkg@1.0.0.patch:1',
        'dependency-patches:patches/stray@1.0.0.patch:1',
        'dependency-patches:pnpm-workspace.yaml:4',
      ],
    );
    for (const v of unapproved.violations) {
      assert.match(v.message, /explicit owner approval/i);
      assert.match(v.message, /dependencyPatches\.allow/);
      assert.match(v.message, /pnpm install --frozen-lockfile --lockfile-only --offline/);
    }

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({ dependencyPatches: { allow: [{ path: 'patches/*.patch', reason: 'no globs' }] } }),
    );
    assert.equal(runIsolated({ rootDir: dir }).ok, false);

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({
        dependencyPatches: {
          allow: [
            { path: 'patches/@scope__pkg@1.0.0.patch', package: '@scope/pkg@0.9.0', reason: 'wrong pin' },
            { path: 'patches/stray@1.0.0.patch', reason: 'approved' },
            { path: 'vendor/custom.patch', reason: 'approved' },
          ],
        },
      }),
    );
    assert.deepEqual(
      runIsolated({ rootDir: dir }).violations.map((v) => `${v.rule}:${v.file}:${v.line}`),
      ['dependency-patches:package.json:5'],
    );

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({
        dependencyPatches: {
          allow: [
            { path: 'patches/@scope__pkg@1.0.0.patch', package: '@scope/pkg@1.0.0', reason: 'approved' },
            { path: 'patches/stray@1.0.0.patch', reason: 'approved' },
            { path: 'vendor/custom.patch', reason: 'approved' },
          ],
        },
      }),
    );
    assert.equal(runIsolated({ rootDir: dir }).ok, true);

    rmSync(join(dir, 'vendor/custom.patch'));
    assert.deepEqual(
      runIsolated({ rootDir: dir }).violations.map((v) => `${v.rule}:${v.file}:${v.line}`).sort(),
      ['dependency-patches:package.json:6', 'dependency-patches:repo-guard.json:1'],
    );

    writeFileSync(join(dir, 'repo-guard.json'), JSON.stringify({ dependencyPatches: { enabled: false } }));
    assert.equal(runIsolated({ rootDir: dir }).ok, true);

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({ dependencyPatches: { allow: [{ path: 'patches/a.patch' }] } }),
    );
    assert.throws(() => runIsolated({ rootDir: dir }), /reason/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('red test: executable-skill-bins requires 100755 git mode on shebang scripts in bin and skill dirs', () => {
  const dir = makeTempRepo({
    'bin/good-cli.mjs': '#!/usr/bin/env node\nconsole.log(1);\n',
    'bin/bad-cli.mjs': '#!/usr/bin/env node\nconsole.log(2);\n',
    'bin/unstaged-chmod.sh': '#!/usr/bin/env bash\necho ok\n',
    'bin/indexed-exec-no-disk-bit.sh': '#!/usr/bin/env bash\necho ok\n',
    'bin/README.md': '# bin notes\n',
    '.agents/skills/verify-app/bin/verify-app.mjs': '#!/usr/bin/env node\nconsole.log(3);\n',
    '.agents/skills/verify-app/bin/doctor.yml': 'host: localhost\n',
    '.agents/skills/verify-app/scripts/run.sh': '#!/usr/bin/env bash\necho run\n',
    '.agents/skills/verify-app/scripts/ok.sh': '#!/usr/bin/env bash\necho ok\n',
    '.agents/skills/verify-app/scripts/helper.mjs': 'export const ok = true;\n',
    '.agents/skills/verify-app/lib/util.mjs': '#!/usr/bin/env node\nconsole.log(4);\n',
    'scripts/local.sh': '#!/usr/bin/env bash\necho local\n',
    'scripts/link-target.sh': '#!/usr/bin/env bash\necho target\n',
  });

  try {
    chmodSync(join(dir, 'bin/good-cli.mjs'), 0o755);
    chmodSync(join(dir, 'bin/indexed-exec-no-disk-bit.sh'), 0o755);
    chmodSync(join(dir, '.agents/skills/verify-app/scripts/ok.sh'), 0o755);
    symlinkSync('../scripts/link-target.sh', join(dir, 'bin/linked-tool'));

    execFileSync('git', ['add', '.'], { cwd: dir });

    chmodSync(join(dir, 'bin/unstaged-chmod.sh'), 0o755);
    chmodSync(join(dir, 'bin/indexed-exec-no-disk-bit.sh'), 0o644);
    chmodSync(join(dir, 'scripts/link-target.sh'), 0o755);

    writeFileSync(
      join(dir, '.agents/skills/verify-app/bin/new-untracked.sh'),
      '#!/usr/bin/env bash\necho new\n',
    );

    const result = runIsolated({ rootDir: dir });
    assert.equal(result.ok, false);
    assert.deepEqual(
      result.violations.map((v) => `${v.rule}:${v.file}:${v.line}`).sort(),
      [
        'executable-skill-bins:.agents/skills/verify-app/bin/new-untracked.sh:1',
        'executable-skill-bins:.agents/skills/verify-app/bin/verify-app.mjs:1',
        'executable-skill-bins:.agents/skills/verify-app/scripts/run.sh:1',
        'executable-skill-bins:bin/bad-cli.mjs:1',
        'executable-skill-bins:bin/linked-tool:1',
        'executable-skill-bins:bin/unstaged-chmod.sh:1',
      ],
    );

    const skillBinViolation = result.violations.find(
      (v) => v.file === '.agents/skills/verify-app/bin/verify-app.mjs',
    );
    assert.match(
      skillBinViolation.message,
      /chmod \+x \.agents\/skills\/verify-app\/bin\/verify-app\.mjs/,
    );
    assert.match(
      skillBinViolation.message,
      /git update-index --chmod=\+x \.agents\/skills\/verify-app\/bin\/verify-app\.mjs/,
    );
    assert.match(skillBinViolation.message, /100644/);
    assert.match(skillBinViolation.message, /executableSkillBins\.allow/);

    const linkViolation = result.violations.find((v) => v.file === 'bin/linked-tool');
    assert.match(linkViolation.message, /scripts\/link-target\.sh/);
    assert.match(linkViolation.message, /chmod \+x scripts\/link-target\.sh/);

    execFileSync('git', ['add', 'scripts/link-target.sh'], { cwd: dir });
    const afterLinkFix = runIsolated({ rootDir: dir });
    assert.equal(
      afterLinkFix.violations.some((v) => v.file === 'bin/linked-tool'),
      false,
    );

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({
        executableSkillBins: {
          allow: [
            'bin/bad-cli.mjs',
            'bin/unstaged-chmod.sh',
            '.agents/skills/verify-app/bin/**',
            '.agents/skills/verify-app/scripts/run.sh',
          ],
        },
      }),
    );
    const allowed = runIsolated({ rootDir: dir });
    assert.equal(allowed.ok, true, JSON.stringify(allowed.violations, null, 2));

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({
        executableSkillBins: {
          paths: ['scripts/**'],
        },
      }),
    );
    const customPaths = runIsolated({ rootDir: dir });
    assert.equal(customPaths.ok, false);
    assert.deepEqual(
      customPaths.violations.map((v) => `${v.rule}:${v.file}`),
      ['executable-skill-bins:scripts/local.sh'],
    );

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({ executableSkillBins: { enabled: false } }),
    );
    assert.equal(runIsolated({ rootDir: dir }).ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('executable-skill-bins validates config shape and enforces git index mode from nested rootDir', () => {
  const dir = makeTempRepo({
    'packages/app/bin/run': '#!/usr/bin/env bash\necho run\n',
  });

  try {
    execFileSync('git', ['add', '.'], { cwd: dir });
    chmodSync(join(dir, 'packages/app/bin/run'), 0o755);

    const nestedRes = runIsolated({ rootDir: join(dir, 'packages/app') });
    assert.equal(nestedRes.ok, false);
    assert.deepEqual(
      nestedRes.violations.map((v) => `${v.rule}:${v.file}`),
      ['executable-skill-bins:bin/run'],
    );

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({ executableSkillBins: { paths: 'bin/**' } }),
    );
    assert.throws(() => runIsolated({ rootDir: dir }), /executableSkillBins\.paths/);

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({ executableSkillBins: { allow: 'bin/bad-cli.mjs' } }),
    );
    assert.throws(() => runIsolated({ rootDir: dir }), /executableSkillBins\.allow/);

    writeFileSync(
      join(dir, 'repo-guard.json'),
      JSON.stringify({ executableSkillBins: { enabled: 'yes' } }),
    );
    assert.throws(() => runIsolated({ rootDir: dir }), /executableSkillBins\.enabled/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('red test: executable-skill-bins falls back to stat mode outside a git checkout', () => {
  const dir = mkdtempSync(join(tmpdir(), 'repo-guard-nogit-'));

  try {
    mkdirSync(join(dir, 'bin'), { recursive: true });
    mkdirSync(join(dir, '.agents/skills/verify-app/bin'), { recursive: true });
    writeFileSync(join(dir, 'bin/exec.sh'), '#!/usr/bin/env bash\necho ok\n');
    chmodSync(join(dir, 'bin/exec.sh'), 0o755);
    writeFileSync(join(dir, 'bin/non-exec.sh'), '#!/usr/bin/env bash\necho fail\n');
    chmodSync(join(dir, 'bin/non-exec.sh'), 0o644);
    writeFileSync(
      join(dir, '.agents/skills/verify-app/bin/non-exec.mjs'),
      '#!/usr/bin/env node\nconsole.log(1);\n',
    );
    chmodSync(join(dir, '.agents/skills/verify-app/bin/non-exec.mjs'), 0o644);
    writeFileSync(join(dir, '.agents/skills/verify-app/bin/doctor.yml'), 'ok: true\n');

    const failRes = runIsolated({ rootDir: dir });
    assert.equal(failRes.ok, false);
    assert.deepEqual(
      failRes.violations.map((v) => `${v.rule}:${v.file}:${v.line}`).sort(),
      [
        'executable-skill-bins:.agents/skills/verify-app/bin/non-exec.mjs:1',
        'executable-skill-bins:bin/non-exec.sh:1',
      ],
    );

    chmodSync(join(dir, 'bin/non-exec.sh'), 0o755);
    chmodSync(join(dir, '.agents/skills/verify-app/bin/non-exec.mjs'), 0o755);
    const passRes = runIsolated({ rootDir: dir });
    assert.equal(passRes.ok, true, JSON.stringify(passRes.violations, null, 2));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
