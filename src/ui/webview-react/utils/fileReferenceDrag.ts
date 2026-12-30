/** Making links that name a file draggable as `@` references. */

import { useMemo, type DragEvent } from "react";
import { ATOMIC_REFERENCE_KINDS } from "@root/types/DashboardConstants";
import {
  buildDirectoryReference,
  buildFileReference,
  quoteReferenceField,
} from "@root/utils/ContextReferenceBuilder";
import { useIsCoarsePointer } from "@hooks/useMediaQuery";
import { useSettingsStore } from "@store/settingsStore";
import {
  findAtomicReferences,
  type AtomicReferenceChip,
} from "@utils/atomicReferences";
import { writeFileRefDrag } from "@utils/fileDrag";
import { parseFilePathAndLine } from "@utils/markdownFilePaths";
import { toForwardSlashPath, toWorkspaceRelative } from "@utils/workspacePaths";

const FILE_REFERENCE_KINDS: ReadonlySet<string> = new Set([
  ATOMIC_REFERENCE_KINDS.FILE,
  ATOMIC_REFERENCE_KINDS.DIRECTORY,
  ATOMIC_REFERENCE_KINDS.LINE_RANGE,
  ATOMIC_REFERENCE_KINDS.SYMBOL,
]);

/** Whether a reference names a file, directory, line range or symbol. */
export function isFileReference(
  descriptor: Pick<AtomicReferenceChip, "attrs">
): boolean {
  return FILE_REFERENCE_KINDS.has(descriptor.attrs["data-type"] ?? "");
}

function pathReference(path: string): string {
  return /[/\\]$/.test(path)
    ? buildDirectoryReference(path)
    : buildFileReference(path);
}

/**
 * The reference a dragged link carries, or null when it has none. `source` is
 * a path, optionally with a `:line`, or a reference as written. An absolute
 * path inside the workspace becomes relative to it.
 */
export function fileReferenceForDrag(
  source: string,
  workspaceRoot?: string | null
): string | null {
  const text = source.trim();
  const [reference] = findAtomicReferences(text);
  if (reference?.from !== 0 || reference.to !== text.length) {
    // A home path has no reference form: `~` starts a git reference.
    if (text.startsWith("~")) return null;
    const path = toWorkspaceRelative(
      parseFilePathAndLine(text).path,
      workspaceRoot
    );
    return path ? pathReference(path) : null;
  }
  if (!isFileReference(reference)) return null;
  const path = reference.attrs["data-path"] ?? "";
  const relativePath = toWorkspaceRelative(path, workspaceRoot);
  if (relativePath === toForwardSlashPath(path)) return text;
  if (!relativePath) return null;
  if (text.startsWith("@")) return pathReference(relativePath);
  // `#selection:` and `#sym:` keep everything but the path.
  const quoted = `"${path}"`;
  return text.replace(text.includes(quoted) ? quoted : path, () =>
    quoteReferenceField(relativePath)
  );
}

interface ReferenceDragProps {
  draggable?: true;
  onDragStart?: (event: DragEvent<HTMLElement>) => void;
}

/**
 * Props that make an element drag `reference`; none without one, or on a
 * touchscreen, where a long press opens the element's menu.
 */
export function useReferenceDrag(
  reference: string | null | undefined
): ReferenceDragProps {
  const coarsePointer = useIsCoarsePointer();
  return useMemo(
    () =>
      coarsePointer || !reference
        ? {}
        : {
            draggable: true,
            onDragStart: (event) =>
              writeFileRefDrag(event.dataTransfer, [reference]),
          },
    [coarsePointer, reference]
  );
}

/** {@link useReferenceDrag} for a link, from its {@link fileReferenceForDrag} source. */
export function useFileLinkDrag(source: string | null): ReferenceDragProps {
  const workspaceRoot = useSettingsStore(
    (state) => state.globalSettings.workspaceRoot
  );
  return useReferenceDrag(
    source === null ? null : fileReferenceForDrag(source, workspaceRoot)
  );
}
