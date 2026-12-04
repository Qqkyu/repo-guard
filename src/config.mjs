import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';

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
    extensions: ['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.astro', '.css', '.scss', '.py'],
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
      '**/HANDOFF.md',
      '**/handoff.md',
      '.agents/council/**',
      '.impeccable/**',
    ],
    extraPatterns: [],
  },
  agentsMd: {
    enabled: true,
    paths: ['**/AGENTS.md', '**/CLAUDE.md'],
    maxLines: 30,
    forbidCodeBlocks: true,
  },
};

const ALLOWED_TOP_KEYS = new Set([
  'ignore',
  'comments',
  'datedFiles',
  'personalLeaks',
  'agentsMd',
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
  if (raw.datedFiles?.allow !== undefined) {
    assertStringArray(raw.datedFiles.allow, 'datedFiles.allow');
  }
  if (raw.personalLeaks?.ignore !== undefined) {
    assertStringArray(raw.personalLeaks.ignore, 'personalLeaks.ignore');
  }
  if (raw.personalLeaks?.forbiddenPaths !== undefined) {
    assertStringArray(raw.personalLeaks.forbiddenPaths, 'personalLeaks.forbiddenPaths');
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
}

function mergeList(base, extra) {
  if (!extra) return [...base];
  return [...new Set([...base, ...extra])];
}

export function loadConfig({ rootDir, configPath, useLocalConfig = true, localConfigPath } = {}) {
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

  let localRaw = {};
  if (useLocalConfig) {
    const resolvedLocal = localConfigPath ?? resolve(homedir(), '.config/repo-guard.json');
    if (existsSync(resolvedLocal)) {
      localRaw = readJsonFile(resolvedLocal);
      validateConfigShape(localRaw, resolvedLocal);
    }
  }

  return {
    ignore: mergeList(DEFAULT_CONFIG.ignore, repoRaw.ignore),
    comments: {
      enabled: repoRaw.comments?.enabled ?? DEFAULT_CONFIG.comments.enabled,
      ignore: mergeList(DEFAULT_CONFIG.comments.ignore, repoRaw.comments?.ignore),
      extensions: repoRaw.comments?.extensions
        ? [...repoRaw.comments.extensions]
        : [...DEFAULT_CONFIG.comments.extensions],
    },
    datedFiles: {
      enabled: repoRaw.datedFiles?.enabled ?? DEFAULT_CONFIG.datedFiles.enabled,
      allow: mergeList(DEFAULT_CONFIG.datedFiles.allow, repoRaw.datedFiles?.allow),
    },
    personalLeaks: {
      enabled: repoRaw.personalLeaks?.enabled ?? DEFAULT_CONFIG.personalLeaks.enabled,
      ignore: mergeList(DEFAULT_CONFIG.personalLeaks.ignore, repoRaw.personalLeaks?.ignore),
      forbiddenPaths: mergeList(
        mergeList(DEFAULT_CONFIG.personalLeaks.forbiddenPaths, repoRaw.personalLeaks?.forbiddenPaths),
        localRaw.personalLeaks?.forbiddenPaths,
      ),
      extraPatterns: mergeList(
        mergeList(DEFAULT_CONFIG.personalLeaks.extraPatterns, repoRaw.personalLeaks?.extraPatterns),
        localRaw.personalLeaks?.extraPatterns,
      ),
    },
    agentsMd: {
      enabled: repoRaw.agentsMd?.enabled ?? DEFAULT_CONFIG.agentsMd.enabled,
      paths: repoRaw.agentsMd?.paths ? [...repoRaw.agentsMd.paths] : [...DEFAULT_CONFIG.agentsMd.paths],
      maxLines: repoRaw.agentsMd?.maxLines ?? DEFAULT_CONFIG.agentsMd.maxLines,
      forbidCodeBlocks:
        repoRaw.agentsMd?.forbidCodeBlocks ?? DEFAULT_CONFIG.agentsMd.forbidCodeBlocks,
    },
  };
}
