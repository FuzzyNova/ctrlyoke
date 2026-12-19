/**
 * The reasoning-effort text for a step's Details line: the level ctrlyoke
 * asked for ("effort low"), or, when nothing was requested but the harness
 * reported the level it ran at, that level marked as the harness's own choice
 * ("effort low (harness default)"). Undefined when neither is known.
 */
export function stepReasoningEffortLabel(
  requested: string | null | undefined,
  effective: string | undefined
): string | undefined {
  if (requested) return `effort ${requested}`;
  if (effective) return `effort ${effective} (harness default)`;
  return undefined;
}
