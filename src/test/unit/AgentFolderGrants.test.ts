import * as assert from "assert";
import * as path from "path";
import { setup, suite, teardown, test } from "mocha";
import {
  defaultAgentRootsWith,
  externalRootsAddedBy,
} from "../../ui/AgentFolderGrants";
import { configService } from "../../config/CtrlYokeConfigService";
import { SETTING_SCOPES } from "../../types/DashboardConstants";
import {
  isolateExternalRoots,
  type IsolatedExternalRoots,
} from "../helpers/isolatedExternalRoots";

suite("AgentFolderGrants", () => {
  let roots: IsolatedExternalRoots;
  let trusted: string;
  let added: string;

  setup(async () => {
    roots = await isolateExternalRoots();
    trusted = path.join(roots.home, "trusted");
    added = path.join(roots.home, "added");
  });

  teardown(async () => {
    await roots.restore();
  });

  const settingsWith = (value: unknown) => ({
    permissions: { trustedExternalRoots: [trusted] },
    ...(value === undefined
      ? {}
      : { defaults: { trustedExternalRoots: value } }),
  });

  const malformed: unknown[] = ["none", 5, { all: true }, false, ["/a", 5]];

  for (const scope of [SETTING_SCOPES.USER, SETTING_SCOPES.WORKSPACE]) {
    for (const value of malformed) {
      test(`starts from no folders for a ${scope} default of ${JSON.stringify(value)}`, async () => {
        await roots.writeUserSettings(
          settingsWith(scope === SETTING_SCOPES.USER ? value : undefined)
        );
        if (scope === SETTING_SCOPES.WORKSPACE) {
          // Written through ctrlyoke, so it is approved and takes effect.
          await configService.set(
            "defaults.trustedExternalRoots",
            value,
            scope
          );
        }

        assert.deepStrictEqual(
          defaultAgentRootsWith(added, scope, roots.workspace),
          [added]
        );
      });
    }

    test(`a ${scope} default of "all" or unset starts from the trusted folders`, async () => {
      for (const value of [undefined, "all"]) {
        await roots.writeUserSettings(settingsWith(value));
        assert.deepStrictEqual(
          defaultAgentRootsWith(added, scope, roots.workspace),
          [trusted, added]
        );
      }
    });
  }

  test("only folders a list did not have count as added", () => {
    assert.deepStrictEqual(
      externalRootsAddedBy([trusted], [`${trusted}${path.sep}`, added, ""]),
      [added]
    );
    assert.deepStrictEqual(externalRootsAddedBy(undefined, [added]), [added]);
    assert.deepStrictEqual(externalRootsAddedBy(null, [added]), [added]);
  });
});
