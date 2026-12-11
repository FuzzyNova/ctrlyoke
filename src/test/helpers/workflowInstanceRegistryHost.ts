import { DashboardBroadcastHub } from "../../ui/DashboardBroadcastHub";
import { CompositeUserFeedbackSink } from "../../core/CompositeUserFeedbackSink";
import { HarnessCapabilityRegistry } from "../../core/HarnessCapabilityRegistry";
import { IntegrationFactory } from "../../core/IntegrationFactory";
import {
  MockHarnessIntegration,
  MockIntegrationFactory,
  MockPlatform,
} from "./mockHarness";
import { RUNNER_IDS } from "../../types/DashboardConstants";
import type { WorkflowInstance } from "../../core/WorkflowInstance";
import type { WorkflowInstanceRegistryHost } from "../../core/orchestration/WorkflowInstanceRegistry";
import type { HarnessIntegration } from "../../core/HarnessIntegration";
import type {
  HarnessId,
  QueueState,
  RunnerHostIdentity,
  WorkflowSummary,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import type { ActiveTerminalWorkflowRef } from "../../types/WebviewMessageTypes";
import type { HarnessUsageSnapshot } from "../../types/UsageTypes";

/**
 * A fully-wired {@link WorkflowInstanceRegistryHost} for registry tests.
 *
 * The registry requires a host, by design: an optional host meant every
 * orchestrator call site needed a `hasHost()` fallback, which duplicated the
 * instance-construction wiring. Tests that only exercise viewer/address
 * bookkeeping still need the build-port members present, so they come from the
 * shared mocks rather than from casts.
 */
export class TestWorkflowInstanceRegistryHost implements WorkflowInstanceRegistryHost {
  readonly platform: MockPlatform;
  readonly dashboardBroadcast = new DashboardBroadcastHub();
  readonly dashboardSink = this.dashboardBroadcast;
  readonly integrationFactory: MockIntegrationFactory;
  /**
   * Every harness reads as installed at its `testedWith` version, so a prompt
   * step passes the compatibility preflight whatever CLIs this machine has.
   * The default registry probes the real CLIs: on CI, with none installed, a
   * child's prompt step failed preflight before it reached the mock harness.
   */
  readonly compatibilityRegistry = new HarnessCapabilityRegistry({
    sourceFactory: (harnessId) => {
      const provider = IntegrationFactory.createCapabilityProvider(harnessId);
      return {
        provider: {
          config: provider.config,
          capabilities: provider.capabilities,
          checkAvailability: async () => true,
          getVersion: async () => provider.config.versionPolicy.testedWith,
        },
      };
    },
  });
  readonly userFeedbackSink = new CompositeUserFeedbackSink([]);
  readonly currentWorkspaceFolderPath: string | undefined;
  readonly panelClientId = "panel";
  readonly runnerHostIdentity: RunnerHostIdentity = {
    runner: RUNNER_IDS.VSCODE,
    hostInstanceId: "test-host",
    pid: process.pid,
  };

  /** Records the calls a test may want to assert on. */
  readonly fired: (QueueState | undefined)[] = [];
  readonly synced: WorkflowInstance[] = [];
  readonly observed: WorkflowSummary[] = [];
  readonly acknowledged: {
    workflowId: string | null;
    address: WorkflowViewAddress | null;
  }[] = [];

  /**
   * `workspace` roots the instances the registry builds, for tests that run
   * them; `executionIntegration` receives every prompt they send.
   */
  constructor(
    workspace?: string,
    executionIntegration?:
      MockHarnessIntegration | (() => MockHarnessIntegration)
  ) {
    this.platform = new MockPlatform(workspace);
    this.integrationFactory = new MockIntegrationFactory(
      this.platform,
      executionIntegration
    );
    this.currentWorkspaceFolderPath = workspace;
  }

  resolveDetectorIntegration(_harnessOverride?: HarnessId): HarnessIntegration {
    return new MockHarnessIntegration(undefined, false);
  }
  propagateWorkflowNameToIntegrations(_name: string | undefined): void {}
  updateStatusBar(): void {}
  getStoredPanelSend(): ((message: unknown) => void) | undefined {
    return undefined;
  }
  async replayWorkflowStateTo(
    _workflowId: string,
    _send: (message: unknown) => void,
    _clientId: string
  ): Promise<void> {}
  async approvePendingWorkflowExternalRootsForClient(): Promise<string[]> {
    return [];
  }
  emitWorkflowExternalRootsApprovalState(): void {}
  async saveState(): Promise<void> {}
  ensureCoordinationWatchSession(_executionRoot: string): void {}
  getActiveWorkflowId(): string | null {
    return null;
  }
  fireActiveQueueStateChanged(state: QueueState | undefined): void {
    this.fired.push(state);
  }
  getActiveQueueState(): QueueState | undefined {
    return undefined;
  }
  getActiveTerminalWorkflowRefs(): ActiveTerminalWorkflowRef[] {
    return [];
  }
  getHarnessUsageSnapshots(): HarnessUsageSnapshot[] {
    return [];
  }
  async refreshHarnessUsage(_harnessId: HarnessId): Promise<void> {}
  async approveSecretGrantsForWorkflow(): Promise<void> {}
  syncExecutingRunViews(instance: WorkflowInstance): void {
    this.synced.push(instance);
  }
  observeWorkflowActivity(summary: WorkflowSummary): void {
    this.observed.push(summary);
  }
  acknowledgeWorkflowView(
    workflowId: string | null,
    address: WorkflowViewAddress | null
  ): void {
    this.acknowledged.push({ workflowId, address });
  }
}
