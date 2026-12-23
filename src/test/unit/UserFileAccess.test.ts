import * as assert from "assert";
import * as path from "path";
import { suite, teardown, test } from "mocha";
import { createUserFileAccessCheck } from "../../utils/UserFileAccess";
import {
  makeLinkedTrustedFolder,
  type LinkedTrustedFolder,
} from "../helpers/linkedTrustedFolder";
import { removeTempDir } from "../helpers/tempWorkspace";

suite("UserFileAccess", () => {
  let folder: LinkedTrustedFolder | undefined;

  teardown(() => {
    removeTempDir(folder?.temp);
    folder = undefined;
  });

  test("a link out of a trusted folder opens only when it leads into the workspace", async function () {
    folder = await makeLinkedTrustedFolder(this);
    const { trusted, escapingFile, escapedTarget } = folder;
    const check = (workspaceRoot: string) =>
      createUserFileAccessCheck({
        workspaceRoots: [workspaceRoot],
        ownStateRoots: [],
        openableRoots: [trusted],
      })(escapingFile);

    assert.deepStrictEqual(check(path.dirname(escapedTarget)), {
      allowed: true,
      openPath: escapedTarget,
    });
    assert.deepStrictEqual(check(path.join(folder.temp, "elsewhere")), {
      allowed: false,
      openPath: escapedTarget,
    });
  });
});
