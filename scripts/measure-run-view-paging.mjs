#!/usr/bin/env node
// Measures the paged form of a run history (dev/backlog/RUN_VIEW_PAYLOAD_FOLLOWUPS.md).
//
// Usage: node scripts/measure-run-view-paging.mjs <run-dir | manifest.json>
//
// Needs `npm run compile-tests` first. The run directory is only read; point it
// at a COPY of a real run if you do not want a loader that enriches snapshots
// (git lookups) anywhere near the original. Loads the history as
// `RunViewPublisher.readAddressedRunView` does (`OutputHistoryManager.loadHistory`,
// then the snapshot-content strip, mirrored below because the publisher itself
// imports vscode).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = (rel) => require(path.join(root, "out", rel));

const target = process.argv[2];
if (!target) {
  console.error("usage: measure-run-view-paging.mjs <run-dir | manifest.json>");
  process.exit(2);
}
const manifestPath = target.endsWith(".json")
  ? path.resolve(target)
  : path.join(path.resolve(target), "manifest.json");
if (!fs.existsSync(manifestPath)) {
  console.error(`no manifest at ${manifestPath}`);
  process.exit(2);
}

// Everything the loader might create (usage stores, state home) goes to a
// scratch directory, never to the real ctrlyoke home.
const scratchRoot = fs.mkdtempSync(
  path.join(os.tmpdir(), "run-view-paging-ws-")
);
process.env.CTRLYOKE_HOME = path.join(scratchRoot, "home");
out("utils/RunHistoryStoragePolicy.js").initializeRunHistoryLocation(
  out("types/DashboardConstants.js").RUN_HISTORY_LOCATIONS.WORKSPACE
);

const { OutputHistoryManager } = out(
  "core/orchestration/OutputHistoryManager.js"
);
const { buildPagedRunHistory } = out("utils/RunViewPagedHistory.js");
const { RUN_VIEW_PAGE_BUDGET_BYTES, RUN_VIEW_INITIAL_BODY_BUDGET_BYTES } = out(
  "utils/RunViewPaging.js"
);
const { findRunViewBodyCandidates } = out("utils/RunViewBodyFind.js");

/** Mirror of `stripSnapshotContents` in RunViewPublisher.ts. */
function stripSnapshotContents(history) {
  const stripSnapshot = (snapshot) =>
    snapshot && {
      ...snapshot,
      changedFiles: snapshot.changedFiles.map((change) => {
        if (
          change.beforeContent === undefined &&
          change.contentToRestore === undefined
        ) {
          return change;
        }
        const { beforeContent, contentToRestore, ...indexEntry } = change;
        return { ...indexEntry, contentAvailableOnDemand: true };
      }),
    };
  const stripOutputs = (outputs) =>
    Object.fromEntries(
      Object.entries(outputs).map(([index, output]) => [
        index,
        {
          ...output,
          workspaceSnapshot: stripSnapshot(output.workspaceSnapshot),
        },
      ])
    );
  return {
    ...history,
    promptOutputs: stripOutputs(history.promptOutputs),
    ...(history.finalStepOutputs
      ? { finalStepOutputs: stripOutputs(history.finalStepOutputs) }
      : {}),
  };
}

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(2)} MB`;
try {
  const manager = new OutputHistoryManager(scratchRoot);
  let started = Date.now();
  const loaded = await manager.loadHistory(manifestPath);
  const history = stripSnapshotContents(loaded);
  console.log(`loadHistory: ${Date.now() - started} ms`);
  console.log(
    `orderedEntries ${history.orderedEntries.length}, activityEntries ${history.activityEntries?.length ?? 0}`
  );

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  started = Date.now();
  const paged = buildPagedRunHistory(history, {
    pageBudgetBytes: RUN_VIEW_PAGE_BUDGET_BYTES,
    nextSequence: manifest.nextSequence ?? 0,
    measureFull: true,
  });
  console.log(`buildPagedRunHistory: ${Date.now() - started} ms`);

  const initialPages = {};
  let initialBytes = 2;
  for (const page of [...paged.pageTable]
    .filter((entry) => entry.kind === "events")
    .reverse()) {
    const body = paged.pages[page.id];
    const addition =
      Buffer.byteLength(JSON.stringify(page.id)) +
      1 +
      Buffer.byteLength(JSON.stringify(body)) +
      (Object.keys(initialPages).length ? 1 : 0);
    if (initialBytes + addition > RUN_VIEW_INITIAL_BODY_BUDGET_BYTES) break;
    initialPages[page.id] = body;
    initialBytes += addition;
  }
  const firstMessage = {
    history: paged.history,
    pagedHistory: true,
    nextSequence: manifest.nextSequence ?? 0,
    pageTable: paged.pageTable,
    initialPages,
  };
  const firstBytes = Buffer.byteLength(JSON.stringify(firstMessage));
  console.log(
    `first message (history, page table and initial pages): ${firstBytes} bytes (${mb(firstBytes)})`
  );
  for (const [query, caseSensitive] of [
    ["the", false],
    ["ENOENT", true],
    ["zzqxv-no-such-text", false],
  ]) {
    started = performance.now();
    const result = findRunViewBodyCandidates(paged, query, caseSensitive);
    console.log(
      `find ${JSON.stringify(query)} (caseSensitive=${caseSensitive}): ${(performance.now() - started).toFixed(2)} ms, candidates ${result.candidates.length}, truncated ${result.truncated}`
    );
  }

  const { stats } = paged;
  const rows = [
    ["full history", stats.fullBytes],
    ["light layer (first message minus initial bodies)", stats.lightBytes],
    ["  stubs", stats.stubBytes],
    ["  text and other entries", stats.textAndOtherBytes],
    ["  step outputs", stats.stepOutputBytes],
    ["  metadata", stats.metadataBytes],
    ["bodies (all pages)", stats.bodyBytes],
  ];
  for (const [label, bytes] of rows)
    console.log(`${label.padEnd(50)} ${mb(bytes)}`);
  console.log(
    `aggregate events by reference: ${stats.aggregateRefHits} hits (${mb(stats.aggregateRefBytes)} not sent), ` +
      `${stats.aggregateLiteralEvents} literal; empty activity slices dropped: ${stats.droppedEmptySlices}`
  );
  console.log(
    `stubs ${stats.stubCount}, bodies ${stats.bodyCount}, pages ${stats.pageCount}`
  );
  const sizes = stats.pageBytes;
  console.log(
    `page bytes: min ${mb(sizes.min)}, p50 ${mb(sizes.p50)}, p90 ${mb(sizes.p90)}, max ${mb(sizes.max)}`
  );
  const byKind = {};
  for (const page of paged.pageTable) {
    byKind[page.kind] ??= { pages: 0, bytes: 0 };
    byKind[page.kind].pages += 1;
    byKind[page.kind].bytes += page.bytes;
  }
  for (const [kind, v] of Object.entries(byKind)) {
    console.log(`  ${kind}: ${v.pages} pages, ${mb(v.bytes)}`);
  }
} finally {
  fs.rmSync(scratchRoot, { recursive: true, force: true });
}
