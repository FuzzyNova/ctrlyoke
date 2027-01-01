import * as assert from "assert";
import * as fs from "fs/promises";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import {
  CLI_EVENT_TYPES,
  DEFAULT_OUTPUT_BOOKMARK_COLOR,
  FINAL_STEP_PHASES,
} from "../../types/DashboardConstants";
import type { OutputBookmark } from "../../types/OutputBookmarkTypes";
import {
  TIMELINE_EVENT_TYPES,
  type WorkflowTimelineEventDraft,
} from "../../types/WorkflowTimelineTypes";
import { normalizeCliEvents } from "../../utils/CliEventNormalizer";
import { resolveBookmarkAnchors } from "../../utils/OutputBookmarkAnchors";
import {
  OUTPUT_BOOKMARKS_READ_STATUS,
  OUTPUT_BOOKMARKS_SCHEMA_VERSION,
  readOutputBookmarksFile,
} from "../../utils/OutputBookmarksFile";

const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
const sealedText = "Read notes from the sealed response";
const firstChunk = "Keep this ";
const laterChunk = "joined response";

export function bookmarkAt(
  id: string,
  sequence: number,
  snippet: string
): OutputBookmark {
  return {
    id,
    name: snippet,
    anchor: {
      eventType: CLI_EVENT_TYPES.TEXT,
      sequence,
      eventIndex: 0,
      snippet,
    },
    color: DEFAULT_OUTPUT_BOOKMARK_COLOR,
    createdAt: 150,
  };
}

export async function writeBookmarks(
  filePath: string,
  bookmarks: readonly unknown[]
): Promise<void> {
  await fs.writeFile(
    filePath,
    JSON.stringify({
      schemaVersion: OUTPUT_BOOKMARKS_SCHEMA_VERSION,
      bookmarks,
    })
  );
}

export async function readBookmarks(
  filePath: string
): Promise<OutputBookmark[]> {
  const result = await readOutputBookmarksFile(filePath);
  assert.strictEqual(result.status, OUTPUT_BOOKMARKS_READ_STATUS.OK);
  return result.file.bookmarks;
}

export async function writeBookmarkedTimeline(
  manifestPath: string,
  bookmarksPath: string
) {
  const chunk = (
    timestampMs: number,
    attemptIndex: number,
    text: string
  ): WorkflowTimelineEventDraft => ({
    eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_CHUNK_APPENDED,
    target,
    timestampMs,
    attemptIndex,
    payload: { chunk: text },
  });
  const [, , superseded, sealed, first, later] =
    await new TimelineRecorder().appendEvents(manifestPath, [
      {
        eventType: TIMELINE_EVENT_TYPES.WORKSPACE_SNAPSHOT_CAPTURED,
        timestampMs: 149,
        target,
        payload: {
          workspaceSnapshot: {
            capturedAt: 149,
            strategy: "filesystem",
            changedFiles: [],
          },
        },
      },
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 150,
        target,
        attemptIndex: 1,
        payload: { cliOutput: { elapsed: 0, isStreaming: true } },
      },
      chunk(151, 1, sealedText),
      {
        eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
        timestampMs: 152,
        target,
        attemptIndex: 1,
        payload: {
          cliOutput: {
            elapsed: 2,
            isStreaming: false,
            structured: {
              events: [
                {
                  type: CLI_EVENT_TYPES.TEXT,
                  data: { text: "An earlier response" },
                },
                { type: CLI_EVENT_TYPES.THINKING, data: { text: "Plans" } },
                { type: CLI_EVENT_TYPES.TEXT, data: { text: sealedText } },
              ],
              metadata: {},
            },
          },
        },
      },
      chunk(153, 2, firstChunk),
      chunk(154, 2, laterChunk),
    ]);
  const bookmarks = [
    bookmarkAt("sealed", superseded.sequence, sealedText),
    bookmarkAt("joined", later.sequence, laterChunk),
  ];
  await writeBookmarks(bookmarksPath, bookmarks);
  return {
    bookmarks,
    sealedSequence: sealed.sequence,
    firstChunkSequence: first.sequence,
  };
}

/** Check each anchor against the actual payload at its durable sequence. */
export async function assertBookmarkedTimeline(
  manifestPath: string,
  bookmarksPath: string,
  streamDeltas: boolean
): Promise<OutputBookmark[]> {
  const events = await new TimelineRecorder().readEvents(manifestPath);
  assert.ok(
    !events.some(
      (event) =>
        event.eventType === TIMELINE_EVENT_TYPES.WORKSPACE_SNAPSHOT_CAPTURED
    )
  );
  const bookmarks = await readBookmarks(bookmarksPath);
  assert.deepStrictEqual(
    bookmarks.map(({ id }) => id),
    ["sealed", "joined"]
  );
  const [sealed, joined] = bookmarks.map(({ anchor }) => anchor);
  const sealedEvent = events.find(
    ({ sequence }) => sequence === sealed.sequence
  );
  const joinedEvent = events.find(
    ({ sequence }) => sequence === joined.sequence
  );
  assert.strictEqual(
    joinedEvent?.eventType,
    TIMELINE_EVENT_TYPES.CLI_OUTPUT_CHUNK_APPENDED
  );
  assert.strictEqual(
    joinedEvent.payload.chunk,
    streamDeltas ? laterChunk : firstChunk + laterChunk
  );
  assert.strictEqual(joined.eventIndex, 0);
  assert.strictEqual(joined.snippet, joinedEvent.payload.chunk);
  if (streamDeltas) {
    assert.strictEqual(
      sealedEvent?.eventType,
      TIMELINE_EVENT_TYPES.CLI_OUTPUT_CHUNK_APPENDED
    );
    assert.strictEqual(sealedEvent.payload.chunk, sealedText);
    assert.strictEqual(sealed.eventIndex, 0);
  } else {
    assert.strictEqual(
      sealedEvent?.eventType,
      TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED
    );
    const structured = normalizeCliEvents(
      sealedEvent.payload.cliOutput.structured!.events
    );
    assert.strictEqual(sealed.eventIndex, 2);
    const [resolved] = resolveBookmarkAnchors(
      [sealed],
      structured.map((event, eventIndex) => ({
        event,
        eventIndex,
        sequence: sealedEvent.sequence,
      })),
      (candidate) => candidate
    );
    assert.deepStrictEqual(resolved?.event.data, { text: sealedText });
  }
  return bookmarks;
}
