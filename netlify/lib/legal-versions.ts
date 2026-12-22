// The legal document versions the deployed site serves, read from
// legal/versions.json. `create-checkout` records them on the order instead of
// trusting the browser's copy. The registry is bundled into the function at
// deploy time, and `npm run check:legal` guarantees its newest entry per
// document matches the root file the landing site renders.

export type LegalDocumentId =
  "eula" | "enterprise-terms" | "privacy" | "dpa" | "cla";

export interface LegalVersionRegistry {
  versions: readonly { document: string; version: string }[];
}

/** A document as `legal/versions.json` lists it. */
export interface LegalDocumentInfo {
  id: string;
  title: string;
  /** Its current page; each version is below it, as in `/terms/2.6/`. */
  route: string;
}

/** A document's current version: the last entry in the registry, oldest first. */
export function currentLegalVersion(
  registry: LegalVersionRegistry,
  id: LegalDocumentId
): string {
  for (let i = registry.versions.length - 1; i >= 0; i--) {
    if (registry.versions[i].document === id)
      return registry.versions[i].version;
  }
  throw new Error(`legal/versions.json has no version of "${id}"`);
}

/** `eula@2.3; privacy@1.7`: the accepted-versions record stored with an order. */
export function acceptedVersionsRecord(
  registry: LegalVersionRegistry,
  ids: readonly LegalDocumentId[]
): string {
  return ids
    .map((id) => `${id}@${currentLegalVersion(registry, id)}`)
    .join("; ");
}
