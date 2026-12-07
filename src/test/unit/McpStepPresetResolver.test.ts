import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, suiteTeardown, teardown, test } from "mocha";
import { configService } from "../../config/CtrlYokeConfigService";
import type { ConfigBackend } from "../../config/CtrlYokeConfigService";
import { workspaceSettingsTrustStore } from "../../config/WorkspaceSettingsTrustStore";
import type { PartialCtrlYokeSettings } from "../../types/CtrlYokeSettings";
import type { StepPreset, WorkingFile } from "../../types/CtrlYokeTypes";
import { ConfigurationUtils } from "../../utils/ConfigurationUtils";
import {
  materializeMcpStepPreset,
  summarizeMcpStepPresets,
} from "../../utils/McpStepPresetResolver";
import { removeTempDir } from "../helpers/tempWorkspace";
import { FakeWorkspaceSettingsTrust } from "../helpers/fakeWorkspaceSettingsTrust";

function backend(
  data: PartialCtrlYokeSettings,
  workspaceRoot?: string
): ConfigBackend {
  return {
    getAll: () => data,
    set: async () => data,
    ...(workspaceRoot ? { workspaceRoot } : {}),
  };
}

function preset(prompt: string, extra: Partial<StepPreset> = {}): StepPreset {
  return { ...extra, step: { prompt } };
}

function workflow(stepPresets?: WorkingFile["stepPresets"]): WorkingFile {
  return {
    steps: [],
    ...(stepPresets ? { stepPresets } : {}),
  } as unknown as WorkingFile;
}

const names = (summary: { name: string }[]) => summary.map((e) => e.name);

suite("McpStepPresetResolver", () => {
  const tempDirs: string[] = [];

  teardown(() => {
    configService.setUserBackend(backend({}));
    configService.setWorkspaceBackend(backend({}));
    configService.setWorkspaceSettingsTrust(workspaceSettingsTrustStore);
  });

  suiteTeardown(async () => {
    await Promise.all(tempDirs.map((dir) => removeTempDir(dir)));
  });

  test("lists the workflow map, then the workspace library, then the user library, shadowed names omitted", () => {
    const summary = summarizeMcpStepPresets(
      workflow({ shared: preset("workflow"), own: preset("own") }),
      {
        workspace: { shared: preset("workspace"), ws: preset("ws") },
        user: {
          shared: preset("user"),
          ws: preset("user ws"),
          mine: preset("mine", { description: "Mine" }),
        },
      }
    );
    assert.deepStrictEqual(names(summary), ["shared", "own", "ws", "mine"]);
    assert.deepStrictEqual(
      summary.map((entry) => entry.source),
      ["workflow", "workflow", "library", "library"]
    );
    assert.strictEqual(summary[3].description, "Mine");
  });

  test("an mcp: false winner hides the name instead of falling through, and built-ins are never listed", () => {
    const summary = summarizeMcpStepPresets(
      workflow({ shared: preset("hidden here", { mcp: false }) }),
      { user: { shared: preset("user"), other: preset("other") } }
    );
    assert.deepStrictEqual(names(summary), ["other"]);
    assert.ok(!names(summary).includes("fix-tests"));
    assert.throws(
      () =>
        materializeMcpStepPreset(
          workflow({ shared: preset("hidden here", { mcp: false }) }),
          { preset: "shared" },
          undefined,
          { user: { shared: preset("user") } },
          0
        ),
      /unknown step preset 'shared'/
    );
  });

  test("the workflow's preset wins over the library when materialized", () => {
    const { step } = materializeMcpStepPreset(
      workflow({ fix: preset("from the workflow") }),
      { preset: "fix" },
      undefined,
      { user: { fix: preset("from the user") } },
      0
    );
    assert.strictEqual(
      (step as { prompt: string }).prompt,
      "from the workflow"
    );
  });

  test("summarizes params with their required flag and type", () => {
    const [entry] = summarizeMcpStepPresets(
      workflow({
        merge: {
          params: {
            branch: { description: "Branch" },
            base: { default: "main" },
          },
          step: { type: "script", script: "git merge" },
        },
      }),
      {}
    );
    assert.deepStrictEqual(entry, {
      name: "merge",
      type: "script",
      source: "workflow",
      params: [
        { name: "branch", description: "Branch", required: true },
        { name: "base", required: false },
      ],
    });
  });

  test("reads the user library through ConfigurationUtils, and the workspace library only when trusted", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-sp-trust-"));
    tempDirs.push(root);
    configService.setUserBackend(
      backend({
        stepPresets: {
          shared: preset("user"),
          mine: preset("mine"),
        },
      } as PartialCtrlYokeSettings)
    );
    configService.setWorkspaceBackend(
      backend(
        {
          stepPresets: {
            shared: preset("workspace"),
            local: preset("local"),
          },
        } as PartialCtrlYokeSettings,
        root
      )
    );

    configService.setWorkspaceSettingsTrust(
      new FakeWorkspaceSettingsTrust(false)
    );
    assert.deepStrictEqual(
      names(summarizeMcpStepPresets(workflow(), undefined)),
      ["shared", "mine"]
    );
    assert.throws(
      () =>
        materializeMcpStepPreset(
          workflow(),
          { preset: "local" },
          undefined,
          ConfigurationUtils.getStepPresetLibrary(),
          0
        ),
      /unknown step preset 'local'/
    );

    configService.setWorkspaceSettingsTrust(
      new FakeWorkspaceSettingsTrust(true)
    );
    assert.deepStrictEqual(
      names(summarizeMcpStepPresets(workflow(), undefined)),
      ["shared", "local", "mine"]
    );
    const { step } = materializeMcpStepPreset(workflow(), { preset: "shared" });
    assert.strictEqual((step as { prompt: string }).prompt, "workspace");
  });

  test("a missing required param names the usable presets", () => {
    assert.throws(
      () =>
        materializeMcpStepPreset(
          workflow({
            merge: {
              params: { branch: {} },
              step: { prompt: "Merge {branch}" },
            },
          }),
          { preset: "merge" },
          undefined,
          {},
          0
        ),
      /missing required param 'branch'.*Available step presets: merge \(params: branch \(required\)\)/
    );
  });

  test("a lane is refused for a non-prompt preset", () => {
    assert.throws(
      () =>
        materializeMcpStepPreset(
          workflow({ run: { step: { type: "script", script: "ls" } } }),
          { preset: "run", worktree: { use: "lane" } },
          (step) => step,
          {},
          0
        ),
      /worktree is only allowed on a prompt step preset; this one is a script step/
    );
  });
});
