import * as assert from "assert";
import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { pathToFileURL } from "url";
import { setup, suite, teardown, test } from "mocha";
import { LanguageIntelligenceHost } from "../../server/lsp/LanguageIntelligenceHost";
import {
  LSP_READ_ONLY_URI_SCHEME,
  fromLspViewerUri,
  toLspViewerUri,
} from "../../server/lsp/LspProtocol";
import type {
  LanguageServerDescriptor,
  LanguageServerResolution,
} from "../../server/lsp/LanguageServerBackend";
import {
  LANGUAGE_SERVER_REQUEST_ORIGINS,
  LSP_METHODS,
  LSP_SESSION_LOOKUP_REASONS,
} from "../../types/DashboardConstants";
import {
  runtimeTrustedRootRegistry,
  type RuntimeTrustedRootHandle,
} from "../../utils/RuntimeTrustedRootRegistry";
import { InMemoryLanguageServerBackend } from "../helpers/InMemoryLanguageServerBackend";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

const EDITOR = LANGUAGE_SERVER_REQUEST_ORIGINS.EDITOR;

class RecordingBackend extends InMemoryLanguageServerBackend {
  readonly stoppedRoots: string[] = [];
  readonly startedRoots = new Set<string>();
  serverRoot = "";
  beforeConnect: () => void = () => undefined;

  override resolveForPath(): LanguageServerResolution {
    return {
      descriptor: {
        id: "fake-lsp",
        languageId: "typescript",
        rootPath: this.serverRoot,
        capabilities: {},
      },
    };
  }

  override getConnection(
    descriptor: LanguageServerDescriptor,
    origin: typeof EDITOR
  ) {
    this.startedRoots.add(descriptor.rootPath);
    this.beforeConnect();
    return super.getConnection(descriptor, origin);
  }

  async stopServersInRoots(
    matches: (rootPath: string) => boolean
  ): Promise<void> {
    for (const root of this.startedRoots) {
      if (!matches(root)) continue;
      this.startedRoots.delete(root);
      this.stoppedRoots.push(root);
    }
  }
}

suite("Language intelligence in a runtime worktree", () => {
  let temp: string;
  let workspace: string;
  let worktree: string;
  let handle: RuntimeTrustedRootHandle | undefined;
  let backend: RecordingBackend;
  let host: LanguageIntelligenceHost;

  const viewerPath = (file: string): string => file.split(path.sep).join("/");

  setup(async () => {
    temp = fs.realpathSync(makeTempDir("ctrlyoke-lsp-worktree-"));
    workspace = path.join(temp, "workspace");
    fs.mkdirSync(workspace);
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", workspace, ...args], { stdio: "ignore" });
    git("init");
    git("config", "user.name", "ctrlyoke Test");
    git("config", "user.email", "ctrlyoke@example.com");
    fs.writeFileSync(path.join(workspace, "main.ts"), "const value = 1;\n");
    git("add", ".");
    git("commit", "-m", "Add main");
    git("worktree", "add", "-b", "lane", path.join(temp, "lane"));
    handle = await runtimeTrustedRootRegistry.register({
      rootPath: path.join(temp, "lane"),
      repositoryRoot: workspace,
    });
    worktree = handle.rootPath;
    backend = new RecordingBackend(workspace);
    backend.serverRoot = worktree;
    host = createHost(workspace);
  });

  teardown(async () => {
    handle?.release();
    handle = undefined;
    await host.dispose();
    removeTempDir(temp);
  });

  function createHost(workspaceRoot: string): LanguageIntelligenceHost {
    return new LanguageIntelligenceHost({
      backend,
      workspaceRoot,
      namedWorkspaceRoots: [],
      isWorkspaceTrusted: () => true,
    });
  }

  test("answers for a worktree file and refuses a folder no run holds", async () => {
    const inWorktree = await host.lookupSession(
      viewerPath(path.join(worktree, "main.ts")),
      EDITOR
    );
    assert.ok(inWorktree.session);

    const outside = path.join(temp, "elsewhere");
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "main.ts"), "");
    assert.deepStrictEqual(
      await host.lookupSession(
        viewerPath(path.join(outside, "main.ts")),
        EDITOR
      ),
      { session: null, reason: LSP_SESSION_LOOKUP_REASONS.NO_SERVER }
    );
  });

  test("a definition opens the worktree's copy under the viewer's own path", async () => {
    const file = path.join(worktree, "main.ts");
    const secret = path.join(temp, "outside.ts");
    fs.writeFileSync(secret, "");
    backend.requestHandler = () => [
      { uri: pathToFileURL(file).toString() },
      { uri: pathToFileURL(secret).toString() },
    ];
    const { session } = await host.lookupSession(viewerPath(file), EDITOR);
    const received: Array<{ result?: Array<{ uri: string }> }> = [];
    const proxy = await host.createProxy(
      session!.id,
      (message) => received.push(message as (typeof received)[number]),
      async () => true
    );
    const uri = toLspViewerUri(viewerPath(file));
    await proxy!.handleMessage({
      jsonrpc: "2.0",
      method: LSP_METHODS.DID_OPEN,
      params: {
        textDocument: {
          uri,
          languageId: "typescript",
          version: 1,
          text: "const value = 1;\n",
        },
      },
    });
    await proxy!.handleMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "textDocument/definition",
      params: { textDocument: { uri }, position: { line: 0, character: 6 } },
    });

    const deadline = Date.now() + 5000;
    while (!received.some((message) => "id" in message)) {
      assert.ok(Date.now() < deadline, "no definition reply");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const locations = received.find((message) => message.result)?.result;
    assert.strictEqual(locations?.[0].uri, uri, JSON.stringify(received));
    assert.strictEqual(
      fromLspViewerUri(locations![0].uri),
      viewerPath(file),
      "the same path the file API returns"
    );
    assert.ok(locations![1].uri.startsWith(LSP_READ_ONLY_URI_SCHEME));
    proxy!.dispose();
  });

  test("stops the worktree's servers and refuses its files once released", async () => {
    const file = viewerPath(path.join(worktree, "main.ts"));
    assert.ok((await host.lookupSession(file, EDITOR)).session);
    let retired: ((rootPath: string) => boolean) | undefined;
    host.onRootsRetired((isRetired) => (retired = isRetired));

    handle!.release();
    await runtimeTrustedRootRegistry.whenReleaseWorkSettles();

    assert.deepStrictEqual(backend.stoppedRoots, [worktree]);
    assert.strictEqual(retired?.(worktree), true);
    assert.strictEqual(retired?.(workspace), false);
    assert.strictEqual((await host.lookupSession(file, EDITOR)).session, null);
  });

  test("keeps the workspace's own servers when a run used that checkout", async () => {
    await host.dispose();
    backend = new RecordingBackend(worktree);
    backend.serverRoot = worktree;
    host = createHost(worktree);
    assert.ok((await host.lookupSession("main.ts", EDITOR)).session);

    handle!.release();
    await runtimeTrustedRootRegistry.whenReleaseWorkSettles();

    assert.deepStrictEqual(backend.stoppedRoots, []);
  });

  test("stops a server that finishes starting after the release", async () => {
    backend.beforeConnect = () => handle!.release();

    await assert.rejects(
      host.lookupSession(viewerPath(path.join(worktree, "main.ts")), EDITOR),
      /no longer part of the workspace/
    );
    assert.deepStrictEqual(backend.stoppedRoots, [worktree]);
  });
});
