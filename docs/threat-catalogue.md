# Repo Guard threat catalogue (v0)

Each threat lists how it works, which rules target it, and what is **not** covered yet.
Rule IDs refer to `packages/repo-scan/rules/*.json`. Every rule carries its own synthetic
test examples; run `npm run check:rules`.

| ID | Threat | How it works | Rules | Known gaps |
|----|--------|--------------|-------|------------|
| T1 | **Fake recruiter / take-home repo** | Dev is asked to clone and run a "test project". A loader hidden in a config file, `init`, `api.js`, a fake font or an npm script fetches and runs a remote payload that steals keys and wallets. | RS-001..009, RS-012..016, RS-020, RS-021 | New campaigns with different markers, payloads in non-JS languages, short obfuscated lines |
| T2 | **Malicious or hijacked dependency** | A new or taken-over package runs code in an install script, or exfiltrates secrets when imported. | RS-007, RS-020, RS-101..107 | Lockfiles, typosquats and git/tarball dependencies are covered by RS-101 to RS-106; maintainer changes are not |
| T3 | **Poisoned PR / insider change** | A small commit hides code in a build script or config using obfuscation or whitespace tricks. | RS-004..009 | Logic bombs written in plain readable code |
| T4 | **Auto-run on open/commit** | Editor tasks or repo hooks run commands without you running anything. | RS-010, RS-011 | `.idea`, devcontainer, Makefile targets, Dockerfile build steps |
| T5 | **Credential theft after compromise** | Plaintext tokens (npm, cloud) are what the payload steals. | `guard doctor` | Not a scan rule; handled by `guard doctor` |

## Rule severity and defaults

- `critical`/`high` confidence rules default to **block** (known payloads, disguised assets).
- `high` severity with medium confidence defaults to **quarantine**: roll back, keep everything recoverable.
- Low-confidence hints default to **warn**. Example: RS-003 flags blockchain RPC hosts that web3 projects use legitimately.
- The user's policy can override any rule's action. Project `.guardignore` entries must carry a reason (Day 2).

## Changes from the original bash scanner

- Public RPC hosts (blastapi, drpc, publicnode) were hard failures. They are legitimate services, so they are now RS-003: medium severity, low confidence, warn only.
- The specific IP range, wallet and URL path stay as high-confidence RS-002.
- The dynamic-code-constructor rule (RS-006) stays excluded in test files, as before.
- Every rule now has an ID, a plain-English reason, and examples that `npm run check:rules` runs, also in CI.

## Day 2 notes: engine behaviour

- **Three sources, one engine.** `scanDiff` (what a pull brings in), `scanTree` (fresh clone / branch switch), `scanWorktree` (files on disk). All read through git plumbing or plain file reads; project code is never executed.
- **Ignore file trust.** Entries come from the user's own `~/.config/guard/ignore` and from `.guardignore` at the *base* revision (already trusted). A `.guardignore` arriving in the incoming change is never honoured, otherwise an attacker could silence the scanner. Every entry needs a reason (`RS-007 scripts/** -- why`); entries without one are rejected with an error.
- **Noise skipped for content rules:** `node_modules`, `*.min.*`, `*.map`, `*.svg`, lockfiles. Path and asset-disguise rules still apply to those files.
- **Caps:** files over 1 MB are not line-scanned, at most 3 findings per rule per file, evidence snippets are cut to about 160 chars.
- **Exit code:** 1 only for `quarantine` or `block` verdicts; warn-only results exit 0 so day-to-day git use isn't interrupted.

## Day 3 notes: hooks and rollback

- **Entry points covered:** pull/merge, `pull --rebase`, branch switch, fresh clone, cherry-pick, and `reset --hard/--keep/--merge`. The first rollback is `reset --keep` so uncommitted work is preserved.
- **Known window:** a hook runs after files are written, so rollback happens a moment after checkout. `guard safe-pull` and `guard safe-clone` scan *before* anything is written; prefer them for untrusted sources, and never open an untrusted folder in an editor before it has been scanned.
- **Not covered:** a repo opened in an IDE before any git command, downloaded zip files, `npx`/`npm create`, Docker builds, CI, Windows.
- **A repo's own hooks** (`.husky`) are inert while a global `core.hooksPath` is set.

## Day 4 notes: dependencies and startup scripts

| Rule | Catches | Default |
|---|---|---|
| RS-022 | `init` loader in a dev/start/test script | quarantine |
| RS-023 | startup file changed to run commands | quarantine |
| RS-101 | git dependency | warn |
| RS-102 | raw URL dependency | quarantine |
| RS-103 | lockfile host not a registry and not already in use | quarantine (warn on fresh scans) |
| RS-104 | same version, different integrity hash | quarantine |
| RS-105 | new dependency with an install script | warn |
| RS-106 | likely typosquat | quarantine (warn on fresh scans) |

Still open: malicious processes with ordinary names or inside developer tool folders (`guard ps` covers only known tricks), novel or well-disguised code inside installed packages, plain readable malicious code in application source, non-JavaScript ecosystems.

## Day 5 notes: running processes

`guard ps` is read-only and covers what a repo leaves behind: suspicious command lines, their outside connections, LaunchAgents, cron and shell start files. It is a one-off check.

## Day 6 notes: release

v0.1.0. CI runs typecheck, rule examples, tests and a self-scan on Linux and macOS.

## Day 7 notes: installed packages

`guard packages` applies only high-confidence rules (RS-001, RS-002, RS-005, RS-009 with a 200-character gap, RS-015) plus RS-107 for risky install scripts. Files over 5 MB, and anything past 300,000 files, are reported as not checked.

### False positives found by scanning real repos (and fixed)
| Rule | Cause | Fix |
|---|---|---|
| RS-009 | Padded tables in README, padded JSON data | Only code/config files |
| RS-011 | `.husky` is a normal tool | Warn only, low confidence |
| RS-012 | Android `gradlew.bat` | Excluded |
| RS-009 (packages) | Padded lines and test strings in published libraries | 200-character gap followed by code |
| RS-006 | `new Function("return this")()` shim in vendored bundles | Pattern ignores that exact shim |
