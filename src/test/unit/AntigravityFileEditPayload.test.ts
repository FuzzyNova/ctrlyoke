import * as assert from "assert";
import { suite, test } from "mocha";
import {
  buildAntigravityFileEditPatch,
  readAntigravityFileEdit,
  type AntigravityFileEdit,
} from "../../core/harness/antigravity/AntigravityFileEditPayload";
import {
  ANTIGRAVITY_FILE_EDIT_KINDS,
  ANTIGRAVITY_FILE_EDIT_LINE_OPS,
} from "../../core/harness/antigravity/AntigravityProtocolConstants";
import {
  editLines,
  encodeFailedStepPayload,
  encodeFileEditPayload,
  linesOf,
  type FileEditPayloadFixture,
} from "../helpers/antigravityStepDatabase";

const { ADDED, REMOVED, UNCHANGED } = ANTIGRAVITY_FILE_EDIT_LINE_OPS;
const FILE = "/workspace/sample.txt";

function numberedLines(count: number): string[] {
  return Array.from({ length: count }, (_value, index) => `line ${index + 1}`);
}

function decode(fixture: FileEditPayloadFixture): AntigravityFileEdit {
  const edit = readAntigravityFileEdit(encodeFileEditPayload(fixture));
  assert.ok(edit, "the payload decodes");
  return edit;
}

suite("AntigravityFileEditPayload", () => {
  suite("readAntigravityFileEdit", () => {
    test("decodes an edit_file diff (kind 3) past unrelated fields", () => {
      const edit = decode({
        kind: ANTIGRAVITY_FILE_EDIT_KINDS.EDIT,
        path: FILE,
        lines: editLines(["line 11", "line 12"], new Map([[1, "line twelve"]])),
      });
      assert.deepStrictEqual(edit, {
        kind: ANTIGRAVITY_FILE_EDIT_KINDS.EDIT,
        path: FILE,
        lines: [
          { text: "line 11", op: UNCHANGED },
          { text: "line 12", op: REMOVED },
          { text: "line twelve", op: ADDED },
          { text: "", op: UNCHANGED },
        ],
      });
    });

    test("decodes create (kind 1) and overwrite/append (kind 2)", () => {
      assert.strictEqual(
        decode({
          kind: ANTIGRAVITY_FILE_EDIT_KINDS.CREATE,
          path: FILE,
          lines: linesOf("hello\nworld\n", ADDED),
        }).kind,
        ANTIGRAVITY_FILE_EDIT_KINDS.CREATE
      );
      assert.strictEqual(
        decode({
          kind: ANTIGRAVITY_FILE_EDIT_KINDS.WRITE,
          path: FILE,
          lines: [
            ["a", REMOVED],
            ["x", ADDED],
          ],
        }).kind,
        ANTIGRAVITY_FILE_EDIT_KINDS.WRITE
      );
    });

    test("decodes non-ASCII text", () => {
      const edit = decode({
        kind: ANTIGRAVITY_FILE_EDIT_KINDS.EDIT,
        path: "/workspace/naïve.txt",
        lines: [
          ["café", REMOVED],
          ["日本語", ADDED],
        ],
      });
      assert.strictEqual(edit.path, "/workspace/naïve.txt");
      assert.deepStrictEqual(
        edit.lines.map((line) => line.text),
        ["café", "日本語"]
      );
    });

    test("returns undefined for another result type", () => {
      const payload = encodeFileEditPayload({
        kind: ANTIGRAVITY_FILE_EDIT_KINDS.EDIT,
        path: FILE,
        lines: [["a", UNCHANGED]],
        typeUrl: "type.googleapis.com/exa.cortex.core.tools.ReadFile",
      });
      assert.strictEqual(readAntigravityFileEdit(payload), undefined);
    });

    test("returns undefined for a failed step, which has no FileEdit", () => {
      assert.strictEqual(
        readAntigravityFileEdit(
          encodeFailedStepPayload("target content not found in the file")
        ),
        undefined
      );
    });

    test("returns undefined for truncated, empty or unexpected payloads", () => {
      const payload = encodeFileEditPayload({
        kind: ANTIGRAVITY_FILE_EDIT_KINDS.EDIT,
        path: FILE,
        lines: [["a", UNCHANGED]],
      });
      assert.strictEqual(
        readAntigravityFileEdit(payload.subarray(0, payload.length - 3)),
        undefined
      );
      assert.strictEqual(readAntigravityFileEdit(new Uint8Array()), undefined);
      assert.strictEqual(
        readAntigravityFileEdit(Uint8Array.from([0xff, 0xff, 0xff])),
        undefined
      );
      assert.strictEqual(
        readAntigravityFileEdit(
          encodeFileEditPayload({
            kind: ANTIGRAVITY_FILE_EDIT_KINDS.EDIT,
            path: FILE,
            lines: [["a", 9]],
          })
        ),
        undefined,
        "an unknown line op"
      );
      assert.strictEqual(
        readAntigravityFileEdit(
          encodeFileEditPayload({ kind: 9, path: FILE, lines: [] })
        ),
        undefined,
        "an unknown kind"
      );
    });
  });

  suite("buildAntigravityFileEditPatch", () => {
    test("a one-line edit in a large file is one hunk with 3 context lines", () => {
      const before = numberedLines(20_000);
      const patch = buildAntigravityFileEditPatch(
        decode({
          kind: ANTIGRAVITY_FILE_EDIT_KINDS.EDIT,
          path: FILE,
          lines: editLines(before, new Map([[9_999, "line ten thousand"]])),
        })
      );
      assert.deepStrictEqual(patch, [
        {
          oldStart: 9_997,
          oldLines: 7,
          newStart: 9_997,
          newLines: 7,
          lines: [
            " line 9997",
            " line 9998",
            " line 9999",
            "-line 10000",
            "+line ten thousand",
            " line 10001",
            " line 10002",
            " line 10003",
          ],
        },
      ]);
    });

    test("a multi-occurrence edit covers every change", () => {
      const before = Array.from({ length: 40 }, (_value, index) =>
        (index + 1) % 10 === 0 ? "TODO item" : `row ${index + 1}`
      );
      const changes = new Map(
        [9, 19, 29, 39].map((index) => [index, "DONE item"] as const)
      );
      const patch = buildAntigravityFileEditPatch(
        decode({
          kind: ANTIGRAVITY_FILE_EDIT_KINDS.EDIT,
          path: FILE,
          lines: editLines(before, changes),
        })
      );
      const changed = patch.flatMap((hunk) =>
        hunk.lines.filter((line) => /^[+-]/.test(line))
      );
      assert.strictEqual(
        changed.filter((line) => line === "-TODO item").length,
        4
      );
      assert.strictEqual(
        changed.filter((line) => line === "+DONE item").length,
        4
      );
      assert.deepStrictEqual(
        patch.map((hunk) => hunk.oldStart),
        [7, 17, 27, 37]
      );
    });

    test("an append adds lines at their real position", () => {
      const patch = buildAntigravityFileEditPatch(
        decode({
          kind: ANTIGRAVITY_FILE_EDIT_KINDS.WRITE,
          path: FILE,
          lines: [
            ...numberedLines(30).map((line) => [line, UNCHANGED] as const),
            ["appended", ADDED],
            ["", UNCHANGED],
          ],
        })
      );
      assert.deepStrictEqual(patch, [
        {
          oldStart: 28,
          oldLines: 3,
          newStart: 28,
          newLines: 4,
          lines: [" line 28", " line 29", " line 30", "+appended"],
        },
      ]);
    });

    test("a created file is all additions", () => {
      const patch = buildAntigravityFileEditPatch(
        decode({
          kind: ANTIGRAVITY_FILE_EDIT_KINDS.CREATE,
          path: FILE,
          lines: linesOf("hello\nworld\n", ADDED),
        })
      );
      assert.deepStrictEqual(
        patch.flatMap((hunk) => hunk.lines),
        ["+hello", "+world"]
      );
    });

    test("the trailing empty entry is the file's final newline", () => {
      const withNewline = buildAntigravityFileEditPatch(
        decode({
          kind: ANTIGRAVITY_FILE_EDIT_KINDS.EDIT,
          path: FILE,
          lines: editLines(["a", "b", "c"], new Map([[2, "C"]])),
        })
      );
      assert.deepStrictEqual(withNewline[0].lines, [" a", " b", "-c", "+C"]);

      // agy writes no trailing entry for a file without a final newline.
      const withoutNewline = buildAntigravityFileEditPatch(
        decode({
          kind: ANTIGRAVITY_FILE_EDIT_KINDS.EDIT,
          path: FILE,
          lines: [
            ["a", UNCHANGED],
            ["b", REMOVED],
            ["B", ADDED],
            ["c", UNCHANGED],
          ],
        })
      );
      assert.deepStrictEqual(withoutNewline[0].lines, [
        " a",
        "-b",
        "+B",
        " c",
        "\\ No newline at end of file",
      ]);
    });

    test("CRLF lines are LF-normalized like snapshot patches", () => {
      // agy keeps each CRLF line's "\r" (probed on agy 1.5.22).
      const patch = buildAntigravityFileEditPatch(
        decode({
          kind: ANTIGRAVITY_FILE_EDIT_KINDS.EDIT,
          path: FILE,
          lines: [
            ["alpha\r", UNCHANGED],
            ["beta\r", REMOVED],
            ["BETA\r", ADDED],
            ["gamma\r", UNCHANGED],
            ["", UNCHANGED],
          ],
        })
      );
      assert.deepStrictEqual(patch[0].lines, [
        " alpha",
        "-beta",
        "+BETA",
        " gamma",
      ]);
    });

    test("an unchanged file yields no hunks", () => {
      assert.deepStrictEqual(
        buildAntigravityFileEditPatch(
          decode({
            kind: ANTIGRAVITY_FILE_EDIT_KINDS.WRITE,
            path: FILE,
            lines: [
              ["a", UNCHANGED],
              ["", UNCHANGED],
            ],
          })
        ),
        []
      );
    });
  });
});
