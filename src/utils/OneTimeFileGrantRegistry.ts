import type { OneTimeFileGrants } from "./ExternalFileAccess";
import { resolvedPathKey } from "./PathCasing";

/**
 * "Open once" grants: exact real file paths, held only in memory. The hosted
 * server clears them when it stops. Pass the `realPath` from
 * `evaluateExternalFileAccess`.
 */
export class OneTimeFileGrantRegistry implements OneTimeFileGrants {
  private readonly paths = new Set<string>();

  grant(realPath: string): void {
    this.paths.add(resolvedPathKey(realPath));
  }

  has(realPath: string): boolean {
    return this.paths.has(resolvedPathKey(realPath));
  }

  clear(): void {
    this.paths.clear();
  }
}

export const oneTimeFileGrantRegistry = new OneTimeFileGrantRegistry();
