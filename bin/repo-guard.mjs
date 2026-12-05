#!/usr/bin/env node
import { runChecks } from '../src/index.mjs';

function printHelp() {
  process.stdout.write(
    [
      'Usage: repo-guard [options]',
      '',
      'Options:',
      '  --root <dir>     Repository directory to check (default: cwd)',
      '  --config <path>  Path to repo-guard.json (default: <root>/repo-guard.json)',
      '  --json           Print machine-readable JSON output',
      '  -h, --help       Show this help message',
      '',
      'Environment:',
      '  REPO_GUARD_FORBIDDEN_WORDS  Comma-separated literal terms to flag as personal leaks',
      '  REPO_GUARD_USER_CONFIG      Path to user config JSON (default: ~/.config/repo-guard/config.json; empty disables)',
      '',
    ].join('\n'),
  );
}

function parseArgs(argv) {
  const opts = {
    rootDir: process.cwd(),
    configPath: undefined,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--root') {
      const value = argv[++i];
      if (!value) throw new Error('Missing value for --root');
      opts.rootDir = value;
    } else if (arg === '--config') {
      const value = argv[++i];
      if (!value) throw new Error('Missing value for --config');
      opts.configPath = value;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return opts;
}

try {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  const result = runChecks({
    rootDir: opts.rootDir,
    configPath: opts.configPath,
  });

  if (opts.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else if (result.ok) {
    process.stdout.write(`repo-guard: ok (${result.filesChecked} files checked)\n`);
  } else {
    for (const v of result.violations) {
      process.stderr.write(`${v.file}:${v.line} [${v.rule}] ${v.message}\n`);
    }
    process.stderr.write(
      `repo-guard: failed with ${result.violations.length} violation(s) across ${result.filesChecked} files\n`,
    );
  }

  process.exit(result.ok ? 0 : 1);
} catch (err) {
  process.stderr.write(`repo-guard: error: ${err.message}\n`);
  process.exit(2);
}
