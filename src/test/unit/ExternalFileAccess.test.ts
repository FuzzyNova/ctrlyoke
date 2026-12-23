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
});
