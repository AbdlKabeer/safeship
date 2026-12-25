# Quick start

For macOS and Linux, with git and Node 22.18 or newer. About five minutes.

## 1. Install

```bash
git clone https://github.com/AbdlKabeer/safeship.git
cd safeship
npm install
npm install -g ./packages/cli
```

If `npm install -g` fails with a permissions error, do not use `sudo`; point npm at a folder you own, or use a Node version manager.

This adds the `safeship` command (`guard` is the same thing). It links to the folder you cloned, so **keep that folder where it is**.

## 2. See where you stand

```bash
safeship doctor
```

`FAIL ... hooks are not installed` is expected at this point.

## 3. Turn on automatic checks

```bash
safeship install
```

If you already use global git hooks, it stops and changes nothing. Run `safeship install --chain` to keep yours working alongside it.

## 4. Use it

| You want to | Run |
|---|---|
| Clone a repo you do not trust | `safeship safe-clone <url>` |
| Pull with a check first | `safeship safe-pull` |
| Check the folder you are in | `safeship scan` |
| Look inside installed packages (on `main`, after v0.1.0) | `safeship packages` |
| Look for suspicious background processes | `safeship ps` |

With the hooks installed, ordinary `git pull`, `clone` and branch switches are also checked, just after the files arrive. For code you do not trust, prefer `safe-clone`, which checks before writing any files.

## When something is flagged

1. **Do not run it.** No `npm install`, no dev server, and do not open the folder in an editor that runs tasks automatically.
2. Read the finding: the rule, the file and the line.
3. A rejected pull is kept for review; the message shows the `git diff` command. A quarantined clone's files can be restored with `safeship release` after you have checked them.
4. If it is a false alarm, add a line to `~/.config/guard/ignore`. A reason is required:

   ```text
   RS-007 scripts/build.js -- our own build script, reviewed
   ```

## If you already ran something bad

1. Disconnect the computer from the network.
2. From a **different** device, change passwords and revoke tokens and keys (git host, npm, cloud, payment providers). Move any crypto funds to a new wallet.
3. Run `safeship ps` and keep a note of what it shows. A clean result does not prove the machine is clean.
4. For a serious incident, get professional help and consider reinstalling the system.

## Remove it

```bash
safeship uninstall
npm uninstall -g @safeship/cli
```
