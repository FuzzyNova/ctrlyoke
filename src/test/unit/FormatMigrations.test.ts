import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import Ajv from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { PromptFileParser } from "../../core/PromptFileParser";
import { FileConfigBackend } from "../../config/FileConfigBackend";
import {
  BASELINE_SCHEMA_VERSIONS,
  MIGRATIONS,
  migrateToCurrent,
} from "../../utils/FormatMigrations";
import {
  CURRENT_SCHEMA_VERSIONS,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";

/**
 * Settings removed or renamed since the frozen fixtures were captured. They load
 * unchanged but now draw an `additionalProperties` warning in the editor.
 */
const RETIRED_SETTINGS: ReadonlyArray<readonly [section: string, key: string]> =
  [
    ["general", "includeFullDiffsInPriorContext"],
    ["execution", "injectMode"],
  ];

suite("FormatMigrations", () => {
  test("migrates preset uses at the root and in nested inline workflows", () => {
    const conditions = {
      retry: { script: "true", onPass: "retry" },
      endField: { script: "true", maxRetries: 1 },
      skip: { script: "true", onFail: "skipPrompt" },
      explicit: { script: "true", onFail: "stopWorkflow" },
      defaulted: { script: "true" },
    };
    const child = { conditions, steps: [{ prompt: "x" }] };
    const input = {
      schemaVersion: 1,
      conditions,
      steps: [
        { type: "workflow", workflow: child },
        { parallel: [{ type: "workflow", workflow: child }] },
      ],
      finalStep: {
        type: "workflow",
        workflow: { ...child, steps: [{ type: "workflow", workflow: child }] },
      },
      _runtime: { schemaVersion: 4, currentIndex: 1 },
    };
    const result = migrateToCurrent(PERSISTED_STORES.WORKFLOW_DEFINITION, input)
      .doc as typeof input;
    const kinds = (map: typeof conditions) =>
      Object.values(map).map((p) => (p as { usedAs?: string }).usedAs);
    const expected = [
      "endCondition",
      "endCondition",
      "preCondition",
      "any",
      "endCondition",
    ];
    assert.deepStrictEqual(kinds(result.conditions), expected);
    assert.deepStrictEqual(
      kinds(
        (result.steps[0] as { workflow: typeof child }).workflow.conditions
      ),
      expected
    );
    assert.deepStrictEqual(
      kinds(
        (result.steps[1] as { parallel: Array<{ workflow: typeof child }> })
          .parallel[0].workflow.conditions
      ),
      expected
    );
    assert.deepStrictEqual(
      kinds(result.finalStep.workflow.conditions),
      expected
    );
    assert.deepStrictEqual(result._runtime, input._runtime);
    assert.throws(
      () =>
        migrateToCurrent(PERSISTED_STORES.WORKFLOW_DEFINITION, {
          conditions: {
            bad: { script: "x", onPass: "retry", onFail: "skipPrompt" },
          },
        }),
      /bad.*skipPrompt.*retry/
    );
    assert.throws(
      () =>
        migrateToCurrent(PERSISTED_STORES.WORKFLOW_DEFINITION, {
          conditions: {
            mixed: { script: "x", maxRetries: 2, onFail: "skipPrompt" },
          },
        }),
      /mixed.*skipPrompt.*end-condition-only/
    );
  });

  test("keeps a preset's existing usedAs in a file without schemaVersion", () => {
    const result = migrateToCurrent(PERSISTED_STORES.WORKFLOW_DEFINITION, {
      conditions: {
        pre: { usedAs: "preCondition", script: "x", onFail: "stopWorkflow" },
      },
    }).doc as { conditions: { pre: { usedAs: string } } };
    assert.strictEqual(result.conditions.pre.usedAs, "preCondition");
  });

  test("migrates workflow and working-file fixtures", async () => {
    for (const [file, expected] of [
      ["workflow-v1.json", "any"],
      ["working-v1.json", "endCondition"],
    ]) {
      const fixture = JSON.parse(
        await fs.readFile(
          path.resolve(
            __dirname,
            "../../../src/test/fixtures/formats/workflow-migration",
            file
          ),
          "utf8"
        )
      );
      const result = migrateToCurrent(
        PERSISTED_STORES.WORKFLOW_DEFINITION,
        fixture
      ).doc as typeof fixture;
      assert.strictEqual(result.schemaVersion, 2);
      assert.strictEqual(result.conditions.gate.usedAs, expected);
      assert.deepStrictEqual(result._runtime, fixture._runtime);
    }
  });

  test("every store has a contiguous chain from its baseline to current", () => {
    for (const store of Object.values(PERSISTED_STORES)) {
      assert.strictEqual(
        CURRENT_SCHEMA_VERSIONS[store] - BASELINE_SCHEMA_VERSIONS[store],
        MIGRATIONS[store].length,
        store
      );
    }
  });

  test("each published schema's $id version matches its store's current format", async () => {
    const schemaStores = {
      "workflow-schema.json": PERSISTED_STORES.WORKFLOW_DEFINITION,
      "settings-schema.json": PERSISTED_STORES.SETTINGS,
    } as const;
    for (const [fileName, store] of Object.entries(schemaStores)) {
      const schema = JSON.parse(
        await fs.readFile(
          path.resolve(__dirname, "../../../schemas", fileName),
          "utf8"
        )
      );
      assert.match(
        schema.$id,
        new RegExp(`/schema/v${CURRENT_SCHEMA_VERSIONS[store]}/`),
        `${fileName} $id must match CURRENT_SCHEMA_VERSIONS; bump both with npm run schema:bump`
      );
    }
  });

  test("loads every current format fixture and preserves it through a write/read cycle", async () => {
    const fixtureRoot = path.resolve(
      __dirname,
      "../../../src/test/fixtures/formats"
    );
    const tempRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-format-load-")
    );
    const workflowSchema = JSON.parse(
      await fs.readFile(
        path.resolve(__dirname, "../../../schemas/workflow-schema.json"),
        "utf8"
      )
    );
    const settingsSchema = JSON.parse(
      await fs.readFile(
        path.resolve(__dirname, "../../../schemas/settings-schema.json"),
        "utf8"
      )
    );
    const settingsAjv = new Ajv({ allErrors: true });
    addFormats(settingsAjv);
    settingsAjv.addSchema(workflowSchema, workflowSchema.$id);
    const validateSettings = settingsAjv.compile(settingsSchema);
    try {
      for (const store of Object.values(PERSISTED_STORES)) {
        const version = CURRENT_SCHEMA_VERSIONS[store];
        const storeFixtureRoot = path.join(fixtureRoot, store, `v${version}`);
        const fixtureNames = await fs.readdir(storeFixtureRoot);
        assert.ok(fixtureNames.length > 0, `missing fixture for ${store}`);

        for (const fixtureName of fixtureNames) {
          const fixturePath = path.join(storeFixtureRoot, fixtureName);
          const original = JSON.parse(await fs.readFile(fixturePath, "utf8"));
          const migrated = migrateToCurrent(store, original).doc;
          assert.deepStrictEqual(migrated, original, `${store}/${fixtureName}`);

          if (
            store === PERSISTED_STORES.WORKFLOW_DEFINITION ||
            store === PERSISTED_STORES.RUN_FILE
          ) {
            await new PromptFileParser().validateAndNormalize(
              migrated,
              fixturePath
            );
          } else if (store === PERSISTED_STORES.SETTINGS) {
            const loadedSettings = new FileConfigBackend(fixturePath).getAll();
            const presentRetiredSettings = RETIRED_SETTINGS.filter(
              ([section, key]) => {
                const values = (
                  loadedSettings as Record<string, object | undefined>
                )[section];
                return Boolean(values && key in values);
              }
            );
            assert.strictEqual(
              validateSettings(loadedSettings),
              presentRetiredSettings.length === 0,
              JSON.stringify(validateSettings.errors)
            );
            for (const [, key] of presentRetiredSettings) {
              assert.ok(
                validateSettings.errors?.some(
                  (error) =>
                    error.keyword === "additionalProperties" &&
                    error.params.additionalProperty === key
                ),
                `retired setting ${key} should produce an editor schema warning`
              );
            }
            assert.deepStrictEqual(loadedSettings, migrated);
          }

          const roundTripPath = path.join(tempRoot, `${store}.json`);
          await fs.writeFile(roundTripPath, JSON.stringify(migrated));
          const loaded = JSON.parse(await fs.readFile(roundTripPath, "utf8"));
          assert.deepStrictEqual(loaded, original, `${store}/${fixtureName}`);
        }
      }
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });

  test("reads a run-file v3 fixture and recognizes the v5 run-file contract", async () => {
    const fixtureRoot = path.resolve(
      __dirname,
      "../../../src/test/fixtures/formats/run-file"
    );
    const v3 = JSON.parse(
      await fs.readFile(
        path.join(fixtureRoot, "v3/representative.json"),
        "utf8"
      )
    );
    const migrated = migrateToCurrent(PERSISTED_STORES.RUN_FILE, v3);
    assert.strictEqual(migrated.fromVersion, 3);
    assert.deepStrictEqual(migrated.doc, v3);
    assert.ok(
      migrated.applied.includes(
        "Record the named worktree directory and previous branch"
      )
    );

    const v4 = JSON.parse(
      await fs.readFile(
        path.join(fixtureRoot, "v4/representative.json"),
        "utf8"
      )
    );
    assert.strictEqual(v4._runtime.schemaVersion, 4);
    assert.strictEqual(v4._runtime.worktree.directory, "bug-fix");
    assert.strictEqual(v4._runtime.worktree.previousBranch, "feature/old");
    // A v4 root has no snapshot; the migration only recognizes the format, and
    // the snapshot is built later, beside the child resolver.
    const migratedV4 = migrateToCurrent(PERSISTED_STORES.RUN_FILE, v4);
    assert.strictEqual(migratedV4.fromVersion, 4);
    assert.deepStrictEqual(migratedV4.doc, v4);
    assert.ok(
      migratedV4.applied.includes("Allow the root run's settings snapshot")
    );

    const v5 = JSON.parse(
      await fs.readFile(
        path.join(fixtureRoot, "v5/representative.json"),
        "utf8"
      )
    );
    assert.strictEqual(
      v5._runtime.schemaVersion,
      CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUN_FILE]
    );
    assert.strictEqual(
      v5._runtime.settingsSnapshot.defaultHarness,
      "claude-cli"
    );
  });

  test("settings v1 → v2 moves the Codex sandbox mode to defaults.sandboxMode", () => {
    const migrate = (doc: unknown) =>
      migrateToCurrent(PERSISTED_STORES.SETTINGS, doc).doc;
    for (const [codexSandboxMode, expected] of [
      ["read-only", "read-only"],
      ["workspace-write", "workspace-write"],
      // "No sandbox" is now sandbox: false, so the mode keeps its default.
      ["danger-full-access", "workspace-write"],
    ] as const) {
      assert.deepStrictEqual(
        migrate({
          schemaVersion: 1,
          defaults: { model: "m" },
          permissions: {
            codexSandboxMode,
            codexApprovalPolicy: "never",
            trustedPaths: ["/a"],
          },
        }),
        {
          // v2 → v3 only moves the version stamp.
          schemaVersion: 3,
          defaults: { model: "m", sandboxMode: expected },
          permissions: { trustedPaths: ["/a"] },
        },
        codexSandboxMode
      );
    }
    // An explicit defaults.sandboxMode wins; a file without a version stays
    // without one; nothing is added when there was no Codex mode.
    assert.deepStrictEqual(
      migrate({
        defaults: { sandboxMode: "workspace-write" },
        permissions: { codexSandboxMode: "read-only" },
      }),
      { defaults: { sandboxMode: "workspace-write" }, permissions: {} }
    );
    assert.deepStrictEqual(
      migrate({ permissions: { codexApprovalPolicy: "on-request" } }),
      { permissions: {} }
    );
    assert.deepStrictEqual(migrate({ general: {} }), { general: {} });
  });
});
