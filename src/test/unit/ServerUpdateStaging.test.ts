import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { suite, test, setup, teardown } from "mocha";
import { removeUpdateLeftovers } from "../../cli/ServerCommand";
import {
  createServerUpdateStagingFolder,
  createStagedServerUpdate,
  removeStaleServerUpdateStaging,
  type ServerUpdateStagingOptions,
} from "../../utils/ServerUpdateStaging";
import {
  makeFakeGlobalInstall,
  snapshotFolder,
  writeFakePackage,
  type FakeGlobalInstall,
} from "../helpers/fakeNpmInstall";
import { symlinkOrSkip } from "../helpers/symlinks";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

const NEW_BIN = {
  ctrlyoke: "out/cli.js",
  "ctrlyoke-new": "out/new.js",
};
const DAY_MS = 24 * 60 * 60 * 1000;

suite("ServerUpdateStaging", () => {
  let prefix: string;
  let install: FakeGlobalInstall;

  setup(() => {
    prefix = makeTempDir("ctrlyoke-staging-");
    install = makeFakeGlobalInstall(prefix);
  });
  teardown(() => removeTempDir(prefix));

  function stage(
    bin: Record<string, string> = { ctrlyoke: "out/cli.js" },
    options: Partial<ServerUpdateStagingOptions> = {}
  ) {
    const folder = createServerUpdateStagingFolder(install.globalRoot, "me");
    const staged = createStagedServerUpdate({
      folder,
      packageRoot: install.packageRoot,
      binDir: install.binDir,
      version: "2.0.0",
      ...options,
    });
    writeFakePackage(staged.root, "2.0.0", bin);
    return { folder, staged };
  }

  function stagingNames(): string[] {
    return fs
      .readdirSync(install.globalRoot)
      .filter((name) => name !== "ctrlyoke")
      .sort();
  }

  test("swaps the staged package in, and back", () => {
    const old = snapshotFolder(install.packageRoot);
    const { folder, staged } = stage();
    const fresh = snapshotFolder(staged.root);

    staged.swap();
    assert.deepEqual(snapshotFolder(install.packageRoot), fresh);
    assert.deepEqual(snapshotFolder(path.join(folder, "previous")), old);
    // The folder now holds the only copy of the replaced package.
    staged.discard();
    assert.ok(fs.existsSync(folder));

    staged.swapBack();
    assert.deepEqual(snapshotFolder(install.packageRoot), old);
    assert.deepEqual(snapshotFolder(staged.root), fresh);
    staged.discard();
    assert.deepEqual(stagingNames(), []);
  });

  test("undoes the first rename when the second fails", () => {
    const old = snapshotFolder(install.packageRoot);
    let renames = 0;
    const { staged } = stage(undefined, {
      rename: (from, to) => {
        if (++renames === 2) throw new Error("busy");
        fs.renameSync(from, to);
      },
    });

    assert.throws(() => staged.swap(), /busy/);
    assert.deepEqual(snapshotFolder(install.packageRoot), old);
    staged.discard();
    assert.deepEqual(stagingNames(), []);
  });

  test("keeps the folder when the undo fails too", async () => {
    let renames = 0;
    const { folder, staged } = stage(undefined, {
      rename: (from, to) => {
        if (++renames > 1) throw new Error("busy");
        fs.renameSync(from, to);
      },
    });

    assert.throws(() => staged.swap(), /previous/);
    staged.discard();
    await removeStaleServerUpdateStaging(install.globalRoot, {
      replacedHostInstanceId: "me",
    });
    assert.ok(fs.existsSync(path.join(folder, "previous", "package.json")));
  });

  test("links only the commands the old package didn't have", async function () {
    // Skips where this user can't create the links the swap makes.
    await symlinkOrSkip(this, "x", path.join(prefix, "probe"));
    const { staged } = stage(NEW_BIN);
    const added = path.join(install.binDir, "ctrlyoke-new");

    staged.swap();
    assert.deepEqual(fs.readdirSync(install.binDir), ["ctrlyoke-new"]);
    assert.equal(
      fs.readlinkSync(added),
      path.join("..", "lib", "node_modules", "ctrlyoke", "out", "new.js")
    );
    assert.equal(fs.readFileSync(added, "utf8"), "// 2.0.0\n");

    staged.swapBack();
    assert.deepEqual(fs.readdirSync(install.binDir), []);
  });

  test("overwrites nothing that already has a new command's name", () => {
    const taken = path.join(install.binDir, "ctrlyoke-new");
    fs.writeFileSync(taken, "someone else's");
    const { staged } = stage(NEW_BIN);

    staged.swap();
    assert.equal(fs.readFileSync(taken, "utf8"), "someone else's");
    staged.swapBack();
    assert.equal(fs.readFileSync(taken, "utf8"), "someone else's");
  });

  test("marks a folder in use at most hourly", () => {
    let time = Date.now();
    const { folder, staged } = stage(undefined, { now: () => time });
    const old = new Date(time - 2 * DAY_MS);
    fs.utimesSync(folder, old, old);

    staged.keep();
    assert.ok(fs.statSync(folder).mtimeMs < time - DAY_MS);
    time += DAY_MS;
    staged.keep();
    assert.ok(Math.abs(fs.statSync(folder).mtimeMs - time) < 2000);
  });

  function leftover(name: string, ageMs = 0, owner?: string): string {
    const folder = path.join(install.globalRoot, name);
    fs.mkdirSync(folder);
    if (owner) fs.writeFileSync(path.join(folder, "owner"), owner);
    const time = new Date(Date.now() - ageMs);
    fs.utimesSync(folder, time, time);
    return folder;
  }

  test("removes old folders and the replaced server's own", async () => {
    leftover(".ctrlyoke-update-Old123", 2 * DAY_MS);
    leftover(".ctrlyoke-update-Mine12", 0, "replaced");
    leftover(".ctrlyoke-update-Other1", 0, "another");
    leftover(".ctrlyoke-update-None12");
    // Not exactly the name of a staging folder.
    const others = [
      ".ctrlyoke-AbCd1234",
      ".ctrlyoke-update-abc",
      ".ctrlyoke-update-abcdefg",
      "other-package",
    ];
    for (const name of others) leftover(name, 2 * DAY_MS, "replaced");
    fs.writeFileSync(
      path.join(install.globalRoot, ".ctrlyoke-update-File12"),
      ""
    );

    await removeStaleServerUpdateStaging(install.globalRoot, {
      replacedHostInstanceId: "replaced",
    });

    assert.deepEqual(
      stagingNames(),
      [
        ...others,
        ".ctrlyoke-update-File12",
        ".ctrlyoke-update-None12",
        ".ctrlyoke-update-Other1",
      ].sort()
    );
  });

  test("doesn't follow a link named like a staging folder", async function () {
    const target = path.join(prefix, "precious");
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, "owner"), "replaced");
    const old = new Date(Date.now() - 2 * DAY_MS);
    fs.utimesSync(target, old, old);
    const link = path.join(install.globalRoot, ".ctrlyoke-update-Link12");
    await symlinkOrSkip(this, target, link, "dir");

    await removeStaleServerUpdateStaging(install.globalRoot, {
      replacedHostInstanceId: "replaced",
      now: () => Date.now() + 2 * DAY_MS,
    });

    assert.ok(fs.lstatSync(link).isSymbolicLink());
    assert.deepEqual(fs.readdirSync(target), ["owner"]);
  });

  test("never rejects", async () => {
    await removeStaleServerUpdateStaging(path.join(prefix, "missing"));
  });

  test("a restarted server only looks beside an installed package", async () => {
    const mine = leftover(".ctrlyoke-update-Mine12", 0, "replaced");
    await removeUpdateLeftovers(
      "replaced",
      path.join(install.globalRoot, "..", "checkout")
    );
    assert.ok(fs.existsSync(mine));
    await removeUpdateLeftovers("replaced", install.packageRoot);
    assert.ok(!fs.existsSync(mine));
  });
});
