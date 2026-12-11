# npm CLI package publishes a repository URL npm has to correct

- **Found:** 2026-12-11 by Claude Code, in the 0.11.0 release run's "Stage npm CLI package" step
- **Area:** `scripts/build-npm-package.mjs`
- **Resolution:** fixed in this commit

## Symptom

`npm stage publish` in `.github/workflows/release.yml` warns:

```
npm warn stage npm auto-corrected some errors in your package.json when publishing.  Please run "npm pkg fix" to address these errors.
```

`npm publish --dry-run` on the built package names the field:

```
npm warn publish "repository.url" was normalized to "git+https://github.com/FuzzyNova/ctrlyoke.git"
```

The staged package is fine (npm corrects the field), but every release logs the
warning and the published manifest differs from the one ctrlyoke built.

## Steps to Reproduce

1. `node scripts/build-npm-package.mjs <dir>`
2. `cd <dir> && npx npm@11.21.0 publish --dry-run`
3. The warning above is printed.

## Root Cause

`buildNpmPackageJson()` copies `repository` from the root `package.json`, whose
`url` is `https://github.com/FuzzyNova/ctrlyoke`. npm's normalized form for a GitHub
repository is `git+https://github.com/FuzzyNova/ctrlyoke.git`.

## Suggested Fix

Write the normalized URL in the npm manifest built by `buildNpmPackageJson()`. Leave
the root `package.json` as it is: `vsce` reads its `repository` for the Marketplace
listing, so changing it there risks the VSIX for no gain.
