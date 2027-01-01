/** An npm-style global install in a temporary folder, for the update tests. */
import * as fs from "node:fs";
import * as path from "node:path";
import { stagedPackageRoot } from "../../utils/ServerUpdateStaging";

export function writeFakePackage(
  root: string,
  version: string,
  bin: Record<string, string> = { ctrlyoke: "out/cli.js" }
): void {
  fs.mkdirSync(path.join(root, "out"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "ctrlyoke", version, bin })
  );
  for (const script of Object.values(bin)) {
    fs.writeFileSync(path.join(root, script), `// ${version}\n`);
  }
}

export interface FakeGlobalInstall {
  globalRoot: string;
  packageRoot: string;
  binDir: string;
}

/** `<prefix>/lib/node_modules/ctrlyoke` and an empty `<prefix>/bin`. */
export function makeFakeGlobalInstall(
  prefix: string,
  version = "1.0.0"
): FakeGlobalInstall {
  const globalRoot = path.join(prefix, "lib", "node_modules");
  const packageRoot = path.join(globalRoot, "ctrlyoke");
  const binDir = path.join(prefix, "bin");
  writeFakePackage(packageRoot, version);
  fs.mkdirSync(binDir, { recursive: true });
  return { globalRoot, packageRoot, binDir };
}

/** What `npm install -g --prefix <folder>` leaves behind. */
export function writeFakeStagedPackage(
  args: readonly string[],
  version: string,
  bin?: Record<string, string>
): void {
  const folder = args[args.indexOf("--prefix") + 1]!;
  writeFakePackage(stagedPackageRoot(folder), version, bin);
}

/** Every file under `folder` and its contents. */
export function snapshotFolder(folder: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) {
      for (const [name, content] of Object.entries(snapshotFolder(full))) {
        files[`${entry.name}/${name}`] = content;
      }
    } else {
      files[entry.name] = fs.readFileSync(full, "base64");
    }
  }
  return files;
}
