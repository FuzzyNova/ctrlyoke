import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent } from "@testing-library/react";
import { forceParsing } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { createClickHandlerExtension } from "@components/editor/CodeMirrorEditor";
import { MESSAGE_TYPES } from "@/types/messages";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { createPromptMarkdownExtension } from "@utils/codemirrorLanguage";
import {
  createWebLinkExtension,
  findWebLinkHrefAtCoords,
  openWebLink,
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

  /** Records what the panel asks the extension to do. */
  function recordPosted() {
    return vi
      .spyOn(getVsCodeApi(), "postMessage")
      .mockImplementation(() => undefined);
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
      const posted = recordPosted();
      const [link] = mount("see www.google.com");
      fireEvent.click(link, modifier);
      expect(posted.mock.calls).toEqual([
        [{ type: MESSAGE_TYPES.OPEN_WEB_LINK, href: "https://www.google.com" }],
      ]);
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
    const posted = recordPosted();
    const [link] = mount("see www.google.com");
    fireEvent.click(link);
    expect(posted).not.toHaveBeenCalled();
  });
});

describe("openWebLink", () => {
  function spies() {
    return {
      click: vi
        .spyOn(HTMLAnchorElement.prototype, "click")
        .mockImplementation(() => {}),
      post: vi
        .spyOn(window.vscodeApi!, "postMessage")
        .mockImplementation(() => undefined),
    };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("asks the extension in the VS Code panel, which drops scripted clicks", () => {
    const { click, post } = spies();
    openWebLink("https://example.com");
    expect(post).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.OPEN_WEB_LINK,
      href: "https://example.com",
    });
    expect(click).not.toHaveBeenCalled();
  });

  it("opens a new tab itself in a browser", async () => {
    vi.stubGlobal("__ctrlyokeStandalone", true);
    vi.resetModules();
    const hosted = await import("@utils/codemirrorWebLinks");
    const { click, post } = spies();
    hosted.openWebLink("https://example.com");
    expect(click.mock.contexts[0]).toHaveAttribute(
      "href",
      "https://example.com"
    );
    expect(post).not.toHaveBeenCalled();
  });
});
