/**
 * The answer to `COPY_INLINE_DEFINITION` (**Copy from existing…** / **Inline a
 * copy**). The store drops an answer that is not the awaited request, or that
 * arrives after the editor or the viewed address moved on.
 */
import { MESSAGE_TYPES } from "@root/types/DashboardConstants";
import type {
  InlineCopySourceLoadedMessage,
  InlineDefinitionExtractedMessage,
  InlineDefinitionCopiedMessage,
} from "@root/types/WebviewMessageTypes";
import { useInlineCopyStore } from "@store/inlineCopyStore";
import { useInlineExtractStore } from "@store/inlineExtractStore";
import type { MessageHandlerMap } from "./inboundMessageRouter";

export function registerInlineCopyHandlers(handlers: MessageHandlerMap): void {
  handlers[MESSAGE_TYPES.INLINE_DEFINITION_EXTRACTED] = (
    message: InlineDefinitionExtractedMessage
  ) => useInlineExtractStore.getState().resolve(message);
  handlers[MESSAGE_TYPES.INLINE_COPY_SOURCE_LOADED] = (
    message: InlineCopySourceLoadedMessage
  ) => useInlineCopyStore.getState().resolveSource(message);
  handlers[MESSAGE_TYPES.INLINE_DEFINITION_COPIED] = (
    message: InlineDefinitionCopiedMessage
  ) => useInlineCopyStore.getState().resolve(message);
}
