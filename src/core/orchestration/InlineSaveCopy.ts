import type {
  InlineViewAddress,
  PromptFile,
  WorkflowLineageViewAddress,
  WorkflowViewAddress,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import {
  INLINE_FRAME_MODES,
  INLINE_SAVE_UNCOMMITTED_MESSAGE,
  type InlineFrameMode,
} from "../../types/DashboardConstants";
import type { ChildRunAddress } from "../../types/SubWorkflowTypes";
import { sameViewAddress } from "../../utils/WorkflowViewAddress";
import {
  buildStandaloneInlineWorkflow,
  standaloneWorkflowDocument,
  type InlineExtractEnvironment,
} from "../InlineWorkflowExtract";
import { projectInlineDefinition } from "../InlineProjection";
import { buildAuthoredWorkflow } from "../WorkflowStepSanitizer";
import {
  frameMode,
  inlineFrameAddress,
  type FrameFileSource,
  type InlineProjectionFrame,
} from "./InlineProjectionRegistry";

/** What Save writes for an inline view: a standalone copy of the sub-workflow shown. */
export interface InlineSaveCopy {
  /** The authored workflow, before Save bundles its references. */
  readonly workflow: Record<string, unknown>;
  /** The sub-workflow's name, for the dialog title and the default file name. */
  readonly displayName: string;
  /** Where the copy's references resolve from (null: a dashboard-only base). */
  readonly sourceDefinitionPath: string | null;
  /**
   * What the copy is of, the frame's mode: a child run's workflow (`run`) or
   * an inline definition with its inheritance written in (`definition`).
   */
  readonly mode: InlineFrameMode;
  /** Root keys and variable names written in because the sub-workflow inherited them. */
  readonly inheritedKeys: readonly string[];
  readonly inheritedVars: readonly string[];
}

/** What {@link readInlineSaveCopy} needs from the host that owns the client views. */
export interface InlineSaveCopyHost {
  getViewAddress(clientId: string): WorkflowViewAddress | null;
  /** The client's projection stack, outermost first. */
  frames(clientId: string): readonly InlineProjectionFrame[];
  /** The base's working file as it is on disk, `_runtime` included. */
  readBase(base: WorkflowLineageViewAddress): Promise<WorkingFile>;
  baseSourceDefinitionPath(
    base: WorkflowLineageViewAddress
  ): Promise<string | null>;
  /** A child run's workflow (a joined child's join). */
  readChildRun(address: ChildRunAddress): Promise<WorkingFile>;
  /** The reference base a child run executes with. */
  childSourceDefinitionPath(address: ChildRunAddress): Promise<string | null>;
  /** The file a file level was read from, mapped to a checkout that still exists. */
  fileSourceDefinitionPath(source: FrameFileSource): Promise<string | null>;
  environment(): Pick<InlineExtractEnvironment, "settingsDefaults" | "parser">;
}

/** The level a definition frame's copy inherits from: a root that already stands alone. */
interface CopyRoot {
  workingRoot: WorkingFile;
  sourceDefinitionPath: string | null;
  /** Below a child run or a file level, the root's own vars are authored as they stand. */
  varsFromWorkingRoot: boolean;
  /** Index of the frame that is the root; -1 for the base. */
  frameIndex: number;
}

/**
 * Save inside an inline view writes a copy of what that view shows (never the
 * parent): a run-mode frame's child run as that run's workflow, a definition
 * frame's inline workflow with everything it inherits from its parent written
 * in, as **Extract to file…** would, but leaving the parent untouched.
 * Undefined when the client no longer views `address`; throws, with a message
 * for the user, when the view has nothing to copy.
 */
export async function readInlineSaveCopy(
  host: InlineSaveCopyHost,
  clientId: string,
  address: InlineViewAddress
): Promise<InlineSaveCopy | undefined> {
  const viewed = host.getViewAddress(clientId);
  const frames = host.frames(clientId);
  const top = frames.at(-1);
  const topAddress = top ? inlineFrameAddress(top) : null;
  if (
    !top ||
    !topAddress ||
    !sameViewAddress(viewed, address) ||
    !sameViewAddress(topAddress, address)
  ) {
    return undefined;
  }
  if (!top.committed) throw new Error(INLINE_SAVE_UNCOMMITTED_MESSAGE);
  const displayName = top.label?.trim() || "Sub-workflow";

  if (frameMode(top) === INLINE_FRAME_MODES.RUN && top.runAddress) {
    const workingFile = await host.readChildRun(top.runAddress);
    const name = workingFile.name?.trim() || displayName;
    return {
      workflow: buildAuthoredWorkflow(workingFile, name),
      displayName: name,
      sourceDefinitionPath: await host.childSourceDefinitionPath(
        top.runAddress
      ),
      mode: INLINE_FRAME_MODES.RUN,
      inheritedKeys: [],
      inheritedVars: [],
    };
  }

  const root = await readCopyRoot(host, frames, top);
  const levels = frames
    .slice(root.frameIndex + 1)
    .map((frame) => frame.session.authoredBase);
  const definition = levels[levels.length - 1];
  const standalone = await buildStandaloneInlineWorkflow(
    definition,
    {
      workingRoot: root.workingRoot,
      enclosing: levels.slice(0, -1),
      sourceDefinitionPath: root.sourceDefinitionPath,
      ...(root.varsFromWorkingRoot ? { varsSourcePath: null } : {}),
    },
    host.environment()
  );
  if (!standalone.ok) throw new Error(standalone.message);
  const { schemaVersion, ...rest } = standaloneWorkflowDocument(
    standalone.definition,
    standalone.report.trust
  );
  const ownName =
    typeof rest.name === "string" && rest.name.trim()
      ? rest.name.trim()
      : undefined;
  return {
    // The wrapper's name names a copy whose definition has none of its own.
    workflow: { schemaVersion, name: ownName ?? displayName, ...rest },
    displayName: ownName ?? displayName,
    sourceDefinitionPath: root.sourceDefinitionPath,
    mode: INLINE_FRAME_MODES.DEFINITION,
    inheritedKeys: standalone.report.addedKeys,
    inheritedVars: standalone.report.addedVars,
  };
}

/**
 * The nearest level below `top` that stands alone: a run-mode frame's child
 * run (built with what it inherited already written in), a file level (a
 * file child inherits nothing), else the base.
 */
async function readCopyRoot(
  host: InlineSaveCopyHost,
  frames: readonly InlineProjectionFrame[],
  top: InlineProjectionFrame
): Promise<CopyRoot> {
  for (let index = frames.length - 2; index >= 0; index--) {
    const frame = frames[index];
    if (frameMode(frame) === INLINE_FRAME_MODES.RUN && frame.runAddress) {
      return {
        workingRoot: await host.readChildRun(frame.runAddress),
        sourceDefinitionPath: await host.childSourceDefinitionPath(
          frame.runAddress
        ),
        varsFromWorkingRoot: true,
        frameIndex: index,
      };
    }
    if (frame.fileSource) {
      return {
        workingRoot: projectInlineDefinition(
          frame.session.authoredBase
        ) as PromptFile as WorkingFile,
        sourceDefinitionPath: await host.fileSourceDefinitionPath(
          frame.fileSource
        ),
        varsFromWorkingRoot: true,
        frameIndex: index,
      };
    }
  }
  if (!top.base) throw new Error(INLINE_SAVE_UNCOMMITTED_MESSAGE);
  return {
    workingRoot: await host.readBase(top.base),
    sourceDefinitionPath: await host.baseSourceDefinitionPath(top.base),
    varsFromWorkingRoot: false,
    frameIndex: -1,
  };
}
