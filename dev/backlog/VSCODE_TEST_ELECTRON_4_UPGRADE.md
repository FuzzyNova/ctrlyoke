# Upgrade @vscode/test-electron 3 → 4

**Status:** blocked. Dependabot ignores @vscode/test-electron majors (`.github/dependabot.yml`); delete that entry to get the PR back.

## Why it's blocked

4.0.0 declares `engines.node: ">=24.5"`. ctrlyoke's `engines.node` floor is `>=22.12.0`, and CI runs Node 22. It is a dev dependency used only to launch VS Code for the extension-host tests (`src/test/runTest.ts`), so nothing ships to users, but contributors on a supported Node would get an unsupported test runner. Dependabot PR #39 passed CI on Node 22, because npm only warns about an engine mismatch. That doesn't make it supported, so the PR was closed.

## What unblocks it

Raising the Node version used for development and CI to 24.5 or higher, either with the `engines.node` floor or on its own.

## What the upgrade has to check

- `npm test` on Windows, macOS and Linux: `runTests`, and `downloadAndUnzipVSCode` resolved once for all shards.
- `npm run test:extension:coverage`, which relies on `NODE_V8_COVERAGE` reaching the spawned VS Code process.
