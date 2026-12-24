import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, teardown, test } from "mocha";
import { runCli } from "./helpers/cliProcess";
import { fakeUserHomeEnv } from "../helpers/fakeUserHome";
import { PromptFileParser } from "../../core/PromptFileParser";
import { VarSubstitutor } from "../../utils/VarSubstitutor";
import { DOCS_URLS } from "../../types/DashboardConstants";
import type { ScriptStep } from "../../types/CtrlYokeTypes";
import { projectKey } from "../../utils/ProjectStatePaths";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { WORKING_FILE_NAME } from "../../utils/WorkflowPaths";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";

const temporaryRoots: string[] = [];

suite("CLI dry-run process", () => {
  teardown(async () => {
    for (const root of temporaryRoots.splice(0)) {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("invalid run overrides create no lineage", async function () {
    this.timeout(90000);
    const invalidFlags = [
      ["--force", "bogus"],
      ["--force", "model"],
      ["--sandbox", "--sandbox-none"],
    ];
    for (const [index, flags] of invalidFlags.entries()) {
      const root = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-run-invalid-")
      );
      const stateHome = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-run-invalid-state-")
      );
      temporaryRoots.push(root, stateHome);
      const workflow = path.join(root, "workflow.json");
      await fs.writeFile(
        workflow,
        JSON.stringify({ steps: [{ type: "script", script: "echo hi" }] })
      );
      const result = await runCli(
        ["run", workflow, ...flags, "--cwd", root],
        root,
        { CTRLYOKE_HOME: stateHome }
      );
      assert.strictEqual(result.code, 2, result.stderr);
      const expectedMessage = [
        '--force cannot include "bogus"',
        "--force model requires --model",
        "--sandbox-none cannot be combined with --sandbox or --no-sandbox",
      ][index];
      assert.ok(result.stderr.includes(expectedMessage), result.stderr);
      await assert.rejects(
        fs.access(path.join(stateHome, "projects", projectKey(root), ".runs")),
        { code: "ENOENT" }
      );
    }
  });

  test("invalid rerun overrides do not seed a run", async function () {
    this.timeout(120000);
    const invalidFlags = [
      ["--force", "bogus"],
      ["--force", "model"],
      ["--sandbox", "--sandbox-none"],
    ];
    for (const [index, flags] of invalidFlags.entries()) {
      const root = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-rerun-invalid-")
      );
      const stateHome = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-rerun-invalid-state-")
      );
      temporaryRoots.push(root, stateHome);
      const workflow = path.join(root, "workflow.json");
      await fs.writeFile(
        workflow,
        JSON.stringify({ steps: [{ type: "script", script: "echo hi" }] })
      );
      const env = { CTRLYOKE_HOME: stateHome };
      const initial = await runCli(
        ["run", workflow, "--cwd", root, "--json"],
        root,
        env
      );
      assert.strictEqual(initial.code, 0, initial.stderr);
      const { workflowKey } = JSON.parse(initial.stdout) as {
        workflowKey: string;
      };
      const runsRoot = path.join(
        stateHome,
        "projects",
        projectKey(root),
        ".runs",
        workflowKey
      );
      const before = await fs.readdir(runsRoot);
      const result = await runCli(
        ["rerun", "--workflow", workflowKey, ...flags, "--cwd", root],
        root,
        env
      );
      assert.strictEqual(result.code, 2, result.stderr);
      const expectedMessage = [
        '--force cannot include "bogus"',
        "--force model requires --model",
        "--sandbox-none cannot be combined with --sandbox or --no-sandbox",
      ][index];
      assert.ok(result.stderr.includes(expectedMessage), result.stderr);
      assert.deepStrictEqual(await fs.readdir(runsRoot), before);
    }
  });

  test("case-colliding --var refusal creates no lineage", async function () {
    this.timeout(30000);
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-var-refusal-")
    );
    const stateHome = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-var-refusal-state-")
    );
    temporaryRoots.push(root, stateHome);
    const workflow = path.join(root, "vars.ctrlyoke.json");
    await fs.writeFile(
      workflow,
      JSON.stringify({
        vars: { module: "src/parser" },
        steps: [{ type: "script", script: "echo hi" }],
      }),
      "utf8"
    );

    const result = await runCli(
      ["run", workflow, "--var", "MODULE=x", "--cwd", root],
      root,
      { CTRLYOKE_HOME: stateHome }
    );

    assert.strictEqual(result.code, 2, result.stderr);
    const runsRoot = path.join(
      stateHome,
      "projects",
      projectKey(root),
      ".runs"
    );
    await assert.rejects(fs.access(runsRoot), { code: "ENOENT" });
  });

  test("unapproved secret-grant refusal creates no lineage", async function () {
    this.timeout(30000);
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-grant-refusal-")
    );
    const stateHome = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-grant-refusal-state-")
    );
    temporaryRoots.push(root, stateHome);
    const workflow = path.join(root, "grant.ctrlyoke.json");
    const grantName = `PENDING_${path
      .basename(root)
      .replace(/[^A-Za-z0-9]/g, "_")
      .toUpperCase()}`;
    await fs.writeFile(
      workflow,
      JSON.stringify({
        steps: [{ type: "script", script: "echo hi", secrets: [grantName] }],
      }),
      "utf8"
    );

    const result = await runCli(["run", workflow, "--cwd", root], root, {
      CTRLYOKE_HOME: stateHome,
    });

    assert.strictEqual(result.code, 2, result.stderr);
    assert.match(result.stderr, new RegExp(grantName));
    const runsRoot = path.join(
      stateHome,
      "projects",
      projectKey(root),
      ".runs"
    );
    await assert.rejects(fs.access(runsRoot), { code: "ENOENT" });
  });

  test("returns the preview without running scripts or writing harness artifacts", async function () {
    this.timeout(30000);
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-dry-run-"));
    temporaryRoots.push(root);
    const fixture = path.join(
      __dirname,
      "..",
      "..",
      "..",
      "src",
      "test",
      "fixtures",
      "prompts",
      "single.ctrlyoke.yaml"
    );

    const result = await runCli(
      [
        "run",
        fixture,
        "--dry-run",
        "--json",
        "--cwd",
        root,
        "--var",
        "target=auth",
      ],
      root
    );

    assert.strictEqual(result.code, 0, result.stderr);
    const preview = JSON.parse(result.stdout) as {
      steps: Array<{ variables: Array<{ name: string; value: string }> }>;
    };
    assert.deepStrictEqual(preview.steps[0].variables, [
      { name: "target", source: "prompt", value: "auth", redactions: [] },
    ]);
    assert.strictEqual(await pathExists(path.join(root, ".github")), false);
    assert.strictEqual(
      await pathExists(path.join(root, ".ctrlyoke", "temp")),
      false
    );
  });

  test("rejects an invalid substituted timeout before dry-run preview", async function () {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-dry-run-var-invalid-")
    );
    temporaryRoots.push(root);
    const workflow = path.join(root, "invalid.ctrlyoke.json");
    await fs.writeFile(
      workflow,
      JSON.stringify({
        vars: { timeout: "soon" },
        steps: [
          { type: "script", script: "echo hi", timeoutSec: "{{timeout}}" },
        ],
      }),
      "utf8"
    );
    const result = await runCli(
      ["run", workflow, "--dry-run", "--var", "timeout=soon", "--cwd", root],
      root
    );
    assert.strictEqual(result.code, 2, result.stderr);
    assert.match(result.stderr, /timeoutSec/);
  });

  test("parser accepts and dispatch substitution resolves script comparison placeholders", async function () {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-script-step-value-vars-")
    );
    temporaryRoots.push(root);
    const workflow = path.join(root, "script-values.ctrlyoke.json");
    await fs.writeFile(
      workflow,
      JSON.stringify({
        vars: {
          compare: "stdout",
          timeout: "5",
          operator: "contains",
          ignore: "true",
        },
        steps: [
          {
            type: "script",
            script: "echo hi",
            compareSource: "{{compare}}",
            timeoutSec: "{{timeout}}",
            operator: "{{operator}}",
            ignoreCase: "{{ignore}}",
          },
        ],
      }),
      "utf8"
    );

    const parsed = await new PromptFileParser().parsePromptFile(workflow);
    assert.ok(parsed?.steps?.[0]);
    const resolved = VarSubstitutor.substituteStepView(
      parsed.steps[0],
      parsed.vars ?? {},
      "dispatch"
    ) as ScriptStep;

    assert.deepStrictEqual(
      {
        compareSource: resolved.compareSource,
        timeoutSec: resolved.timeoutSec,
        operator: resolved.operator,
        ignoreCase: resolved.ignoreCase,
      },
      {
        compareSource: "stdout",
        timeoutSec: 5,
        operator: "contains",
        ignoreCase: true,
      }
    );
  });

  test("warns on stderr for an unused --var without failing dry-run", async function () {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-dry-run-var-unused-")
    );
    temporaryRoots.push(root);
    const workflow = path.join(root, "unused.ctrlyoke.json");
    await fs.writeFile(
      workflow,
      JSON.stringify({ steps: [{ type: "script", script: "echo hi" }] }),
      "utf8"
    );
    const result = await runCli(
      ["run", workflow, "--dry-run", "--var", "spare=value", "--cwd", root],
      root
    );
    assert.strictEqual(result.code, 0, result.stderr);
    assert.match(result.stderr, /spare.*unused/);
  });

  test("does not warn for a --var used only in a referenced prompt file", async function () {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-prompt-var-")
    );
    temporaryRoots.push(root);
    const prompt = path.join(root, "review.prompt.md");
    const workflow = path.join(root, "review.ctrlyoke.json");
    await fs.writeFile(prompt, "Review {{target}} carefully.", "utf8");
    await fs.writeFile(
      workflow,
      JSON.stringify({ steps: [{ prompt: "./review.prompt.md" }] }),
      "utf8"
    );
    const result = await runCli(
      ["run", workflow, "--dry-run", "--var", "target=lib", "--cwd", root],
      root
    );
    assert.strictEqual(result.code, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /target.*unused/);
  });

  test("reports authored step limit violations in dry-run output and JSON", async function () {
    this.timeout(30000);
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-limit-preview-")
    );
    temporaryRoots.push(root);
    const workflow = path.join(root, "over-limit.ctrlyoke.json");
    await fs.writeFile(
      workflow,
      JSON.stringify({
        maxSteps: 2,
        steps: [
          { type: "script", script: 'node -e "process.exit(0)"' },
          { type: "script", script: 'node -e "process.exit(0)"' },
          { type: "script", script: 'node -e "process.exit(0)"' },
        ],
      }),
      "utf8"
    );

    const text = await runCli(
      ["run", workflow, "--dry-run", "--cwd", root],
      root
    );
    assert.strictEqual(text.code, 0, text.stderr);
    assert.match(text.stdout, /Limit violations/u);
    assert.match(text.stdout, /Step count 3 exceeds limit 2/u);

    const json = await runCli(
      ["run", workflow, "--dry-run", "--json", "--cwd", root],
      root
    );
    assert.strictEqual(json.code, 0, json.stderr);
    const preview = JSON.parse(json.stdout) as {
      steps: Array<{
        resolvedProperties: { limits: { violations: string[] } };
      }>;
    };
    assert.deepStrictEqual(
      preview.steps[0].resolvedProperties.limits.violations,
      ["Step count 3 exceeds limit 2"]
    );
  });

  test("expands a multi-step inline child in dry-run output and JSON", async function () {
    this.timeout(30000);
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-nested-preview-")
    );
    temporaryRoots.push(root);
    const workflow = path.join(root, "nested.ctrlyoke.json");
    await fs.writeFile(
      workflow,
      JSON.stringify({
        steps: [
          {
            type: "workflow",
            name: "lane",
            workflow: {
              vars: { x: "inline" },
              steps: [
                { type: "script", script: "echo {{x}} one" },
                { type: "script", script: "echo two" },
              ],
              finalStep: { type: "script", script: "echo done" },
            },
          },
        ],
      }),
      "utf8"
    );
    const args = [
      "run",
      workflow,
      "--dry-run",
      "--cwd",
      root,
      "--var",
      "x=cli",
    ];

    const text = await runCli(args, root);
    assert.strictEqual(text.code, 0, text.stderr);
    assert.match(text.stdout, /Child run: lane/u);
    assert.match(text.stdout, /Inline workflow: 2 steps \+ final step/u);
    assert.match(text.stdout, /^ {4}Step 2 \(script\)$/mu);
    assert.match(text.stdout, /^ {4}Final Step Pass 1 \(script\)$/mu);

    const json = await runCli([...args, "--json"], root);
    assert.strictEqual(json.code, 0, json.stderr);
    const preview = JSON.parse(json.stdout) as {
      steps: Array<{
        subWorkflow: {
          nested: {
            queueStepCount: number;
            steps: Array<{ command: { displayCommand: string } }>;
            finalStep: { stepIndex: number };
          };
        };
      }>;
    };
    const { nested } = preview.steps[0].subWorkflow;
    assert.strictEqual(nested.queueStepCount, 2);
    // `--var` beats the inline default.
    assert.match(nested.steps[0].command.displayCommand, /echo cli one/u);
    assert.strictEqual(nested.finalStep.stepIndex, 2);
  });

  test("validate warns when authored steps exceed workflow maxSteps", async function () {
    this.timeout(30000);
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-limit-validate-")
    );
    temporaryRoots.push(root);
    const workflow = path.join(root, "over-limit.ctrlyoke.json");
    await fs.writeFile(
      workflow,
      JSON.stringify({
        maxSteps: 2,
        steps: [
          { type: "script", script: "one" },
          { type: "script", script: "two" },
          { type: "script", script: "three" },
        ],
      }),
      "utf8"
    );

    const result = await runCli(["validate", workflow, "--json"], root);

    assert.strictEqual(result.code, 0, result.stderr);
    const validation = JSON.parse(result.stdout) as {
      success: boolean;
      warnings: Array<{
        code: string;
        message: string;
        propertyPointer: string;
      }>;
    };
    assert.strictEqual(validation.success, true);
    assert.ok(
      validation.warnings.some(
        (warning) =>
          warning.code === "step-limit-exceeded" &&
          warning.propertyPointer === "/maxSteps" &&
          warning.message.includes("3/2 steps")
      )
    );
  });

  test("exits nonzero for an invalid workflow/provider combination", async function () {
    this.timeout(30000);
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-dry-run-"));
    temporaryRoots.push(root);
    const workflow = path.join(root, "invalid.ctrlyoke.json");
    await fs.writeFile(
      workflow,
      JSON.stringify({
        harness: "not-a-harness",
        steps: [{ prompt: "This must not execute" }],
      }),
      "utf8"
    );

    const result = await runCli(
      ["run", workflow, "--dry-run", "--json", "--cwd", root],
      root
    );

    assert.notStrictEqual(result.code, 0);
    assert.match(
      result.stderr,
      /Failed to load workflow file|Validation failed/
    );
  });

  test("reports explicit harness and model when a JSON run fails before loading", async function () {
    this.timeout(30000);
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-early-error-")
    );
    temporaryRoots.push(root);
    const workflow = path.join(root, "invalid.ctrlyoke.yaml");
    await fs.writeFile(workflow, "steps: [invalid", "utf8");

    const result = await runCli(
      [
        "run",
        workflow,
        "--harness",
        "claude-cli",
        "--model",
        "sonnet",
        "--headless",
        "--json",
        "--cwd",
        root,
      ],
      root
    );

    assert.strictEqual(result.code, 2, result.stderr);
    const report = JSON.parse(result.stdout) as {
      harness: string;
      model?: string;
      status: string;
    };
    assert.strictEqual(report.harness, "claude-cli");
    assert.strictEqual(report.model, "sonnet");
    assert.strictEqual(report.status, "error");
  });

  test("fails closed with exit code 2 when workflow secret grants are pending", async function () {
    this.timeout(30000);
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-dry-run-"));
    temporaryRoots.push(root);
    const workflow = path.join(root, "pending-grants.ctrlyoke.json");
    const grantName = `PENDING_CLI_GATE_${path
      .basename(root)
      .replace(/[^A-Za-z0-9_]/g, "_")
      .toUpperCase()}`;
    await fs.writeFile(
      workflow,
      JSON.stringify({
        steps: [
          {
            name: "deploy",
            secrets: [grantName],
            prompt: "This must not execute",
          },
        ],
      }),
      "utf8"
    );

    const result = await runCli(
      ["run", workflow, "--dry-run", "--json", "--cwd", root],
      root
    );

    assert.strictEqual(result.code, 2, result.stderr);
    assert.match(result.stderr, new RegExp(grantName));
    assert.ok(
      result.stderr.includes(
        `Run \`ctrlyoke trust-secret-grants ${workflow}\` to review them.`
      ),
      result.stderr
    );
    const report = JSON.parse(result.stdout) as {
      success: boolean;
      error: { message: string };
    };
    assert.strictEqual(report.success, false);
    assert.match(report.error.message, /trust-secret-grants/u);
  });

  test("fails closed on pending workflow roots, then allows a trusted workflow to run", async function () {
    this.timeout(30000);
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-workflow-roots-")
    );
    const externalRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-workflow-external-")
    );
    temporaryRoots.push(root, externalRoot);
    const workflow = path.join(root, "workflow.ctrlyoke.json");
    await fs.writeFile(
      workflow,
      JSON.stringify({
        trustedExternalRoots: [externalRoot],
        steps: [{ prompt: "This must not execute" }],
      }),
      "utf8"
    );

    const blocked = await runCli(
      ["run", workflow, "--dry-run", "--json", "--cwd", root],
      root,
      fakeUserHomeEnv(path.join(root, ".home"))
    );
    assert.strictEqual(blocked.code, 2, blocked.stderr);
    assert.match(
      blocked.stderr,
      new RegExp(externalRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    );
    assert.ok(
      blocked.stderr.includes(
        `Run \`ctrlyoke trust-workflow-external-roots ${workflow}\` to review them.`
      ),
      blocked.stderr
    );
    const blockedReport = JSON.parse(blocked.stdout) as {
      success: boolean;
      error: { message: string };
    };
    assert.strictEqual(blockedReport.success, false);
    assert.match(blockedReport.error.message, /trust-workflow-external-roots/u);

    const trusted = await runCli(
      ["trust-workflow-external-roots", workflow, "--cwd", root, "--yes"],
      root,
      fakeUserHomeEnv(path.join(root, ".home"))
    );
    assert.strictEqual(trusted.code, 0, trusted.stderr);
    assert.doesNotMatch(trusted.stdout, /\[y\/N\]/u);

    const allowed = await runCli(
      ["run", workflow, "--dry-run", "--json", "--cwd", root],
      root,
      fakeUserHomeEnv(path.join(root, ".home"))
    );
    assert.strictEqual(allowed.code, 0, allowed.stderr);
  });

  test("stops for a folder the user trusts only for opening, unless the default gives agents that folder", async function () {
    this.timeout(30000);
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-open-only-")
    );
    const externalRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-open-only-outside-")
    );
    temporaryRoots.push(root, externalRoot);
    const home = path.join(root, ".home");
    const workflow = path.join(root, "workflow.ctrlyoke.json");
    await fs.writeFile(
      workflow,
      JSON.stringify({
        trustedExternalRoots: [externalRoot],
        steps: [{ prompt: "This must not execute" }],
      }),
      "utf8"
    );
    const userSettingsDir = path.join(home, ".ctrlyoke");
    await fs.mkdir(userSettingsDir, { recursive: true });
    const writeUserSettings = (defaults: unknown | undefined) =>
      fs.writeFile(
        path.join(userSettingsDir, "settings.json"),
        JSON.stringify({
          permissions: { trustedExternalRoots: [externalRoot] },
          ...(defaults === undefined
            ? {}
            : { defaults: { trustedExternalRoots: defaults } }),
        }),
        "utf8"
      );
    const runDryRun = () =>
      runCli(
        ["run", workflow, "--dry-run", "--json", "--cwd", root],
        root,
        fakeUserHomeEnv(home)
      );

    for (const defaults of [[], null]) {
      await writeUserSettings(defaults);
      const blocked = await runDryRun();
      assert.strictEqual(blocked.code, 2, blocked.stderr);
      assert.match(blocked.stderr, /trust-workflow-external-roots/u);
    }

    await writeUserSettings(undefined);
    const allowed = await runDryRun();
    assert.strictEqual(allowed.code, 0, allowed.stderr);
  });

  test("waits for approval of a workspace default that widens the user's, and never for null", async function () {
    this.timeout(30000);
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-workspace-default-")
    );
    const externalRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-workspace-default-outside-")
    );
    temporaryRoots.push(root, externalRoot);
    const home = path.join(root, ".home");
    const workflow = path.join(root, "workflow.ctrlyoke.json");
    await fs.writeFile(
      workflow,
      JSON.stringify({ steps: [{ prompt: "This must not execute" }] }),
      "utf8"
    );
    // The user gives agents no folders at all: the default is a list with none.
    await fs.mkdir(path.join(home, ".ctrlyoke"), { recursive: true });
    await fs.writeFile(
      path.join(home, ".ctrlyoke", "settings.json"),
      JSON.stringify({ defaults: { trustedExternalRoots: [] } }),
      "utf8"
    );
    await fs.mkdir(path.join(root, ".ctrlyoke"), { recursive: true });
    const workspaceSettings = path.join(root, ".ctrlyoke", "settings.json");
    await fs.writeFile(
      workspaceSettings,
      JSON.stringify({ defaults: { trustedExternalRoots: [externalRoot] } }),
      "utf8"
    );
    const runDryRun = () =>
      runCli(
        ["run", workflow, "--dry-run", "--json", "--cwd", root],
        root,
        fakeUserHomeEnv(home)
      );

    const blocked = await runDryRun();
    assert.strictEqual(blocked.code, 2, blocked.stderr);
    assert.match(blocked.stderr, /trust-workspace-settings/u);

    const approved = await runCli(
      ["trust-workspace-settings", "--cwd", root, "--yes"],
      root,
      fakeUserHomeEnv(home)
    );
    assert.strictEqual(approved.code, 0, approved.stderr);
    const allowed = await runDryRun();
    assert.strictEqual(allowed.code, 0, allowed.stderr);

    // A null never needs approval, so this run passes with no new decision.
    await fs.writeFile(
      workspaceSettings,
      JSON.stringify({ defaults: { trustedExternalRoots: null } }),
      "utf8"
    );
    const nullRun = await runDryRun();
    assert.strictEqual(nullRun.code, 0, nullRun.stderr);
  });

  test("reports pending workspace roots and settings in JSON run results", async function () {
    this.timeout(30000);
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-workspace-trust-json-")
    );
    const externalRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-workspace-trust-outside-")
    );
    temporaryRoots.push(root, externalRoot);
    const workflow = path.join(root, "workflow.ctrlyoke.json");
    await fs.writeFile(
      workflow,
      JSON.stringify({ steps: [{ prompt: "This must not execute" }] }),
      "utf8"
    );
    await fs.mkdir(path.join(root, ".ctrlyoke"), { recursive: true });
    const settingsPath = path.join(root, ".ctrlyoke", "settings.json");
    await fs.writeFile(
      settingsPath,
      JSON.stringify({ permissions: { trustedExternalRoots: [externalRoot] } }),
      "utf8"
    );

    const workspaceRoots = await runCli(
      ["run", workflow, "--dry-run", "--json", "--cwd", root],
      root,
      fakeUserHomeEnv(path.join(root, ".home"))
    );
    assert.strictEqual(workspaceRoots.code, 2, workspaceRoots.stderr);
    const rootsReport = JSON.parse(workspaceRoots.stdout) as {
      success: boolean;
      error: { message: string };
    };
    assert.strictEqual(rootsReport.success, false);
    assert.match(rootsReport.error.message, /trust-external-roots/u);

    const trustRoots = await runCli(
      ["trust-external-roots", "--cwd", root, "--yes"],
      root,
      fakeUserHomeEnv(path.join(root, ".home"))
    );
    assert.strictEqual(trustRoots.code, 0, trustRoots.stderr);
    await fs.writeFile(
      settingsPath,
      JSON.stringify({ defaults: { hooks: [{ command: "echo pending" }] } }),
      "utf8"
    );
    const workspaceSettings = await runCli(
      ["run", workflow, "--dry-run", "--json", "--cwd", root],
      root,
      fakeUserHomeEnv(path.join(root, ".home"))
    );
    assert.strictEqual(workspaceSettings.code, 2, workspaceSettings.stderr);
    const settingsReport = JSON.parse(workspaceSettings.stdout) as {
      success: boolean;
      error: { message: string };
    };
    assert.strictEqual(settingsReport.success, false);
    assert.match(settingsReport.error.message, /trust-workspace-settings/u);
  });

  test("does not gate workflows with null or omitted trustedExternalRoots", async function () {
    this.timeout(30000);
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-workflow-roots-")
    );
    const externalRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-workspace-external-")
    );
    temporaryRoots.push(root, externalRoot);
    await fs.mkdir(path.join(root, ".ctrlyoke"), { recursive: true });
    await fs.writeFile(
      path.join(root, ".ctrlyoke", "settings.json"),
      JSON.stringify({
        permissions: { trustedExternalRoots: [externalRoot] },
      }),
      "utf8"
    );

    const workspaceTrust = await runCli(
      ["trust-external-roots", "--cwd", root, "--yes"],
      root,
      fakeUserHomeEnv(path.join(root, ".home"))
    );
    assert.strictEqual(workspaceTrust.code, 0, workspaceTrust.stderr);

    const nullWorkflow = path.join(root, "null.ctrlyoke.json");
    await fs.writeFile(
      nullWorkflow,
      JSON.stringify({
        trustedExternalRoots: null,
        steps: [{ prompt: "Null disables external roots" }],
      }),
      "utf8"
    );
    const nullResult = await runCli(
      ["run", nullWorkflow, "--dry-run", "--json", "--cwd", root],
      root,
      fakeUserHomeEnv(path.join(root, ".home"))
    );
    assert.strictEqual(nullResult.code, 0, nullResult.stderr);

    const inheritedWorkflow = path.join(root, "inherited.ctrlyoke.json");
    await fs.writeFile(
      inheritedWorkflow,
      JSON.stringify({ steps: [{ prompt: "Omitted inherits defaults" }] }),
      "utf8"
    );
    const inheritedResult = await runCli(
      ["run", inheritedWorkflow, "--dry-run", "--json", "--cwd", root],
      root,
      fakeUserHomeEnv(path.join(root, ".home"))
    );
    assert.strictEqual(inheritedResult.code, 0, inheritedResult.stderr);
  });
});

suite("CLI Commander exit codes", () => {
  teardown(async () => {
    for (const root of temporaryRoots.splice(0)) {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("uses exit code 2 for unknown options and missing required options", async function () {
    this.timeout(30000);
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-cli-parse-")
    );
    temporaryRoots.push(root);

    const unknownOption = await runCli(["run", "--not-a-real-option"], root);
    assert.strictEqual(unknownOption.code, 2, unknownOption.stderr);

    const missingRequiredOption = await runCli(["history", "runs"], root);
    assert.strictEqual(
      missingRequiredOption.code,
      2,
      missingRequiredOption.stderr
    );
  });

  test("keeps help at exit code 0", async function () {
    this.timeout(30000);
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-cli-help-"));
    temporaryRoots.push(root);

    const result = await runCli(["--help"], root);
    assert.strictEqual(result.code, 0, result.stderr);
    assert.match(result.stdout, /Usage: ctrlyoke/);
    assert.ok(
      result.stdout.includes(`Documentation: ${DOCS_URLS.CLI_REFERENCE}`)
    );

    const subcommand = await runCli(["run", "--help"], root);
    assert.strictEqual(subcommand.code, 0, subcommand.stderr);
    assert.ok(
      subcommand.stdout.includes(`Documentation: ${DOCS_URLS.CLI_REFERENCE}`)
    );
  });
});

suite("CLI run process harness reporting", () => {
  teardown(async () => {
    for (const root of temporaryRoots.splice(0)) {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  /** A script-only workflow runs through the real CLI without any AI harness. */
  async function writeScriptOnlyWorkflow(root: string): Promise<string> {
    const workflow = path.join(root, "harness-report.ctrlyoke.json");
    await fs.writeFile(
      workflow,
      JSON.stringify({
        harness: "opencode-cli",
        model: "opencode/big-pickle",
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
    return workflow;
  }

  test("header and --json report the workflow's harness, not a copilot-cli default", async function () {
    this.timeout(60000);
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-run-hdr-"));
    temporaryRoots.push(root);
    const workflow = await writeScriptOnlyWorkflow(root);

    const text = await runCli(
      ["run", workflow, "--headless", "--cwd", root],
      root
    );
    assert.strictEqual(text.code, 0, text.stderr);
    assert.match(text.stdout, /Harness: opencode-cli \(opencode\/big-pickle\)/);
    assert.doesNotMatch(text.stdout, /copilot-cli/);

    const json = await runCli(
      ["run", workflow, "--headless", "--json", "--cwd", root],
      root
    );
    assert.strictEqual(json.code, 0, json.stderr);
    assert.strictEqual(
      json.stdout.trim().split(/\r?\n/).length,
      1,
      "--json stdout stays a single document without terminal summary lines"
    );
    assert.doesNotMatch(
      json.stdout,
      /Run ID:|Tokens:|Workflow completed successfully/u
    );
    const result = JSON.parse(
      json.stdout.trim().split(/\r?\n/).pop() ?? ""
    ) as {
      harness: string;
      model: string;
    };
    assert.strictEqual(json.stdout, `${JSON.stringify(result)}\n`);
    assert.strictEqual(result.harness, "opencode-cli");
    assert.strictEqual(result.model, "opencode/big-pickle");
  });

  test("fails before running authored script steps that exceed maxSteps", async function () {
    this.timeout(60000);
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-run-limit-")
    );
    const stateHome = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-run-limit-state-")
    );
    temporaryRoots.push(root, stateHome);
    const workflow = path.join(root, "over-limit.ctrlyoke.json");
    await fs.writeFile(
      workflow,
      JSON.stringify({
        maxSteps: 2,
        steps: [
          {
            type: "script",
            script:
              "node -e \"require('fs').writeFileSync('step-ran.txt', 'yes')\"",
          },
          { type: "script", script: 'node -e "process.exit(0)"' },
          { type: "script", script: 'node -e "process.exit(0)"' },
        ],
      }),
      "utf8"
    );

    const result = await runCli(
      ["run", workflow, "--headless", "--json", "--cwd", root],
      root,
      { CTRLYOKE_HOME: stateHome }
    );

    assert.strictEqual(result.code, 6, result.stderr);
    const jsonResult = JSON.parse(result.stdout) as {
      stopReason: {
        code: string;
        threshold: number;
        observed: number;
        unit: string;
        message: string;
      };
    };
    assert.deepStrictEqual(jsonResult.stopReason, {
      code: "queue-size-limit",
      threshold: 2,
      observed: 3,
      unit: "steps",
      message:
        "Step limit reached: this run has 3/2 steps (workflow maxSteps: 2).",
    });
    assert.match(
      `${result.stdout}\n${result.stderr}`,
      /Step limit reached: this run has 3\/2 steps/u
    );
    assert.strictEqual(
      await pathExists(path.join(root, "step-ran.txt")),
      false
    );
  });

  test("an explicit --harness still overrides the workflow's harness", async function () {
    this.timeout(60000);
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-run-hdr-"));
    temporaryRoots.push(root);
    const workflow = await writeScriptOnlyWorkflow(root);

    const result = await runCli(
      ["run", workflow, "--headless", "--harness", "claude-cli", "--cwd", root],
      root
    );
    assert.strictEqual(result.code, 0, result.stderr);
    assert.match(result.stdout, /Harness: claude-cli/);
  });

  test("dry-run applies workflow-level harness and model flags", async function () {
    this.timeout(60000);
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-dry-run-harness-override-")
    );
    temporaryRoots.push(root);
    const workflow = path.join(root, "harness-model-override.ctrlyoke.json");
    await fs.writeFile(
      workflow,
      JSON.stringify({
        harness: "claude-cli",
        model: "workflow-model",
        steps: [{ prompt: "Preview with CLI overrides" }],
      }),
      "utf8"
    );

    const result = await runCli(
      [
        "run",
        workflow,
        "--dry-run",
        "--json",
        "--harness",
        "codex-cli",
        "--model",
        "gpt-x",
        "--cwd",
        root,
      ],
      root
    );

    assert.strictEqual(result.code, 0, result.stderr);
    const preview = JSON.parse(result.stdout) as {
      workflow: { harnessIds: string[] };
      steps: Array<{
        resolvedProperties: { harnessId: string; model?: string };
        command: { displayCommand: string; args: string[] };
      }>;
    };
    assert.deepStrictEqual(preview.workflow.harnessIds, ["codex-cli"]);
    assert.strictEqual(
      preview.steps[0].resolvedProperties.harnessId,
      "codex-cli"
    );
    assert.strictEqual(preview.steps[0].resolvedProperties.model, "gpt-x");
    assert.match(preview.steps[0].command.displayCommand, /codex/u);
  });

  test("--model overrides the workflow model while step-level models still win", async function () {
    this.timeout(60000);
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-run-model-")
    );
    temporaryRoots.push(root);
    const workflow = path.join(root, "model-override.ctrlyoke.json");
    await fs.writeFile(
      workflow,
      JSON.stringify({
        harness: "copilot-cli",
        model: "workflow-model",
        steps: [
          { prompt: "Use the workflow model" },
          { prompt: "Keep the explicit step model", model: "step-model" },
        ],
      }),
      "utf8"
    );

    const result = await runCli(
      [
        "run",
        workflow,
        "--dry-run",
        "--json",
        "--harness",
        "copilot-cli",
        "--model",
        "flag-model",
        "--cwd",
        root,
      ],
      root
    );

    assert.strictEqual(result.code, 0, result.stderr);
    const preview = JSON.parse(result.stdout) as {
      steps: Array<{ resolvedProperties: { model?: string } }>;
    };
    assert.strictEqual(preview.steps[0].resolvedProperties.model, "flag-model");
    assert.strictEqual(preview.steps[1].resolvedProperties.model, "step-model");
  });

  test("persists --var overrides and uses them when continuing a run", async function () {
    this.timeout(60000);
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-run-vars-"));
    const stateHome = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-run-vars-state-")
    );
    temporaryRoots.push(root, stateHome);
    const workflow = path.join(root, "vars.ctrlyoke.json");
    await fs.writeFile(
      workflow,
      JSON.stringify({
        vars: { who: "default" },
        steps: [
          {
            type: "script",
            script:
              "node -e \"process.exit(require('fs').existsSync('continue.flag') ? 0 : 1)\"",
            onFail: "stopWorkflow",
          },
          {
            type: "script",
            script:
              "node -e \"require('fs').writeFileSync('continued.txt', '{{who}}')\"",
          },
        ],
      }),
      "utf8"
    );

    const env = { CTRLYOKE_HOME: stateHome };
    const initialRun = await runCli(
      [
        "run",
        workflow,
        "--headless",
        "--json",
        "--cwd",
        root,
        "--var",
        "who=cli",
      ],
      root,
      env
    );

    assert.strictEqual(initialRun.code, 1, initialRun.stderr);
    const run = JSON.parse(initialRun.stdout) as {
      workflowKey: string;
      runRef: string;
    };
    const projectStateRoot = path.join(stateHome, "projects", projectKey(root));
    const workingFilePath = path.join(
      WorkflowPaths.runsRootForProjectState(projectStateRoot),
      run.workflowKey,
      run.runRef,
      WORKING_FILE_NAME
    );
    const workingFile = JSON.parse(
      await fs.readFile(workingFilePath, "utf8")
    ) as { vars?: Record<string, string> };
    assert.strictEqual(workingFile.vars?.who, "cli");

    await fs.writeFile(path.join(root, "continue.flag"), "", "utf8");
    const continuedRun = await runCli(
      [
        "continue",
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

    assert.strictEqual(continuedRun.code, 0, continuedRun.stderr);
    assert.strictEqual(
      await fs.readFile(path.join(root, "continued.txt"), "utf8"),
      "cli"
    );
  });
});

suite("CLI dry-run of a run with an unfinished step", () => {
  teardown(async () => {
    for (const root of temporaryRoots.splice(0)) {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  async function seedRunWithEmptyStep(): Promise<{
    root: string;
    runFile: string;
    env: Record<string, string>;
  }> {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-dry-run-empty-")
    );
    const stateHome = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-dry-run-empty-state-")
    );
    temporaryRoots.push(root, stateHome);
    const env = { CTRLYOKE_HOME: stateHome };
    // A real run creates the lineage and its project metadata; the empty step
    // is then added to the finished run's file, as the Add step menu would.
    const workflow = path.join(root, "workflow.json");
    await fs.writeFile(
      workflow,
      JSON.stringify({ steps: [{ type: "script", script: "echo hi" }] })
    );
    const created = await runCli(
      ["run", workflow, "--headless", "--json", "--cwd", root],
      root,
      env
    );
    assert.strictEqual(created.code, 0, created.stderr);
    const run = JSON.parse(created.stdout) as {
      workflowKey: string;
      runRef: string;
    };
    const runFile = path.join(
      WorkflowPaths.runsRootForProjectState(
        path.join(stateHome, "projects", projectKey(root))
      ),
      run.workflowKey,
      run.runRef,
      WORKING_FILE_NAME
    );
    const definition = JSON.parse(await fs.readFile(runFile, "utf8")) as {
      steps: unknown[];
    };
    definition.steps.push({ prompt: "" });
    await writeTrustedRunFile(runFile, definition);
    return { root, runFile, env };
  }

  test("--json reports the empty step and exits 1 without crashing", async function () {
    this.timeout(60000);
    const { root, runFile, env } = await seedRunWithEmptyStep();

    const result = await runCli(
      ["run", runFile, "--dry-run", "--json", "--cwd", root],
      root,
      env
    );

    assert.strictEqual(result.code, 1, result.stderr);
    const preview = JSON.parse(result.stdout) as {
      unfinishedSteps?: Array<{ stepIndex?: number; message: string }>;
      steps: Array<{ stepIndex: number }>;
    };
    assert.deepStrictEqual(preview.unfinishedSteps, [
      {
        stepIndex: 1,
        message:
          "Step 2 is empty, so it can't run until it is written or disabled",
      },
    ]);
    assert.deepStrictEqual(
      preview.steps.map((step) => step.stepIndex),
      [0]
    );
  });

  test("the human output lists it under Unfinished steps", async function () {
    this.timeout(60000);
    const { root, runFile, env } = await seedRunWithEmptyStep();

    const result = await runCli(
      ["run", runFile, "--dry-run", "--cwd", root],
      root,
      { ...env, FORCE_COLOR: "0" }
    );

    assert.strictEqual(result.code, 1, result.stderr);
    assert.match(result.stdout, /Unfinished steps/);
    assert.match(result.stdout, /Step 2 is empty, so it can't run/);
  });
});

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}
