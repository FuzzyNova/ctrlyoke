/** Output rows as bookmark candidates (`@root/utils/OutputBookmarkAnchors`). */
import {
  CLI_EVENT_TYPES,
  OUTPUT_BOOKMARK_REFUSALS,
  OUTPUT_ROW_KINDS,
  type OutputBookmarkRefusal,
} from "@root/types/DashboardConstants";
import type { OutputBookmarkAnchor } from "@root/types/OutputBookmarkTypes";
import {
  createBookmarkAnchor,
  getDefaultBookmarkName,
  isBookmarkableEventType,
  resolveBookmarkAnchors,
  type OutputBookmarkCandidate,
} from "@root/utils/OutputBookmarkAnchors";
import type { OutputRenderRow } from "./outputRows";

type RowIdentity =
  | { candidate: OutputBookmarkCandidate; refusal?: undefined }
  | { candidate?: undefined; refusal: OutputBookmarkRefusal };

function identifyRow(row: OutputRenderRow): RowIdentity {
  if (row.isChildLatestEvent) {
    return { refusal: OUTPUT_BOOKMARK_REFUSALS.CHILD_RUN };
  }
  switch (row.rowKind) {
    // A running child's rows are drawn inside this one row.
    case OUTPUT_ROW_KINDS.SUB_WORKFLOW_LIVE_WINDOW:
      return { refusal: OUTPUT_BOOKMARK_REFUSALS.CHILD_RUN };
    case OUTPUT_ROW_KINDS.STATUS:
      return {
        refusal: row.localSequence
          ? OUTPUT_BOOKMARK_REFUSALS.LIVE_STATUS
          : OUTPUT_BOOKMARK_REFUSALS.UNSUPPORTED_ROW,
      };
    case OUTPUT_ROW_KINDS.STRUCTURED_EVENT:
      if (!isBookmarkableEventType(row.event.type)) break;
      return row.sequence === undefined || row.localSequence
        ? { refusal: OUTPUT_BOOKMARK_REFUSALS.NOT_RECORDED }
        : {
            candidate: {
              sequence: row.sequence,
              eventIndex: row.eventIndex,
              event: row.event,
            },
          };
    case OUTPUT_ROW_KINDS.PLAIN_RESPONSE:
      return row.sequence === undefined || row.localSequence
        ? { refusal: OUTPUT_BOOKMARK_REFUSALS.NOT_RECORDED }
        : {
            candidate: {
              sequence: row.sequence,
              eventIndex: 0,
              event: {
                type: CLI_EVENT_TYPES.TEXT,
                data: { text: row.text },
              },
            },
          };
  }
  return { refusal: OUTPUT_BOOKMARK_REFUSALS.UNSUPPORTED_ROW };
}

export type RowBookmarkAnchorResult =
  | { anchor: OutputBookmarkAnchor; defaultName: string; refusal?: undefined }
  | {
      anchor?: undefined;
      defaultName?: undefined;
      refusal: OutputBookmarkRefusal;
    };

/** The anchor and default name for `row`, or why it cannot be bookmarked. */
export function getRowBookmarkAnchor(
  row: OutputRenderRow
): RowBookmarkAnchorResult {
  const { candidate, refusal } = identifyRow(row);
  return candidate
    ? {
        anchor: createBookmarkAnchor(candidate),
        defaultName: getDefaultBookmarkName(candidate.event),
      }
    : { refusal };
}

/** The row of each anchor, in the anchors' order; undefined if unresolved. */
export function resolveRowBookmarks(
  anchors: readonly OutputBookmarkAnchor[],
  rows: readonly OutputRenderRow[]
): Array<OutputRenderRow | undefined> {
  return resolveBookmarkAnchors(
    anchors,
    rows,
    (row) => identifyRow(row).candidate
  );
}
