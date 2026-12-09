import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computePnpmPatchHash,
  detectShebangExt,
  findAstroComments,
  findCssComments,
  findJsComments,
  findMarkdownLinks,
  findPythonComments,
  findShellComments,
  findYamlComments,
  parsePnpmLockPatches,
  parsePnpmWorkspacePatches,
} from '../src/scanners.mjs';

test('findJsComments ignores strings, templates, regexes, and shebangs', () => {
  const source = [
    '#!/usr/bin/env node',
    'const url = "https://example.com//path/*not*/";',
    "const single = '// not a comment';",
    'const tpl = `hello // ${"/* still string */"} world`;',
    'const re1 = /\\/\\*[\\s\\S]*?\\*\\//g;',
    'const re2 = /,|;| and | & |\\//;',
    'const re3 = /[/]abc/i;',
    'const div = a / b / c;',
  ].join('\n');

  assert.deepEqual(findJsComments(source), []);
});

test('findJsComments detects line, block, and template-expression comments', () => {
  const source = [
    'const a = 1; // trailing note',
    '/* block note */',
    'const b = `x ${1 + /* inner */ 2}`;',
  ].join('\n');

  const hits = findJsComments(source);
  assert.equal(hits.length, 3);
  assert.deepEqual(
    hits.map((h) => h.line),
    [1, 2, 3],
  );
});

test('findJsComments in JSX mode handles URLs, slashes in JSX text, and JSX comments', () => {
  const clean = [
    'export function View() {',
    '  return (',
    '    <div>',
    '      <span>https://example.com/a/b</span>',
    '      <span>/ root / path</span>',
    '    </div>',
    '  );',
    '}',
  ].join('\n');
  assert.deepEqual(findJsComments(clean, { jsx: true }), []);

  const dirty = 'export const X = () => <div>{/* bad comment */}</div>;\n';
  const hits = findJsComments(dirty, { jsx: true });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].line, 1);
});

test('findCssComments ignores strings and catches CSS and SCSS comments', () => {
  const css = 'a::before { content: "/* keep */"; background: url(https://a.test/x); }\n/* drop */\n';
  const cssHits = findCssComments(css, { allowLineComments: false });
  assert.equal(cssHits.length, 1);
  assert.equal(cssHits[0].line, 2);

  const scss = '$u: "https://a.test";\n// drop scss\n';
  const scssHits = findCssComments(scss, { allowLineComments: true });
  assert.equal(scssHits.length, 1);
  assert.equal(scssHits[0].line, 2);
});

test('findAstroComments detects frontmatter, script, style, HTML, and expression comments', () => {
  const astro = [
    '---',
    'const x = 1; // fm',
    '---',
    '<!-- html -->',
    '<div>{/* expr */}</div>',
    '<style>/* css */</style>',
    '<script>/* js */</script>',
  ].join('\n');

  const hits = findAstroComments(astro);
  assert.deepEqual(
    hits.map((h) => h.line),
    [2, 4, 5, 6, 7],
  );
});

test('findPythonComments ignores strings and shebangs and catches hash comments', () => {
  const py = [
    '#!/usr/bin/env python3',
    'a = "# not a comment"',
    'b = """',
    '# still inside triple quotes',
    '"""',
    'd = f"outer {"# nested quote in f-string"} tail"',
    'c = 1  # real comment',
  ].join('\n');

  const hits = findPythonComments(py);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].line, 7);
});

test('findShellComments ignores shebangs, strings, parameter lengths, and mid-word hashes', () => {
  const sh = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'echo "$# ${#HOME} ${HOME#/*} foo#bar \\#lit"',
    "echo '# single quoted'",
    'echo "# double quoted"',
    'url=https://example.com#section',
    'echo ok # real inline comment',
    '# real full-line comment',
  ].join('\n');

  const hits = findShellComments(sh);
  assert.deepEqual(
    hits.map((h) => h.line),
    [7, 8],
  );
});

test('findShellComments tracks nested quotes in command substitution, param expansion, and ANSI-C quotes', () => {
  assert.deepEqual(findShellComments('msg="$(echo "color #fff")"\n'), []);

  const sh = [
    '#!/usr/bin/env bash',
    'regions="$(echo "$answer" | sed -n \'s/.*"regions":\\[\\([^]]*\\)\\].*/\\1/p\' | tr -d \'"\' | tr \',\' \' \')"',
    'msg="$(echo "color #fff")"',
    'nested="$(echo "$(echo "deep # not a comment")")"',
    'arith="$(( (1 + 2) * 3 ))"',
    'fallback="${VAR:-"a # b"}"',
    'apostrophe="${VAR:-don\'t}"',
    "ansi=$'it\\'s # fine'",
    'multi="$(',
    '  # comment inside command substitution',
    '  echo ok',
    ')"',
    '# trailing comment after command substitution',
  ].join('\n');

  const hits = findShellComments(sh);
  assert.deepEqual(
    hits.map((h) => h.line),
    [10, 13],
  );
});

test('detectShebangExt maps shell, python, and js shebangs and ignores others', () => {
  assert.equal(detectShebangExt('#!/usr/bin/env bash\necho hi\n'), '.sh');
  assert.equal(detectShebangExt('#!/bin/sh -eu\n'), '.sh');
  assert.equal(detectShebangExt('#!/usr/bin/env -S zsh -e\n'), '.sh');
  assert.equal(detectShebangExt('#!/usr/bin/env python3\n'), '.py');
  assert.equal(detectShebangExt('#!/usr/bin/python3.12\n'), '.py');
  assert.equal(detectShebangExt('#!/usr/bin/env -S FOO=1 node\n'), '.js');
  assert.equal(detectShebangExt('#!/usr/bin/env bun\n'), '.js');
  assert.equal(detectShebangExt('#!/usr/bin/env ruby\n'), null);
  assert.equal(detectShebangExt('echo no shebang\n'), null);
});

test('findPythonComments detects module, class, and function docstrings without false positives', () => {
  const py = [
    '#!/usr/bin/env python3',
    '"""Module docstring."""',
    '',
    'class Widget:',
    '    """Class docstring."""',
    '    def compute(',
    '        self,',
    '        x: int,',
    '        y: dict[str, int] = {"a:b": 1},',
    '    ) -> str:',
    '        """Method docstring."""',
    '        return "not a docstring"',
    '',
    '    async def run(self):',
    '        r"""Raw docstring."""',
    '        "not a docstring".upper()',
    '        return 1',
    '',
    'def inline(): "Single-line docstring."; return 1',
    '',
    'def clean():',
    '    "a" + "b"',
    '    f"formatted"',
    '    b"bytes"',
    '    if True:',
    '        "inside if"',
    '    return 1',
  ].join('\n');

  const hits = findPythonComments(py);
  assert.deepEqual(
    hits.map((h) => [h.line, h.kind]),
    [
      [2, 'docstring'],
      [5, 'docstring'],
      [11, 'docstring'],
      [15, 'docstring'],
      [19, 'docstring'],
    ],
  );

  assert.deepEqual(findPythonComments(py, { docstrings: false }), []);
});

test('findPythonComments skips module docstring when __doc__ is referenced in code', () => {
  const cli = [
    '"""CLI usage text."""',
    'import sys',
    '',
    'def helper():',
    '    """Function docstring still caught."""',
    '    return 1',
    '',
    'def main():',
    '    sys.exit(__doc__)',
  ].join('\n');

  const hits = findPythonComments(cli);
  assert.deepEqual(
    hits.map((h) => [h.line, h.kind]),
    [[5, 'docstring']],
  );

  const fakeDocInString = [
    '"""Module docstring."""',
    'x = "__doc__"',
  ].join('\n');
  assert.deepEqual(
    findPythonComments(fakeDocInString).map((h) => h.line),
    [1],
  );
});

test('findYamlComments detects YAML comments while ignoring strings, apostrophes, URLs, and block scalars', () => {
  const yaml = [
    '# full-line comment',
    'appId: com.example.app',
    'url: https://example.com#section',
    'quoted: "# not a comment"',
    "single: '# also not a comment'",
    "apostrophe: Time's up! # real trailing comment",
    'steps:',
    '  - name: Build',
    '    run: | # header comment',
    '      echo "# inside block scalar"',
    '      # still inside block scalar',
    '  - name: Test',
    '    script: >-',
    '      # folded block scalar content',
    '  - name: Done',
    '    # indented comment',
  ].join('\n');

  const hits = findYamlComments(yaml);
  assert.deepEqual(
    hits.map((h) => h.line),
    [1, 6, 9, 16],
  );
});

test('findMarkdownLinks extracts inline, image, nested, angle-bracket, and reference links while skipping code and comments', () => {
  const md = [
    '---',
    'title: Example',
    'ref: [frontmatter](./ignored-frontmatter.md)',
    '---',
    '',
    'See [guide](./docs/guide.md) and ![logo](./assets/logo.png "Logo").',
    'Nested [![badge](./assets/badge.svg)](./docs/nested.md).',
    'Parens [wiki](./docs/foo_(bar).md) and angle [sp](<./docs/my guide.md> \'My Guide\').',
    'Inline code `[ignored](./nope1.md)` and ``[also](./nope2.md)`` and ```inline``` [real](./real.md).',
    'Escaped \\[not-a-link](./nope3.md) and stray ` backtick then [caught](./caught.md).',
    '<!-- [commented](./nope4.md) -->',
    '```markdown',
    '[fenced](./nope5.md)',
    '[fenced-ref]: ./nope6.md',
    '```',
    '~~~~',
    '[tilde-fenced](./nope7.md)',
    '~~~~',
    '> ```',
    '> [quoted-fence](./nope8.md)',
    '> ```',
    '> [quoted-real](./quoted.md)',
    '',
    '[^1]: Footnote with [fn-link](./fn.md)',
    '[prose]: this is not a reference link definition',
    '[ref-one]: ./docs/ref1.md "Ref 1"',
    '[ref-two]:',
    '  <./docs/ref 2.md>',
    '[not-a-link](not a valid bare target)',
  ].join('\n');

  const hits = findMarkdownLinks(md);
  assert.deepEqual(
    hits.map((h) => [h.line, h.kind, h.target]),
    [
      [6, 'inline', './docs/guide.md'],
      [6, 'inline', './assets/logo.png'],
      [7, 'inline', './assets/badge.svg'],
      [7, 'inline', './docs/nested.md'],
      [8, 'inline', './docs/foo_(bar).md'],
      [8, 'inline', './docs/my guide.md'],
      [9, 'inline', './real.md'],
      [10, 'inline', './caught.md'],
      [22, 'inline', './quoted.md'],
      [24, 'inline', './fn.md'],
      [26, 'reference', './docs/ref1.md'],
      [28, 'reference', './docs/ref 2.md'],
    ],
  );
});

test('computePnpmPatchHash normalizes CRLF to LF for both md5-base32 and sha256-hex', () => {
  const lf = 'diff --git a/index.js b/index.js\n--- a/index.js\n+++ b/index.js\n@@ -1 +1 @@\n-a\n+b\n';
  const crlf = lf.replace(/\n/g, '\r\n');
  const h1 = computePnpmPatchHash(lf);
  const h2 = computePnpmPatchHash(crlf);
  assert.equal(h1, h2);
  assert.match(h1, /^[a-z2-7]{26}$/);

  const sha1 = computePnpmPatchHash(lf, 'sha256-hex');
  const sha2 = computePnpmPatchHash(crlf, 'sha256-hex');
  assert.equal(sha1, sha2);
  assert.match(sha1, /^[0-9a-f]{64}$/);
});

test('parsePnpmLockPatches and parsePnpmWorkspacePatches extract patchedDependencies and patch_hash refs', () => {
  const lock = [
    "lockfileVersion: '9.0'",
    '',
    'patchedDependencies:',
    "  '@scope/pkg@1.2.3':",
    '    hash: abcdefghijklmnopqrstuvwxyz',
    '    path: patches/@scope__pkg@1.2.3.patch',
    '  postgres@3.4.9:',
    '    hash: rjzkcbttnqmvs3te6kurbyssfi',
    "    path: 'patches/postgres@3.4.9.patch'",
    '  inline@1.0.0: { hash: mmmmmmmmmmmmmmmmmmmmmmmmmm, path: patches/inline@1.0.0.patch }',
    '',
    'importers:',
    '  .:',
    '    dependencies:',
    '      postgres:',
    '        version: 3.4.9(patch_hash=rjzkcbttnqmvs3te6kurbyssfi)',
    'snapshots:',
    "  '@scope/pkg@1.2.3(patch_hash=abcdefghijklmnopqrstuvwxyz)(peer@1.0.0)': {}",
    '  postgres@3.4.9(patch_hash=rjzkcbttnqmvs3te6kurbyssfi): {}',
    '  legacy@1.0.0_patch_hash=legacyhash123_peer@1.0.0: {}',
    '  # patch_hash=ignoredcommenthash',
  ].join('\n');

  const parsed = parsePnpmLockPatches(lock);
  assert.deepEqual(parsed.entries, [
    {
      pkg: '@scope/pkg@1.2.3',
      hash: 'abcdefghijklmnopqrstuvwxyz',
      hashLine: 5,
      path: 'patches/@scope__pkg@1.2.3.patch',
      pathLine: 6,
      line: 4,
    },
    {
      pkg: 'postgres@3.4.9',
      hash: 'rjzkcbttnqmvs3te6kurbyssfi',
      hashLine: 8,
      path: 'patches/postgres@3.4.9.patch',
      pathLine: 9,
      line: 7,
    },
    {
      pkg: 'inline@1.0.0',
      hash: 'mmmmmmmmmmmmmmmmmmmmmmmmmm',
      hashLine: 10,
      path: 'patches/inline@1.0.0.patch',
      pathLine: 10,
      line: 10,
    },
  ]);
  assert.deepEqual(parsed.patchHashRefs, [
    { hash: 'rjzkcbttnqmvs3te6kurbyssfi', line: 16 },
    { hash: 'abcdefghijklmnopqrstuvwxyz', line: 18 },
    { hash: 'legacyhash123', line: 20 },
  ]);

  const ws = [
    'packages:',
    '  - apps/*',
    'patchedDependencies:',
    "  '@scope/pkg@1.2.3': patches/@scope__pkg@1.2.3.patch",
    '  foo@2.0.0: patches/foo@2.0.0.patch',
  ].join('\n');

  assert.deepEqual(parsePnpmWorkspacePatches(ws), [
    { pkg: '@scope/pkg@1.2.3', rawPath: 'patches/@scope__pkg@1.2.3.patch', line: 4 },
    { pkg: 'foo@2.0.0', rawPath: 'patches/foo@2.0.0.patch', line: 5 },
  ]);
});
