import { readFileSync, statSync } from 'node:fs';
import { extname, posix, resolve } from 'node:path';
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
