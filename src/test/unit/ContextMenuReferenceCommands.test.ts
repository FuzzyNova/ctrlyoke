import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { afterEach, setup, suite, teardown, test } from "mocha";
import {
  ContextMenuPromptEditorInsertSink,
  ContextMenuReferenceCommands,
  extractCommitHashFromEditorUri,
} from "../../completions/ContextMenuReferenceCommands";
import {
  buildDirectoryReference,
  buildFileReference,
  buildGitReference,
  buildSelectionReference,
  buildSymbolReference,
} from "../../utils/ContextReferenceBuilder";
import type { PromptEditorInsertRequest } from "../../types/WebviewMessageTypes";
import { ConfigurationUtils } from "../../utils/ConfigurationUtils";
import {
  EXTERNAL_FILE_TRUST_SCOPES,
  PANEL_CLIENT_ID,
  VSCODE_COMMANDS,
  VSCODE_URI_SCHEMES,
} from "../../types/DashboardConstants";
import { configService } from "../../config/CtrlYokeConfigService";
import { FileConfigBackend } from "../../config/FileConfigBackend";
import {
  ExternalRootsTrustStore,
  externalRootsTrustStore,
} from "../../config/ExternalRootsTrustStore";
import {
  WorkspaceSettingsTrustStore,
  workspaceSettingsTrustStore,
} from "../../config/WorkspaceSettingsTrustStore";
import type { PanelWorkflowFolders } from "../../completions/ContextMenuReferenceCommands";
import type { QueueState } from "../../types/CtrlYokeTypes";
import {
  createPanelWorkflowFolders,
  type PanelWorkflowOrchestrator,
} from "../../ui/PanelWorkflowFolders";
import { ContextExpander } from "../../utils/ContextExpander";
import { useFakeUserHome } from "../helpers/fakeUserHome";
import { symlinkOrSkip } from "../helpers/symlinks";
import type {
  ChoiceRequest,
  UserInteractionPort,
} from "../../ui/UserInteractionPort";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { snapshotProperty } from "../helpers/propertySnapshot";

class RecordingPromptEditorInsertSink implements ContextMenuPromptEditorInsertSink {
  readonly requests: PromptEditorInsertRequest[] = [];

  async enqueuePromptEditorInsert(
    request: PromptEditorInsertRequest
  ): Promise<void> {
    this.requests.push(request);
  }
}

class MockWorkspaceFolder implements vscode.WorkspaceFolder {
  constructor(
    readonly uri: vscode.Uri,
    readonly name: string,
    readonly index: number
  ) {}

  toResource(relativePath: string): vscode.Uri {
    return vscode.Uri.joinPath(this.uri, relativePath);
  }
}

class MockOutputEditor implements Pick<
  vscode.TextEditor,
  "document" | "selection"
> {
  constructor(
    readonly document: vscode.TextDocument,
    public selection: vscode.Selection
  ) {}
}

class FakeInteractionPort implements UserInteractionPort {
  constructor(private readonly choice: string | undefined) {}

  canPrompt(): boolean {
    return true;
  }

  async requestBatchApproval(): Promise<undefined> {
    return undefined;
  }

  /** Picks the scope, then the nearest folder the dialog offers. */
  async requestChoice(request: ChoiceRequest): Promise<string | undefined> {
    const isScopeQuestion = request.choices.some(
      (option) => option.value === EXTERNAL_FILE_TRUST_SCOPES.USER
    );
    return isScopeQuestion || this.choice === undefined
      ? this.choice
      : request.choices[0].value;
  }
}

suite("ContextMenuReferenceCommands", () => {
  const workspaceRoots: string[] = [];
  const restoreActiveEditor = snapshotProperty(
    vscode.window,
    "activeTextEditor"
  );

  afterEach(async () => {
    restoreActiveEditor();
    for (const workspaceRoot of workspaceRoots.splice(0)) {
      removeTempDir(workspaceRoot);
    }
  });

  function trackedTempDir(prefix: string): string {
    const dir = makeTempDir(prefix);
    workspaceRoots.push(dir);
    return dir;
  }

  async function createOutputEditor(): Promise<MockOutputEditor> {
    const document = await vscode.workspace.openTextDocument({
      language: "log",
      content: "first output\nsecond output\nthird output",
    });
    return new MockOutputEditor(
      document,
      new vscode.Selection(
        new vscode.Position(0, 0),
        new vscode.Position(1, 13)
      )
    );
  }

  function createCommands(
    sink: RecordingPromptEditorInsertSink,
    workspaceRoot: string,
    workspaceRelativeReferencePathResolver?: (uri: vscode.Uri) => string | null,
    trustChoice: string | null = EXTERNAL_FILE_TRUST_SCOPES.USER,
    prepareTrustPrompt?: () => Promise<UserInteractionPort>,
    workspaceCommitChecker?: (
      workspaceRoot: string,
      commitHash: string
    ) => Promise<boolean>
  ): ContextMenuReferenceCommands {
    return new ContextMenuReferenceCommands(
      sink,
      () => workspaceRoot,
      workspaceRelativeReferencePathResolver,
      prepareTrustPrompt ??
        (async () => new FakeInteractionPort(trustChoice ?? undefined)),
      workspaceCommitChecker
    );
  }

  function setActiveEditor(editor: MockOutputEditor): void {
    Object.defineProperty(vscode.window, "activeTextEditor", {
      configurable: true,
      value: editor,
    });
  }

  function createTestWorkspace(): string {
    const workspaceRoot = trackedTempDir("ctrlyoke-context-menu-workspace-");
    return workspaceRoot;
  }

  test("offers trust and inserts absolute references for external targets", async () => {
    const workspaceRoot = createTestWorkspace();
    const externalRoot = trackedTempDir("ctrlyoke-context-menu-external-");
    const externalFilePath = path.join(externalRoot, "external.ts");
    const externalDirectoryPath = path.join(externalRoot, "nested");
    await fs.promises.writeFile(
      externalFilePath,
      "function externalSymbol() {}\n"
    );
    await fs.promises.mkdir(externalDirectoryPath);

    const originalShowWarningMessage = vscode.window.showWarningMessage;
    const originalShouldOfferTrust =
      ConfigurationUtils.shouldOfferTrustForUntrustedFileLinks;
    const originalGetApprovedRoots = ConfigurationUtils.getAgentExternalRoots;
    const originalAddUserRoot =
      ConfigurationUtils.addUserAllowedExternalFileRoot;
    const originalExecuteCommand = vscode.commands.executeCommand;
    const warningMessages: string[] = [];
    const trustedParentFolders: string[] = [];

    Object.defineProperty(vscode.window, "showWarningMessage", {
      configurable: true,
      value: ((message: string) => {
        warningMessages.push(message);
        return Promise.resolve("Trust Parent Folder");
      }) as unknown as typeof originalShowWarningMessage,
    });
    ConfigurationUtils.shouldOfferTrustForUntrustedFileLinks = () => true;
    ConfigurationUtils.getAgentExternalRoots = () => [];
    ConfigurationUtils.addUserAllowedExternalFileRoot = async (root) => {
      trustedParentFolders.push(root);
    };

    const symbol = new vscode.DocumentSymbol(
      "externalSymbol",
      "",
      vscode.SymbolKind.Function,
      new vscode.Range(new vscode.Position(0, 0), new vscode.Position(0, 30)),
      new vscode.Range(new vscode.Position(0, 9), new vscode.Position(0, 23))
    );
    Object.defineProperty(vscode.commands, "executeCommand", {
      configurable: true,
      value: ((command: string) =>
        command === "vscode.executeDocumentSymbolProvider"
          ? Promise.resolve([symbol])
          : originalExecuteCommand(command)) as typeof originalExecuteCommand,
    });

    try {
      const externalDocument = await vscode.workspace.openTextDocument(
        vscode.Uri.file(externalFilePath)
      );
      setActiveEditor(
        new MockOutputEditor(
          externalDocument,
          new vscode.Selection(
            new vscode.Position(0, 0),
            new vscode.Position(0, 10)
          )
        )
      );

      const sink = new RecordingPromptEditorInsertSink();
      const commands = createCommands(sink, workspaceRoot);
      await commands.addFileToPromptEditor(vscode.Uri.file(externalFilePath));
      await commands.addDirectoryToPromptEditor(
        vscode.Uri.file(externalDirectoryPath)
      );
      await commands.addSelectionToPromptEditor(
        vscode.Uri.file(externalFilePath)
      );
      await commands.addSymbolToPromptEditor(
        vscode.Uri.file(externalFilePath),
        1
      );

      const normalizedFilePath = vscode.Uri.file(
        externalFilePath
      ).fsPath.replace(/\\/g, "/");
      const normalizedDirectoryPath = `${vscode.Uri.file(
        externalDirectoryPath
      ).fsPath.replace(/\\/g, "/")}/`;
      assert.deepStrictEqual(
        sink.requests.map((request) => request.references[0]),
        [
          buildFileReference(normalizedFilePath),
          buildDirectoryReference(normalizedDirectoryPath),
          buildSelectionReference(normalizedFilePath, 1, 1),
          buildSymbolReference(
            normalizedFilePath,
            "externalSymbol",
            1,
            1,
            "function"
          ),
        ]
      );
      // Folders are trusted by real path, and a folder offers itself first.
      const realRoot = await fs.promises.realpath(externalRoot);
      assert.deepStrictEqual(trustedParentFolders, [
        realRoot,
        path.join(realRoot, "nested"),
        realRoot,
        realRoot,
      ]);
    } finally {
      Object.defineProperty(vscode.window, "showWarningMessage", {
        configurable: true,
        value: originalShowWarningMessage,
      });
      ConfigurationUtils.shouldOfferTrustForUntrustedFileLinks =
        originalShouldOfferTrust;
      ConfigurationUtils.getAgentExternalRoots = originalGetApprovedRoots;
      ConfigurationUtils.addUserAllowedExternalFileRoot = originalAddUserRoot;
      Object.defineProperty(vscode.commands, "executeCommand", {
        configurable: true,
        value: originalExecuteCommand,
      });
    }
  });

  test("inserts an already-trusted external target without prompting", async () => {
    const workspaceRoot = createTestWorkspace();
    const externalRoot = trackedTempDir("ctrlyoke-context-menu-trusted-");
    const externalFilePath = path.join(externalRoot, "trusted.ts");
    const sink = new RecordingPromptEditorInsertSink();
    const originalShowWarningMessage = vscode.window.showWarningMessage;
    const originalGetApprovedRoots = ConfigurationUtils.getAgentExternalRoots;
    const warningMessages: string[] = [];

    Object.defineProperty(vscode.window, "showWarningMessage", {
      configurable: true,
      value: ((message: string) => {
        warningMessages.push(message);
        return Promise.resolve(undefined);
      }) as unknown as typeof originalShowWarningMessage,
    });

    test("waits for the panel-ready boundary before asking for trust", async () => {
      const workspaceRoot = createTestWorkspace();
      const externalRoot = trackedTempDir("ctrlyoke-context-menu-ready-");
      const externalFilePath = path.join(externalRoot, "ready.ts");
      const sink = new RecordingPromptEditorInsertSink();
      const stages: string[] = [];
      const originalShouldOffer =
        ConfigurationUtils.shouldOfferTrustForUntrustedFileLinks;
      const originalGetApproved = ConfigurationUtils.getAgentExternalRoots;
      const originalAddUser = ConfigurationUtils.addUserAllowedExternalFileRoot;

      ConfigurationUtils.shouldOfferTrustForUntrustedFileLinks = () => true;
      ConfigurationUtils.getAgentExternalRoots = () => [];
      ConfigurationUtils.addUserAllowedExternalFileRoot = async () => {};

      try {
        await createCommands(
          sink,
          workspaceRoot,
          undefined,
          EXTERNAL_FILE_TRUST_SCOPES.USER,
          async () => {
            stages.push("open-panel");
            await Promise.resolve();
            stages.push("ready");
            return new FakeInteractionPort(EXTERNAL_FILE_TRUST_SCOPES.USER);
          }
        ).addFileToPromptEditor(vscode.Uri.file(externalFilePath));

        assert.deepStrictEqual(stages, ["open-panel", "ready"]);
        assert.strictEqual(sink.requests.length, 1);
      } finally {
        ConfigurationUtils.shouldOfferTrustForUntrustedFileLinks =
          originalShouldOffer;
        ConfigurationUtils.getAgentExternalRoots = originalGetApproved;
        ConfigurationUtils.addUserAllowedExternalFileRoot = originalAddUser;
      }
    });
    ConfigurationUtils.getAgentExternalRoots = () => [externalRoot];

    try {
      await createCommands(sink, workspaceRoot).addFileToPromptEditor(
        vscode.Uri.file(externalFilePath)
      );

      assert.deepStrictEqual(sink.requests[0].references, [
        buildFileReference(
          vscode.Uri.file(externalFilePath).fsPath.replace(/\\/g, "/")
        ),
      ]);
    } finally {
      Object.defineProperty(vscode.window, "showWarningMessage", {
        configurable: true,
        value: originalShowWarningMessage,
      });
      ConfigurationUtils.getAgentExternalRoots = originalGetApprovedRoots;
    }
  });

  test("does not insert an external reference when trust is declined", async () => {
    const workspaceRoot = createTestWorkspace();
    const externalRoot = trackedTempDir("ctrlyoke-context-menu-declined-");
    const originalShowWarningMessage = vscode.window.showWarningMessage;
    const originalShouldOfferTrust =
      ConfigurationUtils.shouldOfferTrustForUntrustedFileLinks;
    const originalGetApprovedRoots = ConfigurationUtils.getAgentExternalRoots;
    const warningMessages: string[] = [];

    Object.defineProperty(vscode.window, "showWarningMessage", {
      configurable: true,
      value: ((message: string) => {
        warningMessages.push(message);
        return Promise.resolve(undefined);
      }) as unknown as typeof originalShowWarningMessage,
    });
    ConfigurationUtils.shouldOfferTrustForUntrustedFileLinks = () => true;
    ConfigurationUtils.getAgentExternalRoots = () => [];

    try {
      const sink = new RecordingPromptEditorInsertSink();
      await createCommands(
        sink,
        workspaceRoot,
        undefined,
        null
      ).addDirectoryToPromptEditor(
        vscode.Uri.file(path.join(externalRoot, "declined"))
      );

      assert.strictEqual(sink.requests.length, 0);
    } finally {
      Object.defineProperty(vscode.window, "showWarningMessage", {
        configurable: true,
        value: originalShowWarningMessage,
      });
      ConfigurationUtils.shouldOfferTrustForUntrustedFileLinks =
        originalShouldOfferTrust;
      ConfigurationUtils.getAgentExternalRoots = originalGetApprovedRoots;
    }
  });

  test("keeps workspace targets as relative references", async () => {
    const workspaceRoot = createTestWorkspace();
    const workspaceFileUri = vscode.Uri.file(
      path.join(workspaceRoot, "context-menu-regression.ts")
    );
    const sink = new RecordingPromptEditorInsertSink();

    await createCommands(
      sink,
      workspaceRoot,
      () => "context-menu-regression.ts"
    ).addFileToPromptEditor(workspaceFileUri);

    assert.deepStrictEqual(sink.requests[0].references, [
      "@context-menu-regression.ts",
    ]);
  });

  test("includes the workspace folder name for targets in a multi-root workspace", async () => {
    const restoreWorkspaceFolders = snapshotProperty(
      vscode.workspace,
      "workspaceFolders"
    );
    const originalGetWorkspaceFolder = vscode.workspace.getWorkspaceFolder;
    const originalAsRelativePath = vscode.workspace.asRelativePath;
    const firstRoot = vscode.Uri.file("/workspace/frontend");
    const secondRoot = vscode.Uri.file("/workspace/backend");
    const folders: vscode.WorkspaceFolder[] = [
      new MockWorkspaceFolder(firstRoot, "frontend", 0),
      new MockWorkspaceFolder(secondRoot, "backend", 1),
    ];
    let includeWorkspaceFolder: boolean | undefined;
    Object.defineProperty(vscode.workspace, "workspaceFolders", {
      configurable: true,
      value: folders,
    });
    Object.defineProperty(vscode.workspace, "getWorkspaceFolder", {
      configurable: true,
      value: (uri: vscode.Uri) =>
        uri.fsPath.startsWith(secondRoot.fsPath) ? folders[1] : undefined,
    });
    Object.defineProperty(vscode.workspace, "asRelativePath", {
      configurable: true,
      value: (_uri: vscode.Uri, includeFolder?: boolean) => {
        includeWorkspaceFolder = includeFolder;
        return includeFolder ? "backend/src/app.ts" : "src/app.ts";
      },
    });

    try {
      const sink = new RecordingPromptEditorInsertSink();
      await createCommands(sink, secondRoot.fsPath).addFileToPromptEditor(
        vscode.Uri.file("/workspace/backend/src/app.ts")
      );

      assert.strictEqual(includeWorkspaceFolder, true);
      assert.deepStrictEqual(sink.requests[0].references, [
        "@backend/src/app.ts",
      ]);
    } finally {
      restoreWorkspaceFolders();
      Object.defineProperty(vscode.workspace, "getWorkspaceFolder", {
        configurable: true,
        value: originalGetWorkspaceFolder,
      });
      Object.defineProperty(vscode.workspace, "asRelativePath", {
        configurable: true,
        value: originalAsRelativePath,
      });
    }
  });

  test("keeps workspace-relative references unprefixed in a single-root workspace", async () => {
    const restoreWorkspaceFolders = snapshotProperty(
      vscode.workspace,
      "workspaceFolders"
    );
    const originalGetWorkspaceFolder = vscode.workspace.getWorkspaceFolder;
    const originalAsRelativePath = vscode.workspace.asRelativePath;
    const root = vscode.Uri.file("/workspace/project");
    const folder = new MockWorkspaceFolder(root, "project", 0);
    let includeWorkspaceFolder: boolean | undefined;
    Object.defineProperty(vscode.workspace, "workspaceFolders", {
      configurable: true,
      value: [folder],
    });
    Object.defineProperty(vscode.workspace, "getWorkspaceFolder", {
      configurable: true,
      value: () => folder,
    });
    Object.defineProperty(vscode.workspace, "asRelativePath", {
      configurable: true,
      value: (_uri: vscode.Uri, includeFolder?: boolean) => {
        includeWorkspaceFolder = includeFolder;
        return includeFolder ? "project/src/app.ts" : "src/app.ts";
      },
    });

    try {
      const sink = new RecordingPromptEditorInsertSink();
      await createCommands(sink, root.fsPath).addFileToPromptEditor(
        vscode.Uri.file("/workspace/project/src/app.ts")
      );

      assert.strictEqual(includeWorkspaceFolder, false);
      assert.deepStrictEqual(sink.requests[0].references, ["@src/app.ts"]);
    } finally {
      restoreWorkspaceFolders();
      Object.defineProperty(vscode.workspace, "getWorkspaceFolder", {
        configurable: true,
        value: originalGetWorkspaceFolder,
      });
      Object.defineProperty(vscode.workspace, "asRelativePath", {
        configurable: true,
        value: originalAsRelativePath,
      });
    }
  });

  test("captures the active output selection with a 1-based line range", async () => {
    const workspaceRoot = trackedTempDir("ctrlyoke-context-menu-");
    const editor = await createOutputEditor();
    setActiveEditor(editor);
    const sink = new RecordingPromptEditorInsertSink();

    await createCommands(sink, workspaceRoot).addOutputSelectionToPromptEditor(
      editor.document.uri
    );

    assert.strictEqual(sink.requests.length, 1);
    assert.match(
      sink.requests[0].references[0],
      /^@\.ctrlyoke\/attachments\/output-/
    );
    const referencePath = sink.requests[0].references[0].slice(1);
    assert.strictEqual(
      await fs.promises.readFile(
        path.join(workspaceRoot, referencePath),
        "utf8"
      ),
      "first output\nsecond output"
    );
    assert.match(referencePath, /-1-2-[0-9a-f]{12}\.log$/);
  });

  test("does not include the next line in a whole-line output selection", async () => {
    const workspaceRoot = trackedTempDir("ctrlyoke-context-menu-");
    const editor = await createOutputEditor();
    editor.selection = new vscode.Selection(
      new vscode.Position(0, 0),
      new vscode.Position(1, 0)
    );
    setActiveEditor(editor);
    const sink = new RecordingPromptEditorInsertSink();

    await createCommands(sink, workspaceRoot).addOutputSelectionToPromptEditor(
      editor.document.uri
    );

    const reference = sink.requests[0].references[0];
    assert.match(reference, /-1-1-[0-9a-f]{12}\.log$/);
    const referencePath = reference.slice(1);
    assert.strictEqual(
      await fs.promises.readFile(
        path.join(workspaceRoot, referencePath),
        "utf8"
      ),
      "first output\n"
    );
  });

  test("inserts a whole-line file selection with an inclusive end", async () => {
    const workspaceRoot = createTestWorkspace();
    const filePath = path.join(workspaceRoot, "app.ts");
    await fs.promises.writeFile(filePath, "first\nsecond\nthird", "utf8");
    const document = await vscode.workspace.openTextDocument(
      vscode.Uri.file(filePath)
    );
    const editor = new MockOutputEditor(
      document,
      new vscode.Selection(new vscode.Position(0, 0), new vscode.Position(1, 0))
    );
    setActiveEditor(editor);
    const sink = new RecordingPromptEditorInsertSink();
    const commands = createCommands(sink, workspaceRoot, () => "src/app.ts");

    await commands.addSelectionToPromptEditor(document.uri);

    assert.deepStrictEqual(sink.requests[0].references, [
      "#selection:src/app.ts:1-1",
    ]);
  });

  test("captures the whole active output channel from the toolbar invocation", async () => {
    const workspaceRoot = trackedTempDir("ctrlyoke-context-menu-");
    const editor = await createOutputEditor();
    editor.selection = new vscode.Selection(
      editor.document.positionAt(0),
      editor.document.positionAt(0)
    );
    setActiveEditor(editor);
    const sink = new RecordingPromptEditorInsertSink();

    await createCommands(sink, workspaceRoot).addOutputChannelToPromptEditor();

    assert.strictEqual(sink.requests.length, 1);
    const referencePath = sink.requests[0].references[0].slice(1);
    assert.strictEqual(
      await fs.promises.readFile(
        path.join(workspaceRoot, referencePath),
        "utf8"
      ),
      "first output\nsecond output\nthird output"
    );
    assert.match(referencePath, /-full-[0-9a-f]{12}\.log$/);
  });

  test("builds a single, non-double-quoted reference when the channel name has a space", async () => {
    // Real output channels commonly have spaces in their display name (e.g.
    // "Extension Host", "GitHub Copilot Chat"), which getOutputChannelSlug
    // carries into the attachment filename. writeOutputCaptureAttachment
    // already returns a quoted reference value, so re-quoting it would
    // produce a malformed "@""..."" token instead of a single "@"..."".
    const workspaceRoot = trackedTempDir("ctrlyoke-context-menu-");
    const editor = await createOutputEditor();
    editor.selection = new vscode.Selection(
      editor.document.positionAt(0),
      editor.document.positionAt(0)
    );
    setActiveEditor(editor);
    const sink = new RecordingPromptEditorInsertSink();

    const originalAsRelativePath = vscode.workspace.asRelativePath;
    Object.defineProperty(vscode.workspace, "asRelativePath", {
      configurable: true,
      value: () => "My Channel Name",
    });
    try {
      await createCommands(
        sink,
        workspaceRoot
      ).addOutputChannelToPromptEditor();
    } finally {
      Object.defineProperty(vscode.workspace, "asRelativePath", {
        configurable: true,
        value: originalAsRelativePath,
      });
    }

    assert.strictEqual(sink.requests.length, 1);
    const reference = sink.requests[0].references[0];
    assert.ok(
      !reference.includes('""'),
      `reference must not be double-quoted: ${reference}`
    );
    assert.match(reference, /^@"[^"]+"$/);
    const referencePath = reference.slice(2, -1);
    assert.strictEqual(
      await fs.promises.readFile(
        path.join(workspaceRoot, referencePath),
        "utf8"
      ),
      "first output\nsecond output\nthird output"
    );
  });

  test("does not capture when the passed editor URI is not active", async () => {
    const workspaceRoot = trackedTempDir("ctrlyoke-context-menu-");
    const editor = await createOutputEditor();
    setActiveEditor(editor);
    const sink = new RecordingPromptEditorInsertSink();

    await createCommands(sink, workspaceRoot).addOutputChannelToPromptEditor(
      vscode.Uri.parse("output://different-channel")
    );

    assert.strictEqual(sink.requests.length, 0);
  });

  suite("commit in an editor", () => {
    const COMMIT = "0123456789abcdef0123456789abcdef01234567";
    const PARENT = "fedcba9876543210fedcba9876543210fedcba98";
    const repoRoot = path.join(os.tmpdir(), "ctrlyoke repo");

    /** The `git:` URI vscode.git builds for a file at a ref (`toGitUri`). */
    function gitUri(ref: string): vscode.Uri {
      const file = vscode.Uri.file(path.join(repoRoot, "src", "a.ts"));
      return file.with({
        scheme: VSCODE_URI_SCHEMES.GIT,
        query: JSON.stringify({ path: file.fsPath, ref }),
      });
    }

    /** The source URI of the Timeline's "Open Commit" multi-file diff. */
    function timelineCommitUri(commit: string): vscode.Uri {
      return vscode.Uri.from({
        scheme: VSCODE_URI_SCHEMES.SCM_HISTORY_ITEM,
        path: `${repoRoot}/${PARENT}..${commit}`,
      });
    }

    /** The source URI of the SCM Graph's commit multi-file diff. */
    function graphCommitUri(commit: string): vscode.Uri {
      return vscode.Uri.from({
        scheme: VSCODE_URI_SCHEMES.SCM_HISTORY_ITEM,
        path: repoRoot,
        query: JSON.stringify({
          repositoryId: "scm0",
          historyItemId: commit,
          historyItemParentId: PARENT,
          historyItemDisplayId: commit.slice(0, 7),
        }),
      });
    }

    const commitUris = (commit: string) => [
      gitUri(commit),
      timelineCommitUri(commit),
      graphCommitUri(commit),
    ];
    const nonCommitUris = [
      gitUri("HEAD"),
      gitUri("~"),
      gitUri(""),
      gitUri(`${COMMIT}^`),
      vscode.Uri.file(path.join(repoRoot, "src", "a.ts")),
      vscode.Uri.from({
        scheme: VSCODE_URI_SCHEMES.GIT,
        path: "/a",
        query: "not json",
      }),
    ];

    function editorCommitWhenClauses(): string[] {
      const manifest = JSON.parse(
        fs.readFileSync(
          path.resolve(__dirname, "../../../package.json"),
          "utf8"
        )
      ) as {
        contributes: {
          menus: Record<string, { command?: string; when?: string }[]>;
        };
      };
      return Object.values(manifest.contributes.menus)
        .flat()
        .filter(
          (entry) =>
            entry.command ===
              VSCODE_COMMANDS.ADD_EDITOR_COMMIT_TO_PROMPT_EDITOR &&
            entry.when !== "false"
        )
        .map((entry) => entry.when ?? "");
    }

    test("resolves the commit from every editor shape that shows one", () => {
      for (const uri of commitUris(COMMIT.toUpperCase())) {
        assert.strictEqual(
          extractCommitHashFromEditorUri(uri),
          COMMIT,
          uri.toString()
        );
      }
    });

    test("rejects symbolic refs and non-git editors", () => {
      for (const uri of nonCommitUris) {
        assert.strictEqual(
          extractCommitHashFromEditorUri(uri),
          undefined,
          uri.toString()
        );
      }
    });

    test("the menu when clauses show exactly where a commit resolves", () => {
      const clauses = editorCommitWhenClauses();
      assert.ok(clauses.length >= 2, "expected title bar and tab menu entries");
      for (const clause of clauses) {
        const match = /^resource =~ \/(.+)\/$/.exec(clause);
        assert.ok(match, `unexpected when clause: ${clause}`);
        const pattern = new RegExp(match[1]);
        for (const uri of commitUris(COMMIT)) {
          assert.ok(pattern.test(uri.toString()), uri.toString());
        }
        for (const uri of nonCommitUris) {
          assert.ok(!pattern.test(uri.toString()), uri.toString());
        }
      }
    });

    test("inserts the commit reference for the menu's editor resource", async () => {
      const sink = new RecordingPromptEditorInsertSink();
      const workspaceRoot = createTestWorkspace();
      const checkedCommits: string[] = [];

      await createCommands(
        sink,
        workspaceRoot,
        undefined,
        undefined,
        undefined,
        async (checkedRoot, commitHash) => {
          assert.strictEqual(checkedRoot, workspaceRoot);
          checkedCommits.push(commitHash);
          return true;
        }
      ).addEditorCommitToPromptEditor(gitUri(COMMIT));

      assert.deepStrictEqual(checkedCommits, [COMMIT]);
      assert.deepStrictEqual(
        sink.requests.map((request) => request.references),
        [[buildGitReference(COMMIT)]]
      );
    });

    test("warns and inserts nothing for a commit outside the workspace repo", async () => {
      const sink = new RecordingPromptEditorInsertSink();
      const warnings: string[] = [];
      const originalShowWarningMessage = vscode.window.showWarningMessage;
      Object.defineProperty(vscode.window, "showWarningMessage", {
        configurable: true,
        value: ((message: string) => {
          warnings.push(message);
          return Promise.resolve(undefined);
        }) as unknown as typeof originalShowWarningMessage,
      });

      try {
        await createCommands(
          sink,
          createTestWorkspace(),
          undefined,
          undefined,
          undefined,
          async () => false
        ).addEditorCommitToPromptEditor(gitUri(COMMIT));
      } finally {
        Object.defineProperty(vscode.window, "showWarningMessage", {
          configurable: true,
          value: originalShowWarningMessage,
        });
      }

      assert.deepStrictEqual(warnings, [
        `ctrlyoke: Commit ${COMMIT.slice(0, 7)} is not in this workspace's repository, so a ~ reference can't attach it.`,
      ]);
      assert.strictEqual(sink.requests.length, 0);
    });

    test("inserts nothing for an editor without a commit", async () => {
      const sink = new RecordingPromptEditorInsertSink();

      await createCommands(
        sink,
        createTestWorkspace()
      ).addEditorCommitToPromptEditor(gitUri("~"));

      assert.strictEqual(sink.requests.length, 0);
    });
  });
});

const BY_DEFAULT = "Give agents this folder by default";
const BY_WORKSPACE_DEFAULT =
  "Give agents this folder by default (in this workspace)";
const TO_WORKFLOW = "Give this workflow the folder";
const TRUST_FOR_ME = "Trust folder for me";
const TRUST_FOR_WORKSPACE = "Trust folder for this workspace";

/** Answer a question by label, or `undefined` to dismiss it. */
type Answer = (request: ChoiceRequest) => string | undefined;

const pick =
  (label: string): Answer =>
  (request) => {
    const choice = request.choices.find((option) => option.label === label);
    assert.ok(choice, `"${label}" was not offered`);
    return choice.value;
  };
const nearestFolder: Answer = (request) => request.choices[0].value;
const dismiss: Answer = () => undefined;

class ScriptedPort implements UserInteractionPort {
  readonly requests: ChoiceRequest[] = [];
  private answers: Answer[] = [];

  script(...answers: Answer[]): void {
    this.answers = answers;
  }

  canPrompt(): boolean {
    return true;
  }

  async requestBatchApproval(): Promise<undefined> {
    assert.fail("no approval prompt expected");
  }

  async requestChoice(request: ChoiceRequest): Promise<string | undefined> {
    this.requests.push(request);
    return (this.answers.shift() ?? dismiss)(request);
  }

  labels(question = 0): string[] {
    return this.requests[question].choices.map((choice) => choice.label);
  }
}

suite("ContextMenuReferenceCommands agent folders", () => {
  let base: string;
  let workspaceRoot: string;
  let trusted: string;
  let outside: string;
  let outsideFile: string;
  let sourcePath: string;
  let restoreHome: () => void;
  let userSettingsPath: string;
  let workspaceSettingsPath: string;
  let port: ScriptedPort;
  let sink: RecordingPromptEditorInsertSink;
  /** The panel workflow's own list, and whether it has an authored file. */
  let declared: string[] | null | undefined;
  let hasSource: boolean;
  let writes: string[][];
  let approvals: number;
  let originalUserBackend: unknown;
  let originalWorkspaceBackend: unknown;
  let originalStorePath: unknown;

  const panel: PanelWorkflowFolders = {
    getAgentRoots: () =>
      ConfigurationUtils.getAgentExternalRoots(
        ExternalRootsTrustStore.canonicalizeRoot(workspaceRoot),
        {
          identity: hasSource ? workflowIdentity() : undefined,
          declaredRoots: declared,
        }
      ),
    getDeclaredRoots: () => declared,
    getGrantSourcePath: () => (hasSource ? sourcePath : undefined),
    canGrantToWorkflow: () => hasSource,
    setDeclaredRoots: async (roots) => {
      writes.push(roots);
      declared = roots;
    },
    onFolderApproved: () => {
      approvals++;
    },
  };

  function workflowIdentity(): string {
    return ExternalRootsTrustStore.canonicalizeWorkflowIdentity(
      workspaceRoot,
      sourcePath
    );
  }

  setup(() => {
    base = fs.realpathSync(makeTempDir("ctrlyoke-agent-folders-"));
    const home = path.join(base, "home");
    workspaceRoot = path.join(base, "workspace");
    trusted = path.join(base, "trusted");
    outside = path.join(base, "outside");
    for (const dir of [home, workspaceRoot, trusted, outside]) {
      fs.mkdirSync(dir);
    }
    outsideFile = path.join(outside, "notes.txt");
    fs.writeFileSync(outsideFile, "outside notes");
    sourcePath = path.join(workspaceRoot, "flow.ctrlyoke.yaml");
    restoreHome = useFakeUserHome(home);

    originalUserBackend = Reflect.get(configService, "userBackend");
    originalWorkspaceBackend = Reflect.get(configService, "workspaceBackend");
    userSettingsPath = path.join(home, "settings.json");
    workspaceSettingsPath = path.join(workspaceRoot, "settings.json");
    configService.setUserBackend(new FileConfigBackend(userSettingsPath));
    configService.setWorkspaceBackend(
      new FileConfigBackend(workspaceSettingsPath, workspaceRoot)
    );
    configService.setWorkspaceSettingsTrust(
      new WorkspaceSettingsTrustStore(path.join(home, "settings-trust.json"))
    );
    // The singleton's path was fixed at import, under the real home.
    originalStorePath = Reflect.get(externalRootsTrustStore, "storePath");
    Reflect.set(
      externalRootsTrustStore,
      "storePath",
      path.join(home, "roots-trust.json")
    );

    port = new ScriptedPort();
    sink = new RecordingPromptEditorInsertSink();
    declared = undefined;
    hasSource = true;
    writes = [];
    approvals = 0;
  });

  teardown(() => {
    Reflect.set(externalRootsTrustStore, "storePath", originalStorePath);
    configService.setWorkspaceSettingsTrust(workspaceSettingsTrustStore);
    Reflect.set(configService, "userBackend", originalUserBackend);
    configService.setWorkspaceBackend(
      originalWorkspaceBackend as FileConfigBackend
    );
    restoreHome();
    removeTempDir(base);
  });

  async function setDefault(
    value: unknown,
    scope: "user" | "workspace" = "user"
  ): Promise<void> {
    await configService.set("defaults.trustedExternalRoots", value, scope);
  }

  function savedDefault(scope: "user" | "workspace"): unknown {
    return configService.getLayer(scope).defaults?.trustedExternalRoots;
  }

  async function add(file = outsideFile): Promise<string[]> {
    const commands = new ContextMenuReferenceCommands(
      sink,
      () => workspaceRoot,
      () => null,
      async () => port,
      undefined,
      panel
    );
    await commands.addFileToPromptEditor(vscode.Uri.file(file));
    return sink.requests.flatMap((request) => request.references);
  }

  function assertNothingWritten(): void {
    assert.deepStrictEqual(sink.requests, []);
    assert.deepStrictEqual(writes, []);
    assert.strictEqual(fs.existsSync(userSettingsPath), false);
    assert.strictEqual(fs.existsSync(workspaceSettingsPath), false);
  }

  async function assertRunResolves(reference: string): Promise<void> {
    const expanded = await new ContextExpander({
      workspaceRoot,
      additionalTrustedRoots: panel.getAgentRoots(),
    }).expandContext(reference);
    assert.ok(expanded.includes("outside notes"), expanded);
  }

  for (const workflow of ["inherits", "none"] as const) {
    test(`"all" keeps the trust dialog when the workflow ${workflow}`, async () => {
      hasSource = workflow === "inherits";
      port.script(pick(TRUST_FOR_ME), nearestFolder);

      assert.strictEqual((await add()).length, 1);

      assert.deepStrictEqual(port.labels(), [
        TRUST_FOR_ME,
        TRUST_FOR_WORKSPACE,
      ]);
      assert.deepStrictEqual(writes, []);
    });
  }

  for (const value of [[], null]) {
    test(`a default of ${JSON.stringify(value)} offers both choices, or one without a workflow`, async () => {
      await setDefault(value);

      await add();
      hasSource = false;
      await add();

      assert.deepStrictEqual(port.labels(0), [BY_DEFAULT, TO_WORKFLOW]);
      assert.deepStrictEqual(port.labels(1), [BY_DEFAULT]);
      assert.deepStrictEqual(sink.requests, []);
    });
  }

  for (const defaultValue of ["all", [], null]) {
    for (const list of [[], null]) {
      test(`a workflow with ${JSON.stringify(list)} under ${JSON.stringify(defaultValue)} only offers itself`, async () => {
        await setDefault(defaultValue);
        declared = list;

        await add();

        assert.deepStrictEqual(port.labels(), [TO_WORKFLOW]);
      });
    }
  }

  test("a workflow that can't be changed and has a list is offered nothing", async () => {
    declared = [];
    hasSource = false;

    await add();

    assert.deepStrictEqual(port.requests, []);
    assertNothingWritten();
  });

  for (const start of ["list", "null"] as const) {
    test(`the default choice adds to the user's ${start}`, async () => {
      await setDefault(start === "list" ? [trusted] : null);
      port.script(pick(BY_DEFAULT), nearestFolder);

      const [reference] = await add();

      assert.deepStrictEqual(
        savedDefault("user"),
        start === "list" ? [trusted, outside] : [outside]
      );
      assert.strictEqual(savedDefault("workspace"), undefined);
      assert.ok(port.requests[1].detail.includes("Agents get"));
      await assertRunResolves(reference);
    });
  }

  for (const start of ["list", "null"] as const) {
    test(`the default choice adds to the workspace's own ${start}`, async () => {
      await setDefault([]);
      await setDefault(start === "list" ? [trusted] : null, "workspace");
      port.script(pick(BY_WORKSPACE_DEFAULT), nearestFolder);

      const [reference] = await add();

      // `getLayer` leaves out a value that still waits for approval.
      assert.deepStrictEqual(
        savedDefault("workspace"),
        start === "list" ? [trusted, outside] : [outside]
      );
      assert.deepStrictEqual(savedDefault("user"), []);
      await assertRunResolves(reference);
    });
  }

  const workflowStarts: Array<{
    name: string;
    list: () => string[] | null | undefined;
    expected: () => string[];
  }> = [
    {
      name: "inherits",
      list: () => undefined,
      expected: () => [trusted, outside],
    },
    {
      name: "has a list",
      list: () => [workspaceRoot],
      expected: () => [workspaceRoot, outside],
    },
    { name: "says null", list: () => null, expected: () => [outside] },
  ];

  for (const { name, list, expected } of workflowStarts) {
    test(`the workflow choice works for a workflow that ${name}`, async () => {
      await setDefault([trusted]);
      declared = list();
      port.script(pick(TO_WORKFLOW), nearestFolder);

      const [reference] = await add();

      assert.deepStrictEqual(writes, [expected()]);
      assert.strictEqual(
        externalRootsTrustStore.getDecision(workflowIdentity(), outside),
        "allow"
      );
      assert.deepStrictEqual(savedDefault("user"), [trusted]);
      await assertRunResolves(reference);
    });
  }

  test("a listed folder that waits for approval is approved, not listed twice", async () => {
    await setDefault([]);
    declared = [outside];
    port.script(pick(TO_WORKFLOW), nearestFolder);

    const [reference] = await add();

    assert.deepStrictEqual(writes, []);
    assert.strictEqual(approvals, 1, "the panel must learn it is approved");
    await assertRunResolves(reference);
  });

  const dismissals: Array<{ name: string; answers: () => Answer[] }> = [
    { name: "the first question", answers: () => [dismiss] },
    { name: "the folder question", answers: () => [pick(BY_DEFAULT), dismiss] },
    {
      name: "the sensitive-folder warning",
      // `base` contains the home folder.
      answers: () => [pick(TO_WORKFLOW), () => base, dismiss],
    },
    { name: "an unoffered choice", answers: () => [() => "open-once"] },
    {
      name: "an unoffered folder",
      answers: () => [pick(TO_WORKFLOW), () => path.join(base, "other")],
    },
    {
      name: "an unoffered confirmation",
      answers: () => [pick(TO_WORKFLOW), () => base, () => "yes"],
    },
  ];

  for (const { name, answers } of dismissals) {
    test(`dismissing or forging ${name} writes nothing`, async () => {
      // The default choice needs an inheriting workflow and a list default.
      const inherits = name === "the folder question";
      declared = inherits ? undefined : [];
      if (inherits) {
        configService.setCliOverlay({
          defaults: { trustedExternalRoots: [] },
        });
      }
      const script = answers();
      port.script(...script);
      try {
        await add();
      } finally {
        configService.setCliOverlay({});
      }

      assert.strictEqual(port.requests.length, script.length);
      assertNothingWritten();
      assert.strictEqual(
        externalRootsTrustStore.getDecision(workflowIdentity(), base),
        undefined
      );
    });
  }

  test("asks nothing when the offer is turned off", async () => {
    await configService.set(
      "ui.offerTrustForUntrustedFileLinks",
      false,
      "user"
    );
    declared = [];

    assert.deepStrictEqual(await add(), []);

    assert.deepStrictEqual(port.requests, []);
    assert.deepStrictEqual(writes, []);
  });

  test("asks nothing for a file reached through a linked parent of an allowed folder", async function () {
    const link = path.join(base, "link");
    await symlinkOrSkip(this, base, link, "dir");
    await setDefault([outside]);

    const [reference] = await add(path.join(link, "outside", "notes.txt"));

    assert.deepStrictEqual(port.requests, []);
    assert.ok(reference.includes("/link/outside/notes.txt"), reference);
    await assertRunResolves(reference);
  });

  test("the panel's workflow can't be given a folder from an inline view", async () => {
    let inline = false;
    const calls: unknown[] = [];
    const orchestrator: PanelWorkflowOrchestrator = {
      getAgentExternalRootsForClient: () => [outside],
      getWorkflowExternalRootsForClient: () => ({
        declaredRoots: null,
        sourcePath,
      }),
      viewsInlineProjection: () => inline,
      getQueueState: () => ({}) as QueueState,
      updateWorkflowTrustedExternalRootsForClient: async (clientId, roots) => {
        calls.push(clientId, roots);
      },
      publishViewIdentityToViewers: async () => null,
      publishWorkflowExternalRootsApprovalState: (clientId) => {
        calls.push(clientId);
      },
    };
    const folders = createPanelWorkflowFolders(orchestrator, {
      refreshAfterDefinitionWrite: async (identity) => {
        calls.push(identity);
      },
    });

    assert.strictEqual(folders.getGrantSourcePath(), sourcePath);
    assert.strictEqual(folders.canGrantToWorkflow(), true);
    inline = true;
    assert.strictEqual(folders.canGrantToWorkflow(), false);
    assert.deepStrictEqual(folders.getAgentRoots(), [outside]);
    assert.strictEqual(folders.getDeclaredRoots(), null);
    await folders.setDeclaredRoots([outside]);
    folders.onFolderApproved();
    assert.deepStrictEqual(calls, [
      PANEL_CLIENT_ID,
      [outside],
      null,
      PANEL_CLIENT_ID,
    ]);
  });
});
