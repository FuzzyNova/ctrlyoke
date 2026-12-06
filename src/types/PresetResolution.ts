/**
 * The result shape every author-declared preset catalog (`conditions`,
 * `worktreePresets`) resolves a reference to. Resolvers never throw; callers
 * decide what an unresolved result means (a load warning, a dry-run
 * diagnostic, or a failure where the value is needed).
 *
 * Webview-safe: no imports.
 */
export type PresetResolution<Value, Reason extends string> =
  | { resolved: true; value: Value }
  | {
      resolved: false;
      reason: Reason;
      /** Reason text without any caller prefix. */
      message: string;
    };

/** An unresolved {@link PresetResolution}. */
export function unresolvedPreset<Reason extends string>(
  reason: Reason,
  message: string
): { resolved: false; reason: Reason; message: string } {
  return { resolved: false, reason, message };
}
