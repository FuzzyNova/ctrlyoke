import * as assert from "assert";
import {
  PRESETS_PATCH_ACTIONS,
  type PresetsPatch,
  type PresetsPatchAction,
} from "../../types/PresetsPatch";
import {
  hasPresetsPatch,
  mergePatchIntoPatch,
  mergePresetsPatch,
  pickPresetsPatch,
  PresetsPatchConflictError,
  worktreePresetsPatchBetween,
} from "../../utils/PresetsPatch";

const gate = (script: string) => ({ usedAs: "any", script }) as any;
const worktree = (mode: string) => ({ mode }) as any;
const stepPreset = (prompt: string) => ({ step: { prompt } }) as any;

suite("PresetsPatch", () => {
  suite("removals", () => {
    test("a null entry removes a name the target holds and ignores one it lacks", () => {
      const existing: PresetsPatch = {
        worktreePresets: { a: worktree("isolated"), b: worktree("merge-back") },
      };
      assert.deepStrictEqual(
        mergePresetsPatch(existing, {
          worktreePresets: { a: null, gone: null },
        }),
        { worktreePresets: { b: worktree("merge-back") } }
      );
      assert.strictEqual(
        mergePresetsPatch(existing, { worktreePresets: { gone: null } }),
        undefined
      );
      assert.ok(hasPresetsPatch({ worktreePresets: { a: null } } as any));
    });

    test("removing the last entry leaves an empty map", () => {
      assert.deepStrictEqual(
        mergePresetsPatch(
          { worktreePresets: { a: worktree("isolated") } },
          { worktreePresets: { a: null } }
        ),
        { worktreePresets: {} }
      );
    });

    test("worktreePresetsPatchBetween removes names only the current map holds and adds the ones only the restored map holds", () => {
      const current = { copied: worktree("isolated"), kept: worktree("x") };
      const restored = { kept: worktree("x"), back: worktree("merge-back") };
      assert.deepStrictEqual(worktreePresetsPatchBetween(current, restored), {
        worktreePresets: { copied: null, back: worktree("merge-back") },
      });
      assert.strictEqual(
        worktreePresetsPatchBetween(restored, restored),
        undefined
      );
      assert.deepStrictEqual(worktreePresetsPatchBetween(undefined, current), {
        worktreePresets: current,
      });
    });
  });

  suite("mergePresetsPatch", () => {
    test("adds nothing for an absent, null or empty patch", () => {
      assert.strictEqual(mergePresetsPatch({}, undefined), undefined);
      assert.strictEqual(mergePresetsPatch({}, null), undefined);
      assert.strictEqual(mergePresetsPatch({}, {}), undefined);
      assert.strictEqual(mergePresetsPatch({}, { conditions: {} }), undefined);
    });

    test("adds a missing name to each kind and keeps the existing entries", () => {
      const existing: PresetsPatch = {
        conditions: { old: gate("old") },
        worktreePresets: { oldTree: worktree("isolated") },
        stepPresets: { oldStep: stepPreset("old") },
      };
      const merged = mergePresetsPatch(existing, {
        conditions: { tests: gate("npm test") },
        worktreePresets: { fresh: worktree("merge-back") },
        stepPresets: { fix: stepPreset("fix") },
      });
      assert.deepStrictEqual(merged, {
        conditions: { old: gate("old"), tests: gate("npm test") },
        worktreePresets: {
          oldTree: worktree("isolated"),
          fresh: worktree("merge-back"),
        },
        stepPresets: { oldStep: stepPreset("old"), fix: stepPreset("fix") },
      });
    });

    test("returns only the kinds it changed", () => {
      const merged = mergePresetsPatch(undefined, {
        worktreePresets: { fresh: worktree("isolated") },
      });
      assert.deepStrictEqual(Object.keys(merged!), ["worktreePresets"]);
    });

    test("skips an identical preset of each kind", () => {
      const existing: PresetsPatch = {
        conditions: { tests: gate("npm test") },
        worktreePresets: { isolated: worktree("isolated") },
        stepPresets: { fix: stepPreset("fix") },
      };
      assert.strictEqual(
        mergePresetsPatch(existing, {
          conditions: { tests: { script: "npm test", usedAs: "any" } },
          worktreePresets: { isolated: worktree("isolated") },
          stepPresets: { fix: stepPreset("fix") },
        }),
        undefined
      );
    });

    test("adds the new names beside an identical one", () => {
      const merged = mergePresetsPatch(
        { conditions: { tests: gate("npm test") } },
        { conditions: { tests: gate("npm test"), lint: gate("npm run lint") } }
      );
      assert.deepStrictEqual(Object.keys(merged!.conditions!), [
        "tests",
        "lint",
      ]);
    });

    for (const [kind, existing, different] of [
      ["conditions", gate("a"), gate("b")],
      ["worktreePresets", worktree("isolated"), worktree("merge-back")],
      ["stepPresets", stepPreset("a"), stepPreset("b")],
    ] as const) {
      test(`refuses a different ${kind} preset of the same name, naming the kind and name`, () => {
        assert.throws(
          () =>
            mergePresetsPatch(
              { [kind]: { clash: existing } },
              { [kind]: { fresh: existing, clash: different } }
            ),
          (error: unknown) =>
            error instanceof PresetsPatchConflictError &&
            error.kind === kind &&
            error.presetName === "clash"
        );
      });
    }

    test("keeps the condition conflict wording the dashboard shows", () => {
      assert.throws(
        () =>
          mergePresetsPatch(
            { conditions: { tests: gate("a") } },
            { conditions: { tests: gate("b") } }
          ),
        {
          message:
            "Cannot add the step: this workflow already has a different condition preset named 'tests'. Rename or remove it, then try again.",
        }
      );
    });

    test("accepts a condition copy that differs only by mcp visibility", () => {
      const existing = { ...gate("a"), mcp: false };
      const patch = { ...gate("a") };
      assert.strictEqual(
        mergePresetsPatch(
          { conditions: { tests: existing } },
          {
            conditions: { tests: patch },
          }
        ),
        undefined
      );
    });

    test("names the operation in the conflict, defaulting to adding the step", () => {
      const clash = (action?: PresetsPatchAction) =>
        mergePresetsPatch(
          { conditions: { tests: gate("a") } },
          { conditions: { tests: gate("b") } },
          action
        );
      assert.throws(() => clash(), /Cannot add the step: /);
      for (const action of Object.values(PRESETS_PATCH_ACTIONS)) {
        assert.throws(
          () => clash(action),
          new RegExp(`Cannot ${action}: this workflow`)
        );
      }
    });

    test("shares one name rule across the three kinds", () => {
      for (const kind of ["conditions", "worktreePresets", "stepPresets"]) {
        assert.throws(
          () => mergePresetsPatch({}, { [kind]: { "1bad": gate("x") } }),
          /Invalid .* '1bad' in the patch/
        );
        assert.doesNotThrow(() =>
          mergePresetsPatch({}, { [kind]: { "ok_name-2": gate("x") } })
        );
      }
    });

    test("words the conflict for each kind", () => {
      assert.throws(
        () =>
          mergePresetsPatch(
            { worktreePresets: { x: worktree("a") } },
            { worktreePresets: { x: worktree("b") } }
          ),
        /different worktree preset named 'x'/
      );
      assert.throws(
        () =>
          mergePresetsPatch(
            { stepPresets: { x: stepPreset("a") } },
            { stepPresets: { x: stepPreset("b") } }
          ),
        /different step preset named 'x'/
      );
    });

    test("never reads an inherited member as an existing preset", () => {
      const merged = mergePresetsPatch(
        { conditions: {} },
        { conditions: { toString: gate("x") } }
      );
      assert.deepStrictEqual(Object.keys(merged!.conditions!), ["toString"]);
    });

    test("rejects an invalid name, a non-object preset and a non-object map", () => {
      assert.throws(
        () => mergePresetsPatch({}, { conditions: { "bad name": gate("x") } }),
        /Invalid condition preset 'bad name'/
      );
      assert.throws(
        () => mergePresetsPatch({}, { worktreePresets: { ok: "nope" } }),
        /Invalid worktree preset 'ok'/
      );
      assert.throws(
        () => mergePresetsPatch({}, { stepPresets: ["nope"] }),
        /stepPresets patch must be an object/
      );
      assert.throws(
        () => mergePresetsPatch({}, "nope"),
        /presets patch must be an object/
      );
    });

    test("does not mutate its inputs or alias the patch's presets", () => {
      const existing: PresetsPatch = { conditions: { a: gate("a") } };
      const patch: PresetsPatch = { conditions: { b: gate("b") } };
      const merged = mergePresetsPatch(existing, patch)!;
      assert.deepStrictEqual(Object.keys(existing.conditions!), ["a"]);
      assert.notStrictEqual(merged.conditions!.b, patch.conditions!.b);
      assert.notStrictEqual(merged.conditions, existing.conditions);
    });

    test("a conflict in a later kind refuses the whole patch", () => {
      assert.throws(() =>
        mergePresetsPatch(
          { stepPresets: { x: stepPreset("a") } },
          {
            conditions: { fresh: gate("x") },
            stepPresets: { x: stepPreset("b") },
          }
        )
      );
    });
  });

  suite("pickPresetsPatch / hasPresetsPatch", () => {
    test("picks the three maps from a message and nothing else", () => {
      const picked = pickPresetsPatch({
        type: "x",
        index: 1,
        conditions: { a: gate("a") },
        worktreePresets: { b: worktree("isolated") },
        stepPresets: { c: stepPreset("c") },
      });
      assert.deepStrictEqual(Object.keys(picked!), [
        "conditions",
        "worktreePresets",
        "stepPresets",
      ]);
    });

    test("returns undefined when the message carries no map", () => {
      assert.strictEqual(pickPresetsPatch({ type: "x" }), undefined);
      assert.strictEqual(pickPresetsPatch(undefined), undefined);
      assert.strictEqual(pickPresetsPatch("nope"), undefined);
      assert.strictEqual(pickPresetsPatch({ conditions: null }), undefined);
    });

    test("hasPresetsPatch is true only when some map holds a preset", () => {
      assert.strictEqual(hasPresetsPatch(undefined), false);
      assert.strictEqual(hasPresetsPatch({}), false);
      assert.strictEqual(hasPresetsPatch({ conditions: {} }), false);
      assert.strictEqual(
        hasPresetsPatch({ worktreePresets: { a: worktree("isolated") } }),
        true
      );
    });
  });

  suite("mergePatchIntoPatch", () => {
    test("accumulates patches across kinds and names", () => {
      let patch = mergePatchIntoPatch(undefined, {
        conditions: { a: gate("a") },
      });
      patch = mergePatchIntoPatch(patch, { conditions: { b: gate("b") } });
      patch = mergePatchIntoPatch(patch, {
        worktreePresets: { w: worktree("isolated") },
      });
      assert.deepStrictEqual(Object.keys(patch!.conditions!), ["a", "b"]);
      assert.deepStrictEqual(Object.keys(patch!.worktreePresets!), ["w"]);
    });

    test("an identical patch changes nothing and a conflicting one throws", () => {
      const first = mergePatchIntoPatch(undefined, {
        conditions: { a: gate("a") },
      });
      assert.deepStrictEqual(
        mergePatchIntoPatch(first, { conditions: { a: gate("a") } }),
        first
      );
      assert.throws(
        () => mergePatchIntoPatch(first, { conditions: { a: gate("z") } }),
        PresetsPatchConflictError
      );
    });
  });
});
