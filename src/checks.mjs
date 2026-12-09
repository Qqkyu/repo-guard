import { readFileSync, statSync } from 'node:fs';
import { extname, posix, resolve } from 'node:path';
import { compileGlobs, matchesAny, normalizePath } from './glob.mjs';
import {
  computePnpmPatchHash,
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
  parsePnpmLockPatches,
  parsePnpmWorkspacePatches,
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
const PNPM_LOCK_RE = /(?:^|\/)pnpm-lock\.yaml$/;
const PNPM_WORKSPACE_RE = /(?:^|\/)pnpm-workspace\.ya?ml$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

function resolveRepoRelativePath(baseDir, rawPath) {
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

function findPatchedDependencyKeyLines(source) {
  const lines = new Map();
  const stack = [];
  const len = source.length;
  let i = 0;

  while (i < len) {
    const ch = source[i];

    if (ch === '"') {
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
      while (
        look < len &&
        (source[look] === ' ' ||
          source[look] === '\t' ||
          source[look] === '\r' ||
          source[look] === '\n')
      ) {
        look++;
      }
      const isKey = source[look] === ':';
      const top = stack[stack.length - 1];
      if (isKey && top && top.kind === 'object') {
        let decoded;
        try {
          decoded = JSON.parse(source.slice(start, end));
        } catch {
          continue;
        }
        top.pendingKey = decoded;
        if (
          stack.length === 3 &&
          stack[0].kind === 'object' &&
          stack[0].activeKey === 'pnpm' &&
          stack[1].kind === 'object' &&
          stack[1].activeKey === 'patchedDependencies'
        ) {
          lines.set(decoded, lineNumberAt(source, start));
        }
      }
      continue;
    }

    if (ch === '{') {
      const top = stack[stack.length - 1];
      if (top && top.kind === 'object' && top.pendingKey !== null) {
        top.activeKey = top.pendingKey;
        top.pendingKey = null;
      }
      stack.push({ kind: 'object', pendingKey: null, activeKey: null });
      i++;
      continue;
    }

    if (ch === '[') {
      const top = stack[stack.length - 1];
      if (top && top.kind === 'object' && top.pendingKey !== null) {
        top.activeKey = top.pendingKey;
        top.pendingKey = null;
      }
      stack.push({ kind: 'array' });
      i++;
      continue;
    }

    if (ch === '}' || ch === ']') {
      stack.pop();
      const top = stack[stack.length - 1];
      if (top && top.kind === 'object') {
        top.activeKey = null;
        top.pendingKey = null;
      }
      i++;
      continue;
    }

    if (ch === ',') {
      const top = stack[stack.length - 1];
      if (top && top.kind === 'object') {
        top.activeKey = null;
        top.pendingKey = null;
      }
      i++;
      continue;
    }

    i++;
  }

  return lines;
}

function readPatchFileUtf8(rootDir, relPath) {
  const full = resolve(rootDir, relPath);
  try {
    if (!statSync(full).isFile()) return null;
    return readFileSync(full, 'utf8');
  } catch {
    return null;
  }
}

export function checkDependencyPatches(files, rootDir, config, allFiles = files) {
  if (!config.dependencyPatches.enabled) return [];
  const violations = [];
  const allowEntries = config.dependencyPatches.allow ?? [];
  const allowedPaths = new Set(allowEntries.map((entry) => entry.path));

  const isDeclarationAllowed = (pkg, patchPath) =>
    allowEntries.some(
      (entry) =>
        entry.path === patchPath && (entry.package === undefined || entry.package === pkg),
    );

  const manifestsByDir = new Map();
  const getManifestMap = (baseDir) => {
    let map = manifestsByDir.get(baseDir);
    if (!map) {
      map = new Map();
      manifestsByDir.set(baseDir, map);
    }
    return map;
  };

  for (const file of files) {
    const rel = normalizePath(file);
    if (PATCH_FILE_RE.test(rel) && !allowedPaths.has(rel)) {
      violations.push({
        rule: 'dependency-patches',
        file: rel,
        line: 1,
        message: `Unapproved dependency patch file "${rel}". Patching dependencies requires explicit owner approval; remove the patch or allowlist it under dependencyPatches.allow in repo-guard.json.`,
      });
    }

    if (PACKAGE_JSON_RE.test(rel)) {
      const source = readTextFileSafe(resolve(rootDir, rel));
      if (source === null) continue;
      let parsed;
      try {
        parsed = JSON.parse(source);
      } catch {
        continue;
      }
      const patchedDeps = parsed?.pnpm?.patchedDependencies;
      if (!patchedDeps || typeof patchedDeps !== 'object' || Array.isArray(patchedDeps)) {
        continue;
      }
      const baseDir = posix.dirname(rel);
      const manifestMap = getManifestMap(baseDir);
      const keyLines = findPatchedDependencyKeyLines(source);

      for (const [pkg, rawPath] of Object.entries(patchedDeps)) {
        const line = keyLines.get(pkg) ?? 1;
        if (typeof rawPath !== 'string' || !rawPath.trim()) {
          violations.push({
            rule: 'dependency-patches',
            file: rel,
            line,
            message: `Invalid pnpm.patchedDependencies path for "${pkg}". Patching dependencies requires explicit owner approval and a valid relative patch path allowlisted under dependencyPatches.allow in repo-guard.json.`,
          });
          continue;
        }
        const resolved = resolveRepoRelativePath(baseDir, rawPath);
        const allowed = !resolved.escapes && isDeclarationAllowed(pkg, resolved.path);
        const record = {
          pkg,
          patchPath: resolved.path,
          escapes: resolved.escapes,
          line,
          file: rel,
          allowed,
          missingFile: false,
        };
        manifestMap.set(pkg, record);

        if (!allowed) {
          violations.push({
            rule: 'dependency-patches',
            file: rel,
            line,
            message: `Unapproved dependency patch "${pkg}" -> "${resolved.path}". Patching dependencies requires explicit owner approval; remove the patch or allowlist it under dependencyPatches.allow in repo-guard.json.`,
          });
        } else if (readPatchFileUtf8(rootDir, resolved.path) === null) {
          record.missingFile = true;
          violations.push({
            rule: 'dependency-patches',
            file: rel,
            line,
            message: `Allowlisted dependency patch "${pkg}" points to missing file "${resolved.path}". Restore the patch file or remove the entry and run "pnpm install --lockfile-only".`,
          });
        }
      }
      continue;
    }

    if (PNPM_WORKSPACE_RE.test(rel)) {
      const source = readTextFileSafe(resolve(rootDir, rel));
      if (source === null) continue;
      const wsEntries = parsePnpmWorkspacePatches(source);
      if (wsEntries.length === 0) continue;
      const baseDir = posix.dirname(rel);
      const manifestMap = getManifestMap(baseDir);

      for (const entry of wsEntries) {
        const resolved = resolveRepoRelativePath(baseDir, entry.rawPath);
        const allowed = !resolved.escapes && isDeclarationAllowed(entry.pkg, resolved.path);
        const record = {
          pkg: entry.pkg,
          patchPath: resolved.path,
          escapes: resolved.escapes,
          line: entry.line,
          file: rel,
          allowed,
          missingFile: false,
        };
        manifestMap.set(entry.pkg, record);

        if (!allowed) {
          violations.push({
            rule: 'dependency-patches',
            file: rel,
            line: entry.line,
            message: `Unapproved dependency patch "${entry.pkg}" -> "${resolved.path}". Patching dependencies requires explicit owner approval; remove the patch or allowlist it under dependencyPatches.allow in repo-guard.json.`,
          });
        } else if (readPatchFileUtf8(rootDir, resolved.path) === null) {
          record.missingFile = true;
          violations.push({
            rule: 'dependency-patches',
            file: rel,
            line: entry.line,
            message: `Allowlisted dependency patch "${entry.pkg}" points to missing file "${resolved.path}". Restore the patch file or remove the entry and run "pnpm install --lockfile-only".`,
          });
        }
      }
    }
  }

  const lockIgnore = compileGlobs(
    (config.ignore ?? []).filter((pattern) => normalizePath(pattern) !== 'pnpm-lock.yaml'),
  );

  for (const file of allFiles) {
    const rel = normalizePath(file);
    if (!PNPM_LOCK_RE.test(rel) || matchesAny(rel, lockIgnore)) continue;

    const source = readTextFileSafe(resolve(rootDir, rel));
    if (source === null) continue;

    const baseDir = posix.dirname(rel);
    const manifestMap = manifestsByDir.get(baseDir) ?? new Map();
    const { entries, patchHashRefs } = parsePnpmLockPatches(source);

    const lockEntryByPkg = new Map();
    const validHashes = new Set();
    const skipPatchHashRefs = new Set();
    const staleLockHashes = new Map();

    for (const entry of entries) {
      lockEntryByPkg.set(entry.pkg, entry);
      const manifest = manifestMap.get(entry.pkg);

      if (!manifest) {
        if (entry.hash) skipPatchHashRefs.add(entry.hash);
        violations.push({
          rule: 'dependency-patches',
          file: rel,
          line: entry.line,
          message: `patchedDependencies entry "${entry.pkg}" in ${rel} is not declared in package.json#pnpm.patchedDependencies. Run "pnpm install --lockfile-only" to sync the lockfile.`,
        });
        continue;
      }

      if (!manifest.allowed) {
        if (entry.hash) skipPatchHashRefs.add(entry.hash);
        continue;
      }

      if (entry.path !== null) {
        const resolvedLock = resolveRepoRelativePath(baseDir, entry.path);
        if (resolvedLock.escapes || resolvedLock.path !== manifest.patchPath) {
          if (entry.hash) skipPatchHashRefs.add(entry.hash);
          violations.push({
            rule: 'dependency-patches',
            file: rel,
            line: entry.pathLine ?? entry.line,
            message: `patchedDependencies path for "${entry.pkg}" in ${rel} ("${resolvedLock.path}") does not match ${manifest.file} ("${manifest.patchPath}"). Run "pnpm install --lockfile-only" to sync the lockfile.`,
          });
          continue;
        }
      }

      const patchContent = manifest.missingFile
        ? null
        : readPatchFileUtf8(rootDir, manifest.patchPath);
      if (patchContent === null) {
        if (entry.hash) skipPatchHashRefs.add(entry.hash);
        continue;
      }

      if (!entry.hash) {
        violations.push({
          rule: 'dependency-patches',
          file: rel,
          line: entry.line,
          message: `patchedDependencies entry "${entry.pkg}" in ${rel} is missing a "hash" value. Run "pnpm install --lockfile-only" to regenerate it.`,
        });
        continue;
      }

      const algorithm = SHA256_HEX_RE.test(entry.hash) ? 'sha256-hex' : 'md5-base32';
      const expectedHash = computePnpmPatchHash(patchContent, algorithm);

      if (entry.hash.toLowerCase() === expectedHash) {
        validHashes.add(entry.hash);
      } else {
        staleLockHashes.set(entry.hash, { pkg: entry.pkg, expectedHash });
        violations.push({
          rule: 'dependency-patches',
          file: rel,
          line: entry.hashLine ?? entry.line,
          message: `Stale patch hash for "${entry.pkg}" (${manifest.patchPath}) in ${rel}: expected "${expectedHash}", found "${entry.hash}". Run "pnpm install --lockfile-only" to update the lockfile.`,
        });
      }
    }

    for (const manifest of manifestMap.values()) {
      if (!manifest.allowed) continue;
      if (!lockEntryByPkg.has(manifest.pkg)) {
        violations.push({
          rule: 'dependency-patches',
          file: rel,
          line: 1,
          message: `Allowlisted dependency patch "${manifest.pkg}" (${manifest.patchPath}) from ${manifest.file} is missing from patchedDependencies in ${rel}. Run "pnpm install --lockfile-only" to update the lockfile.`,
        });
      }
    }

    for (const ref of patchHashRefs) {
      if (validHashes.has(ref.hash) || skipPatchHashRefs.has(ref.hash)) continue;
      if (staleLockHashes.has(ref.hash)) {
        const stale = staleLockHashes.get(ref.hash);
        violations.push({
          rule: 'dependency-patches',
          file: rel,
          line: ref.line,
          message: `Stale patch_hash="${ref.hash}" reference for "${stale.pkg}" in ${rel} (expected "${stale.expectedHash}"). Run "pnpm install --lockfile-only" to update the lockfile.`,
        });
      } else {
        violations.push({
          rule: 'dependency-patches',
          file: rel,
          line: ref.line,
          message: `Unknown or orphaned patch_hash="${ref.hash}" reference in ${rel} does not match any verified patchedDependencies entry. Run "pnpm install --lockfile-only" to sync the lockfile.`,
        });
      }
    }
  }

  return violations;
}
