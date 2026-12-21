/**
 * Reads the `**Version:** x.y` line every legal document in the repo root
 * carries, so the accepted versions recorded at checkout always match the
 * documents the site is serving. Throws so a reformatted document fails the
 * build instead of recording a blank version.
 */
export function readLegalDocumentVersion(
  markdown: string,
  documentName: string
): string {
  const match = /^\*\*Version:\*\*\s*(\S+)\s*$/m.exec(markdown);
  if (!match) {
    throw new Error(`${documentName} has no "**Version:** x.y" line`);
  }
  return match[1];
}
