import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import {
  CONDITION_PRESET_UNRESOLVED_REASONS as REASONS,
  presetAllowsUseSite,
  resolveConditionPreset,
} from "../../types/ConditionPresetResolver";
import type { ConditionPreset } from "../../types/CtrlYokeTypes";
import { migrateWorkflowAndRunToCurrent } from "../../utils/FormatMigrations";
import {
  CONDITION_PRESET_USED_AS,
  CONDITION_USE_SITES,
} from "../../types/DashboardConstants";

const conditions: Record<string, ConditionPreset> = {
  committed: {
    usedAs: "endCondition",
    script: "git status --porcelain",
    compareSource: "stdout",
    operator: "isEmpty",
    maxRetries: 2,
    retryPrompt: "preset retry",
    env: { A: "1" },
  },
  gate: { usedAs: "preCondition", script: "test -f x", onFail: "skipPrompt" },
  shared: {
    usedAs: "any",
    script: "npm run typecheck",
    timeoutSec: 30,
    shell: "bash",
    expected: 0,
    ignoreCase: true,
    onPass: "continue",
    onFail: "stopWorkflow",
  },
  inspect: {
    usedAs: "any",
    script: 'node "$FILE"',
    env: { PREFIX: "src/" },
    params: ["FILE"],
    onFail: "stopWorkflow",
  },
  clash: {
    usedAs: "any",
    script: "x",
    env: { FILE: "a" },
    params: ["FILE"],
    onFail: "stopWorkflow",
  },
  retrying: { usedAs: "endCondition", script: "x", onFail: "retry" },
};

const { END_CONDITION, PRE_CONDITION, SCRIPT_STEP } = CONDITION_USE_SITES;

function reasonOf(
  result: ReturnType<typeof resolveConditionPreset>
): string | undefined {
  return result.resolved ? undefined : result.reason;
}

suite("ConditionPresetResolver", () => {
  test("allows each use site per usedAs", () => {
    const allowed = (usedAs: ConditionPreset["usedAs"]) =>
      Object.values(CONDITION_USE_SITES).filter((site) =>
        presetAllowsUseSite(usedAs, site)
      );
    assert.deepStrictEqual(allowed(CONDITION_PRESET_USED_AS.END_CONDITION), [
      END_CONDITION,
    ]);
    assert.deepStrictEqual(allowed(CONDITION_PRESET_USED_AS.PRE_CONDITION), [
      PRE_CONDITION,
    ]);
    assert.deepStrictEqual(allowed(CONDITION_PRESET_USED_AS.ANY), [
      END_CONDITION,
      PRE_CONDITION,
      SCRIPT_STEP,
    ]);
  });

  test("resolves an end condition, stripping usedAs and params", () => {
    const result = resolveConditionPreset(
      conditions,
      { use: "committed" },
      END_CONDITION
    );
    assert.ok(result.resolved);
    assert.deepStrictEqual(result.value, {
      script: "git status --porcelain",
      compareSource: "stdout",
      operator: "isEmpty",
      maxRetries: 2,
      retryPrompt: "preset retry",
      env: { A: "1" },
    });
  });

  test("repairs a stamped format-2 preset before resolving its end condition", () => {
    const repaired = migrateWorkflowAndRunToCurrent({
      schemaVersion: 2,
      conditions: { committed: { script: "git status", maxRetries: 2 } },
      steps: [],
    }) as { conditions: Record<string, ConditionPreset> };
    const result = resolveConditionPreset(
      repaired.conditions,
      { use: "committed" },
      END_CONDITION
    );
    assert.ok(result.resolved);
    assert.strictEqual(repaired.conditions.committed.usedAs, "endCondition");
  });

  test("never carries the preset's mcp flag into the resolved condition", () => {
    const withFlag: Record<string, ConditionPreset> = {
      shown: { ...conditions.shared, mcp: true },
      hidden: { ...conditions.shared, mcp: false },
    };
    for (const use of ["shown", "hidden"]) {
      for (const site of [END_CONDITION, PRE_CONDITION, SCRIPT_STEP]) {
        const result = resolveConditionPreset(withFlag, { use }, site);
        assert.ok(result.resolved, `${use} at ${site}`);
        assert.ok(!("mcp" in result.value), `${use} at ${site} kept mcp`);
      }
    }
  });

  test("never carries the preset's description into the resolved condition", () => {
    const described: Record<string, ConditionPreset> = {
      shared: { ...conditions.shared, description: "Help text" },
    };
    for (const site of [END_CONDITION, PRE_CONDITION, SCRIPT_STEP]) {
      const result = resolveConditionPreset(described, { use: "shared" }, site);
      assert.ok(result.resolved, site);
      assert.ok(!("description" in result.value), `${site} kept description`);
    }
  });

  test("applies end-condition overrides and the retry default", () => {
    const overridden = resolveConditionPreset(
      conditions,
      { use: "committed", retryPrompt: "mine", maxRetries: 1 },
      END_CONDITION
    );
    assert.ok(overridden.resolved);
    assert.strictEqual(overridden.value.retryPrompt, "mine");
    assert.strictEqual(overridden.value.maxRetries, 1);

    // A new retry prompt on a preset with no budget uses the preset's limit (0).
    const noBudget = resolveConditionPreset(
      conditions,
      { use: "shared", passRetryPrompt: "again" },
      END_CONDITION,
      3
    );
    assert.ok(noBudget.resolved);
    assert.strictEqual(noBudget.value.passRetryPrompt, "again");
    assert.strictEqual(noBudget.value.maxRetries, 0);

    // onFail: retry gets the built-in one-retry budget, and the cap follows it.
    const capped = resolveConditionPreset(
      conditions,
      { use: "retrying", maxRetries: 2 },
      END_CONDITION
    );
    assert.strictEqual(reasonOf(capped), REASONS.MAX_RETRIES_EXCEEDS_PRESET);
    assert.ok(
      resolveConditionPreset(
        conditions,
        { use: "retrying", maxRetries: 1 },
        END_CONDITION
      ).resolved
    );
  });

  test("resolves a pre-condition and strips usedAs", () => {
    const result = resolveConditionPreset(
      conditions,
      { use: "gate" },
      PRE_CONDITION
    );
    assert.ok(result.resolved);
    assert.deepStrictEqual(result.value, {
      script: "test -f x",
      onFail: "skipPrompt",
      env: {},
    });
  });

  test("resolves a script step to its check fields only", () => {
    const result = resolveConditionPreset(
      conditions,
      { use: "shared" },
      SCRIPT_STEP
    );
    assert.ok(result.resolved);
    assert.deepStrictEqual(result.value, {
      script: "npm run typecheck",
      env: {},
      expected: 0,
      ignoreCase: true,
      timeoutSec: 30,
      shell: "bash",
      onPass: "continue",
      onFail: "stopWorkflow",
    });
  });

  test("an any preset resolves at every use site", () => {
    for (const site of Object.values(CONDITION_USE_SITES)) {
      assert.ok(
        resolveConditionPreset(conditions, { use: "shared" }, site).resolved,
        site
      );
    }
  });

  test("rejects an unknown preset, including prototype names", () => {
    for (const use of ["missing", "constructor", "__proto__", "toString"]) {
      const result = resolveConditionPreset(conditions, { use }, END_CONDITION);
      assert.strictEqual(reasonOf(result), REASONS.UNKNOWN_PRESET, use);
    }
    assert.strictEqual(
      reasonOf(resolveConditionPreset(undefined, { use: "x" }, END_CONDITION)),
      REASONS.UNKNOWN_PRESET
    );
  });

  test("rejects a use site its usedAs does not allow, naming the field to attach it as", () => {
    const asPre = resolveConditionPreset(
      conditions,
      { use: "committed" },
      PRE_CONDITION
    );
    assert.strictEqual(reasonOf(asPre), REASONS.USED_AS_MISMATCH);
    assert.ok(!asPre.resolved);
    assert.strictEqual(
      asPre.message,
      "preset 'committed' is used as an end condition; attach it as endCondition."
    );

    const asEnd = resolveConditionPreset(
      conditions,
      { use: "gate" },
      END_CONDITION
    );
    assert.ok(!asEnd.resolved);
    assert.strictEqual(
      asEnd.message,
      "preset 'gate' is used as a pre-condition; attach it as preCondition."
    );

    for (const use of ["committed", "gate"]) {
      assert.strictEqual(
        reasonOf(resolveConditionPreset(conditions, { use }, SCRIPT_STEP)),
        REASONS.USED_AS_MISMATCH,
        use
      );
    }
  });

  test("rejects retry overrides on a pre-condition or script step reference", () => {
    for (const site of [PRE_CONDITION, SCRIPT_STEP] as const) {
      for (const override of [
        { retryPrompt: "x" },
        { passRetryPrompt: "x" },
        { maxRetries: 0 },
      ]) {
        const result = resolveConditionPreset(
          conditions,
          { use: "shared", ...override },
          site
        );
        assert.strictEqual(
          reasonOf(result),
          REASONS.RETRY_OVERRIDE_NOT_ALLOWED,
          `${site} ${Object.keys(override)}`
        );
        assert.ok(!result.resolved);
        assert.ok(result.message.includes(Object.keys(override)[0]));
      }
    }
  });

  test("turns params into env entries without marking them literal", () => {
    for (const site of Object.values(CONDITION_USE_SITES)) {
      const result = resolveConditionPreset(
        conditions,
        { use: "inspect", params: { FILE: "b.md" } },
        site
      );
      assert.ok(result.resolved, site);
      assert.deepStrictEqual(
        result.value.env,
        { PREFIX: "src/", FILE: "b.md" },
        site
      );
      assert.ok(!("params" in result.value));
      assert.ok(!("usedAs" in result.value));
      assert.ok(!("mcpLiteralEnvKeys" in result.value));
    }
  });

  test("validates params", () => {
    const check = (
      use: string,
      params: Record<string, string> | undefined,
      reason: string
    ) =>
      assert.strictEqual(
        reasonOf(
          resolveConditionPreset(conditions, { use, params }, END_CONDITION)
        ),
        reason,
        `${use} ${JSON.stringify(params)}`
      );
    check("inspect", undefined, REASONS.PARAM_MISSING);
    check("inspect", { FILE: "a", OTHER: "b" }, REASONS.PARAM_UNDECLARED);
    check("shared", { FILE: "a" }, REASONS.PARAM_UNDECLARED);
    check("inspect", { FILE: "" }, REASONS.PARAM_EMPTY);
    check("inspect", { FILE: "x\0y" }, REASONS.PARAM_CONTAINS_NUL);
    check("inspect", { FILE: "x".repeat(4097) }, REASONS.PARAM_TOO_LONG);
    check("clash", { FILE: "a" }, REASONS.PARAM_COLLIDES_WITH_ENV);
    assert.ok(
      resolveConditionPreset(
        conditions,
        { use: "inspect", params: { FILE: "x".repeat(4096) } },
        END_CONDITION
      ).resolved
    );
  });

  test("rejects a non-integer maxRetries", () => {
    assert.strictEqual(
      reasonOf(
        resolveConditionPreset(
          conditions,
          { use: "committed", maxRetries: 1.5 },
          END_CONDITION
        )
      ),
      REASONS.MAX_RETRIES_NOT_INTEGER
    );
  });

  test("does not mutate the preset", () => {
    const preset = structuredClone(conditions.inspect);
    resolveConditionPreset(
      { inspect: preset },
      { use: "inspect", params: { FILE: "a" } },
      END_CONDITION
    );
    assert.deepStrictEqual(preset, conditions.inspect);
  });
});

/**
 * The dashboard bundles this module, so nothing it loads at runtime may reach
 * Node, VS Code, `src/core/` or the MCP definitions. `import type` is erased
 * and so is allowed. (The webview's Vite build also fails on Node built-ins;
 * this catches a regression before a build does.)
 */
suite("ConditionPresetResolver webview safety", () => {
  const srcRoot = path.resolve(__dirname, "../../../src");
  const IMPORT_PATTERN =
    /^\s*(?:import|export)\s+(?!type\b)[^;]*?from\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']/gm;
  const FORBIDDEN_DIRS = ["core", "ui/extension", "platform", "server", "cli"];
  const NODE_MODULES = new Set(
    [
      "fs",
      "path",
      "os",
      "child_process",
      "crypto",
      "vscode",
      "url",
      "util",
    ].map((m) => m)
  );

  function resolveSource(from: string, specifier: string): string | undefined {
    const base = path.resolve(path.dirname(from), specifier);
    return [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")].find(
      (candidate) => fs.existsSync(candidate)
    );
  }

  test("the import graph reaches no Node-only or host module", () => {
    const entry = path.join(srcRoot, "types/ConditionPresetResolver.ts");
    const seen = new Set<string>();
    const queue = [
      entry,
      path.join(srcRoot, "types/BuiltInConditionPresets.ts"),
      // The worktree preset resolver shares the same webview-safe contract.
      path.join(srcRoot, "types/WorktreePresetResolver.ts"),
    ];
    while (queue.length > 0) {
      const file = queue.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      const text = fs.readFileSync(file, "utf8");
      for (const match of text.matchAll(IMPORT_PATTERN)) {
        const specifier = match[1] ?? match[2];
        const label = `${path.relative(srcRoot, file)} imports ${specifier}`;
        assert.ok(
          !specifier.startsWith("node:") &&
            !NODE_MODULES.has(specifier.split("/")[0]),
          label
        );
        if (!specifier.startsWith(".")) continue;
        const target = resolveSource(file, specifier);
        assert.ok(target, `${label} does not resolve`);
        const rel = path.relative(srcRoot, target).split(path.sep).join("/");
        assert.ok(
          !FORBIDDEN_DIRS.some((dir) => rel.startsWith(`${dir}/`)),
          label
        );
        assert.ok(!rel.endsWith("McpToolDefinitions.ts"), label);
        queue.push(target);
      }
    }
    assert.ok(seen.size > 3, "the walk should reach the shared modules");
  });
});
