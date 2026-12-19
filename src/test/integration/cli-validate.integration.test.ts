import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, teardown, test } from "mocha";
import { runCli } from "./helpers/cliProcess";
import { fakeUserHomeEnv } from "../helpers/fakeUserHome";
import {
  DEEPSEEK_V4_PRO,
  writeReasoningEffortCapabilitiesFixture,
} from "../helpers/reasoningEffortCapabilitiesFixture";
import { COMPATIBILITY_DIAGNOSTIC_CODES } from "../../types/CompatibilityTypes";
import { HARNESS_IDS } from "../../types/DashboardConstants";

const temporaryRoots: string[] = [];

suite("ctrlyoke validate compatibility command", () => {
  teardown(async () => {
    for (const root of temporaryRoots.splice(0)) {
      // A CLI child killed by a timeout can still hold the directory on
      // Windows; residual cleanup must never fail an otherwise green run.
      await fs
        .rm(root, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 200,
        })
        .catch(() => {});
    }
  });

  test("preserves parse-only output and emits clean JSON when requested", async function () {
    // Above the suite default: the first test in this file pays the cold start
    // of two spawned CLI processes, which timed out under a full npm test load.
    this.timeout(60000);
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-validate-"));
    temporaryRoots.push(root);
    const workflow = path.join(root, "workflow.ctrlyoke.yaml");
    await fs.writeFile(workflow, "prompt: Validate this file\n", "utf8");

    const human = await runCli(["validate", workflow], root);
    assert.strictEqual(human.code, 0, human.stderr);
    assert.match(human.stdout, /workflow\.ctrlyoke\.yaml is valid/u);
    await assert.rejects(fs.stat(path.join(root, ".ctrlyoke")), {
      code: "ENOENT",
    });

    const json = await runCli(["validate", workflow, "--json"], root);
    assert.strictEqual(json.code, 0, json.stderr);
    assert.strictEqual(json.stderr, "");
    assert.strictEqual(json.stdout.trim().split(/\r?\n/u).length, 1);
    const result = JSON.parse(json.stdout) as {
      schemaVersion: number;
      parsed: boolean;
      target: unknown;
    };
    assert.strictEqual(result.schemaVersion, 1);
    assert.strictEqual(result.parsed, true);
    assert.strictEqual(result.target, null);
  });

  test("counts script steps, parallel members and finalStep in the summary", async function () {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-validate-count-")
    );
    temporaryRoots.push(root);
    const workflow = path.join(root, "count.ctrlyoke.yaml");
    await fs.writeFile(
      workflow,
      [
        "steps:",
        "  - type: script",
        "    script: echo script",
        "  - parallel:",
        "      - prompt: first",
        "      - prompt: second",
        "finalStep:",
        "  prompt: done",
      ].join("\n"),
      "utf8"
    );

    const result = await runCli(["validate", workflow], root);
    assert.strictEqual(result.code, 0, result.stderr);
    assert.match(result.stdout, /4 step\(s\)/u);
  });

  test("uses workspace queue.maxSteps when reporting validation warnings", async function () {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-validate-max-steps-")
    );
    temporaryRoots.push(root);
    await fs.mkdir(path.join(root, ".ctrlyoke"));
    await fs.writeFile(
      path.join(root, ".ctrlyoke", "settings.json"),
      JSON.stringify({ queue: { maxSteps: 1 } }),
      "utf8"
    );
    const workflow = path.join(root, "limited.ctrlyoke.yaml");
    await fs.writeFile(
      workflow,
      "steps:\n  - prompt: first\n  - prompt: second\n",
      "utf8"
    );

    const result = await runCli(["validate", workflow, "--json"], root);
    assert.strictEqual(result.code, 0, result.stderr);
    const parsed = JSON.parse(result.stdout) as {
      warnings: Array<{ code: string }>;
    };
    assert.ok(
      parsed.warnings.some((warning) => warning.code === "step-limit-exceeded")
    );
  });

  test("workflow file arguments stay relative to process cwd when --cwd differs", async function () {
    this.timeout(60000);
    const processRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-cli-file-cwd-")
    );
    temporaryRoots.push(processRoot);
    const workspaceRoot = path.join(processRoot, "workspace");
    await fs.mkdir(workspaceRoot);
    await fs.writeFile(
      path.join(processRoot, "workflow.ctrlyoke.yaml"),
      "prompt: Check this workflow\n",
      "utf8"
    );

    const checks = await runCli(
      ["secret", "check", "workflow.ctrlyoke.yaml", "--cwd", workspaceRoot],
      processRoot
    );
    assert.strictEqual(checks.code, 0, checks.stderr);

    const grants = await runCli(
      ["trust-secret-grants", "workflow.ctrlyoke.yaml", "--cwd", workspaceRoot],
      processRoot
    );
    assert.strictEqual(grants.code, 0, grants.stderr);
    assert.match(grants.stdout, /No pending secret grants/u);

    const roots = await runCli(
      [
        "trust-workflow-external-roots",
        "workflow.ctrlyoke.yaml",
        "--cwd",
        workspaceRoot,
      ],
      processRoot
    );
    assert.strictEqual(roots.code, 0, roots.stderr);
    assert.match(roots.stdout, /No pending workflow external file roots/u);
  });

  test("rejects forbidden keys inside an inline workflow definition", async function () {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-validate-inline-")
    );
    temporaryRoots.push(root);
    const workflow = path.join(root, "inline.ctrlyoke.yaml");
    await fs.writeFile(
      workflow,
      [
        "steps:",
        "  - type: workflow",
        "    workflow:",
        "      steps:",
        "        - prompt: child",
        "      finalStep:",
        "        prompt: wrap up",
        "        _runtime: {}",
        "",
      ].join("\n"),
      "utf8"
    );

    const human = await runCli(["validate", workflow], root);
    assert.notStrictEqual(human.code, 0);
    assert.match(
      human.stderr,
      /\/steps\/0\/workflow\/finalStep\/_runtime: Step 1: Inline workflow definitions cannot contain run metadata: '_runtime'/u
    );
  });

  test("rejects an inline workflow reference that crosses its own step bounds", async function () {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-validate-inline-bounds-")
    );
    temporaryRoots.push(root);
    const workflow = path.join(root, "inline-bounds.ctrlyoke.yaml");
    await fs.writeFile(
      workflow,
      [
        "steps:",
        "  - prompt: parent step",
        "  - type: workflow",
        "    workflow:",
        "      steps:",
        "        - prompt: child one",
        "        - prompt: child two reads $step:1 and then $step:5",
        "",
      ].join("\n"),
      "utf8"
    );

    const human = await runCli(["validate", workflow], root);
    assert.notStrictEqual(human.code, 0);
    assert.match(
      human.stderr,
      /\/steps\/1\/workflow\/steps\/1\/prompt: Step 2 → inline Step 2: \$step:5 does not refer to an earlier step of this inline workflow \(only step 1 comes before this step\)/u
    );
    assert.doesNotMatch(human.stderr, /\$step:1 /u);

    await fs.writeFile(
      workflow,
      [
        "steps:",
        "  - prompt: parent step",
        "  - type: workflow",
        "    workflow:",
        "      steps:",
        "        - prompt: child one",
        "        - prompt: child two reads $step:1",
        "",
      ].join("\n"),
      "utf8"
    );
    const valid = await runCli(["validate", workflow], root);
    assert.strictEqual(valid.code, 0, valid.stderr);
  });

  test("refuses newer workflow formats with exit 2 and a distinct JSON code", async function () {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-validate-newer-")
    );
    temporaryRoots.push(root);
    const workflow = path.join(root, "future.ctrlyoke.yaml");
    await fs.writeFile(
      workflow,
      "schemaVersion: 3\nfutureWorkflowProperty: true\n",
      "utf8"
    );

    const human = await runCli(["validate", workflow], root);
    assert.strictEqual(human.code, 2);
    assert.match(
      human.stderr,
      /future\.ctrlyoke\.yaml \(YAML\) uses workflow format 3/u
    );
    assert.match(human.stderr, /supports format 2/u);

    const json = await runCli(["validate", workflow, "--json"], root);
    assert.strictEqual(json.code, 2);
    const result = JSON.parse(json.stdout) as {
      error: string;
      errorCode: string;
    };
    assert.strictEqual(result.errorCode, "workflow-newer-format");
    // Text mode prefixes every CLI error with "Error: " (reportCliError); the
    // JSON `error` field keeps the bare message, as it always has.
    assert.strictEqual(`Error: ${result.error}`, human.stderr.trim());
  });

  test("analyzes one target and filters all-installed targets to available harnesses", async function () {
    this.timeout(60000);
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-validate-"));
    temporaryRoots.push(root);
    const workflow = path.join(root, "scripts.ctrlyoke.yaml");
    await fs.writeFile(
      workflow,
      ["steps:", "  - type: script", "    script: echo script"].join("\n"),
      "utf8"
    );

    const targeted = await runCli(
      ["validate", workflow, "--harness", "codex-cli", "--json"],
      root
    );
    assert.strictEqual(targeted.stderr, "");
    const targetedResult = JSON.parse(targeted.stdout) as {
      target: { kind: string; harnesses: Array<{ harnessId: string }> };
    };
    assert.strictEqual(targetedResult.target.kind, "harness");
    assert.deepStrictEqual(
      targetedResult.target.harnesses.map((harness) => harness.harnessId),
      ["codex-cli"]
    );

    const all = await runCli(
      ["validate", workflow, "--all-installed-harnesses", "--json"],
      root
    );
    assert.strictEqual(all.stderr, "");
    const allResult = JSON.parse(all.stdout) as {
      target: {
        kind: string;
        harnesses: Array<{ harnessId: string; available: boolean }>;
      };
    };
    assert.strictEqual(allResult.target.kind, "allInstalledHarnesses");
    assert.ok(allResult.target.harnesses.every((harness) => harness.available));
  });

  test("uses persisted model effort levels in validate, dry run, and launch", async function () {
    this.timeout(120000);
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-effort-"));
    temporaryRoots.push(root);
    const bin = path.join(root, "bin");
    await fs.mkdir(bin);
    await writeReasoningEffortCapabilitiesFixture(root);
    const marker = path.join(root, "spawned");
    const env = {
      ...fakeUserHomeEnv(path.join(root, "home")),
      CTRLYOKE_HOME: path.join(root, "state"),
      CTRLYOKE_FAKE_HARNESS_LOG: marker,
      PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
    };
    if (process.platform === "win32") {
      await fs.writeFile(
        path.join(bin, "opencode.cmd"),
        '@echo off\r\nif /i "%~1"=="--version" (echo 1.15.0&exit /b 0)\r\necho spawned>>"%CTRLYOKE_FAKE_HARNESS_LOG%"\r\nexit /b 1\r\n'
      );
    } else {
      await fs.writeFile(
        path.join(bin, "opencode"),
        '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1.15.0; exit 0; fi\necho spawned >> "$CTRLYOKE_FAKE_HARNESS_LOG"\nexit 1\n',
        { mode: 0o755 }
      );
    }
    const workflow = path.join(root, "effort.ctrlyoke.json");
    const harness = HARNESS_IDS.OPENCODE_CLI;
    await fs.writeFile(
      workflow,
      JSON.stringify({
        harness,
        model: DEEPSEEK_V4_PRO,
        steps: [{ prompt: "Check effort", reasoningEffort: "low" }],
      })
    );
    const diagnostic =
      COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_LEVEL_UNSUPPORTED;
    for (const target of [
      ["--harness", harness],
      ["--all-installed-harnesses"],
    ]) {
      const validation = await runCli(
        ["validate", workflow, ...target, "--json"],
        root,
        env
      );
      assert.strictEqual(
        validation.code,
        1,
        validation.stdout + validation.stderr
      );
      assert.ok(validation.stdout.includes(diagnostic), validation.stdout);
    }

    const preview = await runCli(
      ["run", workflow, "--headless", "--dry-run", "--json", "--cwd", root],
      root,
      env
    );
    assert.ok(
      preview.stdout.includes(diagnostic),
      preview.stdout + preview.stderr
    );

    const run = await runCli(
      ["run", workflow, "--headless", "--cwd", root],
      root,
      env
    );
    assert.notStrictEqual(run.code, 0);
    assert.match(
      run.stdout + run.stderr,
      /doesn't accept the reasoning effort/
    );
    await assert.rejects(fs.access(marker), { code: "ENOENT" });
  });

  test("rejects conflicting targets and invalid strict values as usage errors", async function () {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-validate-"));
    temporaryRoots.push(root);
    const workflow = path.join(root, "workflow.ctrlyoke.yaml");
    await fs.writeFile(workflow, "prompt: Validate this file\n", "utf8");

    const conflicting = await runCli(
      [
        "validate",
        workflow,
        "--harness",
        "codex-cli",
        "--all-installed-harnesses",
        "--json",
      ],
      root
    );
    assert.strictEqual(conflicting.code, 2);
    assert.strictEqual(conflicting.stderr, "");
    assert.match(conflicting.stdout, /cannot be used together/u);

    const invalidStrict = await runCli(
      [
        "validate",
        workflow,
        "--harness",
        "codex-cli",
        "--strict",
        "nope",
        "--json",
      ],
      root
    );
    assert.strictEqual(invalidStrict.code, 2);
    assert.strictEqual(invalidStrict.stderr, "");
    assert.match(invalidStrict.stdout, /Invalid strict policy/u);

    const invalidHarness = await runCli(
      ["validate", workflow, "--harness", "not-a-harness", "--json"],
      root
    );
    assert.strictEqual(invalidHarness.code, 2);
    assert.strictEqual(invalidHarness.stderr, "");
    assert.match(invalidHarness.stdout, /Invalid harness/u);

    const missingFile = await runCli(
      ["validate", path.join(root, "missing.yaml"), "--json"],
      root
    );
    assert.strictEqual(missingFile.code, 2);
    assert.strictEqual(missingFile.stderr, "");
    assert.match(missingFile.stdout, /File not found/u);
  });

  test("rejects an unknown harness for run, rerun, and append", async function () {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-run-harness-")
    );
    temporaryRoots.push(root);
    const workflow = path.join(root, "workflow.ctrlyoke.yaml");
    await fs.writeFile(workflow, "prompt: Must not run\n", "utf8");

    const commands = [
      ["run", workflow, "--harness", "bogus", "--headless", "--json"],
      [
        "rerun",
        "--workflow",
        "missing-workflow",
        "--harness",
        "bogus",
        "--json",
      ],
      [
        "append",
        "--workflow",
        "missing-workflow",
        "--run",
        "1",
        "--harness",
        "bogus",
        "--prompt",
        "Must not run",
        "--json",
      ],
    ];

    for (const args of commands) {
      const result = await runCli(args, root);
      assert.strictEqual(result.code, 2, `${args[0]}: ${result.stderr}`);
      // Run-family validation keeps the run-result shape under --json.
      const json = JSON.parse(result.stdout);
      assert.strictEqual(json.schemaVersion, 1);
      assert.strictEqual(json.success, false);
      assert.strictEqual(json.status, "error");
      assert.strictEqual(json.error.message, "Invalid harness: bogus");
      assert.ok(json.summary);
      assert.ok(Array.isArray(json.steps));
    }
  });

  test("reports a half-configured comparison as a warning without failing", async function () {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-validate-"));
    temporaryRoots.push(root);
    const workflow = path.join(root, "incomplete.ctrlyoke.yaml");
    await fs.writeFile(
      workflow,
      [
        "steps:",
        "  - prompt: Do the work",
        "    endCondition:",
        "      script: npm test",
        "      compareSource: stdout",
      ].join("\n"),
      "utf8"
    );

    const human = await runCli(["validate", workflow], root);
    assert.strictEqual(human.code, 0, human.stderr);
    assert.match(human.stdout, /incomplete\.ctrlyoke\.yaml is valid/u);
    assert.match(human.stdout, /"stdout ==" is ignored/u);
    assert.match(human.stdout, /\/steps\/0\/endCondition\/expected/u);

    const json = await runCli(["validate", workflow, "--json"], root);
    assert.strictEqual(json.code, 0, json.stderr);
    const result = JSON.parse(json.stdout) as {
      success: boolean;
      warnings: Array<{
        code: string;
        message: string;
        propertyPointer: string;
      }>;
    };
    assert.strictEqual(
      result.success,
      true,
      "a workflow warning never fails validation"
    );
    assert.strictEqual(result.warnings.length, 1);
    assert.strictEqual(result.warnings[0].code, "script-comparison-incomplete");
    assert.strictEqual(
      result.warnings[0].propertyPointer,
      "/steps/0/endCondition/expected"
    );
  });

  test("reports unknown fields with exact paths and fails them in strict mode", async function () {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-validate-"));
    temporaryRoots.push(root);
    const workflow = path.join(root, "typo.ctrlyoke.yaml");
    await fs.writeFile(
      workflow,
      ["steps:", "  - prompt: Do the work", "    endConditon: {}"].join("\n"),
      "utf8"
    );

    const human = await runCli(["validate", workflow], root);
    assert.strictEqual(human.code, 0, human.stderr);
    assert.match(human.stdout, /\/steps\/0\/endConditon/u);
    assert.match(human.stdout, /did you mean 'endCondition'/iu);
    assert.match(human.stdout, /newer ctrlyoke/u);

    const json = await runCli(["validate", workflow, "--json"], root);
    assert.strictEqual(json.code, 0, json.stderr);
    const result = JSON.parse(json.stdout) as {
      success: boolean;
      warnings: Array<{ code: string; propertyPointer: string }>;
    };
    assert.strictEqual(result.success, true);
    assert.deepStrictEqual(
      result.warnings.map((warning) => [warning.code, warning.propertyPointer]),
      [["unknown-property", "/steps/0/endConditon"]]
    );

    const strict = await runCli(
      ["validate", workflow, "--strict", "--json"],
      root
    );
    assert.strictEqual(strict.code, 2, strict.stderr);
    const strictResult = JSON.parse(strict.stdout) as {
      success: boolean;
      error: string;
      warnings: Array<{ propertyPointer: string }>;
    };
    assert.strictEqual(strictResult.success, false);
    assert.match(strictResult.error, /Unknown workflow fields/u);
    assert.strictEqual(
      strictResult.warnings[0].propertyPointer,
      "/steps/0/endConditon"
    );
  });

  test("fails on a semantic error the schema cannot catch", async function () {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-validate-"));
    temporaryRoots.push(root);
    const workflow = path.join(root, "empty-prompt.ctrlyoke.yaml");
    await fs.writeFile(
      workflow,
      ["steps:", '  - prompt: "   "'].join("\n"),
      "utf8"
    );

    const human = await runCli(["validate", workflow], root);
    assert.strictEqual(human.code, 2);
    assert.match(human.stderr, /Step 1 is empty/u);

    const json = await runCli(["validate", workflow, "--json"], root);
    assert.strictEqual(json.code, 2);
    const result = JSON.parse(json.stdout) as {
      success: boolean;
      parsed: boolean;
      error: string;
      errorCode: string;
      warnings: Array<{ code: string }>;
    };
    assert.strictEqual(result.success, false);
    assert.strictEqual(result.parsed, true);
    assert.match(result.error, /Step 1 is empty/u);
    assert.strictEqual(result.errorCode, "unfinished-steps");
    assert.deepStrictEqual(
      result.warnings.map((warning) => warning.code),
      ["empty-step"]
    );
  });

  test("fails on each unfinished step and inline workflow, and not on a disabled empty step", async function () {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-validate-"));
    temporaryRoots.push(root);
    const unfinished = path.join(root, "unfinished.ctrlyoke.yaml");
    await fs.writeFile(
      unfinished,
      [
        "steps:",
        '  - prompt: ""',
        "  - type: script",
        '    script: ""',
        "  - type: workflow",
        "    workflow:",
        "      steps: []",
        "  - prompt: ok",
        "finalStep:",
        '  prompt: ""',
      ].join("\n"),
      "utf8"
    );
    const json = await runCli(["validate", unfinished, "--json"], root);
    assert.strictEqual(json.code, 2);
    const result = JSON.parse(json.stdout) as {
      success: boolean;
      warnings: Array<{ code: string; propertyPointer: string }>;
    };
    assert.strictEqual(result.success, false);
    assert.deepStrictEqual(
      result.warnings
        .filter((warning) =>
          ["empty-step", "empty-inline-workflow"].includes(warning.code)
        )
        .map((warning) => warning.propertyPointer)
        .sort(),
      ["/finalStep", "/steps/0", "/steps/1", "/steps/2/workflow"].sort()
    );
    const human = await runCli(["validate", unfinished], root);
    assert.strictEqual(human.code, 2);
    assert.match(human.stderr, /Step 1 is empty/u);
    assert.match(human.stderr, /Step 2 is empty/u);
    assert.match(human.stderr, /Final step is empty/u);

    const disabled = path.join(root, "disabled.ctrlyoke.yaml");
    await fs.writeFile(
      disabled,
      ["steps:", '  - prompt: ""', "    enabled: false", "  - prompt: ok"].join(
        "\n"
      ),
      "utf8"
    );
    const ok = await runCli(["validate", disabled], root);
    assert.strictEqual(ok.code, 0);
  });

  test("fails on an unresolved step preset reference, and not on a disabled one", async function () {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-validate-"));
    temporaryRoots.push(root);
    const workflow = path.join(root, "unresolved.ctrlyoke.yaml");
    await fs.writeFile(
      workflow,
      [
        "stepPresets:",
        "  changelog:",
        "    params:",
        "      area: { description: What changed }",
        "    step:",
        "      prompt: Update the {area} changelog.",
        "steps:",
        "  - prompt: ok",
        "  - preset: nowhere",
        "  - preset: changelog",
      ].join("\n"),
      "utf8"
    );
    const json = await runCli(["validate", workflow, "--json"], root);
    assert.strictEqual(json.code, 2);
    const result = JSON.parse(json.stdout) as {
      success: boolean;
      errorCode: string;
      error: string;
      warnings: Array<{ code: string; propertyPointer: string }>;
    };
    assert.strictEqual(result.success, false);
    assert.strictEqual(result.errorCode, "unfinished-steps");
    assert.match(result.error, /'nowhere' is not defined/u);
    assert.match(result.error, /missing required param 'area'/u);
    assert.deepStrictEqual(
      result.warnings.map((warning) => [warning.code, warning.propertyPointer]),
      [
        ["unresolved-step-preset", "/steps/1"],
        ["unresolved-step-preset", "/steps/2"],
      ]
    );
    const human = await runCli(["validate", workflow], root);
    assert.strictEqual(human.code, 2);
    assert.match(human.stderr, /Step 2 can't be used/u);

    const disabled = path.join(root, "disabled-ref.ctrlyoke.yaml");
    await fs.writeFile(
      disabled,
      [
        "steps:",
        "  - prompt: ok",
        "  - preset: nowhere",
        "    enabled: false",
      ].join("\n"),
      "utf8"
    );
    assert.strictEqual((await runCli(["validate", disabled], root)).code, 0);
  });

  test("keeps parser diagnostics out of JSON stdout across validation and secret gates", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-cli-parse-")
    );
    temporaryRoots.push(root);
    const workflow = path.join(root, "invalid.ctrlyoke.yaml");
    await fs.writeFile(workflow, "steps:\n  - bogus: 1\n", "utf8");

    const validation = await runCli(["validate", workflow, "--json"], root);
    assert.strictEqual(validation.code, 2);
    assert.strictEqual(validation.stderr, "");
    assert.strictEqual(validation.stdout.trim().split(/\r?\n/u).length, 1);
    const result = JSON.parse(validation.stdout) as {
      success: boolean;
      error: string;
    };
    assert.strictEqual(result.success, false);
    assert.match(result.error, /Validation failed:/u);
    assert.match(result.error, /steps/u);

    const secretCheck = await runCli(["secret", "check", workflow], root);
    assert.strictEqual(secretCheck.code, 2);
    assert.strictEqual(secretCheck.stdout, "");

    const trustGrants = await runCli(["trust-secret-grants", workflow], root);
    assert.strictEqual(trustGrants.code, 2);
    assert.strictEqual(trustGrants.stdout, "");

    const trustRoots = await runCli(
      ["trust-workflow-external-roots", workflow],
      root
    );
    assert.strictEqual(trustRoots.code, 2);
    assert.match(trustRoots.stderr, /Validation failed:/u);

    const missingRoots = await runCli(
      ["trust-workflow-external-roots", "missing.ctrlyoke.yaml"],
      root
    );
    assert.strictEqual(missingRoots.code, 2);
    assert.match(missingRoots.stderr, /File not found/u);
  });
});
