import * as assert from "assert";
import { promises as fs } from "fs";
import * as os from "os";
import * as path from "path";
import { suite, setup, teardown, test } from "mocha";
import { runCli, type CliRunResult } from "./helpers/cliProcess";
import { fakeUserHomeEnv } from "../helpers/fakeUserHome";
import { projectKey } from "../../utils/ProjectStatePaths";
import * as WorkflowPaths from "../../utils/WorkflowPaths";

const CLI_RUN_TIMEOUT_MS = 90_000;
const NOT_APPROVED = /external file roots that have not been approved yet/;

suite("CLI folder approval for recorded runs and sub-workflows", () => {
  let base: string;
  let workspace: string;
  let outside: string;
  let env: NodeJS.ProcessEnv;

  setup(async () => {
    base = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-folder-approval-"))
    );
    workspace = path.join(base, "workspace");
    outside = path.join(base, "outside");
    const home = path.join(base, "home");
    for (const dir of [workspace, outside, home]) await fs.mkdir(dir);
    env = {
      ...fakeUserHomeEnv(home),
      CTRLYOKE_HOME: path.join(base, "state"),
    };
  });

  teardown(async () => {
    await fs.rm(base, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  });

  const cli = (...args: string[]): Promise<CliRunResult> =>
    runCli([...args, "-d", workspace], workspace, env);

  async function writeWorkflow(name: string, value: object): Promise<string> {
    const file = path.join(workspace, name);
    await fs.writeFile(file, JSON.stringify(value), "utf8");
    return file;
  }

  async function forgetApprovals(): Promise<void> {
    await fs.rm(
      path.join(base, "home", ".ctrlyoke", "external-roots-trust.json")
    );
  }

  async function onlyLineage(): Promise<{ key: string; dir: string }> {
    const runs = WorkflowPaths.runsRootForProjectState(
      path.join(base, "state", "projects", projectKey(workspace))
    );
    const [key, ...others] = await fs.readdir(runs);
    assert.deepStrictEqual(others, []);
    return { key, dir: path.join(runs, key) };
  }

  const runRefsIn = async (dir: string): Promise<string[]> =>
    (await fs.readdir(dir)).filter((name) => name.startsWith("run-"));

  test("rerun, continue, and append stop before changing anything until the folder is decided", async function () {
    this.timeout(CLI_RUN_TIMEOUT_MS);
    const file = await writeWorkflow("main.ctrlyoke.json", {
      trustedExternalRoots: [outside],
      steps: [{ type: "script", script: 'node -e "process.exit(1)"' }],
    });
    const trust = () => cli("trust-workflow-external-roots", file, "--yes");
    assert.strictEqual((await trust()).code, 0);
    assert.strictEqual((await cli("run", file, "--headless")).code, 1);

    const { key, dir } = await onlyLineage();
    const [runRef] = await runRefsIn(dir);
    const runFile = path.join(dir, runRef, WorkflowPaths.WORKING_FILE_NAME);
    const before = await fs.readFile(runFile, "utf8");
    await forgetApprovals();

    const target = ["--workflow", key, "--run", runRef];
    const commands = [
      ["rerun", "--workflow", key],
      ["continue", ...target],
      ["append", ...target, "--prompt", "more"],
    ];
    for (const command of commands) {
      const refused = await cli(...command, "--headless", "--json");
      assert.strictEqual(refused.code, 2, refused.stdout + refused.stderr);
      assert.match(refused.stderr, NOT_APPROVED);
      assert.ok(refused.stderr.includes(outside), refused.stderr);
      assert.ok(
        JSON.parse(refused.stdout).error.message.includes(
          `trust-workflow-external-roots ${file}`
        ),
        refused.stdout
      );
    }
    assert.deepStrictEqual(await runRefsIn(dir), [runRef]);
    assert.strictEqual(await fs.readFile(runFile, "utf8"), before);

    assert.strictEqual((await trust()).code, 0);
    const rerun = await cli("rerun", "--workflow", key, "--headless");
    assert.strictEqual(rerun.code, 1, rerun.stdout + rerun.stderr);
    assert.doesNotMatch(rerun.stderr, NOT_APPROVED);
    assert.strictEqual((await runRefsIn(dir)).length, 2);
  });

  test("a sub-workflow file's undecided folder is a warning, and its approval removes it", async function () {
    this.timeout(CLI_RUN_TIMEOUT_MS);
    const child = await writeWorkflow("child.ctrlyoke.json", {
      trustedExternalRoots: [outside],
      steps: [{ type: "script", script: 'node -e "process.exit(0)"' }],
    });
    const parent = await writeWorkflow("parent.ctrlyoke.json", {
      steps: [{ type: "workflow", workflow: "child.ctrlyoke.json" }],
    });
    const warning = /This sub-workflow runs without folders it lists/;

    const warned = await cli("run", parent, "--headless");
    assert.strictEqual(warned.code, 0, warned.stdout + warned.stderr);
    assert.match(warned.stdout, warning);
    assert.ok(warned.stdout.includes(outside), warned.stdout);

    const trusted = await cli("trust-workflow-external-roots", child, "--yes");
    assert.strictEqual(trusted.code, 0, trusted.stderr);
    const quiet = await cli("run", parent, "--headless");
    assert.strictEqual(quiet.code, 0, quiet.stdout + quiet.stderr);
    assert.doesNotMatch(quiet.stdout, warning);
  });
});
