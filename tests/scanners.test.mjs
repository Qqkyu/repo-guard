import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findAstroComments,
  findCssComments,
  findJsComments,
  findPythonComments,
  findShellComments,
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
    'c = 1  # real comment',
  ].join('\n');

  const hits = findPythonComments(py);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].line, 6);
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
