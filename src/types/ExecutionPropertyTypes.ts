import type { ConditionPresetUnresolvedReason } from "./ConditionPresetResolver";
import type {
  EndCondition,
  ErrorBehavior,
  McpServerConfig,
  PreCondition,
  PriorContext,
  UserHookConfig,
} from "./CtrlYokeTypes";
import type {
  ExecutionMode,
  HarnessId,
  CtrlYokeMcpMode,
  PermissionMode,
  HeadlessApprovalPolicy,
} from "./DashboardConstants";
import type {
  PriorContextDetail,
  SandboxMode,
  SandboxRequest,
} from "./DashboardConstants";

/** Unified permission mode used by harness adapters and authored workflows. */
export type ToolPermissionMode = PermissionMode;

/** Resolved permission configuration passed to a harness adapter. */
export interface ToolPermissionConfig {
  mode: ToolPermissionMode;
  allowedTools: string[];
  deniedTools: string[];
  headlessApprovals?: HeadlessApprovalPolicy;
  headlessApprovalTimeoutSec?: number;
}

/** Execution properties after prompt/workflow/default resolution. */
export interface ResolvedProperties {
  harness: HarnessId;
  model: string;
  executionMode: ExecutionMode;
  /** Internal marker for skill-mode ctrlyoke-MCP replacement behavior. */
  ctrlyokeMcpMode?: CtrlYokeMcpMode;
  agent?: string;
  skills?: string[];
  secrets?: string[];
  resumeSession: boolean;
  mcpServers: (string | McpServerConfig)[] | null;
  hooks: UserHookConfig[] | null;
  sessionId?: string | number;
  endCondition?: EndCondition;
  preCondition?: PreCondition;
  unresolvedConditions?: Partial<
    Record<
      "endCondition" | "preCondition",
      {
        reason: ConditionPresetUnresolvedReason;
        message: string;
      }
    >
  >;
  priorContext?: PriorContext;
  priorContextDetail?: PriorContextDetail;
  additionalArgs?: string;
  toolPermissions: ToolPermissionConfig | null;
  /** `true` on, `false` off, `null` (or undefined) passes no sandbox flags. */
  sandbox?: SandboxRequest;
  /**
   * How strict `sandbox: true` is; resolves step → workflow →
   * `defaults.sandboxMode`. The resolver always sets it; undefined means
   * `workspace-write`.
   */
  sandboxMode?: SandboxMode;
  /** Requested reasoning level; null passes nothing to the harness. */
  reasoningEffort?: string | null;
  errorBehavior?: ErrorBehavior;
}
