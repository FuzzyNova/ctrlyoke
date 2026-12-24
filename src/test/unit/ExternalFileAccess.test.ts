import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { suite, test, setup, teardown } from "mocha";
import { EXTERNAL_FILE_ACCESS_KINDS } from "../../types/DashboardConstants";
import { evaluateExternalFileAccess } from "../../utils/ExternalFileAccess";
import { OneTimeFileGrantRegistry } from "../../utils/OneTimeFileGrantRegistry";
import { symlinkOrSkip } from "../helpers/symlinks";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

suite("ExternalFileAccess", () => {
  let base: string;
  let grants: OneTimeFileGrantRegistry;

  setup(() => {
    base = fs.realpathSync(makeTempDir("cy-external-access-"));
    fs.mkdirSync(path.join(base, "trusted"));
    fs.writeFileSync(path.join(base, "trusted", "in.txt"), "in");
    fs.writeFileSync(path.join(base, "out.txt"), "out");
    grants = new OneTimeFileGrantRegistry();
  });

  teardown(() => removeTempDir(base));

  function evaluate(candidate: string, roots = [path.join(base, "trusted")]) {
    return evaluateExternalFileAccess(candidate, {
      openableRoots: roots,
      grants,
    });
  }

  test("tells trusted, opened once, and untrusted paths apart", () => {
    const outside = path.join(base, "out.txt");
    assert.strictEqual(
      evaluate(path.join(base, "trusted", "in.txt")).kind,
      EXTERNAL_FILE_ACCESS_KINDS.TRUSTED_FOLDER
    );
    assert.strictEqual(
      evaluate(outside).kind,
      EXTERNAL_FILE_ACCESS_KINDS.UNTRUSTED
    );
    grants.grant(outside);
    assert.deepStrictEqual(evaluate(outside), {
      kind: EXTERNAL_FILE_ACCESS_KINDS.OPENED_ONCE,
      realPath: outside,
    });
  });

  test("ignores a relative root", () => {
    const relative = path.relative(process.cwd(), base);
    if (path.isAbsolute(relative)) return;
    assert.strictEqual(
      evaluate(path.join(base, "out.txt"), [relative]).kind,
      EXTERNAL_FILE_ACCESS_KINDS.UNTRUSTED
    );
  });

  test("resolves links above a path that does not exist", async function () {
    const alias = path.join(base, "alias");
    await symlinkOrSkip(this, path.join(base, "trusted"), alias, "dir");

    assert.deepStrictEqual(evaluate(path.join(alias, "new", "file.txt")), {
      kind: EXTERNAL_FILE_ACCESS_KINDS.TRUSTED_FOLDER,
      realPath: path.join(base, "trusted", "new", "file.txt"),
    });
  });

  test("uses on-disk casing for roots, files, and one-time grants", function () {
    const trusted = path.join(base, "trusted");
    const alternate = path.join(base, "TRUSTED");
    if (!fs.existsSync(alternate)) this.skip();
    assert.strictEqual(
      evaluate(path.join(alternate, "in.txt"), [alternate]).kind,
      EXTERNAL_FILE_ACCESS_KINDS.TRUSTED_FOLDER
    );
    assert.strictEqual(
      evaluate(path.join(alternate, "missing.txt"), [trusted]).kind,
      EXTERNAL_FILE_ACCESS_KINDS.TRUSTED_FOLDER
    );
    const actualFile = path.join(trusted, "in.txt");
    grants.grant(actualFile);
    const opened = evaluate(path.join(alternate, "IN.TXT"), []);
    assert.strictEqual(opened.kind, EXTERNAL_FILE_ACCESS_KINDS.OPENED_ONCE);
  });

  test("reads a macOS data volume path as the ordinary one", function () {
    const long = path.join("/System/Volumes/Data", base, "out.txt");
    if (process.platform !== "darwin" || !fs.existsSync(long)) this.skip();
    assert.strictEqual(evaluate(long).realPath, path.join(base, "out.txt"));
    assert.strictEqual(
      evaluate(long, [base]).kind,
      EXTERNAL_FILE_ACCESS_KINDS.TRUSTED_FOLDER
    );
  });

  test("keeps folders differing only by case separate when the filesystem does", function () {
    const lower = path.join(base, "casefolder");
    const upper = path.join(base, "CASEFOLDER");
    fs.mkdirSync(lower);
    try {
      fs.mkdirSync(upper);
    } catch {
      this.skip();
    }
    const file = path.join(upper, "file.txt");
    fs.writeFileSync(file, "x");
    assert.strictEqual(
      evaluate(file, [lower]).kind,
      EXTERNAL_FILE_ACCESS_KINDS.UNTRUSTED
    );
  });

  test("refuses a symlink out of a trusted folder", async function () {
    const link = path.join(base, "trusted", "outside.txt");
    await symlinkOrSkip(this, path.join(base, "out.txt"), link, "file");
    assert.strictEqual(
      evaluate(link).kind,
      EXTERNAL_FILE_ACCESS_KINDS.UNTRUSTED
    );
  });
});
