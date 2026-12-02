/**
 * Swaps fetched page bodies into the output rows of a paged run view, by key
 * and without re-projecting the run (dev/implemented/RUN_VIEW_PAYLOAD_FOLLOWUPS.md,
 * "Rendering a row without its body").
 *
 * The rows `buildOutputRows` projects from a paged history hold stubs
 * (`CliEvent.body` refs). Re-running the projection when a page lands is the
 * failure that rolled Proposal 1C back: the pane blanked and redrew and row
 * state was lost. Instead each page arrival replaces only the rows whose stubs
 * point into the arrived pages, each rebuilt from its event filled with
 * `fillPagedEventBody`, and an evicted page puts the original stub rows back.
 * Row keys never change, so the measurement cache, expansion state, find
 * decorations and the scroll anchor are untouched.
 */
import type {
  CliEvent,
  FileEditData,
  RunViewBodyRef,
} from "@root/types/CliOutputTypes";
import {
  CLI_EVENT_TYPES,
  OUTPUT_ROW_KINDS,
} from "@root/types/DashboardConstants";
import {
  fillSnapshotFromPages,
  type RunViewPages,
} from "@root/utils/RunViewPagedHistory";
import {
  fillPagedEventBody,
  type RunViewEventBody,
} from "@root/utils/RunViewStub";
import {
  rebuildStructuredEventRowWithEvent,
  type OutputRenderRow,
  type StructuredEventLayoutInput,
  type StructuredEventRow,
} from "./outputRows";
import { isStructuredPatchMalformed } from "./diffUtils";
import { resolveSnapshotFileMatch } from "./promptUndo";

function isStubRow(row: OutputRenderRow): row is StructuredEventRow & {
  event: CliEvent & { body: NonNullable<CliEvent["body"]> };
} {
  return (
    row.rowKind === OUTPUT_ROW_KINDS.STRUCTURED_EVENT &&
    row.event.body !== undefined
  );
}

/**
 * Whether the row still shows a stub whose body is not loaded: it renders the
 * loading placeholder at its estimated height and is not measured. Rows
 * returned by `RunViewBodyRowSwapper` carry a stub only while its body is
 * absent, but the body store is consulted too so a row rendered between a
 * store update and the swap reads correctly.
 */
export function hasUnloadedRunViewBody(
  row: OutputRenderRow,
  pages: RunViewPages
): boolean {
  if (!isStubRow(row)) return false;
  const ref = row.event.body;
  return pages[ref.pageId]?.[ref.bodyId] === undefined;
}

/**
 * The snapshot page a filled file-edit row still needs: the diff card falls
 * back to the workspace snapshot's patch when the event's own patch is empty or
 * malformed (`getDisplayStructuredPatch`), and on a paged run that patch is a
 * `structuredPatchBody` ref until its page is resident. Undefined when the row
 * is not such a row, or the patch is already in hand.
 */
export function getSnapshotFallbackPatchRef(
  row: OutputRenderRow
): RunViewBodyRef | undefined {
  if (
    row.rowKind !== OUTPUT_ROW_KINDS.STRUCTURED_EVENT ||
    row.event.type !== CLI_EVENT_TYPES.FILE_EDIT ||
    row.event.body !== undefined ||
    !row.workspaceSnapshot
  ) {
    return undefined;
  }
  const data = row.event.data as FileEditData;
  const own = data.structuredPatch;
  if (
    !data.path ||
    (own && own.length > 0 && !isStructuredPatchMalformed(own))
  ) {
    return undefined;
  }
  const change = resolveSnapshotFileMatch(
    row.workspaceSnapshot.changedFiles,
    data.path
  );
  return change?.structuredPatch ? undefined : change?.structuredPatchBody;
}

/**
 * The page a row is still waiting for, or undefined when it has everything: a
 * stub row waits for its body page; a filled file-edit row whose diff falls
 * back to the snapshot's patch waits for that snapshot page. A filled row no
 * longer carries its refs, so a defined result means the page is not resident.
 */
export function getUnloadedRunViewBodyPageId(
  row: OutputRenderRow
): string | undefined {
  return isStubRow(row)
    ? row.event.body.pageId
    : getSnapshotFallbackPatchRef(row)?.pageId;
}

interface FilledRowCacheEntry {
  body: RunViewEventBody;
  row: StructuredEventRow;
}

/**
 * Holds the state of the swap between renders: the base rows (stubs as
 * projected), a `pageId -> row indices` table built once per base, and the
 * pages applied so far. `apply` is idempotent for unchanged inputs and returns
 * the same array, so React memo chains downstream stay put.
 */
export class RunViewBodyRowSwapper {
  private baseRows: readonly OutputRenderRow[] | null = null;
  private layoutInput: StructuredEventLayoutInput | null = null;
  private rowIndicesByPage = new Map<string, number[]>();
  private appliedPages: RunViewPages = {};
  private rows: OutputRenderRow[] = [];
  /** Filled rows by base row, so a page evicted and fetched again reuses its rows. */
  private filledRows = new WeakMap<StructuredEventRow, FilledRowCacheEntry>();
  /** Filled rows with their snapshot patch filled, by filled row. */
  private patchedRows = new WeakMap<
    StructuredEventRow,
    { page: Record<string, RunViewEventBody>; row: StructuredEventRow }
  >();
  /** Whether `rowIndicesByPage` was copied since the last `apply` began. */
  private indexCopied = false;

  /**
   * The rows to render: `baseRows` with every stub whose body is in `pages`
   * replaced by its filled row. `layoutInput` must be the input `baseRows`
   * were built with. Cost per page change: one array copy plus one row
   * rebuild per affected stub; a new base re-indexes once and refills every
   * resident stub.
   */
  apply(
    baseRows: OutputRenderRow[],
    pages: RunViewPages,
    layoutInput: StructuredEventLayoutInput
  ): OutputRenderRow[] {
    if (baseRows !== this.baseRows || layoutInput !== this.layoutInput) {
      this.baseRows = baseRows;
      this.layoutInput = layoutInput;
      this.rowIndicesByPage = indexStubRowsByPage(baseRows);
      this.appliedPages = {};
      this.rows = baseRows;
    }
    if (this.rowIndicesByPage.size === 0) {
      this.appliedPages = pages;
      return this.rows;
    }

    let next: OutputRenderRow[] | null = null;
    const write = (index: number, row: OutputRenderRow) => {
      if ((next ?? this.rows)[index] === row) return;
      next ??= this.rows.slice();
      next[index] = row;
    };

    this.indexCopied = false;
    // Rows whose pages arrived, changed or were evicted since the last apply
    // (an evicted page puts the stub rows the projection built back).
    const touched = new Set<number>();
    const touch = (pageId: string) => {
      for (const index of this.rowIndicesByPage.get(pageId) ?? []) {
        touched.add(index);
      }
    };
    for (const pageId of Object.keys(this.appliedPages)) {
      if (pages[pageId] === undefined) touch(pageId);
    }
    for (const [pageId, page] of Object.entries(pages)) {
      if (this.appliedPages[pageId] !== page) touch(pageId);
    }
    for (const index of touched) write(index, this.resolveRow(index, pages));
    this.appliedPages = pages;
    if (next !== null) this.rows = next;
    return this.rows;
  }

  /**
   * `pageId -> row indices` (ascending) of the stub rows the current base was
   * projected with. Indices are valid for the rows `apply` returns, which keep
   * their positions; a row filled from a page is still listed under it.
   */
  getRowIndicesByPage(): ReadonlyMap<string, readonly number[]> {
    return this.rowIndicesByPage;
  }

  /** The row at `index` for the pages in hand: stub, filled, or filled with its snapshot patch. */
  private resolveRow(index: number, pages: RunViewPages): OutputRenderRow {
    const base = this.baseRows![index] as StructuredEventRow;
    let filled = base;
    // A file edit that carries its own (empty) event is no stub, but its
    // snapshot fallback patch may still be one.
    if (base.event.body) {
      const body = pages[base.event.body.pageId]?.[base.event.body.bodyId];
      if (!body) return base;
      filled = this.filledRow(base, body);
    }
    const patchRef = getSnapshotFallbackPatchRef(filled);
    if (!patchRef) return filled;
    // Known only once the event is filled: the snapshot page now also feeds
    // this row, so its arrival and eviction must reach it.
    this.indexRowUnderPage(patchRef.pageId, index);
    const page = pages[patchRef.pageId];
    return page ? this.patchedRow(filled, patchRef.pageId, page) : filled;
  }

  private patchedRow(
    row: StructuredEventRow,
    pageId: string,
    page: Record<string, RunViewEventBody>
  ): StructuredEventRow {
    const cached = this.patchedRows.get(row);
    if (cached?.page === page) return cached.row;
    const patched = rebuildStructuredEventRowWithEvent(
      {
        ...row,
        workspaceSnapshot: fillSnapshotFromPages(row.workspaceSnapshot, {
          [pageId]: page,
        }),
      },
      row.event,
      this.layoutInput!
    );
    this.patchedRows.set(row, { page, row: patched });
    return patched;
  }

  /** Copy-on-write, so consumers holding the previous index see no change. */
  private indexRowUnderPage(pageId: string, index: number): void {
    const existing = this.rowIndicesByPage.get(pageId);
    if (existing?.includes(index)) return;
    if (!this.indexCopied) {
      this.rowIndicesByPage = new Map(this.rowIndicesByPage);
      this.indexCopied = true;
    }
    this.rowIndicesByPage.set(
      pageId,
      [...(existing ?? []), index].sort((left, right) => left - right)
    );
  }

  private filledRow(
    base: StructuredEventRow,
    body: RunViewEventBody
  ): StructuredEventRow {
    const cached = this.filledRows.get(base);
    if (cached?.body === body) return cached.row;
    const row = rebuildStructuredEventRowWithEvent(
      base,
      fillPagedEventBody(base.event, body),
      this.layoutInput!
    );
    this.filledRows.set(base, { body, row });
    return row;
  }
}

function indexStubRowsByPage(
  rows: readonly OutputRenderRow[]
): Map<string, number[]> {
  const byPage = new Map<string, number[]>();
  const add = (pageId: string, index: number) => {
    const indices = byPage.get(pageId);
    if (indices) indices.push(index);
    else byPage.set(pageId, [index]);
  };
  rows.forEach((row, index) => {
    if (isStubRow(row)) add(row.event.body.pageId, index);
    // A complete file-edit event whose diff falls back to a stubbed snapshot patch.
    else {
      const patchRef = getSnapshotFallbackPatchRef(row);
      if (patchRef) add(patchRef.pageId, index);
    }
  });
  return byPage;
}
