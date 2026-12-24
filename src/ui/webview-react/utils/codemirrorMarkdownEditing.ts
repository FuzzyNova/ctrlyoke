import { indentMore, insertTab } from "@codemirror/commands";
import { ensureSyntaxTree, indentUnit, syntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  Prec,
  type ChangeSpec,
  type EditorState,
  type Extension,
  type Line,
  type SelectionRange,
  type StateCommand,
} from "@codemirror/state";
import { keymap } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { PROMPT_MARKDOWN_NODE_NAMES } from "@utils/codemirrorLanguage";
import { longestBacktickRun, wrapInInlineCode } from "@utils/referenceChipMenu";

/** Time allowed to finish parsing up to the selection before toggling. */
const PARSE_BUDGET_MS = 50;

const MIN_FENCE_LENGTH = 3;

/**
 * Four spaces nest a list item under any marker ("- ", "1. ", "10. ");
 * CodeMirror's default of two does not nest under a numbered item.
 */
const PROMPT_INDENT = "    ";

/** List, quote and heading markers, which emphasis has to stay inside of. */
const BLOCK_PREFIX = /^\s*(?:(?:>|[-*+]|\d+[.)]|#{1,6})\s+(?:\[[ xX]\]\s+)?)*/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;
const URL_TEXT = /^(?:https?:\/\/|mailto:)\S+$/i;
const WORD_CHARACTER = /[\p{L}\p{N}_]/u;

interface Span {
  from: number;
  to: number;
}

interface InlineFormat {
  /** Lezer node this format parses to. */
  nodeName: string;
  /** Emphasis goes after a line's list/quote/heading marker; code does not. */
  skipBlockPrefix: boolean;
  /** Text to insert on each side of `span`. */
  markers(state: EditorState, span: Span): { open: string; close: string };
  /** Length of the empty marker pair around a caret between two equal runs. */
  emptyPairLength(marker: string, run: number): number;
}

const BOLD: InlineFormat = {
  nodeName: PROMPT_MARKDOWN_NODE_NAMES.STRONG_EMPHASIS,
  skipBlockPrefix: true,
  markers: () => ({ open: "**", close: "**" }),
  emptyPairLength: (marker, run) => (marker !== "`" && run >= 2 ? 2 : 0),
};

const ITALIC: InlineFormat = {
  nodeName: PROMPT_MARKDOWN_NODE_NAMES.EMPHASIS,
  skipBlockPrefix: true,
  markers: (state, { from, to }) => {
    // `_` is literal inside a word (`foo_bar_baz`), where only `*` works.
    const touchesWord =
      WORD_CHARACTER.test(state.sliceDoc(Math.max(0, from - 1), from)) ||
      WORD_CHARACTER.test(state.sliceDoc(to, to + 1));
    const marker = touchesWord ? "*" : "_";
    return { open: marker, close: marker };
  },
  // Exactly two is an empty bold pair, not an italic one.
  emptyPairLength: (marker, run) => (marker !== "`" && run % 2 === 1 ? 1 : 0),
};

const INLINE_CODE: InlineFormat = {
  nodeName: PROMPT_MARKDOWN_NODE_NAMES.INLINE_CODE,
  skipBlockPrefix: false,
  markers: (state, { from, to }) => {
    const text = state.sliceDoc(from, to);
    if (!text) return { open: "`", close: "`" };
    const wrapped = wrapInInlineCode(text);
    const length = (wrapped.length - text.length) / 2;
    return {
      open: wrapped.slice(0, length),
      close: wrapped.slice(wrapped.length - length),
    };
  },
  emptyPairLength: (marker, run) => (marker === "`" && run === 1 ? 1 : 0),
};

function findEnclosingNode(
  state: EditorState,
  { from, to }: Span,
  name: string
): SyntaxNode | null {
  const tree =
    ensureSyntaxTree(
      state,
      Math.min(state.doc.length, to + 1),
      PARSE_BUDGET_MS
    ) ?? syntaxTree(state);
  for (const side of [1, -1] as const) {
    let node: SyntaxNode | null = tree.resolveInner(from, side);
    for (; node; node = node.parent) {
      if (node.name === name && node.from <= from && node.to >= to) return node;
    }
  }
  return null;
}

/** The opening and closing markers of an emphasis or inline code node. */
function markerSpans(
  state: EditorState,
  node: SyntaxNode
): [Span, Span] | null {
  const { firstChild: open, lastChild: close } = node;
  if (!open || !close || open.from === close.from) return null;
  // `wrapInInlineCode` pads text that itself starts or ends with a backtick.
  const inner = state.sliceDoc(open.to, close.from);
  const pad =
    node.name === PROMPT_MARKDOWN_NODE_NAMES.INLINE_CODE &&
    /^ (?:`.*|.*`) $/s.test(inner)
      ? 1
      : 0;
  return [
    { from: open.from, to: open.to + pad },
    { from: close.from - pad, to: close.to },
  ];
}

/** Lines a range touches, ignoring a last line it only reaches the start of. */
function selectedLines(state: EditorState, range: Span): [Line, Line] {
  const first = state.doc.lineAt(range.from);
  let last = state.doc.lineAt(range.to);
  if (last.number > first.number && range.to === last.from) {
    last = state.doc.line(last.number - 1);
  }
  return [first, last];
}

/** The text to format on each selected line: no blank lines or outer spaces. */
function inlineSpans(
  state: EditorState,
  range: Span,
  skipBlockPrefix: boolean
): Span[] {
  const [first, last] = selectedLines(state, range);
  const spans: Span[] = [];
  for (let number = first.number; number <= last.number; number++) {
    const line = state.doc.line(number);
    let from = Math.max(range.from, line.from);
    const to = Math.min(range.to, line.to);
    if (skipBlockPrefix && from === line.from) {
      from += BLOCK_PREFIX.exec(line.text)?.[0].length ?? 0;
    }
    if (from >= to) continue;
    const text = state.sliceDoc(from, to);
    const trimmed = text.trim();
    if (!trimmed) continue;
    const start = from + text.indexOf(trimmed);
    spans.push({ from: start, to: start + trimmed.length });
  }
  return spans;
}

/** Applies `changes`, keeping `range` on the text it covered. */
function keepRange(
  state: EditorState,
  range: SelectionRange,
  changes: ChangeSpec[]
) {
  const set = state.changes(changes);
  const from = set.mapPos(range.from, 1);
  const to = Math.max(from, set.mapPos(range.to, -1));
  return {
    changes: set,
    range: range.empty
      ? EditorSelection.cursor(from)
      : range.anchor <= range.head
        ? EditorSelection.range(from, to)
        : EditorSelection.range(to, from),
  };
}

function toggleInlineAtCaret(
  state: EditorState,
  range: SelectionRange,
  format: InlineFormat
) {
  const pos = range.head;
  const node = findEnclosingNode(state, range, format.nodeName);
  const marks = node && markerSpans(state, node);
  if (marks && pos >= marks[0].to && pos <= marks[1].from) {
    // At the end of the formatted text the key ends it, so Ctrl+B, some text,
    // Ctrl+B types a bold phrase and carries on in plain text.
    return pos === marks[1].from
      ? { range: EditorSelection.cursor(marks[1].to) }
      : keepRange(state, range, marks);
  }

  const line = state.doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  const after = line.text.slice(pos - line.from);
  const marker = after[0] ?? "";
  if (marker && "*_`".includes(marker)) {
    const runLength = (characters: Iterable<string>) => {
      let length = 0;
      for (const character of characters) {
        if (character !== marker) break;
        length++;
      }
      return length;
    };
    const runBefore = runLength([...before].reverse());
    if (runBefore === runLength(after)) {
      const length = format.emptyPairLength(marker, runBefore);
      if (length) {
        return {
          changes: { from: pos - length, to: pos + length },
          range: EditorSelection.cursor(pos - length),
        };
      }
    }
  }

  const { open, close } = format.markers(state, range);
  return {
    changes: { from: pos, insert: open + close },
    range: EditorSelection.cursor(pos + open.length),
  };
}

function toggleInlineRange(
  state: EditorState,
  range: SelectionRange,
  format: InlineFormat
) {
  if (range.empty) return toggleInlineAtCaret(state, range, format);

  const spans = inlineSpans(state, range, format.skipBlockPrefix).map(
    (span) => ({ span, node: findEnclosingNode(state, span, format.nodeName) })
  );
  const removals = new Map<number, Span>();
  const removeMarkers = (node: SyntaxNode) => {
    for (const mark of markerSpans(state, node) ?? []) {
      removals.set(mark.from, mark);
    }
  };

  if (spans.every(({ node }) => node)) {
    for (const { node } of spans) if (node) removeMarkers(node);
    return keepRange(state, range, [...removals.values()]);
  }

  const insertions: ChangeSpec[] = [];
  for (const { span, node } of spans) {
    if (node) continue;
    // Bolding text that is already partly bold must not nest the markers.
    // Backticks inside new inline code are content, so those stay.
    if (format !== INLINE_CODE) {
      syntaxTree(state).iterate({
        ...span,
        enter: (inner) => {
          if (
            inner.name === format.nodeName &&
            inner.from >= span.from &&
            inner.to <= span.to
          ) {
            removeMarkers(inner.node);
          }
        },
      });
    }
    const { open, close } = format.markers(state, span);
    insertions.push(
      { from: span.from, insert: open },
      { from: span.to, insert: close }
    );
  }
  return keepRange(state, range, [...insertions, ...removals.values()]);
}

function toggleFenceRange(state: EditorState, range: SelectionRange) {
  const [first, last] = selectedLines(state, range);
  const span = {
    from: first.from + /^\s*/.exec(first.text)![0].length,
    to: last.to,
  };
  const fence = findEnclosingNode(
    state,
    span,
    PROMPT_MARKDOWN_NODE_NAMES.FENCED_CODE
  );
  // An unclosed fence is plain text to ctrlyoke, so there is nothing to undo.
  if (
    fence &&
    fence.getChildren(PROMPT_MARKDOWN_NODE_NAMES.CODE_MARK).length > 1
  ) {
    const opener = state.doc.lineAt(fence.from);
    const closer = state.doc.lineAt(fence.to);
    return keepRange(
      state,
      range,
      closer.number === opener.number + 1
        ? [{ from: opener.from, to: closer.to }]
        : [
            { from: opener.from, to: opener.to + 1 },
            { from: closer.from - 1, to: closer.to },
          ]
    );
  }

  const text = state.sliceDoc(first.from, last.to);
  const indents = text
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => /^\s*/.exec(line)![0]);
  const indent = indents.length
    ? indents.reduce((a, b) => (b.length < a.length ? b : a))
    : first.text;
  const marker = "`".repeat(
    Math.max(MIN_FENCE_LENGTH, longestBacktickRun(text) + 1)
  );
  const opener = `${indent}${marker}\n`;
  // Not keepRange: a caret at the line's end has to stay before the closer.
  const shift = (pos: number) => Math.min(pos, last.to) + opener.length;
  return {
    changes: [
      { from: first.from, insert: opener },
      { from: last.to, insert: `\n${indent}${marker}` },
    ],
    range: EditorSelection.range(shift(range.anchor), shift(range.head)),
  };
}

function insertLinkRange(state: EditorState, range: SelectionRange) {
  const existing = findEnclosingNode(
    state,
    range,
    PROMPT_MARKDOWN_NODE_NAMES.LINK
  )?.getChild(PROMPT_MARKDOWN_NODE_NAMES.URL);
  if (existing) {
    return { range: EditorSelection.range(existing.from, existing.to) };
  }

  const selected = state.sliceDoc(range.from, range.to);
  const text = selected.trim();
  const from = range.from + (text ? selected.indexOf(text) : 0);
  const to = text ? from + text.length : range.to;
  const isUrl = URL_TEXT.test(text);
  const insert = isUrl ? `[](${text})` : `[${text}]()`;
  // Land wherever something is still missing: the text, or else the URL.
  const caret = isUrl || !text ? from + 1 : from + insert.length - 1;
  return {
    changes: { from, to, insert },
    range: EditorSelection.cursor(caret),
  };
}

type RangeEdit = Parameters<EditorState["changeByRange"]>[0];

function editEachRange(
  edit: (state: EditorState, range: SelectionRange) => ReturnType<RangeEdit>
): StateCommand {
  return ({ state, dispatch }) => {
    if (state.readOnly) return false;
    dispatch(
      state.update(
        state.changeByRange((range) => edit(state, range)),
        { scrollIntoView: true, userEvent: "input" }
      )
    );
    return true;
  };
}

export const toggleBold = editEachRange((state, range) =>
  toggleInlineRange(state, range, BOLD)
);

export const toggleItalic = editEachRange((state, range) =>
  toggleInlineRange(state, range, ITALIC)
);

/** Backticks within one line, a fenced block for a multi-line selection. */
export const toggleCode = editEachRange((state, range) => {
  const [first, last] = selectedLines(state, range);
  return first.number === last.number
    ? toggleInlineRange(state, range, INLINE_CODE)
    : toggleFenceRange(state, range);
});

/** A fenced block around the selected lines, or the caret's line. */
export const toggleCodeBlock = editEachRange(toggleFenceRange);

export const insertLink = editEachRange(insertLinkRange);

/** Tab: indents a selection or a list item, and otherwise inserts a tab. */
export const indentListItemOrInsertTab: StateCommand = (target) => {
  const { state } = target;
  const { main } = state.selection;
  const inListItem =
    LIST_ITEM.test(state.doc.lineAt(main.head).text) &&
    !findEnclosingNode(state, main, PROMPT_MARKDOWN_NODE_NAMES.FENCED_CODE);
  return inListItem ? indentMore(target) : insertTab(target);
};

/**
 * Markdown formatting keys for the prompt editor. `Mod-/` is deliberately left
 * to CodeMirror's comment toggle, as in VS Code.
 *
 * `stopPropagation` matters: VS Code's webview forwards every keydown that
 * reaches the window to the workbench, handled or not, so Ctrl+B would also
 * toggle the side bar.
 */
export function createMarkdownEditingExtension(): Extension {
  return [
    indentUnit.of(PROMPT_INDENT),
    // Above minimalSetup's defaultKeymap, which binds Mod-i.
    Prec.high(
      keymap.of([
        { key: "Mod-b", run: toggleBold, stopPropagation: true },
        { key: "Mod-i", run: toggleItalic, stopPropagation: true },
        { key: "Mod-k", run: insertLink, stopPropagation: true },
        { key: "Mod-e", run: toggleCode, stopPropagation: true },
        { key: "Mod-Shift-e", run: toggleCodeBlock, stopPropagation: true },
      ])
    ),
  ];
}
