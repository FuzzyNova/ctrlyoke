import type {
  PromptFile,
  WorkflowViewAddress,
  WorkingFile,
  WorktreePresets,
} from "../../types/CtrlYokeTypes";
import type {
  InlineProjectionInheritedLayer,
  InlineProjectionSettingsDefaults,
} from "../../types/WebviewMessageTypes";

/**
 * The definition a dashboard client is viewing, resolved from its view address
 * (design §2, "Decision: no projection lineage on disk").
 */
export interface ViewDefinition {
  /**
   * A draft or run is its working file as stored. An inline projection is its
   * projected definition: only keys the author wrote, never settings-backfilled.
   */
  definition: WorkingFile | PromptFile;
  address: WorkflowViewAddress | null;
  /** A projection has no revision of its own: this is its base's. */
  definitionRevision: number;
  /** The base for relative references; for a projection, the top-level parent's (D13). */
  sourceDefinitionPath?: string;
  /** The identity the definition is trusted by; for a projection, the top-level parent's (I2). */
  trustIdentityPath?: string;
  /** A projection only: what its root inherits from its ancestors (design §3). */
  inheritedLayer?: InlineProjectionInheritedLayer;
  /** A projection of a started run tree only: the snapshot defaults its child runs with. */
  settingsDefaults?: InlineProjectionSettingsDefaults;
  /** A projection only: the catalog its root worktree reference resolves against. */
  containingWorktreePresets?: WorktreePresets;
}

/**
 * Narrow read port for every surface that needs the definition a client is
 * viewing. A client inside an inline projection is bound to its parent's
 * executor, so a surface must never reach for that executor's queue or file
 * when {@link viewsInlineProjection} is true.
 */
export interface ViewDefinitionSource {
  /**
   * The viewed definition, or null when it cannot be read. A client viewing a
   * projection (an INLINE address, or open frames under an unaddressed new
   * workflow) always gets the projection or null, never its parent.
   */
  getViewDefinition(clientId: string): Promise<ViewDefinition | null>;
  /** True while the client's view is an inline projection. */
  viewsInlineProjection(clientId: string): boolean;
}
