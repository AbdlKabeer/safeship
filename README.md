# safeship

Security for small engineering teams. Guard the developer, the repo and the running API, without an enterprise price tag or a security team.

> **Status: early (v0.2.0), built in public.** Repo Guard scans and rolls back automatically through git hooks, checks dependencies, and can look for suspicious background processes (macOS and Linux). Runtime Guard's first version works but is in-memory only. See the [roadmap](#roadmap).

Website: https://abdlkabeer.github.io/safeship/

## Why

Most breaches at small companies are not clever. A "take-home test" repo that steals your keys when you run it. A bot guessing passwords. A fake "payment successful" webhook. One user quietly looping through other users' order IDs. safeship is a set of small, focused guards for these.

## What is in here

### Repo Guard: check code before you run it

Scans what a `git pull`, clone or branch switch is about to bring in, without checking anything out and without ever executing project code.

- Three scan modes: `diff` (an incoming change), `tree` (a whole revision, e.g. a fresh clone) and `worktree` (files already on disk).
- 19 data-driven line and file rules in [`packages/repo-scan/rules`](packages/repo-scan/rules), plus 7 dependency and startup checks in [`deps.ts`](packages/repo-scan/src/deps.ts). Each data-driven rule has an ID, a plain-English reason and its own should-match / should-not-match examples, checked by `npm run check:rules`.
- Rule files store detection strings as split fragments so the scanner scans its own repo clean (checked by a test).
- Each finding has a severity, a confidence and a default action: `warn`, `quarantine` or `block`.
- An ignore file where **every entry needs a reason**. A `.guardignore` that arrives inside an incoming change is never trusted, because an attacker could use it to silence the scanner.
- **Automatic protection:** `guard install` adds global git hooks. After a pull, merge, rebase, branch switch, fresh clone, cherry-pick or `git reset --hard`, the incoming change is scanned and a hostile one is rolled back. Rejected commits are kept under `refs/guard/quarantine/` so you can review them.
- **Dependency and lockfile checks:** git or raw-URL dependencies, lockfiles pointing at unfamiliar hosts, altered package contents, new install scripts, likely typosquats, and startup scripts that run a hidden loader. All offline.
- **Installed packages:** `guard packages` looks inside `node_modules` for known malware patterns and lists what runs at install time.
- **Background process check:** `guard ps` looks for suspicious running processes, their outside connections, and startup entries (LaunchAgents, cron, shell files). It only reports; it never kills or deletes anything.
- Local only: your source code is never sent anywhere.

### Runtime Guard: watch a live API

- Webhook signature and replay verification for Paystack, Flutterwave and Stripe, plus a generic HMAC verifier.
- Detectors for broken object-level authorization (IDOR), brute force and credential stuffing, OTP abuse, and scraping.
- An ingest service and an Express middleware that fails open: if the guard is down, your API keeps working.

Runtime Guard state is in memory only for now. It is not production-ready.

## Install

```bash
git clone https://github.com/AbdlKabeer/safeship.git
cd safeship
npm install
npm install -g ./packages/cli
safeship doctor
```

The [quick start](docs/quickstart.md) covers turning on the automatic checks, what to do when something is flagged, and removing it.

## Try it

Requires Node 22.18 or newer (it runs TypeScript directly).

```bash
git clone https://github.com/AbdlKabeer/safeship.git
cd safeship
npm install

# validate the rules and run every rule against its own examples
npm run check:rules

# run the tests
npm test

# build a throwaway repo from harmless synthetic files and scan it three ways
bash packages/repo-scan/scripts/demo.sh   # scanner
bash packages/cli/scripts/demo.sh         # git hooks and rollback, fully sandboxed
bash packages/cli/scripts/demo-deps.sh    # typosquat and raw-URL dependency detection
```

### Install the git hooks

```bash
npm run guard -- doctor              # see what protects this machine
npm run guard -- install             # set up global git hooks
npm run guard -- install --chain     # use this if you already have a global core.hooksPath
npm run guard -- mode                # quarantine (default), warn or block
npm run guard -- uninstall           # restores your git config exactly
```

Modes: `quarantine` (default) rolls a bad pull back and, for a bad fresh clone, moves the files aside (nothing is deleted; `guard release` puts them back). `warn` only prints. `block` also deletes a bad fresh clone's files (history stays in `.git`).

Your other hooks keep running: safeship passes them through. A repository that sets its own `core.hooksPath` (tools such as Husky do) bypasses the automatic checks; `guard doctor` run inside it will tell you, and `git safe-pull` still works.

Not ready to install hooks? `guard safe-pull` and `guard safe-clone <url>` scan first and only merge or check out if clean.

### Check installed packages

```bash
npm install --ignore-scripts     # fetch packages without running their scripts
safeship packages                # then look inside them
```

It reads files only. It applies just the high-confidence rules, so it is quieter and also narrower than `scan`. It does not run from the git hooks.

### Check what is already running

```bash
npm run guard -- ps             # read-only: processes, outside connections, startup entries
npm run guard -- ps --json      # the same, machine-readable
```

`high` means look at it now, `review` means check that you recognise it. A match is not proof. The output shows your username and what you run, so do not share it publicly. Exit code is `1` when anything is `high`.

Scan a repo you already have:

```bash
cd /path/to/some/repo
node /path/to/safeship/packages/repo-scan/src/cli.ts tree HEAD
node /path/to/safeship/packages/repo-scan/src/cli.ts diff <base> <head>
node /path/to/safeship/packages/repo-scan/src/cli.ts worktree .
```

Exit code is `1` only for a `quarantine` or `block` verdict, so warnings do not interrupt normal use. Add `--json` for the machine-readable finding format.

## What this is not

- It is **signature and heuristic based**. It catches known loader patterns, obfuscation tricks and auto-run traps. A new campaign with different markers can pass. It reduces risk; it does not guarantee a repo is safe.
- `guard ps` is a one-off check, not continuous monitoring. It looks at your own user's processes and only spots known tricks: malware with an ordinary name, or hiding inside developer tool folders, can pass. A clean result does not prove a clean machine.
- `guard packages` only catches known and very obvious tricks inside `node_modules`. A new or well-disguised malicious package can pass. It does not check CI workflows, and only understands JavaScript dependencies.
- The typosquat check compares against a built-in list of popular names, so it can miss some and occasionally flag a real package.
- It does not replace code review, MFA, or keeping tokens out of plaintext files.

False positives matter as much as misses. If a rule flags something legitimate, please open an issue with the rule ID and the (non-sensitive) file context.

## Roadmap

1. Scan engine, rules, ignore file (done).
2. Git hooks and the `guard` CLI (done): automatic scanning and rollback, quarantine by default.
3. Dependency, lockfile and startup-script checks (done).
4. Background process and persistence check, `guard ps` (done, early).
5. Documentation, CI and first tagged release, v0.1.0 (done).
6. Scanning inside installed packages (done, early), released in v0.2.0.
7. **Next:** a shared alert pipeline, persistent storage and a dashboard.
8. A GitHub App for pull request and dependency scanning.

## Layout

```
packages/core/           shared finding format
packages/repo-scan/      Repo Guard: rules, engine, scanner CLI
packages/cli/            the `guard` command and git hooks
packages/webhook-guard/  webhook verifiers
packages/detectors/      Runtime Guard detectors
packages/sdk-express/    Express middleware
apps/ingest/             Runtime Guard ingest service
docs/threat-catalogue.md what we defend against, and known gaps
```

## Changelog

Every change is recorded in [CHANGELOG.md](CHANGELOG.md).

## Reporting a vulnerability

Please do not post exploit details in a public issue. See [SECURITY.md](SECURITY.md). To help in other ways, see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
