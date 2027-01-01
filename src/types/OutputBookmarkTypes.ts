import type { CliEventType } from "./CliOutputTypes";
import type { OutputBookmarkColor } from "./DashboardConstants";

/**
 * Where a bookmark points in one run's output. A row's key is not stored: it
 * starts with the step's position, which editing the queue changes.
 */
export interface OutputBookmarkAnchor {
  /** The timeline event's `sequence`, unique within the run. */
  sequence: number;
  /** Position, after normalization, among the events that batch contributes. */
  eventIndex: number;
  eventType: CliEventType;
  /** Start of the event's text; absent when it has none. */
  snippet?: string;
}

export interface OutputBookmark {
  id: string;
  anchor: OutputBookmarkAnchor;
  name?: string;
  color: OutputBookmarkColor;
  createdAt: number;
}

/** What a client chooses for a new bookmark; the host adds the id and time. */
export interface AddOutputBookmark {
  anchor: OutputBookmarkAnchor;
  name?: string;
  color?: OutputBookmarkColor;
}

export type UpdateOutputBookmark = Partial<
  Pick<OutputBookmark, "name" | "color">
>;

/** A run's bookmarks as the dashboard receives them. */
export interface OutputBookmarkList {
  bookmarks: OutputBookmark[];
  /** A newer ctrlyoke wrote the file: its bookmarks cannot be read or changed. */
  bookmarksReadOnly?: boolean;
}

/** Contents of a run's `bookmarks.json`. */
export interface OutputBookmarksFile {
  schemaVersion: number;
  bookmarks: OutputBookmark[];
}
