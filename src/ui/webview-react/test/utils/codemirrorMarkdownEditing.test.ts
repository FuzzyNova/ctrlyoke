import { indentLess, toggleComment } from "@codemirror/commands";
import { EditorSelection, EditorState } from "@codemirror/state";
import type { StateCommand } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { createPromptMarkdownExtension } from "@utils/codemirrorLanguage";
import {
  createMarkdownEditingExtension,
  indentListItemOrInsertTab,
  insertLink,
  toggleBold,
  toggleCode,
  toggleCodeBlock,
  toggleItalic,
} from "@utils/codemirrorMarkdownEditing";

/** Runs commands on text where `|` marks a caret or both ends of a selection. */
function run(marked: string, ...commands: StateCommand[]): string {
  const [before, middle, after] = marked.split("|");
  const doc = after === undefined ? before + middle : before + middle + after;
  let state = EditorState.create({
    doc,
    selection: EditorSelection.single(
      before.length,
      after === undefined ? before.length : before.length + middle.length
    ),
    extensions: [
      createPromptMarkdownExtension(),
      createMarkdownEditingExtension(),
    ],
  });
  for (const command of commands) {
    command({ state, dispatch: (tr) => (state = tr.state) });
  }
  const { from, to, empty } = state.selection.main;
  const text = state.doc.toString();
  return empty
    ? `${text.slice(0, from)}|${text.slice(from)}`
    : `${text.slice(0, from)}|${text.slice(from, to)}|${text.slice(to)}`;
}

describe("inline formatting", () => {
  it.each([
    ["bold", toggleBold, "a **|word|** b"],
    ["italic", toggleItalic, "a _|word|_ b"],
    ["code", toggleCode, "a `|word|` b"],
  ])("toggles %s on and off", (_name, command, formatted) => {
    expect(run("a |word| b", command)).toBe(formatted);
    expect(run("a |word| b", command, command)).toBe("a |word| b");
  });

  it("removes markers that are part of the selection", () => {
    expect(run("a |**word**| b", toggleBold)).toBe("a |word| b");
  });

  it("combines bold and italic and removes either one", () => {
    const both = run("|word|", toggleBold, toggleItalic);
    expect(both).toBe("**_|word|_**");
    expect(run(both, toggleBold)).toBe("_|word|_");
    expect(run(both, toggleItalic)).toBe("**|word|**");
  });

  it("inserts an empty pair at the caret and removes it again", () => {
    expect(run("a |", toggleBold)).toBe("a **|**");
    expect(run("a |", toggleBold, toggleBold)).toBe("a |");
    expect(run("a |", toggleItalic, toggleItalic)).toBe("a |");
    expect(run("a |", toggleCode, toggleCode)).toBe("a |");
  });

  it("does not mistake an empty bold pair for an italic one", () => {
    expect(run("a **|**", toggleItalic)).not.toBe("a *|*");
  });

  it("steps out at the end of formatted text", () => {
    expect(run("**word|**", toggleBold)).toBe("**word**|");
    expect(run("**wo|rd**", toggleBold)).toBe("wo|rd");
  });

  it("uses asterisks for italics inside a word", () => {
    expect(run("foo|bar|baz", toggleItalic)).toBe("foo*|bar|*baz");
  });

  it("keeps outer spaces outside the markers", () => {
    expect(run("a| word |b", toggleBold)).toBe("a| **word** |b");
  });

  it("does not nest markers around partly bold text", () => {
    expect(run("|a **b** c|", toggleBold)).toBe("**|a b c|**");
  });

  it("formats each line after its list marker", () => {
    const bold = run("|- one\n\n1. two|", toggleBold);
    expect(bold.replace(/\|/g, "")).toBe("- **one**\n\n1. **two**");
    expect(run(bold, toggleBold).replace(/\|/g, "")).toBe("- one\n\n1. two");
  });

  it("round-trips code that contains backticks", () => {
    expect(run("|`a`|x", toggleBold)).toBe("**|`a`|**x");
    const code = run("|a `b`|", toggleCode);
    expect(code.replace(/\|/g, "")).toBe("`` a `b` ``");
    expect(run(code, toggleCode).replace(/\|/g, "")).toBe("a `b`");
  });
});

describe("code blocks", () => {
  it("fences a multi-line selection and unfences it", () => {
    expect(run("x\n|a\nb|\ny", toggleCode)).toBe("x\n```\n|a\nb|\n```\ny");
    expect(run("x\n|a\nb|\ny", toggleCode, toggleCode)).toBe("x\n|a\nb|\ny");
  });

  it("treats one selected line and its line break as inline code", () => {
    expect(run("|a\n|b", toggleCode).replace(/\|/g, "")).toBe("`a`\nb");
  });

  it("wraps the caret's line, or opens an empty block", () => {
    expect(run("a|b", toggleCodeBlock)).toBe("```\na|b\n```");
    expect(run("a|b", toggleCodeBlock, toggleCodeBlock)).toBe("a|b");
    expect(run("ab|", toggleCodeBlock)).toBe("```\nab|\n```");
    expect(run("|", toggleCodeBlock)).toBe("```\n|\n```");
  });

  it("uses a longer fence around text that has one", () => {
    expect(run("|```\na\n```\nb|", toggleCodeBlock).replace(/\|/g, "")).toBe(
      "````\n```\na\n```\nb\n````"
    );
  });

  it("keeps the indentation of a nested block", () => {
    expect(run("- x\n  |a\n  b|", toggleCode).replace(/\|/g, "")).toBe(
      "- x\n  ```\n  a\n  b\n  ```"
    );
  });
});

describe("links", () => {
  it("puts the caret where something is missing", () => {
    expect(run("|", insertLink)).toBe("[|]()");
    expect(run("|docs|", insertLink)).toBe("[docs](|)");
    expect(run("|https://a.dev|", insertLink)).toBe("[|](https://a.dev)");
  });

  it("selects the URL of an existing link", () => {
    expect(run("[do|cs](https://a.dev)", insertLink)).toBe(
      "[docs](|https://a.dev|)"
    );
  });
});

describe("other keys", () => {
  it("indents list items and inserts a tab elsewhere", () => {
    expect(run("1. a\n2. b|", indentListItemOrInsertTab)).toBe(
      "1. a\n    2. b|"
    );
    expect(run("1. a|", indentListItemOrInsertTab, indentLess)).toBe("1. a|");
    expect(run("a|", indentListItemOrInsertTab)).toBe("a\t|");
    expect(run("```\n- a|\n```", indentListItemOrInsertTab)).toBe(
      "```\n- a\t|\n```"
    );
  });

  it("leaves the comment toggle as an HTML comment", () => {
    expect(run("a|", toggleComment).replace("|", "")).toBe("<!-- a -->");
  });

  it("does nothing in a read-only editor", () => {
    const state = EditorState.create({
      doc: "a",
      extensions: EditorState.readOnly.of(true),
    });
    expect(toggleBold({ state, dispatch: () => expect.fail() })).toBe(false);
  });
});
