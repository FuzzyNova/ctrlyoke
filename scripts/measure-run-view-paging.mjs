#!/usr/bin/env node
// Measures the paged form of a run history (dev/implemented/RUN_VIEW_PAYLOAD_FOLLOWUPS.md).
//
// Usage: node scripts/measure-run-view-paging.mjs <run-dir | manifest.json>
//
// Run with `node --expose-gc` to get post-GC heap numbers.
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
const { secretRedactionService } = out("utils/SecretRedactionService.js");
const v8 = require("node:v8");
const { jsonByteLength } = out("utils/JsonByteLength.js");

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

// --- per-phase memory report -------------------------------------------------
// Phases run synchronously, so the peak inside one cannot be sampled; "end"
// is heapUsed right after the phase with garbage still uncollected (what the
// watchdog would see), "settled" is after a forced GC with the phase's results
// still referenced, and "peak" is the largest `end` seen so far. `rss` is
// process.resourceUsage().maxRSS, which does catch transient peaks.
const phases = [];
let peakEnd = 0;
function gcNow() {
  if (global.gc) global.gc();
}
function sample(label, ms) {
  const end = process.memoryUsage();
  peakEnd = Math.max(peakEnd, end.heapUsed);
  gcNow();
  const settled = process.memoryUsage();
  phases.push({
    label,
    ms,
    end: end.heapUsed,
    peak: peakEnd,
    settled: settled.heapUsed,
    external: settled.external + settled.arrayBuffers,
    rss: process.resourceUsage().maxRSS * 1024,
    heapTotal: v8.getHeapStatistics().total_heap_size,
  });
}
async function phase(label, fn) {
  const started = performance.now();
  const result = await fn();
  sample(label, performance.now() - started);
  return result;
}
function printPhases() {
  if (!global.gc) console.log("(run with --expose-gc for settled numbers)");
  console.log(
    "phase".padEnd(34) +
      ["ms", "heap end", "heap peak", "settled", "ext+ab", "maxRSS"]
        .map((h) => h.padStart(11))
        .join("")
  );
  for (const p of phases) {
    console.log(
      p.label.padEnd(34) +
        [
          p.ms.toFixed(0),
          mb(p.end),
          mb(p.peak),
          mb(p.settled),
          mb(p.external),
          mb(p.rss),
        ]
          .map((c) => c.padStart(11))
          .join("")
    );
  }
}

try {
  const manager = new OutputHistoryManager(scratchRoot);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  gcNow();
  sample("baseline", 0);

  // Production cold path (RunViewPublisher.readCachedRunHistory -> RunHistoryCache.buildEntry
  // -> getDelivery -> deliverRunView -> CtrlYokeHostedServer.serializeTransportMessage).
  let loaded = await phase("loadHistory", () =>
    manager.loadHistory(manifestPath)
  );
  console.log(
    `orderedEntries ${loaded.orderedEntries.length}, activityEntries ${loaded.activityEntries?.length ?? 0}`
  );
  let stripped = await phase("stripSnapshotContents", () =>
    stripSnapshotContents(loaded)
  );
  loaded = undefined;
  let redacted = await phase("redactValue", () => {
    const r = secretRedactionService.redactValue(stripped);
    secretRedactionService.markRedacted(r);
    return r;
  });
  stripped = undefined;

  // What the cache keeps for the history: its serialized size. Production
  // walks the value (`jsonByteLength`); MEASURE_LEGACY_JSON=1 reproduces the
  // earlier behaviour of stringifying it and keeping the string, for a
  // before/after comparison.
  let fullBytes;
  if (process.env.MEASURE_LEGACY_JSON === "1") {
    globalThis.__legacyFullJson = await phase(
      "JSON.stringify(full) + byteLength",
      () => {
        const json = JSON.stringify(redacted);
        fullBytes = Buffer.byteLength(json, "utf8");
        return json;
      }
    );
  } else {
    await phase("jsonByteLength(full)", () => {
      fullBytes = jsonByteLength(redacted);
    });
  }

  const paged = await phase("buildPagedRunHistory", () =>
    buildPagedRunHistory(redacted, {
      pageBudgetBytes: RUN_VIEW_PAGE_BUDGET_BYTES,
      nextSequence: manifest.nextSequence ?? 0,
    })
  );
  secretRedactionService.markRedacted(paged.history);
  for (const page of Object.values(paged.pages))
    secretRedactionService.markRedacted(page);
  const pagedJson = await phase("JSON.stringify(paged.history)", () =>
    JSON.stringify(paged.history)
  );

  const initialPages = {};
  let initialBytes = 2;
  for (const page of [...paged.pageTable]
    .filter((entry) => entry.kind === "events")
    .reverse()) {
    const body = paged.pages[page.id];
    const addition =
      Buffer.byteLength(JSON.stringify(page.id), "utf8") +
      1 +
      Buffer.byteLength(JSON.stringify(body), "utf8") +
      (Object.keys(initialPages).length ? 1 : 0);
    if (initialBytes + addition > RUN_VIEW_INITIAL_BODY_BUDGET_BYTES) break;
    initialPages[page.id] = body;
    initialBytes += addition;
  }
  const firstBytes = await phase("serialize first message", () => {
    const rest = {
      type: "RUN_VIEW_LOADED",
      pagedHistory: true,
      nextSequence: manifest.nextSequence ?? 0,
      pageTable: paged.pageTable,
      initialPages,
    };
    const json = JSON.stringify(secretRedactionService.redactValue(rest));
    return Buffer.byteLength(
      `${json.slice(0, -1)},"history":${pagedJson}}`,
      "utf8"
    );
  });
  console.log(
    `first message: ${firstBytes} bytes (${mb(firstBytes)}); full history ${fullBytes === undefined ? "not measured" : mb(fullBytes)}`
  );
  printPhases();

  for (const [query, caseSensitive] of [
    ["the", false],
    ["ENOENT", true],
    ["zzqxv-no-such-text", false],
  ]) {
    const started = performance.now();
    const result = findRunViewBodyCandidates(paged, query, caseSensitive);
    console.log(
      `find ${JSON.stringify(query)} (caseSensitive=${caseSensitive}): ${(performance.now() - started).toFixed(2)} ms, candidates ${result.candidates.length}, truncated ${result.truncated}`
    );
  }

  const { stats } = paged;
  const rows = [
    ["light layer", stats.lightBytes],
    ["  stubs", stats.stubBytes],
    ["  text and other entries", stats.textAndOtherBytes],
    ["  step outputs", stats.stepOutputBytes],
    ["  metadata", stats.metadataBytes],
    ["bodies (all pages)", stats.bodyBytes],
  ];
  for (const [label, bytes] of rows)
    console.log(`${label.padEnd(50)} ${mb(bytes)}`);
  console.log(
    `stubs ${stats.stubCount}, bodies ${stats.bodyCount}, pages ${stats.pageCount}`
  );
} finally {
  fs.rmSync(scratchRoot, { recursive: true, force: true });
}
