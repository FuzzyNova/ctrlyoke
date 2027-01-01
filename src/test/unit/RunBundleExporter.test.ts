/**
 * RunBundleExporter — the secrets half of export redaction.
 *
 * A run's own redactor is gone once it finishes, so export re-resolves the
 * secrets the definition grants and removes their current values (and their
 * JSON-escaped form, which harnesses print when they echo a config). The
 * path and heuristic halves are covered end to end in
 * `runReplay.integration.test.ts`.
 */
import * as assert from "assert";
import * as crypto from "crypto";
import * as fs from "fs/promises";
import * as path from "path";
import { suite, setup, teardown, test } from "mocha";
import {
  exportRunBundle,
  getRunBundleExportPreview,
  resolveRunBundleSecrets,
} from "../../core/orchestration/RunBundleExporter";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import type { PromptFile, WorkingFile } from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  PROMPT_TERMINAL_STATUS,
  WORKTREE_MODES,
} from "../../types/DashboardConstants";
import { RUN_BUNDLE_FILES } from "../../types/RunBundleTypes";
import { readRunBundle } from "../../core/orchestration/RunBundleReader";
import { RunBundleImporter } from "../../core/orchestration/RunBundleImporter";
import { execGit } from "../../utils/GitUtils";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { symlinkOrSkip } from "../helpers/symlinks";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  EXECUTION_PHASES,
  FINAL_STEP_PHASES,
} from "../../types/DashboardConstants";
import { TIMELINE_EVENT_TYPES } from "../../types/WorkflowTimelineTypes";
import {
  OUTPUT_BOOKMARK_LIMITS,
  CLI_EVENT_TYPES,
} from "../../types/DashboardConstants";
import { REDACTION_MARKER } from "../../types/PreviewRedactor";
import { buildRunBundleExportOptions } from "../../core/orchestration/RunBundleExportOptions";
import {
  bookmarkAt,
  readBookmarks,
  writeBookmarkedTimeline,
  writeBookmarks,
} from "../helpers/runBundleBookmarks";

let root: string;
let workspace: string;

suite("RunBundleExporter secrets", () => {
  setup(async () => {
    root = makeTempDir("ctrlyoke-run-export-");
    workspace = path.join(root, "repo");
    await fs.mkdir(workspace, { recursive: true });
    await execGit(["init"], { cwd: workspace });
    await execGit(["config", "user.email", "test@example.com"], {
      cwd: workspace,
    });
    await execGit(["config", "user.name", "Test"], { cwd: workspace });
    await fs.writeFile(path.join(workspace, "base.txt"), "base\n");
    await execGit(["add", "base.txt"], { cwd: workspace });
    await execGit(["commit", "-m", "base"], { cwd: workspace });
  });

  teardown(async () => removeTempDir(root));

  const definition = {
    secrets: ["DEMO_TOKEN"],
    steps: [{ prompt: "uses !STEP_ONLY_TOKEN" }, { prompt: "plain" }],
  } as unknown as PromptFile;

  test("resolves every granted secret, including inline grants", async () => {
    const values = await resolveRunBundleSecrets(definition, {
      workspaceRoot: process.cwd(),
      environment: { DEMO_TOKEN: 'abc"quoted', STEP_ONLY_TOKEN: "step-secret" },
    });
    assert.ok(values.includes('abc"quoted'));
    assert.ok(values.includes('abc\\"quoted'), "the JSON-escaped spelling too");
    assert.ok(values.includes("step-secret"));
  });

  test("repoints joined and superseded bookmarks only when collapsing deltas", async () => {
    const run = await createRun({
      state: EXECUTION_STATES.COMPLETED,
      currentIndex: 1,
      steps: [{ prompt: "done" }],
    });
    const source = await writeBookmarkedTimeline(
      WorkflowPaths.manifestPath(workspace, run.workflowKey, run.runRef),
      WorkflowPaths.bookmarksPath(workspace, run.workflowKey, run.runRef)
    );
    const options = {
      stateRoot: workspace,
      workspaceRoot: workspace,
      ...run,
      exportedByVersion: "test",
    };
    const collapsed = await exportRunBundle({
      ...options,
      bundleDir: path.join(root, "collapsed-bookmarks.ctrlyokerun"),
    });
    const bookmarks = await readBookmarks(
      path.join(collapsed.bundleDir, RUN_BUNDLE_FILES.BOOKMARKS)
    );
    assert.deepStrictEqual(
      bookmarks.map(({ anchor }) => [anchor.sequence, anchor.eventIndex]),
      [
        [source.sealedSequence, 2],
        [source.firstChunkSequence, 0],
      ]
    );
    const retained = await exportRunBundle({
      ...options,
      bundleDir: path.join(root, "retained-bookmarks.ctrlyokerun"),
      includeStreamDeltas: true,
    });
    assert.deepStrictEqual(
      await readBookmarks(
        path.join(retained.bundleDir, RUN_BUNDLE_FILES.BOOKMARKS)
      ),
      source.bookmarks
    );
  });

  test("redacts bookmark names and snippets before capping their lengths", async () => {
    const run = await createRun({
      state: EXECUTION_STATES.COMPLETED,
      currentIndex: 1,
      steps: [{ prompt: "uses !BOOKMARK_SECRET" }],
    });
    const secret = "key-1234";
    const snippet = secret.padEnd(
      OUTPUT_BOOKMARK_LIMITS.SNIPPET_MAX_CHARS,
      "s"
    );
    const name = secret.padEnd(OUTPUT_BOOKMARK_LIMITS.NAME_MAX_CHARS, "n");
    const prefix = "p".repeat(OUTPUT_BOOKMARK_LIMITS.SNIPPET_MAX_CHARS - 4);
    const [event, partial] = await new TimelineRecorder().appendEvents(
      WorkflowPaths.manifestPath(workspace, run.workflowKey, run.runRef),
      [
        {
          eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED,
          timestampMs: 150,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          attemptIndex: 0,
          payload: {
            events: [{ type: CLI_EVENT_TYPES.TEXT, data: { text: snippet } }],
          },
        },
        {
          eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED,
          timestampMs: 151,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          attemptIndex: 1,
          payload: {
            events: [
              { type: CLI_EVENT_TYPES.TEXT, data: { text: prefix + secret } },
            ],
          },
        },
      ]
    );
    await writeBookmarks(
      WorkflowPaths.bookmarksPath(workspace, run.workflowKey, run.runRef),
      [
        { ...bookmarkAt("redaction", event.sequence, snippet), name },
        {
          ...bookmarkAt(
            "partial",
            partial.sequence,
            prefix + secret.slice(0, 4)
          ),
          name: "Truncated snippet",
        },
      ]
    );
    const options = buildRunBundleExportOptions({
      stateRoot: workspace,
      workspaceRoot: workspace,
      ...run,
      bundleDir: path.join(root, "redacted-bookmarks.ctrlyokerun"),
      exportedByVersion: "test",
      environment: { BOOKMARK_SECRET: secret },
    });
    assert.strictEqual(options.includeBookmarks, true);
    assert.strictEqual(
      buildRunBundleExportOptions({ ...options, includeBookmarks: false })
        .includeBookmarks,
      false
    );
    const exported = await exportRunBundle(options);
    const filePath = path.join(exported.bundleDir, RUN_BUNDLE_FILES.BOOKMARKS);
    assert.ok(!(await fs.readFile(filePath, "utf8")).includes(secret));
    const [bookmark, partialBookmark] = await readBookmarks(filePath);
    assert.strictEqual(
      bookmark.name,
      REDACTION_MARKER.padEnd(OUTPUT_BOOKMARK_LIMITS.NAME_MAX_CHARS, "n")
    );
    assert.strictEqual(
      bookmark.anchor.snippet,
      REDACTION_MARKER.padEnd(OUTPUT_BOOKMARK_LIMITS.SNIPPET_MAX_CHARS, "s")
    );
    assert.strictEqual(
      exported.manifest.redaction.byFile?.[RUN_BUNDLE_FILES.BOOKMARKS],
      2
    );
    assert.strictEqual(
      partialBookmark.anchor.snippet,
      prefix + REDACTION_MARKER.slice(0, 4)
    );
  });

  test("warns and omits malformed or newer bookmark files", async () => {
    const run = await createRun({
      state: EXECUTION_STATES.COMPLETED,
      currentIndex: 1,
      steps: [{ prompt: "done" }],
    });
    for (const [label, text, reason] of [
      ["malformed", "{", "it is malformed or unreadable"],
      [
        "newer",
        '{"schemaVersion":999,"bookmarks":[]}',
        "it was written by a newer ctrlyoke",
      ],
    ]) {
      await fs.writeFile(
        WorkflowPaths.bookmarksPath(workspace, run.workflowKey, run.runRef),
        text
      );
      const exported = await exportRunBundle({
        stateRoot: workspace,
        workspaceRoot: workspace,
        ...run,
        bundleDir: path.join(root, `${label}-bookmarks.ctrlyokerun`),
        exportedByVersion: "test",
      });
      assert.deepStrictEqual(exported.warnings, [
        `Omitted ${RUN_BUNDLE_FILES.BOOKMARKS} because ${reason}.`,
      ]);
      assert.deepStrictEqual(exported.manifest.warnings, exported.warnings);
      await assert.rejects(
        fs.access(path.join(exported.bundleDir, RUN_BUNDLE_FILES.BOOKMARKS)),
        { code: "ENOENT" }
      );
    }
  });

  test("a manifest an earlier build stamped with parentRun still exports and imports, ignoring it", async () => {
    const { workflowKey, runRef } = await createRun({
      state: EXECUTION_STATES.STOPPED,
      currentIndex: 0,
      steps: [{ prompt: "child run" }],
    });
    const manifestPath = WorkflowPaths.manifestPath(
      workspace,
      workflowKey,
      runRef
    );
    const recorder = new TimelineRecorder();
    const parentRun = {
      workflowKey: "parent-workflow" as never,
      runRef: "parent-run" as never,
      phase: "finalStep" as const,
      loopIndex: 1,
    };
    await recorder.updateManifest(
      manifestPath,
      (manifest) =>
        ({
          ...manifest,
          parentRun,
        }) as typeof manifest
    );
    const exported = await exportRunBundle({
      stateRoot: workspace,
      workspaceRoot: workspace,
      workflowKey,
      runRef,
      bundleDir: path.join(root, "parent-run.ctrlyokerun"),
      exportedByVersion: "test",
    });
    const bundle = await readRunBundle(exported.bundleDir, workspace);
    assert.strictEqual(bundle.runManifest.eventCount >= 0, true);
    const imported = await new RunBundleImporter().importRun({
      workspaceRoot: workspace,
      bundleDir: exported.bundleDir,
    });
    assert.strictEqual(imported.status, "imported");
  });

  test("exports an inline definition with its authored parallel topology and no run metadata", async () => {
    const inline = {
      name: "Fan out",
      steps: [
        { prompt: "plan" },
        {
          parallel: [{ prompt: "left" }, { type: "script", script: "echo r" }],
          failFast: false,
        },
        { type: "workflow", workflow: { finalStep: { prompt: "deep" } } },
      ],
      finalStep: { prompt: "wrap up" },
    };
    const { workflowKey, runRef } = await createRun({
      state: EXECUTION_STATES.COMPLETED,
      currentIndex: 1,
      steps: [
        {
          type: "workflow",
          workflow: inline,
          _runtime: { stepId: "s1", startedAt: 5, childRun: { attempt: 1 } },
        },
      ],
    });
    const exported = await exportRunBundle({
      stateRoot: workspace,
      workspaceRoot: workspace,
      workflowKey,
      runRef,
      bundleDir: path.join(root, "inline-parallel.ctrlyokerun"),
      exportedByVersion: "test",
    });
    const bundle = await readRunBundle(exported.bundleDir, workspace);
    assert.deepStrictEqual((bundle.definition as { steps: unknown[] }).steps, [
      { type: "workflow", workflow: inline },
    ]);
  });

  test("exports a nested quoted non-image attachment with spaces", async () => {
    const relative = path.join(
      ".ctrlyoke",
      "attachments",
      "0123456789ab",
      "design notes.pdf"
    );
    const attachmentPath = path.join(workspace, relative);
    await fs.mkdir(path.dirname(attachmentPath), { recursive: true });
    await fs.writeFile(attachmentPath, Buffer.from([0, 1, 2, 255]));
    const { workflowKey, runRef } = await createRun({
      state: EXECUTION_STATES.COMPLETED,
      currentIndex: 1,
      steps: [
        {
          prompt: 'Read @".ctrlyoke/attachments/0123456789ab/design notes.pdf"',
        },
      ],
    });
    const exported = await exportRunBundle({
      stateRoot: workspace,
      workspaceRoot: workspace,
      workflowKey,
      runRef,
      bundleDir: path.join(root, "attachment.ctrlyokerun"),
      exportedByVersion: "test",
      homeDir: root,
    });
    const bundle = await readRunBundle(exported.bundleDir, workspace);
    assert.ok(JSON.stringify(bundle.definition).includes("design notes.pdf"));
    assert.ok(
      bundle.manifest.assets?.some((asset) =>
        asset.path.includes("design notes.pdf")
      )
    );
  });

  test("round-trips subWorkflowSettled in a run bundle", async () => {
    const { workflowKey, runRef } = await createRun({
      state: EXECUTION_STATES.COMPLETED,
      currentIndex: 0,
      steps: [{ prompt: "parent" }],
    });
    const manifestPath = WorkflowPaths.manifestPath(
      workspace,
      workflowKey,
      runRef
    );
    await new TimelineRecorder().appendEvents(manifestPath, [
      {
        eventType: TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED,
        timestampMs: 200,
        target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        runIndex: 0,
        attemptIndex: 2,
        definitionRevision: 1,
        payload: {
          child: { segment: "child-key", attempt: 1 },
          outcome: {
            status: PROMPT_TERMINAL_STATUS.FAILED,
            failureMessage: "child failed",
          },
        },
      },
    ]);
    const exported = await exportRunBundle({
      stateRoot: workspace,
      workspaceRoot: workspace,
      workflowKey,
      runRef,
      bundleDir: path.join(root, "sub-workflow.ctrlyokerun"),
      exportedByVersion: "test",
    });
    const bundle = await readRunBundle(exported.bundleDir, workspace);
    const event = bundle.events.find(
      (candidate) =>
        candidate.eventType === TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED
    );
    assert.ok(event);
    assert.strictEqual(event.attemptIndex, 2);
    assert.deepStrictEqual(event.payload.child, {
      segment: "child-key",
      attempt: 1,
    });
    assert.strictEqual(event.payload.outcome.failureMessage, "child failed");
    const imported = await new RunBundleImporter().importRun({
      bundleDir: exported.bundleDir,
      workspaceRoot: workspace,
    });
    assert.strictEqual(imported.status, "imported");
    if (imported.status !== "imported") return;
    const importedEvents = await new TimelineRecorder().readEvents(
      WorkflowPaths.manifestPath(
        workspace,
        imported.workflowKey,
        imported.runRef
      )
    );
    const importedSettlement = importedEvents.find(
      (candidate) =>
        candidate.eventType === TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED
    );
    assert.ok(importedSettlement);
    assert.deepStrictEqual(importedSettlement.payload.child, {
      segment: "child-key",
      attempt: 1,
    });
    assert.strictEqual(
      importedSettlement.payload.outcome.failureMessage,
      "child failed"
    );
  });

  test("skips a granted secret with no value on this machine", async () => {
    const values = await resolveRunBundleSecrets(definition, {
      workspaceRoot: process.cwd(),
      environment: { DEMO_TOKEN: "only-this-one" },
    });
    assert.deepStrictEqual(values, ["only-this-one"]);
  });

  test("rewrites workspace paths recorded through either symlink spelling", async function () {
    const alias = path.join(root, "repo-alias");
    await symlinkOrSkip(this, workspace, alias, "dir");
    for (const [index, [recordedRoot, exportRoot]] of [
      [workspace, alias],
      [alias, workspace],
    ].entries()) {
      const { workflowKey, runRef } = await createRun({
        state: EXECUTION_STATES.STOPPED,
        currentIndex: 0,
        steps: [{ prompt: `see ${recordedRoot}/source.yaml` }],
      });
      await new TimelineRecorder().appendEvents(
        WorkflowPaths.manifestPath(workspace, workflowKey, runRef),
        [
          {
            eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
            timestampMs: 101,
            target: { kind: "queue", queueIndex: 0 },
            runIndex: 0,
            attemptIndex: 0,
            payload: {
              cliOutput: {
                workingDirectory: `${recordedRoot}/nested`,
                output: "ok",
              },
            },
          } as never,
        ]
      );
      const exported = await exportRunBundle({
        stateRoot: workspace,
        workspaceRoot: exportRoot,
        workflowKey,
        runRef,
        bundleDir: path.join(root, `symlink-export-${index}`),
        exportedByVersion: "test",
        includeSnapshots: true,
        homeDir: root,
      });
      const files = await Promise.all(
        (await fs.readdir(exported.bundleDir))
          .filter((file) => file !== RUN_BUNDLE_FILES.ASSETS_DIR)
          .map((file) =>
            fs.readFile(path.join(exported.bundleDir, file), "utf8")
          )
      );
      const bundleText = files.join("\n");
      assert.ok(!bundleText.includes(workspace), "real spelling is removed");
      assert.ok(!bundleText.includes(alias), "symlink spelling is removed");
      assert.deepStrictEqual(exported.manifest.externalPaths, []);
    }
  });

  test("exports continuation state and an untracked patch without touching the real index", async () => {
    const { workflowKey, runRef } = await createRun({
      state: EXECUTION_STATES.STOPPED,
      currentIndex: 1,
      steps: [
        { prompt: "done" },
        { prompt: "next sk-test0123456789abcdefghij" },
      ],
    });
    await fs.writeFile(path.join(workspace, "base.txt"), "staged\n");
    await execGit(["add", "base.txt"], { cwd: workspace });
    await fs.writeFile(path.join(workspace, "base.txt"), "working tree\n");
    await fs.writeFile(path.join(workspace, "untracked.txt"), "new file\n");
    const before = (
      await execGit(["status", "--porcelain"], { cwd: workspace })
    ).stdout;
    const indexPath = path.resolve(
      workspace,
      (
        await execGit(["rev-parse", "--git-path", "index"], {
          cwd: workspace,
        })
      ).stdout.trim()
    );
    const indexBefore = await fs.readFile(indexPath);
    const exported = await exportRunBundle({
      stateRoot: workspace,
      workspaceRoot: workspace,
      workflowKey,
      runRef,
      bundleDir: path.join(root, "continuable.ctrlyokerun"),
      exportedByVersion: "test",
      secrets: { workspaceRoot: workspace, environment: {} },
    });
    const after = (await execGit(["status", "--porcelain"], { cwd: workspace }))
      .stdout;
    const indexAfter = await fs.readFile(indexPath);
    assert.strictEqual(
      after,
      before,
      "the user's real index and status are unchanged"
    );
    assert.deepStrictEqual(indexAfter, indexBefore);
    assert.strictEqual(exported.continuable, true);
    assert.deepStrictEqual(exported.continuation?.nextStep, {
      kind: "queue",
      stepIndex: 1,
    });
    assert.strictEqual(exported.continuation?.pendingStepCount, 1);
    assert.strictEqual(exported.continuation?.workspace.patch?.files, 2);
    assert.ok(exported.changedFiles.includes("untracked.txt"));
    assert.ok(exported.manifest.redaction.byFile?.[RUN_BUNDLE_FILES.RUNTIME]);
    const runtime = await fs.readFile(
      path.join(exported.bundleDir, RUN_BUNDLE_FILES.RUNTIME),
      "utf8"
    );
    assert.ok(!runtime.includes("sk-test0123456789abcdefghij"));
    const patch = await fs.readFile(
      path.join(exported.bundleDir, RUN_BUNDLE_FILES.CHANGES),
      "utf8"
    );
    assert.ok(patch.includes("untracked.txt"));
    assert.strictEqual(
      exported.continuation?.workspace.patch?.sha256,
      crypto.createHash("sha256").update(patch).digest("hex")
    );
    const loaded = await readRunBundle(exported.bundleDir, workspace);
    assert.ok(loaded.runtime);
    await fs.appendFile(
      path.join(exported.bundleDir, RUN_BUNDLE_FILES.CHANGES),
      "tamper"
    );
    await assert.rejects(
      readRunBundle(exported.bundleDir, workspace),
      /failed its SHA-256 check/
    );
  });

  test("a continuable run keeps a file child's recorded copy in its runtime with a portable sourcePath", async () => {
    const sourcePath = path.join(workspace, "child.ctrlyoke.json");
    const { workflowKey, runRef } = await createRun({
      state: EXECUTION_STATES.STOPPED,
      currentIndex: 0,
      steps: [
        {
          type: "workflow",
          workflow: sourcePath,
          resolvedWorkflow: {
            definition: { steps: [{ prompt: "RECORDED-COPY-BODY" }] },
            sourcePath,
            sourceHash: "a".repeat(64),
            loadedAt: 1,
          },
          _runtime: { stepId: "p1" },
        },
        { prompt: "next" },
      ],
    });
    const exported = await exportRunBundle({
      stateRoot: workspace,
      workspaceRoot: workspace,
      workflowKey,
      runRef,
      bundleDir: path.join(root, "file-child.ctrlyokerun"),
      exportedByVersion: "test",
      homeDir: root,
    });
    assert.strictEqual(exported.continuable, true);
    const runtimeText = await fs.readFile(
      path.join(exported.bundleDir, RUN_BUNDLE_FILES.RUNTIME),
      "utf8"
    );
    assert.ok(!runtimeText.includes(workspace), "no absolute workspace path");
    const runtime = JSON.parse(runtimeText) as WorkingFile;
    const step = runtime.steps![0] as unknown as {
      resolvedWorkflow: {
        definition: { steps: Array<{ prompt: string }> };
        sourcePath: string;
      };
    };
    assert.strictEqual(
      step.resolvedWorkflow.definition.steps[0].prompt,
      "RECORDED-COPY-BODY"
    );
    assert.ok(!path.isAbsolute(step.resolvedWorkflow.sourcePath));
    assert.ok(step.resolvedWorkflow.sourcePath.endsWith("child.ctrlyoke.json"));
    const loaded = await readRunBundle(exported.bundleDir, workspace);
    assert.ok(loaded.runtime);
  });

  test("exports a failed terminal step as the next continuation step", async () => {
    const run = await createRun({
      state: EXECUTION_STATES.ERROR,
      currentIndex: 1,
      steps: [
        {
          prompt: "failed",
          _runtime: {
            startedAt: 110,
            completedAt: 120,
            terminalStatus: "failed",
            terminalFailure: true,
          },
        },
        { prompt: "second" },
        { prompt: "third" },
      ],
    });
    const exported = await exportRunBundle({
      stateRoot: workspace,
      workspaceRoot: workspace,
      ...run,
      bundleDir: path.join(root, "failed-continuation.ctrlyokerun"),
      exportedByVersion: "test",
    });

    assert.deepStrictEqual(exported.continuation?.nextStep, {
      kind: "queue",
      stepIndex: 0,
    });
    assert.strictEqual(exported.continuation?.pendingStepCount, 3);
  });

  test("exports a patch unaffected by repository diff settings", async () => {
    const run = await createRun({
      state: EXECUTION_STATES.STOPPED,
      currentIndex: 0,
      steps: [{ prompt: "next" }],
    });
    const baseCommit = (
      await execGit(["rev-parse", "HEAD"], { cwd: workspace })
    ).stdout.trim();
    await fs.writeFile(path.join(workspace, "base.txt"), "changed\n");
    await execGit(["config", "color.ui", "always"], { cwd: workspace });
    await execGit(["config", "diff.noprefix", "true"], { cwd: workspace });
    await execGit(["config", "diff.external", "false"], { cwd: workspace });

    const exported = await exportRunBundle({
      stateRoot: workspace,
      workspaceRoot: workspace,
      ...run,
      bundleDir: path.join(root, "configured-diff.ctrlyokerun"),
      exportedByVersion: "test",
      secrets: { workspaceRoot: workspace, environment: {} },
    });
    const checkout = path.join(root, "base-checkout");
    await fs.mkdir(checkout);
    await execGit(["clone", "--quiet", workspace, checkout], { cwd: root });
    await execGit(["checkout", "--quiet", baseCommit], { cwd: checkout });
    await fs.writeFile(
      path.join(root, "changes.patch"),
      await fs.readFile(path.join(exported.bundleDir, RUN_BUNDLE_FILES.CHANGES))
    );
    await execGit(["apply", "--check", path.join(root, "changes.patch")], {
      cwd: checkout,
    });
  });

  test("excludes its in-workspace output from the patch, including force re-exports", async () => {
    const run = await createRun({
      state: EXECUTION_STATES.STOPPED,
      currentIndex: 0,
      steps: [{ prompt: "next" }],
    });
    await fs.writeFile(path.join(workspace, "real-change.txt"), "change\n");
    const bundleDir = path.join(workspace, "release-run.ctrlyokerun");
    const exportOptions = {
      stateRoot: workspace,
      workspaceRoot: workspace,
      ...run,
      bundleDir,
      exportedByVersion: "test",
      secrets: { workspaceRoot: workspace, environment: {} },
    };
    for (const replace of [false, true]) {
      const exported = await exportRunBundle({
        ...exportOptions,
        replace,
      });
      assert.deepStrictEqual(exported.changedFiles, ["real-change.txt"]);
      const patch = await fs.readFile(
        path.join(bundleDir, RUN_BUNDLE_FILES.CHANGES),
        "utf8"
      );
      assert.match(patch, /real-change\.txt/);
      assert.doesNotMatch(patch, /release-run\.ctrlyokerun|staging-/);
    }
  });

  test("keeps patch paths and non-UTF-8 bytes intact while redacting added lines only", async () => {
    await fs.writeFile(
      path.join(workspace, "code.js"),
      "before\ntoken = getToken()\nafter\n",
      "utf8"
    );
    await execGit(["add", "code.js"], { cwd: workspace });
    await execGit(["commit", "-m", "code fixture"], { cwd: workspace });
    await fs.writeFile(
      path.join(workspace, "code.js"),
      'changed\ntoken = getToken()\nafter\napi_key = "sk-test123456789"\n',
      "utf8"
    );
    const absolutePath = path.join(workspace, "embedded-path.txt");
    await fs.writeFile(
      path.join(workspace, "embedded-path.txt"),
      `kept as written: ${absolutePath}\n`,
      "utf8"
    );
    const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
    const binary = Buffer.from([0x00, 0xff, 0x01, 0x0a]);
    await fs.writeFile(path.join(workspace, "latin1.txt"), latin1);
    await fs.writeFile(path.join(workspace, "binary.dat"), binary);
    const run = await createRun({
      state: EXECUTION_STATES.STOPPED,
      currentIndex: 0,
      steps: [{ prompt: "next" }],
    });
    const exported = await exportRunBundle({
      stateRoot: workspace,
      workspaceRoot: workspace,
      ...run,
      bundleDir: path.join(root, "lossless.ctrlyokerun"),
      exportedByVersion: "test",
      secrets: { workspaceRoot: workspace, environment: {} },
    });
    const patchPath = path.join(exported.bundleDir, RUN_BUNDLE_FILES.CHANGES);
    const patch = await fs.readFile(patchPath);
    const patchText = patch.toString("utf8");
    assert.ok(patchText.includes(absolutePath));
    assert.ok(patchText.includes(" token = getToken()"));
    assert.ok(patchText.includes('api_key = "[REDACTED]"'));
    assert.strictEqual(
      exported.manifest.redaction.byFile?.[RUN_BUNDLE_FILES.CHANGES],
      1
    );

    await execGit(["reset", "--hard", "HEAD"], { cwd: workspace });
    await execGit(["clean", "-fd"], { cwd: workspace });
    await execGit(["apply", "--binary", patchPath], { cwd: workspace });
    assert.deepStrictEqual(
      await fs.readFile(path.join(workspace, "latin1.txt")),
      latin1
    );
    assert.deepStrictEqual(
      await fs.readFile(path.join(workspace, "binary.dat")),
      binary
    );
    assert.match(
      await fs.readFile(path.join(workspace, "code.js"), "utf8"),
      /token = getToken\(\)/
    );
  });

  test("completed runs remain history only and --no-changes omits the patch", async () => {
    const completed = await createRun({
      state: EXECUTION_STATES.COMPLETED,
      currentIndex: 1,
      steps: [{ prompt: "done" }],
    });
    const history = await exportRunBundle({
      stateRoot: workspace,
      workspaceRoot: workspace,
      ...completed,
      bundleDir: path.join(root, "history.ctrlyokerun"),
      exportedByVersion: "test",
    });
    assert.strictEqual(history.continuable, false);
    assert.ok(!history.manifest.continuation);

    const stopped = await createRun({
      state: EXECUTION_STATES.STOPPED,
      currentIndex: 0,
      steps: [{ prompt: "next" }],
    });
    const noChanges = await exportRunBundle({
      stateRoot: workspace,
      workspaceRoot: workspace,
      ...stopped,
      bundleDir: path.join(root, "no-changes.ctrlyokerun"),
      exportedByVersion: "test",
      includeChanges: false,
    });
    assert.ok(noChanges.continuable);
    assert.ok(!noChanges.continuation?.workspace.patch);
    await assert.rejects(
      fs.stat(path.join(noChanges.bundleDir, RUN_BUNDLE_FILES.CHANGES))
    );
    const loaded = await readRunBundle(noChanges.bundleDir, workspace);
    assert.ok(loaded.runtime);
  });

  test("exports errored pending runs as history when execution root has no HEAD", async () => {
    const run = await createRun({
      state: EXECUTION_STATES.ERROR,
      currentIndex: 0,
      steps: [{ prompt: "retry" }, { prompt: "next" }],
    });
    const nonGitRoot = path.join(root, "not-a-repo");
    await fs.mkdir(nonGitRoot);
    const unbornRoot = path.join(root, "unborn-repo");
    await fs.mkdir(unbornRoot);
    await execGit(["init"], { cwd: unbornRoot });

    const originalLanguage = process.env.LANGUAGE;
    const originalLocale = process.env.LC_ALL;
    process.env.LANGUAGE = "de";
    process.env.LC_ALL = "de_DE.UTF-8";
    try {
      for (const [label, executionRoot] of [
        ["non-git", nonGitRoot],
        ["unborn", unbornRoot],
      ]) {
        const bundleDir = path.join(root, `${label}.ctrlyokerun`);
        const options = {
          stateRoot: workspace,
          workspaceRoot: executionRoot,
          ...run,
          bundleDir,
          exportedByVersion: "test",
          includeChanges: false,
        };
        const exported = await exportRunBundle(options);
        assert.strictEqual(exported.continuable, false, label);
        assert.strictEqual(exported.continuation, undefined, label);
        assert.deepStrictEqual(
          await getRunBundleExportPreview(
            workspace,
            executionRoot,
            run.workflowKey,
            run.runRef
          ),
          { continuable: false, changedFiles: [], hasBookmarks: false },
          label
        );
      }
    } finally {
      if (originalLanguage === undefined) delete process.env.LANGUAGE;
      else process.env.LANGUAGE = originalLanguage;
      if (originalLocale === undefined) delete process.env.LC_ALL;
      else process.env.LC_ALL = originalLocale;
    }
  });

  test("previews bookmarks for a continuable run", async () => {
    const run = await createRun({
      state: EXECUTION_STATES.PAUSED,
      currentIndex: 0,
      steps: [{ prompt: "continue" }],
    });
    await writeBookmarks(
      WorkflowPaths.bookmarksPath(workspace, run.workflowKey, run.runRef),
      [bookmarkAt("root", 1, "continue")]
    );
    const preview = await getRunBundleExportPreview(
      workspace,
      workspace,
      run.workflowKey,
      run.runRef
    );
    assert.strictEqual(preview.continuable, true);
    assert.strictEqual(preview.hasBookmarks, true);
  });

  test("a run whose owner died mid-step exports as continuing natively would", async () => {
    // No lock names the run, so it is orphaned: native continue settles the
    // in-flight step as cancelled and resumes at the next one (§10.8).
    const run = await createRun({
      state: EXECUTION_STATES.RUNNING,
      currentIndex: 1,
      steps: [
        { prompt: "done", _runtime: { startedAt: 1, completedAt: 2 } },
        { prompt: "in flight", _runtime: { startedAt: 3 } },
        { prompt: "next" },
      ],
    });
    const runFilePath = WorkflowPaths.runFilePath(
      workspace,
      run.workflowKey,
      run.runRef
    );
    const sourceBefore = await fs.readFile(runFilePath, "utf8");
    const exported = await exportRunBundle({
      stateRoot: workspace,
      workspaceRoot: workspace,
      ...run,
      bundleDir: path.join(root, "interrupted.ctrlyokerun"),
      exportedByVersion: "test",
    });
    assert.strictEqual(exported.continuable, true);
    assert.strictEqual(
      exported.continuation?.executionState,
      EXECUTION_STATES.STOPPED
    );
    assert.deepStrictEqual(exported.continuation?.nextStep, {
      kind: "queue",
      stepIndex: 2,
    });
    const runtime = JSON.parse(
      await fs.readFile(
        path.join(exported.bundleDir, RUN_BUNDLE_FILES.RUNTIME),
        "utf8"
      )
    ) as WorkingFile;
    assert.strictEqual(
      runtime.steps?.[1]._runtime?.terminalStatus,
      PROMPT_TERMINAL_STATUS.CANCELLED
    );
    assert.strictEqual(
      await fs.readFile(runFilePath, "utf8"),
      sourceBefore,
      "export never rewrites the source run"
    );
  });

  test("a non-continuable interrupted run exports and imports with stopped history", async () => {
    const run = await createRun({
      state: EXECUTION_STATES.RUNNING,
      currentIndex: 0,
      steps: [{ prompt: "interrupted", _runtime: { startedAt: 1 } }],
    });
    await fs.rm(path.join(workspace, ".git"), { recursive: true, force: true });
    const exported = await exportRunBundle({
      stateRoot: workspace,
      workspaceRoot: workspace,
      ...run,
      bundleDir: path.join(root, "interrupted-view-only.ctrlyokerun"),
      exportedByVersion: "test",
    });
    assert.strictEqual(exported.continuable, false);
    const bundle = await readRunBundle(exported.bundleDir, workspace);
    assert.strictEqual(
      bundle.runManifest.executionState,
      EXECUTION_STATES.STOPPED
    );
    const imported = await new RunBundleImporter().importRun({
      bundleDir: exported.bundleDir,
      workspaceRoot: workspace,
    });
    assert.strictEqual(imported.status, "imported");
  });

  test("collapses sealed deltas, merges an unsealed reopened attempt, and can retain all deltas", async () => {
    const run = await createRun({
      state: EXECUTION_STATES.COMPLETED,
      currentIndex: 1,
      steps: [{ prompt: "done" }],
    });
    const recorder = new TimelineRecorder();
    const manifestPath = WorkflowPaths.manifestPath(
      workspace,
      run.workflowKey,
      run.runRef
    );
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    const recorded = (isStreaming: boolean, text: string) => ({
      eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
      timestampMs: 10,
      target,
      runIndex: 0,
      attemptIndex: 0,
      phase: EXECUTION_PHASES.PROMPT,
      payload: {
        cliOutput: {
          structured: {
            events: [{ type: "text", data: { text } }],
            metadata: {},
          },
          elapsed: 0,
          isStreaming,
        },
      },
    });
    const chunk = (text: string) => ({
      eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_CHUNK_APPENDED,
      timestampMs: 11,
      target,
      runIndex: 0,
      attemptIndex: 0,
      phase: EXECUTION_PHASES.PROMPT,
      payload: { chunk: text },
    });
    await recorder.appendEvents(manifestPath, [
      recorded(true, ""),
      chunk("sealed "),
      chunk("copy"),
      recorded(false, "sealed copy"),
      recorded(true, ""),
      chunk("partial "),
      chunk("tail"),
    ] as never);

    const collapsed = await exportRunBundle({
      stateRoot: workspace,
      workspaceRoot: workspace,
      ...run,
      bundleDir: path.join(root, "collapsed.ctrlyokerun"),
      exportedByVersion: "test",
    });
    const collapsedEvents = (
      await fs.readFile(
        path.join(collapsed.bundleDir, RUN_BUNDLE_FILES.EVENTS),
        "utf8"
      )
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const chunks = collapsedEvents.filter(
      (event) =>
        event.eventType === TIMELINE_EVENT_TYPES.CLI_OUTPUT_CHUNK_APPENDED
    );
    assert.deepStrictEqual(
      chunks.map((event) => event.payload.chunk),
      ["partial tail"]
    );
    assert.strictEqual(collapsed.manifest.includesStreamDeltas, false);
    const exportedTimelineManifest = JSON.parse(
      await fs.readFile(
        path.join(collapsed.bundleDir, RUN_BUNDLE_FILES.MANIFEST),
        "utf8"
      )
    ) as { eventCount: number };
    assert.strictEqual(
      exportedTimelineManifest.eventCount,
      collapsed.eventCount
    );

    const retained = await exportRunBundle({
      stateRoot: workspace,
      workspaceRoot: workspace,
      ...run,
      bundleDir: path.join(root, "retained.ctrlyokerun"),
      exportedByVersion: "test",
      includeStreamDeltas: true,
    });
    const retainedLines = (
      await fs.readFile(
        path.join(retained.bundleDir, RUN_BUNDLE_FILES.EVENTS),
        "utf8"
      )
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.strictEqual(
      retainedLines.filter(
        (event) =>
          event.eventType === TIMELINE_EVENT_TYPES.CLI_OUTPUT_CHUNK_APPENDED
      ).length,
      4
    );
    assert.strictEqual(retained.manifest.includesStreamDeltas, true);
  });

  test("refuses pending rewinds and records managed worktree base commits", async () => {
    const pending = await createRun({
      state: EXECUTION_STATES.STOPPED,
      currentIndex: 0,
      steps: [{ prompt: "next" }],
      pendingRewind: true,
    });
    await assert.rejects(
      exportRunBundle({
        stateRoot: workspace,
        workspaceRoot: workspace,
        ...pending,
        bundleDir: path.join(root, "refused.ctrlyokerun"),
        exportedByVersion: "test",
      }),
      /commit or discard the rewind first/i
    );

    for (const state of [
      EXECUTION_STATES.PAUSING,
      EXECUTION_STATES.CANCELLING,
    ]) {
      const transient = await createRun({
        state,
        currentIndex: 0,
        steps: [{ prompt: "not settled" }],
      });
      await assert.rejects(
        exportRunBundle({
          stateRoot: workspace,
          workspaceRoot: workspace,
          ...transient,
          bundleDir: path.join(root, `${state}.ctrlyokerun`),
          exportedByVersion: "test",
        }),
        new RegExp(state)
      );
    }

    const baseCommit = (
      await execGit(["rev-parse", "HEAD"], { cwd: workspace })
    ).stdout.trim();
    const worktree = await createRun({
      state: EXECUTION_STATES.PAUSED,
      currentIndex: 0,
      steps: [{ prompt: "next" }],
      worktree: {
        mode: WORKTREE_MODES.MANAGED,
        baseCommit,
        branchName: "feature-branch",
        executionRoot: workspace,
      },
    });
    const exported = await exportRunBundle({
      stateRoot: workspace,
      workspaceRoot: workspace,
      ...worktree,
      bundleDir: path.join(root, "worktree.ctrlyokerun"),
      exportedByVersion: "test",
    });
    assert.strictEqual(exported.continuation?.workspace.baseCommit, baseCommit);
    assert.strictEqual(
      exported.continuation?.workspace.branch,
      "feature-branch"
    );
    assert.strictEqual(exported.continuation?.worktreeMode, "managed");
  });
});

async function createRun(args: {
  state: (typeof EXECUTION_STATES)[keyof typeof EXECUTION_STATES];
  currentIndex: number;
  steps: Array<
    { prompt?: string; _runtime?: Record<string, unknown> } & Record<
      string,
      unknown
    >
  >;
  pendingRewind?: boolean;
  worktree?: {
    mode: string;
    baseCommit: string;
    branchName: string;
    executionRoot: string;
  };
}): Promise<{ workflowKey: never; runRef: never }> {
  const repository = new WorkflowLineageRepository();
  const lineage = await repository.createLineage(
    workspace,
    "export fixture",
    "Export fixture"
  );
  const allocation = await repository.allocateRun(
    workspace,
    lineage.workflowKey
  );
  const workingFile = {
    steps: args.steps,
    startedAt: 100,
    definitionRevision: 1,
    _runtime: {
      currentIndex: args.currentIndex,
      executionState: args.state,
      ...(args.pendingRewind
        ? { pendingRewind: { fromStepIndex: 0, baseDefinitionRevision: 1 } }
        : {}),
      ...(args.worktree
        ? {
            worktree: {
              ...args.worktree,
              schemaVersion: 1,
              origin: "created",
              executionCheckoutRoot: args.worktree.executionRoot,
              sourceCheckoutRoot: workspace,
              namedWorkspaceRoots: [],
              lifecycleOwner: "ctrlyoke",
              lifecycleState: "settled",
              directoryState: "present",
              branchState: "present",
              updatedAt: 100,
            },
          }
        : {}),
    },
  } as unknown as WorkingFile;
  await WorkingFileManager.writeWorkingFileAtomic(
    allocation.stagingRunFilePath,
    workingFile
  );
  const timeline = new TimelineRecorder();
  await timeline.initializeRunAt(
    allocation.stagingRunDir,
    lineage.workflowKey,
    allocation.runId,
    100,
    args.state
  );
  await WorkingFileManager.publishAnchoredRun(
    workspace,
    lineage.workflowKey,
    allocation,
    workingFile,
    repository
  );
  return {
    workflowKey: lineage.workflowKey as never,
    runRef: allocation.runRef as never,
  };
}
