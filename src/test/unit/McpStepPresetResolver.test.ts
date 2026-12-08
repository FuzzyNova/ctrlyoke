import * as assert from "assert";
import { suite, test } from "mocha";
import type { StepPreset, WorkingFile } from "../../types/CtrlYokeTypes";
import {
  materializeMcpStepPreset,
  summarizeMcpStepPresets,
} from "../../utils/McpStepPresetResolver";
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
  test("only visible workflow presets are offered", () => {
    const data = workflow({
      own: preset("own"),
      hidden: preset("hidden", { mcp: false }),
    });
    assert.deepStrictEqual(names(summarizeMcpStepPresets(data)), ["own"]);
    assert.throws(
      () => materializeMcpStepPreset(data, { preset: "hidden" }),
      /unknown step preset 'hidden'.*own/
    );
    assert.throws(
      () => materializeMcpStepPreset(data, { preset: "library-only" }),
      /unknown step preset 'library-only'.*own/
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
      })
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
          0
        ),
      /worktree is only allowed on a prompt step preset; this one is a script step/
    );
  });
});
