import { suite, test } from "mocha";
import * as assert from "assert";
import { WorkflowOrchestrator } from "../../core/WorkflowOrchestrator";
import { WorkflowStepHandlers } from "../../ui/WorkflowStepHandlers";
import { WorkflowMutationCoordinator } from "../../ui/WorkflowMutationCoordinator";
import type { DashboardClientContext } from "../../ui/DashboardClientContext";
import type { DashboardSettingsSync } from "../../ui/DashboardSettingsSync";
import {
  FINAL_STEP_PHASES,
  INLINE_COPY_PROVENANCE_ACTIONS,
  INSERT_STEP_SOURCE_LABELS,
  INSERT_STEP_SOURCES,
  INLINE_COPY_REQUEST_SOURCE_KINDS,
  MESSAGE_TYPES,
  STEP_TYPES,
  USER_FEEDBACK_SEVERITY,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";

/**
 * Regression coverage for the "step edit doesn't stay undoable" bug: a
 * successful step mutation must echo the acting client with
 * `publishViewIdentity` (revisions only), never a full `refreshDefinitionMutationView`
 * snapshot — the latter's `RUN_VIEW_LOADED` reply carries a bumped
 * `definitionRevision` the client hasn't recorded yet, so the webview's
 * `isSameViewReplay` check always reads it as a new view and wipes the
 * zundo undo stack the client's own STEPS_EXTENDED/PROMPT_DELETED handling
 * had just recorded an entry into. See `.github/instructions/ui.instructions.md`.
 */

/** Records which coordinator method a handler used on its success path. */
class RecordingMutationCoordinator extends WorkflowMutationCoordinator {
  readonly calls: string[] = [];

  constructor() {
    super(() => undefined);
  }

  override async prepareDefinitionMutation(): Promise<void> {
    this.calls.push("prepareDefinitionMutation");
  }

  override async publishViewIdentity(): Promise<void> {
    this.calls.push("publishViewIdentity");
  }

  override async refreshDefinitionMutationView(): Promise<void> {
    this.calls.push("refreshDefinitionMutationView");
  }
}

function makeOrchestrator(overrides: Record<string, unknown>) {
  const orchestrator = Object.create(
    WorkflowOrchestrator.prototype
  ) as WorkflowOrchestrator;
  Object.assign(orchestrator, overrides);
  return orchestrator;
}

function makeCtx(
  emit: (message: unknown) => void = () => {}
): DashboardClientContext {
  return {
    clientId: "panel",
    postMessage: () => undefined,
    emit,
  };
}

suite("WorkflowStepHandlers — steer messages", () => {
  test("dispatches the workflow, session, and raw draft without publishing an identity", async () => {
    const coordinator = new RecordingMutationCoordinator();
    const calls: unknown[] = [];
    const orchestrator = makeOrchestrator({
      sendSteerMessage: async (...args: unknown[]) => {
        calls.push(args);
      },
    });
    const handlers = new WorkflowStepHandlers(
      () => orchestrator,
      {} as DashboardSettingsSync,
      coordinator
    );

    await handlers.handleSendSteerMessage(makeCtx(), {
      type: MESSAGE_TYPES.SEND_STEER_MESSAGE,
      workflowId: "workflow-1",
      sessionId: "session-1",
      text: "raw steer draft",
    });

    assert.deepStrictEqual(calls, [
      ["workflow-1", "session-1", "raw steer draft"],
    ]);
    assert.deepStrictEqual(coordinator.calls, []);
  });

  test("restores the raw draft and warns when dispatch is rejected", async () => {
    const coordinator = new RecordingMutationCoordinator();
    const emitted: unknown[] = [];
    const orchestrator = makeOrchestrator({
      sendSteerMessage: async () => {
        throw new Error("That harness session has ended.");
      },
    });
    const handlers = new WorkflowStepHandlers(
      () => orchestrator,
      {} as DashboardSettingsSync,
      coordinator
    );

    await handlers.handleSendSteerMessage(
      makeCtx((message) => emitted.push(message)),
      {
        type: MESSAGE_TYPES.SEND_STEER_MESSAGE,
        workflowId: "workflow-1",
        sessionId: "session-1",
        text: "restore this draft",
        origin: {
          kind: "queuedStep",
          stepIndex: 2,
          step: {
            type: STEP_TYPES.PROMPT,
            name: "Queued",
            prompt: "restore this draft",
          },
        },
      }
    );

    assert.deepStrictEqual(emitted, [
      {
        type: MESSAGE_TYPES.EXECUTE_PROMPT_ERROR,
        text: "restore this draft",
        origin: {
          kind: "queuedStep",
          stepIndex: 2,
          step: {
            type: STEP_TYPES.PROMPT,
            name: "Queued",
            prompt: "restore this draft",
          },
        },
      },
      {
        type: MESSAGE_TYPES.USER_FEEDBACK,
        id: emitted[1] && (emitted[1] as { id: string }).id,
        severity: USER_FEEDBACK_SEVERITY.WARNING,
        message: "That harness session has ended.",
      },
    ]);
    assert.deepStrictEqual(coordinator.calls, []);
  });
});

suite("WorkflowStepHandlers — headless turn interruption", () => {
  test("dispatches the workflow and control-session id", async () => {
    const calls: unknown[] = [];
    const orchestrator = makeOrchestrator({
      interruptHeadlessTurn: async (...args: unknown[]) => {
        calls.push(args);
      },
    });
    const handlers = new WorkflowStepHandlers(
      () => orchestrator,
      {} as DashboardSettingsSync,
      new RecordingMutationCoordinator()
    );

    await handlers.handleInterruptHeadlessTurn(makeCtx(), {
      type: MESSAGE_TYPES.INTERRUPT_HEADLESS_TURN,
      workflowId: "workflow-1",
      sessionId: "control-1",
    });

    assert.deepStrictEqual(calls, [["workflow-1", "control-1"]]);
  });

  test("reports a liveness rejection as user feedback", async () => {
    const emitted: unknown[] = [];
    const orchestrator = makeOrchestrator({
      interruptHeadlessTurn: async () => {
        throw new Error("That headless turn has ended.");
      },
    });
    const handlers = new WorkflowStepHandlers(
      () => orchestrator,
      {} as DashboardSettingsSync,
      new RecordingMutationCoordinator()
    );

    await handlers.handleInterruptHeadlessTurn(
      makeCtx((message) => emitted.push(message)),
      {
        type: MESSAGE_TYPES.INTERRUPT_HEADLESS_TURN,
        workflowId: "workflow-1",
        sessionId: "control-1",
      }
    );

    assert.deepStrictEqual(emitted, [
      {
        type: MESSAGE_TYPES.USER_FEEDBACK,
        id: emitted[0] && (emitted[0] as { id: string }).id,
        severity: USER_FEEDBACK_SEVERITY.WARNING,
        message: "That headless turn has ended.",
      },
    ]);
  });
});

suite("WorkflowStepHandlers — bulk step updates", () => {
  test("routes one UPDATE_STEPS mutation and publishes the identity", async () => {
    const coordinator = new RecordingMutationCoordinator();
    const calls: unknown[][] = [];
    const orchestrator = makeOrchestrator({
      updateStepsInQueue: async (...args: unknown[]) => {
        calls.push(args);
      },
    });
    const handlers = new WorkflowStepHandlers(
      () => orchestrator,
      {} as DashboardSettingsSync,
      coordinator
    );
    const message = {
      type: MESSAGE_TYPES.UPDATE_STEPS,
      indices: [1, 3],
      properties: { enabled: false },
      clearProperties: [],
    };

    await handlers.handleUpdateSteps(makeCtx(), message);

    assert.strictEqual(calls.length, 1);
    assert.deepStrictEqual(calls[0], [
      undefined,
      [1, 3],
      { enabled: false },
      [],
      "panel",
      undefined,
    ]);
    assert.deepStrictEqual(coordinator.calls, [
      "prepareDefinitionMutation",
      "publishViewIdentity",
    ]);
  });
});

suite("WorkflowStepHandlers — success-path client echo", () => {
  test("handleUpdatePrompt uses publishViewIdentity, not refreshDefinitionMutationView", async () => {
    const coordinator = new RecordingMutationCoordinator();
    const orchestrator = makeOrchestrator({
      updatePromptInQueue: async () => undefined,
      recordInlineCopySource: async () => undefined,
    });
    const handlers = new WorkflowStepHandlers(
      () => orchestrator,
      {} as DashboardSettingsSync,
      coordinator
    );

    await handlers.handleUpdatePrompt(makeCtx(), {
      index: 0,
      text: "edited",
      properties: { harness: "claude-cli" },
    } as any);

    assert.deepStrictEqual(coordinator.calls, [
      "prepareDefinitionMutation",
      "publishViewIdentity",
    ]);
  });

  test("a completed first-step edit takes the completed-step path and records against the run it wrote", async () => {
    const source = {
      workflowKey: "wf-1",
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "run-1",
    };
    const seeded = { ...source, runRef: "run-2" };
    const edits: unknown[][] = [];
    const recorded: unknown[][] = [];
    const handlers = new WorkflowStepHandlers(
      () =>
        makeOrchestrator({
          updateCompletedPromptInQueue: async (...args: unknown[]) => {
            edits.push(args);
            return seeded;
          },
          recordInlineCopySource: async (...args: unknown[]) => {
            recorded.push(args);
          },
        }),
      {} as DashboardSettingsSync,
      new RecordingMutationCoordinator()
    );

    await handlers.handleUpdatePrompt(makeCtx(), {
      index: 0,
      text: "edited",
      properties: {},
      rewindCompletedStep: true,
      mutation: {
        address: source,
        expectedDefinitionRevision: 1,
        expectedDescriptorRevision: 1,
      },
    } as any);

    assert.strictEqual(edits.length, 1);
    assert.strictEqual(edits[0][1], 0);
    assert.deepStrictEqual(recorded[0][1], seeded);
  });

  test("a refused prompt update is reported to the client", async () => {
    const emitted: any[] = [];
    const coordinator = new RecordingMutationCoordinator();
    const handlers = new WorkflowStepHandlers(
      () =>
        makeOrchestrator({
          updatePromptInQueue: async () => {
            throw new Error("Cannot replace a step that has already run");
          },
        }),
      {} as DashboardSettingsSync,
      coordinator
    );

    await handlers.handleUpdatePrompt(
      makeCtx((message) => emitted.push(message)),
      { index: 0, text: "edited", properties: {} } as any
    );

    assert.strictEqual(emitted.length, 1);
    assert.strictEqual(emitted[0].type, MESSAGE_TYPES.WORKFLOW_ACTION_FAILED);
    assert.match(emitted[0].error, /already run/);
    assert.ok(coordinator.calls.includes("publishViewIdentity"));
  });

  suite("inline copy source (I6)", () => {
    const SOURCE = {
      kind: INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE,
      workflowKey: "source-1",
    };

    function setup(overrides: Record<string, unknown>) {
      const recorded: unknown[][] = [];
      const orchestrator = makeOrchestrator({
        updatePromptInQueue: async () => undefined,
        updateFinalStepInQueue: async () => undefined,
        recordInlineCopySource: async (...args: unknown[]) => {
          recorded.push(args);
        },
        ...overrides,
      });
      const handlers = new WorkflowStepHandlers(
        () => orchestrator,
        {} as DashboardSettingsSync,
        new RecordingMutationCoordinator()
      );
      return { recorded, handlers };
    }

    test("a committed queue save records the copy source it carried, against the saved index", async () => {
      const { recorded, handlers } = setup({});
      await handlers.handleUpdatePrompt(makeCtx(), {
        index: 3,
        text: "child.ctrlyoke.yaml",
        properties: {},
        inlineCopy: {
          action: INLINE_COPY_PROVENANCE_ACTIONS.RECORD,
          source: { ...SOURCE, ignored: true },
        },
      } as any);
      assert.deepStrictEqual(recorded, [
        [
          "panel",
          undefined,
          { phase: FINAL_STEP_PHASES.QUEUE, index: 3 },
          { action: INLINE_COPY_PROVENANCE_ACTIONS.RECORD, source: SOURCE },
        ],
      ]);
    });

    test("a refused or failed save records nothing", async () => {
      const { recorded, handlers } = setup({
        updatePromptInQueue: async () => {
          throw new Error("revision conflict");
        },
      });
      await handlers.handleUpdatePrompt(makeCtx(), {
        index: 0,
        text: "x",
        properties: {},
        inlineCopy: {
          action: INLINE_COPY_PROVENANCE_ACTIONS.RECORD,
          source: SOURCE,
        },
      } as any);
      assert.deepStrictEqual(recorded, []);
    });

    test("a final-step save carries its change against the finalStep target", async () => {
      const { recorded, handlers } = setup({});
      await handlers.handleUpdateFinalStep(makeCtx(), {
        finalStep: { type: STEP_TYPES.WORKFLOW },
        inlineCopy: { action: INLINE_COPY_PROVENANCE_ACTIONS.CLEAR },
      });
      assert.deepStrictEqual(recorded, [
        [
          "panel",
          undefined,
          { phase: FINAL_STEP_PHASES.FINAL_STEP },
          { action: INLINE_COPY_PROVENANCE_ACTIONS.CLEAR },
        ],
      ]);
    });

    test("a save without the field passes no change (the record is kept)", async () => {
      const { recorded, handlers } = setup({});
      await handlers.handleUpdatePrompt(makeCtx(), {
        index: 0,
        text: "x",
        properties: {},
      } as any);
      assert.strictEqual(recorded[0][3], undefined);
    });

    suite("a new step (Queue, Run Next)", () => {
      function setupAppend(appendError?: Error) {
        const calls: string[] = [];
        const tracked: unknown[][] = [];
        const orchestrator = makeOrchestrator({
          executeEphemeralPrompt: async () => {
            calls.push("append");
            if (appendError) throw appendError;
          },
          recordInlineCopySourceOfNewStep: async (
            ...args: unknown[]
          ): Promise<unknown> => {
            tracked.push(args.slice(0, 3));
            return (args[3] as () => Promise<unknown>)();
          },
        });
        const handlers = new WorkflowStepHandlers(
          () => orchestrator,
          {} as DashboardSettingsSync,
          new RecordingMutationCoordinator()
        );
        return { calls, tracked, handlers };
      }
      const submit = (inlineCopy?: unknown) =>
        ({
          text: "child.ctrlyoke.yaml",
          properties: {},
          action: "runNext",
          ...(inlineCopy ? { inlineCopy } : {}),
        }) as any;

      test("the append runs inside the record, which carries the checked change", async () => {
        const { calls, tracked, handlers } = setupAppend();
        await handlers.handleExecutePrompt(
          makeCtx(),
          submit({
            action: INLINE_COPY_PROVENANCE_ACTIONS.RECORD,
            source: { ...SOURCE, ignored: true },
          })
        );
        assert.deepStrictEqual(calls, ["append"]);
        assert.deepStrictEqual(tracked, [
          [
            "panel",
            undefined,
            { action: INLINE_COPY_PROVENANCE_ACTIONS.RECORD, source: SOURCE },
          ],
        ]);
      });

      test("a submission without a copy source appends without touching the record", async () => {
        const { calls, tracked, handlers } = setupAppend();
        await handlers.handleExecutePrompt(makeCtx(), submit());
        assert.deepStrictEqual(calls, ["append"]);
        assert.deepStrictEqual(tracked, []);
      });

      test("a failed append reports the failure to the editor", async () => {
        const { handlers } = setupAppend(new Error("revision conflict"));
        const emitted: any[] = [];
        await handlers.handleExecutePrompt(
          makeCtx((message) => emitted.push(message)),
          submit({
            action: INLINE_COPY_PROVENANCE_ACTIONS.RECORD,
            source: SOURCE,
          })
        );
        assert.ok(
          emitted.some((m) => m.type === MESSAGE_TYPES.EXECUTE_PROMPT_ERROR)
        );
      });
    });
  });

  test("handleInsertWorkflowStep uses publishViewIdentity, not refreshDefinitionMutationView", async () => {
    const coordinator = new RecordingMutationCoordinator();
    const orchestrator = makeOrchestrator({
      insertWorkflowStepAfterIndex: async () => undefined,
    });
    const handlers = new WorkflowStepHandlers(
      () => orchestrator,
      {} as DashboardSettingsSync,
      coordinator
    );

    await handlers.handleInsertWorkflowStep(makeCtx(), {
      afterIndex: 0,
      step: { prompt: "new step" },
    } as any);

    assert.deepStrictEqual(coordinator.calls, [
      "prepareDefinitionMutation",
      "publishViewIdentity",
    ]);
  });

  test("handleInsertWorkflowStep forwards what inserted the step", async () => {
    const calls: unknown[][] = [];
    const orchestrator = makeOrchestrator({
      insertWorkflowStepAfterIndex: async (...args: unknown[]) => {
        calls.push(args);
        return undefined;
      },
    });
    const handlers = new WorkflowStepHandlers(
      () => orchestrator,
      {} as DashboardSettingsSync,
      new RecordingMutationCoordinator()
    );

    await handlers.handleInsertWorkflowStep(makeCtx(), {
      afterIndex: 1,
      step: { prompt: "" },
      source: "new-step",
    } as any);
    await handlers.handleInsertWorkflowStep(makeCtx(), {
      afterIndex: 1,
      step: { prompt: "pasted" },
    } as any);

    assert.strictEqual(calls[0][4], "new-step");
    assert.strictEqual(calls[1][4], undefined, "a paste carries no source");
  });

  test("handleInsertWorkflowStep forwards the conditions patch and republishes properties after it", async () => {
    const calls: unknown[][] = [];
    const events: string[] = [];
    const orchestrator = makeOrchestrator({
      insertWorkflowStepAfterIndex: async (...args: unknown[]) => {
        calls.push(args);
        events.push("insert");
        return undefined;
      },
    });
    const settingsSync = {
      sendWorkflowPropertiesToSettings: async () => {
        events.push("properties");
      },
    } as unknown as DashboardSettingsSync;
    const handlers = new WorkflowStepHandlers(
      () => orchestrator,
      settingsSync,
      new RecordingMutationCoordinator()
    );
    const conditions = { tests: { usedAs: "any", script: "npm test" } };

    await handlers.handleInsertWorkflowStep(makeCtx(), {
      afterIndex: 0,
      step: { prompt: "x" },
      source: INSERT_STEP_SOURCES.PRESET,
      conditions,
    } as any);
    await handlers.handleInsertWorkflowStep(makeCtx(), {
      afterIndex: 0,
      step: { prompt: "no patch" },
      source: INSERT_STEP_SOURCES.PRESET,
    } as any);

    assert.strictEqual(calls[0][4], "preset");
    assert.deepStrictEqual(calls[0][5], { conditions });
    assert.strictEqual(calls[1][5], undefined);
    assert.deepStrictEqual(events, ["insert", "properties", "insert"]);
  });

  test("handleInsertWorkflowStep forwards all three preset maps", async () => {
    const calls: unknown[][] = [];
    const orchestrator = makeOrchestrator({
      insertWorkflowStepAfterIndex: async (...args: unknown[]) => {
        calls.push(args);
        return undefined;
      },
    });
    const handlers = new WorkflowStepHandlers(
      () => orchestrator,
      {
        sendWorkflowPropertiesToSettings: async () => {},
      } as unknown as DashboardSettingsSync,
      new RecordingMutationCoordinator()
    );
    const patch = {
      conditions: { tests: { usedAs: "any", script: "npm test" } },
      worktreePresets: { isolated: { mode: "isolated" } },
      stepPresets: { fix: { step: { prompt: "fix" } } },
    };

    await handlers.handleInsertWorkflowStep(makeCtx(), {
      afterIndex: 0,
      step: { prompt: "x" },
      ...patch,
    } as any);

    assert.deepStrictEqual(calls[0][5], patch);
  });

  test("handleUpdatePrompt, handleUpdateFinalStep and handleExecutePrompt forward the presets patch and republish properties", async () => {
    const calls: Record<string, unknown[]> = {};
    const events: string[] = [];
    const orchestrator = makeOrchestrator({
      updatePromptInQueue: async (...args: unknown[]) => {
        calls.update = args;
        events.push("update");
      },
      updateFinalStepInQueue: async (...args: unknown[]) => {
        calls.final = args;
        events.push("final");
      },
      executeEphemeralPrompt: async (...args: unknown[]) => {
        calls.execute = args;
        events.push("execute");
      },
    });
    const handlers = new WorkflowStepHandlers(
      () => orchestrator,
      {
        sendWorkflowPropertiesToSettings: async () => {
          events.push("properties");
        },
      } as unknown as DashboardSettingsSync,
      new RecordingMutationCoordinator()
    );
    const worktreePresets = { isolated: { mode: "isolated" } };

    await handlers.handleUpdatePrompt(makeCtx(), {
      index: 0,
      text: "x",
      properties: {},
      worktreePresets,
    } as any);
    await handlers.handleUpdateFinalStep(makeCtx(), {
      finalStep: { prompt: "f" },
      worktreePresets,
    });
    await handlers.handleExecutePrompt(makeCtx(), {
      text: "x",
      properties: {},
      action: "queue",
      worktreePresets,
    } as any);

    assert.deepStrictEqual(calls.update[7], { worktreePresets });
    assert.deepStrictEqual(calls.final[4], { worktreePresets });
    assert.deepStrictEqual(calls.execute[6], { worktreePresets });
    assert.deepStrictEqual(events, [
      "update",
      "properties",
      "final",
      "properties",
      "execute",
      "properties",
    ]);
  });

  test("a save without a presets patch republishes no properties", async () => {
    const events: string[] = [];
    const orchestrator = makeOrchestrator({
      updatePromptInQueue: async (...args: unknown[]) => {
        events.push(`update:${String(args[7])}`);
      },
    });
    const handlers = new WorkflowStepHandlers(
      () => orchestrator,
      {
        sendWorkflowPropertiesToSettings: async () => {
          events.push("properties");
        },
      } as unknown as DashboardSettingsSync,
      new RecordingMutationCoordinator()
    );
    await handlers.handleUpdatePrompt(makeCtx(), {
      index: 0,
      text: "x",
      properties: {},
    } as any);
    assert.deepStrictEqual(events, ["update:undefined"]);
  });

  test("handleSetWorkflowStepPreset writes, republishes properties only on a change, and lets failures reach the router", async () => {
    const calls: unknown[][] = [];
    const events: string[] = [];
    let changed = true;
    const orchestrator = makeOrchestrator({
      setWorkflowStepPreset: async (...args: unknown[]) => {
        calls.push(args);
        events.push("set");
        if (args[1] && (args[1] as any).name === "boom")
          throw new Error("nope");
        return changed;
      },
    });
    const settingsSync = {
      sendWorkflowPropertiesToSettings: async () => {
        events.push("properties");
      },
    } as unknown as DashboardSettingsSync;
    const coordinator = new RecordingMutationCoordinator();
    const handlers = new WorkflowStepHandlers(
      () => orchestrator,
      settingsSync,
      coordinator
    );
    const preset = { step: { prompt: "x" } };

    await handlers.handleSetWorkflowStepPreset(makeCtx(), {
      type: MESSAGE_TYPES.SET_WORKFLOW_STEP_PRESET,
      name: "fix",
      preset,
      expectExisting: false,
      renameFrom: "old",
    });
    changed = false;
    await handlers.handleSetWorkflowStepPreset(makeCtx(), {
      type: MESSAGE_TYPES.SET_WORKFLOW_STEP_PRESET,
      name: "fix",
      preset: null,
    });
    await assert.rejects(
      () =>
        handlers.handleSetWorkflowStepPreset(makeCtx(), {
          type: MESSAGE_TYPES.SET_WORKFLOW_STEP_PRESET,
          name: "boom",
          preset,
        }),
      /nope/
    );

    assert.deepStrictEqual(calls[0][1], {
      name: "fix",
      preset,
      expectExisting: false,
      renameFrom: "old",
    });
    assert.strictEqual((calls[1][1] as any).preset, null);
    assert.deepStrictEqual(events, ["set", "properties", "set", "set"]);

    changed = true;
    await handlers.handleSetWorkflowStepPreset(makeCtx(), {
      type: MESSAGE_TYPES.SET_WORKFLOW_STEP_PRESET,
      presets: { fix: preset },
    });
    assert.deepStrictEqual(calls[3][1], { presets: { fix: preset } });
    assert.strictEqual(events.at(-1), "properties");
  });

  test("every insert source has an undo label, and presets read as Add step preset", () => {
    for (const source of Object.values(INSERT_STEP_SOURCES)) {
      assert.ok(INSERT_STEP_SOURCE_LABELS[source], source);
    }
    assert.strictEqual(
      INSERT_STEP_SOURCE_LABELS[INSERT_STEP_SOURCES.PRESET],
      "Add step preset"
    );
  });

  test("handleUpdateFinalStep uses publishViewIdentity, not refreshDefinitionMutationView", async () => {
    const coordinator = new RecordingMutationCoordinator();
    const orchestrator = makeOrchestrator({
      updateFinalStepInQueue: async () => undefined,
    });
    const handlers = new WorkflowStepHandlers(
      () => orchestrator,
      {} as DashboardSettingsSync,
      coordinator
    );

    await handlers.handleUpdateFinalStep(makeCtx(), {
      finalStep: { prompt: "final" },
    } as any);

    assert.deepStrictEqual(coordinator.calls, [
      "prepareDefinitionMutation",
      "publishViewIdentity",
    ]);
  });

  test("handleDeletePrompt uses publishViewIdentity, not refreshDefinitionMutationView", async () => {
    const coordinator = new RecordingMutationCoordinator();
    const orchestrator = makeOrchestrator({
      deletePromptFromQueue: async () => undefined,
    });

    const handlers = new WorkflowStepHandlers(
      () => orchestrator,
      {} as DashboardSettingsSync,
      coordinator
    );

    await handlers.handleDeletePrompt(makeCtx(), { indices: [0] } as any);

    assert.deepStrictEqual(coordinator.calls, [
      "prepareDefinitionMutation",
      "publishViewIdentity",
    ]);
  });

  test("handleReorderPrompts forwards the complete pending topology", async () => {
    const coordinator = new RecordingMutationCoordinator();
    let received: unknown[] = [];
    const orchestrator = makeOrchestrator({
      reorderPendingPrompts: async (...args: unknown[]) => {
        received = args;
      },
    });
    const handlers = new WorkflowStepHandlers(
      () => orchestrator,
      {} as DashboardSettingsSync,
      coordinator
    );
    const pendingGroups = [
      { id: "group-1", start: 1, end: 2, failFast: false },
    ];

    await handlers.handleReorderPrompts(makeCtx(), {
      newPendingOrder: [0, 2, 1, 3],
      pendingGroups,
    } as any);

    assert.deepStrictEqual(received[1], [0, 2, 1, 3]);
    assert.strictEqual(received[2], "panel");
    assert.strictEqual(received[3], pendingGroups);
    assert.deepStrictEqual(coordinator.calls, [
      "prepareDefinitionMutation",
      "publishViewIdentity",
    ]);
  });

  test("handleUpdateSteps forwards the presets patch and republishes properties", async () => {
    const calls: unknown[][] = [];
    const events: string[] = [];
    const orchestrator = makeOrchestrator({
      updateStepsInQueue: async (...args: unknown[]) => {
        calls.push(args);
        events.push("update");
      },
    });
    const handlers = new WorkflowStepHandlers(
      () => orchestrator,
      {
        sendWorkflowPropertiesToSettings: async () => {
          events.push("properties");
        },
      } as unknown as DashboardSettingsSync,
      new RecordingMutationCoordinator()
    );
    const conditions = { tests: { usedAs: "any", script: "npm test" } };

    await handlers.handleUpdateSteps(makeCtx(), {
      indices: [0, 1],
      properties: { endCondition: { use: "tests" } },
      conditions,
    } as any);
    await handlers.handleUpdateSteps(makeCtx(), {
      indices: [0],
      properties: { enabled: false },
    } as any);

    assert.deepStrictEqual(calls[0][5], { conditions });
    assert.strictEqual(calls[1][5], undefined);
    assert.deepStrictEqual(events, ["update", "properties", "update"]);
  });

  test("handleUndoRedoSync restores the steps and the preset maps a step save added in one pass", async () => {
    const events: string[] = [];
    const written: Record<string, unknown>[] = [];
    const orchestrator = makeOrchestrator({
      syncStepsForUndoRedo: async () => {
        events.push("steps");
        return { definitionRevision: 5, descriptorRevision: 1 };
      },
    });
    const handlers = new WorkflowStepHandlers(
      () => orchestrator,
      {
        handleUpdateWorkflowProperties: async (
          _mutation: unknown,
          properties: Record<string, unknown>
        ) => {
          events.push("properties");
          written.push(properties);
          return false;
        },
      } as unknown as DashboardSettingsSync,
      new RecordingMutationCoordinator()
    );

    // The undo snapshot predates the step and its copied presets.
    await handlers.handleUndoRedoSync(makeCtx(), {
      steps: [{ prompt: "one" }],
      workflowProperties: { maxSteps: 3 },
      clearedWorkflowProperties: ["conditions", "worktreePresets"],
    } as any);

    assert.deepStrictEqual(events, ["steps", "properties"]);
    assert.deepStrictEqual(written, [
      {
        maxSteps: 3,
        conditions: undefined,
        worktreePresets: undefined,
      },
    ]);
  });

  test("handleUndoRedoSync writes the snapshot's step presets, and clears them when the snapshot had none", async () => {
    const written: Record<string, unknown>[] = [];
    const handlers = new WorkflowStepHandlers(
      () =>
        makeOrchestrator({
          syncStepsForUndoRedo: async () => ({
            definitionRevision: 5,
            descriptorRevision: 1,
          }),
        }),
      {
        handleUpdateWorkflowProperties: async (
          _mutation: unknown,
          properties: Record<string, unknown>
        ) => {
          written.push(properties);
          return false;
        },
      } as unknown as DashboardSettingsSync,
      new RecordingMutationCoordinator()
    );
    const stepPresets = { fix: { step: { prompt: "Fix" } } };

    await handlers.handleUndoRedoSync(makeCtx(), {
      steps: [{ prompt: "one" }],
      workflowProperties: { stepPresets },
    } as any);
    await handlers.handleUndoRedoSync(makeCtx(), {
      steps: [{ prompt: "one" }],
      workflowProperties: {},
      clearedWorkflowProperties: ["stepPresets"],
    } as any);

    assert.deepStrictEqual(written, [
      { stepPresets },
      { stepPresets: undefined },
    ]);
  });

  test("handleUndoRedoSync resyncs the dashboard when an executed-step undo is rejected", async () => {
    const coordinator = new RecordingMutationCoordinator();
    const orchestrator = makeOrchestrator({
      syncStepsForUndoRedo: async () => {
        throw new Error(
          "Cannot undo or redo a change to a step that has already run"
        );
      },
    });
    const handlers = new WorkflowStepHandlers(
      () => orchestrator,
      {} as DashboardSettingsSync,
      coordinator
    );

    await assert.rejects(
      handlers.handleUndoRedoSync(makeCtx(), {
        steps: [],
      } as any)
    );

    assert.deepStrictEqual(coordinator.calls, [
      "prepareDefinitionMutation",
      "refreshDefinitionMutationView",
    ]);
  });
});

suite("WorkflowMutationCoordinator — property revision delegation", () => {
  test("delegates property revision validation once to the orchestrator", async () => {
    const calls: Array<{ mutation: unknown; clientId: string }> = [];
    const address = {
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      workflowKey: "workflow-key",
    } as const;
    const orchestrator = makeOrchestrator({
      prepareWorkflowPropertiesMutation: async (
        mutation: unknown,
        clientId: string
      ) => {
        calls.push({ mutation, clientId });
      },
    });
    const coordinator = new WorkflowMutationCoordinator(() => orchestrator);
    const mutation = {
      address,
      expectedDefinitionRevision: 1,
      expectedDescriptorRevision: 3,
    };
    const message: {
      mutation?: unknown;
    } = {
      mutation,
    };

    await coordinator.prepareWorkflowPropertiesMutation(makeCtx(), message);

    assert.deepStrictEqual(calls, [{ mutation, clientId: "panel" }]);
    assert.strictEqual(message.mutation, mutation);
  });
});
