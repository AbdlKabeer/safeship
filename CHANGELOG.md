# Changelog

All notable changes to safeship are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). The project is pre-release, so
everything sits under "Unreleased" until the first tagged version.

## [Unreleased]

### Added
- **Repo Guard scan engine** (`packages/repo-scan`): scans an incoming diff, a whole git tree or files on disk
  for malicious-code patterns without checking anything out or running project code.
- **18 data-driven rules** in `packages/repo-scan/rules`, each with an ID, a plain-English reason, default action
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
- 15 tests (5 Runtime Guard, 10 repo-scan using synthetic git repos), including a 5,000-line performance check.
- `docs/threat-catalogue.md`: the attacks we target, which rules cover them, and known gaps.
- MIT license, README.

### Changed
- Tuned rules after scanning real repositories for false positives:
  - RS-003 (blockchain RPC hosts) is now warn-only, low confidence, split out from the specific known-bad indicators in RS-002.
  - RS-006 ignores the common `new Function("return this")()` bundler shim.
  - RS-009 (whitespace-hidden code) only checks code and config files, not docs or data.
  - RS-011 (repo hook directories such as `.husky`) is warn-only.
  - RS-012 no longer flags Android `gradlew.bat`.

### Fixed
- The scanner no longer flags its own repository. Rule patterns and examples that contain the strings they detect are stored as split fragments (`parts`) and joined on load; the test, demo and docs strings are assembled at runtime. A new test (`safeship scans clean on itself`) fails if any file in the repo trips the scanner, so this cannot regress.

### Security
- `main` is protected against force pushes and deletion.

### Not yet built
- Git hooks and the `guard` CLI (`install`, `uninstall`, `safe-pull`, `safe-clone`, `doctor`): the pieces that scan
  automatically and roll back a bad pull.
- Dependency and lockfile checks, GitHub App, dashboard, persistent storage.
