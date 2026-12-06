export interface KnownBrokenShellProbe {
  platform: NodeJS.Platform;
  reference: string;
}

/** Whether this shell probe should assert its documented upstream failure. */
export function matchesKnownBrokenShellProbe(
  knownBroken: KnownBrokenShellProbe | undefined,
  platform: NodeJS.Platform
): knownBroken is KnownBrokenShellProbe {
  return knownBroken !== undefined && knownBroken.platform === platform;
}
