import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { EditorView } from "@codemirror/view";
import { parseDocument } from "yaml";
import { getYamlTextSpans } from "@root/completions/WorkflowLocationYaml";
import { WORKFLOW_LOCATION_ROLES } from "@root/types/DashboardConstants";
import { MESSAGE_TYPES } from "@root/types/DashboardConstants";
import { pasteImagesAsReferences } from "@utils/pastedImages";
import {
  createPendingAttachmentExtension,
  resendPendingAttachments,
} from "@utils/pendingAttachments";
import { history, redo, undo } from "@codemirror/commands";
import { prepareYamlPromptImageInsertion } from "@utils/workflowYamlImagePaste";

const views: EditorView[] = [];

function createView(doc: string, anchor: number): EditorView {
  const view = new EditorView({
    parent: document.body,
    doc,
    selection: { anchor },
    extensions: [history(), createPendingAttachmentExtension()],
  });
  views.push(view);
  return view;
}

function reply(data: Record<string, unknown>) {
  window.dispatchEvent(
    new MessageEvent("message", {
      data: { type: MESSAGE_TYPES.PASTED_IMAGE_SAVED, ...data },
    })
  );
}

const image = {
  blob: new Blob(["image"], { type: "image/png" }),
  mimeType: "image/png",
};

beforeAll(() => {
  // jsdom has no Range layout; CodeMirror measures after a scrollIntoView.
  if (!Range.prototype.getClientRects) {
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
  }
});

const post = vi.mocked(window.vscodeApi!.postMessage);

function requests() {
  return post.mock.calls
    .map(
      ([message]) =>
        message as {
          type: string;
          seq: number;
          mimeType: string;
          dataBase64: string;
        }
    )
    .filter((message) => message.type === MESSAGE_TYPES.SAVE_PASTED_IMAGE);
}

const PLACEHOLDER = /\[Pasting image… \d{10}\]/;

beforeEach(() => {
  post.mockClear();
  vi.stubGlobal(
    "FileReader",
    class {
      result: string | ArrayBuffer | null = "data:image/png;base64,AQ==";
      onload: (() => unknown) | null = null;
      onerror: (() => unknown) | null = null;
      readAsDataURL() {
        this.onload?.();
      }
    }
  );
});

afterEach(() => {
  views.splice(0).forEach((view) => view.destroy());
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.__ctrlyokeTransportConnected = undefined;
});

describe("pasteImagesAsReferences", () => {
  it("quotes a plain YAML prompt before pasting at its first character", async () => {
    const source = "steps:\n  - prompt: Fix the bug\n";
    const start = source.indexOf("Fix");
    const view = createView(source, start);
    const spans = getYamlTextSpans(source, WORKFLOW_LOCATION_ROLES.PROMPT_TEXT);
    pasteImagesAsReferences(view, [image], (from, to) =>
      prepareYamlPromptImageInsertion(view, spans, from, to)
    );
    const { seq } = requests()[0]!;
    reply({ seq, relativePath: ".ctrlyoke/attachments/a.png" });
    await vi.waitFor(() =>
      expect(view.state.doc.toString()).toContain(
        "@.ctrlyoke/attachments/a.png"
      )
    );
    const parsed = parseDocument(view.state.doc.toString());
    expect(parsed.errors).toHaveLength(0);
    expect(
      (parsed.toJS() as { steps: { prompt: string }[] }).steps[0]!.prompt
    ).toBe("@.ctrlyoke/attachments/a.png Fix the bug");
  });

  it("leaves mid-scalar and quoted or block YAML prompt pastes unchanged", () => {
    for (const source of [
      "prompt: Fix the bug\n",
      'prompt: "Fix the bug"\n',
      "prompt: |\n  Fix the bug\n",
    ]) {
      const valueStart = source.indexOf("Fix");
      const view = createView(source, valueStart + 1);
      const before = view.state.doc.toString();
      const spans = getYamlTextSpans(
        source,
        WORKFLOW_LOCATION_ROLES.PROMPT_TEXT
      );
      prepareYamlPromptImageInsertion(
        view,
        spans,
        view.state.selection.main.from,
        view.state.selection.main.to
      );
      expect(view.state.doc.toString()).toBe(before);
    }
  });

  it("swaps the placeholder for a reference, through later edits", () => {
    const view = createView("prompt: see ", 12);
    pasteImagesAsReferences(view, [image]);
    expect(view.state.doc.toString()).toMatch(PLACEHOLDER);
    const [request] = requests();
    expect(request).toMatchObject({
      mimeType: "image/png",
      dataBase64: "AQ==",
    });

    view.dispatch({ changes: { from: 0, insert: "# " } });
    reply({ seq: request!.seq + 1000, relativePath: "other.png" });
    expect(view.state.doc.toString()).toMatch(PLACEHOLDER);
    reply({ seq: request!.seq, relativePath: "a.png" });
    expect(view.state.doc.toString()).toBe("# prompt: see @a.png ");
    expect(view.state.selection.main.head).toBe(view.state.doc.length);
  });

  it("matches several images to their own placeholders, in any reply order", () => {
    const view = createView("", 0);
    pasteImagesAsReferences(view, [image, image]);
    const [first, second] = requests();
    reply({ seq: second!.seq, relativePath: "b.png" });
    reply({ seq: first!.seq, relativePath: "a.png" });
    expect(view.state.doc.toString()).toBe("@a.png @b.png ");
  });

  it("removes the placeholder and tells the user when the save fails", () => {
    const view = createView("x", 1);
    pasteImagesAsReferences(view, [image]);
    reply({ seq: requests()[0]!.seq, error: "disk full" });
    expect(view.state.doc.toString()).toBe("x");
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({ message: "disk full" })
    );
  });

  it("sends an unanswered image again after a reconnect, and only until answered", () => {
    const view = createView("", 0);
    pasteImagesAsReferences(view, [image]);
    const { seq } = requests()[0]!;
    resendPendingAttachments();
    expect(requests().map((request) => request.seq)).toEqual([seq, seq]);
    reply({ seq, relativePath: "a.png" });
    reply({ seq, relativePath: "a.png" });
    resendPendingAttachments();
    expect(requests()).toHaveLength(2);
    expect(view.state.doc.toString()).toBe("@a.png ");
  });

  it("gives up after five connected minutes, not counting time offline", () => {
    vi.useFakeTimers();
    const view = createView("", 0);
    pasteImagesAsReferences(view, [image]);
    window.__ctrlyokeTransportConnected = false;
    vi.advanceTimersByTime(20 * 60_000);
    expect(view.state.doc.toString()).toMatch(PLACEHOLDER);
    window.__ctrlyokeTransportConnected = true;
    vi.advanceTimersByTime(5 * 60_000);
    expect(view.state.doc.toString()).toBe("");
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("could not be saved"),
      })
    );
  });

  it("drops the image when its placeholder is deleted, and undo brings it back", async () => {
    const view = createView("", 0);
    pasteImagesAsReferences(view, [image]);
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length },
      userEvent: "delete.backward",
    });
    reply({ seq: requests()[0]!.seq, relativePath: "a.png" });
    expect(view.state.doc.toString()).toBe("");
    undo(view);
    await Promise.resolve();
    expect(view.state.doc.toString()).toBe("@a.png ");
  });

  it("undoes a finished paste without leaving a placeholder", async () => {
    const view = createView("x", 1);
    pasteImagesAsReferences(view, [image]);
    reply({ seq: requests()[0]!.seq, relativePath: "a.png" });
    undo(view);
    await Promise.resolve();
    expect(view.state.doc.toString()).toBe("x");
    redo(view);
    await Promise.resolve();
    expect(view.state.doc.toString()).toBe("x@a.png ");
  });

  it("marks a placeholder nobody is saving, as after a page reload", () => {
    const view = createView("[Pasting image… 0123456789]", 0);
    const chip = view.dom.querySelector<HTMLElement>(
      ".pending-attachment-chip"
    )!;
    expect(chip.dataset.state).toBe("interrupted");
    expect(chip.textContent).toBe("Image not saved");
  });

  it("skips images of an unsupported type", () => {
    const view = createView("", 0);
    pasteImagesAsReferences(view, [
      { blob: new Blob(["x"]), mimeType: "image/x-unknown" },
    ]);
    expect(view.state.doc.toString()).toBe("");
    expect(requests()).toHaveLength(0);
  });
});
