import { RangeSetBuilder, StateEffect, Transaction } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type PluginValue,
  type ViewUpdate,
} from "@codemirror/view";
import {
  ATTACHING_FILE_PLACEHOLDER,
  BOOLEAN_STRING_VALUES,
  CAPTURING_OUTPUT_PLACEHOLDER,
  MESSAGE_TYPES,
  PASTING_IMAGE_PLACEHOLDER,
  PENDING_ATTACHMENT_TIMEOUT_MS,
  USER_FEEDBACK_SEVERITY,
} from "@root/types/DashboardConstants";
import {
  buildDirectoryReference,
  buildFileReference,
} from "@root/utils/ContextReferenceBuilder";
import { isFileDragEvent } from "@utils/fileDrag";
import { notifyUser } from "@utils/notifyUser";

/**
 * Files the extension host is still saving for a prompt (a pasted image, an
 * output snapshot, a dropped file). Each one stands in the text as a placeholder carrying its
 * own ID, e.g. `[Pasting image… 0412345678]`, which editors draw as a chip.
 *
 * The ID is what ties a reply to its place in the text. A reply is applied to
 * whichever editor shows that placeholder, whenever it shows it, so nothing
 * here depends on which prompt, step or workflow the editor had open when the
 * save began. (Matching on that identity is what once left a placeholder stuck
 * for good: a reconnect gave the same draft a new identity mid-upload.)
 */

interface PendingAttachmentKind {
  placeholder: string;
  replyTypes: readonly string[];
  icon: string;
  savingLabel: string;
  savedLabel: string;
  interruptedLabel: string;
  interruptedTitle: string;
  failedMessage: string;
  timedOutMessage: string;
  stillSavingMessage: string;
}

const IMAGE_KIND: PendingAttachmentKind = {
  placeholder: PASTING_IMAGE_PLACEHOLDER,
  replyTypes: [MESSAGE_TYPES.PASTED_IMAGE_SAVED],
  icon: "file-media",
  savingLabel: "Pasting image…",
  savedLabel: "Image saved",
  interruptedLabel: "Image not saved",
  interruptedTitle:
    "This image was not saved. Delete this and paste the image again.",
  failedMessage: "Failed to save pasted image",
  timedOutMessage: "The pasted image could not be saved. Paste it again.",
  stillSavingMessage:
    "An image is still being saved. Wait for it to finish, or delete it from the prompt.",
};

const OUTPUT_KIND: PendingAttachmentKind = {
  placeholder: CAPTURING_OUTPUT_PLACEHOLDER,
  replyTypes: [MESSAGE_TYPES.OUTPUT_SNAPSHOT_SAVED],
  icon: "output",
  savingLabel: "Capturing output…",
  savedLabel: "Output saved",
  interruptedLabel: "Output not saved",
  interruptedTitle:
    "This output was not saved. Delete this and pick the output again.",
  failedMessage: "Failed to save output snapshot",
  timedOutMessage: "The output snapshot could not be saved. Pick it again.",
  stillSavingMessage:
    "Output is still being saved. Wait for it to finish, or delete it from the prompt.",
};

const FILE_KIND: PendingAttachmentKind = {
  placeholder: ATTACHING_FILE_PLACEHOLDER,
  replyTypes: [
    MESSAGE_TYPES.DROPPED_FILE_SAVED,
    MESSAGE_TYPES.DROPPED_URI_RESOLVED,
  ],
  icon: "file",
  savingLabel: "Attaching file…",
  savedLabel: "File attached",
  interruptedLabel: "File not attached",
  interruptedTitle:
    "This file was not attached. Delete this and drop the file again.",
  failedMessage: "Failed to attach the dropped file",
  timedOutMessage: "The dropped file could not be attached. Drop it again.",
  stillSavingMessage:
    "A file is still being attached. Wait for it to finish, or delete it from the prompt.",
};

const KINDS = [IMAGE_KIND, OUTPUT_KIND, FILE_KIND];

const ATTACHMENT_STATES = {
  SAVING: "saving",
  /** Saved, but the editor showing it cannot be edited right now. */
  SAVED: "saved",
  /** No save is running for it, e.g. the page reloaded during the upload. */
  INTERRUPTED: "interrupted",
} as const;
type AttachmentState =
  (typeof ATTACHMENT_STATES)[keyof typeof ATTACHMENT_STATES];

interface PendingAttachment {
  kind: PendingAttachmentKind;
  seq: number;
  /** Sends the request again; undefined once settled, which frees the image. */
  resend?: () => void;
  timer?: ReturnType<typeof setInterval>;
  /** Text that takes the placeholder's place; empty when the save failed. */
  replacement?: string;
  /** The replacement has been written into a document at least once. */
  applied: boolean;
}

const TIMEOUT_TICKS = 10;
const ID_LENGTH = 10;

const attachments = new Map<string, PendingAttachment>();
const settledListeners = new Set<() => void>();
// One sequence space for every kind, so a reply only ever matches one request.
let lastSeq = 0;
let listeningForReplies = false;

function placeholderPrefix(kind: PendingAttachmentKind): string {
  return `${kind.placeholder.slice(0, -1)} `;
}

/** Digits only, so the spell checker never flags part of an ID. */
function createPlaceholder(kind: PendingAttachmentKind): string {
  const digits = Array.from(
    crypto.getRandomValues(new Uint8Array(ID_LENGTH)),
    (byte) => byte % 10
  ).join("");
  return `${placeholderPrefix(kind)}${digits}]`;
}

interface PlaceholderMatch {
  kind: PendingAttachmentKind;
  placeholder: string;
  from: number;
  to: number;
}

function findPlaceholders(text: string): PlaceholderMatch[] {
  const matches: PlaceholderMatch[] = [];
  for (const kind of KINDS) {
    const prefix = placeholderPrefix(kind);
    let from = text.indexOf(prefix);
    while (from !== -1) {
      const to = from + prefix.length + ID_LENGTH + 1;
      const placeholder = text.slice(from, to);
      if (/^\d+\]$/.test(placeholder.slice(prefix.length))) {
        matches.push({ kind, placeholder, from, to });
      }
      from = text.indexOf(prefix, from + prefix.length);
    }
  }
  return matches.sort((left, right) => left.from - right.from);
}

/** True while prompt text still contains a file/image/output placeholder. */
export function hasPendingAttachmentPlaceholders(text: string): boolean {
  return findPlaceholders(text).length > 0;
}

function attachmentState(placeholder: string): AttachmentState {
  const attachment = attachments.get(placeholder);
  if (!attachment) return ATTACHMENT_STATES.INTERRUPTED;
  return attachment.replacement === undefined
    ? ATTACHMENT_STATES.SAVING
    : ATTACHMENT_STATES.SAVED;
}

function settle(attachment: PendingAttachment, replacement: string): void {
  if (attachment.replacement !== undefined) return;
  clearInterval(attachment.timer);
  attachment.timer = undefined;
  attachment.resend = undefined;
  attachment.replacement = replacement;
  for (const listener of [...settledListeners]) listener();
}

function fail(attachment: PendingAttachment, message: string): void {
  if (attachment.replacement !== undefined) return;
  settle(attachment, "");
  notifyUser(message, USER_FEEDBACK_SEVERITY.ERROR);
}

function handleReply(event: MessageEvent): void {
  const message = event.data as {
    type?: string;
    seq?: number;
    relativePath?: string;
    isDirectory?: boolean;
    error?: string;
  } | null;
  const type = message?.type;
  if (!type || !KINDS.some((kind) => kind.replyTypes.includes(type))) return;
  for (const attachment of attachments.values()) {
    if (
      attachment.seq !== message.seq ||
      !attachment.kind.replyTypes.includes(type)
    ) {
      continue;
    }
    if (message.relativePath) {
      // Trailing space terminates the @ref token so the user can keep typing.
      const buildReference = message.isDirectory
        ? buildDirectoryReference
        : buildFileReference;
      settle(attachment, `${buildReference(message.relativePath)} `);
    } else {
      fail(attachment, message.error || attachment.kind.failedMessage);
    }
    return;
  }
}

/**
 * Gives up after PENDING_ATTACHMENT_TIMEOUT_MS of connected, running time. It
 * counts ticks rather than comparing clocks, so neither a dropped connection
 * nor a phone that suspended the page uses up the allowance.
 */
function startTimeout(attachment: PendingAttachment): void {
  clearInterval(attachment.timer);
  let ticks = 0;
  attachment.timer = setInterval(() => {
    if (window.__ctrlyokeTransportConnected === false) return;
    if (++ticks >= TIMEOUT_TICKS) {
      fail(attachment, attachment.kind.timedOutMessage);
    }
  }, PENDING_ATTACHMENT_TIMEOUT_MS / TIMEOUT_TICKS);
}

function beginAttachment(
  kind: PendingAttachmentKind,
  createResend: (
    seq: number,
    onError: (message: string) => void
  ) => { send: () => void; resend: () => void }
): string {
  if (!listeningForReplies) {
    listeningForReplies = true;
    window.addEventListener("message", handleReply);
  }
  const placeholder = createPlaceholder(kind);
  const attachment: PendingAttachment = {
    kind,
    seq: ++lastSeq,
    applied: false,
  };
  attachments.set(placeholder, attachment);
  const { send, resend } = createResend(attachment.seq, (message) =>
    fail(attachment, message)
  );
  attachment.resend = resend;
  startTimeout(attachment);
  send();
  return placeholder;
}

/**
 * Starts saving a pasted image and returns the placeholder to insert for it.
 * `send` may run again after a reconnect: attachments are stored by content
 * hash, so a repeated save is harmless.
 */
export function beginImageAttachment(
  send: (seq: number, onError: (message: string) => void) => void
): string {
  return beginAttachment(IMAGE_KIND, (seq, onError) => {
    const post = () => send(seq, onError);
    return { send: post, resend: post };
  });
}

/**
 * Starts attaching a dropped file or URI and returns the placeholder to insert.
 * Like an image save, `send` is harmless to repeat after a reconnect.
 */
export function beginFileAttachment(
  send: (seq: number, onError: (message: string) => void) => void
): string {
  return beginAttachment(FILE_KIND, (seq, onError) => {
    const post = () => send(seq, onError);
    return { send: post, resend: post };
  });
}

/** Starts saving an output snapshot and returns the placeholder to insert. */
export function beginOutputAttachment(send: (seq: number) => void): string {
  return beginAttachment(OUTPUT_KIND, (seq) => {
    // The host hands out each capture once, so asking twice for one it already
    // received fails. Repeat only a request that cannot have left the page.
    let dropped = false;
    const post = () => {
      dropped = window.__ctrlyokeTransportConnected === false;
      send(seq);
    };
    return {
      send: post,
      resend: () => {
        if (dropped) post();
      },
    };
  });
}

/**
 * Repeats every unanswered save. The hosted dashboard drops whatever is sent
 * while its socket is down, and a reply can be lost the same way, so this runs
 * after each reconnect.
 */
export function resendPendingAttachments(): void {
  for (const attachment of attachments.values()) {
    if (!attachment.resend) continue;
    startTimeout(attachment);
    attachment.resend();
  }
}

/**
 * Whether `text` can be sent to an agent. If it still holds a placeholder, the
 * agent would get that instead of the file, so this tells the user and returns
 * false.
 */
export function confirmAttachmentsReady(text: string): boolean {
  const [match] = findPlaceholders(text);
  if (!match) return true;
  notifyUser(
    attachmentState(match.placeholder) === ATTACHMENT_STATES.INTERRUPTED
      ? match.kind.interruptedTitle
      : match.kind.stillSavingMessage,
    USER_FEEDBACK_SEVERITY.WARNING
  );
  return false;
}

class PendingAttachmentWidget extends WidgetType {
  constructor(
    private readonly placeholder: string,
    private readonly kind: PendingAttachmentKind,
    private readonly state: AttachmentState
  ) {
    super();
  }

  // Equal widgets keep their DOM, so typing never restarts the animation.
  eq(other: PendingAttachmentWidget): boolean {
    return other.placeholder === this.placeholder && other.state === this.state;
  }

  ignoreEvent(event: Event): boolean {
    return !isFileDragEvent(event);
  }

  toDOM(): HTMLElement {
    const chip = document.createElement("span");
    chip.className = "atomic-reference-chip pending-attachment-chip";
    chip.dataset.state = this.state;
    let text = this.kind.savingLabel;
    if (this.state === ATTACHMENT_STATES.SAVED) {
      text = this.kind.savedLabel;
    } else if (this.state === ATTACHMENT_STATES.INTERRUPTED) {
      text = this.kind.interruptedLabel;
      chip.title = this.kind.interruptedTitle;
      chip.setAttribute("data-invalid", BOOLEAN_STRING_VALUES.TRUE);
    }
    const icon = document.createElement("span");
    icon.className = `atomic-reference-chip-icon codicon codicon-${this.kind.icon}`;
    icon.setAttribute("aria-hidden", BOOLEAN_STRING_VALUES.TRUE);
    const label = document.createElement("span");
    label.className = "atomic-reference-chip-label";
    label.textContent = text;
    chip.append(icon, label);
    return chip;
  }
}

const attachmentStateChanged = StateEffect.define<void>();

function buildDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (const match of findPlaceholders(view.state.doc.toString())) {
    builder.add(
      match.from,
      match.to,
      Decoration.replace({
        widget: new PendingAttachmentWidget(
          match.placeholder,
          match.kind,
          attachmentState(match.placeholder)
        ),
      })
    );
  }
  return builder.finish();
}

/**
 * Draws each placeholder as one chip that the caret skips and Backspace
 * removes whole, and swaps it for the file reference once its save settles.
 * `isReadOnly` covers an editor that is locked without its state being
 * read-only; call {@link applySettledAttachments} when it unlocks.
 */
export function createPendingAttachmentExtension(
  isReadOnly: () => boolean = () => false
) {
  return ViewPlugin.fromClass(
    class implements PluginValue {
      decorations: DecorationSet;
      private destroyed = false;
      private applyQueued = false;
      /** Placeholders an undo brought back after their reference was written. */
      private readonly undone = new Set<string>();

      constructor(private readonly view: EditorView) {
        this.decorations = buildDecorations(view);
        settledListeners.add(this.applySettled);
        this.queueApply();
      }

      update(update: ViewUpdate) {
        const stateChanged = update.transactions.some((transaction) =>
          transaction.effects.some((effect) =>
            effect.is(attachmentStateChanged)
          )
        );
        if (!update.docChanged && !stateChanged) return;
        this.decorations = buildDecorations(update.view);
        if (!update.docChanged) return;
        if (
          update.transactions.some((transaction) =>
            transaction.isUserEvent("undo")
          )
        ) {
          for (const { placeholder } of findPlaceholders(
            update.state.doc.toString()
          )) {
            if (attachments.get(placeholder)?.applied) {
              this.undone.add(placeholder);
            }
          }
        }
        this.queueApply();
      }

      destroy() {
        this.destroyed = true;
        settledListeners.delete(this.applySettled);
      }

      // A view cannot be changed from inside its own update.
      private queueApply() {
        if (this.applyQueued) return;
        const hasSettled = findPlaceholders(
          this.view.state.doc.toString()
        ).some(
          ({ placeholder }) =>
            attachments.get(placeholder)?.replacement !== undefined
        );
        if (!hasSettled) return;
        this.applyQueued = true;
        queueMicrotask(() => {
          this.applyQueued = false;
          this.applySettled();
        });
      }

      readonly applySettled = () => {
        if (this.destroyed) return;
        const settled = findPlaceholders(
          this.view.state.doc.toString()
        ).flatMap(({ placeholder, from, to }) => {
          const attachment = attachments.get(placeholder);
          return attachment?.replacement === undefined
            ? []
            : [{ attachment, placeholder, from, to }];
        });
        if (settled.length === 0) return;
        if (this.view.state.readOnly || isReadOnly()) {
          this.view.dispatch({ effects: attachmentStateChanged.of(undefined) });
          return;
        }
        const changes = settled.map(({ attachment, placeholder, from, to }) => {
          // Undoing past the finished paste removes the image. Writing the
          // reference again would make the paste impossible to undo.
          const insert = this.undone.delete(placeholder)
            ? ""
            : attachment.replacement;
          attachment.applied = true;
          return { from, to, insert };
        });
        // Undoing a written reference brings its placeholder back, which the
        // `undone` branch above then clears. Clearing is not itself undoable.
        this.view.dispatch({
          changes,
          annotations: Transaction.addToHistory.of(
            changes.some(({ insert }) => insert !== "")
          ),
        });
      };
    },
    {
      decorations: (plugin) => plugin.decorations,
      provide: (plugin) =>
        EditorView.atomicRanges.of(
          (view) => view.plugin(plugin)?.decorations ?? Decoration.none
        ),
    }
  );
}

/** Applies saves that finished while an editor was locked. */
export function applySettledAttachments(): void {
  for (const listener of [...settledListeners]) listener();
}
