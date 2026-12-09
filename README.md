# repo-guard

Zero-dependency Node.js CLI for repository hygiene checks.

## Checks

1. `no-comments`: rejects code comments in `.js`, `.mjs`, `.cjs`, `.ts`, `.mts`, `.cts`, `.tsx`, `.jsx`, `.astro`, `.css`, `.scss`, `.py` (including docstrings, except module docstrings when `__doc__` is referenced), `.sh`, and extensionless shebang scripts (shell, Python, Node/Deno/Bun). Optional YAML (`.yml`, `.yaml`) comment scanning is available via `comments.extraExtensions`. Allows shebangs, tool directives (`eslint-*`, `@ts-*`, `noqa`, `type: ignore`, `shellcheck`, `yaml-language-server:`, etc.), and individual comments listed in `comments.allow`.
2. `no-dated-files`: rejects dated filenames (`YYYY-MM-DD`, `YYYYMMDD`, or `YYYY-MM`) outside allowlisted globs (`**/migrations/**` by default).
3. `no-personal-leaks`: rejects agent-ops and dump paths (`**/agent-notes.md`, `**/agent-notes/**`, `**/HANDOFF.md`, `**/handoff/**`, `**/resume-note.md`, `**/council/**`, `.impeccable/**`, `**/research/**`, `docs/audits/**`, `docs/plans/**`, `docs/agents/**`, `docs/adr/**`, `docs/ideas.md`, `**/poc/**`, `**/*-poc/**`, `**/research_notes/**`) and local machine, council scratch, tracker, or harness references (`/Users/<name>`, `/home/<name>`, `C:\Users\<name>`, `/tmp/*council*`, `linear.app/`, `OpenChamber`, `T3 Code`), plus any configured `forbiddenWords` or `extraPatterns`.
4. `thin-agents-md`: checks that `**/AGENTS.md` and `**/CLAUDE.md` stay at or under 30 lines and contain no fenced code blocks.
5. `no-large-files`: rejects tracked files larger than `largeFiles.maxBytes` (default `262144`, 256 KiB) outside `largeFiles.allow`, catching accidental fixture dumps, scraped data, and generated media.
6. `no-round-tests`: rejects review-round test filenames (`round2.test.ts`, `round-4.spec.mjs`, etc.) outside `roundTests.allow` so regressions live in feature-named suites.
7. `no-broken-links`: rejects broken relative local links in `.md` files (inline links, images, and reference link definitions) against tracked and non-ignored repository files and directories, ignoring fenced code blocks, inline code spans, HTML comments, external URLs, same-page anchors, and root-relative `/...` routes.
8. `ci-main-only`: rejects GitHub Actions workflows in `.github/workflows/` that run on `pull_request`, `pull_request_target`, `pull_request_review*`, or `merge_group`, or on `push` to branches outside `ciTriggers.branches` (default `main`), including a `push` with no branch filter or with `branches-ignore`. Tag-only pushes, `workflow_dispatch`, `schedule`, and other events pass. Allowlist deliberate exceptions under `ciTriggers.allow`.
9. `no-blanket-knip-entries`: rejects blanket and prefix-scoped entry wildcards (such as `scripts/*`, `scripts/**`, `scripts/*.mjs`, `scripts/check-*.mjs`, `server/*.mjs`, `plugins/*.js`, `e2e/*.{ts,mjs}`) in `knip.json`, `.knip.json`, and `package.json#knip` under `knipEntries.dirs` (default `["scripts", "server", "plugins", "e2e"]`), since catch-all entry globs hide dead scripts and unused helper exports from Knip. Explicit paths, test/spec/declaration globs (`*.test.*`, `*.spec.*`, `*.d.*`), suffix-scoped globs (`e2e/*.e2e.ts`, `e2e/*.config.ts`), negations, and framework routing globs pass. Allowlist deliberate exceptions under `knipEntries.allow`.
10. `no-unused-env-example`: rejects active `KEY=...` entries in `.env.example` files (`**/.env.example`, `**/.env.*.example`, `**/*.env.example` by default) that are not referenced on whole-identifier boundaries in repository code, scripts, workflows, or config (excluding docs, `.env*` files, `.agents/**`, and `render.yaml`). Commented-out keys are ignored. Allowlist SDK-read keys (such as `SENTRY_ORG`) under `envExample.allow` or skip files under `envExample.ignore`.
11. `dependency-patches`: rejects `patches/*.patch` files and `package.json#pnpm.patchedDependencies` (or `pnpm-workspace.yaml#patchedDependencies`) entries not allowlisted under `dependencyPatches.allow` in `repo-guard.json`, and flags stale allowlist entries pointing to missing patch files. Repos that retain pnpm patches should pair this with `pnpm install --frozen-lockfile --lockfile-only --offline` in their local `check` script to catch stale lockfile hashes.
12. `executable-skill-bins`: requires git index mode `100755` (falling back to filesystem execute bits outside a git checkout or for untracked files) on every shebang (`#!`) script under `executableSkillBins.paths` (default `["bin/**", ".agents/skills/*/{bin,scripts}/**"]`). Non-shebang files such as YAML configs are ignored. Allowlist exceptions under `executableSkillBins.allow`.

## Install

Add as a `devDependency` pinned to a release tag:

```bash
npm install --save-dev github:Qqkyu/repo-guard#v0.12.0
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
    "ignore": ["vendor/**"],
    "extraExtensions": [".yml", ".yaml"],
    "allow": [
      {
        "file": "src/auth.ts",
        "text": "Safari drops SameSite cookies on redirect; keep this hop on the same origin."
      }
    ],
    "checkShebangs": true,
    "pythonDocstrings": true
  },
  "datedFiles": {
    "enabled": true,
    "allow": ["packages/ingestion/test/fixtures/**"]
  },
  "personalLeaks": {
    "enabled": true,
    "ignore": [],
    "forbiddenPaths": [],
    "forbiddenWords": [],
    "extraPatterns": []
  },
  "agentsMd": {
    "enabled": true,
    "paths": ["**/AGENTS.md", "**/CLAUDE.md"],
    "maxLines": 30,
    "forbidCodeBlocks": true
  },
  "largeFiles": {
    "enabled": true,
    "maxBytes": 262144,
    "allow": ["assets/**", "src/data/*.json"]
  },
  "roundTests": {
    "enabled": true,
    "allow": []
  },
  "markdownLinks": {
    "enabled": true,
    "ignore": [],
    "extensions": [".md"]
  },
  "ciTriggers": {
    "enabled": true,
    "allow": [],
    "branches": ["main"]
  },
  "knipEntries": {
    "enabled": true,
    "dirs": ["scripts", "server", "plugins", "e2e"],
    "allow": []
  },
  "envExample": {
    "enabled": true,
    "files": ["**/.env.example", "**/.env.*.example", "**/*.env.example"],
    "allow": [],
    "ignore": []
  },
  "dependencyPatches": {
    "enabled": true,
    "allow": [
      {
        "path": "patches/postgres@3.4.9.patch",
        "package": "postgres@3.4.9",
        "reason": "Fixes TLS SNI handling until upstream merges the fix."
      }
    ]
  },
  "executableSkillBins": {
    "enabled": true,
    "paths": ["bin/**", ".agents/skills/*/{bin,scripts}/**"],
    "allow": []
  }
}
```

### User-local config and environment variables

To block your own OS username, email, or private issue prefix without committing personal details into any repository, add `~/.config/repo-guard/config.json` (respects `XDG_CONFIG_HOME` and is skipped when absent):

```json
{
  "personalLeaks": {
    "forbiddenWords": ["alice", "alice@private.example"],
    "extraPatterns": ["\\bACME-\\d+\\b"]
  }
}
```

Environment variables:

- `REPO_GUARD_FORBIDDEN_WORDS`: comma-separated literal terms merged into `personalLeaks.forbiddenWords` (matched case-insensitively on word boundaries). Useful for CI secrets or one-off checks.
- `REPO_GUARD_USER_CONFIG`: explicit path to a user config JSON file, or `""` to disable loading `~/.config/repo-guard/config.json`.

## CLI options

- `--root <dir>`: directory to check (default: current working directory)
- `--config <path>`: explicit config file path
- `--json`: emit JSON output
- `-h`, `--help`: print usage

## License

MIT
