**New: look inside your installed packages**

```bash
npm install --ignore-scripts
safeship packages
```

- Searches `node_modules` (including nested, scoped and pnpm layouts) for known malware patterns and disguised image or font files
- Lists the packages that run a script at install time, and flags ones that download or hide what they run
- Reads files only; nothing is executed

**Limits:** only high-confidence patterns are applied, so a new or well-disguised malicious package can pass. It is not part of the git hooks; run it yourself. A clean result does not prove the packages are safe.

**Upgrading:** in your clone, run `git pull` and `npm install`. See the [quick start](https://github.com/AbdlKabeer/safeship/blob/v0.2.0/docs/quickstart.md).
