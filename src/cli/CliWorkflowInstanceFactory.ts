import {
  WorkflowInstance,
  type WorkflowInstanceExecutionOptions,
} from "../core/WorkflowInstance";
import type { IntegrationFactory } from "../core/IntegrationFactory";
import type { HarnessCapabilityRegistry } from "../core/HarnessCapabilityRegistry";
import type { PlatformAdapter } from "../platform/PlatformAdapter";
import type { UserFeedbackSink } from "../core/UserFeedbackSink";
import type { HarnessId, RunnerHostIdentity } from "../types/CtrlYokeTypes";
import type { HarnessIntegration } from "../core/HarnessIntegration";
import { mergeCliVarsIntoWorkflow } from "./CliVarOverrides";
import { RunTreeLockHosts } from "../core/orchestration/RunTreeLockHost";
import { Log } from "../utils/Log";
import type {
  SubWorkflowHost,
  SubWorkflowInstanceOptions,
} from "../types/SubWorkflowTypes";

export interface CliWorkflowInstanceDependencies {
  platform: PlatformAdapter;
  integrationFactory: IntegrationFactory;
  detectorIntegration: HarnessIntegration;
  workspaceFolderPath: string;
  hostCanProvidePty: boolean;
  supportsConcurrentInteractiveSessions: boolean;
  userFeedbackSink: UserFeedbackSink;
  runnerHostIdentity: RunnerHostIdentity;
  workflowSessionIdFromOverride: boolean;
  /**
   * The CLI's parsed `--var` overrides. Every file child applies them over its
   * own `vars` (D11), as the root run does. An inline child never does: it
   * inherits the parent's effective vars, which already include them.
   */
  cliVarOverrides?: Readonly<Record<string, string>>;
  compatibilityRegistry?: HarnessCapabilityRegistry;
  /**
   * The usage guard's quota reader (the stored provider snapshots; the CLI
   * never refreshes providers). Child instances get the same reader.
   */
  readHarnessQuota?: WorkflowInstanceExecutionOptions["readHarnessQuota"];
}

/**
 * The CLI process's run tree locks (design §7.2), shared by the top-level
 * instance and every child it launches. A CLI process executes one root at a
 * time, and that root's own lock already refuses a direct child continue
 * while it runs, so no resident check is needed here.
 */
export const cliRunTreeLockHosts = new RunTreeLockHosts();

/**
 * Release the run tree locks a command left behind (its timers too), when
 * it finishes or is interrupted. Idempotent; the hosts stay usable.
 */
export async function disposeCliRunTreeLockHosts(): Promise<void> {
  await cliRunTreeLockHosts
    .dispose()
    .catch((error: unknown) =>
      Log.warn("[CLI] failed to release the run tree locks:", error)
    );
}

export function createCliWorkflowInstance(
  dependencies: CliWorkflowInstanceDependencies,
  executionOptions: WorkflowInstanceExecutionOptions = {}
): WorkflowInstance {
  const {
    platform,
    integrationFactory,
    detectorIntegration,
    workspaceFolderPath,
    hostCanProvidePty,
    supportsConcurrentInteractiveSessions,
    userFeedbackSink,
    runnerHostIdentity,
    workflowSessionIdFromOverride,
    compatibilityRegistry,
    readHarnessQuota,
  } = dependencies;

  return new WorkflowInstance(
    platform,
    undefined,
    integrationFactory,
    (_harnessOverride?: HarnessId) => detectorIntegration,
    () => {},
    () => {},
    workspaceFolderPath,
    hostCanProvidePty,
    supportsConcurrentInteractiveSessions,
    compatibilityRegistry,
    userFeedbackSink,
    undefined,
    undefined,
    undefined,
    runnerHostIdentity,
    undefined,
    workflowSessionIdFromOverride,
    undefined,
    {
      runTreeLockHosts: cliRunTreeLockHosts,
      ...executionOptions,
      readHarnessQuota: executionOptions.readHarnessQuota ?? readHarnessQuota,
    }
  );
}

/**
 * What a CLI child instance is built with: the parent's dependencies, minus a
 * PTY for a concurrent child (R5) and minus the parent's `--session-id`
 * override, which applies to the top-level workflow only.
 */
export function resolveCliSubWorkflowInstanceConfig(
  dependencies: CliWorkflowInstanceDependencies,
  options: SubWorkflowInstanceOptions,
  subWorkflowHost: SubWorkflowHost
): {
  dependencies: CliWorkflowInstanceDependencies;
  executionOptions: WorkflowInstanceExecutionOptions;
} {
  const cliVarOverrides = dependencies.cliVarOverrides ?? {};
  return {
    dependencies: {
      ...dependencies,
      hostCanProvidePty: options.concurrent
        ? false
        : dependencies.hostCanProvidePty,
      workflowSessionIdFromOverride: false,
    },
    executionOptions: {
      prepareParsedWorkflow: (workflow) =>
        mergeCliVarsIntoWorkflow(workflow, cliVarOverrides),
      subWorkflowHost,
      ancestorPaths: options.ancestorPaths,
    },
  };
}

export function createCliSubWorkflowInstance(
  dependencies: CliWorkflowInstanceDependencies,
  options: SubWorkflowInstanceOptions,
  subWorkflowHost: SubWorkflowHost
): WorkflowInstance {
  const config = resolveCliSubWorkflowInstanceConfig(
    dependencies,
    options,
    subWorkflowHost
  );
  return createCliWorkflowInstance(
    config.dependencies,
    config.executionOptions
  );
}
