/**
 * The folder a server update is installed into, beside the running package in
 * npm's global `node_modules`, and the renames that put it in place.
 *
 * npm never writes to the installed package: a signal that stops npm together
 * with the server (`systemctl stop`, a reboot) can only leave a staging folder
 * behind. The swap is synchronous, so no signal handler runs in the middle of it.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { getErrorMessage } from "./ErrorUtils";
import { isRecord } from "./JsonTypeGuards";
import { Log } from "./Log";
import { isPathWithinDirectory } from "./PathSecurity";

/** npm ignores names in `node_modules` that start with a dot. */
export const SERVER_UPDATE_STAGING_PREFIX = ".ctrlyoke-update-";
/** Exactly what `mkdtemp` makes of the prefix. */
const STAGING_NAME = /^\.ctrlyoke-update-[A-Za-z0-9]{6}$/;
/** Names the server that made a staging folder. */
const OWNER_FILE = "owner";
/** Where the installed package goes during the swap. */
const PREVIOUS_FOLDER = "previous";
/** A folder changed more recently than this may be another server's. */
const STALE_AFTER_MS = 24 * 60 * 60 * 1000;
const KEEP_INTERVAL_MS = 60 * 60 * 1000;

export interface StagedServerUpdate {
  readonly version: string;
  /** The staged package. */
  readonly root: string;
  /**
   * Puts the staged package in the installed one's place. Synchronous. Throws
   * with the installed package back in place, unless that failed too.
   */
  swap(): void;
  /** Puts the replaced package back. Synchronous. */
  swapBack(): void;
  /** Marks the folder as in use, so that no other server removes it. */
  keep(): void;
  /**
   * Deletes the staging folder. Does nothing while the staged package is in
   * place, because the folder then holds the replaced one.
   */
  discard(): void;
}

export interface ServerUpdateStagingOptions {
  /** The staging folder, made by `createServerUpdateStagingFolder`. */
  folder: string;
  /** The installed package. */
  packageRoot: string;
  /** npm's global `bin` folder. */
  binDir: string;
  version: string;
  rename?: (from: string, to: string) => void;
  now?: () => number;
}

/** Where `npm install -g --prefix <folder>` puts ctrlyoke. */
export function stagedPackageRoot(folder: string): string {
  return path.join(folder, "lib", "node_modules", "ctrlyoke");
}

export function createServerUpdateStagingFolder(
  globalRoot: string,
  hostInstanceId: string
): string {
  const folder = fs.mkdtempSync(
    path.join(globalRoot, SERVER_UPDATE_STAGING_PREFIX)
  );
  try {
    fs.writeFileSync(path.join(folder, OWNER_FILE), hostInstanceId);
  } catch (error) {
    removeServerUpdateStagingFolder(folder);
    throw error;
  }
  return folder;
}

/** A leftover is harmless and removed later, so a failure is only logged. */
export function removeServerUpdateStagingFolder(folder: string): void {
  try {
    fs.rmSync(folder, { recursive: true, force: true });
  } catch (error) {
    Log.warn(
      `[ServerUpdate] Could not remove ${folder}: ${getErrorMessage(error)}`
    );
  }
}

/** The commands a package's `package.json` names, and their scripts. */
function readBinCommands(packageRoot: string): Map<string, string> {
  const commands = new Map<string, string>();
  const manifest: unknown = JSON.parse(
    fs.readFileSync(path.join(packageRoot, "package.json"), "utf8")
  );
  if (!isRecord(manifest)) return commands;
  const bin =
    typeof manifest.bin === "string" && typeof manifest.name === "string"
      ? { [manifest.name]: manifest.bin }
      : manifest.bin;
  if (!isRecord(bin)) return commands;
  for (const [name, script] of Object.entries(bin)) {
    if (typeof script === "string") commands.set(name, script);
  }
  return commands;
}

/**
 * npm's links to the old commands are relative and keep working; this adds one
 * for each command only the new package has. Returns the links it made.
 */
function addNewBinLinks(
  previousRoot: string,
  packageRoot: string,
  binDir: string
): string[] {
  const added: string[] = [];
  try {
    const old = readBinCommands(previousRoot);
    for (const [name, script] of readBinCommands(packageRoot)) {
      const target = path.resolve(packageRoot, script);
      const isPlainName =
        name === path.basename(name) && name !== "." && name !== "..";
      if (
        old.has(name) ||
        !isPlainName ||
        !isPathWithinDirectory(target, packageRoot)
      ) {
        continue;
      }
      const link = path.join(binDir, name);
      try {
        // Fails rather than replacing whatever already has the name.
        fs.symlinkSync(path.relative(binDir, target), link);
        added.push(link);
        fs.chmodSync(target, 0o755);
      } catch (error) {
        Log.warn(
          `[ServerUpdate] Could not add the ${name} command: ${getErrorMessage(error)}`
        );
      }
    }
  } catch (error) {
    Log.warn(
      `[ServerUpdate] Could not add new commands: ${getErrorMessage(error)}`
    );
  }
  return added;
}

export function createStagedServerUpdate({
  folder,
  packageRoot,
  binDir,
  version,
  rename = fs.renameSync,
  now = Date.now,
}: ServerUpdateStagingOptions): StagedServerUpdate {
  const root = stagedPackageRoot(folder);
  const previous = path.join(folder, PREVIOUS_FOLDER);
  let keptAt = now();
  let links: string[] = [];
  /** True while the folder holds the installed or the replaced package. */
  let holdsInstalled = false;

  /** Moves `leaving` to `aside` and `arriving` into its place. */
  const exchange = (leaving: string, aside: string, arriving: string): void => {
    rename(leaving, aside);
    try {
      rename(arriving, leaving);
    } catch (error) {
      try {
        rename(aside, leaving);
      } catch (undoError) {
        holdsInstalled = true;
        throw new Error(
          `${getErrorMessage(error)}. Putting the package back failed too (${getErrorMessage(undoError)}); it is in ${aside}.`
        );
      }
      throw error;
    }
  };

  return {
    version,
    root,
    swap: () => {
      exchange(packageRoot, previous, root);
      holdsInstalled = true;
      links = addNewBinLinks(previous, packageRoot, binDir);
    },
    swapBack: () => {
      exchange(packageRoot, root, previous);
      holdsInstalled = false;
      for (const link of links) {
        try {
          fs.unlinkSync(link);
        } catch (error) {
          Log.warn(
            `[ServerUpdate] Could not remove ${link}: ${getErrorMessage(error)}`
          );
        }
      }
      links = [];
    },
    keep: () => {
      const time = now();
      if (time - keptAt < KEEP_INTERVAL_MS) return;
      keptAt = time;
      try {
        fs.utimesSync(folder, new Date(time), new Date(time));
      } catch {
        // The smoke test after the wait reports a folder that is gone.
      }
    },
    discard: () => {
      if (!holdsInstalled) removeServerUpdateStagingFolder(folder);
    },
  };
}

export interface StaleStagingOptions {
  /** The host instance ID of the server this process replaced. */
  replacedHostInstanceId?: string;
  now?: () => number;
}

function wasMadeBy(folder: string, hostInstanceId: string): boolean {
  try {
    const file = path.join(folder, OWNER_FILE);
    return (
      fs.lstatSync(file).isFile() &&
      fs.readFileSync(file, "utf8") === hostInstanceId
    );
  } catch {
    return false;
  }
}

/**
 * Removes the staging folders nobody will use: the one the replaced server left,
 * and any unchanged for a day. Other servers share `globalRoot`, so a recent
 * folder of theirs stays. Never follows a link, and never rejects.
 */
export async function removeStaleServerUpdateStaging(
  globalRoot: string,
  { replacedHostInstanceId, now = Date.now }: StaleStagingOptions = {}
): Promise<void> {
  try {
    for (const name of await fs.promises.readdir(globalRoot)) {
      if (!STAGING_NAME.test(name)) continue;
      const folder = path.join(globalRoot, name);
      try {
        const stats = await fs.promises.lstat(folder);
        if (!stats.isDirectory()) continue;
        const stale =
          now() - stats.mtimeMs > STALE_AFTER_MS ||
          (replacedHostInstanceId !== undefined &&
            wasMadeBy(folder, replacedHostInstanceId));
        // A swap that couldn't be undone left the only copy of the package here.
        const onlyCopy =
          fs.existsSync(path.join(folder, PREVIOUS_FOLDER)) &&
          !fs.existsSync(path.join(globalRoot, "ctrlyoke", "package.json"));
        if (!stale || onlyCopy) continue;
        await fs.promises.rm(folder, { recursive: true, force: true });
      } catch (error) {
        Log.warn(
          `[ServerUpdate] Could not remove ${folder}: ${getErrorMessage(error)}`
        );
      }
    }
  } catch (error) {
    Log.warn(
      `[ServerUpdate] Could not look for old update folders: ${getErrorMessage(error)}`
    );
  }
}
