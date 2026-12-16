import * as fs from "fs/promises";

/** Errors Windows raises for a symlink without Developer Mode or admin rights. */
const SYMLINK_PRIVILEGE_ERRORS = new Set(["EPERM", "EACCES", "ENOTSUP"]);

/**
 * Creates the link `linkPath` -> `target` for a test, or skips the test where
 * the OS will not let this user create it.
 *
 * Windows only lets an elevated user, or one with Developer Mode on, create a
 * symlink; macOS, Linux and CI Windows runners always can. A directory link
 * is made as a junction on Windows, which needs no privilege and resolves
 * like a symlink (`realpath`, `lstat().isSymbolicLink()`), so those cases
 * still run there. A file link has no unprivileged equivalent and skips.
 *
 * Clean a tree holding a junction up with `removeTempDir`
 * (`tempWorkspace.ts`): a bare recursive `rm` follows a junction into its
 * target on the extension host's Node.
 */
export async function symlinkOrSkip(
  context: Mocha.Context,
  target: string,
  linkPath: string,
  kind: "file" | "dir" = "file"
): Promise<void> {
  const type =
    kind === "dir" && process.platform === "win32" ? "junction" : kind;
  try {
    await fs.symlink(target, linkPath, type);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code && SYMLINK_PRIVILEGE_ERRORS.has(code)) context.skip();
    throw error;
  }
}
