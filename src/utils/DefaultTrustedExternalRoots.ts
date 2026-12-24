import {
  TRUSTED_EXTERNAL_ROOTS_ALL,
  type DefaultTrustedExternalRoots,
} from "../types/DashboardConstants";

/** Whether `value` is a valid, set `defaults.trustedExternalRoots`. */
export function isDefaultTrustedExternalRoots(
  value: unknown
): value is DefaultTrustedExternalRoots {
  return (
    value === null ||
    value === TRUSTED_EXTERNAL_ROOTS_ALL ||
    (Array.isArray(value) && value.every((root) => typeof root === "string"))
  );
}

/**
 * `defaults.trustedExternalRoots` as it applies to agents. Unset is `"all"`.
 * A malformed value probably meant to restrict something, so it reads as
 * `null`: no folders.
 */
export function readDefaultTrustedExternalRoots(
  value: unknown
): DefaultTrustedExternalRoots {
  if (value === undefined) return TRUSTED_EXTERNAL_ROOTS_ALL;
  return isDefaultTrustedExternalRoots(value) ? value : null;
}
