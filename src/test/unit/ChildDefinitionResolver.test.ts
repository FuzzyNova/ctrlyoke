import * as assert from "assert";
import { suite, test } from "mocha";
import {
  hostVarsOf,
  resolveChildLevel,
} from "../../core/ChildDefinitionResolver";
import {
  mergeSettingsDefaults,
  populateSettingsDefaults,
  workflowPropertiesOf,
} from "../../core/SettingsDefaults";
import {
  buildChildLaunch,
  rebuildChildChain,
  resolveChildLaunch,
  type ChildChainLevel,
} from "../../core/orchestration/ChildRunStore";
import {
  LIVE_SETTINGS_SOURCE,
  SnapshotSettingsSource,
  captureRunSettingsSnapshot,
} from "../../core/orchestration/SettingsDefaultsSources";
import type {
  PromptFile,
  RunRef,
  SubWorkflowStep,
  WorkflowKey,
  WorkflowStep,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  HARNESS_IDS,
  PERMISSION_MODES,
  type HarnessId,
} from "../../types/DashboardConstants";
import type { RunSettingsSnapshot } from "../../types/RunSettingsSnapshot";
import type {
  ChildDefinitionInputs,
  ChildRunAddress,
  ChildRunLaunchContext,
} from "../../types/SubWorkflowTypes";
import { childAddressOf } from "../../utils/ChildRunIdentity";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import { inheritedParentRootOf } from "../../utils/InlineSubWorkflowMaterializer";
import { captureLog } from "../helpers/logCapture";
import { fileWrapperStep, inlineWrapperStep } from "../helpers/childRunTree";

const ROOT = {
  workflowKey: "resolver" as WorkflowKey,
  runRef: "run-1" as RunRef,
};

/** Settings distinguishable per harness, as a run captured them. */
function snapshotWith(
  overrides: Partial<RunSettingsSnapshot> = {}
): RunSettingsSnapshot {
  const base = captureRunSettingsSnapshot(LIVE_SETTINGS_SOURCE);
  const perHarness = (prefix: string) =>
    Object.fromEntries(
      Object.values(HARNESS_IDS).map((harness) => [
        harness,
        `${prefix}-${harness}`,
      ])
    ) as Record<HarnessId, string>;
  return {
    ...base,
    defaultHarness: HARNESS_IDS.CLAUDE_CLI,
    modelByHarness: perHarness("model"),
    additionalArgsByHarness: perHarness("--args"),
    mcpServers: ["settings-mcp"],
    ...overrides,
  };
}

/**
 * A root run file as a root site writes it: `authored` plus the defaults the
 * snapshot fills in, marked settings-defaulted.
 */
function rootRunFile(
  steps: WorkflowStep[],
  authored: Record<string, unknown>,
  snapshot: RunSettingsSnapshot | undefined,
  cliVarNames: string[] = []
): WorkingFile {
  const source = new SnapshotSettingsSource(snapshot ?? snapshotWith());
  const merged = mergeSettingsDefaults(
    authored,
    populateSettingsDefaults(authored, true, source)
  );
  return {
    steps,
    ...merged.values,
    startedAt: 1,
    definitionRevision: 1,
    _runtime: {
      currentIndex: 0,
      executionState: EXECUTION_STATES.RUNNING,
      settingsDefaultedKeys: merged.defaultedKeys,
      cliVarNames,
      ...(snapshot ? { settingsSnapshot: snapshot } : {}),
    },
  } as WorkingFile;
}

function withoutSnapshot(rootFile: WorkingFile): WorkingFile {
  const copy = structuredClone(rootFile);
  delete copy._runtime!.settingsSnapshot;
  return copy;
}

function addressOf(...segments: string[]): ChildRunAddress {
  return childAddressOf(
    ROOT,
    segments.map((segment) => ({
      segment: childSegmentOfInlineSegment(segment),
      attempt: 1,
    }))
  ) as ChildRunAddress;
}

/** A wrapper as `rebuildChildChain` reads it from its container. */
function wrapperIn(container: PromptFile, stepId: string): SubWorkflowStep {
  const step = container.steps?.find(
    (candidate) => candidate._runtime?.stepId === stepId
  );
  assert.ok(step && step.type === "workflow", `no wrapper ${stepId}`);
  return step;
}

/**
 * Launch every level of `stepIds` the way a v0.13.0 ctrlyoke did (the
 * frozen-record launch, defaults from `snapshot` as the settings then).
 */
function frozenLaunches(
  rootFile: WorkingFile,
  stepIds: { id: string; file?: boolean }[],
  snapshot: RunSettingsSnapshot
): { launches: ChildRunLaunchContext[]; definitions: PromptFile[] } {
  const source = new SnapshotSettingsSource(snapshot);
  const launches: ChildRunLaunchContext[] = [];
  const definitions: PromptFile[] = [];
  let container: PromptFile = rootFile;
  for (const { id, file } of stepIds) {
    const { inputs, definition } = buildChildLaunch(
      {
        wrapper: wrapperIn(container, id),
        ...(file
          ? { source: "file" as const }
          : { inherited: inheritedParentRootOf(container) }),
        displayName: id,
      },
      hostVarsOf(rootFile),
      (built) =>
        populateSettingsDefaults(workflowPropertiesOf(built), !!file, source)
    );
    launches.push({ definitionInputs: inputs });
    definitions.push(definition);
    container = definition;
  }
  return { launches, definitions };
}

function definitionsOf(levels: ChildChainLevel[] | undefined): PromptFile[] {
  assert.ok(levels, "the chain resolves");
  return levels.map((level) => level.definition);
}

suite("ChildDefinitionResolver", () => {
  const inlineChild = () =>
    inlineWrapperStep("p1", [{ stepId: "c1", prompt: "inline child" }]);
  const grandchild = () =>
    inlineWrapperStep("g1", [{ stepId: "c2", prompt: "grandchild" }]);
  const fileChild = () =>
    fileWrapperStep(
      "p2",
      [{ stepId: "f1", prompt: "file child" }, grandchild()],
      "/workflows/child.ctrlyoke.yaml"
    );

  suite("equivalence with the frozen-record path", () => {
    for (const [title, steps, chain] of [
      ["an inline child", () => [inlineChild()], [{ id: "p1" }]],
      ["a file child", () => [fileChild()], [{ id: "p2", file: true }]],
      [
        "an inline grandchild under a file child",
        () => [fileChild()],
        [{ id: "p2", file: true }, { id: "g1" }],
      ],
    ] as const) {
      test(`an unedited tree resolves ${title} to what its launch built`, () => {
        const snapshot = snapshotWith();
        const rootFile = rootRunFile(
          [...steps()],
          { model: "root-model", vars: { shared: "root" } },
          snapshot
        );
        const { launches, definitions } = frozenLaunches(
          rootFile,
          [...chain],
          snapshot
        );
        const address = addressOf(...chain.map((level) => level.id));
        const frozen = definitionsOf(
          rebuildChildChain(withoutSnapshot(rootFile), address, launches)
        );
        const resolved = definitionsOf(
          rebuildChildChain(rootFile, address, launches)
        );
        assert.deepStrictEqual(frozen, definitions);
        assert.deepStrictEqual(resolved, frozen);
      });
    }

    test("a launch through the resolver records what it applied and builds what the chain resolves", () => {
      const snapshot = snapshotWith();
      const rootFile = rootRunFile([inlineChild()], {}, snapshot);
      const seed = {
        wrapper: wrapperIn(rootFile, "p1"),
        inherited: inheritedParentRootOf(rootFile),
        displayName: "p1",
      };
      const { inputs, definition } = resolveChildLaunch(
        seed,
        hostVarsOf(rootFile),
        new SnapshotSettingsSource(snapshot)
      );
      const frozen = buildChildLaunch(seed, {}, (built) =>
        populateSettingsDefaults(
          workflowPropertiesOf(built),
          false,
          new SnapshotSettingsSource(snapshot)
        )
      );
      assert.deepStrictEqual(inputs, frozen.inputs);
      assert.deepStrictEqual(definition, frozen.definition);
      assert.deepStrictEqual(
        definitionsOf(
          rebuildChildChain(rootFile, addressOf("p1"), [
            { definitionInputs: inputs },
          ])
        ),
        [definition]
      );
    });
  });

  test("an explicit value written over a defaulted child key survives the rebuild", () => {
    const snapshot = snapshotWith();
    const rootFile = rootRunFile([inlineChild()], {}, snapshot);
    const { launches, definitions } = frozenLaunches(
      rootFile,
      [{ id: "p1" }],
      snapshot
    );
    assert.strictEqual(definitions[0].model, `model-${HARNESS_IDS.CLAUDE_CLI}`);
    // The user sets the child's model explicitly after it started.
    const edited = structuredClone(rootFile);
    const wrapper = edited.steps![0] as SubWorkflowStep & {
      workflow: Record<string, unknown>;
    };
    wrapper.workflow.model = "explicit-model";
    const [resolved] = definitionsOf(
      rebuildChildChain(edited, addressOf("p1"), launches)
    );
    assert.strictEqual(resolved.model, "explicit-model");
    assert.ok(
      !(
        resolved as { _runtime?: { settingsDefaultedKeys?: string[] } }
      )._runtime?.settingsDefaultedKeys?.includes("model")
    );
    // The frozen path is the overwrite this replaces.
    const [frozen] = definitionsOf(
      rebuildChildChain(withoutSnapshot(edited), addressOf("p1"), launches)
    );
    assert.strictEqual(frozen.model, `model-${HARNESS_IDS.CLAUDE_CLI}`);
  });

  test("an ancestor's root edit reaches an inheriting child, and a child's own value wins", () => {
    const snapshot = snapshotWith();
    const own = inlineWrapperStep("p3", [{ stepId: "c3", prompt: "own" }]);
    (own.workflow as Record<string, unknown>).mcpServers = ["child-mcp"];
    const rootFile = rootRunFile([inlineChild(), own], {}, snapshot);
    const inheriting = frozenLaunches(rootFile, [{ id: "p1" }], snapshot);
    const owning = frozenLaunches(rootFile, [{ id: "p3" }], snapshot);
    assert.deepStrictEqual(inheriting.definitions[0].mcpServers, [
      "settings-mcp",
    ]);
    // The user enables an MCP server on the running root.
    const edited = structuredClone(rootFile);
    edited.mcpServers = ["playwright"];
    edited._runtime!.settingsDefaultedKeys =
      edited._runtime!.settingsDefaultedKeys!.filter(
        (key) => key !== "mcpServers"
      );
    const [reached] = definitionsOf(
      rebuildChildChain(edited, addressOf("p1"), inheriting.launches)
    );
    assert.deepStrictEqual(reached.mcpServers, ["playwright"]);
    const [kept] = definitionsOf(
      rebuildChildChain(edited, addressOf("p3"), owning.launches)
    );
    assert.deepStrictEqual(kept.mcpServers, ["child-mcp"]);
  });

  test("an ancestor harness change moves an inheriting child's defaulted model and arguments", () => {
    const snapshot = snapshotWith();
    const explicit = inlineWrapperStep("p3", [{ stepId: "c3", prompt: "own" }]);
    (explicit.workflow as Record<string, unknown>).model = "child-model";
    const rootFile = rootRunFile([inlineChild(), explicit], {}, snapshot);
    const inheriting = frozenLaunches(rootFile, [{ id: "p1" }], snapshot);
    const owning = frozenLaunches(rootFile, [{ id: "p3" }], snapshot);
    const edited = structuredClone(rootFile);
    edited.harness = HARNESS_IDS.CODEX_CLI;
    edited._runtime!.settingsDefaultedKeys =
      edited._runtime!.settingsDefaultedKeys!.filter(
        (key) => key !== "harness"
      );
    const [moved] = definitionsOf(
      rebuildChildChain(edited, addressOf("p1"), inheriting.launches)
    );
    assert.strictEqual(moved.harness, HARNESS_IDS.CODEX_CLI);
    assert.strictEqual(moved.model, `model-${HARNESS_IDS.CODEX_CLI}`);
    assert.strictEqual(moved.additionalArgs, `--args-${HARNESS_IDS.CODEX_CLI}`);
    const [kept] = definitionsOf(
      rebuildChildChain(edited, addressOf("p3"), owning.launches)
    );
    assert.strictEqual(kept.harness, HARNESS_IDS.CODEX_CLI);
    assert.strictEqual(kept.model, "child-model");
  });

  test("a child resolves with the run's snapshot, not the settings at its read", () => {
    const snapshot = snapshotWith({
      modelByHarness: {
        ...snapshotWith().modelByHarness,
        [HARNESS_IDS.CLAUDE_CLI]: "model-at-run-start",
      },
    });
    const rootFile = rootRunFile([inlineChild()], {}, snapshot);
    const seed = {
      wrapper: wrapperIn(rootFile, "p1"),
      inherited: inheritedParentRootOf(rootFile),
      displayName: "p1",
    };
    const { inputs, definition } = resolveChildLaunch(
      seed,
      hostVarsOf(rootFile),
      new SnapshotSettingsSource(snapshot)
    );
    assert.strictEqual(definition.model, "model-at-run-start");
    assert.strictEqual(inputs.settingsDefaults.model, "model-at-run-start");
  });

  test("host vars come from the root's cliVarNames and vars", () => {
    const snapshot = snapshotWith();
    const wrapper = inlineChild();
    (wrapper.workflow as Record<string, unknown>).vars = {
      host: "inline",
      plain: "inline",
    };
    const rootFile = rootRunFile(
      [wrapper],
      { vars: { host: "from-cli", plain: "root" } },
      snapshot,
      ["host"]
    );
    // A launch record whose host vars disagree is not what the child reads.
    const { launches } = frozenLaunches(rootFile, [{ id: "p1" }], snapshot);
    const stale: ChildDefinitionInputs = {
      ...launches[0].definitionInputs!,
      hostVars: { host: "stale" },
    };
    const [resolved] = definitionsOf(
      rebuildChildChain(rootFile, addressOf("p1"), [
        { definitionInputs: stale },
      ])
    );
    assert.deepStrictEqual(resolved.vars, {
      host: "from-cli",
      plain: "inline",
    });
    assert.deepStrictEqual(
      (resolved as { _runtime?: { cliVarNames?: string[] } })._runtime
        ?.cliVarNames,
      ["host"]
    );
  });

  suite("a level that does not build orphans the child", () => {
    for (const withSnapshot of [true, false]) {
      test(`an unresolvable worktree preset (${withSnapshot ? "resolver" : "frozen"} path)`, () => {
        const snapshot = snapshotWith();
        const rootFile = rootRunFile([inlineChild()], {}, snapshot);
        const { launches } = frozenLaunches(rootFile, [{ id: "p1" }], snapshot);
        const edited = structuredClone(rootFile);
        (
          edited.steps![0] as SubWorkflowStep & {
            workflow: Record<string, unknown>;
          }
        ).workflow.worktree = { use: "missing-preset" };
        const log = captureLog();
        try {
          const levels = rebuildChildChain(
            withSnapshot ? edited : withoutSnapshot(edited),
            addressOf("p1"),
            launches
          );
          assert.strictEqual(levels, undefined);
          const warnings = log.lines.filter((line) =>
            /does not rebuild from its parent run.*missing-preset/.test(
              line.message
            )
          );
          assert.strictEqual(warnings.length, 1, JSON.stringify(log.lines));
          assert.ok(warnings[0].message.includes("p1"));
        } finally {
          log.restore();
        }
      });
    }

    test("a frozen inline record with no inherited root", () => {
      const snapshot = snapshotWith();
      const rootFile = withoutSnapshot(
        rootRunFile([inlineChild()], {}, snapshot)
      );
      const { launches } = frozenLaunches(rootFile, [{ id: "p1" }], snapshot);
      const { inherited: _inherited, ...rest } = launches[0].definitionInputs!;
      void _inherited;
      const log = captureLog();
      try {
        assert.strictEqual(
          rebuildChildChain(rootFile, addressOf("p1"), [
            { definitionInputs: rest as ChildDefinitionInputs },
          ]),
          undefined
        );
        assert.ok(
          log.lines.some((line) => /no inherited root/.test(line.message))
        );
      } finally {
        log.restore();
      }
    });
  });

  test("a snapshot-less root rebuilds from its launch records", () => {
    const snapshot = snapshotWith();
    const rootFile = withoutSnapshot(
      rootRunFile([inlineChild()], {}, snapshot)
    );
    const { launches, definitions } = frozenLaunches(
      rootFile,
      [{ id: "p1" }],
      snapshot
    );
    // An ancestor edit does not reach a frozen child (the v0.13.0 behavior).
    const edited = structuredClone(rootFile);
    edited.mcpServers = ["playwright"];
    edited._runtime!.settingsDefaultedKeys =
      edited._runtime!.settingsDefaultedKeys!.filter(
        (key) => key !== "mcpServers"
      );
    assert.deepStrictEqual(
      definitionsOf(rebuildChildChain(edited, addressOf("p1"), launches)),
      definitions
    );
  });

  test("resolveChildLevel fills only what nothing sets and keeps merged objects whole", () => {
    const snapshot = snapshotWith();
    const wrapper = inlineChild();
    (wrapper.workflow as Record<string, unknown>).toolPermissions = {
      mode: PERMISSION_MODES.CUSTOM,
    };
    const { definition, settingsDefaults } = resolveChildLevel(
      wrapper,
      { inherited: {}, hostVars: {}, displayName: "child" },
      new SnapshotSettingsSource(snapshot)
    );
    assert.deepStrictEqual(definition.toolPermissions, {
      mode: PERMISSION_MODES.CUSTOM,
      allowedTools: snapshot.allowedTools,
      deniedTools: snapshot.deniedTools,
    });
    assert.ok("toolPermissions" in settingsDefaults);
    const keys =
      (definition as { _runtime?: { settingsDefaultedKeys?: string[] } })
        ._runtime?.settingsDefaultedKeys ?? [];
    assert.ok(!keys.includes("toolPermissions"));
    assert.ok(keys.includes("harness"));
  });
});
