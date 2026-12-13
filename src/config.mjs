import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { normalizePath } from './glob.mjs';

export const DEFAULT_CONFIG = {
  ignore: [
    'node_modules/**',
    '.git/**',
    'package-lock.json',
    'pnpm-lock.yaml',
    'yarn.lock',
    'bun.lock',
    'bun.lockb',
  ],
  comments: {
    enabled: true,
    ignore: [],
    extensions: [
      '.js',
      '.mjs',
      '.cjs',
      '.ts',
      '.mts',
      '.cts',
      '.tsx',
      '.jsx',
      '.astro',
      '.css',
      '.scss',
      '.py',
      '.sh',
      '.yml',
      '.yaml',
    ],
    extraExtensions: [],
    allow: [],
    checkShebangs: true,
    pythonDocstrings: true,
  },
  datedFiles: {
    enabled: true,
    allow: ['**/migrations/**'],
  },
  personalLeaks: {
    enabled: true,
    ignore: [],
    forbiddenPaths: [
      '**/agent-notes.md',
      '**/agent-notes/**',
      '**/HANDOFF.md',
      '**/handoff.md',
      '**/handoff/**',
      '**/HANDOFF/**',
      '**/resume-note.md',
      '**/council/**',
      '.impeccable/**',
      '**/research/**',
      'docs/audits/**',
      'docs/plans/**',
      'docs/agents/**',
      'docs/adr/**',
      'docs/ideas.md',
      '**/poc/**',
      '**/*-poc/**',
      '**/research_notes/**',
    ],
    forbiddenWords: [],
    extraPatterns: [],
  },
  agentsMd: {
    enabled: true,
    paths: ['**/AGENTS.md', '**/CLAUDE.md'],
    maxLines: 30,
    forbidCodeBlocks: true,
  },
  largeFiles: {
    enabled: true,
    maxBytes: 262144,
    allow: [],
  },
  roundTests: {
    enabled: true,
    allow: [],
  },
  markdownLinks: {
    enabled: true,
    ignore: [],
    extensions: ['.md'],
  },
  ciTriggers: {
    enabled: true,
    allow: [],
    branches: ['main'],
  },
  knipEntries: {
    enabled: true,
    dirs: ['scripts', 'server', 'plugins', 'e2e', 'bin'],
    allow: [],
  },
  envExample: {
    enabled: true,
    files: ['**/.env.example', '**/.env.*.example', '**/*.env.example'],
    allow: [],
    ignore: [],
  },
  dependencyPatches: {
    enabled: true,
    allow: [],
  },
  executableSkillBins: {
    enabled: true,
    paths: ['bin/**', '.agents/skills/*/{bin,scripts}/**'],
    allow: [],
  },
};

const ALLOWED_TOP_KEYS = new Set([
  'ignore',
  'comments',
  'datedFiles',
  'personalLeaks',
  'agentsMd',
  'largeFiles',
  'roundTests',
  'markdownLinks',
  'ciTriggers',
  'knipEntries',
  'envExample',
  'dependencyPatches',
  'executableSkillBins',
]);

function readJsonFile(filePath) {
  let raw;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new Error(`Could not read config file ${filePath}: ${err.message}`);
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Config root must be a JSON object.');
    }
    return parsed;
  } catch (err) {
    throw new Error(`Invalid JSON in ${filePath}: ${err.message}`);
  }
}

function assertStringArray(value, label) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error(`Config field "${label}" must be an array of strings.`);
  }
}

function assertCommentAllowList(value) {
  if (!Array.isArray(value)) {
    throw new Error('Config field "comments.allow" must be an array of { file, text } objects.');
  }
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('Each entry in "comments.allow" must be a { file, text } object.');
    }
    for (const key of Object.keys(item)) {
      if (key !== 'file' && key !== 'text') {
        throw new Error(`Unknown key "${key}" in "comments.allow" entry (allowed: file, text).`);
      }
    }
    if (typeof item.file !== 'string' || !item.file.trim()) {
      throw new Error('Each entry in "comments.allow" must have a non-empty string "file".');
    }
    if (typeof item.text !== 'string' || !item.text.trim()) {
      throw new Error('Each entry in "comments.allow" must have a non-empty string "text".');
    }
  }
}

function assertDependencyPatchAllowList(value) {
  if (!Array.isArray(value)) {
    throw new Error(
      'Config field "dependencyPatches.allow" must be an array of { path, reason, package? } objects.',
    );
  }
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(
        'Each entry in "dependencyPatches.allow" must be a { path, reason, package? } object.',
      );
    }
    for (const key of Object.keys(item)) {
      if (key !== 'path' && key !== 'reason' && key !== 'package') {
        throw new Error(
          `Unknown key "${key}" in "dependencyPatches.allow" entry (allowed: path, reason, package).`,
        );
      }
    }
    if (typeof item.path !== 'string' || !item.path.trim()) {
      throw new Error('Each entry in "dependencyPatches.allow" must have a non-empty string "path".');
    }
    if (typeof item.reason !== 'string' || !item.reason.trim()) {
      throw new Error('Each entry in "dependencyPatches.allow" must have a non-empty string "reason".');
    }
    if (item.package !== undefined && (typeof item.package !== 'string' || !item.package.trim())) {
      throw new Error('Optional "package" in "dependencyPatches.allow" entry must be a non-empty string.');
    }
  }
}

function validateConfigShape(raw, sourceLabel) {
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_TOP_KEYS.has(key)) {
      throw new Error(`Unknown config key "${key}" in ${sourceLabel}.`);
    }
  }
  if (raw.ignore !== undefined) assertStringArray(raw.ignore, 'ignore');
  if (raw.comments?.ignore !== undefined) assertStringArray(raw.comments.ignore, 'comments.ignore');
  if (raw.comments?.extensions !== undefined) {
    assertStringArray(raw.comments.extensions, 'comments.extensions');
  }
  if (raw.comments?.extraExtensions !== undefined) {
    assertStringArray(raw.comments.extraExtensions, 'comments.extraExtensions');
  }
  if (raw.comments?.allow !== undefined) {
    assertCommentAllowList(raw.comments.allow);
  }
  if (
    raw.comments?.checkShebangs !== undefined &&
    typeof raw.comments.checkShebangs !== 'boolean'
  ) {
    throw new Error('Config field "comments.checkShebangs" must be a boolean.');
  }
  if (
    raw.comments?.pythonDocstrings !== undefined &&
    typeof raw.comments.pythonDocstrings !== 'boolean'
  ) {
    throw new Error('Config field "comments.pythonDocstrings" must be a boolean.');
  }
  if (raw.datedFiles?.allow !== undefined) {
    assertStringArray(raw.datedFiles.allow, 'datedFiles.allow');
  }
  if (raw.personalLeaks?.ignore !== undefined) {
    assertStringArray(raw.personalLeaks.ignore, 'personalLeaks.ignore');
  }
  if (raw.personalLeaks?.forbiddenPaths !== undefined) {
    assertStringArray(raw.personalLeaks.forbiddenPaths, 'personalLeaks.forbiddenPaths');
  }
  if (raw.personalLeaks?.forbiddenWords !== undefined) {
    assertStringArray(raw.personalLeaks.forbiddenWords, 'personalLeaks.forbiddenWords');
  }
  if (raw.personalLeaks?.extraPatterns !== undefined) {
    assertStringArray(raw.personalLeaks.extraPatterns, 'personalLeaks.extraPatterns');
  }
  if (raw.agentsMd?.paths !== undefined) {
    assertStringArray(raw.agentsMd.paths, 'agentsMd.paths');
  }
  if (
    raw.agentsMd?.maxLines !== undefined &&
    (typeof raw.agentsMd.maxLines !== 'number' || raw.agentsMd.maxLines < 1)
  ) {
    throw new Error('Config field "agentsMd.maxLines" must be a positive number.');
  }
  if (raw.largeFiles?.enabled !== undefined && typeof raw.largeFiles.enabled !== 'boolean') {
    throw new Error('Config field "largeFiles.enabled" must be a boolean.');
  }
  if (
    raw.largeFiles?.maxBytes !== undefined &&
    (typeof raw.largeFiles.maxBytes !== 'number' ||
      !Number.isFinite(raw.largeFiles.maxBytes) ||
      raw.largeFiles.maxBytes < 1)
  ) {
    throw new Error('Config field "largeFiles.maxBytes" must be a positive number.');
  }
  if (raw.largeFiles?.allow !== undefined) {
    assertStringArray(raw.largeFiles.allow, 'largeFiles.allow');
  }
  if (raw.roundTests?.enabled !== undefined && typeof raw.roundTests.enabled !== 'boolean') {
    throw new Error('Config field "roundTests.enabled" must be a boolean.');
  }
  if (raw.roundTests?.allow !== undefined) {
    assertStringArray(raw.roundTests.allow, 'roundTests.allow');
  }
  if (
    raw.markdownLinks?.enabled !== undefined &&
    typeof raw.markdownLinks.enabled !== 'boolean'
  ) {
    throw new Error('Config field "markdownLinks.enabled" must be a boolean.');
  }
  if (raw.markdownLinks?.ignore !== undefined) {
    assertStringArray(raw.markdownLinks.ignore, 'markdownLinks.ignore');
  }
  if (raw.markdownLinks?.extensions !== undefined) {
    assertStringArray(raw.markdownLinks.extensions, 'markdownLinks.extensions');
  }
  if (raw.ciTriggers?.enabled !== undefined && typeof raw.ciTriggers.enabled !== 'boolean') {
    throw new Error('Config field "ciTriggers.enabled" must be a boolean.');
  }
  if (raw.ciTriggers?.allow !== undefined) {
    assertStringArray(raw.ciTriggers.allow, 'ciTriggers.allow');
  }
  if (raw.ciTriggers?.branches !== undefined) {
    assertStringArray(raw.ciTriggers.branches, 'ciTriggers.branches');
    if (raw.ciTriggers.branches.length === 0) {
      throw new Error('Config field "ciTriggers.branches" must list at least one branch.');
    }
  }
  if (raw.knipEntries?.enabled !== undefined && typeof raw.knipEntries.enabled !== 'boolean') {
    throw new Error('Config field "knipEntries.enabled" must be a boolean.');
  }
  if (raw.knipEntries?.dirs !== undefined) {
    assertStringArray(raw.knipEntries.dirs, 'knipEntries.dirs');
  }
  if (raw.knipEntries?.allow !== undefined) {
    assertStringArray(raw.knipEntries.allow, 'knipEntries.allow');
  }
  if (raw.envExample?.enabled !== undefined && typeof raw.envExample.enabled !== 'boolean') {
    throw new Error('Config field "envExample.enabled" must be a boolean.');
  }
  if (raw.envExample?.files !== undefined) {
    assertStringArray(raw.envExample.files, 'envExample.files');
  }
  if (raw.envExample?.allow !== undefined) {
    assertStringArray(raw.envExample.allow, 'envExample.allow');
  }
  if (raw.envExample?.ignore !== undefined) {
    assertStringArray(raw.envExample.ignore, 'envExample.ignore');
  }
  if (
    raw.dependencyPatches?.enabled !== undefined &&
    typeof raw.dependencyPatches.enabled !== 'boolean'
  ) {
    throw new Error('Config field "dependencyPatches.enabled" must be a boolean.');
  }
  if (raw.dependencyPatches?.allow !== undefined) {
    assertDependencyPatchAllowList(raw.dependencyPatches.allow);
  }
  if (
    raw.executableSkillBins?.enabled !== undefined &&
    typeof raw.executableSkillBins.enabled !== 'boolean'
  ) {
    throw new Error('Config field "executableSkillBins.enabled" must be a boolean.');
  }
  if (raw.executableSkillBins?.paths !== undefined) {
    assertStringArray(raw.executableSkillBins.paths, 'executableSkillBins.paths');
  }
  if (raw.executableSkillBins?.allow !== undefined) {
    assertStringArray(raw.executableSkillBins.allow, 'executableSkillBins.allow');
  }
}

function mergeLists(...lists) {
  const out = [];
  const seen = new Set();
  for (const list of lists) {
    if (!list) continue;
    for (const item of list) {
      if (!seen.has(item)) {
        seen.add(item);
        out.push(item);
      }
    }
  }
  return out;
}

function mergeCommentAllowLists(...lists) {
  const out = [];
  const seen = new Set();
  for (const list of lists) {
    if (!list) continue;
    for (const entry of list) {
      const normalized = {
        file: normalizePath(entry.file.trim()),
        text: entry.text.replace(/\r\n/g, '\n').trim(),
      };
      const key = `${normalized.file}\0${normalized.text}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(normalized);
      }
    }
  }
  return out;
}

function mergeDependencyPatchAllowLists(...lists) {
  const out = [];
  const seen = new Set();
  for (const list of lists) {
    if (!list) continue;
    for (const entry of list) {
      const normalized = {
        path: normalizePath(entry.path.trim()),
        reason: entry.reason.trim(),
        ...(entry.package !== undefined ? { package: entry.package.trim() } : {}),
      };
      const key = `${normalized.path}\0${normalized.package ?? ''}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(normalized);
      }
    }
  }
  return out;
}

function resolveUserConfig(userConfigPath, env) {
  if (userConfigPath === null || userConfigPath === false || userConfigPath === '') {
    return { path: null, required: false };
  }
  if (typeof userConfigPath === 'string') {
    return { path: resolve(userConfigPath), required: true };
  }
  if (env.REPO_GUARD_USER_CONFIG !== undefined) {
    if (env.REPO_GUARD_USER_CONFIG === '') {
      return { path: null, required: false };
    }
    return { path: resolve(env.REPO_GUARD_USER_CONFIG), required: true };
  }
  const base = env.XDG_CONFIG_HOME || join(homedir(), '.config');
  return { path: join(base, 'repo-guard', 'config.json'), required: false };
}

function parseEnvForbiddenWords(env) {
  const raw = env.REPO_GUARD_FORBIDDEN_WORDS;
  if (!raw) return [];
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function loadConfig({ rootDir, configPath, userConfigPath, env = process.env } = {}) {
  const userTarget = resolveUserConfig(userConfigPath, env);
  let userRaw = {};
  if (userTarget.path) {
    if (userTarget.required && !existsSync(userTarget.path)) {
      throw new Error(`User config file not found: ${userTarget.path}`);
    }
    if (existsSync(userTarget.path)) {
      userRaw = readJsonFile(userTarget.path);
      validateConfigShape(userRaw, userTarget.path);
    }
  }

  const repoConfigFile = configPath
    ? resolve(rootDir, configPath)
    : resolve(rootDir, 'repo-guard.json');

  let repoRaw = {};
  if (configPath) {
    if (!existsSync(repoConfigFile)) {
      throw new Error(`Config file not found: ${repoConfigFile}`);
    }
    repoRaw = readJsonFile(repoConfigFile);
    validateConfigShape(repoRaw, repoConfigFile);
  } else if (existsSync(repoConfigFile)) {
    repoRaw = readJsonFile(repoConfigFile);
    validateConfigShape(repoRaw, repoConfigFile);
  }

  const envForbiddenWords = parseEnvForbiddenWords(env);

  return {
    ignore: mergeLists(DEFAULT_CONFIG.ignore, userRaw.ignore, repoRaw.ignore),
    comments: {
      enabled:
        repoRaw.comments?.enabled ?? userRaw.comments?.enabled ?? DEFAULT_CONFIG.comments.enabled,
      ignore: mergeLists(
        DEFAULT_CONFIG.comments.ignore,
        userRaw.comments?.ignore,
        repoRaw.comments?.ignore,
      ),
      extensions: [
        ...(repoRaw.comments?.extensions ??
          userRaw.comments?.extensions ??
          DEFAULT_CONFIG.comments.extensions),
      ],
      extraExtensions: mergeLists(
        DEFAULT_CONFIG.comments.extraExtensions,
        userRaw.comments?.extraExtensions,
        repoRaw.comments?.extraExtensions,
      ),
      allow: mergeCommentAllowLists(
        DEFAULT_CONFIG.comments.allow,
        userRaw.comments?.allow,
        repoRaw.comments?.allow,
      ),
      checkShebangs:
        repoRaw.comments?.checkShebangs ??
        userRaw.comments?.checkShebangs ??
        DEFAULT_CONFIG.comments.checkShebangs,
      pythonDocstrings:
        repoRaw.comments?.pythonDocstrings ??
        userRaw.comments?.pythonDocstrings ??
        DEFAULT_CONFIG.comments.pythonDocstrings,
    },
    datedFiles: {
      enabled:
        repoRaw.datedFiles?.enabled ??
        userRaw.datedFiles?.enabled ??
        DEFAULT_CONFIG.datedFiles.enabled,
      allow: mergeLists(
        DEFAULT_CONFIG.datedFiles.allow,
        userRaw.datedFiles?.allow,
        repoRaw.datedFiles?.allow,
      ),
    },
    personalLeaks: {
      enabled:
        repoRaw.personalLeaks?.enabled ??
        userRaw.personalLeaks?.enabled ??
        DEFAULT_CONFIG.personalLeaks.enabled,
      ignore: mergeLists(
        DEFAULT_CONFIG.personalLeaks.ignore,
        userRaw.personalLeaks?.ignore,
        repoRaw.personalLeaks?.ignore,
      ),
      forbiddenPaths: mergeLists(
        DEFAULT_CONFIG.personalLeaks.forbiddenPaths,
        userRaw.personalLeaks?.forbiddenPaths,
        repoRaw.personalLeaks?.forbiddenPaths,
      ),
      forbiddenWords: mergeLists(
        DEFAULT_CONFIG.personalLeaks.forbiddenWords,
        userRaw.personalLeaks?.forbiddenWords,
        repoRaw.personalLeaks?.forbiddenWords,
        envForbiddenWords,
      ),
      extraPatterns: mergeLists(
        DEFAULT_CONFIG.personalLeaks.extraPatterns,
        userRaw.personalLeaks?.extraPatterns,
        repoRaw.personalLeaks?.extraPatterns,
      ),
    },
    agentsMd: {
      enabled:
        repoRaw.agentsMd?.enabled ?? userRaw.agentsMd?.enabled ?? DEFAULT_CONFIG.agentsMd.enabled,
      paths: [
        ...(repoRaw.agentsMd?.paths ?? userRaw.agentsMd?.paths ?? DEFAULT_CONFIG.agentsMd.paths),
      ],
      maxLines:
        repoRaw.agentsMd?.maxLines ??
        userRaw.agentsMd?.maxLines ??
        DEFAULT_CONFIG.agentsMd.maxLines,
      forbidCodeBlocks:
        repoRaw.agentsMd?.forbidCodeBlocks ??
        userRaw.agentsMd?.forbidCodeBlocks ??
        DEFAULT_CONFIG.agentsMd.forbidCodeBlocks,
    },
    largeFiles: {
      enabled:
        repoRaw.largeFiles?.enabled ??
        userRaw.largeFiles?.enabled ??
        DEFAULT_CONFIG.largeFiles.enabled,
      maxBytes:
        repoRaw.largeFiles?.maxBytes ??
        userRaw.largeFiles?.maxBytes ??
        DEFAULT_CONFIG.largeFiles.maxBytes,
      allow: mergeLists(
        DEFAULT_CONFIG.largeFiles.allow,
        userRaw.largeFiles?.allow,
        repoRaw.largeFiles?.allow,
      ),
    },
    roundTests: {
      enabled:
        repoRaw.roundTests?.enabled ??
        userRaw.roundTests?.enabled ??
        DEFAULT_CONFIG.roundTests.enabled,
      allow: mergeLists(
        DEFAULT_CONFIG.roundTests.allow,
        userRaw.roundTests?.allow,
        repoRaw.roundTests?.allow,
      ),
    },
    markdownLinks: {
      enabled:
        repoRaw.markdownLinks?.enabled ??
        userRaw.markdownLinks?.enabled ??
        DEFAULT_CONFIG.markdownLinks.enabled,
      ignore: mergeLists(
        DEFAULT_CONFIG.markdownLinks.ignore,
        userRaw.markdownLinks?.ignore,
        repoRaw.markdownLinks?.ignore,
      ),
      extensions: [
        ...(repoRaw.markdownLinks?.extensions ??
          userRaw.markdownLinks?.extensions ??
          DEFAULT_CONFIG.markdownLinks.extensions),
      ],
    },
    ciTriggers: {
      enabled:
        repoRaw.ciTriggers?.enabled ??
        userRaw.ciTriggers?.enabled ??
        DEFAULT_CONFIG.ciTriggers.enabled,
      allow: mergeLists(
        DEFAULT_CONFIG.ciTriggers.allow,
        userRaw.ciTriggers?.allow,
        repoRaw.ciTriggers?.allow,
      ),
      branches: [
        ...(repoRaw.ciTriggers?.branches ??
          userRaw.ciTriggers?.branches ??
          DEFAULT_CONFIG.ciTriggers.branches),
      ],
    },
    knipEntries: {
      enabled:
        repoRaw.knipEntries?.enabled ??
        userRaw.knipEntries?.enabled ??
        DEFAULT_CONFIG.knipEntries.enabled,
      dirs: [
        ...(repoRaw.knipEntries?.dirs ??
          userRaw.knipEntries?.dirs ??
          DEFAULT_CONFIG.knipEntries.dirs),
      ],
      allow: mergeLists(
        DEFAULT_CONFIG.knipEntries.allow,
        userRaw.knipEntries?.allow,
        repoRaw.knipEntries?.allow,
      ),
    },
    envExample: {
      enabled:
        repoRaw.envExample?.enabled ??
        userRaw.envExample?.enabled ??
        DEFAULT_CONFIG.envExample.enabled,
      files: [
        ...(repoRaw.envExample?.files ??
          userRaw.envExample?.files ??
          DEFAULT_CONFIG.envExample.files),
      ],
      allow: mergeLists(
        DEFAULT_CONFIG.envExample.allow,
        userRaw.envExample?.allow,
        repoRaw.envExample?.allow,
      ),
      ignore: mergeLists(
        DEFAULT_CONFIG.envExample.ignore,
        userRaw.envExample?.ignore,
        repoRaw.envExample?.ignore,
      ),
    },
    dependencyPatches: {
      enabled:
        repoRaw.dependencyPatches?.enabled ??
        userRaw.dependencyPatches?.enabled ??
        DEFAULT_CONFIG.dependencyPatches.enabled,
      allow: mergeDependencyPatchAllowLists(
        DEFAULT_CONFIG.dependencyPatches.allow,
        userRaw.dependencyPatches?.allow,
        repoRaw.dependencyPatches?.allow,
      ),
    },
    executableSkillBins: {
      enabled:
        repoRaw.executableSkillBins?.enabled ??
        userRaw.executableSkillBins?.enabled ??
        DEFAULT_CONFIG.executableSkillBins.enabled,
      paths: [
        ...(repoRaw.executableSkillBins?.paths ??
          userRaw.executableSkillBins?.paths ??
          DEFAULT_CONFIG.executableSkillBins.paths),
      ],
      allow: mergeLists(
        DEFAULT_CONFIG.executableSkillBins.allow,
        userRaw.executableSkillBins?.allow,
        repoRaw.executableSkillBins?.allow,
      ),
    },
  };
}
