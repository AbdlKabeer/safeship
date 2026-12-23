# Contributing

The most useful things you can send, in order: a false positive, a real attack that safeship missed (see [SECURITY.md](SECURITY.md) if it is a way around the scanner), and your story of what happened to you.

## Set up

```bash
npm install
npm run typecheck && npm run check:rules && npm test && npm run guard -- scan
```

All four must pass.

## Adding a rule

- Rules live in `packages/repo-scan/rules`. Each needs an ID, a plain-English `why`, and `shouldMatch` / `shouldNotMatch` examples.
- The repository must scan clean with its own scanner, so store detection strings as `parts` fragments and build them at runtime in tests.
- A rule that flags normal code gets switched off by users. Try it on real projects first, and do not share their contents.

## Ground rules

- No runtime dependencies without a strong reason.
- Never add real malware, secrets or anyone's private code to the repository.
- Checks must not execute code from the project being scanned.
