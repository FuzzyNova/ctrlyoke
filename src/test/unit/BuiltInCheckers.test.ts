import * as assert from "assert";
import {
  EndConditionEvaluator,
  type EvaluationResult,
} from "../../core/EndConditionEvaluator";
import {
  BUILT_IN_CONDITION_CHECKERS,
  CTRLYOKE_SCRIPT_SCHEME,
  describeCheckerProblem,
  parseCheckerReference,
  type ConditionChecker,
  type ConditionCheckerContext,
} from "../../core/conditions/BuiltInCheckers";
import {
  ScriptProcessRunner,
  type ScriptProcessResult,
  type ScriptProcessRunnerOptions,
} from "../../core/orchestration/ScriptProcessRunner";
import type { PlatformAdapter } from "../../platform/PlatformAdapter";
import { INTERACTIVE_TERMINAL_MODES } from "../../types/DashboardConstants";
import {
  BUILT_IN_CHECKER_DESCRIPTIONS,
  builtInCheckerDescription,
} from "../../types/BuiltInConditionCheckers";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

/** Counts spawns; a `ctrlyoke:` check must never reach it. */
class CountingScriptProcessRunner extends ScriptProcessRunner {
  runs = 0;
  async run(
    _options: ScriptProcessRunnerOptions
  ): Promise<ScriptProcessResult> {
    this.runs++;
    return { success: true, result: "", stdout: "", stderr: "", exitCode: 0 };
  }
}

suite("Built-in checkers (ctrlyoke: scripts)", () => {
  let workspaceRoot: string;
  let seen: ConditionCheckerContext | undefined;
  let runner: CountingScriptProcessRunner;
  let evaluator: EndConditionEvaluator;

  const echo: ConditionChecker = async (context) => {
    seen = context;
    return {
      stdout: `head=${context.startHead ?? "none"} who=${context.params.WHO ?? ""}\n`,
      stderr: "diagnostic",
      exitCode: 3,
    };
  };
  const slow: ConditionChecker = (context) =>
    new Promise((_resolve, reject) =>
      context.signal.addEventListener("abort", () =>
        reject(new Error("aborted"))
      )
    );
  const broken: ConditionChecker = async () => {
    throw new Error("boom");
  };

  setup(() => {
    seen = undefined;
    workspaceRoot = makeTempDir("ctrlyoke-checkers-");
    const platform: PlatformAdapter = {
      interactiveTerminal: INTERACTIVE_TERMINAL_MODES.EMBEDDED_PTY,
      getWorkspaceRoot: () => workspaceRoot,
      getWorkspaceRoots: () => [workspaceRoot],
      getNamedWorkspaceRoots: () => [],
      getExtensionPath: () => "",
    };
    runner = new CountingScriptProcessRunner(workspaceRoot);
    evaluator = new EndConditionEvaluator(platform, undefined, {
      echo,
      slow,
      broken,
    });
  });

  teardown(() => {
    runner.dispose();
    evaluator.dispose();
    removeTempDir(workspaceRoot);
  });

  const evaluate = (
    condition: Parameters<EndConditionEvaluator["evaluateCondition"]>[0],
    extra: { onOutput?: (chunk: string) => void; head?: string } = {}
  ): Promise<EvaluationResult> =>
    evaluator.evaluateCondition(
      condition,
      workspaceRoot,
      { topic: "x" },
      extra.onOutput,
      [],
      runner,
      undefined,
      extra.head
    );

  suite("reference parsing", () => {
    test("accepts only the whole trimmed string as a name", () => {
      assert.strictEqual(
        parseCheckerReference("ctrlyoke:made-commits"),
        "made-commits"
      );
      assert.strictEqual(parseCheckerReference("  ctrlyoke:echo \n"), "echo");
      assert.strictEqual(parseCheckerReference("ctrlyoke:echo arg"), undefined);
      assert.strictEqual(
        parseCheckerReference("ctrlyoke:echo\nrm -rf x"),
        undefined
      );
      assert.strictEqual(
        parseCheckerReference("node ctrlyoke:echo"),
        undefined
      );
      assert.strictEqual(parseCheckerReference("ctrlyoke:"), undefined);
    });

    test("describes a problem only for ctrlyoke: references that cannot run", () => {
      assert.strictEqual(describeCheckerProblem("npm test"), undefined);
      assert.strictEqual(
        describeCheckerProblem("ctrlyoke:echo", { echo }),
        undefined
      );
      assert.match(
        describeCheckerProblem("ctrlyoke:nope", { echo }) ?? "",
        /unknown built-in check 'ctrlyoke:nope'.*ctrlyoke:echo/
      );
      assert.match(describeCheckerProblem("ctrlyoke:a b") ?? "", /not a valid/);
    });

    test("describes exactly the checks it ships", () => {
      assert.deepStrictEqual(
        Object.keys(BUILT_IN_CHECKER_DESCRIPTIONS),
        Object.keys(BUILT_IN_CONDITION_CHECKERS)
      );
      assert.match(
        builtInCheckerDescription(" ctrlyoke:made-commits\n") ?? "",
        /HEAD has moved/
      );
      assert.strictEqual(builtInCheckerDescription("ctrlyoke:nope"), undefined);
      assert.strictEqual(builtInCheckerDescription("npm test"), undefined);
    });

    test("ships the git checkers", () => {
      assert.deepStrictEqual(Object.keys(BUILT_IN_CONDITION_CHECKERS), [
        "made-commits",
        "clean-tree",
        "no-git-operation",
        "no-conflict-markers",
      ]);
      assert.strictEqual(CTRLYOKE_SCRIPT_SCHEME, "ctrlyoke:");
    });
  });

  suite("evaluation", () => {
    test("runs in-process without spawning and feeds the operators", async () => {
      const chunks: string[] = [];
      const result = await evaluate(
        {
          script: "ctrlyoke:echo",
          env: { WHO: "world" },
          compareSource: "stdout",
          operator: "eq",
          expected: "head=abc123 who=world",
        },
        { head: "abc123", onOutput: (chunk) => chunks.push(chunk) }
      );
      assert.strictEqual(result.passed, true, result.stdout);
      assert.strictEqual(runner.runs, 0);
      assert.strictEqual(result.stdout, "head=abc123 who=world");
      assert.strictEqual(result.stderr, "diagnostic");
      assert.strictEqual(result.exitCode, 3);
      assert.deepStrictEqual(chunks, ["head=abc123 who=world"]);
    });

    test("compares stderr and exit code as a script would", async () => {
      const stderr = await evaluate({
        script: "ctrlyoke:echo",
        compareSource: "stderr",
        operator: "contains",
        expected: "diag",
      });
      assert.strictEqual(stderr.passed, true);
      const exit = await evaluate({
        script: "ctrlyoke:echo",
        compareSource: "exitCode",
        operator: "eq",
        expected: "3",
      });
      assert.strictEqual(exit.passed, true);
      const noExpected = await evaluate({ script: "ctrlyoke:echo" });
      assert.strictEqual(
        noExpected.passed,
        false,
        "exit 3 fails without expected"
      );
    });

    test("hands the checker its cwd, params, env, and start commit", async () => {
      await evaluate(
        { script: "ctrlyoke:echo", env: { WHO: "me" } },
        { head: "def456" }
      );
      assert.ok(seen);
      assert.strictEqual(seen.cwd, workspaceRoot);
      assert.strictEqual(seen.startHead, "def456");
      assert.deepStrictEqual({ ...seen.params }, { WHO: "me" });
      assert.strictEqual(seen.env.WHO, "me");
      assert.strictEqual(seen.env.CTRLYOKE_VAR_TOPIC, "x");
      assert.strictEqual(seen.env.CTRLYOKE_STEP_START_HEAD, "def456");
      await evaluate({ script: "ctrlyoke:echo" });
      assert.strictEqual(seen.startHead, undefined);
    });

    test("an unknown name is an internal error when it runs", async () => {
      const result = await evaluate({ script: "ctrlyoke:nope" });
      assert.strictEqual(result.errored, true);
      assert.strictEqual(result.passed, false);
      assert.match(
        result.error ?? "",
        /unknown built-in check 'ctrlyoke:nope'/
      );
      assert.strictEqual(runner.runs, 0);
    });

    test("a checker that throws is an internal error", async () => {
      const result = await evaluate({ script: "ctrlyoke:broken" });
      assert.strictEqual(result.errored, true);
      assert.match(result.error ?? "", /failed: boom/);
    });

    test("a checker that outlives the timeout errors and is aborted", async () => {
      const result = await evaluate({
        script: "ctrlyoke:slow",
        timeoutSec: 0.05,
      });
      assert.strictEqual(result.errored, true);
      assert.strictEqual(result.timeout, true);
      assert.strictEqual(seen, undefined);
    });

    test("a script without the prefix still goes to the process runner", async () => {
      const result = await evaluate({ script: "echo hi" });
      assert.strictEqual(runner.runs, 1);
      assert.strictEqual(result.passed, true);
    });
  });
});
