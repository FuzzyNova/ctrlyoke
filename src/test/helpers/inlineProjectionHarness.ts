import * as fs from "fs/promises";
import * as os from "os";
import { WorkflowOrchestrator } from "../../core/WorkflowOrchestrator";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import { WorkflowInstance } from "../../core/WorkflowInstance";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import { PromptQueue } from "../../core/PromptQueue";
import type { RunAddress } from "../../types/SubWorkflowTypes";
import type {
  RunRef,
  WorkflowKey,
  WorkflowStep,
  WorkflowViewAddress,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  MESSAGE_TYPES,
  RUNNER_IDS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";
import type {
  InlineProjectionViewMessage,
  WorkflowDefinitionMutation,
} from "../../types/WebviewMessageTypes";
import { MockPlatform } from "./mockHarness";
import { NoopFileWatcherFactory } from "./NoopFileWatcherFactory";
import { writeTrustedRunFile } from "./trustedRunFile";
import { withSettingsSnapshot } from "../../core/orchestration/ChildRunStore";
import { captureRunSettingsSnapshot } from "../../core/orchestration/SettingsDefaultsSources";

/**
 * Shared scaffolding for the inline-projection suites: a real orchestrator on
 * a temp workspace, with its client view registries set directly.
 */
export class InlineTestOrchestrator extends WorkflowOrchestrator {
  /** Exercise adoption without relying on a later host invalidation to rebuild the session. */
  suppressInlineRefresh = false;
  /** Every match the host asked the inline projections to re-resolve for. */
  readonly refreshedMatches: Parameters<
    WorkflowOrchestrator["refreshInlineProjections"]
  >[0][] = [];
  protected override refreshInlineProjections(
    ...args: Parameters<WorkflowOrchestrator["refreshInlineProjections"]>
  ): void {
    this.refreshedMatches.push(args[0]);
    if (!this.suppressInlineRefresh) super.refreshInlineProjections(...args);
  }
  /** What the registry's `rootPropertiesAdopted` hook runs. */
  adoptRootProperties(run: RunAddress): void {
    this.publishAdoptedRootProperties(run);
  }
  commitDefinition(
    ...args: Parameters<InlineTestOrchestrator["commitInlineWrapper"]>
  ) {
    return this.commitInlineWrapper(...args);
  }
  get testRegistry() {
    return this.workflowInstanceRegistry;
  }
  get directContinueCount() {
    return this.directChildContinues.size;
  }
  republishHook?: () => Promise<void>;
  beforeDirectContinue?: () => Promise<void>;
  afterDirectPrepared?: () => Promise<void>;
  protected override async continueDirectChildInstance(
    ...args: Parameters<WorkflowOrchestrator["continueDirectChildInstance"]>
  ): Promise<void> {
    await this.beforeDirectContinue?.();
    const [instance, child, revision, prepared] = args;
    return super.continueDirectChildInstance(
      instance,
      child,
      revision,
      async () => {
        await prepared();
        await this.afterDirectPrepared?.();
      }
    );
  }
  protected override async republishContinuedChild(
    child: import("../../types/SubWorkflowTypes").ChildRunAddress
  ): Promise<void> {
    await this.republishHook?.();
    await super.republishContinuedChild(child);
  }
}

export function createInlineTestOrchestrator(
  workspace: string,
  hostInstanceId: string
): InlineTestOrchestrator {
  const orchestrator = new InlineTestOrchestrator({
    platform: new MockPlatform(os.tmpdir()),
    dashboardHostActions: {
      openWorkspaceTarget: async () => ({ status: "unsupported" }),
    },
    workspaceFolderPathResolver: () => workspace,
    userFeedbackSink: { notify: () => undefined },
    runnerHostIdentity: {
      runner: RUNNER_IDS.VSCODE,
      hostInstanceId,
      pid: process.pid,
    },
    fileWatcherFactory: new NoopFileWatcherFactory(),
    disposableRegistry: { add: () => undefined },
    workspaceState: {
      get: () => undefined,
      update: async () => undefined,
    },
  });
  const internal = orchestrator as any;
  internal.runViewPublisherInstance = undefined;
  internal.runLifecycleServiceInstance = undefined;
  internal.currentWorkspaceFolderPath = workspace;
  internal.lineageRepository = new WorkflowLineageRepository();
  return orchestrator;
}

export async function readWorkingFile(filePath: string): Promise<WorkingFile> {
  return JSON.parse(await fs.readFile(filePath, "utf8")) as WorkingFile;
}

/**
 * Point each client at an address and give it a message sink; returns every
 * client's received messages.
 */
export function viewClientsAs(
  orchestrator: WorkflowOrchestrator,
  entries: Array<[string, WorkflowViewAddress | null]>,
  messages: Map<string, any[]> = new Map()
): Map<string, any[]> {
  const internal = orchestrator as any;
  internal.viewAddressRegistry = new Map(entries);
  internal.viewMessageSinks = new Map(
    entries.map(([clientId]) => {
      const received: unknown[] = [];
      messages.set(clientId, received);
      return [clientId, (message: unknown) => received.push(message)];
    })
  );
  return messages;
}

export function inlineMutation(
  address: WorkflowViewAddress,
  expectedDefinitionRevision: number,
  expectedDescriptorRevision = 1
): WorkflowDefinitionMutation {
  return { address, expectedDefinitionRevision, expectedDescriptorRevision };
}

/** Every `INLINE_PROJECTION_VIEW` a client received, oldest first. */
export function inlineViews(
  messages: Map<string, unknown[]>,
  clientId: string
): InlineProjectionViewMessage[] {
  return (messages.get(clientId) ?? []).filter(
    (message): message is InlineProjectionViewMessage =>
      (message as { type?: unknown }).type ===
      MESSAGE_TYPES.INLINE_PROJECTION_VIEW
  );
}

/**
 * A real draft lineage holding `steps`, created through the production
 * `WorkingFileManager`. Returns its key and its working-file path.
 */
export async function createDraftParent(
  workspace: string,
  steps: WorkflowStep[]
): Promise<{ workflowKey: WorkflowKey; workingFilePath: string }> {
  const manager = new WorkingFileManager({
    getWorkingFilePath: () => undefined,
    getSteps: () => steps,
    getCurrentIndex: () => 0,
    getStatus: () => EXECUTION_STATES.IDLE,
    getDefinitionRevision: () => 1,
    setDefinitionRevision: () => undefined,
    getWorkflowName: () => "Parent",
    mergeDiskSteps: () => [],
    emitStateChange: () => undefined,
    getFinalStepRuntime: () => undefined,
    updateWorkflowProperty: () => undefined,
  });
  const { workflowKey, workingFilePath } = await manager.createWorkingFile(
    "parent",
    structuredClone(steps),
    workspace,
    "Parent"
  );
  return { workflowKey, workingFilePath };
}

/**
 * The client's bound parent instance for a draft base: a real `PromptQueue`
 * driven through the production `WorkflowInstance` methods the commit uses.
 */
export async function bindDraftInstance(
  orchestrator: WorkflowOrchestrator,
  draftPath: string
): Promise<PromptQueue> {
  const queue = new PromptQueue();
  await queue.restoreFromWorkingFile(draftPath);
  const instance: any = {
    promptQueue: queue,
    currentPromptFile: undefined,
    dashboardSink: undefined,
    getQueueState: () => queue.getState(),
    expectDefinitionRevision: (revision: number | undefined) =>
      queue.expectDefinitionRevision(revision),
    ensureEphemeralWorkingFile: async () => undefined,
    reopenRuntimeForContinuationIfNeeded: () => undefined,
    syncCurrentPromptFileFromQueue: () => undefined,
  };
  for (const method of [
    "replaceStepByKey",
    "insertWorkflowStepAfterIndex",
    "updateFinalStepInQueue",
    "updateWorkingFileProperties",
  ] as const) {
    instance[method] = (...args: unknown[]) =>
      (WorkflowInstance.prototype[method] as (...a: unknown[]) => unknown).call(
        instance,
        ...args
      );
  }
  (orchestrator as any).getInstanceForClient = () => instance;
  return queue;
}

/**
 * A draft lineage holding `steps`, promoted to a run (the RUN base most
 * projection suites open frames on). `wrapperId` is the carried `stepId` of
 * the step at `wrapperIndex`.
 */
export async function createRunParent(
  workspace: string,
  steps: WorkflowStep[],
  wrapperIndex: number
): Promise<{
  workflowKey: WorkflowKey;
  wrapperId: string;
  runAddress: Extract<WorkflowViewAddress, { kind: "run" }>;
  runPath: string;
  runRef: RunRef;
}> {
  const manager = (getSteps: () => WorkflowStep[], revision = 1) =>
    new WorkingFileManager({
      getWorkingFilePath: () => undefined,
      getSteps,
      getCurrentIndex: () => 0,
      getStatus: () => EXECUTION_STATES.IDLE,
      getDefinitionRevision: () => revision,
      setDefinitionRevision: () => undefined,
      getWorkflowName: () => "Parent",
      mergeDiskSteps: () => [],
      emitStateChange: () => undefined,
      getFinalStepRuntime: () => undefined,
      updateWorkflowProperty: () => undefined,
    });
  const created = await manager(() => steps).createWorkingFile(
    "parent",
    structuredClone(steps),
    workspace,
    "Parent"
  );
  const draft = await readWorkingFile(created.workingFilePath);
  const wrapperId = draft.steps![wrapperIndex]._runtime!.stepId!;
  const promoted = await manager(
    () => draft.steps ?? [],
    draft.definitionRevision ?? 1
  ).promoteToNewRun(workspace, created.workflowKey, Date.now());
  // A root run records the settings it started with, as a run a workflow
  // instance starts does (a root without one is a v0.13.0 tree to migrate).
  const run = await readWorkingFile(promoted.workingFilePath);
  await writeTrustedRunFile(
    promoted.workingFilePath,
    withSettingsSnapshot(run, captureRunSettingsSnapshot())
  );
  return {
    workflowKey: created.workflowKey,
    wrapperId,
    runAddress: {
      workflowKey: created.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: promoted.runRef,
    },
    runPath: promoted.workingFilePath,
    runRef: promoted.runRef,
  };
}
