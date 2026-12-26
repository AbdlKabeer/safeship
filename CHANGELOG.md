# Changelog

All notable changes to safeship are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions are 0.x, so behaviour can
still change between releases.

## [Unreleased]

### Added
- A one-page website in `site/`, deployed to https://abdlkabeer.github.io/safeship/ by GitHub Pages.

## [0.2.0] - 2026-12-26

### Added
- **`safeship packages [dir]`**: looks inside installed packages (`node_modules`, including nested, scoped and pnpm layouts) for high-confidence malware patterns and disguised asset files, lists packages that run a script at install time, and flags install scripts that download or hide what they run (RS-107). Reads files only; nothing is executed. It is not part of the git hooks.

### Changed
- Inside installed packages only, "code hidden after whitespace" (RS-009) needs a gap of 200 or more characters followed by something that looks like code, because published libraries often pad lines.

## [0.1.0] - 2026-12-25

First tagged release. Early software: see "Not yet built" below.

### Added
- A `safeship` command (same as `guard`), installed with `npm install -g ./packages/cli`.
- CI on Linux and macOS, on Node 22.18 and 24.
- Quick-start guide, security policy, contribution guide and issue templates.
- GitHub private vulnerability reporting.
- **`guard ps`** (macOS and Linux): a read-only check of your running processes, their outside network connections and startup entries, for inline or unreadable code, download-and-run commands and programs in temporary or hidden folders. Secrets are redacted from output. On macOS, a validly signed program in a hidden folder is listed for review rather than high.
- **Dependency and lockfile checks** (offline; no package names leave the machine), for `package.json`, `package-lock.json`, `yarn.lock` and `pnpm-lock.yaml`: git and raw-URL dependencies, downloads from unfamiliar hosts, changed contents for the same version, new install scripts, and names one letter from popular packages (rules RS-101 to RS-106). They run in every scan mode and therefore in the git hooks.
- **Startup-script checks:** RS-022 flags an `init` loader anywhere in a dev/start/test script; RS-023 escalates a startup file that the same update changed to run commands or look up a remote host.
- **Repo Guard scan engine** (`packages/repo-scan`): scans an incoming diff, a whole git tree or files on disk
  for malicious-code patterns without checking anything out or running project code.
- **Data-driven rules** (18 at first, 19 with RS-022) in `packages/repo-scan/rules`, each with an ID, a plain-English reason, default action
  (`warn`, `quarantine` or `block`) and its own should-match / should-not-match examples.
- `npm run check:rules`: validates every rule and runs it against its own examples.
- **Ignore file** support. Every entry needs a reason. A `.guardignore` that arrives in an incoming change is never
  trusted; only the user's own file and the one already present at the base revision count.
- Minimal scanner CLI (`packages/repo-scan/src/cli.ts`) with `diff`, `tree` and `worktree` modes and `--json` output.
  Exit code is 1 only for `quarantine` or `block` verdicts.
- `packages/repo-scan/scripts/demo.sh`: builds a throwaway repo from harmless synthetic files and scans it.
- **Shared finding format** (`packages/core`) used by every guard.
- **Runtime Guard v1**: webhook verification for Paystack, Flutterwave, Stripe and generic HMAC with replay
  protection; detectors for IDOR, brute force and credential stuffing, OTP abuse and scraping; ingest service;
  Express middleware that fails open. State is in memory only.
- 45 tests across Runtime Guard, the scanner, the hooks and CLI, dependency checks and the process check, using synthetic git repos, including a 5,000-line performance check.
- `docs/threat-catalogue.md`: the attacks we target, which rules cover them, and known gaps.
- MIT license, README.
- **`guard` CLI** (`packages/cli`): `install [--chain]`, `uninstall`, `doctor`, `mode`, `scan`, `safe-pull`, `safe-clone`, `release`, `ps`.
- **Git hooks that act automatically.** After a pull, merge, rebase, branch switch, fresh clone, cherry-pick or `git reset --hard/--keep/--merge`, the incoming change is scanned and a hostile one is rolled back. Rejected commits are kept under `refs/guard/quarantine/` for review.
- **Modes**: `quarantine` (default; a hostile fresh clone's files are moved aside, never deleted, and `guard release` puts them back), `warn` (print only), `block` (also deletes a hostile fresh clone's files; history stays in `.git`).
- `guard install` never overwrites existing hooks: it refuses unless `--chain` is given, then runs guard first and your previous hooks after, with the same stdin. `guard uninstall` restores `core.hooksPath` and removes only what it added.
- `guard doctor`: reports hooks, chaining, mode, ignore-file problems, npm `ignore-scripts`, and plaintext tokens in `~/.npmrc` (never prints values).
- `packages/cli/scripts/demo-deps.sh`: shows misspelled and raw-URL dependencies being caught, without installing or downloading anything.
- `packages/cli/scripts/demo.sh`: a sandboxed walkthrough (install, clean pull, hostile pull, hostile clone, doctor, uninstall) that never touches the real git config.
- 14 end-to-end tests of the hooks and CLI, run against a throwaway HOME, git config and guard home; they never touch the developer's real setup.

### Changed
- The typosquat check knows more real packages that sit one letter from another (`color`, `xlsx`, `jose` and others), after `color` and `xlsx` were wrongly flagged in a real repository.
- RS-004 only counts escape runs that spell letters, so whitespace tables in vendored libraries are no longer flagged.
- Hooks use cheap shell checks so ordinary `git commit` and `git checkout` do not start the scanner.
- Tuned rules after scanning real repositories for false positives:
  - RS-003 (blockchain RPC hosts) is now warn-only, low confidence, split out from the specific known-bad indicators in RS-002.
  - RS-006 ignores the common `new Function("return this")()` bundler shim.
  - RS-009 (whitespace-hidden code) only checks code and config files, not docs or data.
  - RS-011 (repo hook directories such as `.husky`) is warn-only.
  - RS-012 no longer flags Android `gradlew.bat`.

### Fixed
- `guard install` no longer silently disables other git hooks. Hooks such as `pre-commit` and `pre-push` are passed through to the repository's own `.git/hooks`, or with `--chain` to your previous global folder. Re-run `guard install` to pick this up.
- `guard doctor` now says clearly that automatic checks do not run in a repository that sets its own `core.hooksPath`.
- The scanner no longer flags its own repository. Rule patterns and examples that contain the strings they detect are stored as split fragments (`parts`) and joined on load; the test, demo and docs strings are assembled at runtime. A new test (`safeship scans clean on itself`) fails if any file in the repo trips the scanner, so this cannot regress.

### Security
- `main` is protected against force pushes and deletion.

### Not yet built
- Continuous monitoring, and checking login items.
- macOS and Linux only; Windows is untested.
- Scanning the code inside installed packages (`node_modules`), online package age/maintainer/advisory lookups, non-JavaScript dependencies, GitHub App, dashboard, persistent storage.
