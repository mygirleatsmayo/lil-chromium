# PR #88 findings ledger

Fixed point `origin/main` (`f285845`). Full review of `d2b2fd6`: [Standards](https://github.com/mygirleatsmayo/lil-chromium/pull/88#issuecomment-7811043018), [Spec](https://github.com/mygirleatsmayo/lil-chromium/pull/88#issuecomment-7811044321). Verdicts by mygirleatsmayo.

## Settled

- The version rule: `version` is a three-number SemVer that goes up with every PR that changes shipped files; `version_name` is that version plus a slug; test-only changes need no bump. The app's `CFBundleShortVersionString` is that `version`, and `CFBundleVersion` is the git commit count.

## Findings

- S1 · `package.json` `engines.node` · fix · The floor covers only Node releases the lint tools support. Raising it within the 22 line is allowed: the releases below it are superseded.
- S2 · `eslint.config.js` `no-unused-vars` · fix · The `_` opt-out for unused names works the same in `extension/` as everywhere else.
- S3 · block-wide `no-await-in-loop` disables in `extension/background.js` and `scripts/focus-loop.mjs` · fix · Each exemption covers only the await it was reviewed for and gives its reason. A new await in those loops is linted.
- S4, P1 · `scripts/check-version.mjs` `SHIPPED` · fix · Every file that changes the built app or the bundled extension counts as shipped, including `scripts/bundle-app.sh` and `brand/`. Which Mac targets ship has one source of truth, or the places that record it point to each other.
- S5 · `extension/focus-trace.js` `isLil` · fix · No helper that only forwards one call.
- S6 · `.github/workflows/check.yml` · fix · One CI job sets up Node and installs dependencies for both the extension tests and lint.
- S7, P2 · `AGENTS.md` · fix · The version line says only what the check can't (the app and extension share `version`; the build number is the commit count) and points to the check. The Validate line includes `pnpm lint`.
- P3 · runtime changes in `119b4bc` · won't-fix: mygirleatsmayo accepted them after the [runtime review](https://github.com/mygirleatsmayo/lil-chromium/pull/88#issuecomment-7810141028).

## Remediation round 1

Reviewed `d2b2fd6...ad357f9` ([report](https://github.com/mygirleatsmayo/lil-chromium/pull/88#issuecomment-7811422753)). S1, S2, S3, S5, S6, S7, and P2 are resolved. S4 and P1 are partly resolved: `scripts/bundle-app.sh` lists what the bundle contains but did not point to `SHIPPED`.

- R1 · `eslint.config.js` ignores · fix · `pnpm lint` and the pre-commit hook lint only source, never the extension copies in build output.

Both are small, so the orchestrator fixed them: `bundle-app.sh` now points to `SHIPPED`, and lint skips `mac/build/` and `mac/.build/`. `pnpm lint` went from 906 errors to clean with build output present.
