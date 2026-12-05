import {
  HARNESS_IDS,
  HOOK_EVENT_NAMES,
  HOOK_EVENT_ORDER,
  type HarnessId,
  type HookEvent,
} from "../../../types/DashboardConstants";
import type { CtrlYokeNotificationSettings } from "../../../types/CtrlYokeSettings";

export interface AwaitingInputSource {
  event: HookEvent;
  notificationTypes?: string[];
}

/** Native hook source selected for the semantic awaitingInput notification. */
export const AWAITING_INPUT_SOURCES: Record<
  HarnessId,
  AwaitingInputSource | null
> = {
  [HARNESS_IDS.COPILOT_CLI]: {
    event: HOOK_EVENT_NAMES.NOTIFICATION,
    notificationTypes: ["permission_prompt", "elicitation_dialog"],
  },
  [HARNESS_IDS.CLAUDE_CLI]: {
    event: HOOK_EVENT_NAMES.NOTIFICATION,
    notificationTypes: ["permission_prompt", "elicitation_dialog"],
  },
  [HARNESS_IDS.QWEN_CLI]: {
    event: HOOK_EVENT_NAMES.NOTIFICATION,
    notificationTypes: ["permission_prompt"],
  },
  [HARNESS_IDS.CODEX_CLI]: { event: HOOK_EVENT_NAMES.PERMISSION_REQUEST },
  [HARNESS_IDS.OPENCODE_CLI]: { event: HOOK_EVENT_NAMES.PERMISSION_REQUEST },
  [HARNESS_IDS.ANTIGRAVITY_CLI]: null,
};

/**
 * Events that mean the AI is working again, so an awaiting-input state ends.
 * Every harness with an awaiting-input source exposes these events (OpenCode maps
 * `userPromptSubmit` to `session.status busy`). They are installed only to
 * reach the hook-artifact stream, never emitted as user notifications.
 */
export const AWAITING_INPUT_BUSY_EVENTS: readonly HookEvent[] = [
  HOOK_EVENT_NAMES.PRE_TOOL_USE,
  HOOK_EVENT_NAMES.POST_TOOL_USE,
  HOOK_EVENT_NAMES.USER_PROMPT_SUBMIT,
];

export interface HookNotificationPlan {
  installEvents: HookEvent[];
  emitRawEvents: HookEvent[];
  /** Install-only events that clear awaiting input; empty without a source. */
  busyEvents: HookEvent[];
  awaitingInput?: AwaitingInputSource;
}

/**
 * Serialize a source for CTRLYOKE_NOTIFY_AWAITING_INPUT. The hook scripts
 * parse `event:type1,type2` for notification filters and a bare `event` when
 * no notification-type filter is needed.
 */
export function serializeAwaitingInputRule(
  source: AwaitingInputSource
): string {
  return source.notificationTypes?.length
    ? `${source.event}:${source.notificationTypes.join(",")}`
    : source.event;
}

export function resolveHookNotificationPlan(
  harnessId: HarnessId,
  notificationSettings: Pick<CtrlYokeNotificationSettings, "events">,
  options: { hooksDisabled: boolean } = { hooksDisabled: false }
): HookNotificationPlan {
  const emitRawEvents = HOOK_EVENT_ORDER.filter(
    (event) => notificationSettings.events.hookEvents[event]
  );
  const source =
    !options.hooksDisabled && notificationSettings.events.awaitingInput
      ? (AWAITING_INPUT_SOURCES[harnessId] ?? undefined)
      : undefined;
  const installEventSet = new Set(emitRawEvents);
  if (!options.hooksDisabled && source) {
    installEventSet.add(source.event);
    for (const event of AWAITING_INPUT_BUSY_EVENTS) installEventSet.add(event);
  }

  return {
    installEvents: options.hooksDisabled
      ? []
      : HOOK_EVENT_ORDER.filter((event) => installEventSet.has(event)),
    emitRawEvents,
    busyEvents: source ? [...AWAITING_INPUT_BUSY_EVENTS] : [],
    ...(source ? { awaitingInput: source } : {}),
  };
}
