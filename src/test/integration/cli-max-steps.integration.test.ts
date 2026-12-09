import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, teardown, test } from "mocha";
import { runCli } from "./helpers/cliProcess";

const temporaryRoots: string[] = [];

async function findRunFile(
  directory: string,
  runRef: string
): Promise<string | undefined> {
  const entries = await fs
    .readdir(directory, { withFileTypes: true })
    .catch(() => []);
  for (const entry of entries) {
    const child = path.join(directory, entry.name);
    if (!entry.isDirectory()) continue;
    if (entry.name === runRef) {
      const candidate = path.join(child, "workflow.ctrlyoke.json");
      if (
        await fs.stat(candidate).then(
          () => true,
          () => false
        )
      )
        return candidate;
    }
    const nested = await findRunFile(child, runRef);
    if (nested) return nested;
  }
  return undefined;
}

suite("CLI maxSteps append enforcement", () => {
  teardown(async () => {
    for (const root of temporaryRoots.splice(0)) {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("rejects CLI append at the workflow maxSteps cap", async function () {
    this.timeout(60_000);
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-cli-cap-"));
    temporaryRoots.push(root);
    const stateHome = path.join(root, "state");
    const workflowPath = path.join(root, "workflow.ctrlyoke.json");
    const env = { CTRLYOKE_HOME: stateHome };
    await fs.writeFile(
      workflowPath,
      JSON.stringify({
        maxSteps: 1,
        steps: [
          {
            type: "script",
            name: "noop",
            script: 'node -e "process.exit(0)"',
          },
        ],
      }),
      "utf8"
    );

    const initialRun = await runCli(
      ["run", workflowPath, "--headless", "--json", "--cwd", root],
      root,
      env
    );
    assert.strictEqual(initialRun.code, 0, initialRun.stderr);
    const run = JSON.parse(initialRun.stdout) as {
      workflowKey: string;
      runRef: string;
    };

    const append = await runCli(
      [
        "append",
        "--workflow",
        run.workflowKey,
        "--run",
        run.runRef,
        "--prompt",
        "over cap",
        "--headless",
        "--json",
        "--cwd",
        root,
      ],
      root,
      env
    );

    assert.strictEqual(append.code, 2);
    assert.match(
      JSON.parse(append.stdout).error.message,
      /Step limit reached: this run has 1\/1 steps \(workflow maxSteps: 1\)/
    );
  });

  test("preserves parallel groups when appending a workflow file", async function () {
    this.timeout(60_000);
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-cli-parallel-append-")
    );
    temporaryRoots.push(root);
    const stateHome = path.join(root, "state");
    const env = { CTRLYOKE_HOME: stateHome };
    const workflowPath = path.join(root, "workflow.ctrlyoke.json");
    await fs.writeFile(
      workflowPath,
      JSON.stringify({
        steps: [{ type: "script", script: 'node -e "process.exit(0)"' }],
      }),
      "utf8"
    );
    const initial = await runCli(
      ["run", workflowPath, "--headless", "--json", "--cwd", root],
      root,
      env
    );
    assert.strictEqual(initial.code, 0, initial.stderr);
    const run = JSON.parse(initial.stdout) as {
      workflowKey: string;
      runRef: string;
    };
    const appendPath = path.join(root, "append.ctrlyoke.yaml");
    await fs.writeFile(
      appendPath,
      [
        "steps:",
        "  - parallel:",
        "      - type: script",
        '        script: "node -e \\\"process.exit(0)\\\""',
        "      - type: script",
        '        script: "node -e \\\"process.exit(0)\\\""',
      ].join("\n"),
      "utf8"
    );
    const appended = await runCli(
      [
        "append",
        appendPath,
        "--workflow",
        run.workflowKey,
        "--run",
        run.runRef,
        "--headless",
        "--json",
        "--cwd",
        root,
      ],
      root,
      env
    );
    assert.strictEqual(appended.code, 0, appended.stderr);
    const runFile = await findRunFile(stateHome, run.runRef);
    assert.ok(runFile, `run file not found for ${run.runRef}`);
    const saved = JSON.parse(await fs.readFile(runFile, "utf8")) as {
      parallelGroups: Array<{
        id: string;
        startIndex: number;
        endIndex: number;
      }>;
    };
    const appendedGroup = saved.parallelGroups.find(
      (group) => group.startIndex === 1 && group.endIndex === 2
    );
    assert.ok(appendedGroup, "both appended members must share one group id");
    assert.ok(appendedGroup.id);
  });
});
