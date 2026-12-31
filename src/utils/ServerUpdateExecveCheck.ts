import * as fs from "node:fs";
import * as path from "node:path";

export interface ServerUpdateExecveDependencies {
  accessSync(path: string, mode: number): void;
  existsSync(path: string): boolean;
  realpathSync(path: string): string;
  execPath: string;
  entryPath: string;
}

/** Confirm the two execve targets still exist immediately before replacement. */
export function canExecServerUpdate(
  overrides: Partial<ServerUpdateExecveDependencies> = {}
): boolean {
  const currentEntry = process.argv[1] ?? "";
  const currentPackageRoot = (() => {
    try {
      const resolved = (overrides.realpathSync ?? fs.realpathSync)(
        currentEntry
      );
      return path.basename(path.dirname(resolved)) === "out"
        ? path.dirname(path.dirname(resolved))
        : path.dirname(resolved);
    } catch {
      return path.dirname(currentEntry);
    }
  })();
  const deps: ServerUpdateExecveDependencies = {
    accessSync: fs.accessSync,
    existsSync: fs.existsSync,
    realpathSync: fs.realpathSync,
    execPath: process.execPath,
    entryPath: path.join(currentPackageRoot, "out", "cli.js"),
    ...overrides,
  };
  try {
    deps.accessSync(deps.execPath, fs.constants.X_OK);
    return deps.existsSync(deps.entryPath);
  } catch {
    return false;
  }
}
