import * as assert from "assert";
import { buildChildDefinitionBase } from "../../core/ChildDefinitionBuilder";
import {
  authoredWorkingRoot,
  computeInlineInheritedLayer,
} from "../../core/InlineInheritedLayer";
import { materializeInlineChain } from "../../core/InlineChainMaterializer";
import { PromptFileLoader } from "../../core/orchestration/PromptFileLoader";
import { resolveChildLaunch } from "../../core/orchestration/ChildRunStore";
import {
  captureRunSettingsSnapshot,
  LIVE_SETTINGS_SOURCE,
  SnapshotSettingsSource,
} from "../../core/orchestration/SettingsDefaultsSources";
import type { RunSettingsSnapshot } from "../../types/RunSettingsSnapshot";
import { inheritedParentRootOf } from "../../utils/InlineSubWorkflowMaterializer";
import type { PromptFile } from "../../types/CtrlYokeTypes";
import type {
  ChildDefinitionInputs,
  ChildDefinitionSeed,
} from "../../types/SubWorkflowTypes";
import { inlineWrapperStep } from "../helpers/childRunTree";

/** A parent working root: `authored` plus keys the loader backfilled. */
function workingRoot(authored: PromptFile, backfilled: PromptFile): PromptFile {
  const root: PromptFile & {
    _runtime: { settingsDefaultedKeys: string[]; cliVarNames: string[] };
  } = {
    steps: [],
    ...backfilled,
    ...authored,
    _runtime: {
      settingsDefaultedKeys: Object.keys(backfilled),
      cliVarNames: [],
    },
  };
  return root;
}

suite("child launch inherits the parent's authored root (Q11)", () => {
  const wrapper = inlineWrapperStep("p1", [{ stepId: "c1", prompt: "child" }]);

  function launch(
    parent: PromptFile,
    settings: Partial<RunSettingsSnapshot>
  ): { inputs: ChildDefinitionInputs; definition: PromptFile } {
    const seed: ChildDefinitionSeed = {
      wrapper,
      inherited: inheritedParentRootOf(parent),
      displayName: "child",
    };
    // Settings supply a key only where the built child leaves it unset
    // (`populateSettingsDefaults`).
    return resolveChildLaunch(
      seed,
      {},
      new SnapshotSettingsSource({
        ...captureRunSettingsSnapshot(),
        ...settings,
      })
    );
  }

  test("a resumed parent's frozen settings are not handed to a new child", () => {
    // The parent started under harness A; settings now say harness B.
    const parent = workingRoot(
      { model: "authored-model" },
      { harness: "claude-cli", executionMode: "headless" }
    );
    const frozen = structuredClone(parent);
    const { inputs, definition } = launch(parent, {
      defaultHarness: "codex-cli",
      executionMode: "interactive",
    });
    assert.strictEqual(definition.harness, "codex-cli");
    assert.strictEqual(definition.model, "authored-model");
    assert.strictEqual(
      (definition as Record<string, unknown>).executionMode,
      "interactive"
    );
    assert.strictEqual("harness" in inputs.inherited!, false);
    assert.strictEqual(
      (inputs.inherited as Record<string, unknown>).model,
      "authored-model"
    );
    assert.strictEqual(inputs.settingsDefaults.harness, "codex-cli");
    assert.strictEqual(inputs.settingsDefaults.executionMode, "interactive");
    assert.strictEqual("model" in inputs.settingsDefaults, false);
    // The parent keeps its own frozen values.
    assert.deepStrictEqual(parent, frozen);
    assert.strictEqual(parent.harness, "claude-cli");
  });

  test("an authored parent key still wins over settings", () => {
    const parent = workingRoot({ harness: "qwen-cli" }, {});
    const { definition } = launch(parent, { defaultHarness: "codex-cli" });
    assert.strictEqual(definition.harness, "qwen-cli");
  });

  test("launch, projection and Test run inherit the same root", () => {
    const parent = workingRoot(
      {
        model: "authored-model",
        vars: { a: "1" },
        steps: [wrapper],
      },
      { harness: "claude-cli" }
    );
    // What the launch layers, before settings fill in what nothing set.
    const launched = buildChildDefinitionBase(wrapper, {
      inherited: inheritedParentRootOf(parent),
      hostVars: {},
      displayName: "child",
    }) as Record<string, unknown>;
    // Test run / preview: the same fold a Test run materializes through.
    const tested = materializeInlineChain(parent, ["p1"]).definition as Record<
      string,
      unknown
    >;
    // Projection's inherited-values panel.
    const layer = computeInlineInheritedLayer(authoredWorkingRoot(parent), [
      wrapper.workflow as never,
    ]);
    const layerKeys = Object.keys(layer);
    assert.deepStrictEqual(layerKeys.includes("harness"), false);
    for (const key of ["harness", "hooks", "model", "vars"]) {
      assert.deepStrictEqual(launched[key], tested[key], key);
    }
    assert.strictEqual(launched.model, "authored-model");
    assert.strictEqual(launched.harness, undefined);
  });

  test("a partial authored toolPermissions keeps the settings-sourced rules", () => {
    const parent = workingRoot(
      { toolPermissions: { allowedTools: ["Read"] } },
      {}
    );
    const { inputs, definition } = resolveChildLaunch(
      {
        wrapper,
        inherited: inheritedParentRootOf(parent),
        displayName: "child",
      },
      {},
      LIVE_SETTINGS_SOURCE
    );
    const merged = PromptFileLoader.populateSettingsDefaults({
      toolPermissions: { allowedTools: ["Read"] },
    }).toolPermissions as Record<string, unknown>;
    const permissions = definition.toolPermissions as Record<string, unknown>;
    assert.deepStrictEqual(permissions.allowedTools, ["Read"]);
    // Recorded and applied as the merged object, not "only where unset".
    assert.deepStrictEqual(permissions, merged);
    assert.deepStrictEqual(
      inputs.settingsDefaults.toolPermissions,
      permissions
    );
  });

  test("a file level inherits nothing, and the levels below it inherit from it", () => {
    const parent: PromptFile = { steps: [], model: "parent-model" };
    const fileLevel = { model: "file-model", steps: [] } as never;
    const below = { steps: [] } as never;
    assert.deepStrictEqual(
      computeInlineInheritedLayer(parent, [fileLevel], new Set([0])),
      {},
      "the file level itself receives no layer"
    );
    assert.strictEqual(
      computeInlineInheritedLayer(parent, [fileLevel, below]).model?.value,
      "file-model",
      "an inline level below the file still layers from it"
    );
    const layer = computeInlineInheritedLayer(
      parent,
      [fileLevel, below],
      new Set([0])
    );
    assert.strictEqual(layer.model?.value, "file-model");
    assert.strictEqual(layer.model?.fromDepth, 1);
  });
});
