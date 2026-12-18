import * as assert from "assert";
import { spawn } from "child_process";
import { shadowedWorkflowFixtureFs as fs } from "../helpers/fileChildShadow";
import * as os from "os";
import * as path from "path";
import { suite, teardown, test } from "mocha";
import { runCli } from "./helpers/cliProcess";
import { fakeUserHomeEnv } from "../helpers/fakeUserHome";
import { projectKey } from "../../utils/ProjectStatePaths";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import { EXECUTION_STATES } from "../../types/DashboardConstants";
import { assertNoChildRunCopies } from "../helpers/childRunTree";
import {
  PARENT_RUN_RUNNING_MESSAGE,
  SUB_WORKFLOW_RUNNING_MESSAGE,
} from "../../core/orchestration/ChildRunDirectAction";

const temporaryRoots: string[] = [];

// Each case spawns two or three compiled-CLI runs that each start child
// instances, which is more than the 30-second default allows under `npm test`.
const CLI_RUN_TIMEOUT_MS = 90_000;

suite("CLI sub-workflow runs", () => {
  let noJoinedChildrenReason: string | undefined;
  function expectNoJoinedChildren(reason: string): void {
    noJoinedChildrenReason = reason;
  }
  /** Why the current case leaves a child the no-copy check must skip. */
  let shadowCheckExemption: string | undefined;
  teardown(async function () {
    const roots = temporaryRoots.splice(0);
    const reason = noJoinedChildrenReason;
    const exempt = shadowCheckExemption;
    noJoinedChildrenReason = undefined;
    shadowCheckExemption = undefined;
    // No joined child may leave a `workflow.ctrlyoke.json` (design §11,
    // 17b); checked before the roots go, and only after a pass.
    try {
      if (this.currentTest?.state === "passed" && !exempt) {
        let checked = 0;
        for (const root of roots)
          checked += (await assertNoChildRunCopies(root)).checked;
        if (!reason)
          assert.ok(
            checked > 0,
            `no joined child was checked in "${this.currentTest?.title}"; if it launches none, call expectNoJoinedChildren(reason)`
          );
      }
    } finally {
      for (const root of roots) {
        await fs.rm(root, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 100,
        });
      }
    }
  });

  test("step edit, remove and reorder --child persist pending changes and report the exact selector", async function () {
    this.timeout(CLI_RUN_TIMEOUT_MS);
    const root = await makeRoot("ctrlyoke-cli-child-step-");
    const env = { CTRLYOKE_HOME: path.join(root, "state") };
    const marker = path.join(root, "started");
    const parent = await writeWorkflow(root, "parent.ctrlyoke.json", {
      steps: [
        {
          type: "workflow",
          workflow: {
            steps: [
              {
                type: "script",
                script: `node -e "require('fs').writeFileSync(process.argv[1],'ran');setInterval(()=>{},1000)" ${JSON.stringify(marker)}`,
              },
              { prompt: "a" },
              { prompt: "b" },
              { prompt: "c" },
            ],
          },
        },
      ],
    });
    const target = async () => {
      const key = await findOnlyLineageKey(env.CTRLYOKE_HOME);
      const runs = path.join(
        WorkflowPaths.runsRootForProjectState(
          path.join(env.CTRLYOKE_HOME, "projects", projectKey(root))
        ),
        key
      );
      const run = (await fs.readdir(runs)).find((name) =>
        name.startsWith("run-")
      )!;
      const [child] = await fs.readdir(path.join(runs, run, "children"));
      return { key, run, child, runs };
    };
    const calls = [
      ["edit", "--index", "1", "--prompt", "edited"],
      ["remove", "--index", "2"],
      ["reorder", "--order", "2,1"],
    ];
    await runCliUntilFileThenInterrupt(
      this,
      ["run", parent, "--headless", "-d", root],
      root,
      env,
      marker,
      async () => {
        const { key, run, child } = await target();
        for (const args of calls) {
          const result = await runCli(
            [
              "step",
              ...args,
              "--workflow",
              key,
              "--run",
              run,
              "--child",
              child,
              "--json",
              "-d",
              root,
            ],
            root,
            env
          );
          assert.strictEqual(result.code, 0, result.stdout + result.stderr);
          assert.strictEqual(JSON.parse(result.stdout).child, `${child}#1`);
        }
        const tail = await writeWorkflow(root, "tail.ctrlyoke.json", {
          steps: [{ prompt: "refused" }],
        });
        const appended = await runCli(
          [
            "append",
            tail,
            "--workflow",
            key,
            "--run",
            run,
            "--child",
            child,
            "--headless",
            "--json",
            "-d",
            root,
          ],
          root,
          env
        );
        assert.strictEqual(appended.code, 2, appended.stdout + appended.stderr);
        assert.strictEqual(
          JSON.parse(appended.stdout).error.message,
          PARENT_RUN_RUNNING_MESSAGE
        );
      }
    );
    const { run, runs } = await target();
    const persisted = JSON.parse(
      await fs.readFile(
        path.join(runs, run, WorkflowPaths.WORKING_FILE_NAME),
        "utf8"
      )
    );
    assert.deepStrictEqual(
      persisted.steps[0].workflow.steps
        .slice(1)
        .map((step: { prompt: string }) => step.prompt),
      ["c", "edited"]
    );
  });

  test("append --child runs a follow-up, commits the wrapper and seeds a clean new parent", async function () {
    this.timeout(CLI_RUN_TIMEOUT_MS);
    const root = await makeRoot("ctrlyoke-cli-joined-append-");
    const env = { CTRLYOKE_HOME: path.join(root, "state") };
    const parent = await writeWorkflow(root, "parent.ctrlyoke.json", {
      steps: [
        {
          type: "workflow",
          workflow: {
            steps: [{ type: "script", script: markerScript("initial") }],
          },
        },
      ],
    });
    const initial = await runCli(
      ["run", parent, "--headless", "--json", "-d", root],
      root,
      env
    );
    assert.strictEqual(initial.code, 0, initial.stderr + initial.stdout);
    const result = JSON.parse(initial.stdout);
    const selector = result.subWorkflowRuns[0].child;
    const marker = path.join(root, "appended-ran");
    const tail = await writeWorkflow(root, "tail.ctrlyoke.json", {
      steps: [{ type: "script", script: writeMarkerScript(marker) }],
    });
    const appended = await runCli(
      [
        "append",
        tail,
        "--headless",
        "--workflow",
        result.workflowKey,
        "--run",
        result.runRef,
        "--child",
        selector,
        "--json",
        "-d",
        root,
      ],
      root,
      env
    );
    assert.strictEqual(appended.code, 0, appended.stderr + appended.stdout);
    const output = JSON.parse(appended.stdout);
    assert.strictEqual(output.child, `${selector}#1`);
    assert.strictEqual(output.schemaVersion, 1);
    assert.strictEqual(output.workflowKey, result.workflowKey);
    assert.strictEqual(output.runRef, result.runRef);
    assert.strictEqual(output.steps.length, 2);
    assert.strictEqual(await fs.readFile(marker, "utf8"), "ran");
    const rootFile = path.join(
      WorkflowPaths.runsRootForProjectState(
        path.join(env.CTRLYOKE_HOME, "projects", projectKey(root))
      ),
      result.workflowKey,
      result.runRef,
      WorkflowPaths.WORKING_FILE_NAME
    );
    const persisted = JSON.parse(await fs.readFile(rootFile, "utf8"));
    assert.strictEqual(persisted.steps[0].workflow.steps.length, 2);
    assert.strictEqual(
      persisted.steps[0].workflow.steps[1].script,
      writeMarkerScript(marker)
    );
    const originalHome = process.env.CTRLYOKE_HOME;
    try {
      process.env.CTRLYOKE_HOME = env.CTRLYOKE_HOME;
      const seeded = await WorkingFileManager.seedNewRun(
        root,
        result.workflowKey,
        result.runRef
      );
      const next = JSON.parse(
        await fs.readFile(seeded.workingFilePath, "utf8")
      );
      assert.strictEqual(next.steps[0].workflow.steps.length, 2);
      // The new run gets fresh positional ids on disk (§2.3). Its authored
      // initial definition, used by New Run (Don't Start), has no runtime.
      const manifest = JSON.parse(
        await fs.readFile(path.join(seeded.runDir, "manifest.json"), "utf8")
      );
      const body = manifest.initialDefinition.steps[0].workflow;
      assert.strictEqual(body.steps.length, 2);
      assert.strictEqual(body.steps[1].script, writeMarkerScript(marker));
      assert.ok(
        !JSON.stringify(body).includes('"_runtime"'),
        JSON.stringify(body)
      );
      assert.ok(!JSON.stringify(body).includes('"stepId"'));
      assert.ok(!JSON.stringify(body).includes('"groupId"'));
    } finally {
      if (originalHome === undefined) delete process.env.CTRLYOKE_HOME;
      else process.env.CTRLYOKE_HOME = originalHome;
    }
  });

  test("continue --child resumes a stopped joined child without continuing its parent", async function () {
    this.timeout(CLI_RUN_TIMEOUT_MS);
    const root = await makeRoot("ctrlyoke-cli-joined-continue-");
    const env = { CTRLYOKE_HOME: path.join(root, "state") };
    const marker = path.join(root, "started");
    const sentinel = path.join(root, "finish");
    const parent = await writeWorkflow(root, "parent.ctrlyoke.json", {
      steps: [
        {
          type: "workflow",
          workflow: {
            steps: [
              {
                type: "script",
                script: `node -e "const fs=require('fs');fs.writeFileSync(process.argv[1],'ran');const t=setInterval(()=>{if(fs.existsSync(process.argv[2])){clearInterval(t);process.exit(0)}},50)" ${JSON.stringify(marker)} ${JSON.stringify(sentinel)}`,
              },
              { prompt: "pending" },
            ],
          },
        },
      ],
    });
    const assertRefused = async (pattern: RegExp): Promise<void> => {
      const key = await findOnlyLineageKey(env.CTRLYOKE_HOME);
      const runs = path.join(
        WorkflowPaths.runsRootForProjectState(
          path.join(env.CTRLYOKE_HOME, "projects", projectKey(root))
        ),
        key
      );
      const runRef = (await fs.readdir(runs)).find((name) =>
        name.startsWith("run-")
      )!;
      const [segment] = await fs.readdir(path.join(runs, runRef, "children"));
      const before = await fs.readFile(
        path.join(runs, runRef, WorkflowPaths.WORKING_FILE_NAME),
        "utf8"
      );
      for (const command of ["continue", "append"]) {
        const refused = await runCli(
          [
            command,
            "--workflow",
            key,
            "--run",
            runRef,
            "--child",
            segment,
            ...(command === "append"
              ? ["--prompt", "must not be committed"]
              : []),
            "--json",
            "-d",
            root,
          ],
          root,
          env
        );
        assert.strictEqual(refused.code, 2, refused.stdout + refused.stderr);
        assert.match(JSON.parse(refused.stdout).error.message, pattern);
      }
      assert.strictEqual(
        await fs.readFile(
          path.join(runs, runRef, WorkflowPaths.WORKING_FILE_NAME),
          "utf8"
        ),
        before
      );
    };
    const interrupted = await runCliUntilFileThenInterrupt(
      this,
      ["run", parent, "--headless", "-d", root],
      root,
      env,
      marker,
      () => assertRefused(/parent run is running/)
    );
    assert.strictEqual(interrupted.code, 5, interrupted.stderr);
    const key = await findOnlyLineageKey(env.CTRLYOKE_HOME);
    const runs = path.join(
      WorkflowPaths.runsRootForProjectState(
        path.join(env.CTRLYOKE_HOME, "projects", projectKey(root))
      ),
      key
    );
    const runRef = (await fs.readdir(runs)).find((name) =>
      name.startsWith("run-")
    )!;
    const file = path.join(runs, runRef, WorkflowPaths.WORKING_FILE_NAME);
    const before = await fs.readFile(file, "utf8");
    const [segment] = await fs.readdir(path.join(runs, runRef, "children"));
    await fs.rm(marker);
    const held = await runCliUntilFileThenInterrupt(
      this,
      [
        "continue",
        "--workflow",
        key,
        "--run",
        runRef,
        "--child",
        segment,
        "-d",
        root,
      ],
      root,
      env,
      marker,
      async () => {
        await assertRefused(/executing|sub-workflow.*running/);
        const selector = [
          "--workflow",
          key,
          "--run",
          runRef,
          "--child",
          segment,
          "--json",
          "-d",
          root,
        ];
        const edit = await runCli(
          ["step", "edit", "--index", "1", "--prompt", "edited", ...selector],
          root,
          env
        );
        assert.strictEqual(edit.code, 0, edit.stdout + edit.stderr);
        // A stopped child can still hold its tree lease while execution settles.
        // Definition writes need only file locks even in that release window.
        const statePath = path.join(
          runs,
          runRef,
          "children",
          segment,
          "1",
          WorkflowPaths.CHILD_RUN_STATE_FILE_NAME
        );
        const state = JSON.parse(await fs.readFile(statePath, "utf8"));
        await fs.writeFile(
          statePath,
          JSON.stringify({
            ...state,
            runtime: {
              ...state.runtime,
              executionState: EXECUTION_STATES.STOPPED,
            },
          })
        );
        try {
          const settling = await runCli(
            [
              "step",
              "edit",
              "--index",
              "1",
              "--prompt",
              "edited during release",
              ...selector,
            ],
            root,
            env
          );
          assert.strictEqual(
            settling.code,
            0,
            settling.stdout + settling.stderr
          );
        } finally {
          const latest = JSON.parse(await fs.readFile(statePath, "utf8"));
          await fs.writeFile(
            statePath,
            JSON.stringify({
              ...latest,
              runtime: {
                ...latest.runtime,
                executionState: state.runtime.executionState,
              },
            })
          );
        }
        const replacement = await writeWorkflow(
          root,
          "replacement.ctrlyoke.json",
          { steps: [{ type: "script", script: "echo refused" }] }
        );
        const running = await runCli(
          ["step", "edit", replacement, "--index", "0", ...selector],
          root,
          env
        );
        assert.strictEqual(running.code, 2, running.stdout + running.stderr);
        assert.match(
          JSON.stringify(JSON.parse(running.stdout).error),
          /started|executed|running/i
        );
        const continued = await runCli(["continue", ...selector], root, env);
        assert.strictEqual(
          continued.code,
          2,
          continued.stdout + continued.stderr
        );
        assert.strictEqual(
          JSON.parse(continued.stdout).error.message,
          "Cannot continue while this run is executing (state running)"
        );
        const remove = await runCli(
          ["step", "remove", "--index", "1", ...selector],
          root,
          env
        );
        assert.strictEqual(remove.code, 0, remove.stdout + remove.stderr);
        // Q7: a Re-run of the lineage is refused with the same reason.
        const rerun = await runCli(
          ["rerun", "--workflow", key, "--from", runRef, "--json", "-d", root],
          root,
          env
        );
        assert.strictEqual(rerun.code, 2, rerun.stdout + rerun.stderr);
        assert.strictEqual(
          JSON.parse(rerun.stdout).error.message,
          SUB_WORKFLOW_RUNNING_MESSAGE
        );
      }
    );
    assert.strictEqual(held.code, 5, held.stderr);
    await fs.writeFile(sentinel, "go");
    const continued = await runCli(
      [
        "continue",
        "--workflow",
        key,
        "--run",
        runRef,
        "--child",
        segment,
        "--headless",
        "--json",
        "-d",
        root,
      ],
      root,
      env
    );
    assert.strictEqual(continued.code, 0, continued.stderr + continued.stdout);
    assert.strictEqual(JSON.parse(continued.stdout).child, `${segment}#1`);
    const after = JSON.parse(await fs.readFile(file, "utf8"));
    const original = JSON.parse(before);
    delete after.definitionRevision;
    delete original.definitionRevision;
    // The pending step was removed while the child ran.
    original.steps[0].workflow.steps.pop();
    original.steps[0].workflow.executionMode = "headless";
    assert.deepStrictEqual(after, original);
  });

  test("continue --child --headless persists the setting on the addressed wrapper", async function () {
    this.timeout(CLI_RUN_TIMEOUT_MS);
    const root = await makeRoot("ctrlyoke-cli-joined-continue-headless-");
    const env = { CTRLYOKE_HOME: path.join(root, "state") };
    const marker = path.join(root, "started");
    const sentinel = path.join(root, "finish");
    const childDone = path.join(root, "child-done");
    const parentAfter = path.join(root, "parent-after");
    const parent = await writeWorkflow(root, "parent.ctrlyoke.json", {
      executionMode: "interactive",
      steps: [
        {
          type: "workflow",
          workflow: {
            executionMode: "interactive",
            steps: [
              {
                type: "script",
                script: `node -e "const fs=require('fs');fs.writeFileSync(process.argv[1],'ran');const t=setInterval(()=>{if(fs.existsSync(process.argv[2])){clearInterval(t);process.exit(0)}},50)" ${JSON.stringify(marker)} ${JSON.stringify(sentinel)}`,
              },
              { type: "script", script: writeMarkerScript(childDone) },
            ],
          },
        },
        { type: "script", script: writeMarkerScript(parentAfter) },
      ],
    });
    const interrupted = await runCliUntilFileThenInterrupt(
      this,
      ["run", parent, "-d", root],
      root,
      env,
      marker,
      async () => {}
    );
    assert.strictEqual(interrupted.code, 5, interrupted.stderr);
    const key = await findOnlyLineageKey(env.CTRLYOKE_HOME);
    const runs = path.join(
      WorkflowPaths.runsRootForProjectState(
        path.join(env.CTRLYOKE_HOME, "projects", projectKey(root))
      ),
      key
    );
    const runRef = (await fs.readdir(runs)).find((name) =>
      name.startsWith("run-")
    )!;
    const [segment] = await fs.readdir(path.join(runs, runRef, "children"));
    const rootFile = path.join(runs, runRef, WorkflowPaths.WORKING_FILE_NAME);
    const before = JSON.parse(await fs.readFile(rootFile, "utf8"));
    assert.strictEqual(before.executionMode, "interactive");
    assert.strictEqual(before.steps[0].workflow.executionMode, "interactive");

    await fs.writeFile(sentinel, "go");
    const continued = await runCli(
      [
        "continue",
        "--workflow",
        key,
        "--run",
        runRef,
        "--child",
        segment,
        "--headless",
        "--json",
        "-d",
        root,
      ],
      root,
      env
    );
    assert.strictEqual(continued.code, 0, continued.stderr + continued.stdout);
    assert.strictEqual(JSON.parse(continued.stdout).child, `${segment}#1`);
    assert.strictEqual(await fs.readFile(childDone, "utf8"), "ran");
    await assert.rejects(() => fs.access(parentAfter), { code: "ENOENT" });

    const after = JSON.parse(await fs.readFile(rootFile, "utf8"));
    before.steps[0].workflow.executionMode = "headless";
    before.definitionRevision++;
    assert.deepStrictEqual(after, before);
  });

  test("an orphaned joined child with no copy is shown by history and refused by continue and append", async function () {
    this.timeout(CLI_RUN_TIMEOUT_MS);
    const root = await makeRoot("ctrlyoke-cli-orphaned-child-");
    const env = { CTRLYOKE_HOME: path.join(root, "state") };
    const parent = await writeWorkflow(root, "parent.ctrlyoke.json", {
      steps: [
        {
          type: "workflow",
          workflow: {
            steps: [{ type: "script", script: markerScript("orphan") }],
          },
        },
      ],
    });
    const initial = await runCli(
      ["run", parent, "--headless", "--json", "-d", root],
      root,
      env
    );
    assert.strictEqual(initial.code, 0, initial.stderr + initial.stdout);
    const result = JSON.parse(initial.stdout);
    const selector = result.subWorkflowRuns[0].child;
    const runDir = path.join(
      WorkflowPaths.runsRootForProjectState(
        path.join(env.CTRLYOKE_HOME, "projects", projectKey(root))
      ),
      result.workflowKey,
      result.runRef
    );
    const originalHome = process.env.CTRLYOKE_HOME;
    try {
      process.env.CTRLYOKE_HOME = env.CTRLYOKE_HOME;
      // The stopped parent's wrapper becomes a file step (an anchored write,
      // as an edit through ctrlyoke is), which orphans the inline attempt.
      const rootFile = path.join(runDir, WorkflowPaths.WORKING_FILE_NAME);
      const persisted =
        await WorkingFileManager.readWorkingFileFromDisk(rootFile);
      await WorkingFileManager.writeWorkingFileAtomic(rootFile, {
        ...persisted,
        steps: [
          {
            type: "workflow",
            workflow: "other.ctrlyoke.json",
            _runtime: persisted.steps![0]._runtime,
          },
        ] as typeof persisted.steps,
      });
    } finally {
      if (originalHome === undefined) delete process.env.CTRLYOKE_HOME;
      else process.env.CTRLYOKE_HOME = originalHome;
    }
    const [segment] = await fs.readdir(path.join(runDir, "children"));
    // A joined child has no copy to remove: it never wrote one.
    await assert.rejects(
      fs.access(
        path.join(
          runDir,
          "children",
          segment,
          "1",
          WorkflowPaths.WORKING_FILE_NAME
        )
      ),
      { code: "ENOENT" }
    );
    const childArgs = [
      "--workflow",
      result.workflowKey,
      "--run",
      result.runRef,
      "--child",
      selector,
    ];
    for (const command of ["show", "steps"]) {
      const shown = await runCli(
        ["history", command, ...childArgs, "--json", "-d", root],
        root,
        env
      );
      assert.strictEqual(shown.code, 0, `${command}: ${shown.stderr}`);
      assert.ok(
        shown.stdout.includes("orphan-marker"),
        `${command}: ${shown.stdout}`
      );
    }
    const continued = await runCli(
      ["continue", ...childArgs, "--headless", "--json", "-d", root],
      root,
      env
    );
    assert.notStrictEqual(continued.code, 0, continued.stdout);
    assert.match(continued.stdout + continued.stderr, /wrapper is missing/);
    const tail = await writeWorkflow(root, "tail.ctrlyoke.json", {
      steps: [{ type: "script", script: markerScript("tail") }],
    });
    const appended = await runCli(
      ["append", tail, ...childArgs, "--headless", "--json", "-d", root],
      root,
      env
    );
    assert.notStrictEqual(appended.code, 0, appended.stdout);
    assert.match(appended.stdout + appended.stderr, /wrapper is missing/);
  });

  test("child actions reach a file child and its descendants and refuse rerun", async function () {
    this.timeout(CLI_RUN_TIMEOUT_MS);
    const root = await makeRoot("ctrlyoke-cli-child-refusals-");
    const env = { CTRLYOKE_HOME: path.join(root, "state") };
    await writeWorkflow(root, "file.ctrlyoke.json", {
      steps: [
        {
          type: "workflow",
          workflow: { type: "script", script: markerScript("below-file") },
        },
      ],
    });
    const parent = await writeWorkflow(root, "parent.ctrlyoke.json", {
      steps: [
        { type: "workflow", workflow: "file.ctrlyoke.json" },
        {
          type: "workflow",
          workflow: { type: "script", script: markerScript("inline") },
        },
      ],
    });
    const initial = await runCli(
      ["run", parent, "--headless", "--json", "-d", root],
      root,
      env
    );
    assert.strictEqual(initial.code, 0, initial.stdout + initial.stderr);
    const result = JSON.parse(initial.stdout);
    const file = result.subWorkflowRuns[0];
    const inline = result.subWorkflowRuns[1];
    const runDir = path.join(
      WorkflowPaths.runsRootForProjectState(
        path.join(env.CTRLYOKE_HOME, "projects", projectKey(root))
      ),
      result.workflowKey,
      result.runRef
    );
    const rootFile = path.join(runDir, WorkflowPaths.WORKING_FILE_NAME);
    const before = await fs.readFile(rootFile, "utf8");
    const rerun = await runCli(
      [
        "rerun",
        "--workflow",
        result.workflowKey,
        "--from",
        result.runRef,
        "--child",
        inline.child,
        "--json",
        "-d",
        root,
      ],
      root,
      env
    );
    assert.strictEqual(rerun.code, 2, rerun.stderr + rerun.stdout);
    assert.match(
      JSON.parse(rerun.stdout).error.message,
      /unknown option.*--child/
    );
    // A file child is joined too: its definition is the snapshot its parent
    // run recorded, so a child action addresses it (and the inline child
    // below it) like any joined child instead of refusing it as a copy.
    const snapshotted = JSON.parse(before).steps[0].resolvedWorkflow;
    assert.ok(snapshotted, "the root run file records the file child");
    for (const child of [file.child, file.subWorkflowRuns[0].child]) {
      const selector = child;
      const completed = await runCli(
        [
          "continue",
          "--workflow",
          result.workflowKey,
          "--run",
          result.runRef,
          "--child",
          selector,
          "--json",
          "-d",
          root,
        ],
        root,
        env
      );
      assert.strictEqual(
        completed.code,
        2,
        completed.stderr + completed.stdout
      );
      assert.match(
        JSON.parse(completed.stdout).error.message,
        /no pending work to continue/
      );
    }
    assert.strictEqual(await fs.readFile(rootFile, "utf8"), before);
    // An append reaches the file child through its snapshot in the root run
    // file, where its definition lives. `append` continues the child, so the
    // appended step is a script: a prompt would launch a real harness, which
    // CI does not have.
    const extra = await writeWorkflow(root, "extra.ctrlyoke.json", {
      steps: [
        { type: "script", name: "extra step", script: markerScript("extra") },
      ],
    });
    const appended = await runCli(
      [
        "append",
        extra,
        "--workflow",
        result.workflowKey,
        "--run",
        result.runRef,
        "--child",
        file.child,
        "--json",
        "-d",
        root,
      ],
      root,
      env
    );
    assert.strictEqual(appended.code, 0, appended.stderr + appended.stdout);
    const afterAppend = JSON.parse(await fs.readFile(rootFile, "utf8"));
    assert.ok(
      JSON.stringify(afterAppend.steps[0].resolvedWorkflow.definition).includes(
        "extra step"
      ),
      "the appended step is in the file child's snapshot"
    );
  });

  test("run --run --child and rerun --child refuse a joined inline child and leave its definition alone", async function () {
    this.timeout(CLI_RUN_TIMEOUT_MS);
    const root = await makeRoot("ctrlyoke-cli-child-direct-refusals-");
    const env = { CTRLYOKE_HOME: path.join(root, "state") };
    const parent = await writeWorkflow(root, "parent.ctrlyoke.json", {
      steps: [
        {
          type: "workflow",
          workflow: { type: "script", script: markerScript("inline") },
        },
      ],
    });
    const initial = await runCli(
      ["run", parent, "--headless", "--json", "-d", root],
      root,
      env
    );
    assert.strictEqual(initial.code, 0, initial.stdout + initial.stderr);
    const result = JSON.parse(initial.stdout);
    const inline = result.subWorkflowRuns[0];
    const rootFile = path.join(
      WorkflowPaths.runsRootForProjectState(
        path.join(env.CTRLYOKE_HOME, "projects", projectKey(root))
      ),
      result.workflowKey,
      result.runRef,
      WorkflowPaths.WORKING_FILE_NAME
    );
    const before = await fs.readFile(rootFile, "utf8");

    // Run: a run-and-child address is not a way to start a child directly.
    const run = await runCli(
      [
        "run",
        parent,
        "--run",
        result.runRef,
        "--child",
        inline.child,
        "--headless",
        "--json",
        "-d",
        root,
      ],
      root,
      env
    );
    assert.strictEqual(run.code, 2, run.stderr + run.stdout);
    assert.match(
      JSON.parse(run.stdout).error.message,
      /Cannot act on a sub-workflow child run directly/
    );
    // Re-run: a child is re-run by re-running its parent, so rerun names no child.
    const rerun = await runCli(
      [
        "rerun",
        "--workflow",
        result.workflowKey,
        "--from",
        result.runRef,
        "--child",
        inline.child,
        "--json",
        "-d",
        root,
      ],
      root,
      env
    );
    assert.strictEqual(rerun.code, 2, rerun.stderr + rerun.stdout);
    assert.match(
      JSON.parse(rerun.stdout).error.message,
      /unknown option.*--child/
    );
    assert.strictEqual(await fs.readFile(rootFile, "utf8"), before);
  });

  test("a child run is published under its parent run, with no lineage of its own to rerun", async function () {
    this.timeout(CLI_RUN_TIMEOUT_MS);
    const root = await makeRoot("ctrlyoke-cli-child-rerun-");
    const stateHome = path.join(root, "state");
    const env = { CTRLYOKE_HOME: stateHome };
    await fs.mkdir(path.join(root, "flows"));
    await writeWorkflow(root, "flows/leaf.ctrlyoke.json", {
      steps: [{ type: "script", script: markerScript("leaf") }],
    });
    await writeWorkflow(root, "flows/child.ctrlyoke.json", {
      steps: [{ type: "workflow", workflow: "./leaf.ctrlyoke.json" }],
    });
    const parentPath = await writeWorkflow(root, "parent.ctrlyoke.json", {
      steps: [{ type: "workflow", workflow: "flows/child.ctrlyoke.json" }],
    });
    const initial = await runCli(
      ["run", parentPath, "--headless", "--json", "--cwd", root],
      root,
      env
    );
    assert.strictEqual(initial.code, 0, initial.stderr);
    const initialResult = JSON.parse(initial.stdout) as CliJsonWithChildren & {
      workflowKey: string;
      runRef: string;
    };
    const child = initialResult.subWorkflowRuns[0];
    assert.strictEqual(child.workflowKey, undefined);
    assert.strictEqual(child.attempt, 1);
    assert.ok(child.child);
    const stateRoot = path.join(stateHome, "projects", projectKey(root));
    const runsRoot = WorkflowPaths.runsRootForProjectState(stateRoot);
    // Child and grandchild live under the parent run: the parent's lineage
    // is the only one, so there is no child lineage to rerun or seed.
    assert.deepStrictEqual(await fs.readdir(runsRoot), [
      initialResult.workflowKey,
    ]);
    // The file child is joined: its directory holds runtime only, and its
    // definition is the snapshot in the parent run's file.
    const childDir = path.join(
      runsRoot,
      initialResult.workflowKey,
      initialResult.runRef,
      "children",
      child.child!,
      String(child.attempt)
    );
    await fs.access(path.join(childDir, "run.json"));
    await assert.rejects(
      fs.access(path.join(childDir, WorkflowPaths.WORKING_FILE_NAME)),
      { code: "ENOENT" }
    );
    const rerun = await runCli(
      [
        "rerun",
        "--workflow",
        initialResult.workflowKey,
        "--from",
        initialResult.runRef,
        "--headless",
        "--json",
        "--cwd",
        root,
      ],
      root,
      env
    );
    assert.strictEqual(rerun.code, 0, rerun.stderr);
    const rerunResult = JSON.parse(rerun.stdout) as CliJsonWithChildren & {
      runRef: string;
    };
    // The parent's rerun publishes its own child, attempt 1 of its own run.
    assert.notStrictEqual(rerunResult.runRef, initialResult.runRef);
    assert.deepStrictEqual(
      rerunResult.subWorkflowRuns.map((entry) => [entry.child, entry.attempt]),
      [[child.child, 1]]
    );
    assert.deepStrictEqual(await fs.readdir(runsRoot), [
      initialResult.workflowKey,
    ]);
  });

  test("keeps the root run's progress output unprefixed", async function () {
    expectNoJoinedChildren("it launches no sub-workflow");
    this.timeout(CLI_RUN_TIMEOUT_MS);
    const root = await makeRoot("ctrlyoke-cli-root-output-");
    const env = await fakeCopilotEnv(root);
    const workflow = await writeWorkflow(root, "root.ctrlyoke.json", {
      name: "Root",
      harness: "copilot-cli",
      model: "gpt-5",
      steps: [
        { name: "ask", prompt: "hello" },
        { type: "script", name: "first", script: markerScript("first") },
      ],
      finalStep: { type: "script", name: "wrap", script: markerScript("wrap") },
    });
    // The first Copilot run in a home may print a one-time statusline
    // notice, depending on the user's statusline settings. Spend it here so
    // the golden comparison below never depends on test order or machine.
    const warmUp = await runCli(
      ["run", workflow, "--headless", "--cwd", root],
      root,
      env
    );
    assert.strictEqual(warmUp.code, 0, warmUp.stderr);

    const run = await runCli(
      ["run", workflow, "--headless", "--cwd", root],
      root,
      env
    );

    assert.strictEqual(run.code, 0, run.stderr);
    assert.strictEqual(normalizeOutput(run.stdout, root), ROOT_GOLDEN_OUTPUT);
  });

  test("a child that fails under onFail continue runs, fails and leaves the parent at exit 0", async function () {
    this.timeout(CLI_RUN_TIMEOUT_MS);
    const root = await makeRoot("ctrlyoke-cli-subfail-");
    const env = { CTRLYOKE_HOME: path.join(root, "state") };
    const childRanMarker = path.join(root, "child-ran.txt");
    await writeWorkflow(root, "child.ctrlyoke.json", {
      name: "Child",
      steps: [
        {
          type: "script",
          script: `node -e "require('fs').writeFileSync(process.argv[1], 'ran'); process.exit(1)" ${JSON.stringify(childRanMarker)}`,
        },
      ],
    });
    const continuing = await writeWorkflow(root, "continue.ctrlyoke.json", {
      steps: [
        {
          type: "workflow",
          workflow: "child.ctrlyoke.json",
          onFail: "continue",
        },
      ],
    });
    const stopping = await writeWorkflow(root, "stop.ctrlyoke.json", {
      steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
    });

    const continuedRun = await runCli(
      ["run", continuing, "--headless", "--json", "--cwd", root],
      root,
      env
    );
    assert.strictEqual(continuedRun.code, 0, continuedRun.stderr);
    assert.strictEqual(await fs.readFile(childRanMarker, "utf8"), "ran");
    const continued = JSON.parse(continuedRun.stdout) as CliJsonWithChildren;
    assert.deepStrictEqual(
      continued.subWorkflowRuns.map((child) => child.status),
      ["failed"]
    );

    await fs.rm(childRanMarker);
    const failedRun = await runCli(
      ["run", stopping, "--headless", "--cwd", root],
      root,
      env
    );
    assert.strictEqual(failedRun.code, 1, failedRun.stderr);
    assert.strictEqual(await fs.readFile(childRanMarker, "utf8"), "ran");
  });

  test("labels nested progress with the nearest child's name and prints one summary", async function () {
    this.timeout(CLI_RUN_TIMEOUT_MS);
    const root = await makeRoot("ctrlyoke-cli-nested-");
    // The grandchild has no `name`: it is labelled from its file name.
    await writeWorkflow(root, "grandchild.ctrlyoke.json", {
      steps: [
        { type: "script", name: "leaf-script", script: markerScript("leaf") },
      ],
    });
    await writeWorkflow(root, "child.ctrlyoke.json", {
      name: "Child",
      steps: [
        { type: "script", name: "child-script", script: markerScript("child") },
        { type: "workflow", workflow: "grandchild.ctrlyoke.json" },
        { type: "script", name: "after-script", script: markerScript("after") },
      ],
    });
    const parent = await writeWorkflow(root, "parent.ctrlyoke.json", {
      name: "Parent",
      steps: [
        {
          type: "script",
          name: "parent-script",
          script: markerScript("parent"),
        },
        { type: "workflow", workflow: "child.ctrlyoke.json" },
      ],
    });
    const env = { CTRLYOKE_HOME: path.join(root, "state") };

    const text = await runCli(
      ["run", parent, "--headless", "--cwd", root],
      root,
      env
    );
    assert.strictEqual(text.code, 0, text.stderr);
    assert.doesNotMatch(text.stdout, /child workflow/);
    assert.strictEqual(
      scriptHeaderBeforeMarker(text.stdout, "parent"),
      "│ [Script step] parent-script"
    );
    assert.strictEqual(
      scriptHeaderBeforeMarker(text.stdout, "child"),
      "│ [Script step] [Child] child-script"
    );
    assert.strictEqual(
      scriptHeaderBeforeMarker(text.stdout, "leaf"),
      "│ [Script step] [grandchild] leaf-script"
    );
    assert.strictEqual(
      scriptHeaderBeforeMarker(text.stdout, "after"),
      "│ [Script step] [Child] after-script"
    );
    assert.strictEqual(countMatches(text.stdout, /Workflow completed/g), 1);
    assert.strictEqual(countMatches(text.stdout, /^Run ID: /gm), 1);

    const json = await runCli(
      ["run", parent, "--headless", "--json", "--cwd", root],
      root,
      env
    );
    assert.strictEqual(json.code, 0, json.stderr);
    const result = JSON.parse(json.stdout) as CliJsonWithChildren;
    assert.strictEqual(result.subWorkflowRuns.length, 1);
    assert.strictEqual(result.subWorkflowRuns[0]?.status, "completed");
    // A child published under the run is named by its segment and attempt.
    assert.ok(result.subWorkflowRuns[0]?.child);
    assert.strictEqual(result.subWorkflowRuns[0]?.attempt, 1);
    assert.strictEqual(result.subWorkflowRuns[0]?.workflowKey, undefined);
    assert.ok(result.subWorkflowRuns[0]?.stepId);
  });

  test("history steps --json omits a file child snapshot", async function () {
    this.timeout(CLI_RUN_TIMEOUT_MS);
    const root = await makeRoot("ctrlyoke-cli-snapshot-output-");
    const env = { CTRLYOKE_HOME: path.join(root, "state") };
    await writeWorkflow(root, "child.ctrlyoke.json", {
      steps: [
        { type: "script", script: markerScript("PRIVATE-SNAPSHOT-BODY") },
      ],
    });
    const parent = await writeWorkflow(root, "parent.ctrlyoke.json", {
      steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
    });
    const ran = await runCli(
      ["run", parent, "--headless", "--json", "-d", root],
      root,
      env
    );
    assert.strictEqual(ran.code, 0, ran.stderr + ran.stdout);
    assert.ok(!ran.stdout.includes("resolvedWorkflow"));
    const result = JSON.parse(ran.stdout);
    const shown = await runCli(
      [
        "history",
        "steps",
        "--workflow",
        result.workflowKey,
        "--run",
        result.runRef,
        "--json",
        "-d",
        root,
      ],
      root,
      env
    );
    assert.strictEqual(shown.code, 0, shown.stderr);
    assert.strictEqual(JSON.parse(shown.stdout).steps.length, 1);
    assert.ok(!shown.stdout.includes("resolvedWorkflow"), shown.stdout);
    assert.ok(!shown.stdout.includes("PRIVATE-SNAPSHOT-BODY"), shown.stdout);
    for (const extra of [[], ["--summary"], ["--events"]]) {
      const full = await runCli(
        [
          "history",
          "show",
          "--workflow",
          result.workflowKey,
          "--run",
          result.runRef,
          "--json",
          ...extra,
          "-d",
          root,
        ],
        root,
        env
      );
      assert.strictEqual(full.code, 0, full.stderr + full.stdout);
      // `resolvedWorkflowPath` is a legitimate field; only the snapshot key is barred.
      assert.ok(!full.stdout.includes('"resolvedWorkflow"'), full.stdout);
      assert.ok(!full.stdout.includes("PRIVATE-SNAPSHOT-BODY"), full.stdout);
    }
  });

  test("--var overrides a file child's own vars, nested children too, and inline children inherit it (D11)", async function () {
    this.timeout(CLI_RUN_TIMEOUT_MS);
    const root = await makeRoot("ctrlyoke-cli-vars-");
    const env = { CTRLYOKE_HOME: path.join(root, "state") };
    // The grandchild does not declare `extra`, which only the command line sets.
    await writeWorkflow(root, "grandchild.ctrlyoke.json", {
      vars: { name: "grandchild-default" },
      steps: [{ type: "script", script: varScript("grandchild") }],
    });
    await writeWorkflow(root, "child.ctrlyoke.json", {
      vars: { name: "child-default" },
      steps: [
        { type: "script", script: varScript("child") },
        { type: "workflow", workflow: "grandchild.ctrlyoke.json" },
        {
          type: "workflow",
          workflow: { type: "script", script: varScript("inline") },
        },
      ],
    });
    const parent = await writeWorkflow(root, "parent.ctrlyoke.json", {
      vars: { name: "parent-default" },
      steps: [
        { type: "script", script: varScript("parent") },
        { type: "workflow", workflow: "child.ctrlyoke.json" },
      ],
    });

    const defaults = await runCli(
      ["run", parent, "--headless", "--cwd", root],
      root,
      env
    );
    assert.strictEqual(defaults.code, 0, defaults.stderr);
    assert.deepStrictEqual(varLines(defaults.stdout), [
      "parent=parent-default",
      "child=child-default",
      "grandchild=grandchild-default",
      "inline=child-default",
    ]);

    const overridden = await runCli(
      ["run", parent, "--headless", "--cwd", root, "--var", "name=x"],
      root,
      env
    );
    assert.strictEqual(overridden.code, 0, overridden.stderr);
    assert.deepStrictEqual(varLines(overridden.stdout), [
      "parent=x",
      "child=x",
      "grandchild=x",
      "inline=x",
    ]);

    // A name no child declares is accepted, as it is for the root: no error,
    // and no per-child "unused" warning (the root warns once for the run).
    const undeclared = await runCli(
      ["run", parent, "--headless", "--cwd", root, "--var", "extra=y"],
      root,
      env
    );
    assert.strictEqual(undeclared.code, 0, undeclared.stderr);
    assert.strictEqual(
      countMatches(undeclared.stderr, /--var extra=\.\.\. is unused/g),
      1
    );
  });

  test("--var beats an inline child's own `vars` default, at depth 1 and 2", async function () {
    this.timeout(CLI_RUN_TIMEOUT_MS);
    const root = await makeRoot("ctrlyoke-cli-inline-vars-");
    const env = { CTRLYOKE_HOME: path.join(root, "state") };
    await writeWorkflow(root, "child.ctrlyoke.json", {
      vars: { name: "child-default" },
      steps: [
        { type: "script", script: varScript("child") },
        {
          type: "workflow",
          workflow: {
            type: "script",
            script: varScript("deep"),
            vars: { name: "deep-inline" },
          },
        },
      ],
    });
    const parent = await writeWorkflow(root, "parent.ctrlyoke.json", {
      vars: { name: "parent-default" },
      steps: [
        { type: "script", script: varScript("parent") },
        {
          type: "workflow",
          workflow: {
            type: "script",
            script: varScript("inline"),
            vars: { name: "inline-default" },
          },
        },
        { type: "workflow", workflow: "child.ctrlyoke.json" },
      ],
    });

    const defaults = await runCli(
      ["run", parent, "--headless", "--cwd", root],
      root,
      env
    );
    assert.strictEqual(defaults.code, 0, defaults.stderr);
    // An inline default overrides the parent's authored default.
    assert.deepStrictEqual(varLines(defaults.stdout), [
      "parent=parent-default",
      "inline=inline-default",
      "child=child-default",
      "deep=deep-inline",
    ]);

    const overridden = await runCli(
      ["run", parent, "--headless", "--cwd", root, "--var", "name=cli"],
      root,
      env
    );
    assert.strictEqual(overridden.code, 0, overridden.stderr);
    assert.deepStrictEqual(varLines(overridden.stdout), [
      "parent=cli",
      "inline=cli",
      "child=cli",
      "deep=cli",
    ]);
  });

  test("does not warn about a --var referenced only two inline levels down", async function () {
    this.timeout(CLI_RUN_TIMEOUT_MS);
    const root = await makeRoot("ctrlyoke-cli-inline-var-warning-");
    const env = {
      CTRLYOKE_HOME: path.join(root, "state"),
      FORCE_COLOR: "0",
    };
    const parent = await writeWorkflow(root, "parent.ctrlyoke.json", {
      steps: [
        {
          type: "workflow",
          onFail: "continue",
          workflow: {
            type: "workflow",
            workflow: {
              type: "script",
              script: `node -e "console.log('USES:{{deep}}')"`,
            },
          },
        },
      ],
    });
    const run = await runCli(
      [
        "run",
        parent,
        "--headless",
        "--cwd",
        root,
        "--var",
        "deep=1",
        "--var",
        "nobody=2",
      ],
      root,
      env
    );
    const unused = (name: string) =>
      countMatches(
        run.stderr,
        new RegExp(`--var ${name}=\\.\\.\\. is unused`, "g")
      );
    assert.strictEqual(unused("deep"), 0, run.stderr);
    assert.strictEqual(unused("nobody"), 1, run.stderr);
  });

  test("does not warn about a --var only a file child references, however it is reached", async function () {
    this.timeout(CLI_RUN_TIMEOUT_MS);
    const root = await makeRoot("ctrlyoke-cli-var-warning-");
    const env = {
      CTRLYOKE_HOME: path.join(root, "state"),
      FORCE_COLOR: "0",
    };
    const placeholder = (name: string) =>
      `node -e "console.log('USES:{{${name}}}')"`;
    const unused = (stderr: string, name: string) =>
      countMatches(
        stderr,
        new RegExp(`--var ${name}=\\.\\.\\. is unused`, "g")
      );
    // `deep` is referenced only by a grandchild; the grandchild also names
    // its own parent, so the walk must not loop.
    await writeWorkflow(root, "grandchild.ctrlyoke.json", {
      steps: [
        { type: "script", script: placeholder("deep") },
        { type: "workflow", workflow: "child.ctrlyoke.json" },
      ],
    });
    await writeWorkflow(root, "child.ctrlyoke.json", {
      steps: [
        { type: "script", script: placeholder("child") },
        { type: "workflow", workflow: "grandchild.ctrlyoke.json" },
      ],
    });
    await writeWorkflow(root, "member.ctrlyoke.json", {
      steps: [{ type: "script", script: placeholder("member") }],
    });
    await writeWorkflow(root, "last.ctrlyoke.json", {
      steps: [{ type: "script", script: placeholder("last") }],
    });
    // An unparseable child is skipped silently by the warning.
    await fs.writeFile(
      path.join(root, "broken.ctrlyoke.json"),
      "{ nope",
      "utf8"
    );
    const parent = await writeWorkflow(root, "parent.ctrlyoke.json", {
      steps: [
        {
          type: "workflow",
          workflow: "child.ctrlyoke.json",
          onFail: "continue",
        },
        {
          parallel: [
            { type: "workflow", workflow: "member.ctrlyoke.json" },
            {
              type: "workflow",
              workflow: { type: "script", script: placeholder("inline") },
            },
          ],
        },
        {
          type: "workflow",
          workflow: "broken.ctrlyoke.json",
          onFail: "continue",
        },
      ],
      finalStep: { type: "workflow", workflow: "last.ctrlyoke.json" },
    });

    const run = await runCli(
      [
        "run",
        parent,
        "--headless",
        "--cwd",
        root,
        "--var",
        "child=1",
        "--var",
        "deep=2",
        "--var",
        "member=3",
        "--var",
        "inline=4",
        "--var",
        "last=5",
        "--var",
        "nobody=6",
      ],
      root,
      env
    );

    for (const name of ["child", "deep", "member", "inline", "last"]) {
      assert.strictEqual(unused(run.stderr, name), 0, run.stderr);
    }
    assert.strictEqual(unused(run.stderr, "nobody"), 1, run.stderr);
  });

  test("a parallel group of two inline lanes builds and completes both child runs", async function () {
    this.timeout(CLI_RUN_TIMEOUT_MS);
    const root = await makeRoot("ctrlyoke-cli-lanes-");
    const env = { CTRLYOKE_HOME: path.join(root, "state") };
    const laneMarker = (lane: string) => path.join(root, `lane-${lane}.txt`);
    const lane = (name: string, marker: string) => ({
      type: "workflow",
      name,
      workflow: { type: "script", script: writeMarkerScript(marker) },
    });
    const parent = await writeWorkflow(root, "lanes.ctrlyoke.json", {
      name: "Lanes",
      steps: [
        {
          parallel: [
            lane("Lane A", laneMarker("a")),
            lane("Lane B", laneMarker("b")),
          ],
        },
      ],
    });

    const run = await runCli(
      ["run", parent, "--headless", "--json", "--cwd", root],
      root,
      env
    );

    assert.strictEqual(run.code, 0, run.stderr);
    // Each lane ran its own script, in its own child.
    assert.strictEqual(await fs.readFile(laneMarker("a"), "utf8"), "ran");
    assert.strictEqual(await fs.readFile(laneMarker("b"), "utf8"), "ran");
    const result = JSON.parse(run.stdout) as CliJsonWithChildren;
    assert.deepStrictEqual(
      result.subWorkflowRuns.map((child) => child.status),
      ["completed", "completed"]
    );
    assert.strictEqual(
      new Set(result.subWorkflowRuns.map((child) => child.child)).size,
      2,
      "each lane has its own segment"
    );
    for (const child of result.subWorkflowRuns) {
      assert.strictEqual(child.attempt, 1);
      assert.ok(child.stepId);
    }
  });

  test("continuing an interrupted parent re-runs its child's interrupted step in the same attempt (D6)", async function () {
    this.timeout(CLI_RUN_TIMEOUT_MS);
    const root = await makeRoot("ctrlyoke-cli-child-continue-");
    const env = { CTRLYOKE_HOME: path.join(root, "state") };
    const marker = path.join(root, "marker").replace(/\\/gu, "/");
    const sentinel = path.join(root, "sentinel").replace(/\\/gu, "/");
    await writeWorkflow(root, "child.ctrlyoke.json", {
      name: "Child",
      steps: [
        {
          type: "script",
          script:
            "node -e \"const fs=require('fs');fs.appendFileSync('" +
            marker +
            "','start\\n');const t=setInterval(()=>{if(fs.existsSync('" +
            sentinel +
            "')){clearInterval(t);fs.appendFileSync('" +
            marker +
            "','done\\n');process.exit(0)}},50)\"",
        },
        {
          type: "script",
          script:
            "node -e \"require('fs').appendFileSync('" +
            marker +
            "','second\\n')\"",
        },
      ],
    });
    const parent = await writeWorkflow(root, "parent.ctrlyoke.json", {
      name: "Parent",
      steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
    });

    const interrupted = await runCliUntilFileThenInterrupt(
      this,
      ["run", parent, "--headless", "--cwd", root],
      root,
      env,
      marker
    );
    assert.strictEqual(interrupted.code, 5, interrupted.stderr);
    assert.strictEqual(await fs.readFile(marker, "utf8"), "start\n");

    const parentKey = await findOnlyLineageKey(path.join(root, "state"));
    await fs.writeFile(sentinel, "go");
    const continued = await runCli(
      [
        "continue",
        "--workflow",
        parentKey,
        "--run",
        "1",
        "--headless",
        "--json",
        "--cwd",
        root,
      ],
      root,
      env
    );

    assert.strictEqual(continued.code, 0, continued.stderr);
    const result = JSON.parse(continued.stdout) as CliJsonWithChildren;
    assert.deepStrictEqual(
      result.subWorkflowRuns.map((child) => [child.attempt, child.status]),
      [[1, "completed"]],
      "the continue reattached attempt 1 rather than publishing attempt 2"
    );
    // The old rule moved past the interrupted step: "start\nsecond\n".
    assert.strictEqual(
      await fs.readFile(marker, "utf8"),
      "start\nstart\ndone\nsecond\n"
    );
  });

  test("run --json nests a grandchild under its child, and each child selector addresses its run directory", async function () {
    this.timeout(CLI_RUN_TIMEOUT_MS);
    const root = await makeRoot("ctrlyoke-cli-child-tree-");
    const stateHome = path.join(root, "state");
    const env = { CTRLYOKE_HOME: stateHome };
    const parentPath = await writeWorkflow(root, "parent.ctrlyoke.json", {
      steps: [
        {
          type: "workflow",
          workflow: {
            steps: [
              { type: "script", script: markerScript("child") },
              {
                type: "workflow",
                workflow: {
                  type: "script",
                  script: markerScript("grandchild"),
                },
              },
            ],
          },
        },
      ],
    });
    const run = await runCli(
      ["run", parentPath, "--headless", "--json", "--cwd", root],
      root,
      env
    );
    assert.strictEqual(run.code, 0, run.stderr);
    const result = JSON.parse(run.stdout) as CliJsonWithChildren & {
      workflowKey: string;
      runRef: string;
    };
    assert.strictEqual(result.subWorkflowRuns.length, 1, run.stdout);
    const [child] = result.subWorkflowRuns;
    assert.strictEqual(child.status, "completed");
    assert.strictEqual(child.attempt, 1);
    assert.strictEqual(child.subWorkflowRuns?.length, 1, run.stdout);
    const [grandchild] = child.subWorkflowRuns!;
    assert.strictEqual(grandchild.status, "completed");
    assert.strictEqual(grandchild.attempt, 1);
    assert.strictEqual(grandchild.subWorkflowRuns, undefined);
    // A direct child is its bare segment; the grandchild's selector carries
    // the child's attempt, so it is the path from the top-level run.
    assert.ok(child.child && !child.child.includes("/"), String(child.child));
    assert.ok(
      grandchild.child?.startsWith(`${child.child}#1/`),
      String(grandchild.child)
    );

    const stateRoot = path.join(stateHome, "projects", projectKey(root));
    const runDir = path.join(
      WorkflowPaths.runsRootForProjectState(stateRoot),
      result.workflowKey,
      result.runRef
    );
    const segments = grandchild
      .child!.split("/")
      .map((part) => part.split("#"));
    const attempts = [child.attempt, grandchild.attempt];
    let directory = runDir;
    segments.forEach(([segment, attempt], index) => {
      directory = path.join(
        directory,
        "children",
        segment,
        attempt ?? String(attempts[index])
      );
    });
    // An inline grandchild's state is its `run.json`; it writes no copy.
    await fs.access(
      path.join(directory, WorkflowPaths.CHILD_RUN_STATE_FILE_NAME)
    );

    // The same selector works as `--child`.
    const shown = await runCli(
      [
        "history",
        "show",
        "--workflow",
        result.workflowKey,
        "--run",
        result.runRef,
        "--child",
        grandchild.child!,
        "--json",
        "-d",
        root,
      ],
      root,
      env
    );
    assert.strictEqual(shown.code, 0, shown.stderr);

    const nestedTail = await writeWorkflow(root, "nested-tail.ctrlyoke.json", {
      steps: [
        {
          type: "workflow",
          workflow: {
            type: "workflow",
            workflow: { type: "script", script: markerScript("nested-tail") },
          },
        },
      ],
    });
    const appended = await runCli(
      [
        "append",
        nestedTail,
        "--workflow",
        result.workflowKey,
        "--run",
        result.runRef,
        "--child",
        child.child!,
        "--json",
        "-d",
        root,
      ],
      root,
      env
    );
    assert.strictEqual(appended.code, 0, appended.stdout + appended.stderr);
    const followups = JSON.parse(appended.stdout);
    assert.strictEqual(followups.subWorkflowRuns.length, 2);
    assert.strictEqual(followups.subWorkflowRuns[0].child, grandchild.child);
    const branch = followups.subWorkflowRuns[1];
    assert.ok(branch.child.startsWith(`${child.child}#1/`), branch.child);
    assert.ok(branch.subWorkflowRuns[0].child.startsWith(`${branch.child}#1/`));

    const leafTail = await writeWorkflow(root, "leaf-tail.ctrlyoke.json", {
      steps: [{ type: "script", script: markerScript("leaf-tail") }],
    });
    const leafAppend = await runCli(
      [
        "append",
        leafTail,
        "--workflow",
        result.workflowKey,
        "--run",
        result.runRef,
        "--child",
        grandchild.child!,
        "--json",
        "-d",
        root,
      ],
      root,
      env
    );
    assert.strictEqual(
      leafAppend.code,
      0,
      leafAppend.stdout + leafAppend.stderr
    );
    assert.strictEqual(
      JSON.parse(leafAppend.stdout).child,
      `${grandchild.child}#1`
    );
    // A descendant edit changes its ancestor's joined definition. Its next
    // append must reconcile the derived copy from that join (§5.5).
    const ancestorAppend = await runCli(
      [
        "append",
        leafTail,
        "--workflow",
        result.workflowKey,
        "--run",
        result.runRef,
        "--child",
        child.child!,
        "--json",
        "-d",
        root,
      ],
      root,
      env
    );
    assert.strictEqual(
      ancestorAppend.code,
      0,
      ancestorAppend.stdout + ancestorAppend.stderr
    );
  });

  test("reports a child's prompt headers and final-step pass label under its prefix", async function () {
    this.timeout(CLI_RUN_TIMEOUT_MS);
    const root = await makeRoot("ctrlyoke-cli-child-final-");
    const env = await fakeCopilotEnv(root);
    // D11: harness is not inherited, so the child names the fake harness.
    await writeWorkflow(root, "kid.ctrlyoke.json", {
      name: "Kid",
      harness: "copilot-cli",
      model: "gpt-5",
      steps: [{ name: "kid-prompt", prompt: "say hi" }],
      finalStep: {
        type: "script",
        name: "kid-final",
        script: markerScript("kid-final"),
      },
    });
    const parent = await writeWorkflow(root, "parent.ctrlyoke.json", {
      steps: [{ type: "workflow", workflow: "kid.ctrlyoke.json" }],
    });

    const run = await runCli(
      ["run", parent, "--headless", "--cwd", root],
      root,
      env
    );

    assert.strictEqual(run.code, 0, run.stderr);
    const lines = run.stdout.split(/\r?\n/);
    const header = lines.indexOf("│ Step 1/1 — [Kid] kid-prompt");
    assert.ok(header >= 0, run.stdout);
    assert.deepStrictEqual(lines.slice(header + 1, header + 3), [
      "│ Harness: copilot-cli",
      "│ Model: gpt-5",
    ]);
    assert.ok(lines.includes("│ [Kid] Final Step Pass 1"), run.stdout);
    assert.strictEqual(
      scriptHeaderBeforeMarker(run.stdout, "kid-final"),
      "│ [Script step] [Kid] kid-final"
    );
    assert.strictEqual(countMatches(run.stdout, /Final Step Pass/g), 1);
  });
});

interface CliJsonChildRun {
  stepId?: string;
  child?: string;
  attempt?: number;
  workflowKey?: string;
  runRef?: string;
  status: string | null;
  subWorkflowRuns?: CliJsonChildRun[];
}

interface CliJsonWithChildren {
  subWorkflowRuns: CliJsonChildRun[];
}

/** The root's output before child reporting was single-sourced. */
const ROOT_GOLDEN_OUTPUT = [
  "ctrlyoke CLI v<version>",
  "━".repeat(52),
  "",
  "Running: root.ctrlyoke.json",
  "Harness: copilot-cli (gpt-5)",
  "─".repeat(52),
  "",
  "─".repeat(52),
  "│ Step 1/2 — ask",
  "│ Harness: copilot-cli",
  "│ Model: gpt-5",
  "│ hello",
  "",
  "│ <cwd>> <command>",
  "",
  "",
  "Session (copilot-cli): fake-session | <t>s",
  "│ [Script step] first",
  "│ <cwd>> <command>",
  "",
  "│ Script step output:",
  "first-marker",
  "",
  "<t>s",
  ...passedVerdict(),
  "",
  "",
  "│ Final Step Pass 1",
  "│ [Script step] wrap",
  "│ <cwd>> <command>",
  "",
  "│ Script step output:",
  "wrap-marker",
  "",
  "<t>s",
  ...passedVerdict(),
  "",
  "",
  "━".repeat(52),
  "✓ Workflow completed successfully",
  "Run ID: <run>",
  "",
].join("\n");

/**
 * Spawns the compiled CLI, waits for `file` to appear, then sends SIGINT and
 * resolves with the exit code once the CLI has shut down.
 *
 * Skips the calling test on Windows, as `cli-interrupt.integration` does:
 * Node cannot deliver SIGINT to another process there. `child.kill("SIGINT")`
 * terminates the CLI outright, so it never stops its script step, and that
 * grandchild outlives the test holding its temp directory (and, through
 * inherited handles, the extension host's log files, which stalled `npm test`
 * cleanup). The shutdown sequence is covered by `SignalShutdown.test.ts`.
 */
async function runCliUntilFileThenInterrupt(
  context: Mocha.Context,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  file: string,
  whileRunning?: () => Promise<void>
): Promise<{ code: number | null; stderr: string }> {
  if (process.platform === "win32") context.skip();
  const cliPath = path.join(__dirname, "..", "..", "cli.js");
  const child = spawn("node", [cliPath, ...args], {
    cwd,
    env: { ...process.env, FORCE_COLOR: "0", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stdout.resume();
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  let exited = false;
  const closed = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", () => {
      exited = true;
    });
    child.once("close", resolve);
  });
  closed.catch(() => undefined);
  const deadline = Date.now() + 30_000;
  for (;;) {
    if (exited)
      throw new Error(`CLI exited before ${file} appeared: ${stderr}`);
    const present = await fs
      .access(file)
      .then(() => true)
      .catch(() => false);
    if (present) break;
    if (Date.now() > deadline) {
      child.kill("SIGKILL");
      throw new Error(`Timed out waiting for ${file}: ${stderr}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  try {
    await whileRunning?.();
  } finally {
    child.kill("SIGINT");
    await closed;
  }
  return { code: await closed, stderr };
}

/**
 * The one lineage under `stateHome`: a parent's children are published under
 * its run, so they add none.
 */
async function findOnlyLineageKey(stateHome: string): Promise<string> {
  const keys: string[] = [];
  const projects = path.join(stateHome, "projects");
  for (const project of await fs.readdir(projects)) {
    const runs = path.join(projects, project, ".runs");
    keys.push(...(await fs.readdir(runs).catch(() => [] as string[])));
  }
  assert.strictEqual(keys.length, 1, `lineages: ${keys.join(", ")}`);
  return keys[0];
}

function passedVerdict(): string[] {
  return [
    "│ ✔ Passed — Script step passed (exit code == 0) → continue",
    "│   Compare: exit code == 0",
    "│   Expected: 0",
    "│   Actual: 0",
    "│   Result: Passed",
    "│   Action: continue",
    "│   Exit code: 0",
    "│   Duration: <t>s",
    "│   Timed out: no",
  ];
}

/** Masks what varies between runs and hosts: timings, ids, paths, commands. */
function normalizeOutput(stdout: string, root: string): string {
  return stdout
    .replace(/\r\n/g, "\n")
    .replace(/^ctrlyoke CLI v\S+$/m, "ctrlyoke CLI v<version>")
    .replace(/^Run ID: \S+$/gm, "Run ID: <run>")
    .split("\n")
    .map((line) =>
      line.startsWith("│ ") && line.includes(path.basename(root) + ">")
        ? "│ <cwd>> <command>"
        : line
    )
    .join("\n")
    .replace(/\b\d+(?:\.\d+)?s\b/g, "<t>s");
}

/** The nearest script-step header above a marker's output line. */
function scriptHeaderBeforeMarker(stdout: string, marker: string): string {
  const lines = stdout.split(/\r?\n/);
  const markerLine = lines.indexOf(`${marker}-marker`);
  assert.ok(markerLine >= 0, `missing ${marker}-marker in:\n${stdout}`);
  for (let index = markerLine; index >= 0; index -= 1) {
    if (lines[index].startsWith("│ [Script step] ")) return lines[index];
  }
  assert.fail(`no script header above ${marker}-marker`);
}

function countMatches(text: string, pattern: RegExp): number {
  return text.match(pattern)?.length ?? 0;
}

/** Prints `<label>=<value of {{name}}>`, substituted by the run. */
function varScript(label: string): string {
  return `node -e "console.log('VAR:${label}={{name}}')"`;
}

function varLines(stdout: string): string[] {
  return stdout
    .split(/\r?\n/)
    .filter((line) => line.startsWith("VAR:"))
    .map((line) => line.slice("VAR:".length));
}

/** Writes `ran` to `marker`, so a test can prove the script executed. */
function writeMarkerScript(marker: string): string {
  return `node -e "require('fs').writeFileSync(process.argv[1], 'ran')" ${JSON.stringify(marker)}`;
}

function markerScript(marker: string): string {
  return `node -e "console.log('${marker}-marker')"`;
}

async function makeRoot(prefix: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  temporaryRoots.push(root);
  return root;
}

/** A `copilot` on PATH that answers one turn without a real harness. */
async function fakeCopilotEnv(root: string): Promise<NodeJS.ProcessEnv> {
  const bin = path.join(root, "bin");
  await fs.mkdir(bin, { recursive: true });
  const result = '{"type":"result","sessionId":"fake-session","content":"ok"}';
  if (process.platform === "win32") {
    await fs.writeFile(
      path.join(bin, "copilot.cmd"),
      `@echo off\r\nif /i "%~1"=="--version" (echo fake version&exit /b 0)\r\necho ${result}\r\nexit /b 0\r\n`,
      "utf8"
    );
  } else {
    const script = path.join(bin, "copilot");
    await fs.writeFile(
      script,
      `#!/bin/sh\ncase "$1" in --version) echo 'fake version';; *) echo '${result}';; esac\nexit 0\n`,
      "utf8"
    );
    await fs.chmod(script, 0o755);
  }
  return {
    CTRLYOKE_HOME: path.join(root, "state"),
    // ctrlyoke installs its statusline into Copilot's settings on the first
    // Copilot run. Without a fake home it wrote the developer's real ~/.copilot.
    ...fakeUserHomeEnv(path.join(root, "home")),
    PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
  };
}

async function writeWorkflow(
  root: string,
  filename: string,
  workflow: Record<string, unknown>
): Promise<string> {
  const file = path.join(root, filename);
  await fs.writeFile(file, JSON.stringify(workflow), "utf8");
  return file;
}
