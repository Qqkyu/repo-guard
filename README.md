# repo-guard

Zero-dependency Node.js CLI for repository hygiene checks.

## Checks

1. `no-comments`: rejects code comments in `.js`, `.mjs`, `.cjs`, `.ts`, `.tsx`, `.jsx`, `.astro`, `.css`, `.scss`, and `.py` files. Allows shebangs, tool directives (`eslint-*`, `@ts-*`, `noqa`, `type: ignore`, etc.), and lines marked `approved by the owner on YYYY-MM-DD`.
2. `no-dated-files`: rejects dated filenames (`YYYY-MM-DD` / `YYYYMMDD`) outside allowlisted globs (`**/migrations/**` by default).
3. `no-personal-leaks`: rejects agent-ops files (`**/agent-notes.md`, `**/HANDOFF.md`, `.agents/council/**`, `.impeccable/**`) and local machine or harness references (`/Users/<name>`, `/home/<name>`, `C:\Users\<name>`, `linear.app/`, `OpenChamber`, `T3 Code`).
4. `thin-agents-md`: checks that `**/AGENTS.md` and `**/CLAUDE.md` stay at or under 30 lines and contain no fenced code blocks.

## Install

Add as a `devDependency` pinned to a release tag:

```bash
npm install --save-dev github:Qqkyu/repo-guard#v0.2.0
```

Run it from your check script:

```bash
npx repo-guard
```

## Configuration

Add an optional `repo-guard.json` at the repository root to override defaults or allowlist paths:

```json
{
  "ignore": ["generated/**"],
  "comments": {
    "enabled": true,
    "ignore": ["vendor/**"]
  },
  "datedFiles": {
    "enabled": true,
    "allow": ["packages/ingestion/test/fixtures/**"]
  },
  "personalLeaks": {
    "enabled": true,
    "ignore": [],
    "forbiddenPaths": [],
    "extraPatterns": []
  },
  "agentsMd": {
    "enabled": true,
    "paths": ["**/AGENTS.md", "**/CLAUDE.md"],
    "maxLines": 30,
    "forbidCodeBlocks": true
  }
}
```

### Local machine overlay

If `~/.config/repo-guard.json` exists, `repo-guard` merges its `personalLeaks.extraPatterns` and `personalLeaks.forbiddenPaths` on top of the repository config. Pass `--no-local-config` to ignore it.

## CLI options

- `--root <dir>`: directory to check (default: current working directory)
- `--config <path>`: explicit config file path
- `--no-local-config`: skip `~/.config/repo-guard.json`
- `--json`: emit JSON output
- `-h`, `--help`: print usage

## License

MIT
