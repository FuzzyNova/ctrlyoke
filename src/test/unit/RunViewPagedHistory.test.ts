import { findRunViewBodyCandidates } from "../../utils/RunViewBodyFind";
import { RUN_VIEW_FIND_MAX_CANDIDATES } from "../../utils/RunViewPaging";
import * as assert from "assert";
import type { CliEvent, UnifiedDiffHunk } from "../../types/CliOutputTypes";
import {
  CLI_EVENT_TYPES,
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  OPERATION_STATUS,
  OUTPUT_ACTIVITY_KINDS,
  OUTPUT_HISTORY_KINDS,
} from "../../types/DashboardConstants";
import type {
  OrderedCliHistoryEntry,
  OutputActivityEntry,
  SnapshotFileChange,
  WorkflowOutputHistory,
} from "../../types/OutputHistoryTypes";
import { normalizeCliEvents } from "../../utils/CliEventNormalizer";
import { normalizeStructuredActivityEvents } from "../../utils/OutputAttemptIdentity";
import {
  buildPagedRunHistory,
  expandPagedAggregateEvents,
  fillPagedRunHistory,
  RUN_VIEW_PAGE_KINDS,
} from "../../utils/RunViewPagedHistory";
import {
  isPagedStructuredEventType,
  RUN_VIEW_PREVIEW_MAX_CHARS,
} from "../../utils/RunViewPaging";
import {
  extractPagedEventBody,
  measureRunViewBodyBytes,
  stubPagedEvent,
} from "../../utils/RunViewStub";

const queue = (stepIndex: number) =>
  ({ kind: FINAL_STEP_PHASES.QUEUE, stepIndex }) as const;
const finalPass = { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 0 } as const;

const lines = (count: number, make: (i: number) => string): string =>
  Array.from({ length: count }, (_, i) => make(i)).join("\n");

const PATCH: UnifiedDiffHunk[] = [
  {
    oldStart: 3,
    oldLines: 3,
    newStart: 3,
    newLines: 4,
    lines: [" a", "-b", "+c", "+d", " e"],
  },
];

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

const bash = (
  toolCallId: string,
  status: string,
  extra: Record<string, unknown> = {}
): CliEvent =>
  ({
    type: CLI_EVENT_TYPES.BASH_COMMAND,
    data: { command: "npm test", toolCallId, status, ...extra },
  }) as CliEvent;

const text = (value: string): CliEvent => ({
  type: CLI_EVENT_TYPES.TEXT,
  data: { text: value },
});

interface FixtureAttempt {
  target: OutputActivityEntry["target"];
  attemptIndex: number;
  slices: CliEvent[][];
}

function fixtureAttempts(): FixtureAttempt[] {
  return [
    {
      target: queue(0),
      attemptIndex: 0,
      slices: [
        [
          text("Looking around."),
          {
            type: CLI_EVENT_TYPES.THINKING,
            data: { text: "Where does the helper belong?" },
          },
          {
            type: CLI_EVENT_TYPES.TOOL_CALL,
            data: {
              id: "tool-grep",
              name: "Grep",
              parameters: { pattern: "needle", glob: "**/*.ts" },
            },
          },
          bash("bash-1", OPERATION_STATUS.INITIATED),
        ],
        [text("Waiting for grep.")],
        [
          {
            type: CLI_EVENT_TYPES.TOOL_RESULT,
            data: {
              toolCallId: "tool-grep",
              result: {
                success: true,
                output: lines(60, (i) => `src/file-${i}.ts:${i}: match`),
              },
            },
          },
          bash("bash-1", OPERATION_STATUS.COMPLETED, {
            exitCode: 0,
            output: lines(40, (i) => `ok ${i}`),
          }),
        ],
        [
          {
            type: CLI_EVENT_TYPES.FILE_EDIT,
            data: {
              path: "src/a.ts",
              toolCallId: "edit-1",
              status: OPERATION_STATUS.INITIATED,
            },
          } as CliEvent,
        ],
        [
          {
            type: CLI_EVENT_TYPES.FILE_EDIT,
            data: {
              path: "src/a.ts",
              toolCallId: "edit-1",
              status: OPERATION_STATUS.COMPLETED,
              structuredPatch: PATCH,
              success: true,
            },
          } as CliEvent,
          {
            type: CLI_EVENT_TYPES.FILE_WRITE,
            data: {
              path: "src/new.ts",
              toolCallId: "write-1",
              status: OPERATION_STATUS.COMPLETED,
              content: lines(30, (i) => `export const v${i} = ${i};`),
              success: true,
            },
          } as CliEvent,
          {
            type: CLI_EVENT_TYPES.FILE_READ,
            data: {
              path: "src/read.ts",
              toolCallId: "read-1",
              status: OPERATION_STATUS.COMPLETED,
              content: lines(50, (i) => `line ${i}`),
              success: true,
            },
          } as CliEvent,
          {
            type: CLI_EVENT_TYPES.FILE_DELETE,
            data: { path: "src/old.ts", success: true },
          } as CliEvent,
        ],
      ],
    },
    {
      target: queue(0),
      attemptIndex: 1,
      slices: [
        [
          text("Retrying."),
          {
            type: CLI_EVENT_TYPES.MCP_TOOL_CALL,
            data: {
              server: "github",
              tool: "search_issues",
              toolCallId: "mcp-1",
              parameters: { query: "is:open" },
              result: { success: true, output: lines(20, (i) => `issue ${i}`) },
            },
          } as CliEvent,
        ],
      ],
    },
    {
      target: finalPass,
      attemptIndex: 0,
      slices: [
        [text("Final pass.")],
        [
          bash("bash-final", OPERATION_STATUS.COMPLETED, {
            command: "git status",
            output: " M src/a.ts\n",
          }),
        ],
      ],
    },
  ];
}

function makeHistory(): WorkflowOutputHistory {
  const activityEntries: OutputActivityEntry[] = [];
  const orderedEntries: OrderedCliHistoryEntry[] = [];
  let sequence = 1;
  for (const attempt of fixtureAttempts()) {
    const raw: CliEvent[] = [];
    for (const events of attempt.slices) {
      activityEntries.push({
        timestampMs: 1_000 + sequence,
        sequence,
        target: attempt.target,
        runIndex: 0,
        attemptIndex: attempt.attemptIndex,
        kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
        events,
      });
      raw.push(...events);
      sequence += 1;
    }
    // An unrelated non-structured activity between attempts.
    activityEntries.push({
      timestampMs: 1_000 + sequence,
      sequence,
      target: attempt.target,
      runIndex: 0,
      attemptIndex: attempt.attemptIndex,
      kind: OUTPUT_ACTIVITY_KINDS.TEXT,
      text: "streamed text",
    });
    sequence += 1;
    orderedEntries.push({
      kind: OUTPUT_HISTORY_KINDS.CLI,
      target: attempt.target,
      runIndex: 0,
      attemptIndex: attempt.attemptIndex,
      cliOutput: {
        structured: { events: normalizeCliEvents(raw), metadata: {} },
        elapsed: 1,
        isStreaming: false,
        timestampMs: 1_000 + sequence,
      },
      timestampMs: 1_000 + sequence,
      sequence,
    } as OrderedCliHistoryEntry);
    sequence += 1;
  }
  const change = (path: string, patch: boolean): SnapshotFileChange =>
    ({
      path,
      changeType: "modified",
      afterHash: `hash-${path}`,
      ...(patch ? { structuredPatch: PATCH } : {}),
    }) as SnapshotFileChange;
  return {
    workflowId: "paged-fixture",
    runId: 1,
    startedAt: 1_000,
    executionState: EXECUTION_STATES.COMPLETED,
    promptOutputs: {
      0: {
        workspaceSnapshot: {
          capturedAt: 1,
          strategy: "git",
          changedFiles: [change("src/a.ts", true), change("src/b.ts", false)],
        },
      },
    },
    finalStepOutputs: {
      0: {
        workspaceSnapshot: {
          capturedAt: 2,
          strategy: "git",
          changedFiles: [change("src/c.ts", true)],
        },
      },
    },
    orderedEntries,
    activityEntries,
  };
}

const BUILD = { pageBudgetBytes: 1024 * 1024, nextSequence: 42 };

function allEvents(paged: WorkflowOutputHistory): CliEvent[] {
  const history = expandPagedAggregateEvents(paged);
  return [
    ...(history.activityEntries ?? []).flatMap((entry) => entry.events ?? []),
    ...history.orderedEntries.flatMap((entry) =>
      entry.kind === OUTPUT_HISTORY_KINDS.CLI
        ? (entry.cliOutput.structured?.events ?? [])
        : []
    ),
  ];
}

suite("RunViewPagedHistory", () => {
  test("builds one stub per normalized paged event and leaves other events alone", () => {
    const input = makeHistory();
    const normalized = normalizeStructuredActivityEvents(
      input.activityEntries ?? []
    );
    const expectedPaged = [...normalized.values()]
      .flat()
      .filter((event) => isPagedStructuredEventType(event.type));
    assert.ok(expectedPaged.length >= 7);

    const paged = buildPagedRunHistory(deepFreeze(input), BUILD);
    const activityEvents = (paged.history.activityEntries ?? []).flatMap(
      (entry) => entry.events ?? []
    );
    const stubbed = activityEvents.filter((event) => event.body);
    // Every normalized paged event with something to move is one stub.
    const withBody = expectedPaged.filter((event) =>
      extractPagedEventBody(event)
    );
    assert.strictEqual(stubbed.length, withBody.length);
    assert.strictEqual(
      activityEvents.filter((event) => isPagedStructuredEventType(event.type))
        .length,
      expectedPaged.length
    );
    // A tool call and its result became one event: no TOOL_RESULT remains.
    assert.ok(
      !activityEvents.some(
        (event) => event.type === CLI_EVENT_TYPES.TOOL_RESULT
      )
    );
    // Non-paged events come through exactly as normalized.
    const isOther = (event: CliEvent) =>
      !isPagedStructuredEventType(event.type);
    assert.deepStrictEqual(
      activityEvents.filter(isOther),
      [...normalized.values()].flat().filter(isOther)
    );
    assert.ok(paged.stats.stubCount >= stubbed.length);
  });

  test("marks every structured slice normalized and drops absorbed ones", () => {
    const paged = buildPagedRunHistory(makeHistory(), BUILD);
    const slices = (paged.history.activityEntries ?? []).filter(
      (entry) => entry.kind === OUTPUT_ACTIVITY_KINDS.STRUCTURED
    );
    assert.ok(slices.length > 0);
    for (const slice of slices) {
      assert.strictEqual(slice.eventsNormalized, true);
      assert.ok(Array.isArray(slice.events));
    }
    // Slices normalization emptied are not sent at all.
    assert.ok(slices.every((slice) => (slice.events?.length ?? 0) > 0));
    const input = makeHistory();
    const normalized = normalizeStructuredActivityEvents(
      input.activityEntries ?? []
    );
    const emptied = (input.activityEntries ?? []).filter(
      (entry) =>
        entry.kind === OUTPUT_ACTIVITY_KINDS.STRUCTURED &&
        !normalized.get(entry)?.length
    );
    assert.ok(emptied.length > 0);
    assert.strictEqual(paged.stats.droppedEmptySlices, emptied.length);
    for (const entry of paged.history.activityEntries ?? []) {
      if (entry.kind !== OUTPUT_ACTIVITY_KINDS.STRUCTURED) {
        assert.strictEqual(entry.eventsNormalized, undefined);
      }
    }
    // The remaining activity keeps the input order.
    const dropped = new Set(emptied.map((entry) => entry.sequence));
    assert.deepStrictEqual(
      (paged.history.activityEntries ?? []).map((entry) => entry.sequence),
      (input.activityEntries ?? [])
        .map((entry) => entry.sequence)
        .filter((sequence) => !dropped.has(sequence))
    );
  });

  test("shares a body between copies only when they serialize identically", () => {
    const paged = buildPagedRunHistory(makeHistory(), BUILD);
    const activity = (paged.history.activityEntries ?? [])
      .flatMap((entry) => entry.events ?? [])
      .filter((event) => event.body);
    const aggregate = expandPagedAggregateEvents(paged.history)
      .orderedEntries.flatMap((entry) =>
        entry.kind === OUTPUT_HISTORY_KINDS.CLI
          ? (entry.cliOutput.structured?.events ?? [])
          : []
      )
      .filter((event) => event.body);
    const activityIds = new Set(activity.map((event) => event.body!.bodyId));
    const shared = aggregate.filter((event) =>
      activityIds.has(event.body!.bodyId)
    );
    const separate = aggregate.filter(
      (event) => !activityIds.has(event.body!.bodyId)
    );
    assert.ok(shared.length > 0, "identical copies share a body");
    for (const event of shared) {
      const twin = activity.find(
        (candidate) => candidate.body!.bodyId === event.body!.bodyId
      )!;
      assert.strictEqual(twin.type, event.type);
      assert.deepStrictEqual(
        paged.pages[event.body!.pageId][event.body!.bodyId],
        paged.pages[twin.body!.pageId][twin.body!.bodyId]
      );
    }
    // Every body id maps to exactly one body: bodies that differ never share.
    const seen = new Map<string, string>();
    for (const event of [...activity, ...aggregate]) {
      const json = JSON.stringify(
        paged.pages[event.body!.pageId][event.body!.bodyId]
      );
      assert.strictEqual(seen.get(event.body!.bodyId) ?? json, json);
      seen.set(event.body!.bodyId, json);
    }
    void separate;
  });

  test("gives the two copies separate bodies when their bodies differ", () => {
    const input = makeHistory();
    // Change the aggregate's output so it no longer matches the activity copy.
    const entry = input.orderedEntries[0] as OrderedCliHistoryEntry;
    const events = entry.cliOutput.structured!.events!.map((event) =>
      event.type === CLI_EVENT_TYPES.BASH_COMMAND
        ? ({
            ...event,
            data: { ...event.data, output: "different aggregate output" },
          } as CliEvent)
        : event
    );
    entry.cliOutput.structured!.events = events;
    const paged = buildPagedRunHistory(input, BUILD);
    const aggregateBash = (
      expandPagedAggregateEvents(paged.history)
        .orderedEntries[0] as OrderedCliHistoryEntry
    ).cliOutput.structured!.events!.find(
      (event) => event.type === CLI_EVENT_TYPES.BASH_COMMAND
    )!;
    const activityBash = (paged.history.activityEntries ?? [])
      .flatMap((slice) => slice.events ?? [])
      .find(
        (event) =>
          event.type === CLI_EVENT_TYPES.BASH_COMMAND &&
          event.body !== undefined
      )!;
    assert.notStrictEqual(
      aggregateBash.body!.bodyId,
      activityBash.body!.bodyId
    );
  });

  test("cuts pages within the budget, oversized bodies alone, ids carry nextSequence", () => {
    const input = makeHistory();
    const single = buildPagedRunHistory(input, BUILD);
    const sizes = Object.values(single.pages).flatMap((page) =>
      Object.values(page).map((body) => measureRunViewBodyBytes(body))
    );
    const budget = Math.max(...sizes) + 200;
    const paged = buildPagedRunHistory(input, {
      pageBudgetBytes: budget,
      nextSequence: 7,
    });
    assert.ok(paged.pageTable.length > 1);
    for (const entry of paged.pageTable) {
      assert.ok(entry.id.endsWith("@7"), entry.id);
      const actual = Buffer.byteLength(JSON.stringify(paged.pages[entry.id]));
      assert.strictEqual(entry.bytes, actual);
      assert.strictEqual(
        Object.keys(paged.pages[entry.id]).length,
        entry.bodyCount
      );
      assert.ok(entry.bytes <= budget || entry.bodyCount === 1);
    }
    // Ordinals of each kind are consecutive and cover every body.
    for (const kind of ["events", "snapshots"] as const) {
      const entries = paged.pageTable.filter((entry) => entry.kind === kind);
      let next = 0;
      for (const entry of entries) {
        assert.strictEqual(entry.firstOrdinal, next);
        next = entry.lastOrdinal + 1;
      }
    }
    // Each stub's ref names a real page that holds its body.
    for (const event of allEvents(paged.history)) {
      if (!event.body) continue;
      const page = paged.pages[event.body.pageId];
      assert.ok(page?.[event.body.bodyId], event.body.pageId);
      assert.strictEqual(
        event.body.bytes,
        measureRunViewBodyBytes(page[event.body.bodyId])
      );
    }

    // A tiny budget puts every body on its own page.
    const alone = buildPagedRunHistory(input, {
      pageBudgetBytes: 1,
      nextSequence: 7,
    });
    assert.ok(alone.pageTable.every((entry) => entry.bodyCount === 1));
    assert.strictEqual(alone.stats.pageCount, alone.stats.bodyCount);
  });

  test("moves snapshot patches into bodies with a typed ref", () => {
    const paged = buildPagedRunHistory(makeHistory(), BUILD);
    const [withPatch, without] =
      paged.history.promptOutputs[0].workspaceSnapshot!.changedFiles;
    assert.strictEqual(withPatch.structuredPatch, undefined);
    assert.ok(withPatch.structuredPatchBody);
    assert.deepStrictEqual(
      paged.pages[withPatch.structuredPatchBody.pageId][
        withPatch.structuredPatchBody.bodyId
      ],
      { structuredPatch: PATCH }
    );
    assert.strictEqual(without.structuredPatchBody, undefined);
    assert.strictEqual(without.afterHash, "hash-src/b.ts");
    assert.ok(
      paged.history.finalStepOutputs?.[0].workspaceSnapshot?.changedFiles[0]
        .structuredPatchBody
    );
  });

  test("round-trips through fillPagedRunHistory apart from activity normalization", () => {
    const input = makeHistory();
    const paged = buildPagedRunHistory(deepFreeze(input), BUILD);
    const filled = fillPagedRunHistory(paged, paged.pages);

    const normalized = normalizeStructuredActivityEvents(
      input.activityEntries ?? []
    );
    const expected: WorkflowOutputHistory = {
      ...input,
      activityEntries: (input.activityEntries ?? []).flatMap((entry) =>
        entry.kind !== OUTPUT_ACTIVITY_KINDS.STRUCTURED
          ? [entry]
          : normalized.get(entry)?.length
            ? [
                {
                  ...entry,
                  events: normalized.get(entry)!,
                  eventsNormalized: true,
                },
              ]
            : []
      ),
    };
    assert.deepStrictEqual(filled, expected);
    // Nothing is left stubbed.
    assert.ok(
      allEvents(filled).every((event) => !event.body && !event.stubEstimate)
    );
  });

  test("sends aggregate events by reference to identical activity stubs", () => {
    const input = makeHistory();
    // An aggregate-only event and a differing copy stay literal.
    const first = input.orderedEntries[0] as OrderedCliHistoryEntry;
    const abandoned = {
      type: CLI_EVENT_TYPES.BACKGROUND_WORK_ABANDONED,
      data: { count: 2 },
    } as unknown as CliEvent;
    const events = first.cliOutput.structured!.events!.map((event) =>
      event.type === CLI_EVENT_TYPES.BASH_COMMAND
        ? ({
            ...event,
            data: { ...event.data, output: "different aggregate output" },
          } as CliEvent)
        : event
    );
    first.cliOutput.structured!.events = [...events, abandoned];
    const paged = buildPagedRunHistory(deepFreeze(input), BUILD);

    const out = paged.history.orderedEntries as OrderedCliHistoryEntry[];
    const structured = out[0].cliOutput.structured!;
    assert.deepStrictEqual(structured.events, []);
    const refs = structured.pagedEventRefs!;
    assert.strictEqual(refs.length, events.length + 1);
    const literals = refs.filter(
      (ref) => typeof ref !== "number"
    ) as CliEvent[];
    assert.ok(literals.some((event) => event.type === abandoned.type));
    assert.ok(
      literals.some((event) => event.type === CLI_EVENT_TYPES.BASH_COMMAND),
      "the differing copy stays literal"
    );
    assert.ok(refs.some((ref) => typeof ref === "number"));
    assert.ok(paged.stats.aggregateRefHits > 0);
    assert.ok(paged.stats.aggregateRefBytes > 0);
    assert.ok(paged.stats.aggregateLiteralEvents >= literals.length);

    // Every index names an activity stub with the same serialization.
    const expanded = expandPagedAggregateEvents(paged.history);
    const flat = (paged.history.activityEntries ?? [])
      .filter(
        (entry) =>
          entry.target.kind === FINAL_STEP_PHASES.QUEUE &&
          entry.attemptIndex === 0
      )
      .flatMap((entry) => entry.events ?? []);
    refs.forEach((ref, position) => {
      if (typeof ref !== "number") return;
      assert.strictEqual(
        JSON.stringify(flat[ref]),
        JSON.stringify(
          (expanded.orderedEntries[0] as OrderedCliHistoryEntry).cliOutput
            .structured!.events[position]
        )
      );
    });
    // Receiving-side expansion never reaches the wire form.
    assert.ok(!JSON.stringify(expanded).includes("pagedEventRefs"));
  });

  test("expandPagedAggregateEvents restores by reference without mutating", () => {
    const paged = buildPagedRunHistory(makeHistory(), BUILD);
    const history = deepFreeze(paged.history);
    const before = JSON.stringify(history);
    const expanded = expandPagedAggregateEvents(history);
    assert.strictEqual(JSON.stringify(history), before);
    assert.notStrictEqual(expanded, history);
    const activityEvents = new Set(
      (expanded.activityEntries ?? []).flatMap((entry) => entry.events ?? [])
    );
    let shared = 0;
    for (const entry of expanded.orderedEntries) {
      if (entry.kind !== OUTPUT_HISTORY_KINDS.CLI) continue;
      const structured = entry.cliOutput.structured!;
      assert.strictEqual(structured.pagedEventRefs, undefined);
      for (const event of structured.events) {
        if (activityEvents.has(event)) shared += 1;
      }
    }
    assert.ok(shared > 0);
    const original = (history.orderedEntries[0] as OrderedCliHistoryEntry)
      .cliOutput.structured!.pagedEventRefs!;
    const index = original.find((ref) => typeof ref === "number") as number;
    const flat = (history.activityEntries ?? [])
      .filter(
        (entry) =>
          entry.attemptIndex === 0 &&
          entry.target.kind === FINAL_STEP_PHASES.QUEUE
      )
      .flatMap((entry) => entry.events ?? []);
    const position = original.indexOf(index);
    assert.strictEqual(
      (expanded.orderedEntries[0] as OrderedCliHistoryEntry).cliOutput
        .structured!.events[position],
      flat[index]
    );
    // A history without refs is returned as is.
    const plain = makeHistory();
    assert.strictEqual(expandPagedAggregateEvents(plain), plain);
  });

  test("does not mutate its input", () => {
    const input = deepFreeze(makeHistory());
    const before = JSON.stringify(input);
    const paged = buildPagedRunHistory(input, BUILD);
    fillPagedRunHistory(paged, paged.pages);
    assert.strictEqual(JSON.stringify(input), before);
    assert.notStrictEqual(paged.history, input);
  });

  test("reports where the bytes go", () => {
    const paged = buildPagedRunHistory(makeHistory(), {
      ...BUILD,
      measureFull: true,
    });
    const { stats } = paged;
    assert.ok(stats.fullBytes! > stats.lightBytes);
    assert.ok(stats.stubBytes > 0);
    assert.ok(stats.stepOutputBytes > 0);
    assert.ok(stats.textAndOtherBytes > 0);
    assert.strictEqual(
      stats.stubBytes +
        stats.textAndOtherBytes +
        stats.stepOutputBytes +
        stats.metadataBytes,
      stats.lightBytes
    );
    assert.strictEqual(stats.pageCount, paged.pageTable.length);
    assert.ok(stats.pageBytes.max >= stats.pageBytes.p50);
  });

  test("a history without activity entries pages its aggregates alone", () => {
    const input = makeHistory();
    delete input.activityEntries;
    const paged = buildPagedRunHistory(input, BUILD);
    assert.strictEqual(paged.history.activityEntries, undefined);
    const filled = fillPagedRunHistory(paged, paged.pages);
    assert.deepStrictEqual(filled, input);
  });

  test("streamed long bash updates retain their aggregate normalization", () => {
    const input = makeHistory();
    delete input.activityEntries;
    const entry = input.orderedEntries[0] as OrderedCliHistoryEntry;
    const command = `echo ${"x".repeat(RUN_VIEW_PREVIEW_MAX_CHARS)}`;
    const events = [
      bash("", OPERATION_STATUS.INITIATED, { command, output: "first" }),
      bash("", OPERATION_STATUS.COMPLETED, { command, output: "second" }),
    ];
    entry.cliOutput.structured!.events = events;
    const paged = buildPagedRunHistory(input, BUILD);
    const stubbed = (paged.history.orderedEntries[0] as OrderedCliHistoryEntry)
      .cliOutput.structured!.events;
    assert.strictEqual(normalizeCliEvents(events).length, 1);
    assert.strictEqual(normalizeCliEvents(stubbed).length, 1);
  });

  test("a stubbed bash preview never merges two long commands on re-normalization", () => {
    const prefix = `echo ${"x".repeat(RUN_VIEW_PREVIEW_MAX_CHARS + 20)}`;
    const make = (suffix: string, id: string): CliEvent =>
      bash(id, OPERATION_STATUS.COMPLETED, {
        command: `${prefix} ${suffix}`,
        exitCode: 0,
        output: `out ${suffix}`,
      });
    // No tool call ids, as some harnesses report them.
    const events = [make("one", ""), make("two", "")].map((event) => {
      const { toolCallId: _id, ...data } = event.data as unknown as Record<
        string,
        unknown
      >;
      return { ...event, data } as unknown as CliEvent;
    });
    assert.strictEqual(normalizeCliEvents(events).length, 2);
    const stubs = events.map((event, index) =>
      stubPagedEvent(event, { pageId: "p", bodyId: `b${index}`, bytes: 1 })
    );
    assert.ok(stubs.every((stub) => stub.body));
    assert.strictEqual(
      (stubs[0].data as { command: string }).command,
      (stubs[1].data as { command: string }).command
    );
    assert.strictEqual(normalizeCliEvents(stubs).length, 2);
  });
});

suite("run view body find", () => {
  test("searches extracted event bodies in order, not snapshot patches or stub fields", () => {
    const history = makeHistory();
    const paged = buildPagedRunHistory(history, BUILD);
    const candidates = findRunViewBodyCandidates(paged, "+c", true).candidates;
    // The client's find never searches snapshot patches, so they are not candidates.
    assert.ok(
      paged.pageTable.some(
        (page) => page.kind === RUN_VIEW_PAGE_KINDS.SNAPSHOTS
      )
    );
    assert.ok(candidates.length > 0);
    assert.ok(
      candidates.every((candidate) => candidate.pageId.startsWith("e"))
    );
    assert.deepStrictEqual(
      findRunViewBodyCandidates(paged, "paged-fixture", false).candidates,
      []
    );
    const ids = paged.pageTable.flatMap((page) =>
      Object.keys(paged.pages[page.id])
    );
    assert.deepStrictEqual(
      candidates.map((item) => item.bodyId),
      ids.filter((id) => candidates.some((item) => item.bodyId === id))
    );
  });

  test("counts nested strings with case sensitivity and sanitized bash output", () => {
    const paged = buildPagedRunHistory(makeHistory(), BUILD);
    const page = paged.pageTable[0];
    paged.pages[page.id] = {
      e0: {
        output: "\u001b[31mNeedle\u001b[0m needle",
        nested: ["needle", { value: "Needle" }],
      },
    };
    paged.pageTable = [page];
    assert.strictEqual(
      findRunViewBodyCandidates(paged, "needle", false).candidates[0].count,
      4
    );
    assert.strictEqual(
      findRunViewBodyCandidates(paged, "needle", true).candidates[0].count,
      2
    );
    assert.deepStrictEqual(
      findRunViewBodyCandidates(paged, "31m", true).candidates,
      []
    );
  });

  test("caps candidates and reports truncation only when another body matches", () => {
    const paged = buildPagedRunHistory(makeHistory(), BUILD);
    const page = paged.pageTable[0];
    paged.pageTable = [page];
    paged.pages[page.id] = Object.fromEntries(
      Array.from({ length: RUN_VIEW_FIND_MAX_CANDIDATES }, (_, i) => [
        `e${i}`,
        { content: "needle" },
      ])
    );
    assert.strictEqual(
      findRunViewBodyCandidates(paged, "needle", true).truncated,
      false
    );
    paged.pages[page.id].extra = { content: "needle" };
    const result = findRunViewBodyCandidates(paged, "needle", true);
    assert.strictEqual(result.candidates.length, RUN_VIEW_FIND_MAX_CANDIDATES);
    assert.strictEqual(result.truncated, true);
  });
});
