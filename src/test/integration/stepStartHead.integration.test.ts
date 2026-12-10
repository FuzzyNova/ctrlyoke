import { suite, test, setup, teardown } from "mocha";
import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import {
  CTRLYOKE_ENV_VARS,
  EXECUTION_MODES,
} from "../../types/DashboardConstants";
import { execGit, setGitTimeoutOverridesForTests } from "../../utils/GitUtils";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import {
  createExecutionHarness,
  type ExecutionHarness,
} from "./helpers/executionHarness";

/**
 * `CTRLYOKE_STEP_START_HEAD`: the commit HEAD pointed at when a step started.
 * It is recorded once in the step's `_runtime.stepStartHead`, and every script
 * ctrlyoke runs for the step (pre-condition, end condition, script step)
 * receives it. The scripts here append what they saw to `heads.log`.
 */

const LOG_FILE = "heads.log";
const UNSET = "<unset>";
const ENV_NAME = CTRLYOKE_ENV_VARS.STEP_START_HEAD;
const GATE_TIMEOUT_SEC = 30;

const RECORD_SCRIPT = `require('fs').appendFileSync(
  require('path').join(__dirname, '${LOG_FILE}'),
  process.argv[2] + '=' + (process.env.${ENV_NAME} || '${UNSET}') + '\\n'
);
`;

/** First run moves HEAD and fails; later runs record and pass. */
const COMMIT_THEN_PASS_SCRIPT = `const fs = require('fs');
const path = require('path');
const flag = path.join(__dirname, 'committed.flag');
if (!fs.existsSync(flag)) {
  fs.writeFileSync(flag, '1');
  require('child_process').execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '--allow-empty', '-m', 'moved'], { cwd: __dirname });
  fs.appendFileSync(path.join(__dirname, '${LOG_FILE}'), 'end-first=' + (process.env.${ENV_NAME} || '${UNSET}') + '\\n');
  process.exit(1);
}
fs.appendFileSync(path.join(__dirname, '${LOG_FILE}'), 'end-retry=' + (process.env.${ENV_NAME} || '${UNSET}') + '\\n');
`;

/**
 * Worktree `setup` command: commits in its working directory (the new
 * worktree) and writes the HEAD it produced, so the test knows what the
 * step's baseline must be.
 */
const SETUP_HEAD_FILE = "setup-head.txt";
const WORKTREE_SETUP_SCRIPT = `const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const git = (args) => execFileSync('git', args, { cwd: process.cwd(), encoding: 'utf8' }).trim();
git(['-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '--allow-empty', '-q', '-m', 'setup commit']);
fs.writeFileSync(path.join(__dirname, '${SETUP_HEAD_FILE}'), git(['rev-parse', 'HEAD']));
`;

suite("CTRLYOKE_STEP_START_HEAD", function () {
  this.timeout(60_000);

  let workspace: string;
  let harness: ExecutionHarness | undefined;

  setup(async () => {
    workspace = makeTempDir("ctrlyoke-start-head-");
    await fs.writeFile(path.join(workspace, "record.js"), RECORD_SCRIPT);
    await fs.writeFile(
      path.join(workspace, "commit-then-pass.js"),
      COMMIT_THEN_PASS_SCRIPT
    );
  });

  teardown(async () => {
    await harness?.dispose();
    harness = undefined;
    removeTempDir(workspace);
    // Managed worktrees are created beside the workspace, not inside it.
    removeTempDir(`${workspace}.worktrees`);
  });

  async function initRepository(withCommit: boolean): Promise<string | null> {
    await execGit(["init", "-q"], { cwd: workspace });
    if (!withCommit) return null;
    await execGit(
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.test",
        "commit",
        "--allow-empty",
        "-q",
        "-m",
        "initial",
      ],
      { cwd: workspace }
    );
    return head();
  }

  async function head(): Promise<string> {
    const { stdout } = await execGit(["rev-parse", "HEAD"], {
      cwd: workspace,
    });
    return stdout.trim();
  }

  async function runWorkflow(
    definition: Record<string, unknown>
  ): Promise<ExecutionHarness> {
    const filePath = path.join(workspace, "wf.ctrlyoke.json");
    await fs.writeFile(filePath, JSON.stringify(definition, null, 2));
    const created = createExecutionHarness(workspace);
    harness = created;
    await created.instance.loadPromptFile(filePath);
    await created.instance.executeLoadedPromptFile();
    return created;
  }

  async function readLog(): Promise<string[]> {
    return (await fs.readFile(path.join(workspace, LOG_FILE), "utf8"))
      .trim()
      .split("\n");
  }

  async function readRecordedHead(
    created: ExecutionHarness
  ): Promise<string | undefined> {
    const runFile = created.instance.promptQueue.getState().workingFilePath;
    assert.ok(runFile, "the run must have a working file");
    const parsed = JSON.parse(await fs.readFile(runFile, "utf8"));
    return parsed.steps[0]._runtime?.stepStartHead;
  }

  test("a pre-condition and an end condition receive the starting commit, which is saved in _runtime", async () => {
    const start = await initRepository(true);
    const created = await runWorkflow({
      preCondition: { script: "record.js pre", onPass: "continue" },
      steps: [{ prompt: "step 1", endCondition: { script: "record.js end" } }],
    });

    assert.deepStrictEqual(await readLog(), [`pre=${start}`, `end=${start}`]);
    assert.strictEqual(await readRecordedHead(created), start);
  });

  test("a script step receives the starting commit", async () => {
    const start = await initRepository(true);
    const created = await runWorkflow({
      steps: [
        {
          type: "script",
          script: "record.js script",
          executionMode: EXECUTION_MODES.HEADLESS,
        },
      ],
    });

    assert.deepStrictEqual(await readLog(), [`script=${start}`]);
    assert.strictEqual(await readRecordedHead(created), start);
  });

  test("an end-condition retry keeps the first baseline after HEAD has moved", async () => {
    const start = await initRepository(true);
    const created = await runWorkflow({
      steps: [
        {
          prompt: "step 1",
          endCondition: {
            script: "commit-then-pass.js",
            onFail: "retry",
            maxRetries: 1,
            timeoutSec: GATE_TIMEOUT_SEC,
          },
        },
      ],
    });

    assert.notStrictEqual(await head(), start, "the script moved HEAD");
    assert.deepStrictEqual(await readLog(), [
      `end-first=${start}`,
      `end-retry=${start}`,
    ]);
    assert.strictEqual(await readRecordedHead(created), start);
  });

  async function commitEmpty(message: string): Promise<string> {
    await execGit(
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.test",
        "commit",
        "--allow-empty",
        "-q",
        "-m",
        message,
      ],
      { cwd: workspace }
    );
    return head();
  }

  test("Stop then Continue keeps the baseline after HEAD moved and the gate failed the run", async () => {
    // A user Stop marks the step cancelled and Continue moves past it, so the
    // step that Continue re-runs is one the run failed on: here an end
    // condition that moves HEAD and fails with onFail: stopWorkflow.
    const start = await initRepository(true);
    const created = await runWorkflow({
      steps: [
        {
          prompt: "step 1",
          endCondition: {
            script: "commit-then-pass.js",
            onFail: "stopWorkflow",
            timeoutSec: GATE_TIMEOUT_SEC,
          },
        },
      ],
    });

    const stopped = created.instance.promptQueue.getState();
    assert.strictEqual(stopped.status, "error");
    assert.notStrictEqual(await head(), start, "the script moved HEAD");
    assert.strictEqual(await readRecordedHead(created), start);

    await created.instance.executeContinuationAtRun(
      stopped.workflowKey!,
      stopped.runRef!,
      stopped.definitionRevision
    );

    const finished = created.instance.promptQueue.getState();
    assert.deepStrictEqual(
      await readLog(),
      [`end-first=${start}`, `end-retry=${start}`],
      JSON.stringify(finished.results)
    );
    assert.strictEqual(await readRecordedHead(created), start);
  });

  test("each finalStep pass records its own starting commit", async () => {
    const first = await initRepository(true);
    const filePath = path.join(workspace, "wf.ctrlyoke.json");
    await fs.writeFile(
      filePath,
      JSON.stringify({
        steps: [{ prompt: "first" }],
        finalStep: {
          prompt: "final",
          mcpServers: ["ctrlyoke"],
          preCondition: { script: "record.js pre", onPass: "continue" },
          endCondition: { script: "record.js end" },
        },
      })
    );
    const created = createExecutionHarness(workspace);
    harness = created;
    let finalRuns = 0;
    let second = "";
    created.integration.onSend = async (prompt) => {
      if (prompt.prompt === "final" && ++finalRuns === 1) {
        // Between the passes: the step this pass queues commits.
        await created.instance.promptQueue.appendSteps(
          [{ prompt: "queued" }],
          "test"
        );
      } else if (prompt.prompt === "queued") {
        second = await commitEmpty("between passes");
      }
      return { success: true, responseText: "ok" };
    };
    await created.instance.loadPromptFile(filePath);
    await created.instance.executeLoadedPromptFile();

    assert.strictEqual(
      finalRuns,
      2,
      JSON.stringify(created.instance.promptQueue.getState().results)
    );
    assert.notStrictEqual(second, first);
    assert.deepStrictEqual(await readLog(), [
      `pre=${first}`,
      `end=${first}`,
      `pre=${second}`,
      `end=${second}`,
    ]);
  });

  test("a managed worktree step records the worktree's HEAD after setup, not the main checkout's", async () => {
    const mainHead = await initRepository(true);
    await fs.writeFile(
      path.join(workspace, "worktree-setup.js"),
      WORKTREE_SETUP_SCRIPT
    );
    const setupScript = path
      .join(workspace, "worktree-setup.js")
      .replace(/\\/g, "/");
    // The step runs in the worktree, which does not hold the untracked helper;
    // the absolute path keeps heads.log in the main workspace.
    const recordScript = path.join(workspace, "record.js").replace(/\\/g, "/");
    const restoreTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 120_000,
      mutationTimeoutMs: 120_000,
    });
    try {
      const created = await runWorkflow({
        worktree: { mode: "managed", setup: `node "${setupScript}"` },
        steps: [
          {
            prompt: "step 1",
            preCondition: {
              script: `node "${recordScript}" pre`,
              onPass: "continue",
            },
            endCondition: { script: `node "${recordScript}" end` },
          },
        ],
      });

      const state = created.instance.promptQueue.getState();
      assert.strictEqual(
        state.status,
        "completed",
        JSON.stringify(state.results)
      );
      const worktreeHead = (
        await fs.readFile(path.join(workspace, SETUP_HEAD_FILE), "utf8")
      ).trim();
      assert.notStrictEqual(
        worktreeHead,
        mainHead,
        "setup must move the worktree's HEAD away from the main checkout's"
      );
      assert.strictEqual(await head(), mainHead, "main checkout is untouched");
      assert.deepStrictEqual(await readLog(), [
        `pre=${worktreeHead}`,
        `end=${worktreeHead}`,
      ]);
      assert.strictEqual(await readRecordedHead(created), worktreeHead);
    } finally {
      restoreTimeouts();
    }
  });

  test("is unset outside a git repository", async () => {
    const created = await runWorkflow({
      preCondition: { script: "record.js pre", onPass: "continue" },
      steps: [{ prompt: "step 1" }],
    });

    assert.deepStrictEqual(await readLog(), [`pre=${UNSET}`]);
    assert.strictEqual(await readRecordedHead(created), undefined);
  });

  test("is unset in a repository with no commits", async () => {
    await initRepository(false);
    const created = await runWorkflow({
      preCondition: { script: "record.js pre", onPass: "continue" },
      steps: [{ prompt: "step 1" }],
    });

    assert.deepStrictEqual(await readLog(), [`pre=${UNSET}`]);
    assert.strictEqual(await readRecordedHead(created), undefined);
  });
});
