/**
 * Swaps fetched page bodies into the output rows of a paged run view, by key
 * and without re-projecting the run (dev/backlog/RUN_VIEW_PAYLOAD_FOLLOWUPS.md,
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
import type { CliEvent } from "@root/types/CliOutputTypes";
import { OUTPUT_ROW_KINDS } from "@root/types/DashboardConstants";
import type { RunViewPages } from "@root/utils/RunViewPagedHistory";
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
 * The page a stub row's body lives in, or undefined for any row that is not a
 * stub. A filled row no longer carries its `body` ref, so a defined result
 * means the row is still waiting for that page.
 */
export function getUnloadedRunViewBodyPageId(
  row: OutputRenderRow
): string | undefined {
  return isStubRow(row) ? row.event.body.pageId : undefined;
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

    for (const pageId of Object.keys(this.appliedPages)) {
      if (pages[pageId] !== undefined) continue;
      // Evicted: back to the stub rows the projection built.
      for (const index of this.rowIndicesByPage.get(pageId) ?? []) {
        write(index, baseRows[index]);
      }
    }
    for (const [pageId, page] of Object.entries(pages)) {
      if (this.appliedPages[pageId] === page) continue;
      for (const index of this.rowIndicesByPage.get(pageId) ?? []) {
        const base = baseRows[index] as StructuredEventRow;
        const body = page[base.event.body!.bodyId];
        write(index, body ? this.filledRow(base, body) : base);
      }
    }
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
  rows.forEach((row, index) => {
    if (!isStubRow(row)) return;
    const indices = byPage.get(row.event.body.pageId);
    if (indices) indices.push(index);
    else byPage.set(row.event.body.pageId, [index]);
  });
  return byPage;
}
