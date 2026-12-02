/**
 * Markdown export over a paged run view (dev/implemented/RUN_VIEW_PAYLOAD_FOLLOWUPS.md,
 * "Consumers that assume the whole run is loaded"). The items are walked in
 * order in chunks whose stubbed bodies fit one page request; each chunk's pages
 * are loaded, the chunk is filled and rendered, and the filled copies are
 * dropped. The finished markdown is still one string of the whole run; only
 * the filled bodies are bounded.
 */
import type { CliOutput } from "@/types/cliEvents";
import { OUTPUT_MESSAGE_TYPES } from "@root/types/DashboardConstants";
import { RUN_VIEW_PAGE_REQUEST_MAX_BYTES } from "@root/utils/RunViewPaging";
import {
  MARKDOWN_EXPORT_EMPTY_LINE,
  finishMarkdownExport,
  planMarkdownExport,
  renderMarkdownExportHeader,
  renderMarkdownExportItem,
  type ExportOptions,
  type MarkdownExportItem,
  type MarkdownExportMetadata,
} from "./markdownExport";
import {
  collectBodyPageIds,
  fillOutputFromPages,
  type LoadedBodies,
} from "./runViewBodies";

export interface PagedExportProgress {
  /** Pages loaded so far, counting each distinct page once. */
  pagesDone: number;
  pagesTotal: number;
  /** Items rendered so far, out of the filtered items. */
  itemsDone: number;
  itemsTotal: number;
}

export interface PagedExportDeps {
  /** Loads every page the outputs are stubbed against (`loadBodiesFor`). */
  loadBodies: (
    outputs: Iterable<CliOutput | undefined>
  ) => Promise<LoadedBodies>;
  /** Page-table size of a page, in bytes. */
  pageBytes: (pageId: string) => number;
  onProgress?: (progress: PagedExportProgress) => void;
  /** Cap on the page-table bytes one chunk may name. */
  maxChunkBytes?: number;
}

function itemOutput(item: MarkdownExportItem): CliOutput | undefined {
  return item.type === OUTPUT_MESSAGE_TYPES.CLI
    ? (item.data as CliOutput)
    : undefined;
}

/**
 * Splits `items` into consecutive chunks whose distinct stubbed pages total at
 * most `maxBytes`. A chunk always takes at least one item, so one item whose
 * pages exceed the cap goes alone.
 */
export function chunkItemsByPageBytes(
  items: readonly MarkdownExportItem[],
  pageBytes: (pageId: string) => number,
  maxBytes: number
): MarkdownExportItem[][] {
  const chunks: MarkdownExportItem[][] = [];
  let current: MarkdownExportItem[] = [];
  let pages = new Set<string>();
  let bytes = 0;
  for (const item of items) {
    const output = itemOutput(item);
    const ids = output ? collectBodyPageIds([output]) : [];
    const added = ids.filter((id) => !pages.has(id));
    const addedBytes = added.reduce((sum, id) => sum + pageBytes(id), 0);
    if (current.length > 0 && bytes + addedBytes > maxBytes) {
      chunks.push(current);
      current = [];
      pages = new Set();
      bytes = 0;
      for (const id of ids) {
        pages.add(id);
        bytes += pageBytes(id);
      }
    } else {
      for (const id of added) pages.add(id);
      bytes += addedBytes;
    }
    current.push(item);
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/**
 * The same document `generateMarkdownExport` writes for the filled history.
 * Rejects as the loader does (`RunViewPageLoadError`); nothing is returned
 * for a partial export.
 */
export async function generatePagedMarkdownExport(
  outputs: ReadonlyArray<MarkdownExportItem>,
  metadata: MarkdownExportMetadata,
  options: { preordered?: boolean; exportOptions?: ExportOptions } | undefined,
  deps: PagedExportDeps
): Promise<string> {
  const { resolved, items } = planMarkdownExport(outputs, options);
  const lines = renderMarkdownExportHeader(metadata, resolved);
  if (items.length === 0) {
    lines.push(MARKDOWN_EXPORT_EMPTY_LINE);
    return finishMarkdownExport(lines);
  }

  const allPages = new Set<string>();
  for (const item of items) {
    const output = itemOutput(item);
    if (output) for (const id of collectBodyPageIds([output])) allPages.add(id);
  }
  const chunks = chunkItemsByPageBytes(
    items,
    deps.pageBytes,
    deps.maxChunkBytes ?? RUN_VIEW_PAGE_REQUEST_MAX_BYTES
  );

  const donePages = new Set<string>();
  let itemsDone = 0;
  for (const chunk of chunks) {
    const outputs = chunk.flatMap((item) => itemOutput(item) ?? []);
    const { pageIds, pages } = await deps.loadBodies(outputs);
    for (const item of chunk) {
      const output = itemOutput(item);
      renderMarkdownExportItem(
        output ? { ...item, data: fillOutputFromPages(output, pages) } : item,
        resolved,
        lines
      );
    }
    for (const id of pageIds) donePages.add(id);
    itemsDone += chunk.length;
    deps.onProgress?.({
      pagesDone: donePages.size,
      pagesTotal: allPages.size,
      itemsDone,
      itemsTotal: items.length,
    });
  }
  return finishMarkdownExport(lines);
}
