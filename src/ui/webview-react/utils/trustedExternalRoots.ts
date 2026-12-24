import {
  TRUST_DECISIONS,
  TRUSTED_EXTERNAL_ROOTS_ALL,
  type DefaultTrustedExternalRoots,
} from "@root/types/DashboardConstants";
import { readDefaultTrustedExternalRoots } from "@root/utils/DefaultTrustedExternalRoots";
import type { ExternalFileRootsByScope } from "@root/types/WebviewMessageTypes";

function dedupeRoots(roots: readonly string[]): string[] {
  const seen = new Set<string>();
  return roots.filter((root) => {
    const key = root.replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The folders agents get when a workflow sets no list, worked out from
 * `defaults.trustedExternalRoots` the way the host does: every user folder and
 * approved workspace folder for `"all"` (the default), exactly the list, or
 * nothing.
 */
export function defaultAgentExternalRoots(
  value: DefaultTrustedExternalRoots | undefined,
  trusted: ExternalFileRootsByScope | undefined
): string[] {
  const roots = readDefaultTrustedExternalRoots(value);
  if (roots === TRUSTED_EXTERNAL_ROOTS_ALL) {
    if (!trusted) return [];
    return dedupeRoots([
      ...trusted.user,
      ...trusted.workspace
        .filter((entry) => entry.decision === TRUST_DECISIONS.ALLOW)
        .map((entry) => entry.path),
    ]);
  }
  return roots === null ? [] : dedupeRoots(roots);
}
