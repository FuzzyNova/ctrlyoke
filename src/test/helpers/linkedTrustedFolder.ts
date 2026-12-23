import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { symlinkOrSkip } from "./symlinks";

/** A trusted folder with the two ways a link can change what a path means. */
export interface LinkedTrustedFolder {
  readonly temp: string;
  /** Real path of the folder to trust. */
  readonly trusted: string;
  /** A file in it, reached through a linked parent of `trusted`. */
  readonly aliasedFile: string;
  /** A path in it that leads outside, and where that really is. */
  readonly escapingFile: string;
  readonly escapedTarget: string;
}

/** Remove `temp` with `removeTempDir` afterwards, since it holds links. */
export async function makeLinkedTrustedFolder(
  context: Mocha.Context
): Promise<LinkedTrustedFolder> {
  const temp = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "cy-linked-trust-"))
  );
  const real = path.join(temp, "real");
  const trusted = path.join(real, "trusted");
  const secret = path.join(temp, "secret");
  await fs.mkdir(trusted, { recursive: true });
  await fs.mkdir(secret);
  await fs.writeFile(path.join(trusted, "note.prompt.md"), "note");
  await fs.writeFile(path.join(secret, "key.prompt.md"), "key");
  const alias = path.join(temp, "alias");
  await symlinkOrSkip(context, real, alias, "dir");
  await symlinkOrSkip(context, secret, path.join(trusted, "out"), "dir");
  return {
    temp,
    trusted,
    aliasedFile: path.join(alias, "trusted", "note.prompt.md"),
    escapingFile: path.join(trusted, "out", "key.prompt.md"),
    escapedTarget: path.join(secret, "key.prompt.md"),
  };
}
