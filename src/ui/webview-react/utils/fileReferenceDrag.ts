import { useMemo } from "react";
import { useIsCoarsePointer } from "@hooks/useMediaQuery";
import { findAtomicReferences } from "@utils/atomicReferences";
import { parseFilePathAndLine } from "@utils/markdownFilePaths";
import { toWorkspaceRelative } from "@utils/workspacePaths";
import {
  buildDirectoryReference,
  buildFileReference,
} from "@root/utils/ContextReferenceBuilder";
import { writeFileRefDrag } from "@utils/fileDrag";

/** Convert a path or one existing ctrlyoke reference to its drag payload. */
export function fileReferenceForDrag(
  value: string,
  workspaceRoot?: string | null
): string | null {
  if (!value.trim()) return null;
  if (value.trim().startsWith("~")) return null;
  const [existing] = findAtomicReferences(value);
  if (existing?.from === 0 && existing.to === value.length) {
    return /^@/.test(value) || /^#(?:selection|sym(?:\.[\w-]+)?):/.test(value)
      ? value
      : null;
  }
  const { path } = parseFilePathAndLine(value.trim());
  const relativePath = toWorkspaceRelative(path, workspaceRoot);
  if (!relativePath) return null;
  return /[/\\]$/.test(relativePath)
    ? buildDirectoryReference(relativePath)
    : buildFileReference(relativePath);
}

export interface FileReferenceDragProps {
  draggable?: true;
  onDragStart?: (event: React.DragEvent<HTMLElement>) => void;
}

/** Shared native drag source props; coarse-pointer devices keep long-press menus. */
export function useFileReferenceDrag(
  references: readonly string[] | null | undefined
): FileReferenceDragProps {
  const coarsePointer = useIsCoarsePointer();
  return useMemo(() => {
    if (
      coarsePointer ||
      !references?.length ||
      references.some((ref) => !ref)
    ) {
      return {};
    }
    return {
      draggable: true as const,
      onDragStart: (event: React.DragEvent<HTMLElement>) => {
        if (!event.dataTransfer) return;
        writeFileRefDrag(event.dataTransfer, references);
      },
    };
  }, [coarsePointer, references]);
}
