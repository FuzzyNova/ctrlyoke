import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { EditorView, ViewPlugin, Decoration } from "@codemirror/view";
import { history, undo } from "@codemirror/commands";
import { MESSAGE_TYPES } from "@root/types/DashboardConstants";
import { MAX_PASTED_IMAGE_BYTES } from "@/types/messages";
import { createFileDropHandlers, readDroppedItems } from "@utils/droppedFiles";
import {
  installFileDropGuard,
  readFileRefDrag,
  writeFileRefDrag,
} from "@utils/fileDrag";
import {
  confirmAttachmentsReady,
  createPendingAttachmentExtension,
  resendPendingAttachments,
} from "@utils/pendingAttachments";
import { dispatchDrag, FakeDataTransfer, fakeFile } from "../fixtures/fileDrag";

const URI_LIST = "application/vnd.code.uri-list";
const PLACEHOLDER = /\[Attaching file… \d{10}\]/g;
const views: EditorView[] = [];
const post = vi.mocked(window.vscodeApi!.postMessage);

interface Posted {
  type: string;
  seq: number;
  uri?: string;
  name?: string;
  dataBase64?: string;
  message?: string;
}

function posted(...types: string[]): Posted[] {
  return post.mock.calls
    .map(([message]) => message as Posted)
    .filter((message) => types.includes(message.type));
}
const requests = () =>
  posted(MESSAGE_TYPES.RESOLVE_DROPPED_URI, MESSAGE_TYPES.SAVE_DROPPED_FILE);
const toasts = () =>
  posted(MESSAGE_TYPES.SHOW_NATIVE_FEEDBACK).map((toast) => toast.message);

function reply(type: string, data: Record<string, unknown>) {
  window.dispatchEvent(
    new MessageEvent("message", { data: { type, ...data } })
  );
}
const resolved = (seq: number, relativePath: string, isDirectory = false) =>
  reply(MESSAGE_TYPES.DROPPED_URI_RESOLVED, {
    seq,
    relativePath,
    isDirectory,
  });

/** `dropAt` is where the pointer is; jsdom has no layout to work that out. */
function createView(doc: string, dropAt = doc.length, extra = []) {
  const view = new EditorView({
    parent: document.body,
    doc,
    selection: { anchor: 0 },
    extensions: [
      history(),
      createPendingAttachmentExtension(),
      EditorView.domEventHandlers(createFileDropHandlers(() => false)),
      ...extra,
    ],
  });
  views.push(view);
  vi.spyOn(view, "posAtCoords").mockReturnValue(dropAt);
  return view;
}

function drop(view: EditorView, transfer: FakeDataTransfer) {
  return dispatchDrag(view.contentDOM, "drop", transfer);
}
const uriDrop = (...uris: string[]) =>
  new FakeDataTransfer({ data: { [URI_LIST]: uris.join("\r\n") } });

beforeAll(() => {
  // jsdom has no Range layout; CodeMirror measures after a scrollIntoView.
  if (!Range.prototype.getClientRects) {
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
  }
});

beforeEach(() => {
  post.mockClear();
  vi.stubGlobal(
    "FileReader",
    class {
      result = "data:application/octet-stream;base64,AQ==";
      onload: (() => unknown) | null = null;
      readAsDataURL() {
        this.onload?.();
      }
    }
  );
});

afterEach(() => {
  views.splice(0).forEach((view) => view.destroy());
});

describe("readDroppedItems", () => {
  const read = (transfer: FakeDataTransfer) =>
    readDroppedItems(transfer as unknown as DataTransfer);

  it("prefers the VS Code URI list, then files, then file URIs", () => {
    const files = [{ file: fakeFile("a.txt") }];
    const data = {
      [URI_LIST]: "file:///w/a\r\n# comment\r\n\r\nfile:///w/b\r\n",
      "text/uri-list": "file:///w/a",
    };
    expect(read(new FakeDataTransfer({ files, data }))).toEqual({
      uris: ["file:///w/a", "file:///w/b"],
    });
    expect(
      read(
        new FakeDataTransfer({
          files,
          data: { "text/uri-list": "file:///w/a" },
        })
      )
    ).toMatchObject({ files: [{ isFolder: false }] });
    expect(
      read(
        new FakeDataTransfer({
          data: {
            "text/uri-list":
              "http://a.test/x\r\nvscode-remote://ssh/w/b\r\nfile:///w/c",
          },
        })
      )
    ).toEqual({ uris: ["vscode-remote://ssh/w/b", "file:///w/c"] });
  });

  it("takes the files of a web image drag, not its web link", () => {
    const items = read(
      new FakeDataTransfer({
        files: [{ file: fakeFile("cat.png") }],
        data: { "text/uri-list": "https://a.test/cat.png" },
      })
    );
    expect(items).toMatchObject({ files: [{ isFolder: false }] });
  });

  it("leaves web links and plain text alone", () => {
    const drags: Record<string, string>[] = [
      { "text/uri-list": "https://a.test/" },
      { "text/plain": "hello" },
    ];
    for (const data of drags) {
      expect(read(new FakeDataTransfer({ data }))).toBeNull();
    }
  });
});

describe("dropping onto an editor", () => {
  it("inserts at the drop point, spaced from the text before it", () => {
    const view = createView("see this", 3);
    const event = drop(view, uriDrop("file:///w/a", "file:///w/dir"));

    expect(event.defaultPrevented).toBe(true);
    expect(view.state.doc.toString().replace(PLACEHOLDER, "*")).toBe(
      "see ** this"
    );
    expect(view.state.selection.main.head).toBe(view.state.doc.length - 5);
    expect(requests()).toMatchObject([
      { type: MESSAGE_TYPES.RESOLVE_DROPPED_URI, uri: "file:///w/a" },
      { type: MESSAGE_TYPES.RESOLVE_DROPPED_URI, uri: "file:///w/dir" },
    ]);

    const [file, directory] = requests();
    resolved(directory!.seq, "dir", true);
    resolved(file!.seq, "a.ts");
    expect(view.state.doc.toString()).toBe("see @a.ts @dir/  this");
  });

  it.each([
    ["", 0, ""],
    ["see ", 4, "see "],
    ["a\nb", 2, "a\n"],
  ])("adds no space at a boundary in %j", (doc, at, before) => {
    const view = createView(doc, at);
    drop(view, uriDrop("file:///w/a"));
    expect(view.state.doc.toString().slice(0, at + 1)).toBe(`${before}[`);
  });

  it("moves a drop inside a chip to the chip's nearer edge", () => {
    const chip = Decoration.set([Decoration.replace({}).range(2, 8)]);
    const atomic = ViewPlugin.define(() => ({}), {
      provide: () => EditorView.atomicRanges.of(() => chip),
    });
    for (const [at, expected] of [
      [3, "x *abcdef y"],
      [7, "x abcdef * y"],
    ] as const) {
      const view = createView("x abcdef y", at, [atomic] as never);
      drop(view, uriDrop("file:///w/a"));
      expect(view.state.doc.toString().replace(PLACEHOLDER, "*")).toBe(
        expected
      );
    }
  });

  it("uploads each file and reports refused ones together", () => {
    const view = createView("");
    drop(
      view,
      new FakeDataTransfer({
        files: [
          { file: fakeFile("scripts", 128), isDirectory: true },
          { file: fakeFile("empty.txt", 0) },
          { file: fakeFile("big.pdf", MAX_PASTED_IMAGE_BYTES + 1) },
          { file: fakeFile("huge.mov", MAX_PASTED_IMAGE_BYTES * 2) },
          { file: fakeFile("ok.txt", MAX_PASTED_IMAGE_BYTES) },
        ],
      })
    );

    expect(requests()).toMatchObject([
      {
        type: MESSAGE_TYPES.SAVE_DROPPED_FILE,
        name: "ok.txt",
        dataBase64: "AQ==",
      },
    ]);
    expect(toasts()).toEqual([
      `Folders can't be attached: "scripts".`,
      `Empty files can't be attached: "empty.txt".`,
      `Files over 15 MB can't be attached: "big.pdf", "huge.mov".`,
    ]);
    reply(MESSAGE_TYPES.DROPPED_FILE_SAVED, {
      seq: requests()[0]!.seq,
      relativePath: ".ctrlyoke/attachments/h/ok.txt",
    });
    expect(view.state.doc.toString()).toBe("@.ctrlyoke/attachments/h/ok.txt ");
  });

  it("claims a drop whose files are all refused, inserting nothing", () => {
    const view = createView("x");
    const event = drop(
      view,
      new FakeDataTransfer({ files: [{ file: fakeFile("e", 0) }] })
    );
    expect(event.defaultPrevented).toBe(true);
    expect(view.state.doc.toString()).toBe("x");
  });

  it("removes only the item that failed", () => {
    const view = createView("");
    drop(view, uriDrop("file:///w/a", "file:///w/b"));
    const [first, second] = requests();
    reply(MESSAGE_TYPES.DROPPED_URI_RESOLVED, {
      seq: first!.seq,
      error: "no such file",
    });
    resolved(second!.seq, "b.ts");
    expect(view.state.doc.toString()).toBe("@b.ts ");
    expect(toasts()).toEqual(["no such file"]);
  });

  it("blocks Run while attaching and repeats the request after a reconnect", () => {
    const view = createView("");
    drop(view, uriDrop("file:///w/a"));
    expect(confirmAttachmentsReady(view.state.doc.toString())).toBe(false);
    expect(toasts()).toEqual([
      "A file is still being attached. Wait for it to finish, or delete it from the prompt.",
    ]);
    const { seq } = requests()[0]!;
    resendPendingAttachments();
    // Earlier tests' unanswered requests are resent too.
    expect(requests().filter((request) => request.seq === seq)).toHaveLength(2);
    resolved(requests()[0]!.seq, "a.ts");
    expect(confirmAttachmentsReady(view.state.doc.toString())).toBe(true);
  });

  it("undoes a finished drop without leaving a placeholder", async () => {
    const view = createView("x");
    drop(view, uriDrop("file:///w/a"));
    resolved(requests()[0]!.seq, "a.ts");
    expect(view.state.doc.toString()).toBe("x @a.ts ");
    undo(view);
    await Promise.resolve();
    // The drop's own leading space is a step of its own after that.
    expect(view.state.doc.toString()).toBe("x ");
    undo(view);
    expect(view.state.doc.toString()).toBe("x");
  });
});

const FILE_REF = "application/vnd.ctrlyoke.file-ref";
const refDrag = (payload: unknown, extra: Record<string, string> = {}) =>
  new FakeDataTransfer({
    data: {
      [FILE_REF]:
        typeof payload === "string" ? payload : JSON.stringify(payload),
      ...extra,
    },
  });

describe("dragged references", () => {
  const asTransfer = (fake: FakeDataTransfer) =>
    fake as unknown as DataTransfer;

  it("writes both types and reads them back", () => {
    const transfer = new FakeDataTransfer({ data: { "text/html": "x" } });
    writeFileRefDrag(asTransfer(transfer), ["@a.ts", "@dir/"]);
    expect(transfer.types).toEqual([FILE_REF, "text/plain"]);
    expect(transfer.getData("text/plain")).toBe("@a.ts @dir/");
    expect(transfer.effectAllowed).toBe("copy");
    expect(readFileRefDrag(asTransfer(transfer))).toEqual(["@a.ts", "@dir/"]);
  });

  it.each([
    "not json",
    '"@a.ts"',
    "[]",
    "[1]",
    '["plain"]',
    '["see @a.ts"]',
    '["@a.ts "]',
    '["@a.ts @b.ts"]',
    '["`@a.ts`"]',
    '["@a.ts", "rm -rf"]',
  ])("rejects the payload %s", (payload) => {
    expect(readFileRefDrag(asTransfer(refDrag(payload)))).toBeNull();
  });

  it("inserts several at once, ahead of every other type", () => {
    const view = createView("see this", 3);
    const transfer = refDrag(["@a.ts", "@b.ts"], { [URI_LIST]: "file:///w/c" });
    expect(drop(view, transfer).defaultPrevented).toBe(true);
    expect(view.state.doc.toString()).toBe("see @a.ts @b.ts this");
    expect(view.state.selection.main.head).toBe("see @a.ts @b.ts ".length);
    expect(requests()).toHaveLength(0);
    undo(view);
    expect(view.state.doc.toString()).toBe("see this");
  });

  it.each([
    ["", 0, "@a.ts "],
    ["word", 4, "word @a.ts "],
    ["word", 0, "@a.ts word"],
  ])("spaces a drop into %j at %i", (doc, at, expected) => {
    const view = createView(doc, at);
    drop(view, refDrag(["@a.ts"]));
    expect(view.state.doc.toString()).toBe(expected);
  });

  it("falls through to the later checks when malformed", () => {
    const view = createView("");
    drop(view, refDrag(["nope"], { [URI_LIST]: "file:///w/a" }));
    expect(requests()).toMatchObject([{ uri: "file:///w/a" }]);
  });

  it("accepts the type in dragover as a copy", () => {
    const view = createView("");
    const transfer = refDrag(["@a.ts"]);
    const event = dispatchDrag(view.contentDOM, "dragover", transfer);
    expect(event.defaultPrevented).toBe(true);
    expect(transfer.dropEffect).toBe("copy");
  });
});

describe("installFileDropGuard", () => {
  const files = () =>
    new FakeDataTransfer({ files: [{ file: fakeFile("a") }] });
  let remove: () => void;
  beforeEach(() => {
    remove = installFileDropGuard();
  });
  afterEach(() => {
    remove();
    document.body.replaceChildren();
  });

  it.each(["dragover", "drop"] as const)(
    "cancels an unclaimed file %s",
    (type) => {
      const transfer = files();
      transfer.dropEffect = "copy";
      expect(dispatchDrag(document.body, type, transfer).defaultPrevented).toBe(
        true
      );
      expect(transfer.dropEffect).toBe("none");
    }
  );

  it("leaves editable content, claimed drags, and other drags alone", () => {
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    const chip = editable.appendChild(document.createElement("span"));
    chip.setAttribute("contenteditable", "false");
    const claimed = document.createElement("div");
    claimed.addEventListener("dragover", (event) => event.preventDefault());
    document.body.append(editable, claimed);

    expect(dispatchDrag(chip, "dragover", files()).defaultPrevented).toBe(
      false
    );
    const transfer = files();
    transfer.dropEffect = "copy";
    dispatchDrag(claimed, "dragover", transfer);
    expect(transfer.dropEffect).toBe("copy");
    const text = new FakeDataTransfer({ data: { "text/plain": "x" } });
    expect(dispatchDrag(document.body, "dragover", text).defaultPrevented).toBe(
      false
    );
  });
});
