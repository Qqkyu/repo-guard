import { execFileSync } from 'node:child_process';
import { closeSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { extname, posix, relative, resolve } from 'node:path';
import { compileGlobs, matchesAny, normalizePath } from './glob.mjs';
import {
  detectShebangExt,
  findAstroComments,
  findCssComments,
  findJsComments,
  findMarkdownLinks,
  findPythonComments,
  findShellComments,
  findWorkflowTriggers,
  findYamlComments,
  lineNumberAt,
} from './scanners.mjs';

const JS_DIRECTIVE_RE =
  /^[\s*]*(?:eslint-(?:disable|enable)\b|eslint\s|global\s|@ts-(?:expect-error|ignore|nocheck|check)\b|@jest-environment\b|@vitest-environment\b|\/\s*<reference\b|prettier-ignore\b|biome-ignore\b|oxlint-disable\b|(?:istanbul|c8|v8)\s+ignore\b|vite-ignore\b|webpack(?:ChunkName|Ignore)\b)/;

const PY_DIRECTIVE_RE =
  /^\s*(?:noqa\b|type:\s*ignore\b|pylint:|pyright:|mypy:|fmt:\s*(?:off|on)\b|pragma:\s*no\s+cover\b|ruff:|isort:|-\*-\s*coding:|coding[:=])/i;

const SH_DIRECTIVE_RE = /^\s*shellcheck\b/i;

const YAML_DIRECTIVE_RE = /^\s*(?:yaml-language-server:|yamllint\b|prettier-ignore\b)/i;

const DATED_FILENAME_RE =
  /(?:^|[/_.-])202[4-9](?:(?:[-_]?\d{2}){2}(?:$|[/_.-T])|[-_](?:0[1-9]|1[0-2])(?:$|[/_.-]))/;

const ROUND_TEST_RE = /(?:^|\/)round[-_]?\d+\.(?:test|spec)\.[^/]+$/i;

const DEFAULT_LEAK_PATTERNS = [
  { label: 'macOS home path', regex: /(?:^|[\s"'`(=:,;])(\/Users\/[A-Za-z_][A-Za-z0-9_.-]*)/ },
  { label: 'Linux home path', regex: /(?:^|[\s"'`(=:,;])(\/home\/[A-Za-z_][A-Za-z0-9_.-]*)/ },
  { label: 'Windows home path', regex: /C:\\Users\\[A-Za-z_][A-Za-z0-9_.-]*/ },
  {
    label: 'council scratch path',
    regex: /\/tmp\/[A-Za-z0-9_.-]*council[A-Za-z0-9_./-]*/i,
  },
  { label: 'Linear workspace URL', regex: /linear\.app\// },
  { label: 'OpenChamber reference', regex: /\bOpenChamber\b/ },
  { label: 'T3 Code reference', regex: /\bT3 Code\b/ },
];

const BINARY_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.pdf',
  '.zip',
  '.gz',
  '.tar',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.mp3',
  '.mp4',
  '.m4a',
  '.wav',
  '.ogg',
  '.mov',
  '.xlsx',
  '.xls',
  '.sqlite',
  '.db',
  '.bin',
  '.wasm',
]);

function readTextFileSafe(fullPath) {
  const buf = readFileSync(fullPath);
  const sampleLen = Math.min(buf.length, 4096);
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) return null;
  }
  return buf.toString('utf8');
}

function scanCommentsForExt(source, ext, config) {
  if (ext === '.py') {
    return {
      hits: findPythonComments(source, { docstrings: config.comments.pythonDocstrings }),
      directiveRe: PY_DIRECTIVE_RE,
    };
  }
  if (ext === '.sh') return { hits: findShellComments(source), directiveRe: SH_DIRECTIVE_RE };
  if (ext === '.yml' || ext === '.yaml') {
    return { hits: findYamlComments(source), directiveRe: YAML_DIRECTIVE_RE };
  }
  if (ext === '.astro') return { hits: findAstroComments(source), directiveRe: JS_DIRECTIVE_RE };
  if (ext === '.css') {
    return {
      hits: findCssComments(source, { allowLineComments: false }),
      directiveRe: JS_DIRECTIVE_RE,
    };
  }
  if (ext === '.scss') {
    return {
      hits: findCssComments(source, { allowLineComments: true }),
      directiveRe: JS_DIRECTIVE_RE,
    };
  }
  const jsx = ext === '.jsx' || ext === '.tsx';
  return { hits: findJsComments(source, { jsx }), directiveRe: JS_DIRECTIVE_RE };
}

function normalizeCommentText(value) {
  return value.replace(/\r\n/g, '\n').trim();
}

function buildCommentAllowMap(entries) {
  const map = new Map();
  for (const entry of entries ?? []) {
    const file = normalizePath(entry.file);
    let set = map.get(file);
    if (!set) {
      set = new Set();
      map.set(file, set);
    }
    set.add(normalizeCommentText(entry.text));
  }
  return map;
}

export function checkComments(files, rootDir, config) {
  if (!config.comments.enabled) return [];
  const violations = [];
  const allowedExts = new Set(
    [...config.comments.extensions, ...(config.comments.extraExtensions ?? [])].map((e) =>
      e.toLowerCase(),
    ),
  );
  const ignored = compileGlobs(config.comments.ignore);
  const allowedByFile = buildCommentAllowMap(config.comments.allow);

  for (const file of files) {
    const rel = normalizePath(file);
    if (matchesAny(rel, ignored)) continue;
    let ext = extname(rel).toLowerCase();
    let source = null;

    if (allowedExts.has(ext)) {
      source = readTextFileSafe(resolve(rootDir, rel));
      if (source === null) continue;
    } else if (ext === '' && config.comments.checkShebangs) {
      source = readTextFileSafe(resolve(rootDir, rel));
      if (source === null) continue;
      const shebangExt = detectShebangExt(source);
      if (!shebangExt || !allowedExts.has(shebangExt)) continue;
      ext = shebangExt;
    } else {
      continue;
    }

    const { hits, directiveRe } = scanCommentsForExt(source, ext, config);
    const allowedTexts = allowedByFile.get(rel);

    for (const hit of hits) {
      if (hit.kind !== 'docstring' && directiveRe.test(hit.body)) {
        continue;
      }
      if (
        allowedTexts &&
        (allowedTexts.has(normalizeCommentText(hit.body)) ||
          allowedTexts.has(normalizeCommentText(hit.text)))
      ) {
        continue;
      }
      violations.push({
        rule: 'no-comments',
        file: rel,
        line: hit.line,
        message:
          hit.kind === 'docstring'
            ? 'Remove this Python docstring and put the reason in the commit message (or reference __doc__ for CLI help, or add it to comments.allow in repo-guard.json).'
            : 'Remove this code comment and put the reason in the commit message (or add it to comments.allow in repo-guard.json).',
      });
    }
  }

  return violations;
}

export function checkDatedFiles(files, config) {
  if (!config.datedFiles.enabled) return [];
  const violations = [];
  const allowGlobs = compileGlobs(config.datedFiles.allow);

  for (const file of files) {
    const rel = normalizePath(file);
    if (matchesAny(rel, allowGlobs)) continue;
    if (DATED_FILENAME_RE.test(rel)) {
      violations.push({
        rule: 'no-dated-files',
        file: rel,
        line: 1,
        message:
          'Avoid dated filenames in the repository. Put one-off proofs/audits in PR or issue comments, or allowlist legitimate fixtures under datedFiles.allow in repo-guard.json.',
      });
    }
  }

  return violations;
}

function buildForbiddenWordPattern(word) {
  const trimmed = word.trim();
  if (!trimmed) return null;
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const prefix = /^[A-Za-z0-9_]/.test(trimmed) ? '(?<![A-Za-z0-9_])' : '';
  const suffix = /[A-Za-z0-9_]$/.test(trimmed) ? '(?![A-Za-z0-9_])' : '';
  return {
    label: 'forbidden term',
    regex: new RegExp(`${prefix}${escaped}${suffix}`, 'i'),
  };
}

export function checkPersonalLeaks(files, rootDir, config) {
  if (!config.personalLeaks.enabled) return [];
  const violations = [];
  const ignored = compileGlobs(config.personalLeaks.ignore);
  const forbiddenPaths = compileGlobs(config.personalLeaks.forbiddenPaths);

  const forbiddenWordPatterns = (config.personalLeaks.forbiddenWords ?? [])
    .map(buildForbiddenWordPattern)
    .filter(Boolean);

  const extraPatterns = config.personalLeaks.extraPatterns.map((pattern) => {
    try {
      return { label: `pattern /${pattern}/`, regex: new RegExp(pattern) };
    } catch (err) {
      throw new Error(`Invalid regex in personalLeaks.extraPatterns ("${pattern}"): ${err.message}`);
    }
  });
  const patterns = [...DEFAULT_LEAK_PATTERNS, ...forbiddenWordPatterns, ...extraPatterns];

  for (const file of files) {
    const rel = normalizePath(file);
    if (matchesAny(rel, ignored)) continue;

    if (matchesAny(rel, forbiddenPaths)) {
      violations.push({
        rule: 'no-personal-leaks',
        file: rel,
        line: 1,
        message:
          'Remove personal/agent-ops files from the product repository (keep scratch in /tmp and product rules in PRODUCT.md, DESIGN.md, or code).',
      });
      continue;
    }

    const ext = extname(rel).toLowerCase();
    if (BINARY_EXTS.has(ext)) continue;

    const source = readTextFileSafe(resolve(rootDir, rel));
    if (source === null) continue;

    for (const { label, regex } of patterns) {
      const match = regex.exec(source);
      if (match) {
        const snippet = match[1] ?? match[0];
        violations.push({
          rule: 'no-personal-leaks',
          file: rel,
          line: lineNumberAt(source, match.index),
          message: `Found ${label} ("${snippet}"). Remove personal or local-machine references from repository files.`,
        });
      }
    }
  }

  return violations;
}

export function checkAgentsMd(files, rootDir, config) {
  if (!config.agentsMd.enabled) return [];
  const violations = [];
  const targetGlobs = compileGlobs(config.agentsMd.paths);

  for (const file of files) {
    const rel = normalizePath(file);
    if (!matchesAny(rel, targetGlobs)) continue;

    const source = readTextFileSafe(resolve(rootDir, rel));
    if (source === null) continue;

    const lines = source.split(/\r?\n/);
    const effectiveLineCount = lines.length > 0 && lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;

    if (effectiveLineCount > config.agentsMd.maxLines) {
      violations.push({
        rule: 'thin-agents-md',
        file: rel,
        line: config.agentsMd.maxLines + 1,
        message: `${rel} has ${effectiveLineCount} lines (limit: ${config.agentsMd.maxLines}). Move technical details into code, scripts, or tests and keep agent rule files to repo process only.`,
      });
    }

    if (config.agentsMd.forbidCodeBlocks) {
      for (let i = 0; i < lines.length; i++) {
        if (/^\s*```/.test(lines[i])) {
          violations.push({
            rule: 'thin-agents-md',
            file: rel,
            line: i + 1,
            message: `Remove fenced code blocks from ${rel}. Keep CLI commands and recipes in package.json, scripts, or README.md.`,
          });
          break;
        }
      }
    }
  }

  return violations;
}

export function checkLargeFiles(files, rootDir, config) {
  if (!config.largeFiles.enabled) return [];
  const violations = [];
  const allowGlobs = compileGlobs(config.largeFiles.allow);

  for (const file of files) {
    const rel = normalizePath(file);
    if (matchesAny(rel, allowGlobs)) continue;
    let size;
    try {
      size = statSync(resolve(rootDir, rel)).size;
    } catch {
      continue;
    }
    if (size > config.largeFiles.maxBytes) {
      violations.push({
        rule: 'no-large-files',
        file: rel,
        line: 1,
        message: `${rel} is ${size} bytes (limit: ${config.largeFiles.maxBytes}). Trim fixtures or move generated media/caches out of git, or allowlist genuine runtime assets under largeFiles.allow in repo-guard.json.`,
      });
    }
  }

  return violations;
}

export function checkRoundTests(files, config) {
  if (!config.roundTests.enabled) return [];
  const violations = [];
  const allowGlobs = compileGlobs(config.roundTests.allow);

  for (const file of files) {
    const rel = normalizePath(file);
    if (matchesAny(rel, allowGlobs)) continue;
    if (ROUND_TEST_RE.test(rel)) {
      violations.push({
        rule: 'no-round-tests',
        file: rel,
        line: 1,
        message:
          'Name tests after the behavior or feature they verify, not after a review round. Merge regressions into feature-named suites (or allowlist under roundTests.allow in repo-guard.json).',
      });
    }
  }

  return violations;
}

function extractRelativeMarkdownTarget(rawTarget) {
  const trimmed = rawTarget.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('#') || trimmed.startsWith('/')) return null;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed)) return null;
  const cutoff = trimmed.search(/[?#]/);
  const pathOnly = cutoff === -1 ? trimmed : trimmed.slice(0, cutoff);
  if (!pathOnly) return null;
  try {
    return decodeURIComponent(pathOnly);
  } catch {
    return pathOnly;
  }
}

export function checkMarkdownLinks(files, rootDir, config, allFiles = files) {
  if (!config.markdownLinks.enabled) return [];
  const violations = [];
  const allowedExts = new Set(config.markdownLinks.extensions.map((e) => e.toLowerCase()));
  const ignored = compileGlobs(config.markdownLinks.ignore);

  const repoFiles = new Set();
  const repoDirs = new Set(['.']);
  for (const file of allFiles) {
    const normalized = normalizePath(file);
    repoFiles.add(normalized);
    let dir = posix.dirname(normalized);
    while (dir && dir !== '.' && !repoDirs.has(dir)) {
      repoDirs.add(dir);
      dir = posix.dirname(dir);
    }
  }

  for (const file of files) {
    const rel = normalizePath(file);
    if (matchesAny(rel, ignored)) continue;
    if (!allowedExts.has(extname(rel).toLowerCase())) continue;

    const source = readTextFileSafe(resolve(rootDir, rel));
    if (source === null) continue;

    const sourceDir = posix.dirname(rel);
    const hits = findMarkdownLinks(source);

    for (const hit of hits) {
      const decoded = extractRelativeMarkdownTarget(hit.target);
      if (decoded === null) continue;

      if (decoded.startsWith('/')) {
        violations.push({
          rule: 'no-broken-links',
          file: rel,
          line: hit.line,
          message: `Broken relative link "${hit.target}". Update or remove the link, or ignore the file under markdownLinks.ignore in repo-guard.json.`,
        });
        continue;
      }

      const expectsDir = decoded.endsWith('/');
      let resolved = posix.normalize(posix.join(sourceDir, decoded));
      if (resolved.length > 1 && resolved.endsWith('/')) {
        resolved = resolved.slice(0, -1);
      }

      if (resolved === '..' || resolved.startsWith('../')) {
        violations.push({
          rule: 'no-broken-links',
          file: rel,
          line: hit.line,
          message: `Broken relative link "${hit.target}" escapes the repository root. Point to a repository file or remove the link.`,
        });
        continue;
      }

      const exists = expectsDir
        ? repoDirs.has(resolved)
        : repoFiles.has(resolved) || repoDirs.has(resolved);

      if (!exists) {
        violations.push({
          rule: 'no-broken-links',
          file: rel,
          line: hit.line,
          message: `Broken relative link "${hit.target}" (resolved to "${resolved}"). Update or remove the link, or ignore the file under markdownLinks.ignore in repo-guard.json.`,
        });
      }
    }
  }

  return violations;
}

const WORKFLOW_FILE_RE = /^\.github\/workflows\/[^/]+\.ya?ml$/;

const CI_RULE = 'CI runs only on push to main and workflow_dispatch';

function ciTriggerProblem(trigger, allowedBranches) {
  if (trigger.unreadable) {
    return 'repo-guard cannot read a flow-style "on: {...}" block. Rewrite the triggers in block style.';
  }
  const { event } = trigger;
  if (event.startsWith('pull_request') || event === 'merge_group') {
    return `${CI_RULE}. Remove the "${event}" trigger and rely on the local check script before merging.`;
  }
  if (event !== 'push') return null;
  if (trigger.branchesIgnore) {
    return `${CI_RULE}. Replace "branches-ignore" with "branches: [${allowedBranches.join(', ')}]".`;
  }
  if (trigger.branches !== null) {
    const extra = trigger.branches.filter((branch) => !allowedBranches.includes(branch));
    if (extra.length === 0) return null;
    return `${CI_RULE}. Remove ${extra.map((b) => `"${b}"`).join(', ')} from push.branches.`;
  }
  if (trigger.tagsOnly) return null;
  return `${CI_RULE}. This push trigger runs on every branch; add "branches: [${allowedBranches.join(', ')}]".`;
}

export function checkCiTriggers(files, rootDir, config) {
  if (!config.ciTriggers.enabled) return [];
  const violations = [];
  const allowGlobs = compileGlobs(config.ciTriggers.allow);

  for (const file of files) {
    const rel = normalizePath(file);
    if (!WORKFLOW_FILE_RE.test(rel) || matchesAny(rel, allowGlobs)) continue;
    const source = readTextFileSafe(resolve(rootDir, rel));
    if (source === null) continue;
    for (const trigger of findWorkflowTriggers(source)) {
      const problem = ciTriggerProblem(trigger, config.ciTriggers.branches);
      if (!problem) continue;
      violations.push({
        rule: 'ci-main-only',
        file: rel,
        line: trigger.line,
        message: `${problem} Allowlist deliberate exceptions under ciTriggers.allow in repo-guard.json.`,
      });
    }
  }

  return violations;
}

const KNIP_JSON_RE = /(?:^|\/)\.?knip\.json$/;
const PACKAGE_JSON_RE = /(?:^|\/)package\.json$/;
const BLANKET_EXT_RE = /^(?:\*|[A-Za-z0-9]+|\{[A-Za-z0-9]+(?:,[A-Za-z0-9]+)*\})$/;
const PREFIX_BLANKET_LEAF_RE =
  /^[A-Za-z0-9_-]+\*(?:\.(?:\*|[A-Za-z0-9]+|\{[A-Za-z0-9]+(?:,[A-Za-z0-9]+)*\}))?$/;

function normalizeKnipEntryPattern(raw) {
  return raw.trim().replace(/!$/, '').replace(/^\.\//, '');
}

function isBlanketKnipEntry(raw, dirSet) {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('!')) return false;
  const normalized = normalizeKnipEntryPattern(trimmed).replace(/\/+$/, '');
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length < 2) return false;
  const leaf = segments[segments.length - 1];
  const isBlanketLeaf =
    leaf === '*' ||
    leaf === '**' ||
    (leaf.startsWith('*.') && BLANKET_EXT_RE.test(leaf.slice(2))) ||
    PREFIX_BLANKET_LEAF_RE.test(leaf);
  if (!isBlanketLeaf) return false;
  const parents = segments.slice(0, -1);
  if (parents[parents.length - 1] === '__tests__') return false;
  return parents.some((seg) => dirSet.has(seg.toLowerCase()));
}

function collectKnipEntryValues(knipObj) {
  const entries = [];
  const pushEntryField = (value) => {
    if (typeof value === 'string') {
      entries.push(value);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string') entries.push(item);
      }
    }
  };
  pushEntryField(knipObj.entry);
  if (knipObj.workspaces && typeof knipObj.workspaces === 'object' && !Array.isArray(knipObj.workspaces)) {
    for (const ws of Object.values(knipObj.workspaces)) {
      if (ws && typeof ws === 'object' && !Array.isArray(ws)) {
        pushEntryField(ws.entry);
      }
    }
  }
  return entries;
}

function findJsonValueStringLines(source) {
  const map = new Map();
  const len = source.length;
  let i = 0;
  while (i < len) {
    if (source[i] !== '"') {
      i++;
      continue;
    }
    const start = i;
    i++;
    while (i < len && source[i] !== '"') {
      if (source[i] === '\\') {
        i += 2;
        continue;
      }
      i++;
    }
    if (i >= len) break;
    const end = i + 1;
    i = end;
    let look = end;
    while (look < len && (source[look] === ' ' || source[look] === '\t' || source[look] === '\r' || source[look] === '\n')) {
      look++;
    }
    if (source[look] === ':') continue;
    let decoded;
    try {
      decoded = JSON.parse(source.slice(start, end));
    } catch {
      continue;
    }
    let list = map.get(decoded);
    if (!list) {
      list = [];
      map.set(decoded, list);
    }
    list.push(lineNumberAt(source, start));
  }
  return map;
}

export function checkKnipEntries(files, rootDir, config) {
  if (!config.knipEntries.enabled) return [];
  const violations = [];
  const dirSet = new Set(config.knipEntries.dirs.map((d) => d.trim().toLowerCase()).filter(Boolean));
  if (dirSet.size === 0) return [];
  const allowed = new Set(config.knipEntries.allow.map(normalizeKnipEntryPattern));

  for (const file of files) {
    const rel = normalizePath(file);
    const isKnipJson = KNIP_JSON_RE.test(rel);
    const isPkgJson = !isKnipJson && PACKAGE_JSON_RE.test(rel);
    if (!isKnipJson && !isPkgJson) continue;

    const source = readTextFileSafe(resolve(rootDir, rel));
    if (source === null) continue;

    let parsed;
    try {
      parsed = JSON.parse(source);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;

    const knipObj = isPkgJson ? parsed.knip : parsed;
    if (!knipObj || typeof knipObj !== 'object' || Array.isArray(knipObj)) continue;

    const entries = collectKnipEntryValues(knipObj);
    if (entries.length === 0) continue;

    const linesByValue = findJsonValueStringLines(source);
    const usedCounts = new Map();

    for (const rawPattern of entries) {
      const normalized = normalizeKnipEntryPattern(rawPattern);
      const count = usedCounts.get(rawPattern) ?? 0;
      usedCounts.set(rawPattern, count + 1);
      if (allowed.has(normalized) || !isBlanketKnipEntry(rawPattern, dirSet)) continue;
      const lines = linesByValue.get(rawPattern);
      const line = lines ? (lines[count] ?? lines[lines.length - 1]) : 1;
      violations.push({
        rule: 'no-blanket-knip-entries',
        file: rel,
        line,
        message: `Avoid blanket wildcard "${rawPattern}" in Knip entry config; it hides dead files and unused helper exports. List actual entrypoints explicitly (or allowlist deliberate exceptions under knipEntries.allow in repo-guard.json).`,
      });
    }
  }

  return violations;
}

const ENV_KEY_LINE_RE = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/;
const ENV_FILE_RE = /(?:^|\/)(?:\.env(?:\.[^/]+)?|[^/]+\.env(?:\.[^/]+)?)$/i;
const ENV_NON_READER_RE = /(?:^|\/)(?:render\.ya?ml|repo-guard\.json)$|^\.agents\//i;
const ENV_DOC_EXTS = new Set(['.md', '.mdx']);

export function checkEnvExample(files, rootDir, config) {
  if (!config.envExample.enabled) return [];
  const fileGlobs = compileGlobs(config.envExample.files);
  const ignoreGlobs = compileGlobs(config.envExample.ignore);
  const allowSet = new Set(
    (config.envExample.allow ?? []).map((key) => key.trim()).filter(Boolean),
  );

  const declarations = [];
  const pending = new Map();

  for (const file of files) {
    const rel = normalizePath(file);
    if (!matchesAny(rel, fileGlobs) || matchesAny(rel, ignoreGlobs)) continue;
    const source = readTextFileSafe(resolve(rootDir, rel));
    if (source === null) continue;

    const seenInFile = new Set();
    const lines = source.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const match = ENV_KEY_LINE_RE.exec(lines[i]);
      if (!match) continue;
      const key = match[1];
      if (allowSet.has(key) || seenInFile.has(key)) continue;
      seenInFile.add(key);
      declarations.push({ file: rel, line: i + 1, key });
      if (!pending.has(key)) {
        pending.set(key, new RegExp(`(?<![A-Za-z0-9_])${key}(?![A-Za-z0-9_])`));
      }
    }
  }

  if (pending.size === 0) return [];

  for (const file of files) {
    if (pending.size === 0) break;
    const rel = normalizePath(file);
    if (matchesAny(rel, fileGlobs) || ENV_FILE_RE.test(rel) || ENV_NON_READER_RE.test(rel)) {
      continue;
    }
    const ext = extname(rel).toLowerCase();
    if (BINARY_EXTS.has(ext) || ENV_DOC_EXTS.has(ext)) continue;

    const source = readTextFileSafe(resolve(rootDir, rel));
    if (source === null) continue;

    for (const [key, regex] of pending) {
      if (regex.test(source)) {
        pending.delete(key);
      }
    }
  }

  const violations = [];
  for (const decl of declarations) {
    if (!pending.has(decl.key)) continue;
    violations.push({
      rule: 'no-unused-env-example',
      file: decl.file,
      line: decl.line,
      message: `Environment variable "${decl.key}" in ${decl.file} is not referenced in repository code, scripts, or config. Remove it or allowlist implicitly read SDK keys under envExample.allow in repo-guard.json.`,
    });
  }

  return violations;
}

const PATCH_FILE_RE = /(?:^|\/)patches\/.+\.patch$/i;
const PNPM_WORKSPACE_RE = /(?:^|\/)pnpm-workspace\.ya?ml$/;
const WS_PATCH_LINE_RE = /^(?:'([^']*(?:''[^']*)*)'|"([^"\\]*(?:\\.[^"\\]*)*)"|([^:\s][^:]*?))\s*:\s*(.+)$/;
const PATCH_APPROVAL_HINT =
  'Patching dependencies requires explicit owner approval; remove the patch or allowlist it under dependencyPatches.allow in repo-guard.json (and run "pnpm install --frozen-lockfile --lockfile-only --offline" in your check script to verify patch hashes).';

function resolvePatchPath(baseDir, rawPath) {
  const cleaned = String(rawPath).replace(/\\/g, '/').trim();
  if (!cleaned || cleaned.startsWith('/') || /^[A-Za-z]:\//.test(cleaned)) {
    return { path: cleaned, escapes: true };
  }
  const joined =
    baseDir === '.' ? posix.normalize(cleaned) : posix.normalize(posix.join(baseDir, cleaned));
  if (joined === '.' || joined === '..' || joined.startsWith('../')) {
    return { path: joined, escapes: true };
  }
  return { path: normalizePath(joined), escapes: false };
}

function fileExists(rootDir, relPath) {
  try {
    return statSync(resolve(rootDir, relPath)).isFile();
  } catch {
    return false;
  }
}

function collectManifestPatches(rel, source) {
  if (PACKAGE_JSON_RE.test(rel)) {
    let parsed;
    try {
      parsed = JSON.parse(source);
    } catch {
      return [];
    }
    const patched = parsed?.pnpm?.patchedDependencies;
    if (!patched || typeof patched !== 'object' || Array.isArray(patched)) return [];
    const blockStart = source.indexOf('"patchedDependencies"');
    return Object.entries(patched).map(([pkg, rawPath]) => {
      const idx = blockStart === -1 ? -1 : source.indexOf(JSON.stringify(pkg), blockStart);
      return { pkg, rawPath, line: idx === -1 ? 1 : lineNumberAt(source, idx) };
    });
  }
  if (!PNPM_WORKSPACE_RE.test(rel)) return [];
  const entries = [];
  const lines = source.split('\n');
  let inBlock = false;
  let entryIndent = null;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].endsWith('\r') ? lines[i].slice(0, -1) : lines[i];
    const trimmed = raw.trimStart();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = raw.length - trimmed.length;
    if (inBlock) {
      if (indent === 0) break;
      if (entryIndent === null) entryIndent = indent;
      if (indent !== entryIndent) continue;
      const m = WS_PATCH_LINE_RE.exec(trimmed);
      if (!m) continue;
      const pkg = m[1] !== undefined ? m[1].replace(/''/g, "'") : m[2] !== undefined ? m[2] : m[3].trimEnd();
      const rawPath = m[4].replace(/\s+#.*$/, '').trim().replace(/^(["'])(.*)\1$/, '$2');
      entries.push({ pkg, rawPath, line: i + 1 });
    } else if (indent === 0 && /^(?:patchedDependencies|'patchedDependencies'|"patchedDependencies")\s*:\s*(?:#.*)?$/.test(trimmed)) {
      inBlock = true;
    }
  }
  return entries;
}

export function checkDependencyPatches(files, rootDir, config) {
  if (!config.dependencyPatches.enabled) return [];
  const violations = [];
  const push = (file, line, message) => violations.push({ rule: 'dependency-patches', file, line, message });
  const allowEntries = config.dependencyPatches.allow ?? [];
  const allowedPaths = new Set(allowEntries.map((entry) => entry.path));
  const isAllowed = (pkg, patchPath) =>
    allowEntries.some(
      (entry) => entry.path === patchPath && (entry.package === undefined || entry.package === pkg),
    );

  for (const file of files) {
    const rel = normalizePath(file);
    if (PATCH_FILE_RE.test(rel) && !allowedPaths.has(rel)) {
      push(rel, 1, `Unapproved dependency patch file "${rel}". ${PATCH_APPROVAL_HINT}`);
    }

    if (!PACKAGE_JSON_RE.test(rel) && !PNPM_WORKSPACE_RE.test(rel)) continue;
    const source = readTextFileSafe(resolve(rootDir, rel));
    if (source === null) continue;
    const baseDir = posix.dirname(rel);

    for (const { pkg, rawPath, line } of collectManifestPatches(rel, source)) {
      if (typeof rawPath !== 'string' || !rawPath.trim()) {
        push(rel, line, `Invalid patchedDependencies path for "${pkg}". ${PATCH_APPROVAL_HINT}`);
        continue;
      }
      const resolved = resolvePatchPath(baseDir, rawPath);
      if (resolved.escapes || !isAllowed(pkg, resolved.path)) {
        push(rel, line, `Unapproved dependency patch "${pkg}" -> "${resolved.path}". ${PATCH_APPROVAL_HINT}`);
      } else if (!fileExists(rootDir, resolved.path)) {
        push(
          rel,
          line,
          `Allowlisted dependency patch "${pkg}" points to missing file "${resolved.path}". Restore the file or remove the patch entry.`,
        );
      }
    }
  }

  for (const entry of allowEntries) {
    if (!fileExists(rootDir, entry.path)) {
      push(
        'repo-guard.json',
        1,
        `Stale dependencyPatches.allow entry "${entry.path}" points to a missing file. Remove it from repo-guard.json.`,
      );
    }
  }

  return violations;
}

function hasShebang(fullPath) {
  let fd;
  try {
    fd = openSync(fullPath, 'r');
    const buf = Buffer.alloc(2);
    const bytesRead = readSync(fd, buf, 0, 2, 0);
    return bytesRead === 2 && buf[0] === 0x23 && buf[1] === 0x21;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function isExecutableOnDisk(fullPath) {
  try {
    return (statSync(fullPath).mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

function readGitIndexModes(rootDir) {
  try {
    const out = execFileSync('git', ['ls-files', '-s', '-z'], {
      cwd: rootDir,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const modes = new Map();
    for (const entry of out.split('\0')) {
      if (!entry) continue;
      const tab = entry.indexOf('\t');
      if (tab === -1) continue;
      const [mode, , stage] = entry.slice(0, tab).split(' ');
      const filePath = normalizePath(entry.slice(tab + 1));
      if (stage === '0' || stage === '2' || !modes.has(filePath)) {
        modes.set(filePath, mode);
      }
    }
    return modes;
  } catch {
    return null;
  }
}

function safeRealpath(targetPath) {
  try {
    return realpathSync(targetPath);
  } catch {
    return null;
  }
}

function resolveTrackedTarget(rel, full, rootReal, gitModes) {
  const mode = gitModes.get(rel);
  if (mode !== '120000') return { rel, mode };
  if (!rootReal) return { rel, mode: undefined };
  const targetReal = safeRealpath(full);
  if (!targetReal) return { rel, mode: undefined };
  const targetRel = normalizePath(relative(rootReal, targetReal));
  if (
    targetRel &&
    targetRel !== '..' &&
    !targetRel.startsWith('../') &&
    gitModes.has(targetRel)
  ) {
    return { rel: targetRel, mode: gitModes.get(targetRel) };
  }
  return { rel, mode: undefined };
}

export function checkExecutableSkillBins(files, rootDir, config) {
  if (!config.executableSkillBins.enabled) return [];
  const targetGlobs = compileGlobs(config.executableSkillBins.paths);
  const allowGlobs = compileGlobs(config.executableSkillBins.allow);

  const candidates = [];
  for (const file of files) {
    const rel = normalizePath(file);
    if (!matchesAny(rel, targetGlobs) || matchesAny(rel, allowGlobs)) continue;
    const full = resolve(rootDir, rel);
    if (!hasShebang(full)) continue;
    candidates.push({ rel, full });
  }

  if (candidates.length === 0) return [];

  const gitModes = readGitIndexModes(rootDir);
  const rootReal = gitModes ? safeRealpath(rootDir) : null;
  const checkDiskBit = process.platform !== 'win32';
  const violations = [];

  for (const { rel, full } of candidates) {
    if (gitModes !== null && gitModes.has(rel)) {
      const resolved = resolveTrackedTarget(rel, full, rootReal, gitModes);
      if (resolved.mode !== undefined) {
        if (resolved.mode !== '100755') {
          const targetLabel =
            resolved.rel === rel ? rel : `${rel} (target ${resolved.rel})`;
          violations.push({
            rule: 'executable-skill-bins',
            file: rel,
            line: 1,
            message: `Shebang script ${targetLabel} has git mode ${resolved.mode} (expected 100755). Run "chmod +x ${resolved.rel}" and stage it, or run "git update-index --chmod=+x ${resolved.rel}" (or allowlist under executableSkillBins.allow in repo-guard.json).`,
          });
        }
        continue;
      }
    }

    if (checkDiskBit && !isExecutableOnDisk(full)) {
      violations.push({
        rule: 'executable-skill-bins',
        file: rel,
        line: 1,
        message: `Shebang script ${rel} is not executable. Run "chmod +x ${rel}" (or allowlist under executableSkillBins.allow in repo-guard.json).`,
      });
    }
  }

  return violations;
}
