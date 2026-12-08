import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { suite, test } from "mocha";

/**
 * Guard for the linked-step read boundary (`STEP_PRESET_REFERENCES_PLAN.md`,
 * stage 1): a run or working file on disk may hold `{ preset, params }`
 * references in place of steps, and every reader of its steps must see them
 * expanded (`expandStepPresetReferences`, or `normalizeParsedWorkingFile` /
 * `readWorkingFileFromDisk`, which call it). A raw `JSON.parse(...) as
 * WorkingFile` that reads `steps` shows a pending linked step with no prompt,
 * or loses an edit made to it.
 *
 * The test scans the non-test sources for such a parse and fails for a new
 * one that neither wraps itself in the boundary nor appears in
 * {@link ALLOWED_RAW_READERS}. Add an entry only for a reader that cannot
 * observe a step's content, and say why.
 *
 * What counts as a raw parse of a run/working file ({@link isRunFileParse}):
 * a `JSON.parse(...)` whose result is cast to `WorkingFile` (directly, or
 * through a `): WorkingFile` annotation), or whose argument reads one of the
 * run-file paths (`runFilePath`, `runStatePath`, `draftFilePath`,
 * `workingFilePath`), or whose result is assigned to a variable named for a
 * run file. The cast alone missed readers that cast to a narrower type
 * (`as { steps?: unknown[] }`, `as PromptFile`) or not at all.
 */

/** How many characters before a parse may hold the boundary call wrapping it. */
const WRAPPER_WINDOW = 220;

/** Characters of the statement after a parse's closing paren that hold its cast. */
const CAST_WINDOW = 80;

const BOUNDARY_CALLS = [
  "expandStepPresetReferences(",
  "normalizeParsedWorkingFile(",
];

/** Raw readers of a run/working file: file (repo-relative) → count and reason. */
const ALLOWED_RAW_READERS: Record<string, { count: number; reason: string }> = {
  "src/mcp-server.ts": {
    count: 2,
    reason: "reads `_runtime` (run state) only, never steps",
  },
  "src/ui/UndoRedoCoordinator.ts": {
    count: 1,
    reason: "reads `_runtime.importedFrom` only",
  },
  "src/core/WorkflowOrchestrator.ts": {
    count: 2,
    reason: "merge actions read `_runtime.worktree` only",
  },
  "src/core/WorkingFileManager.ts": {
    count: 3,
    reason:
      "the previous file for write diagnostics, the `_runtime` schema check before a raw restore, and the pending-rewind begin, which clears runtime in a copy it writes back (a pending reference stays a reference)",
  },
  "src/core/orchestration/ChildRunStore.ts": {
    count: 2,
    reason:
      "`readRunRuntime` returns `_runtime` and nothing else, and the parseability check of a child's `run.json` keeps no value",
  },
  "src/core/orchestration/ExternalRunWatchCoordinator.ts": {
    count: 1,
    reason: "reads `_runtime.executionState` and its lock fields only",
  },
  "src/core/orchestration/DraftRevisionPrecondition.ts": {
    count: 1,
    reason: "a revision precondition; callers read no step from the draft",
  },
  "src/core/orchestration/GlobalWorkflowStatusService.ts": {
    count: 1,
    reason: "reports `_runtime` state only",
  },
  "src/core/orchestration/HiddenLineageReservation.ts": {
    count: 1,
    reason: "reads `_runtime.executionState` only",
  },
  "src/core/orchestration/OutputHistoryManager.ts": {
    count: 3,
    reason:
      "reads `_runtime.worktree`, the workflow-level `harness`/`model`, and rewrites `_runtime.tokenTotals` (the steps pass through as read)",
  },
  "src/core/orchestration/RunBundleExporter.ts": {
    count: 1,
    reason:
      "exports the run file as it is on disk; the importing side reads through the boundary",
  },
  "src/core/orchestration/RunLifecycleService.ts": {
    count: 2,
    reason:
      "revision publication and the continuation target's state check read revisions and `_runtime` only",
  },
  "src/core/orchestration/RunTreeLockState.ts": {
    count: 1,
    reason: "reads `_runtime.executionState` only",
  },
  "src/core/orchestration/RunViewPublisher.ts": {
    count: 2,
    reason:
      "revision stamp and workflow-level properties invalidation (steps are destructured away)",
  },
  "src/ui/WorkflowLibraryHandlers.ts": {
    count: 1,
    reason:
      "the Save dialog reads the descriptor and `_runtime.pendingRewind` of the working file; the definition it saves goes through `readAuthoredWorkflowForSave`, which expands first",
  },
  "src/utils/RunDefinitionAnchor.ts": {
    count: 1,
    reason:
      "`verifyRunDefinitionFile` returns the raw file with its verdict; every step reader of it expands the result",
  },
  "src/utils/WorkflowLockManager.ts": {
    count: 2,
    reason: "reads `_runtime.executionState` of a run file only",
  },
  "src/utils/WorkingFileMetadata.ts": {
    count: 1,
    reason: "reads last-activity timestamps from `_runtime`",
  },
};

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (
        ["test", "webview-react", "generated", "node_modules"].includes(
          entry.name
        )
      )
        continue;
      sourceFiles(full, out);
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
      out.push(full);
    }
  }
  return out;
}

/** The index of the paren closing the `JSON.parse(` call opening at `start`. */
function closingParen(text: string, start: number): number {
  let depth = 0;
  for (let i = start + "JSON.parse".length; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return i;
  }
  return text.length;
}

const RUN_FILE_PATH_READ =
  /readFile(?:Sync)?\([^;]*?\b(?:runFilePath|runStatePath|draftFilePath|workingFilePath)\b/;

/** Whether the `JSON.parse(` at `start` reads a run or working file. */
function isRunFileParse(text: string, start: number): boolean {
  const end = closingParen(text, start);
  const call = text.slice(start, end + 1);
  const tail = text.slice(end + 1, end + 1 + CAST_WINDOW);
  const head = text.slice(Math.max(0, start - 160), start);
  const line = head.slice(head.lastIndexOf("\n") + 1);
  return (
    /^\s*\)?\s*as\s+(?:Parsed)?WorkingFile\b/.test(tail) ||
    /:\s*(?:Parsed)?WorkingFile\b/.test(line) ||
    RUN_FILE_PATH_READ.test(call) ||
    /\b(?:workingFile|runFile|runningFile)\s*(?::[^=]+)?=\s*(?:await\s*)?\(?\s*$/.test(
      head.trimEnd()
    ) ||
    // `as PromptFile` on a read of a run's file (the cast names the shape).
    (/^\s*as\s+PromptFile\b/.test(tail) &&
      /runStatePath|runFilePath/.test(call))
  );
}

suite("run file read boundary guard", () => {
  test("every raw parse of a working file goes through the linked-step read boundary or is allowlisted", () => {
    const unguarded = new Map<string, number>();
    for (const file of sourceFiles(path.join(REPO_ROOT, "src"))) {
      const text = fs.readFileSync(file, "utf8");
      for (const match of text.matchAll(/JSON\.parse\(/g)) {
        if (!isRunFileParse(text, match.index!)) continue;
        const before = text.slice(
          Math.max(0, match.index! - WRAPPER_WINDOW),
          match.index
        );
        if (BOUNDARY_CALLS.some((call) => before.includes(call))) continue;
        const key = path.relative(REPO_ROOT, file).split(path.sep).join("/");
        unguarded.set(key, (unguarded.get(key) ?? 0) + 1);
      }
    }
    const problems: string[] = [];
    for (const [file, count] of unguarded) {
      const allowed = ALLOWED_RAW_READERS[file];
      if (!allowed || allowed.count !== count) {
        problems.push(
          `${file}: ${count} raw run-file parse(s), ${allowed ? `${allowed.count} allowed` : "none allowed"}`
        );
      }
    }
    for (const file of Object.keys(ALLOWED_RAW_READERS)) {
      if (!unguarded.has(file)) {
        problems.push(
          `${file}: allowlisted but no longer parses raw; remove it`
        );
      }
    }
    assert.deepStrictEqual(
      problems,
      [],
      "A run file's steps must be read through expandStepPresetReferences / normalizeParsedWorkingFile (see this test's header)."
    );
  });

  test("the detector sees the readers the `as WorkingFile` cast missed", () => {
    const sample = (code: string) =>
      isRunFileParse(code, code.indexOf("JSON.parse("));
    assert.ok(sample("const a = JSON.parse(raw) as WorkingFile;"));
    assert.ok(sample("const a: WorkingFile = JSON.parse(raw);"));
    assert.ok(
      sample(
        'const a = JSON.parse(await fs.readFile(workingFilePath, "utf8"));'
      )
    );
    assert.ok(
      sample(
        'const run = JSON.parse(await fs.readFile(WorkflowPaths.runStatePath(r, a), "utf8")) as PromptFile;'
      )
    );
    assert.ok(sample("workingFile = JSON.parse(raw);"));
    assert.ok(
      !sample(
        'const cfg = JSON.parse(await fs.readFile(settingsPath, "utf8"));'
      )
    );
    assert.ok(!sample("const event = JSON.parse(line);"));
  });
});
