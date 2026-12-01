import { suite, test, teardown } from "mocha";
import * as assert from "assert";
import { configService } from "../../config/CtrlYokeConfigService";
import { withInlineChildSettingsDefaults } from "../../core/InlineChildSettingsDefaults";
import { resolveExecutionProperties } from "../../types/ExecutionPropertyResolver";
import { SettingsPropertyResolver } from "../../utils/SettingsPropertyResolver";

suite("withInlineChildSettingsDefaults", () => {
  teardown(() => {
    configService.setCliOverlay({});
  });

  function seededDefaults() {
    configService.setCliOverlay({
      defaults: {
        toolPermissions: {
          mode: "dangerouslyAllowAll",
          allowedTools: ["Read"],
          deniedTools: [],
        },
        errorBehavior: { onError: "retry", maxRetries: 2 },
      },
    } as never);
    return SettingsPropertyResolver.createContext().defaults;
  }

  test("fills every key a launch seeds that the bare defaults leave unset", () => {
    const bare = seededDefaults();
    assert.strictEqual(bare.toolPermissions, undefined);
    assert.strictEqual(bare.errorBehavior, undefined);

    const seeded = withInlineChildSettingsDefaults(bare);

    assert.strictEqual(seeded.toolPermissions?.mode, "dangerouslyAllowAll");
    assert.deepStrictEqual(seeded.toolPermissions?.allowedTools, ["Read"]);
    assert.deepStrictEqual(seeded.errorBehavior, {
      onError: "retry",
      maxRetries: 2,
    });
  });

  test("an authored value still wins over the seeded settings layer", () => {
    const seeded = withInlineChildSettingsDefaults(seededDefaults());
    const resolved = resolveExecutionProperties(
      { prompt: "step" },
      {
        steps: [],
        toolPermissions: { mode: "none", allowedTools: [], deniedTools: [] },
      } as never,
      { defaults: seeded, hostCanProvidePty: true }
    );
    assert.strictEqual(resolved.properties.toolPermissions, null);
    assert.strictEqual(resolved.sources.toolPermissions, "workflow");
  });
});
