import type { BaseCliEvent } from "../shared/interfaces/ILogParser";
import {
  CODEX_EVENT_TYPES,
  CODEX_ITEM_TYPES,
  CODEX_PAYLOAD_TYPES,
} from "./CodexProtocolConstants";

interface CodexUserMessageEvent extends BaseCliEvent {
  payload?: Record<string, any>;
}

/**
 * Submitted text of a Codex user-message event, or undefined when the event is
 * not one. The text is empty for an image-only message.
 *
 * Codex records a submitted message as a completed `UserMessage` item. Older
 * supported releases wrote `event_msg:user_message` instead. Neither is written
 * for context Codex injects, which only appears as a `response_item`.
 */
export function readCodexUserMessage(event: BaseCliEvent): string | undefined {
  const { type, payload } = event as CodexUserMessageEvent;
  if (type !== CODEX_EVENT_TYPES.EVENT_MSG) {
    return undefined;
  }
  if (payload?.type === CODEX_PAYLOAD_TYPES.USER_MESSAGE) {
    return typeof payload.message === "string" ? payload.message.trim() : "";
  }
  if (
    payload?.type === CODEX_PAYLOAD_TYPES.ITEM_COMPLETED &&
    payload.item?.type === CODEX_ITEM_TYPES.USER_MESSAGE
  ) {
    const content: unknown = payload.item.content;
    return Array.isArray(content)
      ? content
          .map((block) => (typeof block?.text === "string" ? block.text : ""))
          .join("")
          .trim()
      : "";
  }
  return undefined;
}
