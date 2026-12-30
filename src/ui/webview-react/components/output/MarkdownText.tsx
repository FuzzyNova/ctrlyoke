import React, {
  memo,
  useMemo,
  useState,
  useCallback,
  useRef,
  useEffect,
} from "react";
import {
  CodeBlockCopyButton,
  Streamdown,
  defaultRemarkPlugins,
} from "streamdown";
import type { ControlsConfig } from "streamdown";
import mermaid from "mermaid";
import { findAndReplace } from "mdast-util-find-and-replace";
import { visit } from "unist-util-visit";
import { visitParents } from "unist-util-visit-parents";
import { toString as mdastToString } from "mdast-util-to-string";
import type { Root, Text } from "mdast";
import type { Pluggable, PluginTuple } from "unified";
import { openFile } from "@messaging/sendMessage";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { MESSAGE_TYPES } from "../../types/messages";
import { WebviewLog } from "@utils/logger";
import {
  highlightCodeText,
  injectFindHighlightStyles,
  injectSyntaxHighlightStyles,
  renderHighlightedCode,
  type CodeFindHighlight,
} from "@utils/syntaxHighlighting";
import {
  createFileReferenceChip,
  findAtomicReferences,
  referenceBasename,
  type AtomicReferenceChip as AtomicReferenceDescriptor,
} from "@utils/atomicReferences";
import {
  ATOMIC_REFERENCE_KINDS,
  isImageRefPath,
  isLightThemeKind,
} from "@root/types/DashboardConstants";
import { themeKindFromBodyClasses } from "@utils/themeKind";
import { asAtomicReferenceKind } from "@utils/contextReferenceActions";
import { AtomicReferenceChip } from "./AtomicReferenceChip";
import { ContextReference } from "./ContextReference";
import type { RowFindDecoration } from "@utils/outputFind";
import {
  FILE_EXTENSIONS,
  SEP,
  normalizeCodexAbsPath,
} from "@utils/filePathPatterns";
import { resolveDocumentRelativePath } from "@utils/documentRelativePath";
import { Icon } from "../shared/Icon";
import { parseFilePathAndLine } from "@utils/markdownFilePaths";
import {
  useFileReferenceDrag,
  fileReferenceForDrag,
} from "@utils/fileReferenceDrag";
import { useSettingsStore } from "@store/settingsStore";
import { getErrorMessage } from "@root/utils/ErrorUtils";
import { escapeRegExp } from "@root/utils/TextUtils";

const MARKDOWN_NODE_TYPES = {
  LINK: "link",
  TEXT: "text",
  HTML: "html",
  BLOCKQUOTE: "blockquote",
} as const;

/** Custom element {@link remarkBlockquoteCopySource} puts first in a blockquote. */
const BLOCKQUOTE_COPY_TAG = "blockquote-copy";

/**
 * Prop the `pre` renderer sets on its `code` child. A fence with no language
 * has no `language-*` class, so this is what tells it apart from inline code.
 */
const CODE_BLOCK_MARKER = "data-block";

/** Key of the remark-gfm entry in streamdown's `defaultRemarkPlugins`. */
const STREAMDOWN_GFM_PLUGIN_KEY = "gfm";

// These one-code-unit sentinels keep emphasis markers inside a reference from
// being parsed as Markdown without shifting any source ranges. A remark plugin
// restores them after inline parsing, before the reference plugins run.
const REFERENCE_UNDERSCORE_SENTINEL = "\uE000";
const REFERENCE_ASTERISK_SENTINEL = "\uE001";

/** Raw-HTML elements a remark plugin emits for a reference with a source range. */
const RANGED_REFERENCE_ELEMENT_PATTERN =
  /^<(?:context-ref|file-ref|image-ref)\b[^>]*\sdata-ref-start="(\d+)"[^>]*\sdata-ref-end="(\d+)"/;

const MERMAID_RENDER_STATES = {
  RENDERING: "rendering",
  DONE: "done",
  ERROR: "error",
} as const;

type MermaidRenderState =
  (typeof MERMAID_RENDER_STATES)[keyof typeof MERMAID_RENDER_STATES];

// Ensure the shared VS Code-themed syntax/find-highlight styles are in <head>.
injectSyntaxHighlightStyles();
injectFindHighlightStyles();

// ── File-link detection ────────────────────────────────────────────────────

/**
 * Matches workspace-relative or absolute file paths that end with a
 * recognized extension. Five alternatives:
 *   1. Windows absolute   – C:\path\to\file.ts  or  C:/path/to/file.ts
 *                           Also handles escaped double-backslashes (C:\\path)
 *                           output by some harnesses on Windows.
 *   2. Codex pseudo-abs    – /abs/path/c:/path/file.ts
 *   3. Slash drive abs     – /c:/path/file.ts
 *   4. Explicitly relative – ./path/file.ts  or  ../path/file.ts
 *   5. Bare relative       – src/path/file.ts  (lowercase start, ≥1 slash)
 *
 * Single-segment names like "file.ts" (no separator) are intentionally
 * excluded to avoid false positives in plain prose.
 */
const FILE_PATH_SOURCE =
  "(?:" +
  "[A-Za-z]:" +
  SEP + // 1. Windows absolute  C:\  or  C:/  or  C:\\
  "|" +
  "/abs/path/" +
  "[A-Za-z]:/" + // 2. Codex pseudo-absolute /abs/path/c:/
  "|" +
  "/" +
  "[A-Za-z]:/" + // 3. Slash-prefixed Windows absolute /c:/
  "|" +
  "\\.{1,2}" +
  SEP + // 4. Relative prefix   ./   or  ../
  "|" +
  "[a-z][\\w-]*" +
  SEP + // 5. Bare relative      src/  lib/  …
  ")" +
  "(?:[\\w.\\-]+" +
  SEP +
  ")*" + // Zero or more inner directory segments
  "[\\w.\\-]+" + // Final filename base
  "\\.(?:" +
  FILE_EXTENSIONS +
  ")\\b"; // Extension (required)

/** Options for the plugins that turn local paths into openable elements. */
interface LocalPathOptions {
  /** See {@link MarkdownTextProps.documentPath}. */
  documentPath?: string;
}

/**
 * Open target of a path found in prose. Only an explicit `./` or `../` is
 * relative to the document; a bare `src/foo.ts` names a workspace path.
 */
function resolveProsePath(path: string, documentPath?: string): string {
  return documentPath && /^\.\.?[/\\]/.test(path)
    ? resolveDocumentRelativePath(path, documentPath)
    : path;
}

/** Escapes HTML special characters for use in raw HTML node text content. */
function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function getNodeText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }

  if (Array.isArray(node)) {
    return node.map((item) => getNodeText(item)).join("");
  }

  if (React.isValidElement(node)) {
    return getNodeText((node.props as { children?: React.ReactNode }).children);
  }

  return "";
}

/**
 * Remark plugin that walks MDAST text nodes (outside code/links) and
 * converts recognised file path patterns into raw HTML `<file-ref>` nodes.
 *
 * Using a custom element instead of a `link` node bypasses rehype-sanitize
 * (which strips unrecognised URL schemes from `<a href>`) and rehype-harden
 * (which only processes `<a>` and `<img>` tags). The `allowedTags` prop on
 * `<Streamdown>` tells rehype-sanitize to keep `<file-ref path="…">`.
 */
function remarkFileLinks({ documentPath }: LocalPathOptions = {}) {
  return (tree: Root): undefined => {
    // Do this per text node rather than through findAndReplace so the original
    // source range survives the MDAST -> HAST transition. The range is later
    // projected against the row's authoritative find decorations.
    visitParents(tree, "text", (node, ancestors) => {
      const parent = ancestors[ancestors.length - 1];
      const index = parent ? (parent.children as unknown[]).indexOf(node) : -1;
      if (
        ancestors.some((ancestor) => ancestor.type === MARKDOWN_NODE_TYPES.LINK)
      ) {
        return;
      }
      if (!parent || typeof index !== "number" || !node.position) return;
      const value = node.value;
      const regex = new RegExp(FILE_PATH_SOURCE, "gi");
      const replacements: Array<Record<string, unknown>> = [];
      let cursor = 0;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(value))) {
        const raw = match[0];
        const normalized = normalizeCodexAbsPath(raw.replace(/\\{2,}/g, "\\"));
        const encoded = encodeURIComponent(
          resolveProsePath(normalized, documentPath)
        );
        const display = escapeHtml(normalized);
        const start = node.position.start.offset! + match.index;
        const end = start + raw.length;
        if (match.index > cursor) {
          replacements.push({
            type: "text",
            value: value.slice(cursor, match.index),
          });
        }
        replacements.push({
          type: "html",
          value: `<file-ref path="${encoded}" data-ref-start="${start}" data-ref-end="${end}" data-ref-source="${encodeURIComponent(raw)}" data-ref-label="${encodeURIComponent(normalized)}">${display}</file-ref>`,
        });
        cursor = match.index + raw.length;
      }
      if (replacements.length === 0) return;
      if (cursor < value.length) {
        replacements.push({ type: "text", value: value.slice(cursor) });
      }
      (parent.children as Array<unknown>).splice(index, 1, ...replacements);
      return index + replacements.length;
    });
  };
}

/**
 * Whether a parsed reference should become a `<context-ref>` in a reply: only
 * kinds that open something. Condition-output refs (`$endCondition:stdout`)
 * only mean something inside a retry prompt and have no open target. Secret
 * grants (`!NAME`) are skipped: a reply has no reason to cite one, and shouted
 * prose such as `!IMPORTANT` would otherwise become a link. Image `@` refs stay
 * plain text for {@link remarkImageRefs}, which renders a thumbnail.
 */
function isReplyContextReference(ref: AtomicReferenceDescriptor): boolean {
  const type = asAtomicReferenceKind(ref.attrs["data-type"]);
  if (!type || type === ATOMIC_REFERENCE_KINDS.SECRET) return false;
  return !(
    type === ATOMIC_REFERENCE_KINDS.FILE &&
    isImageRefPath(ref.attrs["data-path"] ?? "")
  );
}

/**
 * Keep Markdown emphasis parsing from splitting a context reference into
 * multiple text nodes. The replacements are one UTF-16 code unit each, so
 * mdast positions continue to address the original Markdown source.
 */
function shieldReferenceEmphasis(markdown: string): string {
  // findAtomicReferences already skips fenced blocks and inline code spans.
  const protectedRanges = findAtomicReferences(markdown).filter(
    isReplyContextReference
  );
  if (protectedRanges.length === 0) return markdown;

  const chars = markdown.split("");
  for (const { from, to } of protectedRanges) {
    for (let index = from; index < to; index += 1) {
      if (chars[index] === "_") chars[index] = REFERENCE_UNDERSCORE_SENTINEL;
      else if (chars[index] === "*") chars[index] = REFERENCE_ASTERISK_SENTINEL;
    }
  }
  return chars.join("");
}

/** Undo {@link shieldReferenceEmphasis}'s sentinels in a piece of text. */
function restoreReferenceSentinels(text: string): string {
  return text
    .split(REFERENCE_UNDERSCORE_SENTINEL)
    .join("_")
    .split(REFERENCE_ASTERISK_SENTINEL)
    .join("*");
}

/** Restore markers after Markdown has identified emphasis nodes. */
function remarkRestoreReferenceEmphasis() {
  return (tree: Root): undefined => {
    visit(tree, MARKDOWN_NODE_TYPES.TEXT, (node) => {
      node.value = restoreReferenceSentinels(node.value);
    });
  };
}

/**
 * Remark plugin that gives every outermost blockquote a copy button by
 * prepending a `<blockquote-copy>` element carrying the quote's own Markdown
 * with one level of `>` markers removed. Agents asked to "draft a reply I can
 * copy" answer in a blockquote, so what the button copies is that draft as
 * written, formatting included. The text rides on the element because the
 * source is only reachable here (see the offset note on
 * {@link remarkContextReferences}); offsets index `file.value`, which is the
 * current block in streaming mode and the whole reply in static mode.
 */
function remarkBlockquoteCopySource() {
  return (tree: Root, file?: { value?: unknown }): undefined => {
    const source = typeof file?.value === "string" ? file.value : "";
    if (!source) return;
    visitParents(tree, MARKDOWN_NODE_TYPES.BLOCKQUOTE, (node, ancestors) => {
      if (
        ancestors.some(
          (ancestor) => ancestor.type === MARKDOWN_NODE_TYPES.BLOCKQUOTE
        )
      ) {
        return;
      }
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start === undefined || end === undefined) return;
      const text = restoreReferenceSentinels(source.slice(start, end))
        .split("\n")
        .map((line) => line.replace(/^[ \t]*> ?/, ""))
        .join("\n")
        .trim();
      if (!text) return;
      node.children.unshift({
        type: MARKDOWN_NODE_TYPES.HTML,
        value: `<${BLOCKQUOTE_COPY_TAG} data-copy-source="${encodeURIComponent(text)}"></${BLOCKQUOTE_COPY_TAG}>`,
      } as (typeof node.children)[number]);
    });
  };
}

/**
 * Remark plugin that turns ctrlyoke context references in reply text
 * (`@file`, `@dir/`, `#selection:`, `#sym:`, `~git`, `$step:`/`$previous`,
 * `/skill:`, `/mcp:`) into `<context-ref>` elements, so an
 * agent can cite them in a summary and the output pane links them exactly as it
 * does in an echoed prompt. Parsing is `findAtomicReferences`, the same parser
 * the prompt editor and echoed prompts use.
 *
 * Runs before {@link remarkFileLinks}, so `@src/foo.ts` is claimed whole rather
 * than leaving a stray `@` before a bare-path link. Bare paths are not ctrlyoke
 * syntax and keep flowing to `remarkFileLinks` unchanged.
 *
 * The raw token travels in `data-ref-source` rather than being sliced back out
 * of the Markdown later: in streaming mode each block is parsed on its own, so
 * a node's offsets are block-relative and only line up with the whole reply in
 * static (find) mode — the only mode in which find decorations exist.
 */
function remarkContextReferences() {
  return (tree: Root, file?: { value?: unknown }): undefined => {
    const source = typeof file?.value === "string" ? file.value : "";
    const sourceForSearch = restoreReferenceSentinels(source);
    visitParents(tree, MARKDOWN_NODE_TYPES.TEXT, (node, ancestors) => {
      if (
        ancestors.some((ancestor) => ancestor.type === MARKDOWN_NODE_TYPES.LINK)
      ) {
        return;
      }
      const parent = ancestors[ancestors.length - 1];
      if (!parent || !node.position) return;
      const index = (parent.children as unknown[]).indexOf(node);
      const refs = findAtomicReferences(node.value).filter(
        isReplyContextReference
      );
      if (refs.length === 0) return;

      const nodeStart = node.position.start.offset ?? 0;
      const replacements: Array<Record<string, unknown>> = [];
      let cursor = 0;
      let previousEnd = nodeStart;
      for (const ref of refs) {
        const raw = node.value.slice(ref.from, ref.to);
        // A text node's value is unescaped, so an escape earlier in the node
        // shifts its offsets against the source; re-anchor on the raw token.
        let start = nodeStart + ref.from;
        if (
          source &&
          sourceForSearch.slice(start, start + raw.length) !== raw
        ) {
          const found = sourceForSearch.indexOf(
            raw,
            Math.max(nodeStart, previousEnd)
          );
          if (found >= 0) start = found;
        }
        if (ref.from > cursor) {
          replacements.push({
            type: MARKDOWN_NODE_TYPES.TEXT,
            value: node.value.slice(cursor, ref.from),
          });
        }
        replacements.push({
          type: MARKDOWN_NODE_TYPES.HTML,
          value: `<context-ref data-ref-source="${encodeURIComponent(raw)}" data-ref-start="${start}" data-ref-end="${start + raw.length}">${escapeHtml(raw)}</context-ref>`,
        });
        cursor = ref.to;
        previousEnd = start + raw.length;
      }
      if (cursor < node.value.length) {
        replacements.push({
          type: MARKDOWN_NODE_TYPES.TEXT,
          value: node.value.slice(cursor),
        });
      }
      (parent.children as Array<unknown>).splice(index, 1, ...replacements);
      return index + replacements.length;
    });
  };
}

/**
 * Image extensions rendered as inline thumbnails (kept in sync with
 * IMAGE_REF_EXTENSIONS in DashboardConstants). `jpe?g` covers jpg/jpeg.
 */
const IMAGE_EXTENSIONS = "png|jpe?g|gif|webp";

/**
 * Matches image paths (including pasted `@`-references) in AI/prompt text.
 * Mirrors FILE_PATH_SOURCE but (a) targets image extensions, (b) accepts an
 * optional leading `@` so a pasted `@relativePath.png` reference is consumed
 * whole, and (c) allows a leading dot-directory segment (e.g. `.ctrlyoke/…`)
 * so committed attachment refs are captured with their full workspace-relative
 * path rather than losing the leading `.ctrlyoke`.
 */
const IMAGE_PATH_SOURCE =
  "@?" +
  "(?:" +
  "[A-Za-z]:" +
  SEP + // Windows absolute
  "|" +
  "\\.{1,2}" +
  SEP + // ./ or ../
  "|" +
  "\\.?[a-zA-Z][\\w-]*" +
  SEP + // dir/ or .dotdir/ (handles .ctrlyoke/)
  ")" +
  "(?:[\\w.\\-]+" +
  SEP +
  ")*" + // inner directory segments
  "[\\w.\\-]+" + // filename base
  "\\.(?:" +
  IMAGE_EXTENSIONS +
  ")\\b";

/**
 * Remark plugin that converts recognised image paths into `<image-ref>` nodes,
 * the image sibling of `remarkFileLinks`'s `<file-ref>`. Kept as a real element
 * (not an `<img>`) so it survives rehype-sanitize/rehype-harden — a raw `<img>`
 * pointing at an AI-supplied URL is exactly the tracking-pixel/exfiltration
 * vector those passes strip. The actual pixels load only after the extension
 * host resolves the path to a scoped webview URI (see {@link ImageRefThumbnail}).
 */
function remarkImageRefs({ documentPath }: LocalPathOptions = {}) {
  return (tree: Root): undefined => {
    visitParents(tree, "text", (node, ancestors) => {
      const parent = ancestors[ancestors.length - 1];
      const index = parent ? (parent.children as unknown[]).indexOf(node) : -1;
      if (
        ancestors.some((ancestor) => ancestor.type === MARKDOWN_NODE_TYPES.LINK)
      ) {
        return;
      }
      if (!parent || typeof index !== "number" || !node.position) return;
      const value = node.value;
      const regex = new RegExp(IMAGE_PATH_SOURCE, "gi");
      const replacements: Array<Record<string, unknown>> = [];
      let cursor = 0;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(value))) {
        const raw = match[0];
        const normalized = normalizeCodexAbsPath(
          raw.replace(/^@/, "").replace(/\\{2,}/g, "\\")
        );
        const encoded = encodeURIComponent(
          resolveProsePath(normalized, documentPath)
        );
        const display = escapeHtml(normalized);
        const start = node.position.start.offset! + match.index;
        const end = start + raw.length;
        if (match.index > cursor) {
          replacements.push({
            type: "text",
            value: value.slice(cursor, match.index),
          });
        }
        replacements.push({
          type: "html",
          value: `<image-ref path="${encoded}" data-ref-start="${start}" data-ref-end="${end}">${display}</image-ref>`,
        });
        cursor = match.index + raw.length;
      }
      if (replacements.length === 0) return;
      if (cursor < value.length) {
        replacements.push({ type: "text", value: value.slice(cursor) });
      }
      (parent.children as Array<unknown>).splice(index, 1, ...replacements);
      return index + replacements.length;
    });
  };
}

/**
 * Bare workspace-relative file href like `images/icon.png` or `src/foo.ts`:
 * no URL scheme (`http:`, `mailto:`, `c:`…), not server-absolute (`/`), not a
 * fragment/query (`#`/`?`), and ending in a recognized file or image extension.
 * rehype-harden would otherwise mark such a link `[blocked]` (it isn't a valid
 * absolute URL); recognizing it as local lets `remarkLocalLinks` rewrite it to
 * a `<file-ref>` that opens the workspace file instead.
 */
const WORKSPACE_RELATIVE_FILE_HREF = new RegExp(
  `^(?![a-z][a-z\\d+.-]*:)(?![/#?])[\\w./\\\\-]+\\.(?:${FILE_EXTENSIONS}|${IMAGE_EXTENSIONS})$`,
  "i"
);

/**
 * Returns true when the given href is a local file reference that VS Code's
 * webview would otherwise block:
 *   - `file://` / `file:///` URLs
 *   - Raw Windows absolute paths  (C:\…  or  C:/…)
 *   - Codex pseudo-absolute paths (/abs/path/c:/…)
 *   - Slash-prefixed Windows paths (/c:/…)
 *   - Explicitly relative paths   (./…  or  ../…)
 *   - Bare workspace-relative file paths (images/icon.png, src/foo.ts)
 */
function isLocalFileHref(href: string): boolean {
  return (
    href.startsWith("file://") ||
    /^[A-Za-z]:[/\\]/.test(href) ||
    /^\/abs\/path\/[A-Za-z]:\//.test(href) ||
    /^\/[A-Za-z]:\//.test(href) ||
    /^\.\.?[/\\]/.test(href) ||
    WORKSPACE_RELATIVE_FILE_HREF.test(href)
  );
}

/**
 * Extracts a usable file-system path from a potentially blocked href so it
 * can be forwarded to `openFile`.
 *
 * Handles:
 *   - `file:///C:/path/file.ts`  →  `C:/path/file.ts`
 *   - `file:///C:\path\file.ts`  →  `C:\path\file.ts`
 *   - `/abs/path/c:/path/file.ts` → `C:/path/file.ts`
 *   - `/c:/path/file.ts`          → `C:/path/file.ts`
 *   - Raw paths passed through unchanged.
 */
function extractFilePath(href: string): string {
  if (href.startsWith("file:///")) {
    return normalizeCodexAbsPath(
      decodeURIComponent(href.slice("file:///".length))
    );
  }
  if (href.startsWith("file://")) {
    return normalizeCodexAbsPath(
      decodeURIComponent(href.slice("file://".length))
    );
  }
  return normalizeCodexAbsPath(href);
}

/**
 * Splits a file path that may have a trailing `:line` suffix (e.g.
 * `src/foo.ts:45`) into the bare path and an optional 1-based line number.
 * Windows drive letters (C:) are never mistaken because lastIndexOf finds the
 * *last* colon, and drive colons always sit at index 1.
 */
/** Button that opens a local file in VS Code on click. */
function FileRefButton({
  filePath,
  children,
}: {
  filePath: string;
  children?: React.ReactNode;
}) {
  const { path, line } = parseFilePathAndLine(filePath);
  const workspaceRoot = useSettingsStore(
    (state) => state.globalSettings.workspaceRoot
  );
  const dragProps = useFileReferenceDrag([
    fileReferenceForDrag(filePath, workspaceRoot) ?? "",
  ]);
  const title = line !== undefined ? `Open ${path}:${line}` : `Open ${path}`;
  return (
    <button
      type="button"
      className="group inline-flex items-baseline gap-0.5 cursor-pointer bg-transparent border-none p-0 font-[inherit] text-inherit"
      onClick={() =>
        line !== undefined ? openFile(path, line) : openFile(path)
      }
      title={title}
      aria-label="Open file"
      {...dragProps}
    >
      <Icon name="file" className="opacity-70" />
      <span className="group-hover:underline">{children}</span>
    </button>
  );
}

// ── Inline image-thumbnail preview ───────────────────────────────────────────
//
// The webview can't turn a workspace-relative path into a loadable URI on its
// own — the extension host must call webview.asWebviewUri (VS Code) or expose a
// static route (hosted). We request that URI over a seq-correlated message and
// cache the result by path so scroll/virtualization re-mounts don't re-request.
// A module-level singleton (rather than per-component listeners) keeps one
// window listener regardless of how many thumbnails are on screen.

const PREVIEW_URI_TIMEOUT_MS = 15_000;
const PREVIEW_RESOLVER_TTL_MS = 5 * 60_000;
/** path → resolved URI (string) or null when it should fall back to a file-ref. */
const imagePreviewUriCache = new Map<string, string | null>();
/** path → in-flight request, so concurrent thumbnails for one path share it. */
const inFlightPreviewRequests = new Map<string, Promise<string | null>>();
const pendingPreviewResolvers = new Map<
  number,
  {
    resolve: (uri: string | null) => void;
    timeoutId: ReturnType<typeof setTimeout>;
    evictionTimeoutId: ReturnType<typeof setTimeout>;
    path: string;
  }
>();
let previewSeqCounter = 0;
let previewListenerInstalled = false;

function ensurePreviewListener(): void {
  if (previewListenerInstalled) return;
  previewListenerInstalled = true;
  window.addEventListener("message", (event: MessageEvent) => {
    const message = event.data;
    if (message?.type !== MESSAGE_TYPES.FILE_PREVIEW_URI_RESPONSE) return;
    const pending = pendingPreviewResolvers.get(message.seq);
    if (!pending) return;
    clearTimeout(pending.timeoutId);
    clearTimeout(pending.evictionTimeoutId);
    pendingPreviewResolvers.delete(message.seq);
    const uri = typeof message.uri === "string" ? message.uri : null;
    imagePreviewUriCache.set(pending.path, uri);
    pending.resolve(uri);
  });
}

function requestImagePreviewUri(relativePath: string): Promise<string | null> {
  const cached = imagePreviewUriCache.get(relativePath);
  if (cached !== undefined) return Promise.resolve(cached);
  const existing = inFlightPreviewRequests.get(relativePath);
  if (existing) return existing;

  ensurePreviewListener();
  const seq = ++previewSeqCounter;
  let request: Promise<string | null>;
  request = new Promise<string | null>((resolve) => {
    const timeoutId = setTimeout(() => {
      // Settle this render, but retain the resolver for a late definitive host
      // answer. A timeout is transport uncertainty, not a cacheable no-preview.
      inFlightPreviewRequests.delete(relativePath);
      resolve(null);
    }, PREVIEW_URI_TIMEOUT_MS);
    const evictionTimeoutId = setTimeout(() => {
      pendingPreviewResolvers.delete(seq);
    }, PREVIEW_RESOLVER_TTL_MS);
    pendingPreviewResolvers.set(seq, {
      resolve,
      timeoutId,
      evictionTimeoutId,
      path: relativePath,
    });
    getVsCodeApi().postMessage({
      type: MESSAGE_TYPES.REQUEST_FILE_PREVIEW_URI,
      seq,
      relativePath,
    });
  }).finally(() => {
    if (inFlightPreviewRequests.get(relativePath) === request) {
      inFlightPreviewRequests.delete(relativePath);
    }
  });

  inFlightPreviewRequests.set(relativePath, request);
  return request;
}

/**
 * Downloads a resolved thumbnail to disk. Handles both transports:
 *   - `data:` URIs (hosted browser) — anchor `download` saves directly; no
 *     `fetch` (which the webview CSP's `connect-src` wouldn't allow for `data:`).
 *   - `vscode-webview://` resource URIs (panel) — `fetch` is permitted by
 *     `connect-src ${cspSource}`, so we pull the bytes into a blob and save that.
 */
async function downloadImage(uri: string, filename: string): Promise<void> {
  try {
    let href = uri;
    let objectUrl: string | null = null;
    if (!uri.startsWith("data:")) {
      const response = await fetch(uri);
      const blob = await response.blob();
      href = URL.createObjectURL(blob);
      objectUrl = href;
    }
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  } catch (error) {
    WebviewLog.warn("[MarkdownText] Image thumbnail download failed", error);
  }
}

/**
 * Renders an image reference as an inline thumbnail once the extension host
 * resolves its path to a loadable URI. While loading, on resolution failure, or
 * if the image element itself errors, it degrades to the same {@link FileRefButton}
 * used for `<file-ref>` — never a broken-image icon.
 *
 * Once resolved it renders a centered, bordered thumbnail. The thumbnail itself
 * is a button that opens the file in VS Code (same as clicking a `<file-ref>`),
 * so a prose mention of an image still lets the reader jump to its location; a
 * hover download button sits on top as a separate overlay (the download control
 * we'd otherwise want from Streamdown's native `<img>` — which we can't use,
 * since our `src` is a workspace-relative path needing async host resolution
 * rather than a load-ready URI).
 */
function ImageRefThumbnail({
  path: encodedPath,
  children,
  atomicContextReferences = false,
  findMatches = [],
  rowStart = 0,
  rowEnd,
}: {
  path?: string;
  children?: React.ReactNode;
  atomicContextReferences?: boolean;
  findMatches?: RowFindDecoration["matches"];
  rowStart?: number;
  rowEnd?: number;
}) {
  const relativePath = encodedPath ? decodeURIComponent(encodedPath) : "";
  // undefined = loading, null = fall back, string = show <img>.
  const [uri, setUri] = useState<string | null | undefined>(() =>
    imagePreviewUriCache.get(relativePath)
  );

  useEffect(() => {
    if (!relativePath) {
      setUri(null);
      return;
    }
    const cached = imagePreviewUriCache.get(relativePath);
    if (cached !== undefined) {
      setUri(cached);
      return;
    }
    let cancelled = false;
    setUri(undefined);
    void requestImagePreviewUri(relativePath).then((resolved) => {
      if (!cancelled) setUri(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, [relativePath]);

  if (typeof uri !== "string") {
    if (atomicContextReferences) {
      const descriptor = createFileReferenceChip(relativePath);
      return (
        <AtomicReferenceChip
          descriptor={descriptor}
          presentation={createMarkdownReferencePresentation(
            descriptor,
            relativePath,
            rowStart,
            rowEnd ?? rowStart + relativePath.length,
            relativePath
          )}
          findMatches={findMatches}
          onOpen={() => {
            const parsed = parseFilePathAndLine(relativePath);
            parsed.line !== undefined
              ? openFile(parsed.path, parsed.line)
              : openFile(parsed.path);
          }}
        />
      );
    }
    return <FileRefButton filePath={relativePath}>{children}</FileRefButton>;
  }
  const filename = relativePath.split(/[\\/]/).pop() || "image";
  // Clicking the thumbnail opens the file in VS Code, the same as a <file-ref>
  // link — so a harness that merely mentions an image path in prose still gives
  // the reader a way back to "where is this". Reuses FileRefButton's parsing so
  // an optional `:line` suffix behaves identically.
  const { path: openPath, line: openLine } = parseFilePathAndLine(relativePath);
  return (
    <span className="my-2 flex justify-center">
      <span className="group/thumb relative inline-block">
        <button
          type="button"
          onClick={() =>
            openLine !== undefined
              ? openFile(openPath, openLine)
              : openFile(openPath)
          }
          title={`Open ${openPath}`}
          aria-label={`Open ${openPath}`}
          className="block cursor-pointer border-none bg-transparent p-0"
        >
          {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- onError only swaps to the file-ref fallback, not a user action */}
          <img
            src={uri}
            alt={relativePath}
            className="block max-h-60 max-w-full rounded-md border border-panel-border"
            onError={() => setUri(null)}
          />
        </button>
        <button
          type="button"
          onClick={() => void downloadImage(uri, filename)}
          title={`Download ${filename}`}
          aria-label={`Download ${filename}`}
          className="absolute right-1.5 top-1.5 inline-flex h-6 w-6 items-center justify-center rounded-sm bg-black/60 text-white opacity-0 transition-opacity hover:brightness-110 focus:opacity-100 group-hover/thumb:opacity-100"
        >
          <Icon name="cloud-download" />
        </button>
      </span>
    </span>
  );
}

/**
 * Open target of a link written in the document at `documentPath`, or null
 * when it isn't a local file. Unlike a path an agent cites, it is a URL
 * reference: percent-encoded, relative to the document's folder, and possibly
 * with a `#fragment`, of which only a `#L12` line anchor can be opened.
 */
function resolveDocumentLink(
  href: string,
  documentPath: string
): string | null {
  const [, target, fragment] =
    /^([^?#]*)(?:\?[^#]*)?(?:#(.*))?$/.exec(href) ?? [];
  if (!target || !isLocalFileHref(target)) return null;
  let path = target;
  // extractFilePath already decodes a file:// URL.
  if (!target.startsWith("file://")) {
    try {
      path = decodeURIComponent(target);
    } catch {
      // A literal `%` in the file name.
    }
  }
  const resolved = resolveDocumentRelativePath(
    extractFilePath(path),
    documentPath
  );
  const line = /^L(\d+)/.exec(fragment ?? "")?.[1];
  return line ? `${resolved}:${line}` : resolved;
}

/**
 * Remark plugin that converts explicit markdown links whose href is a local
 * file path (Windows absolute, file://, or relative ./) into <file-ref> nodes.
 *
 * Without this, rehype-harden intercepts these <a> elements in the HAST
 * pipeline — before the React `a` component renderer runs — and replaces
 * them with a <span> suffixed with " [blocked]" because Windows paths like
 * C:\... fail URL validation. Converting to <file-ref> here bypasses both
 * rehype-sanitize and rehype-harden entirely.
 */
function remarkLocalLinks({ documentPath }: LocalPathOptions = {}) {
  return (tree: Root, file?: { value?: unknown }): undefined => {
    const source = typeof file?.value === "string" ? file.value : "";
    visit(tree, MARKDOWN_NODE_TYPES.LINK, (node, index, parent) => {
      if (!parent || typeof index !== "number") return;
      const filePath = documentPath
        ? resolveDocumentLink(node.url, documentPath)
        : isLocalFileHref(node.url)
          ? extractFilePath(node.url)
          : null;
      if (!filePath) return;
      const encoded = encodeURIComponent(filePath);
      const displayText = escapeHtml(mdastToString(node) || filePath);
      const linkStart = node.position?.start.offset ?? 0;
      const linkEnd = node.position?.end.offset ?? linkStart;
      const urlStart = source ? source.indexOf(node.url, linkStart) : linkStart;
      const targetStart = urlStart >= 0 ? urlStart : linkStart;
      const targetEnd = urlStart >= 0 ? targetStart + node.url.length : linkEnd;
      const label = mdastToString(node) || filePath;

      (parent.children as typeof parent.children)[index] = {
        type: "html",
        value: `<file-ref path="${encoded}" data-ref-start="${targetStart}" data-ref-end="${targetEnd}" data-ref-source="${encodeURIComponent(node.url)}" data-ref-label="${encodeURIComponent(label)}">${displayText}</file-ref>`,
      };
    });
  };
}

/** Options for {@link remarkHighlightMatches}, passed via the standard remark `[plugin, options]` tuple form. */
interface HighlightMatchesOptions {
  /** "Find in output" query to wrap in `<mark>`. Falsy/whitespace-only disables highlighting. */
  query: string;
  /** Whether `query` matching is case-sensitive. */
  caseSensitive: boolean;
  /** 0-based index (across the whole tree) of the currently-active match. */
  activeIndex: number;
}

/**
 * Remark plugin that wraps occurrences of `query` in MDAST text nodes with
 * raw `<mark>` HTML nodes, mirroring the "find in output" highlight applied
 * to plain-text rows via `highlightText()`. Operating on parsed text nodes
 * (rather than the raw markdown source) avoids fragile offset math against
 * Streamdown's incomplete-markdown healing.
 *
 * `activeIndex` marks the currently-focused match (0-based, across the whole
 * tree) with `data-find-active="true"` so it can be styled distinctly via
 * `injectFindHighlightStyles()`.
 *
 * Requires the tree passed to this plugin to represent the *entire* markdown
 * document in one pass (see the `mode="static"` override below) — `occurrence`
 * resets to 0 for every separate tree this transformer runs against, so if
 * Streamdown's streaming mode split the document into multiple independently
 * transformed blocks, `activeIndex` (a document-global index) would line up
 * with occurrence 0 in *every* block instead of a single occurrence overall.
 *
 * Takes its parameters via the `[plugin, options]` tuple form (see
 * `remarkPlugins` below) rather than a per-render factory function. Streamdown
 * caches its unified processor keyed on `${plugin.name}:${JSON.stringify(options)}`
 * for tuple entries, so this stable, module-level function reference keeps
 * the cache key's plugin-identity portion constant across renders — only the
 * serialized `options` change — instead of minting a brand-new function (and
 * processor-cache entry) on every keystroke or match navigation.
 *
 * Known limitation: `findAndReplace` only visits parsed `text` mdast nodes,
 * so a query that spans an inline-formatting boundary (e.g. searching "foo"
 * when the source is `**fo**o`) won't produce a `<mark>` here, even though
 * the plain-text "find in output" pass (`outputFind.ts`, which searches the
 * raw markdown source) counts it as a match. When that happens `activeIndex`
 * may not line up with any `<mark>` in this tree — the active-match outline
 * simply won't render for that occurrence.
 */
function remarkHighlightMatches({
  query,
  caseSensitive,
  activeIndex,
}: HighlightMatchesOptions) {
  return (tree: Root, file?: { value?: unknown }): undefined => {
    if (!query) return;

    const queryPattern = () =>
      new RegExp(escapeRegExp(query), caseSensitive ? "g" : "gi");
    const referenceMatchesBefore = countRangedReferenceMatchesBefore(
      tree,
      typeof file?.value === "string" ? file.value : "",
      queryPattern
    );

    let textOccurrence = -1;
    findAndReplace(tree, [
      [
        queryPattern(),
        (match: string, { stack }: { stack: unknown[] }) => {
          textOccurrence += 1;
          const occurrence =
            textOccurrence +
            (referenceMatchesBefore.get(stack[stack.length - 1] as Text) ?? 0);
          const activeAttr =
            occurrence === activeIndex ? ' data-find-active="true"' : "";
          return {
            type: "html",
            value: `<mark${activeAttr}>${escapeHtml(match)}</mark>`,
          };
        },
      ],
    ]);
  };
}

/**
 * For each text node, how many find matches lie inside reference elements
 * (`<context-ref>`, `<file-ref>`, `<image-ref>`) that precede it in document
 * order. Those references were lifted out of text nodes before this plugin
 * runs and render their own marks from exact find decorations, but the find
 * hook still counts their matches, so the text-node ordinal must skip past them
 * or `activeIndex` would outline a second, wrong occurrence.
 */
function countRangedReferenceMatchesBefore(
  tree: Root,
  source: string,
  queryPattern: () => RegExp
): Map<Text, number> {
  const before = new Map<Text, number>();
  if (!source) return before;
  let referenceMatches = 0;
  visit(tree, (node) => {
    if (node.type === MARKDOWN_NODE_TYPES.TEXT) {
      before.set(node, referenceMatches);
      return;
    }
    if (node.type !== MARKDOWN_NODE_TYPES.HTML) return;
    const range = RANGED_REFERENCE_ELEMENT_PATTERN.exec(node.value);
    if (!range) return;
    referenceMatches += (
      source.slice(Number(range[1]), Number(range[2])).match(queryPattern()) ??
      []
    ).length;
  });
  return before;
}

/**
 * Streamdown's defaults with remark-gfm's single-tilde strikethrough turned
 * off. A ctrlyoke git reference starts with one `~`, so with it on, a reply
 * such as "Reverted ~abc1234~ entirely" or "See ~abc1234 (the regression)~"
 * struck through its own text and swallowed the reference. Double-tilde
 * `~~strikethrough~~` still renders. Scoped to replies that opt into context
 * references, so other Markdown (workspace previews) keeps GitHub's behavior.
 */
const REPLY_DEFAULT_REMARK_PLUGINS: Pluggable[] = Object.entries(
  defaultRemarkPlugins
).map(([key, plugin]) =>
  key === STREAMDOWN_GFM_PLUGIN_KEY && Array.isArray(plugin)
    ? ([
        plugin[0],
        { ...(plugin[1] as object | undefined), singleTilde: false },
      ] as Pluggable)
    : plugin
);

// Module-level stable arrays so Streamdown's memo doesn't see a new reference.
// Spread streamdown's defaults (remarkGfm) first, then add our file-link plugins.
const REMARK_PLUGINS = [
  ...Object.values(defaultRemarkPlugins),
  remarkLocalLinks,
  // Image refs first so their paths become <image-ref> before remarkFileLinks
  // scans (extensions are disjoint, but order keeps the intent explicit).
  remarkImageRefs,
  remarkFileLinks,
  remarkBlockquoteCopySource,
];

/** {@link REMARK_PLUGINS} for a file: its relative links start at its folder. */
function createDocumentRemarkPlugins(documentPath: string): Pluggable[] {
  const options: LocalPathOptions = { documentPath };
  return [
    ...Object.values(defaultRemarkPlugins),
    [remarkLocalLinks, options],
    [remarkImageRefs, options],
    [remarkFileLinks, options],
    remarkBlockquoteCopySource,
  ];
}

// Output replies additionally link ctrlyoke context references, ahead of the
// image/file plugins so `@`-prefixed tokens are claimed whole.
const REPLY_REMARK_PLUGINS = [
  ...REPLY_DEFAULT_REMARK_PLUGINS,
  remarkRestoreReferenceEmphasis,
  remarkLocalLinks,
  remarkContextReferences,
  remarkImageRefs,
  remarkFileLinks,
  remarkBlockquoteCopySource,
];

// Initialise mermaid once at module load. Theme matched to VS Code body class
// which is set by the host before any scripts run. High-contrast light carries
// the generic high-contrast class too, so it must resolve through the kind.
const initialBodyThemeKind = themeKindFromBodyClasses(document.body.classList);
mermaid.initialize({
  startOnLoad: false,
  theme:
    initialBodyThemeKind && !isLightThemeKind(initialBodyThemeKind)
      ? "dark"
      : "default",
});

let mermaidIdCounter = 0;

const MERMAID_HEADER_BTN_CLASS =
  "inline-flex items-center justify-center rounded-sm px-1.5 py-0.5 bg-btn-secondary-bg text-btn-secondary-fg hover:bg-btn-secondary-hover disabled:opacity-50 disabled:cursor-not-allowed";

// Copy buttons for code fences and blockquotes. Floated into the block's
// top-right corner (rather than absolutely positioned) so the first lines wrap
// around it instead of running underneath. Devices that can hover reveal it
// on hover or keyboard focus; touch devices always show it.
const BLOCK_COPY_GROUP_CLASS = "group/block-copy";
const BLOCK_COPY_BUTTON_CLASS =
  "float-right ml-2 mb-1 inline-flex items-center justify-center rounded-sm p-1 bg-btn-secondary-bg text-btn-secondary-fg hover:bg-btn-secondary-hover transition-opacity [@media(hover:hover)]:opacity-0 group-hover/block-copy:opacity-100 focus-visible:opacity-100";

// Module-level cache of rendered SVG keyed by diagram source. Mermaid blocks
// unmount when virtualized out of view; caching lets a re-realized block show
// the diagram instantly (and at its already-measured height) instead of
// replaying the async render — and guarantees the diagram, not raw source, is
// always what reappears.
const mermaidSvgCache = new Map<string, string>();

/**
 * Rasterizes a mermaid SVG string to a PNG Blob via an offscreen canvas.
 * Mermaid often emits only a viewBox + max-width (no pixel width/height), which
 * would make the Image rasterize at 0×0, so we derive an intrinsic size and
 * inject explicit dimensions. `scale` oversamples for a crisper export.
 */
function mermaidSvgToPngBlob(svg: string, scale = 2): Promise<Blob> {
  // Mermaid emits width="100%" + a viewBox, so trust the viewBox for the true
  // pixel size and aspect ratio. Fall back to numeric width/height attributes
  // (percentage widths are ignored) and finally a sane default. Matching the
  // svg width attribute instead would yield 100 and rasterize a tall sliver.
  const viewBox = svg.match(
    /viewBox="\s*[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)/
  );
  const widthAttr = svg.match(/<svg[^>]*?\swidth="([\d.]+)(?:px)?"/);
  const heightAttr = svg.match(/<svg[^>]*?\sheight="([\d.]+)(?:px)?"/);
  const width = parseFloat(viewBox?.[1] ?? widthAttr?.[1] ?? "800") || 800;
  const height = parseFloat(viewBox?.[2] ?? heightAttr?.[1] ?? "600") || 600;

  // Force explicit pixel dimensions on the root <svg> so the rasterized Image
  // gets the correct intrinsic size (a width="100%" SVG rasterizes as a sliver).
  const sized = svg.replace(
    /<svg([^>]*)>/,
    (_full, attrs: string) =>
      `<svg${attrs
        .replace(/\swidth="[^"]*"/, "")
        .replace(/\sheight="[^"]*"/, "")} width="${width}" height="${height}">`
  );

  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        reject(new Error("Failed to create 2D canvas context"));
        return;
      }
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(
        (blob) =>
          blob ? resolve(blob) : reject(new Error("Failed to create PNG blob")),
        "image/png"
      );
    };
    image.onerror = () => reject(new Error("Failed to load SVG for export"));
    // base64-encode so the data URL stays valid for large / unicode SVGs.
    image.src =
      "data:image/svg+xml;base64," + btoa(unescape(encodeURIComponent(sized)));
  });
}

/**
 * Renders a mermaid fenced code block as a diagram. The diagram renders
 * automatically when the block mounts (cached across virtualization, so
 * scrolling away and back keeps showing the diagram rather than resetting to
 * source). Two controls cover the real needs: "Copy" copies the raw source and
 * "PNG" downloads the rendered diagram as an image. On render failure the
 * source is shown inline with the error so the diagram can be diagnosed.
 */
function MermaidBlock({ code }: { code: string }) {
  const cached = mermaidSvgCache.get(code);
  const [svg, setSvg] = useState(cached ?? "");
  const [state, setState] = useState<MermaidRenderState>(
    cached ? MERMAID_RENDER_STATES.DONE : MERMAID_RENDER_STATES.RENDERING
  );
  const [errorMsg, setErrorMsg] = useState("");
  const [copied, setCopied] = useState(false);
  // Unique DOM ID required by mermaid.render(); counter is simpler than crypto.
  const idRef = useRef(`cy-mermaid-${++mermaidIdCounter}`);
  const copyResetRef = useRef(0);

  // Auto-render on mount / when the source changes, unless already cached.
  useEffect(() => {
    const hit = mermaidSvgCache.get(code);
    if (hit) {
      setSvg(hit);
      setState(MERMAID_RENDER_STATES.DONE);
      return;
    }
    let cancelled = false;
    setState(MERMAID_RENDER_STATES.RENDERING);
    void (async () => {
      try {
        const { svg: rendered } = await mermaid.render(idRef.current, code);
        if (cancelled) return;
        mermaidSvgCache.set(code, rendered);
        setSvg(rendered);
        setState(MERMAID_RENDER_STATES.DONE);
      } catch (e) {
        if (cancelled) return;
        setErrorMsg(getErrorMessage(e));
        setState(MERMAID_RENDER_STATES.ERROR);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [code]);

  useEffect(() => () => window.clearTimeout(copyResetRef.current), []);

  const copySource = useCallback(async () => {
    try {
      await navigator.clipboard?.writeText(code);
      setCopied(true);
      window.clearTimeout(copyResetRef.current);
      copyResetRef.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API unavailable (e.g. insecure context) — silently ignore.
    }
  }, [code]);

  const downloadPng = useCallback(async () => {
    if (!svg) return;
    try {
      const blob = await mermaidSvgToPngBlob(svg);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "diagram.png";
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      WebviewLog.warn("[MarkdownText] Mermaid PNG export failed", e);
    }
  }, [svg]);

  // -mx-3 -my-3 cancels the outer <pre>'s p-3 so MermaidBlock fills the container
  // edge-to-edge; font-sans/whitespace-normal reset the pre's typography cascade.
  return (
    <div className="-mx-3 -my-3 font-sans whitespace-normal">
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-panel-border text-description-fg text-xs">
        <span className="font-mono">mermaid</span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={copySource}
            title={copied ? "Copied" : "Copy source"}
            aria-label={copied ? "Copied" : "Copy source"}
            className={MERMAID_HEADER_BTN_CLASS}
          >
            <Icon name={copied ? "codicon-check" : "codicon-copy"} />
          </button>
          <button
            type="button"
            onClick={downloadPng}
            disabled={state !== MERMAID_RENDER_STATES.DONE}
            title="Download as PNG"
            aria-label="Download as PNG"
            className={MERMAID_HEADER_BTN_CLASS}
          >
            <Icon name="download" />
          </button>
        </div>
      </div>
      {state === MERMAID_RENDER_STATES.DONE ? (
        <div
          className="p-3 overflow-auto"
          // mermaid.render() produces trusted SVG — no user content reaches here
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : state === MERMAID_RENDER_STATES.ERROR ? (
        <>
          <div className="p-3 font-mono text-xs text-foreground whitespace-pre-wrap wrap-anywhere">
            {code}
          </div>
          <p className="px-3 pb-2 text-xs text-error-fg">{errorMsg}</p>
        </>
      ) : (
        <div className="flex items-center gap-2 p-4 text-description-fg text-xs">
          <Icon name="loading" className="codicon-modifier-spin" />
          <span>Rendering diagram…</span>
        </div>
      )}
    </div>
  );
}

// Extends rehype-sanitize's allowlist so it keeps <file-ref path="…">,
// <context-ref …>, <blockquote-copy …> and <mark data-find-active="…"> nodes
// produced by remarkFileLinks / remarkContextReferences /
// remarkBlockquoteCopySource / remarkHighlightMatches.
const FILE_REF_ALLOWED_TAGS = {
  "file-ref": [
    "path",
    "dataRefStart",
    "dataRefEnd",
    "dataRefSource",
    "dataRefLabel",
  ],
  "context-ref": ["dataRefSource", "dataRefStart", "dataRefEnd"],
  "image-ref": ["path", "dataRefStart", "dataRefEnd"],
  [BLOCKQUOTE_COPY_TAG]: ["dataCopySource"],
  mark: ["dataFindActive"],
};

function createMarkdownReferencePresentation(
  descriptor: AtomicReferenceDescriptor,
  sourceText: string,
  rowStart: number,
  rowEnd: number,
  label: string
) {
  const compactStart = Math.max(
    0,
    sourceText.lastIndexOf(
      referenceBasename(descriptor.attrs["data-path"] ?? "")
    )
  );
  return {
    sourceText,
    rowRange: { from: rowStart, to: rowEnd },
    compactRanges: [
      {
        source: { from: compactStart, to: sourceText.length },
        label: { from: 0, to: label.length },
      },
    ],
    compactLabel: label,
    selectionText: sourceText,
  };
}

// ── Component ──────────────────────────────────────────────────────────────

interface MarkdownTextProps {
  /** The markdown string to render */
  children: string;
  /** Enable streaming animation (pass true while content is still arriving) */
  animated?: boolean;
  /** Optional additional CSS class on the container */
  className?: string;
  /** "Find in output" query to highlight within the rendered markdown */
  highlightQuery?: string;
  /** Whether `highlightQuery` matching is case-sensitive */
  highlightCaseSensitive?: boolean;
  /** 0-based index (across the whole text) of the currently-active match */
  highlightActiveIndex?: number;
  /** Exact row-relative find ranges used to reveal matches hidden by a chip. */
  findDecorations?: RowFindDecoration;
  /** Opt into compact atomic-reference chips for local Markdown links. */
  atomicContextReferences?: boolean;
  /** Output-row boundary used when previewing prior-context references. */
  priorContextStepCount?: number;
  /**
   * Link ctrlyoke context references (`@file`, `#selection:`, `~commit`, …)
   * cited in the text, and disable single-tilde strikethrough so `~commit`
   * refs survive. For output-pane replies only; other Markdown (workspace
   * previews, untrusted coordination notes) keeps plain GFM.
   */
  contextReferences?: boolean;
  /**
   * Whether streamdown's per-table "view fullscreen" control is enabled.
   * Its fullscreen overlay portals into `document.body`, which only renders
   * correctly inside the main dashboard webview. In the workspace-viewer
   * markdown preview that overlay doesn't surface, so callers there pass
   * `false` to hide the button (copy / download controls stay). Default true.
   */
  tableFullscreen?: boolean;
  /**
   * Never load an image. Set it for text another agent wrote (coordination
   * notes). The webview CSP allows `https:` images, and streamdown's default
   * hardening allows every image prefix, so `![](https://host/p.png?data=…)`
   * would otherwise send a request the moment the note renders. An image shows
   * as an inert "Image not shown" label instead. Do not rely on rehype-harden
   * for this: its image rules changed between 1.1.9 and 1.1.12.
   */
  blockImages?: boolean;
  /**
   * Viewer path of the file this text was read from. Its links then resolve
   * against that file's folder instead of the workspace root. Not combined
   * with `contextReferences`: a reply has no file of its own.
   */
  documentPath?: string;
}

/** Stands in for an `<img>` when {@link MarkdownTextProps.blockImages} is on. */
const BlockedImage: React.FC<{ alt?: string }> = ({ alt }) => (
  <span
    data-blocked-image="true"
    className="inline-block rounded bg-muted px-2 py-0.5 text-sm text-muted-foreground"
  >
    {alt ? `Image not shown: ${alt}` : "Image not shown"}
  </span>
);

/**
 * Renders AI-generated markdown text with Streamdown.
 *
 * Handles streaming-safe rendering with incomplete syntax healing.
 * Only used for TEXT and THINKING event types — tool calls retain
 * their own custom renderers.
 *
 * Enhancements over plain Streamdown:
 * - Workspace file paths are auto-linked and open in VS Code on click.
 * - With `contextReferences` (output replies), ctrlyoke references the agent
 *   cites (`@file`, `#selection:`, `~commit`, …) link like echoed prompts.
 * - Bold, italic, headings, tables, and blockquotes use VS Code theme colours
 *   drawn from the symbol-icon palette (interface blue, function purple,
 *   class amber) — similar to how Claude and Copilot colour their responses.
 */
const MarkdownTextComponent: React.FC<MarkdownTextProps> = ({
  children,
  animated = false,
  className,
  highlightQuery,
  highlightCaseSensitive = false,
  highlightActiveIndex = -1,
  findDecorations,
  atomicContextReferences = false,
  priorContextStepCount,
  contextReferences = false,
  tableFullscreen = true,
  blockImages = false,
  documentPath,
}) => {
  // Find-highlight options for code blocks/inline code. These are skipped by
  // remarkHighlightMatches (which only visits markdown text nodes), so they're
  // highlighted at render time here instead. Memoized so the `components` memo
  // below stays stable across re-renders while the query is unchanged.
  const codeFindHighlight: CodeFindHighlight | undefined = useMemo(
    () =>
      highlightQuery?.trim()
        ? { query: highlightQuery, caseSensitive: highlightCaseSensitive }
        : undefined,
    [highlightQuery, highlightCaseSensitive]
  );

  // Memoize components to avoid re-creating on every streaming chunk
  const components = useMemo(
    () => ({
      ...(blockImages ? { img: BlockedImage } : {}),
      // ── File-ref custom element ────────────────────────────────────────
      // Rendered by remarkFileLinks for auto-detected file paths in AI text.
      // rehype-sanitize keeps this element because of FILE_REF_ALLOWED_TAGS.
      // rehype-harden ignores it (only processes <a> and <img>).
      "file-ref": (props: Record<string, unknown>) => {
        const encoded = props.path as string | undefined;
        const filePath = encoded ? decodeURIComponent(encoded) : "";
        if (atomicContextReferences) {
          const sourceStart = Number(props["data-ref-start"] ?? 0);
          const sourceEnd = Number(
            props["data-ref-end"] ?? sourceStart + filePath.length
          );
          const labelEncoded = props["data-ref-label"] as string | undefined;
          const label = labelEncoded
            ? decodeURIComponent(labelEncoded)
            : filePath;
          // The raw token rides on the element: in streaming mode the offsets
          // are block-relative, so slicing `children` with them copied the
          // wrong text for any reference after the first block.
          const sourceEncoded = props["data-ref-source"] as string | undefined;
          const descriptor = createFileReferenceChip(filePath);
          return (
            <AtomicReferenceChip
              descriptor={descriptor}
              presentation={createMarkdownReferencePresentation(
                descriptor,
                sourceEncoded ? decodeURIComponent(sourceEncoded) : filePath,
                sourceStart,
                sourceEnd,
                label
              )}
              findMatches={findDecorations?.matches}
              onOpen={() => {
                const parsed = parseFilePathAndLine(filePath);
                parsed.line !== undefined
                  ? openFile(parsed.path, parsed.line)
                  : openFile(parsed.path);
              }}
            />
          );
        }
        return (
          <FileRefButton filePath={filePath}>
            {props.children as React.ReactNode}
          </FileRefButton>
        );
      },

      // ── Context-ref custom element ─────────────────────────────────────
      // Rendered by remarkContextReferences for ctrlyoke references cited in
      // the reply; re-parsed from its raw token so the descriptor (and so the
      // label, icon and open target) is the one the prompt editor builds.
      "context-ref": (props: Record<string, unknown>) => {
        const encoded = props["data-ref-source"] as string | undefined;
        const source = encoded ? decodeURIComponent(encoded) : "";
        const [parsed] = findAtomicReferences(source);
        if (!parsed) return <>{props.children as React.ReactNode}</>;
        const from = Number(props["data-ref-start"] ?? 0);
        return (
          <ContextReference
            descriptor={{ ...parsed, from, to: from + source.length }}
            text={source}
            matches={findDecorations?.matches ?? []}
            atomicContextReferences={atomicContextReferences}
            stepCount={priorContextStepCount}
          />
        );
      },

      // ── Image-ref custom element ───────────────────────────────────────
      // Rendered by remarkImageRefs for image paths (incl. pasted @refs).
      // Resolves to an inline thumbnail, falling back to a file-ref button.
      "image-ref": (props: Record<string, unknown>) => (
        <ImageRefThumbnail
          path={props.path as string | undefined}
          atomicContextReferences={atomicContextReferences}
          findMatches={findDecorations?.matches}
          rowStart={Number(props["data-ref-start"] ?? 0)}
          rowEnd={Number(props["data-ref-end"] ?? 0) || undefined}
        >
          {props.children as React.ReactNode}
        </ImageRefThumbnail>
      ),

      // ── Links ─────────────────────────────────────────────────────────
      a: ({
        href,
        children: linkChildren,
      }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
        children?: React.ReactNode;
      }) => {
        // Explicit markdown links whose href is a local path (e.g. the AI
        // wrote [file.ts](C:\\dev\\path\\file.ts) or a file:// URL).
        // VS Code's webview would block these; intercept and open in VS Code.
        if (href && isLocalFileHref(href)) {
          if (atomicContextReferences) {
            const filePath = extractFilePath(href);
            const descriptor = createFileReferenceChip(filePath);
            return (
              <AtomicReferenceChip
                descriptor={descriptor}
                presentation={createMarkdownReferencePresentation(
                  descriptor,
                  filePath,
                  0,
                  filePath.length,
                  linkChildren ? getNodeText(linkChildren) : filePath
                )}
                findMatches={findDecorations?.matches}
                onOpen={() => {
                  const parsed = parseFilePathAndLine(filePath);
                  parsed.line !== undefined
                    ? openFile(parsed.path, parsed.line)
                    : openFile(parsed.path);
                }}
              />
            );
          }
          return (
            <FileRefButton filePath={extractFilePath(href)}>
              {linkChildren}
            </FileRefButton>
          );
        }
        // Regular URLs open in the external browser (webviews intercept clicks)
        return (
          <a
            href={href}
            target="_blank"
            rel="noreferrer noopener"
            className="text-link-fg hover:underline"
          >
            {linkChildren}
          </a>
        );
      },

      // ── Inline emphasis ────────────────────────────────────────────────
      strong: ({ children: c }: React.HTMLAttributes<HTMLElement>) => (
        <strong className="font-semibold text-md-strong-fg">{c}</strong>
      ),

      em: ({ children: c }: React.HTMLAttributes<HTMLElement>) => (
        <em className="italic text-md-em-fg">{c}</em>
      ),

      // ── Headings ───────────────────────────────────────────────────────
      h1: ({ children: c }: React.HTMLAttributes<HTMLHeadingElement>) => (
        <h1 className="text-md-heading-fg font-bold text-xl mt-4 mb-2 pb-1 border-b border-panel-border">
          {c}
        </h1>
      ),

      h2: ({ children: c }: React.HTMLAttributes<HTMLHeadingElement>) => (
        <h2 className="text-md-heading-fg font-semibold text-lg mt-3 mb-1 pb-0.5 border-b border-panel-border opacity-90">
          {c}
        </h2>
      ),

      h3: ({ children: c }: React.HTMLAttributes<HTMLHeadingElement>) => (
        <h3 className="text-md-heading-fg font-semibold text-base mt-3 mb-1 opacity-80">
          {c}
        </h3>
      ),

      h4: ({ children: c }: React.HTMLAttributes<HTMLHeadingElement>) => (
        <h4 className="text-md-heading-fg font-medium text-base mt-2 mb-0.5 opacity-70">
          {c}
        </h4>
      ),

      h5: ({ children: c }: React.HTMLAttributes<HTMLHeadingElement>) => (
        <h5 className="text-md-heading-fg font-medium text-sm mt-2 mb-0.5 opacity-60">
          {c}
        </h5>
      ),

      h6: ({ children: c }: React.HTMLAttributes<HTMLHeadingElement>) => (
        <h6 className="text-description-fg font-medium text-sm mt-2 mb-0.5 uppercase tracking-wide">
          {c}
        </h6>
      ),

      // ── Blockquote ─────────────────────────────────────────────────────
      blockquote: ({ children: c }: React.HTMLAttributes<HTMLQuoteElement>) => (
        <blockquote
          className={`${BLOCK_COPY_GROUP_CLASS} border-l-2 border-link-fg pl-3 my-2 text-description-fg italic`}
        >
          {c}
        </blockquote>
      ),

      // Copy button remarkBlockquoteCopySource prepends to each blockquote.
      [BLOCKQUOTE_COPY_TAG]: (props: Record<string, unknown>) => {
        const encoded = props["data-copy-source"] as string | undefined;
        if (!encoded) return null;
        return (
          <CodeBlockCopyButton
            code={decodeURIComponent(encoded)}
            className={BLOCK_COPY_BUTTON_CLASS}
            aria-label="Copy quote"
            title="Copy quote"
          />
        );
      },

      // ── Inline code ────────────────────────────────────────────────────
      // `pre` below marks its child `code` with `data-block`, the same marker
      // streamdown's own `pre` sets; only inline backtick code lacks it.
      //   • No `data-block` → styled inline span with a warm VS Code tint
      //   • `data-block`    → block, syntax-highlighted via refractor when
      //                       the fence names a language
      code: ({
        children: codeChildren,
        className: langClass,
        ...codeProps
      }: React.HTMLAttributes<HTMLElement> & {
        [CODE_BLOCK_MARKER]?: string;
      }) => {
        const language = langClass?.replace(/^language-/, "");

        // Inline code (single backtick)
        if (!(CODE_BLOCK_MARKER in codeProps)) {
          return (
            <code className="bg-code-block text-code-inline-fg rounded-sm px-1 py-0.5 font-mono">
              {codeFindHighlight
                ? highlightCodeText(
                    getNodeText(codeChildren),
                    codeFindHighlight
                  )
                : codeChildren}
            </code>
          );
        }

        // Mermaid fenced blocks — our own renderer since components.code
        // overrides streamdown's default handler that would otherwise do this.
        if (language === "mermaid") {
          const rawText = getNodeText(codeChildren).replace(/\n$/, "");
          return <MermaidBlock code={rawText} />;
        }

        const rawText = getNodeText(codeChildren).replace(/\n$/, "");

        return (
          <code className={`cy-syntax ${langClass ?? ""} font-mono block`}>
            {renderHighlightedCode(rawText, language, codeFindHighlight)}
          </code>
        );
      },

      // ── Code block wrapper ─────────────────────────────────────────────
      // Preserve indentation while still allowing long code lines to wrap
      // inside narrow output panes instead of forcing horizontal overflow.
      // Streamdown's own `controls.code` copy button lives in its default
      // code renderer, which `code` above replaces, so the fence's copy
      // button is added here instead. Mermaid blocks carry their own.
      pre: ({ children: preChildren }: React.HTMLAttributes<HTMLElement>) => {
        const isMermaid =
          React.isValidElement<{ className?: string }>(preChildren) &&
          preChildren.props.className === "language-mermaid";
        return (
          <pre
            className={`${BLOCK_COPY_GROUP_CLASS} bg-editor-bg border border-panel-border rounded-sm p-3 my-2 font-mono whitespace-pre-wrap wrap-anywhere`}
          >
            {!isMermaid && (
              <CodeBlockCopyButton
                code={getNodeText(preChildren).replace(/\n$/, "")}
                className={BLOCK_COPY_BUTTON_CLASS}
              />
            )}
            {React.isValidElement(preChildren)
              ? React.cloneElement(
                  preChildren as React.ReactElement<Record<string, unknown>>,
                  { [CODE_BLOCK_MARKER]: "true" }
                )
              : preChildren}
          </pre>
        );
      },
    }),
    [
      atomicContextReferences,
      blockImages,
      codeFindHighlight,
      findDecorations,
      priorContextStepCount,
    ]
  );

  // Only append the highlight plugin when there's a non-whitespace query, so
  // the common case keeps Streamdown's stable REMARK_PLUGINS reference (and a
  // query of all spaces doesn't wrap every space character in <mark>).
  const remarkPlugins = useMemo(() => {
    const basePlugins = contextReferences
      ? REPLY_REMARK_PLUGINS
      : documentPath
        ? createDocumentRemarkPlugins(documentPath)
        : REMARK_PLUGINS;
    if (!highlightQuery?.trim()) return basePlugins;

    const highlightPlugin: PluginTuple<[HighlightMatchesOptions], Root, Root> =
      [
        remarkHighlightMatches,
        {
          query: highlightQuery,
          caseSensitive: highlightCaseSensitive,
          activeIndex: highlightActiveIndex,
        },
      ];

    return [...basePlugins, highlightPlugin];
  }, [
    contextReferences,
    documentPath,
    highlightQuery,
    highlightCaseSensitive,
    highlightActiveIndex,
  ]);

  // Streamdown's <Streamdown> is wrapped in React.memo with a custom comparator
  // that never compares `remarkPlugins`/`rehypePlugins`/`allowedTags` — only
  // `children`, `className`, `mode`, `dir`, and a handful of other props. So a
  // `remarkPlugins` reference change alone (e.g. the active match moving to the
  // next occurrence) is silently dropped: Streamdown keeps rendering the
  // previously-cached <mark> output even though our plugin's options changed.
  // Keying on the highlight state forces React to remount Streamdown whenever
  // it changes, guaranteeing the new highlight options take effect. Without a
  // query the key changes only with `documentPath`, which is a plugin option
  // too, so output rows never remount.
  // Disable only the table fullscreen control when requested; leave copy /
  // download (and all other defaults) on. `true` keeps streamdown's default
  // (all controls), so the common case passes no override.
  const controls: ControlsConfig = useMemo(
    () => (tableFullscreen ? true : { table: { fullscreen: false } }),
    [tableFullscreen]
  );

  const isHighlighting = !!highlightQuery?.trim();
  const markdownChildren =
    contextReferences && typeof children === "string"
      ? shieldReferenceEmphasis(children)
      : children;
  const streamdownKey = isHighlighting
    ? `find:${JSON.stringify([documentPath, highlightQuery, highlightCaseSensitive, highlightActiveIndex])}`
    : `no-find:${documentPath ?? ""}`;

  // Streamdown's default "streaming" mode splits markdown into independently
  // transformed top-level blocks (paragraphs, headings, etc.), each running
  // `remarkHighlightMatches` against its own subtree with `occurrence` reset
  // to 0. That breaks the document-global `activeIndex` numbering — see the
  // comment on `remarkHighlightMatches`. "static" mode runs the whole
  // document through a single transform, restoring global occurrence order,
  // at the cost of skipping incomplete-markdown healing while highlighting.
  return (
    <Streamdown
      key={streamdownKey}
      animated={animated}
      mode={isHighlighting ? "static" : "streaming"}
      className={`markdown-text ${className ?? ""}`}
      components={components}
      controls={controls}
      // Streamdown caps each table at 300px by default, which gives almost
      // every table its own vertical scrollbar inside an already-scrolling
      // pane. Let tables grow to their content; wide ones still scroll
      // horizontally.
      tableMaxHeight={Number.POSITIVE_INFINITY}
      remarkPlugins={remarkPlugins}
      allowedTags={FILE_REF_ALLOWED_TAGS}
      // No plugins prop: omitting avoids Shiki WASM CSP issues in VS Code webview
    >
      {markdownChildren}
    </Streamdown>
  );
};

export const MarkdownText = memo(MarkdownTextComponent);
MarkdownText.displayName = "MarkdownText";
