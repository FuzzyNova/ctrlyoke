import * as fs from "fs/promises";
import * as assert from "assert";
import * as path from "path";
import { PromptFileParser } from "../../core/PromptFileParser";
import { snapshotDefinitionOf } from "../../core/ResolvedWorkflowSnapshot";
import { buildChildDefinitionBase } from "../../core/ChildDefinitionBuilder";
import { withPositionalStepIds } from "../../core/StepIdentity";
import { stripInlineIdentities } from "../../core/InlineIdentity";
import { mergeCliVarsIntoWorkflow } from "../../cli/CliVarOverrides";
import type {
  PromptFile,
  PromptFileWithRuntime,
  SubWorkflowStep,
} from "../../types/CtrlYokeTypes";
import { SUB_WORKFLOW_SOURCE_KINDS } from "../../types/SubWorkflowTypes";

/** Shared by the unit corpus and the integration fixture writers: compare the
 * actual generated files, including scripts and paths built by each test. */
export async function assertFileChildShadow(
  sourcePath: string,
  allowInvalid = false
): Promise<void> {
  const parsed = await new PromptFileParser().parsePromptFile(sourcePath);
  if (!parsed && allowInvalid) return; // Refusal fixtures never launch a child.
  assert.ok(parsed, sourcePath);
  const wrapper: SubWorkflowStep = {
    type: "workflow",
    workflow: sourcePath,
    resolvedWorkflow: {
      definition: snapshotDefinitionOf(parsed),
      sourcePath,
      sourceHash: "a".repeat(64),
      loadedAt: 1,
    },
  };
  const comparable = (value: PromptFileWithRuntime) => {
    const {
      name: _name,
      _runtime: _runtime,
      ...result
    } = structuredClone(value);
    if (result.parallelGroups)
      result.parallelGroups = result.parallelGroups.map((group) => ({
        ...group,
        id: "group",
      }));
    return JSON.parse(JSON.stringify(stripInlineIdentities(result)));
  };
  const overrides: Record<string, string>[] = [
    {},
    { shared: "host", extra: "override" },
  ];
  for (const hostVars of overrides) {
    // Settings only fill what the file leaves unset, so the definition before
    // defaults is the file's own load.
    const definition = buildChildDefinitionBase(wrapper, {
      source: SUB_WORKFLOW_SOURCE_KINDS.FILE,
      hostVars,
      displayName: parsed.name ?? path.basename(sourcePath),
    });
    const prepared: PromptFile = structuredClone(parsed);
    mergeCliVarsIntoWorkflow(prepared, hostVars);
    assert.deepStrictEqual(
      comparable(definition),
      comparable(withPositionalStepIds(prepared)),
      sourcePath
    );
  }
}

/** Exercise every generated source file in both sub-workflow integration suites,
 * including direct writes and successive versions of the same child file. */
export async function writeShadowedWorkflowFixture(
  ...args: Parameters<typeof fs.writeFile>
): Promise<void> {
  await fs.writeFile(...args);
  const file = args[0];
  if (
    typeof file === "string" &&
    /(?:\.ctrlyoke\.(?:json|ya?ml)|\.prompt\.md)$/.test(file) &&
    !file.split(path.sep).includes(".runs")
  ) {
    await assertFileChildShadow(file, true);
  }
}

/** Keep the integration suites' normal fs API while checking each generated
 * workflow at the point it is written, before it can be launched or replaced. */
export const shadowedWorkflowFixtureFs: typeof fs = {
  ...fs,
  writeFile: writeShadowedWorkflowFixture,
};
