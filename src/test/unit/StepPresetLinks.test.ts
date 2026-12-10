import * as assert from "assert";
import type { PresetLink, StepPreset } from "../../types/CtrlYokeTypes";
import {
  adoptLinkedSteps,
  collapseLinkedStep,
  collapseLinkedSteps,
  expandStepPresetReferences,
  isLinkedStep,
  isStepPresetReference,
  LINK_DETACH_REASONS,
  linkFingerprint,
  reexpandLinkedSteps,
  unlinkStepPresetSteps,
  type DetachedLinkedStep,
} from "../../types/StepPresetLinks";

type Json = Record<string, any>;

const changelog: StepPreset = {
  description: "Update the changelog and commit",
  params: { area: { description: "What changed" } },
  step: {
    name: "Changelog ({area})",
    prompt: "Add a CHANGELOG entry for the {area} change, then commit.",
  },
};

const review: StepPreset = { step: { prompt: "Review the diff." } };

const lint: StepPreset = {
  params: { TARGET: { default: "src" } },
  step: { type: "script", script: "npm run lint -- $TARGET" },
};

/** A workflow with a reference in every placement. */
function authoredWorkflow(): Json {
  return {
    stepPresets: { changelog, review, lint },
    steps: [
      { prompt: "Implement the parser change." },
      { preset: "changelog", params: { area: "parser" } },
      {
        parallel: [
          { preset: "review", name: "Review A", color: "#112233" },
          { preset: "lint", params: { TARGET: "test" } },
        ],
      },
      {
        type: "workflow",
        workflow: {
          stepPresets: {
            review: { step: { prompt: "Review the inline change." } },
          },
          steps: [{ preset: "review" }],
        },
      },
      {
        type: "workflow",
        workflow: {
          preset: "changelog",
          params: { area: "CLI" },
          worktree: { mode: "managed" },
          vars: { x: "1" },
        },
      },
    ],
    finalStep: { preset: "review", enabled: false },
  };
}

const steps = (definition: Json): Json[] => definition.steps;
const link = (step: Json): PresetLink => step.presetLink;

suite("StepPresetLinks", () => {
  suite("predicates", () => {
    test("tell a raw reference from an expanded linked step", () => {
      assert.ok(isStepPresetReference({ preset: "x" }));
      assert.ok(!isStepPresetReference({ prompt: "x" }));
      assert.ok(!isStepPresetReference({ preset: 1 }));
      const expanded = steps(expandStepPresetReferences(authoredWorkflow()))[1];
      assert.ok(isLinkedStep(expanded));
      assert.ok(!isStepPresetReference(expanded));
    });
  });

  suite("expand", () => {
    test("keeps carried condition references when workflow visibility differs", () => {
      const workflow = {
        conditions: {
          committed: { usedAs: "any", script: "true", mcp: false },
        },
        stepPresets: {
          fix: {
            conditions: { committed: { usedAs: "any", script: "true" } },
            step: { prompt: "Fix", endCondition: { use: "committed" } },
          },
        },
        steps: [{ preset: "fix" }],
      };
      const expanded = steps(expandStepPresetReferences(workflow))[0];
      assert.deepStrictEqual(expanded.endCondition, { use: "committed" });
    });

    test("returns the input itself when it holds no reference", () => {
      const plain = { steps: [{ prompt: "a" }] };
      assert.strictEqual(expandStepPresetReferences(plain), plain);
      assert.strictEqual(expandStepPresetReferences("path"), "path");
    });

    test("expands every placement and leaves the input untouched", () => {
      const authored = authoredWorkflow();
      const before = structuredClone(authored);
      const expanded = expandStepPresetReferences(authored);
      assert.deepStrictEqual(authored, before);

      const queued = steps(expanded)[1];
      assert.strictEqual(
        queued.prompt,
        "Add a CHANGELOG entry for the parser change, then commit."
      );
      assert.strictEqual(queued.name, "Changelog (parser)");
      assert.deepStrictEqual(link(queued).params, { area: "parser" });
      assert.deepStrictEqual(link(queued).inherited, {
        name: "Changelog (parser)",
      });

      const [reviewMember, lintMember] = steps(expanded)[2].parallel;
      assert.strictEqual(reviewMember.prompt, "Review the diff.");
      assert.strictEqual(reviewMember.name, "Review A");
      assert.strictEqual(reviewMember.color, "#112233");
      assert.strictEqual(lintMember.type, "script");
      assert.deepStrictEqual(lintMember.env, { TARGET: "test" });

      assert.strictEqual(expanded.finalStep.prompt, "Review the diff.");
      assert.strictEqual(expanded.finalStep.enabled, false);
      assert.ok(isLinkedStep(expanded.finalStep));
    });

    test("a multi-step inline definition uses its own map", () => {
      const inline = steps(expandStepPresetReferences(authoredWorkflow()))[3]
        .workflow;
      assert.strictEqual(inline.steps[0].prompt, "Review the inline change.");
      assert.strictEqual(link(inline.steps[0]).preset, "review");
    });

    test("an inline definition without the preset does not fall back to the parent's map", () => {
      const authored = {
        stepPresets: { review },
        steps: [
          {
            type: "workflow",
            workflow: { steps: [{ preset: "review" }] },
          },
        ],
      };
      const inline = steps(expandStepPresetReferences(authored))[0].workflow;
      assert.strictEqual(inline.steps[0].prompt, "");
      assert.match(link(inline.steps[0]).unresolved ?? "", /not defined/);
    });

    test("a single-step inline root uses the containing map and keeps its root keys", () => {
      const root = steps(expandStepPresetReferences(authoredWorkflow()))[4]
        .workflow;
      assert.strictEqual(
        root.prompt,
        "Add a CHANGELOG entry for the CLI change, then commit."
      );
      assert.deepStrictEqual(root.worktree, { mode: "managed" });
      assert.deepStrictEqual(root.vars, { x: "1" });
      assert.strictEqual(link(root).preset, "changelog");
    });

    test("a single-step root nested in an inline definition uses that definition's map", () => {
      const authored = {
        stepPresets: { review },
        steps: [
          {
            type: "workflow",
            workflow: {
              stepPresets: {
                review: { step: { prompt: "Inner review." } },
              },
              steps: [{ type: "workflow", workflow: { preset: "review" } }],
            },
          },
        ],
      };
      const nested = steps(expandStepPresetReferences(authored))[0].workflow
        .steps[0].workflow;
      assert.strictEqual(nested.prompt, "Inner review.");
    });

    test("a file child's recorded definition uses its own map", () => {
      const authored = {
        stepPresets: { review },
        steps: [
          {
            type: "workflow",
            workflow: "child.ctrlyoke.yaml",
            resolvedWorkflow: {
              sourcePath: "/child.ctrlyoke.yaml",
              sourceHash: "h",
              loadedAt: 1,
              definition: {
                stepPresets: {
                  review: { step: { prompt: "Child review." } },
                },
                steps: [{ preset: "review" }],
              },
            },
            _runtime: { stepId: "s1", startedAt: 1 },
          },
        ],
      };
      const expanded = expandStepPresetReferences(authored);
      const snapshotStep =
        steps(expanded)[0].resolvedWorkflow.definition.steps[0];
      assert.strictEqual(snapshotStep.prompt, "Child review.");
      assert.deepStrictEqual(collapseLinkedSteps(expanded), authored);
    });

    test("is idempotent", () => {
      const once = expandStepPresetReferences(authoredWorkflow());
      assert.strictEqual(expandStepPresetReferences(once), once);
    });

    test("keeps a reference's stable step id", () => {
      const expanded = expandStepPresetReferences({
        stepPresets: { review },
        steps: [{ preset: "review", _runtime: { stepId: "s-7" } }],
      });
      assert.deepStrictEqual(steps(expanded)[0]._runtime, { stepId: "s-7" });
    });

    test("bakes a carried condition the workflow lacks instead of changing the workflow's map", () => {
      const gated: StepPreset = {
        conditions: { tests: { usedAs: "any", script: "npm test" } },
        step: { prompt: "Fix it.", endCondition: { use: "tests" } },
      };
      const authored = {
        stepPresets: { gated },
        steps: [{ preset: "gated" }],
      };
      const expanded = expandStepPresetReferences(authored) as Json;
      assert.strictEqual(expanded.conditions, undefined);
      assert.strictEqual(steps(expanded)[0].endCondition.script, "npm test");

      // With the same preset in the workflow's map, the reference stays.
      const withMap = expandStepPresetReferences({
        ...authored,
        conditions: { tests: { usedAs: "any", script: "npm test" } },
      }) as Json;
      assert.deepStrictEqual(steps(withMap)[0].endCondition, { use: "tests" });
    });
  });

  suite("unresolved references", () => {
    test("an unknown preset and a missing param load as unfinished placeholders", () => {
      const authored = {
        stepPresets: { changelog },
        steps: [{ preset: "missing", name: "Kept" }, { preset: "changelog" }],
      };
      const expanded = expandStepPresetReferences(authored);
      const [unknown, missingParam] = steps(expanded);
      assert.strictEqual(unknown.prompt, "");
      assert.strictEqual(unknown.name, "Kept");
      assert.match(link(unknown).unresolved ?? "", /'missing' is not defined/);
      assert.strictEqual(missingParam.prompt, "");
      assert.match(
        link(missingParam).unresolved ?? "",
        /missing required param 'area'/
      );
    });

    test("a started unresolved placeholder keeps its reference and _runtime", () => {
      const authored = {
        stepPresets: { changelog },
        steps: [{ preset: "missing", name: "Kept" }, { preset: "changelog" }],
        finalStep: { preset: "gone" },
      };
      const expanded = expandStepPresetReferences(authored) as Json;
      steps(expanded)[0]._runtime = { stepId: "s1", startedAt: 5 };
      steps(expanded)[1]._runtime = { stepId: "s2", startedAt: 6 };
      expanded.finalStep._runtime = { stepId: "f", startedAt: 7 };
      const collapsed = collapseLinkedSteps(expanded);
      assert.deepStrictEqual(steps(collapsed), [
        {
          preset: "missing",
          name: "Kept",
          _runtime: { stepId: "s1", startedAt: 5 },
        },
        { preset: "changelog", _runtime: { stepId: "s2", startedAt: 6 } },
      ]);
      assert.deepStrictEqual(collapsed.finalStep, {
        preset: "gone",
        _runtime: { stepId: "f", startedAt: 7 },
      });
    });

    test("an edited started placeholder is written in full", () => {
      const expanded = expandStepPresetReferences({
        steps: [{ preset: "missing" }],
      }) as Json;
      steps(expanded)[0]._runtime = { stepId: "s1", startedAt: 5 };
      steps(expanded)[0].prompt = "Now written.";
      const collapsed = collapseLinkedSteps(expanded);
      assert.strictEqual(steps(collapsed)[0].prompt, "Now written.");
      assert.strictEqual(steps(collapsed)[0].presetLink, undefined);
    });

    test("round-trips untouched", () => {
      const authored = {
        stepPresets: { changelog },
        steps: [
          { preset: "missing", params: { a: "b" }, enabled: false },
          { preset: "changelog" },
        ],
        finalStep: { preset: "gone" },
      };
      const before = structuredClone(authored);
      assert.deepStrictEqual(
        collapseLinkedSteps(expandStepPresetReferences(authored)),
        before
      );
    });

    test("an unresolved single-step inline root round-trips untouched", () => {
      const authored = {
        steps: [{ type: "workflow", workflow: { preset: "nowhere" } }],
      };
      assert.deepStrictEqual(
        collapseLinkedSteps(expandStepPresetReferences(authored)),
        authored
      );
    });
  });

  suite("collapse", () => {
    test("round-trips every placement", () => {
      const authored = authoredWorkflow();
      assert.deepStrictEqual(
        collapseLinkedSteps(expandStepPresetReferences(authored)),
        authored
      );
    });

    test("returns the input itself when nothing is linked", () => {
      const plain = { steps: [{ prompt: "a" }] };
      assert.strictEqual(collapseLinkedSteps(plain), plain);
    });

    test("writes a display edit on the reference and keeps the link", () => {
      const expanded = expandStepPresetReferences(authoredWorkflow());
      steps(expanded)[1].name = "Renamed";
      steps(expanded)[1].color = "#abcdef";
      const collapsed = collapseLinkedSteps(expanded);
      assert.deepStrictEqual(steps(collapsed)[1], {
        preset: "changelog",
        params: { area: "parser" },
        name: "Renamed",
        color: "#abcdef",
      });
    });

    test("an edited linked step is written in full, detached, and reported", () => {
      const expanded = expandStepPresetReferences(authoredWorkflow());
      steps(expanded)[1].prompt = "Edited by hand.";
      const detached: DetachedLinkedStep[] = [];
      const collapsed = collapseLinkedSteps(expanded, {
        onDetached: (entry) => detached.push(entry),
      });
      assert.deepStrictEqual(steps(collapsed)[1], {
        name: "Changelog (parser)",
        prompt: "Edited by hand.",
      });
      assert.deepStrictEqual(detached, [
        {
          preset: "changelog",
          reason: LINK_DETACH_REASONS.EDITED,
          name: "Changelog (parser)",
        },
      ]);
      assert.ok(!JSON.stringify(collapsed).includes("presetLink"));
    });

    test("an edit to a single-step root's own keys keeps the link", () => {
      const expanded = expandStepPresetReferences(authoredWorkflow());
      steps(expanded)[4].workflow.vars = { x: "2" };
      const root = steps(collapseLinkedSteps(expanded))[4].workflow;
      assert.deepStrictEqual(root, {
        preset: "changelog",
        params: { area: "CLI" },
        worktree: { mode: "managed" },
        vars: { x: "2" },
      });
    });

    test("an unchanged step stays a reference after the preset changes", () => {
      const expanded = expandStepPresetReferences(authoredWorkflow()) as Json;
      expanded.stepPresets.changelog = {
        ...changelog,
        step: { prompt: "New wording for {area}." },
      };
      const collapsed = collapseLinkedSteps(expanded);
      assert.deepStrictEqual(steps(collapsed)[1], {
        preset: "changelog",
        params: { area: "parser" },
      });
      // The next read picks up the change.
      assert.strictEqual(
        steps(expandStepPresetReferences(collapsed))[1].prompt,
        "New wording for parser."
      );
    });

    test("a step whose preset left the map is written in full", () => {
      const expanded = expandStepPresetReferences(authoredWorkflow()) as Json;
      delete expanded.stepPresets.changelog;
      const detached: DetachedLinkedStep[] = [];
      const collapsed = collapseLinkedSteps(expanded, {
        onDetached: (entry) => detached.push(entry),
      });
      assert.strictEqual(
        steps(collapsed)[1].prompt,
        "Add a CHANGELOG entry for the parser change, then commit."
      );
      assert.ok(
        detached.some(
          (entry) => entry.reason === LINK_DETACH_REASONS.PRESET_MISSING
        )
      );
    });

    test("a started queue step is written in full; the final step stays linked", () => {
      const expanded = expandStepPresetReferences(authoredWorkflow()) as Json;
      steps(expanded)[1]._runtime = { stepId: "s2", startedAt: 5 };
      expanded.finalStep._runtime = { stepId: "f", startedAt: 9 };
      const collapsed = collapseLinkedSteps(expanded);
      assert.strictEqual(
        steps(collapsed)[1].prompt,
        "Add a CHANGELOG entry for the parser change, then commit."
      );
      assert.strictEqual(steps(collapsed)[1].presetLink, undefined);
      assert.deepStrictEqual(collapsed.finalStep, {
        preset: "review",
        enabled: false,
        _runtime: { stepId: "f", startedAt: 9 },
      });
    });

    test("a pending step keeps its id on the reference", () => {
      const expanded = expandStepPresetReferences(authoredWorkflow()) as Json;
      steps(expanded)[1]._runtime = { stepId: "s2" };
      assert.deepStrictEqual(steps(collapseLinkedSteps(expanded))[1], {
        preset: "changelog",
        params: { area: "parser" },
        _runtime: { stepId: "s2" },
      });
    });

    test("collapseLinkedStep turns one linked step back into its reference", () => {
      const step = steps(expandStepPresetReferences(authoredWorkflow()))[1];
      assert.deepStrictEqual(collapseLinkedStep(step), {
        preset: "changelog",
        params: { area: "parser" },
      });
    });
  });

  suite("fingerprint", () => {
    test("ignores key order, display fields, identity and the marker", () => {
      const a = {
        prompt: "x",
        model: "m",
        endCondition: { script: "s", maxRetries: 1 },
      };
      const b = {
        endCondition: { maxRetries: 1, script: "s" },
        model: "m",
        name: "n",
        enabled: false,
        color: "#000000",
        _runtime: { stepId: "s", startedAt: 1 },
        presetLink: { preset: "p", fingerprint: "f" },
        prompt: "x",
      };
      assert.strictEqual(linkFingerprint(a), linkFingerprint(b));
      assert.notStrictEqual(
        linkFingerprint(a),
        linkFingerprint({ ...a, model: "other" })
      );
      assert.match(linkFingerprint(a), /^[0-9a-f]{16}$/);
    });

    test("an inline root's own keys count only for a root", () => {
      const step = { prompt: "x", vars: { a: "1" } };
      assert.strictEqual(
        linkFingerprint(step, { root: true }),
        linkFingerprint({ prompt: "x" }, { root: true })
      );
      assert.notStrictEqual(
        linkFingerprint(step),
        linkFingerprint({ prompt: "x" })
      );
    });

    test("is the same before and after a nested definition expands", () => {
      // A raw reference inside a preset's nested definition, as a file holds it.
      const nestedPreset = {
        step: {
          type: "workflow",
          workflow: {
            stepPresets: { review },
            steps: [{ preset: "review" }],
          },
        },
      } as unknown as StepPreset;
      const authored = {
        stepPresets: { nested: nestedPreset },
        steps: [{ preset: "nested" }],
      };
      const expanded = expandStepPresetReferences(authored);
      const outer = steps(expanded)[0];
      // The nested step was expanded after the outer fingerprint was taken.
      assert.ok(isLinkedStep(outer.workflow.steps[0]));
      assert.strictEqual(linkFingerprint(outer), link(outer).fingerprint);
      assert.deepStrictEqual(collapseLinkedSteps(expanded), authored);
    });
  });

  suite("re-expand", () => {
    test("a preset edit reaches unchanged pending steps and keeps their overrides", () => {
      const expanded = expandStepPresetReferences(authoredWorkflow()) as Json;
      expanded.stepPresets.review = { step: { prompt: "Review again." } };
      const reexpanded = reexpandLinkedSteps(expanded, "review");
      const [member] = steps(reexpanded)[2].parallel;
      assert.strictEqual(member.prompt, "Review again.");
      assert.strictEqual(member.name, "Review A");
      assert.strictEqual(reexpanded.finalStep.prompt, "Review again.");
      // A nested definition with its own map is left alone.
      assert.strictEqual(
        steps(reexpanded)[3].workflow.steps[0].prompt,
        "Review the inline change."
      );
      // Other presets are untouched.
      assert.strictEqual(
        steps(reexpanded)[1].prompt,
        steps(expanded)[1].prompt
      );
    });

    test("leaves edited and started steps as they are", () => {
      const expanded = expandStepPresetReferences(authoredWorkflow()) as Json;
      const [member, other] = steps(expanded)[2].parallel;
      member.prompt = "Hand edit.";
      expanded.finalStep._runtime = { stepId: "f" };
      steps(expanded)[1]._runtime = { stepId: "s", startedAt: 1 };
      expanded.stepPresets.review = { step: { prompt: "Review again." } };
      expanded.stepPresets.changelog = {
        step: { prompt: "New {area}." },
        params: changelog.params,
      };
      const reexpanded = reexpandLinkedSteps(
        reexpandLinkedSteps(expanded, "review"),
        "changelog"
      );
      assert.strictEqual(steps(reexpanded)[2].parallel[0].prompt, "Hand edit.");
      assert.deepStrictEqual(steps(reexpanded)[2].parallel[1], other);
      assert.notStrictEqual(steps(reexpanded)[1].prompt, "New parser.");
      assert.strictEqual(reexpanded.finalStep.prompt, "Review again.");
    });

    test("a placeholder resolves once its preset exists", () => {
      const expanded = expandStepPresetReferences({
        steps: [{ preset: "later" }],
      }) as Json;
      expanded.stepPresets = { later: { step: { prompt: "Now here." } } };
      const reexpanded = reexpandLinkedSteps(expanded, "later");
      assert.strictEqual(steps(reexpanded)[0].prompt, "Now here.");
      assert.strictEqual(link(steps(reexpanded)[0]).unresolved, undefined);
    });
  });

  suite("adopt", () => {
    const linked = () =>
      steps(
        expandStepPresetReferences({
          stepPresets: { review },
          steps: [{ preset: "review", name: "Mine" }],
        })
      );

    test("keeps a link the target's identical preset gives", () => {
      const [step] = adoptLinkedSteps(linked(), { stepPresets: { review } });
      assert.ok(isLinkedStep(step));
      assert.strictEqual((step as Json).name, "Mine");
    });

    test("detaches a link the target cannot honour", () => {
      const [different] = adoptLinkedSteps(linked(), {
        stepPresets: { review: { step: { prompt: "Other." } } },
      });
      assert.ok(!isLinkedStep(different));
      assert.strictEqual((different as Json).prompt, "Review the diff.");
      const [missing] = adoptLinkedSteps(linked(), {});
      assert.ok(!isLinkedStep(missing));
    });

    test("expands a raw reference and resolves a placeholder against the target", () => {
      const placeholder = steps(
        expandStepPresetReferences({ steps: [{ preset: "review" }] })
      )[0];
      const [raw, resolved] = adoptLinkedSteps(
        [{ preset: "review" }, placeholder],
        { stepPresets: { review } }
      ) as Json[];
      assert.strictEqual(raw.prompt, "Review the diff.");
      assert.strictEqual(resolved.prompt, "Review the diff.");
      assert.ok(isLinkedStep(raw) && isLinkedStep(resolved));
    });

    test("returns plain steps unchanged", () => {
      const plain = [{ prompt: "a" }];
      assert.deepStrictEqual(adoptLinkedSteps(plain, {}), plain);
    });
  });

  suite("unlink", () => {
    test("drops resolved markers at every depth and keeps placeholders", () => {
      const expanded = expandStepPresetReferences({
        ...authoredWorkflow(),
        steps: [...authoredWorkflow().steps, { preset: "missing" }],
      });
      const unlinked = unlinkStepPresetSteps(expanded) as Json;
      const text = JSON.stringify(unlinked);
      assert.strictEqual((text.match(/presetLink/g) ?? []).length, 1);
      assert.ok(isLinkedStep(steps(unlinked)[5]));
      assert.strictEqual(
        steps(unlinked)[3].workflow.steps[0].prompt,
        "Review the inline change."
      );
    });
  });
});
