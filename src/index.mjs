import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import {
  checkAgentsMd,
  checkCiTriggers,
  checkComments,
  checkDatedFiles,
  checkDependencyPatches,
  checkEnvExample,
  checkExecutableSkillBins,
  checkKnipEntries,
  checkLargeFiles,
  checkMarkdownLinks,
  checkPersonalLeaks,
  checkRoundTests,
} from './checks.mjs';
import { loadConfig } from './config.mjs';
import { compileGlobs, matchesAny, normalizePath } from './glob.mjs';

function walkFiles(dir, rootDir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, rootDir, out);
    } else if (entry.isFile()) {
      out.push(normalizePath(relative(rootDir, full)));
    }
  }
  return out;
}

export function listRepositoryFiles(rootDir) {
  const resolvedRoot = resolve(rootDir);
  if (existsSync(join(resolvedRoot, '.git'))) {
    try {
      const out = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
        cwd: resolvedRoot,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      });
      return out
        .split('\0')
        .filter(Boolean)
        .map(normalizePath)
        .filter((file) => {
          const full = join(resolvedRoot, file);
          try {
            return statSync(full).isFile();
          } catch {
            return false;
          }
        });
    } catch {
      return walkFiles(resolvedRoot, resolvedRoot);
    }
  }
  return walkFiles(resolvedRoot, resolvedRoot);
}

export function runChecks({ rootDir = process.cwd(), configPath, userConfigPath, env } = {}) {
  const resolvedRoot = resolve(rootDir);
  const config = loadConfig({
    rootDir: resolvedRoot,
    configPath,
    userConfigPath,
    env,
  });
  const globalIgnore = compileGlobs(config.ignore);
  const allFiles = listRepositoryFiles(resolvedRoot);
  const files = allFiles.filter((file) => !matchesAny(file, globalIgnore));

  const violations = [
    ...checkComments(files, resolvedRoot, config),
    ...checkDatedFiles(files, config),
    ...checkPersonalLeaks(files, resolvedRoot, config),
    ...checkAgentsMd(files, resolvedRoot, config),
    ...checkLargeFiles(files, resolvedRoot, config),
    ...checkRoundTests(files, config),
    ...checkMarkdownLinks(files, resolvedRoot, config, allFiles),
    ...checkCiTriggers(files, resolvedRoot, config),
    ...checkKnipEntries(files, resolvedRoot, config),
    ...checkEnvExample(files, resolvedRoot, config),
    ...checkDependencyPatches(files, resolvedRoot, config),
    ...checkExecutableSkillBins(files, resolvedRoot, config),
  ];

  return {
    rootDir: resolvedRoot,
    filesChecked: files.length,
    violations,
    ok: violations.length === 0,
  };
}
