import * as crypto from "crypto";
import * as fs from "fs/promises";
import * as path from "path";
import type {
  AddOutputBookmark,
  OutputBookmark,
  OutputBookmarkAnchor,
  UpdateOutputBookmark,
} from "../../types/OutputBookmarkTypes";
import {
  DEFAULT_OUTPUT_BOOKMARK_COLOR,
  OUTPUT_BOOKMARK_LIMITS,
} from "../../types/DashboardConstants";
import { writeFileAtomic } from "../../utils/AtomicFileUtils";
import { hasErrnoCode } from "../../utils/ErrorUtils";
import { withFileLock } from "../../utils/FileLockUtils";
import {
  OUTPUT_BOOKMARKS_MAX_ENTRIES,
  OUTPUT_BOOKMARKS_READ_STATUS,
  OUTPUT_BOOKMARKS_SCHEMA_VERSION,
  readOutputBookmarksFile,
} from "../../utils/OutputBookmarksFile";
import {
  assertWritableSchema,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";
import { runStateWriteOptions } from "../../utils/RunStateWrites";
import { secretRedactionService } from "../../utils/SecretRedactionService";
import { capAtCharBoundary } from "../../utils/TextUtils";

export class MalformedOutputBookmarksFileError extends Error {
  constructor(readonly filePath: string) {
    super(`Output bookmarks file is malformed and was preserved: ${filePath}`);
    this.name = "MalformedOutputBookmarksFileError";
  }
}

export class OutputBookmarkLimitError extends Error {
  constructor() {
    super(
      `A run can have at most ${OUTPUT_BOOKMARKS_MAX_ENTRIES} bookmarks. Remove one to add another.`
    );
    this.name = "OutputBookmarkLimitError";
  }
}

/** Serialized, atomic mutations of one run's output bookmarks. */
export class OutputBookmarkStore {
  constructor(private readonly filePath: string) {}

  async add(input: AddOutputBookmark): Promise<OutputBookmark[]> {
    return this.mutate((bookmarks) => {
      const existing = bookmarks.find((bookmark) =>
        sameEvent(bookmark.anchor, input.anchor)
      );
      if (existing) return bookmarks;
      if (bookmarks.length >= OUTPUT_BOOKMARKS_MAX_ENTRIES)
        throw new OutputBookmarkLimitError();
      const anchor = redactAnchor(input.anchor);
      const name =
        input.name === undefined
          ? undefined
          : capAtCharBoundary(
              secretRedactionService.redactText(input.name),
              OUTPUT_BOOKMARK_LIMITS.NAME_MAX_CHARS
            );
      bookmarks.push({
        id: crypto.randomUUID(),
        anchor,
        ...(name !== undefined ? { name } : {}),
        color: input.color ?? DEFAULT_OUTPUT_BOOKMARK_COLOR,
        createdAt: Date.now(),
      });
      return bookmarks;
    });
  }

  async update(
    id: string,
    changes: UpdateOutputBookmark
  ): Promise<OutputBookmark[]> {
    return this.mutate((bookmarks) => {
      const bookmark = bookmarks.find((item) => item.id === id);
      if (bookmark) {
        if (changes.name !== undefined)
          bookmark.name = capAtCharBoundary(
            secretRedactionService.redactText(changes.name),
            OUTPUT_BOOKMARK_LIMITS.NAME_MAX_CHARS
          );
        if (changes.color !== undefined) bookmark.color = changes.color;
      }
      return bookmarks;
    });
  }

  async remove(id: string): Promise<OutputBookmark[]> {
    return this.mutate((bookmarks) =>
      bookmarks.filter((bookmark) => bookmark.id !== id)
    );
  }

  private async mutate(
    change: (bookmarks: OutputBookmark[]) => OutputBookmark[]
  ): Promise<OutputBookmark[]> {
    try {
      await fs.stat(path.dirname(this.filePath));
    } catch (error) {
      if (hasErrnoCode(error, "ENOENT")) return [];
      throw error;
    }
    return withFileLock(this.filePath, async () => {
      const current = await readOutputBookmarksFile(this.filePath);
      if (current.status === OUTPUT_BOOKMARKS_READ_STATUS.NEWER) {
        let raw: unknown;
        try {
          raw = JSON.parse(await fs.readFile(this.filePath, "utf8")) as unknown;
        } catch {
          raw = {};
        }
        assertWritableSchema(
          PERSISTED_STORES.OUTPUT_BOOKMARKS,
          raw,
          this.filePath
        );
      }
      if (current.status === OUTPUT_BOOKMARKS_READ_STATUS.MALFORMED)
        throw new MalformedOutputBookmarksFileError(this.filePath);
      const bookmarks =
        current.status === OUTPUT_BOOKMARKS_READ_STATUS.OK
          ? current.file.bookmarks.map((item) => ({
              ...item,
              anchor: { ...item.anchor },
            }))
          : [];
      const next = change(bookmarks);
      const output = {
        schemaVersion: OUTPUT_BOOKMARKS_SCHEMA_VERSION,
        bookmarks: next,
      };
      await writeFileAtomic(
        this.filePath,
        JSON.stringify(output, null, 2),
        runStateWriteOptions(this.filePath, "OutputBookmarkStore")
      );
      return next;
    });
  }
}

function sameEvent(
  left: OutputBookmarkAnchor,
  right: OutputBookmarkAnchor
): boolean {
  return (
    left.sequence === right.sequence && left.eventIndex === right.eventIndex
  );
}

function redactAnchor(anchor: OutputBookmarkAnchor): OutputBookmarkAnchor {
  const snippet =
    anchor.snippet === undefined
      ? undefined
      : capAtCharBoundary(
          secretRedactionService.redactText(anchor.snippet),
          OUTPUT_BOOKMARK_LIMITS.SNIPPET_MAX_CHARS
        );
  return { ...anchor, ...(snippet !== undefined ? { snippet } : {}) };
}
