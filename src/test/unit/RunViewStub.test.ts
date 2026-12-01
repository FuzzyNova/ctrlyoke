import * as assert from "assert";
import type { CliEvent, RunViewBodyRef } from "../../types/CliOutputTypes";
import {
  CLI_EVENT_TYPES,
  OPERATION_STATUS,
} from "../../types/DashboardConstants";
import {
  isPagedStructuredEventType,
  RUN_VIEW_PREVIEW_MAX_CHARS,
  RUN_VIEW_SHAPE_HEAD_LINES,
  RUN_VIEW_STUB_FIELDS,
  type PagedStructuredEventType,
} from "../../utils/RunViewPaging";
import {
  extractPagedEventBody,
  fillPagedEventBody,
  measureRunViewBodyBytes,
  stubPagedEvent,
} from "../../utils/RunViewStub";

const REF: RunViewBodyRef = { pageId: "p1", bodyId: "b1", bytes: 0 };
const BIG = "line of output\n".repeat(4000);
const LONG_COMMAND = `echo ${"x".repeat(500)}`;

const PATCH = [
  {
    oldStart: 1,
    oldLines: 3,
    newStart: 1,
    newLines: 4,
    lines: [" keep", "-old", "+new", "+extra", " tail"],
  },
  {
    oldStart: 20,
    oldLines: 2,
    newStart: 21,
    newLines: 2,
    lines: ["-gone", " ctx"],
  },
];

function pagedEvents(): Record<PagedStructuredEventType, CliEvent> {
  return {
    [CLI_EVENT_TYPES.TOOL_CALL]: {
      type: CLI_EVENT_TYPES.TOOL_CALL,
      timestamp: 1000,
      completedTimestamp: 1500,
      data: {
        id: "call-1",
        name: "Grep",
        parameters: { pattern: "needle", glob: "**/*.ts", blob: BIG },
        result: { success: true, output: BIG },
        subagentSpawn: undefined,
      },
    },
    [CLI_EVENT_TYPES.TOOL_RESULT]: {
      type: CLI_EVENT_TYPES.TOOL_RESULT,
      timestamp: 1100,
      data: {
        toolCallId: "call-2",
        result: { success: false, output: BIG, error: "exit 2" },
      },
    },
    [CLI_EVENT_TYPES.BASH_COMMAND]: {
      type: CLI_EVENT_TYPES.BASH_COMMAND,
      timestamp: 1200,
      data: {
        command: LONG_COMMAND,
        workingDir: "/work",
        exitCode: 1,
        output: BIG,
        error: "boom",
        status: OPERATION_STATUS.FAILED,
        toolCallId: "call-3",
      },
    },
    [CLI_EVENT_TYPES.FILE_EDIT]: {
      type: CLI_EVENT_TYPES.FILE_EDIT,
      timestamp: 1300,
      data: {
        path: "src/a.ts",
        oldContent: BIG,
        newContent: `${BIG}more\n`,
        structuredPatch: PATCH,
        status: OPERATION_STATUS.COMPLETED,
        userModified: false,
        replaceAll: true,
        success: true,
        error: undefined,
        toolCallId: "call-4",
      },
    },
    [CLI_EVENT_TYPES.FILE_WRITE]: {
      type: CLI_EVENT_TYPES.FILE_WRITE,
      timestamp: 1400,
      data: {
        path: "src/new.ts",
        content: `${BIG}é`,
        status: OPERATION_STATUS.COMPLETED,
        success: true,
        toolCallId: "call-5",
      },
    },
    [CLI_EVENT_TYPES.FILE_READ]: {
      type: CLI_EVENT_TYPES.FILE_READ,
      timestamp: 1500,
      data: {
        path: "src/read.ts",
        content: BIG,
        toolCallId: "call-6",
        lineStart: 10,
        lineEnd: 99,
        status: OPERATION_STATUS.COMPLETED,
        success: true,
      },
    },
    [CLI_EVENT_TYPES.FILE_DELETE]: {
      type: CLI_EVENT_TYPES.FILE_DELETE,
      timestamp: 1600,
      data: { path: "src/old.ts", success: true, toolCallId: "call-7" },
    },
    [CLI_EVENT_TYPES.MCP_TOOL_CALL]: {
      type: CLI_EVENT_TYPES.MCP_TOOL_CALL,
      timestamp: 1700,
      data: {
        server: "docs",
        tool: "search",
        via: undefined,
        toolCallId: "call-8",
        parameters: { query: "paging", limit: 5, context: BIG },
        result: { success: true, output: BIG },
      },
    },
  };
}

/** JSON round trip drops `undefined` keys, matching events read from storage. */
function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function leafPaths(data: unknown): string[] {
  const record = data as Record<string, unknown>;
  return Object.entries(record).flatMap(([key, value]) =>
    key === "result" && value && typeof value === "object"
      ? Object.keys(value).map((inner) => `result.${inner}`)
      : [key]
  );
}

suite("RunViewStub", () => {
  const events = plain(pagedEvents());
  const types = Object.keys(RUN_VIEW_STUB_FIELDS) as PagedStructuredEventType[];

  test("fixtures cover every paged type", () => {
    assert.deepStrictEqual(Object.keys(events).sort(), [...types].sort());
  });

  for (const type of types) {
    suite(type, () => {
      const spec = RUN_VIEW_STUB_FIELDS[type];

      test("round trips: fill(stub, extract) deep-equals the original", () => {
        const original = plain(events[type]);
        const body = extractPagedEventBody(original) ?? {};
        const stub = stubPagedEvent(original, REF);
        assert.deepStrictEqual(fillPagedEventBody(stub, body), original);
      });

      test("does not mutate its input", () => {
        const original = plain(events[type]);
        const snapshot = plain(original);
        const stub = stubPagedEvent(original, REF);
        extractPagedEventBody(original);
        assert.deepStrictEqual(original, snapshot);
        assert.notStrictEqual(stub, original);
        assert.notStrictEqual(stub.data, original.data);
        fillPagedEventBody(stub, extractPagedEventBody(original) ?? {});
        assert.deepStrictEqual(original, snapshot);
      });

      test("the body holds exactly the removed and previewed fields", () => {
        const body = extractPagedEventBody(events[type]) ?? {};
        const declared = [...spec.remove, ...spec.preview] as string[];
        assert.deepStrictEqual(
          Object.keys(body).sort(),
          declared.sort(),
          "every declared field is present in the fixture and large enough"
        );
        JSON.parse(JSON.stringify(body));
      });

      test("the stub keeps every other field and the estimate inputs", () => {
        const original = events[type];
        const stub = stubPagedEvent(original, REF);
        const dataPaths = leafPaths(stub.data);
        const keptOrPreview = [...spec.keep, ...spec.preview] as string[];
        for (const path of dataPaths) {
          assert.ok(
            keptOrPreview.includes(path),
            `${path} is in the stub but not declared keep/preview`
          );
        }
        for (const path of spec.remove as readonly string[]) {
          assert.ok(!dataPaths.includes(path), `${path} must be removed`);
        }
        assert.strictEqual(stub.timestamp, original.timestamp);
        assert.strictEqual(
          stub.completedTimestamp,
          original.completedTimestamp
        );
        assert.deepStrictEqual(
          Object.keys(stub.stubEstimate ?? {}).sort(),
          [...spec.estimate].sort()
        );
        const hasBody = spec.remove.length + spec.preview.length > 0;
        assert.deepStrictEqual(stub.body, hasBody ? REF : undefined);
      });
    });
  }

  test("ids and header fields survive in the stub", () => {
    const e = pagedEvents();
    const bash = stubPagedEvent(e[CLI_EVENT_TYPES.BASH_COMMAND], REF);
    assert.deepStrictEqual(
      { ...(bash.data as object), command: undefined },
      {
        command: undefined,
        workingDir: "/work",
        exitCode: 1,
        error: "boom",
        status: OPERATION_STATUS.FAILED,
        toolCallId: "call-3",
      }
    );
    const edit = stubPagedEvent(e[CLI_EVENT_TYPES.FILE_EDIT], REF);
    assert.strictEqual((edit.data as { path: string }).path, "src/a.ts");
    assert.strictEqual(
      (edit.data as { toolCallId: string }).toolCallId,
      "call-4"
    );
  });

  test("previews are capped by the named constant", () => {
    const bash = stubPagedEvent(
      pagedEvents()[CLI_EVENT_TYPES.BASH_COMMAND],
      REF
    );
    const command = (bash.data as { command: string }).command;
    assert.strictEqual(command.length, RUN_VIEW_PREVIEW_MAX_CHARS);
    assert.strictEqual(command, LONG_COMMAND.slice(0, command.length));
    assert.strictEqual(
      (
        extractPagedEventBody(pagedEvents()[CLI_EVENT_TYPES.BASH_COMMAND]) as {
          command: string;
        }
      ).command,
      LONG_COMMAND
    );

    const result = stubPagedEvent(
      pagedEvents()[CLI_EVENT_TYPES.TOOL_RESULT],
      REF
    );
    assert.strictEqual(
      (result.data as { result: { output: string } }).result.output.length,
      RUN_VIEW_PREVIEW_MAX_CHARS
    );
  });

  test("a cap that lands inside a surrogate pair is moved back", () => {
    const command = `${"a".repeat(RUN_VIEW_PREVIEW_MAX_CHARS - 1)}😀tail`;
    const event: CliEvent = {
      type: CLI_EVENT_TYPES.BASH_COMMAND,
      data: { command },
    };
    const preview = (stubPagedEvent(event, REF).data as { command: string })
      .command;
    assert.strictEqual(preview, "a".repeat(RUN_VIEW_PREVIEW_MAX_CHARS - 1));
  });

  test("small previewed values stay in the stub and out of the body", () => {
    const event: CliEvent = {
      type: CLI_EVENT_TYPES.BASH_COMMAND,
      data: { command: "ls", output: "a\nb\n", exitCode: 0 },
    };
    const stub = stubPagedEvent(event, REF);
    assert.strictEqual((stub.data as { command: string }).command, "ls");
    assert.deepStrictEqual(Object.keys(extractPagedEventBody(event) ?? {}), [
      "output",
    ]);
  });

  test("parameters keep their keys; only long values are shortened", () => {
    const stub = stubPagedEvent(pagedEvents()[CLI_EVENT_TYPES.TOOL_CALL], REF);
    const parameters = (stub.data as { parameters: Record<string, string> })
      .parameters;
    assert.deepStrictEqual(Object.keys(parameters), [
      "pattern",
      "glob",
      "blob",
    ]);
    assert.strictEqual(parameters.pattern, "needle");
    assert.strictEqual(parameters.blob.length, RUN_VIEW_PREVIEW_MAX_CHARS);

    const mcp = stubPagedEvent(
      pagedEvents()[CLI_EVENT_TYPES.MCP_TOOL_CALL],
      REF
    );
    const mcpParameters = (mcp.data as { parameters: Record<string, unknown> })
      .parameters;
    assert.strictEqual(mcpParameters.limit, 5, "small values stay structured");
    assert.strictEqual(
      (mcpParameters.context as string).length,
      RUN_VIEW_PREVIEW_MAX_CHARS
    );

    const small: CliEvent = {
      type: CLI_EVENT_TYPES.MCP_TOOL_CALL,
      data: {
        server: "s",
        tool: "t",
        parameters: { query: "paging", limit: 5 },
      },
    };
    assert.deepStrictEqual(
      (stubPagedEvent(small, REF).data as { parameters: unknown }).parameters,
      { query: "paging", limit: 5 },
      "small parameters stay as they are"
    );
    assert.strictEqual(extractPagedEventBody(small), undefined);
  });

  test("estimate inputs record shapes of the removed bodies", () => {
    const e = pagedEvents();
    const bash = stubPagedEvent(e[CLI_EVENT_TYPES.BASH_COMMAND], REF);
    assert.strictEqual(bash.stubEstimate?.outputShape?.chars, BIG.length);
    assert.strictEqual(bash.stubEstimate?.outputShape?.lines, 4001);
    assert.strictEqual(
      bash.stubEstimate?.outputShape?.headLineLengths.length,
      RUN_VIEW_SHAPE_HEAD_LINES
    );
    assert.strictEqual(bash.stubEstimate?.outputMatchesError, false);

    const same = stubPagedEvent(
      {
        type: CLI_EVENT_TYPES.BASH_COMMAND,
        data: { command: "x", output: " same \n", error: "same" },
      },
      REF
    );
    assert.strictEqual(same.stubEstimate?.outputMatchesError, true);

    const write = stubPagedEvent(e[CLI_EVENT_TYPES.FILE_WRITE], REF);
    assert.strictEqual(write.stubEstimate?.contentBytes, BIG.length + 2);

    const edit = stubPagedEvent(e[CLI_EVENT_TYPES.FILE_EDIT], REF);
    assert.deepStrictEqual(edit.stubEstimate?.diff, {
      source: "patch",
      hunkCount: 2,
      addedLines: 2,
      removedLines: 2,
      patchLines: 7,
      hunks: [
        {
          oldStart: 1,
          oldLines: 3,
          newStart: 1,
          newLines: 4,
          prefixes: " -++ ",
          lengths: [4, 3, 3, 5, 4],
        },
        {
          oldStart: 20,
          oldLines: 2,
          newStart: 21,
          newLines: 2,
          prefixes: "- ",
          lengths: [4, 3],
        },
      ],
    });

    const contentEdit = stubPagedEvent(
      {
        type: CLI_EVENT_TYPES.FILE_EDIT,
        data: { path: "a", oldContent: "a\nb", newContent: "a\nb\nc" },
      },
      REF
    );
    assert.deepStrictEqual(contentEdit.stubEstimate?.diff, {
      source: "content",
      hunkCount: 0,
      addedLines: 0,
      removedLines: 0,
      patchLines: 0,
      oldLineCount: 2,
      newLineCount: 3,
    });

    const call = stubPagedEvent(e[CLI_EVENT_TYPES.TOOL_CALL], REF);
    assert.deepStrictEqual(Object.keys(call.stubEstimate ?? {}).sort(), [
      "outputShape",
      "paramsShape",
    ]);
    assert.strictEqual(
      call.stubEstimate?.paramsShape?.lines,
      4003,
      "pattern and glob take a line each; blob adds its 4001 lines"
    );
  });

  test("a bash shape counts the layout text, not the raw bytes", () => {
    const stub = stubPagedEvent(
      {
        type: CLI_EVENT_TYPES.BASH_COMMAND,
        data: {
          command: "x",
          output: "\u001b[32mok\u001b[0m\r\n\tindented\r\n",
          error: "ok\n    indented",
        },
      },
      REF
    );
    // "ok", then "    indented" (a tab is four columns), then the trailing break.
    assert.deepStrictEqual(stub.stubEstimate?.outputShape, {
      chars: 2 + 1 + 12 + 1,
      lines: 3,
      headLineLengths: [2, 12, 0],
    });
    // Sanitizing and normalizing make the two equal, as the row's duplicate check does.
    assert.strictEqual(stub.stubEstimate?.outputMatchesError, true);
  });

  test("whitespace-only output is flagged blank", () => {
    const shape = stubPagedEvent(
      {
        type: CLI_EVENT_TYPES.BASH_COMMAND,
        data: { command: "x", output: "  \n\n" },
      },
      REF
    ).stubEstimate?.outputShape;
    assert.strictEqual(shape?.blank, true);
    assert.strictEqual(shape?.chars, 4);
  });

  test("a patch keeps its layout skeleton but not its text", () => {
    const stub = stubPagedEvent(
      {
        type: CLI_EVENT_TYPES.FILE_EDIT,
        data: {
          path: "a.ts",
          structuredPatch: [
            {
              oldStart: 1,
              oldLines: 2,
              newStart: 1,
              newLines: 1,
              lines: ["-\tsecret", "+", "", "\\ No newline at end of file"],
            },
          ],
        },
      },
      REF
    );
    assert.deepStrictEqual(stub.stubEstimate?.diff?.hunks, [
      {
        oldStart: 1,
        oldLines: 2,
        newStart: 1,
        newLines: 1,
        prefixes: "-+?\\",
        lengths: [10, 0, 0, 26],
      },
    ]);
    assert.ok(!JSON.stringify(stub).includes("secret"));
  });

  test("an event with no body carries no estimate inputs", () => {
    const stub = stubPagedEvent(
      {
        type: CLI_EVENT_TYPES.TOOL_CALL,
        data: {
          id: "c",
          name: "Read",
          parameters: { file_path: "a.ts" },
          result: { success: false, error: "ENOENT" },
        },
      },
      REF
    );
    assert.strictEqual(stub.body, undefined);
    assert.strictEqual(stub.stubEstimate, undefined);
  });

  test("text shapes handle empty, single-line and head-capped text", () => {
    const shape = (output: string) =>
      stubPagedEvent(
        { type: CLI_EVENT_TYPES.BASH_COMMAND, data: { command: "x", output } },
        REF
      ).stubEstimate?.outputShape;
    assert.deepStrictEqual(shape(""), {
      chars: 0,
      lines: 1,
      headLineLengths: [0],
    });
    assert.deepStrictEqual(shape("ab\n\ncde"), {
      chars: 7,
      lines: 3,
      headLineLengths: [2, 0, 3],
    });
  });

  test("the stub's JSON is far smaller than the original for a large body", () => {
    const e = pagedEvents();
    for (const type of [
      CLI_EVENT_TYPES.TOOL_CALL,
      CLI_EVENT_TYPES.TOOL_RESULT,
      CLI_EVENT_TYPES.BASH_COMMAND,
      CLI_EVENT_TYPES.FILE_EDIT,
      CLI_EVENT_TYPES.FILE_WRITE,
      CLI_EVENT_TYPES.FILE_READ,
      CLI_EVENT_TYPES.MCP_TOOL_CALL,
    ] as const) {
      const original = JSON.stringify(e[type]).length;
      const stub = JSON.stringify(stubPagedEvent(e[type], REF)).length;
      assert.ok(stub * 20 < original, `${type}: ${stub} vs ${original}`);
    }
    const body = extractPagedEventBody(e[CLI_EVENT_TYPES.FILE_READ]);
    assert.ok(measureRunViewBodyBytes(body ?? {}) > BIG.length);
  });

  test("an event with nothing to move gets no body ref", () => {
    const del = pagedEvents()[CLI_EVENT_TYPES.FILE_DELETE];
    assert.strictEqual(extractPagedEventBody(del), undefined);
    const stub = stubPagedEvent(del, REF);
    assert.strictEqual(stub.body, undefined);
    assert.deepStrictEqual(stub, del);
    assert.notStrictEqual(stub.data, del.data);
  });

  test("stubbing a stub is a no-op", () => {
    const once = stubPagedEvent(pagedEvents()[CLI_EVENT_TYPES.FILE_READ], REF);
    assert.strictEqual(stubPagedEvent(once, { ...REF, bodyId: "other" }), once);
    assert.strictEqual(extractPagedEventBody(once), undefined);
  });

  test("non-paged events pass through unchanged", () => {
    const text: CliEvent = {
      type: CLI_EVENT_TYPES.TEXT,
      data: { text: BIG },
    };
    assert.strictEqual(stubPagedEvent(text, REF), text);
    assert.strictEqual(extractPagedEventBody(text), undefined);
    for (const type of Object.values(CLI_EVENT_TYPES)) {
      if (isPagedStructuredEventType(type)) continue;
      const event: CliEvent = { type, data: { text: BIG } as never };
      assert.strictEqual(stubPagedEvent(event, REF), event, type);
    }
  });

  test("table paths all exist in the fixtures' data", () => {
    for (const type of types) {
      const data = events[type].data as unknown as Record<string, unknown>;
      const spec = RUN_VIEW_STUB_FIELDS[type];
      const declared = [...spec.remove, ...spec.keep, ...spec.preview];
      const present = new Set(leafPaths(data));
      const absent = declared.filter((path) => !present.has(path));
      // Optional fields (e.g. `via`, `error` on a success) may be unset in a
      // fixture; the body test above proves every remove/preview path is set.
      for (const path of absent) {
        assert.ok(
          spec.keep.includes(path as never),
          `${type}: ${path} is neither present nor an optional keep`
        );
      }
    }
  });
});
