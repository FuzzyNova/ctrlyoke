import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent } from "@testing-library/react";
import { forceParsing } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { createClickHandlerExtension } from "@components/editor/CodeMirrorEditor";
import { createPromptMarkdownExtension } from "@utils/codemirrorLanguage";
import {
  createWebLinkExtension,
  findWebLinkHrefAtCoords,
  toWebLinkHref,
  WEB_LINK_CLASS,
} from "@utils/codemirrorWebLinks";

describe("toWebLinkHref", () => {
  it.each([
    ["www.google.com", "https://www.google.com"],
    ["https://example.com/a?b=c#d", "https://example.com/a?b=c#d"],
    ["<https://example.com>", "https://example.com"],
    ["me@example.com", "mailto:me@example.com"],
    ["../other.md", null],
    ["javascript:alert(1)", null],
    ["command:workbench.action.quit", null],
    ["file:///etc/passwd", null],
  ])("maps %s to %s", (text, expected) => {
    expect(toWebLinkHref(text)).toBe(expected);
  });
});

describe("web links in a markdown editor", () => {
  let view: EditorView | undefined;

  afterEach(() => {
    view?.destroy();
    view = undefined;
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  function mount(doc: string) {
    view = new EditorView({
      doc,
      parent: document.body,
      extensions: [
        createPromptMarkdownExtension(),
        createWebLinkExtension(),
        createClickHandlerExtension({ postMessage: vi.fn() }, { current: 0 }),
      ],
    });
    forceParsing(view, doc.length, 10_000);
    return Array.from(
      view.dom.querySelectorAll<HTMLElement>(`.${WEB_LINK_CLASS}`)
    );
  }

  /** Records the address of each anchor click instead of navigating. */
  function recordOpened() {
    const opened: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      // VS Code only sees clicks on anchors in the document.
      expect(this.isConnected).toBe(true);
      opened.push(this.getAttribute("href") ?? "");
    });
    return opened;
  }

  it("marks web addresses, but not file links or code", () => {
    const links = mount(
      "www.google.com [a](https://a.example) [b](../b.md) `www.code.com`"
    );
    expect(links.map((link) => link.textContent)).toEqual([
      "www.google.com",
      "https://a.example",
    ]);
  });

  it.each([{ ctrlKey: true }, { metaKey: true }])(
    "opens on a click with %o",
    (modifier) => {
      const opened = recordOpened();
      const [link] = mount("see www.google.com");
      fireEvent.click(link, modifier);
      expect(opened).toEqual(["https://www.google.com"]);
    }
  );

  it("finds the link under a right-click, and nothing beside it", () => {
    const [link] = mount("see www.google.com");
    // jsdom has no layout, so stand in for the hit test.
    const original = document.elementFromPoint;
    const hit = vi.fn<typeof document.elementFromPoint>();
    document.elementFromPoint = hit;
    try {
      hit.mockReturnValue(link.firstElementChild ?? link);
      expect(findWebLinkHrefAtCoords(view!, 1, 1)).toBe(
        "https://www.google.com"
      );
      hit.mockReturnValue(view!.contentDOM);
      expect(findWebLinkHrefAtCoords(view!, 1, 1)).toBeNull();
    } finally {
      document.elementFromPoint = original;
    }
  });

  it("leaves a plain click to the caret", () => {
    const opened = recordOpened();
    const [link] = mount("see www.google.com");
    fireEvent.click(link);
    expect(opened).toEqual([]);
  });
});
