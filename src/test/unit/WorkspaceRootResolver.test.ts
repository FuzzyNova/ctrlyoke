import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import {
  getTrustedSourceDefinitionDir,
  resolveWorkspaceRoot,
  resolveTrustedWorkspaceRoots,
  resolveRequestedExternalWorkspaceRoot,
  resolveNamedRelativePath,
  resolveReferencePath,
  resolveEffectiveAbsoluteReferences,
  mapSourceDefinitionPathToExecution,
  mapExecutionPathToSourceCheckout,
  mapExecutionPathToStateCheckout,
  type ResolverWorkspaceFolder,
} from "../../platform/WorkspaceRootResolver";

/**
 * Pure-function tests for the `.ctrlyoke` root resolver. These intentionally
 * do not touch the `vscode` module — the VS Code binding lives in
 * `VsCodeWorkspaceRoot.ts` and just gathers these inputs from live workspace
 * state.
 */
suite("WorkspaceRootResolver Tests", () => {
  // OS-appropriate absolute paths so the assertions hold on win32 and posix.
  const repoRoot = path.resolve("/repo");
  const appFolder = path.resolve("/repo/app");
  const docsFolder = path.resolve("/repo/docs");
  const workspaceFileDir = path.resolve("/repo/.vscode");

  const folders: ResolverWorkspaceFolder[] = [
    { name: "app", fsPath: appFolder },
    { name: "docs", fsPath: docsFolder },
  ];

  suite("setting (highest precedence)", () => {
    test("absolute setting is used as-is (normalized)", () => {
      const custom = path.resolve("/elsewhere/custom-root");
      assert.strictEqual(
        resolveWorkspaceRoot({
          setting: custom,
          workspaceFileDir,
          workspaceFolders: folders,
        }),
        path.normalize(custom)
      );
    });

    test("relative setting resolves against the .code-workspace dir", () => {
      assert.strictEqual(
        resolveWorkspaceRoot({
          setting: "../project",
          workspaceFileDir,
          workspaceFolders: folders,
        }),
        path.resolve(workspaceFileDir, "../project")
      );
    });

    test("relative setting falls back to the first folder when no workspace file", () => {
      assert.strictEqual(
        resolveWorkspaceRoot({
          setting: "sub/dir",
          workspaceFolders: folders,
        }),
        path.resolve(appFolder, "sub/dir")
      );
    });

    test("${workspaceFolder} expands to the first folder", () => {
      assert.strictEqual(
        resolveWorkspaceRoot({
          setting: "${workspaceFolder}",
          workspaceFolders: folders,
        }),
        path.normalize(appFolder)
      );
    });

    test("${workspaceFolder:Name} expands to the named folder", () => {
      assert.strictEqual(
        resolveWorkspaceRoot({
          setting: "${workspaceFolder:docs}",
          workspaceFolders: folders,
        }),
        path.normalize(docsFolder)
      );
    });

    test("unknown ${workspaceFolder:Name} is left untouched and treated as relative", () => {
      assert.strictEqual(
        resolveWorkspaceRoot({
          setting: "${workspaceFolder:missing}/x",
          workspaceFileDir,
          workspaceFolders: folders,
        }),
        path.resolve(workspaceFileDir, "${workspaceFolder:missing}/x")
      );
    });

    test("whitespace-only setting is treated as unset", () => {
      assert.strictEqual(
        resolveWorkspaceRoot({
          setting: "   ",
          workspaceFileDir,
          workspaceFolders: folders,
        }),
        workspaceFileDir
      );
    });
  });

  suite("auto-detect (no setting)", () => {
    test("uses the .code-workspace dir when present (saved multi-root)", () => {
      assert.strictEqual(
        resolveWorkspaceRoot({
          workspaceFileDir,
          workspaceFolders: folders,
        }),
        workspaceFileDir
      );
    });

    test("untitled multi-root (no workspaceFileDir) falls back to first folder", () => {
      assert.strictEqual(
        resolveWorkspaceRoot({
          workspaceFolders: folders,
        }),
        appFolder
      );
    });

    test("single-folder case returns that folder (today's behavior)", () => {
      assert.strictEqual(
        resolveWorkspaceRoot({
          workspaceFolders: [{ name: "solo", fsPath: repoRoot }],
        }),
        repoRoot
      );
    });

    test("no folder open has no workspace root, never the process cwd", () => {
      assert.strictEqual(resolveWorkspaceRoot({}), undefined);
    });

    test("no folder open ignores even an absolute setting", () => {
      assert.strictEqual(
        resolveWorkspaceRoot({ setting: path.resolve("/elsewhere") }),
        undefined
      );
    });

    test("a saved workspace file with no folders has no workspace root", () => {
      assert.strictEqual(
        resolveWorkspaceRoot({ workspaceFileDir, workspaceFolders: [] }),
        undefined
      );
    });
  });

  suite("resolveTrustedWorkspaceRoots", () => {
    test("includes the workspace file directory and every folder when unrelated", () => {
      // A completely ordinary multi-root layout: the .code-workspace file is
      // saved in a directory that is NOT an ancestor of either project folder
      // (VS Code does not require this). Before this helper existed, only
      // `workspaceFileDir` was trusted, so @file refs into either folder were
      // wrongly blocked as "outside the workspace."
      const unrelatedConfigDir = path.resolve("/configs");
      const frontendFolder = path.resolve("/repos/frontend");
      const backendFolder = path.resolve("/other/backend");

      const roots = resolveTrustedWorkspaceRoots({
        workspaceFileDir: unrelatedConfigDir,
        workspaceFolders: [
          { name: "frontend", fsPath: frontendFolder },
          { name: "backend", fsPath: backendFolder },
        ],
      });

      assert.deepStrictEqual(
        new Set(roots),
        new Set([unrelatedConfigDir, frontendFolder, backendFolder])
      );
    });

    test("does not trust an absolute state root outside the folders and workspace file directory", () => {
      const outsideRoot = path.resolve("/home/user");
      const input = {
        setting: outsideRoot,
        workspaceFileDir: path.resolve("/configs"),
        workspaceFolders: folders,
      };
      assert.deepStrictEqual(
        new Set(resolveTrustedWorkspaceRoots(input)),
        new Set([appFolder, docsFolder])
      );
      assert.strictEqual(
        resolveRequestedExternalWorkspaceRoot(input),
        outsideRoot
      );
      assert.strictEqual(resolveWorkspaceRoot(input), outsideRoot);
    });

    test("keeps a ../.. state root outside containment while resolving its location", () => {
      const folder = { name: "repo", fsPath: path.resolve("/repos/evil") };
      const input = { setting: "../..", workspaceFolders: [folder] };
      const resolved = path.resolve(folder.fsPath, "../..");
      assert.strictEqual(resolveWorkspaceRoot(input), resolved);
      assert.deepStrictEqual(resolveTrustedWorkspaceRoots(input), [
        folder.fsPath,
      ]);
      assert.strictEqual(
        resolveRequestedExternalWorkspaceRoot(input),
        resolved
      );
    });

    test("dedupes when the primary root is also one of the workspace folders", () => {
      const roots = resolveTrustedWorkspaceRoots({
        workspaceFolders: folders, // no workspaceFileDir → primary root = folders[0] = appFolder
      });

      assert.deepStrictEqual(new Set(roots), new Set([appFolder, docsFolder]));
      assert.strictEqual(roots.length, 2);
    });

    test("trusts nothing when no folders are open", () => {
      assert.deepStrictEqual(resolveTrustedWorkspaceRoots({}), []);
      assert.strictEqual(resolveRequestedExternalWorkspaceRoot({}), undefined);
    });
  });

  suite("resolveNamedRelativePath", () => {
    test("folder-name-prefixed ref resolves against the matching named root", () => {
      assert.strictEqual(
        resolveNamedRelativePath("docs/readme.md", appFolder, folders),
        path.resolve(docsFolder, "readme.md")
      );
    });

    test("falls back to the root's directory basename when name doesn't match", () => {
      const unnamedRoots: ResolverWorkspaceFolder[] = [
        { name: "Frontend App", fsPath: appFolder },
      ];
      assert.strictEqual(
        resolveNamedRelativePath("app/src/index.ts", repoRoot, unnamedRoots),
        path.resolve(appFolder, "src/index.ts")
      );
    });

    test("prefers an exact display name over an earlier basename match", () => {
      const collidingRoots: ResolverWorkspaceFolder[] = [
        { name: "frontend", fsPath: path.resolve("/repo1/app") },
        { name: "app", fsPath: path.resolve("/repo2/app") },
      ];
      assert.strictEqual(
        resolveNamedRelativePath(
          "app/src/index.ts",
          path.resolve("/repo1/app"),
          collidingRoots
        ),
        path.resolve("/repo2/app/src/index.ts")
      );
    });

    test("unprefixed ref resolves against the primary root", () => {
      assert.strictEqual(
        resolveNamedRelativePath("src/index.ts", appFolder, folders),
        path.resolve(appFolder, "src/index.ts")
      );
    });

    test("no named-root match falls back to the primary root (segment looks like a path, not a folder name)", () => {
      assert.strictEqual(
        resolveNamedRelativePath("lib/index.ts", appFolder, folders),
        path.resolve(appFolder, "lib/index.ts")
      );
    });

    test("absolute paths are returned as-is regardless of named roots", () => {
      const absolute = path.resolve("/elsewhere/file.ts");
      assert.strictEqual(
        resolveNamedRelativePath(absolute, appFolder, folders),
        absolute
      );
    });

    test("a leading ./ is resolved against the primary root rather than a named root", () => {
      assert.strictEqual(
        resolveNamedRelativePath("./docs/readme.md", appFolder, folders),
        path.resolve(appFolder, "docs/readme.md")
      );
    });

    test("empty named roots behaves exactly like plain path.resolve", () => {
      assert.strictEqual(
        resolveNamedRelativePath("docs/readme.md", appFolder, []),
        path.resolve(appFolder, "docs/readme.md")
      );
    });
  });

  suite("resolveReferencePath", () => {
    const workflowDir = path.resolve("/repo/workflows");

    test("single-root basename prefix resolves as a workspace subdirectory", async () => {
      const tempRoot = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-single-root-prefix-")
      );
      try {
        const rootName = path.basename(tempRoot);
        const nestedFile = path.join(tempRoot, rootName, "settings.py");
        await fs.mkdir(path.dirname(nestedFile), { recursive: true });
        await fs.writeFile(nestedFile, "DEBUG = True\n");

        assert.deepStrictEqual(
          resolveReferencePath(`${rootName}/settings.py`, {
            primaryRoot: tempRoot,
            namedRoots: [{ name: rootName, fsPath: tempRoot }],
          }),
          {
            absolutePath: nestedFile,
            base: "workspace",
          }
        );
      } finally {
        await fs.rm(tempRoot, { recursive: true, force: true });
      }
    });

    test("single-root folder-name prefix resolves against the root when no same-named subdirectory holds the file", async () => {
      const tempRoot = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-single-root-named-")
      );
      try {
        const rootName = path.basename(tempRoot);
        const rootFile = path.join(tempRoot, "src", "index.ts");
        await fs.mkdir(path.dirname(rootFile), { recursive: true });
        await fs.writeFile(rootFile, "export {};\n");

        assert.deepStrictEqual(
          resolveReferencePath(`${rootName}/src/index.ts`, {
            primaryRoot: tempRoot,
            namedRoots: [{ name: rootName, fsPath: tempRoot }],
          }),
          { absolutePath: rootFile, base: "namedRoot" }
        );
      } finally {
        await fs.rm(tempRoot, { recursive: true, force: true });
      }
    });

    test("single-root same-named subdirectory owns the prefix even when the file is only at the root", async () => {
      const tempRoot = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-single-root-subdir-owns-")
      );
      try {
        const rootName = path.basename(tempRoot);
        await fs.mkdir(path.join(tempRoot, rootName));
        await fs.writeFile(path.join(tempRoot, "settings.py"), "ROOT = 1\n");

        assert.deepStrictEqual(
          resolveReferencePath(`${rootName}/settings.py`, {
            primaryRoot: tempRoot,
            namedRoots: [{ name: rootName, fsPath: tempRoot }],
          }),
          {
            absolutePath: path.join(tempRoot, rootName, "settings.py"),
            base: "workspace",
          }
        );
      } finally {
        await fs.rm(tempRoot, { recursive: true, force: true });
      }
    });

    test("single-root folder-name prefix names the root for a missing file when no same-named subdirectory exists", async () => {
      const tempRoot = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-single-root-missing-")
      );
      try {
        const rootName = path.basename(tempRoot);
        assert.deepStrictEqual(
          resolveReferencePath(`${rootName}/does-not-exist.ts`, {
            primaryRoot: tempRoot,
            namedRoots: [{ name: rootName, fsPath: tempRoot }],
          }),
          {
            absolutePath: path.join(tempRoot, "does-not-exist.ts"),
            base: "namedRoot",
          }
        );
      } finally {
        await fs.rm(tempRoot, { recursive: true, force: true });
      }
    });

    test("multi-root folder-name prefix still resolves against the named root", async () => {
      const tempRoot = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-multi-root-prefix-")
      );
      try {
        const root1 = path.join(tempRoot, "root1");
        const root2 = path.join(tempRoot, "root2");
        const nestedFile = path.join(root2, "src", "index.ts");
        await fs.mkdir(path.dirname(nestedFile), { recursive: true });
        await fs.writeFile(nestedFile, "export {};\n");

        assert.deepStrictEqual(
          resolveReferencePath("root2/src/index.ts", {
            primaryRoot: root1,
            namedRoots: [
              { name: "root1", fsPath: root1 },
              { name: "root2", fsPath: root2 },
            ],
          }),
          {
            absolutePath: nestedFile,
            base: "namedRoot",
          }
        );
      } finally {
        await fs.rm(tempRoot, { recursive: true, force: true });
      }
    });

    test("selects each lexical base deterministically", () => {
      const cases = [
        {
          reference: path.resolve("/elsewhere/file.ts"),
          expected: path.resolve("/elsewhere/file.ts"),
          base: "absolute" as const,
        },
        {
          reference: "./src/index.ts",
          expected: path.resolve(workflowDir, "src/index.ts"),
          base: "workflow" as const,
        },
        {
          reference: "../docs/readme.md",
          expected: path.resolve(workflowDir, "../docs/readme.md"),
          base: "workflow" as const,
        },
        {
          reference: ".\\src\\index.ts",
          expected: path.resolve(workflowDir, "src/index.ts"),
          base: "workflow" as const,
        },
        {
          reference: "src/index.ts",
          expected: path.resolve(appFolder, "src/index.ts"),
          base: "workspace" as const,
        },
        {
          reference: "docs/src/index.ts",
          expected: path.resolve(docsFolder, "src/index.ts"),
          base: "namedRoot" as const,
        },
      ];

      for (const testCase of cases) {
        assert.deepStrictEqual(
          resolveReferencePath(testCase.reference, {
            primaryRoot: appFolder,
            namedRoots: folders,
            sourceDefinitionDir: workflowDir,
          }),
          { absolutePath: testCase.expected, base: testCase.base }
        );
      }
    });

    test("requires a source definition directory for workflow-relative refs", () => {
      assert.throws(
        () =>
          resolveReferencePath("./src/index.ts", {
            primaryRoot: appFolder,
            namedRoots: folders,
          }),
        /relative to the workflow file, which has no known location/i
      );
    });

    test("does not let filesystem collision order affect the selected base", async () => {
      const tempRoot = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-reference-collision-")
      );
      try {
        const workspace = path.join(tempRoot, "workspace");
        const workflow = path.join(workspace, "workflows");
        for (const order of [
          [path.join(workspace, "src"), path.join(workflow, "src")],
          [path.join(workflow, "src"), path.join(workspace, "src")],
        ]) {
          await fs.mkdir(order[0], { recursive: true });
          await fs.writeFile(path.join(order[0], "index.ts"), "collision");
          await fs.mkdir(order[1], { recursive: true });
          await fs.writeFile(path.join(order[1], "index.ts"), "collision");

          assert.deepStrictEqual(
            resolveReferencePath("src/index.ts", {
              primaryRoot: workspace,
              namedRoots: [],
              sourceDefinitionDir: workflow,
            }),
            {
              absolutePath: path.join(workspace, "src/index.ts"),
              base: "workspace",
            }
          );
          assert.deepStrictEqual(
            resolveReferencePath("./src/index.ts", {
              primaryRoot: workspace,
              namedRoots: [],
              sourceDefinitionDir: workflow,
            }),
            {
              absolutePath: path.join(workflow, "src/index.ts"),
              base: "workflow",
            }
          );
          await fs.rm(workspace, { recursive: true, force: true });
        }
      } finally {
        await fs.rm(tempRoot, { recursive: true, force: true });
      }
    });
  });

  suite("getTrustedSourceDefinitionDir", () => {
    test("ignores a source definition outside trusted roots", () => {
      const trustedRoot = path.resolve("/repo");
      assert.strictEqual(
        getTrustedSourceDefinitionDir(
          path.resolve("/outside/workflow.ctrlyoke.yaml"),
          [trustedRoot]
        ),
        undefined
      );
    });
  });

  suite("resolveEffectiveAbsoluteReferences", () => {
    test("multi-root forces absolute even when the user setting is off", () => {
      assert.strictEqual(resolveEffectiveAbsoluteReferences(false, true), true);
    });

    test("single-root falls back to the user setting (off)", () => {
      assert.strictEqual(
        resolveEffectiveAbsoluteReferences(false, false),
        false
      );
    });

    test("single-root falls back to the user setting (on)", () => {
      assert.strictEqual(resolveEffectiveAbsoluteReferences(true, false), true);
    });
  });

  suite("mapExecutionPathToStateCheckout", () => {
    const checkout = path.resolve("/worktrees/nested");
    const workspace = {
      stateRoot: path.resolve("/repo/packages/app"),
      executionRoot: path.join(checkout, "packages", "app"),
      executionCheckoutRoot: checkout,
    };

    test("maps files in and beside the workspace folder to the opened checkout", () => {
      for (const file of ["packages/app/child.yaml", "shared/child.yaml"]) {
        assert.strictEqual(
          mapExecutionPathToStateCheckout(path.join(checkout, file), workspace),
          path.resolve("/repo", file)
        );
      }
    });

    test("leaves other paths, and runs without a worktree, unchanged", () => {
      const outside = path.resolve("/elsewhere/child.yaml");
      assert.strictEqual(
        mapExecutionPathToStateCheckout(outside, workspace),
        outside
      );
      const file = path.join(workspace.stateRoot, "child.yaml");
      assert.strictEqual(
        mapExecutionPathToStateCheckout(file, {
          stateRoot: workspace.stateRoot,
          executionRoot: workspace.stateRoot,
        }),
        file
      );
    });
  });

  suite("mapExecutionPathToSourceCheckout", () => {
    const sourceCheckout = path.resolve("/repo");
    const executionCheckout = path.resolve("/repo.worktrees/run");

    test("renames a path inside the execution checkout to the source checkout's", () => {
      assert.strictEqual(
        mapExecutionPathToSourceCheckout(
          path.join(executionCheckout, "flows", "child.yaml"),
          sourceCheckout,
          executionCheckout
        ),
        path.join(sourceCheckout, "flows", "child.yaml")
      );
    });

    test("leaves a path outside the execution checkout, or with no distinct pair, unchanged", () => {
      const outside = path.resolve("/elsewhere/child.yaml");
      assert.strictEqual(
        mapExecutionPathToSourceCheckout(
          outside,
          sourceCheckout,
          executionCheckout
        ),
        outside
      );
      const inSource = path.join(sourceCheckout, "child.yaml");
      assert.strictEqual(
        mapExecutionPathToSourceCheckout(inSource, sourceCheckout, undefined),
        inSource
      );
      assert.strictEqual(
        mapExecutionPathToSourceCheckout(
          inSource,
          sourceCheckout,
          sourceCheckout
        ),
        inSource
      );
    });
  });

  suite("mapSourceDefinitionPathToExecution", () => {
    const sourceCheckout = path.resolve("/repo");
    const executionCheckout = path.resolve("/repo.worktrees/run");

    test("maps an authored path lexically, even when it is untracked", () => {
      const result = mapSourceDefinitionPathToExecution(
        path.join(sourceCheckout, "workflows", "draft.yaml"),
        sourceCheckout,
        executionCheckout
      );

      assert.deepStrictEqual(result, {
        executionPath: path.join(executionCheckout, "workflows", "draft.yaml"),
        allowWorkflowRelativeReferences: true,
      });
    });

    test("keeps no-worktree definitions byte-identical", () => {
      const sourceDefinition = path.join("/state", "workflow.yaml");
      assert.deepStrictEqual(
        mapSourceDefinitionPathToExecution(
          sourceDefinition,
          undefined,
          undefined
        ),
        {
          executionPath: sourceDefinition,
          allowWorkflowRelativeReferences: true,
        }
      );
    });

    test("rejects workflow-relative references for an outside definition", () => {
      assert.deepStrictEqual(
        mapSourceDefinitionPathToExecution(
          path.resolve("/state/workflow.yaml"),
          sourceCheckout,
          executionCheckout
        ),
        { allowWorkflowRelativeReferences: false }
      );
    });
  });
});
