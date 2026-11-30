import * as fs from "fs/promises";
import * as os from "os";
import { WorkflowOrchestrator } from "../../core/WorkflowOrchestrator";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import type {
  WorkflowViewAddress,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import { MESSAGE_TYPES, RUNNER_IDS } from "../../types/DashboardConstants";
import type {
  InlineProjectionViewMessage,
  WorkflowDefinitionMutation,
} from "../../types/WebviewMessageTypes";
import { MockPlatform } from "./mockHarness";
import { NoopFileWatcherFactory } from "./NoopFileWatcherFactory";

/**
 * Shared scaffolding for the inline-projection suites: a real orchestrator on
 * a temp workspace, with its client view registries set directly.
 */
export function createInlineTestOrchestrator(
  workspace: string,
  hostInstanceId: string
): WorkflowOrchestrator {
  const orchestrator = new WorkflowOrchestrator({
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
