import * as assert from "assert";
import { execFileSync } from "child_process";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import {
  PromptFileResolver,
  PromptFileReferenceError,
  type PromptFileResolution,
} from "../../core/PromptFileResolver";
import type { ResolverWorkspaceFolder } from "../../platform/WorkspaceRootResolver";
import { PROMPT_FILE_RESOLUTION_STATUSES } from "../../types/DashboardConstants";
import { symlinkOrSkip } from "../helpers/symlinks";

const GIT_COMMIT_SUBCOMMAND = "commit";

suite("PromptFileResolver", () => {
  let workspaceRoot: string;
  let sourceDirectory: string;
  let secondaryRoot: string;
  let namedRoots: ResolverWorkspaceFolder[];
  let temporaryDirectories: string[];

  setup(async () => {
    temporaryDirectories = [];
    workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-prompt-resolver-")
    );
    sourceDirectory = path.join(workspaceRoot, "source");
    secondaryRoot = path.join(workspaceRoot, "secondary");
    await fs.mkdir(sourceDirectory, { recursive: true });
    await fs.mkdir(secondaryRoot, { recursive: true });
    namedRoots = [
      { name: "primary", fsPath: workspaceRoot },
      { name: "secondary", fsPath: secondaryRoot },
    ];
  });

  teardown(async () => {
    await fs.rm(workspaceRoot, { recursive: true, force: true });
    await Promise.all(
      temporaryDirectories.map((directory) =>
        fs.rm(directory, { recursive: true, force: true })
      )
    );
  });

  test("resolves an absolute path", async () => {
    const filePath = path.join(workspaceRoot, "absolute.md");
    await fs.writeFile(filePath, "  absolute content  ", "utf8");

    const result = await new PromptFileResolver({ workspaceRoot }).resolve(
      filePath
    );

    assert.strictEqual(result.status, PROMPT_FILE_RESOLUTION_STATUSES.RESOLVED);
    assert.strictEqual(result.path, filePath);
    assert.strictEqual(result.content, "  absolute content  ");
  });

  test("resolves relative to the source-definition directory", async () => {
    const sourceFile = path.join(sourceDirectory, "workflow.ctrlyoke.json");
    const promptFile = path.join(sourceDirectory, "relative.prompt.md");
    await fs.writeFile(promptFile, "source content", "utf8");

    const result = await new PromptFileResolver({ workspaceRoot }).resolve(
      "./relative.prompt.md",
      sourceFile
    );

    assert.strictEqual(result.status, PROMPT_FILE_RESOLUTION_STATUSES.RESOLVED);
    assert.strictEqual(result.path, promptFile);
  });

  test("resolves relative to the primary workspace root", async () => {
    const promptFile = path.join(workspaceRoot, "workspace.prompt.md");
    await fs.writeFile(promptFile, "workspace content", "utf8");

    const result = await new PromptFileResolver({
      workspaceRoot,
      namedRoots: [namedRoots[0]],
    }).resolve(
      "./workspace.prompt.md",
      path.join(sourceDirectory, "missing.json")
    );

    assert.strictEqual(result.status, PROMPT_FILE_RESOLUTION_STATUSES.RESOLVED);
    assert.strictEqual(result.path, promptFile);
  });

  test("falls back to the .ctrlyoke directory", async () => {
    const promptFile = path.join(
      workspaceRoot,
      ".ctrlyoke",
      "fallback.prompt.md"
    );
    await fs.mkdir(path.dirname(promptFile), { recursive: true });
    await fs.writeFile(promptFile, "fallback content", "utf8");

    const result = await new PromptFileResolver({ workspaceRoot }).resolve(
      "./fallback.prompt.md",
      path.join(sourceDirectory, "missing.json")
    );

    assert.strictEqual(result.status, PROMPT_FILE_RESOLUTION_STATUSES.RESOLVED);
    assert.strictEqual(result.path, promptFile);
  });

  test("resolves a named multi-root prefix against that root", async () => {
    const promptFile = path.join(secondaryRoot, "prompts", "named.prompt.md");
    await fs.mkdir(path.dirname(promptFile), { recursive: true });
    await fs.writeFile(promptFile, "named content", "utf8");

    const result = await new PromptFileResolver({
      workspaceRoot,
      namedRoots,
    }).resolve("secondary/prompts/named.prompt.md");

    assert.strictEqual(result.status, PROMPT_FILE_RESOLUTION_STATUSES.RESOLVED);
    assert.strictEqual(result.path, promptFile);
  });

  test("reports missing, empty, and resolved-with-content distinctly", async () => {
    const emptyFile = path.join(workspaceRoot, "empty.md");
    const contentFile = path.join(workspaceRoot, "content.prompt.md");
    await fs.writeFile(emptyFile, " \n\t ", "utf8");
    await fs.writeFile(contentFile, "content", "utf8");
    const resolver = new PromptFileResolver({ workspaceRoot });

    const missing = await resolver.resolve("./missing.prompt.md");
    const empty = await resolver.resolve("./empty.md");
    const content = await resolver.resolve("./content.prompt.md");

    assert.strictEqual(missing.status, PROMPT_FILE_RESOLUTION_STATUSES.MISSING);
    assert.strictEqual(empty.status, PROMPT_FILE_RESOLUTION_STATUSES.EMPTY);
    assert.strictEqual(empty.content, " \n\t ");
    assert.strictEqual(
      content.status,
      PROMPT_FILE_RESOLUTION_STATUSES.RESOLVED
    );
    assert.strictEqual(content.content, "content");
  });

  test("returns raw content for prompt values and rejects missing references", async () => {
    const promptFile = path.join(workspaceRoot, "raw.md");
    await fs.writeFile(promptFile, "  raw content  ", "utf8");
    const resolver = new PromptFileResolver({ workspaceRoot });

    assert.strictEqual(
      await resolver.resolvePromptValue("./raw.md"),
      "  raw content  "
    );
    await assert.rejects(
      resolver.resolvePromptValue("./missing.prompt.md"),
      /could not be found/
    );
  });

  test("a .prompt.md reference yields the body the file runs as, never its frontmatter", async () => {
    await fs.writeFile(
      path.join(workspaceRoot, "described.prompt.md"),
      "﻿---\ndescription: Review the diff\nmodel: GPT-4o\n---\n\n  Review @src/a.ts\n\n",
      "utf8"
    );
    await fs.writeFile(
      path.join(workspaceRoot, "plain.prompt.md"),
      "  Plain body  \n",
      "utf8"
    );
    await fs.writeFile(
      path.join(workspaceRoot, "frontmatter-only.prompt.md"),
      "---\ndescription: Nothing to send\n---\n  \n",
      "utf8"
    );
    // Only ctrlyoke's own format is stripped; any other file stays raw.
    await fs.writeFile(
      path.join(workspaceRoot, "notes.md"),
      "---\ntitle: kept\n---\nBody",
      "utf8"
    );
    const resolver = new PromptFileResolver({ workspaceRoot });

    assert.strictEqual(
      await resolver.resolvePromptValue("./described.prompt.md"),
      "Review @src/a.ts"
    );
    assert.strictEqual(
      await resolver.resolvePromptValue("./plain.prompt.md"),
      "Plain body"
    );
    const frontmatterOnly = await resolver.resolve(
      "./frontmatter-only.prompt.md"
    );
    assert.strictEqual(
      frontmatterOnly.status,
      PROMPT_FILE_RESOLUTION_STATUSES.EMPTY
    );
    assert.strictEqual(
      await resolver.resolvePromptValue("./notes.md"),
      "---\ntitle: kept\n---\nBody"
    );
  });

  test("guides old workspace run-history references to priorContext", async () => {
    const resolver = new PromptFileResolver({ workspaceRoot });

    await assert.rejects(
      resolver.resolvePromptValue(
        "./.ctrlyoke/.runs/workflow/run/manifest.json"
      ),
      /priorContext: \{ workflow, run \}/
    );
  });

  test("defers variable-backed references during static validation", async () => {
    const resolver = new PromptFileResolver({ workspaceRoot });
    await resolver.validatePromptReference("./{{name}}.prompt.md");
  });

  test("path-only callers share the same candidate result", async () => {
    const promptFile = path.join(workspaceRoot, ".ctrlyoke", "same.prompt.md");
    await fs.mkdir(path.dirname(promptFile), { recursive: true });
    await fs.writeFile(promptFile, "same content", "utf8");
    const resolver = new PromptFileResolver({ workspaceRoot });

    const asyncResolution = await resolver.resolvePath("./same.prompt.md");
    const syncResolution = resolver.resolvePathSync("./same.prompt.md");

    if (
      asyncResolution.status === PROMPT_FILE_RESOLUTION_STATUSES.MISSING ||
      syncResolution.status === PROMPT_FILE_RESOLUTION_STATUSES.MISSING
    ) {
      throw new Error("Expected the shared path to resolve");
    }

    assert.deepStrictEqual(
      { status: asyncResolution.status, path: asyncResolution.path },
      { status: syncResolution.status, path: syncResolution.path }
    );
  });

  test("resolves an ignored source-side prompt in relative and absolute forms", async () => {
    const sourceRoot = await createSourceRepository();
    const sourcePrompt = path.join(sourceRoot, "runtime", "source.prompt.md");
    await writeFile(sourcePrompt, "source content");
    const resolver = createWorktreeResolver(sourceRoot);
    const sourceDefinitionPath = path.join(workspaceRoot, "workflow.yaml");

    assert.strictEqual(
      await resolver.resolvePromptValue(
        "./runtime/source.prompt.md",
        sourceDefinitionPath
      ),
      "source content"
    );
    assert.strictEqual(
      await resolver.resolvePromptValue(sourcePrompt, sourceDefinitionPath),
      "source content"
    );
  });

  test("prefers the execution checkout when both copies exist", async () => {
    const sourceRoot = await createSourceRepository();
    const sourcePrompt = path.join(sourceRoot, "runtime", "same.prompt.md");
    await writeFile(sourcePrompt, "source content");
    const executionPrompt = path.join(
      workspaceRoot,
      "runtime",
      "same.prompt.md"
    );
    await writeFile(executionPrompt, "execution content");

    const result = await createWorktreeResolver(sourceRoot).resolvePromptValue(
      "./runtime/same.prompt.md",
      path.join(workspaceRoot, "workflow.yaml")
    );

    assert.strictEqual(result, "execution content");
  });

  test("does not import a tracked source file that is absent from the worktree", async () => {
    const sourceRoot = await createSourceRepository();
    const trackedPrompt = path.join(sourceRoot, "runtime", "tracked.prompt.md");
    await writeFile(trackedPrompt, "tracked content");
    git(sourceRoot, "add", "-f", "runtime/tracked.prompt.md");
    git(sourceRoot, "commit", "-m", "add tracked prompt");

    await assert.rejects(
      createWorktreeResolver(sourceRoot).resolvePromptValue(
        "./runtime/tracked.prompt.md",
        path.join(workspaceRoot, "workflow.yaml")
      ),
      (error: unknown) =>
        error instanceof PromptFileReferenceError &&
        /could not be found/.test(error.message)
    );
  });

  test("keeps a source-side file outside the source checkout blocked", async () => {
    const sourceRoot = await createSourceRepository();
    const outsidePrompt = path.join(
      path.dirname(sourceRoot),
      "outside-source.prompt.md"
    );
    await writeFile(outsidePrompt, "outside content");
    try {
      await assert.rejects(
        createWorktreeResolver(sourceRoot).resolvePromptValue(outsidePrompt),
        /could not be found/
      );
    } finally {
      await fs.rm(outsidePrompt, { force: true });
    }
  });

  test("keeps sync candidates identical apart from the source-side entry", async () => {
    const sourceRoot = await createSourceRepository();
    const sourcePrompt = path.join(
      sourceRoot,
      "runtime",
      "candidate.prompt.md"
    );
    const sourceDefinitionPath = path.join(workspaceRoot, "workflow.yaml");
    const resolver = createWorktreeResolver(sourceRoot);

    const asyncResolution = await resolver.resolvePath(
      "./runtime/candidate.prompt.md",
      sourceDefinitionPath
    );
    const syncResolution = resolver.resolvePathSync(
      "./runtime/candidate.prompt.md",
      sourceDefinitionPath
    );

    assert.deepStrictEqual(
      asyncResolution.candidates.filter(
        (candidate) => candidate !== sourcePrompt
      ),
      syncResolution.candidates
    );
  });

  test("does not invoke Git for a non-worktree resolution", async () => {
    const tracePath = path.join(
      await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-git-trace-")),
      "git.jsonl"
    );
    temporaryDirectories.push(path.dirname(tracePath));
    const previousTracePath = process.env.GIT_TRACE2_EVENT;
    process.env.GIT_TRACE2_EVENT = tracePath;
    try {
      await assert.rejects(
        new PromptFileResolver({ workspaceRoot }).resolvePromptValue(
          "./missing.prompt.md"
        ),
        /could not be found/
      );
    } finally {
      if (previousTracePath === undefined) {
        delete process.env.GIT_TRACE2_EVENT;
      } else {
        process.env.GIT_TRACE2_EVENT = previousTracePath;
      }
    }

    assert.strictEqual(
      await fs
        .access(tracePath)
        .then(() => true)
        .catch(() => false),
      false
    );
  });

  test("skips directories and continues in candidate order", async () => {
    const directory = path.join(workspaceRoot, "directory.prompt.md");
    const fallback = path.join(
      workspaceRoot,
      ".ctrlyoke",
      "directory.prompt.md"
    );
    await fs.mkdir(directory, { recursive: true });
    await fs.mkdir(path.dirname(fallback), { recursive: true });
    await fs.writeFile(fallback, "regular file", "utf8");

    const result: PromptFileResolution = await new PromptFileResolver({
      workspaceRoot,
    }).resolve("./directory.prompt.md");

    assert.strictEqual(result.status, PROMPT_FILE_RESOLUTION_STATUSES.RESOLVED);
    assert.strictEqual(result.path, fallback);
  });

  test("blocks relative and absolute prompt files outside trusted roots", async () => {
    const outsideFile = path.join(path.dirname(workspaceRoot), "outside.md");
    await fs.writeFile(outsideFile, "secret", "utf8");
    try {
      const resolver = new PromptFileResolver({
        workspaceRoot,
        trustedRoots: [workspaceRoot],
      });
      const sourceFile = path.join(sourceDirectory, "workflow.yaml");

      const relative = await resolver.resolve("../../outside.md", sourceFile);
      const absolute = await resolver.resolve(outsideFile, sourceFile);

      assert.strictEqual(
        relative.status,
        PROMPT_FILE_RESOLUTION_STATUSES.MISSING
      );
      assert.strictEqual(
        absolute.status,
        PROMPT_FILE_RESOLUTION_STATUSES.MISSING
      );
    } finally {
      await fs.rm(outsideFile, { force: true });
    }
  });

  test("blocks file and directory symlinks that resolve outside trusted roots", async function () {
    const outsideRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-prompt-outside-")
    );
    temporaryDirectories.push(outsideRoot);
    const secret = path.join(outsideRoot, "secret.prompt.md");
    await fs.writeFile(secret, "secret", "utf8");
    await fs.mkdir(path.join(workspaceRoot, "prompts"), { recursive: true });
    await symlinkOrSkip(
      this,
      secret,
      path.join(workspaceRoot, "prompts", "x.prompt.md")
    );
    await symlinkOrSkip(
      this,
      outsideRoot,
      path.join(workspaceRoot, "linkdir"),
      "dir"
    );

    const resolver = new PromptFileResolver({
      workspaceRoot,
      trustedRoots: [workspaceRoot],
    });
    for (const reference of [
      "./prompts/x.prompt.md",
      "./linkdir/secret.prompt.md",
    ]) {
      await assert.rejects(
        resolver.resolvePromptValue(reference),
        /resolves outside the workspace and was blocked/
      );
    }
    const sync = resolver.resolvePathSync("./prompts/x.prompt.md");
    assert.strictEqual(sync.status, PROMPT_FILE_RESOLUTION_STATUSES.UNREADABLE);
    if (sync.status === PROMPT_FILE_RESOLUTION_STATUSES.UNREADABLE) {
      assert.match(
        String(sync.error),
        /resolves outside the workspace and was blocked/
      );
      assert.match(String(sync.error), /defaults\.trustedExternalRoots/);
    }
  });

  test("resolves through a symlinked workspace path and keeps the reference path", async function () {
    const linkParent = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-prompt-linked-ws-")
    );
    temporaryDirectories.push(linkParent);
    const linkedWorkspace = path.join(linkParent, "ws");
    await symlinkOrSkip(this, workspaceRoot, linkedWorkspace, "dir");
    await fs.mkdir(path.join(workspaceRoot, "wf"), { recursive: true });
    await fs.mkdir(path.join(workspaceRoot, "shared"), { recursive: true });
    await fs.writeFile(
      path.join(workspaceRoot, "x.prompt.md"),
      "root prompt",
      "utf8"
    );
    await fs.writeFile(
      path.join(workspaceRoot, "shared", "y.prompt.md"),
      "shared prompt",
      "utf8"
    );
    await symlinkOrSkip(
      this,
      path.join(workspaceRoot, "shared", "y.prompt.md"),
      path.join(workspaceRoot, "y-link.prompt.md")
    );
    const definitionPath = path.join(linkedWorkspace, "wf", "w.ctrlyoke.yaml");
    const resolver = new PromptFileResolver({
      workspaceRoot: linkedWorkspace,
      trustedRoots: [linkedWorkspace],
    });

    // A missing workflow-relative candidate is skipped, not blocked, so the
    // workspace-relative candidate is still found.
    const sync = resolver.resolvePathSync("./x.prompt.md", definitionPath);
    assert.strictEqual(sync.status, PROMPT_FILE_RESOLUTION_STATUSES.RESOLVED);
    if (sync.status === PROMPT_FILE_RESOLUTION_STATUSES.RESOLVED) {
      assert.strictEqual(sync.path, path.join(linkedWorkspace, "x.prompt.md"));
    }
    assert.strictEqual(
      resolver.resolvePathSync("./missing.prompt.md", definitionPath).status,
      PROMPT_FILE_RESOLUTION_STATUSES.MISSING
    );

    // An in-workspace link resolves to the link path, not its target.
    for (const resolution of [
      resolver.resolvePathSync("./y-link.prompt.md"),
      await resolver.resolvePath("./y-link.prompt.md"),
    ]) {
      assert.strictEqual(
        resolution.status,
        PROMPT_FILE_RESOLUTION_STATUSES.RESOLVED
      );
      if (resolution.status === PROMPT_FILE_RESOLUTION_STATUSES.RESOLVED) {
        assert.strictEqual(
          resolution.path,
          path.join(linkedWorkspace, "y-link.prompt.md")
        );
      }
    }
  });

  test("allows symlinks back inside and into an approved external root", async function () {
    const inside = path.join(workspaceRoot, "inside.prompt.md");
    const approvedRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-prompt-approved-")
    );
    temporaryDirectories.push(approvedRoot);
    const approvedFile = path.join(approvedRoot, "approved.prompt.md");
    await fs.writeFile(inside, "inside", "utf8");
    await fs.writeFile(approvedFile, "approved", "utf8");
    await symlinkOrSkip(
      this,
      inside,
      path.join(workspaceRoot, "inside-link.prompt.md")
    );
    await symlinkOrSkip(
      this,
      approvedFile,
      path.join(workspaceRoot, "approved-link.prompt.md")
    );

    const resolver = new PromptFileResolver({
      workspaceRoot,
      trustedRoots: [workspaceRoot],
      approvedExternalRoots: [approvedRoot],
    });
    assert.strictEqual(
      await resolver.resolvePromptValue("./inside-link.prompt.md"),
      "inside"
    );
    assert.strictEqual(
      await resolver.resolvePromptValue("./approved-link.prompt.md"),
      "approved"
    );
  });

  test("allows a UI prompt-file read from its own state root without widening workspace roots", async () => {
    const ownStateRoot = path.join(
      path.dirname(workspaceRoot),
      "ctrlyoke-state"
    );
    const statePrompt = path.join(ownStateRoot, "run", "prior.prompt.md");
    await fs.mkdir(path.dirname(statePrompt), { recursive: true });
    await fs.writeFile(statePrompt, "prior output", "utf8");

    try {
      const resolver = new PromptFileResolver({
        workspaceRoot,
        trustedRoots: [workspaceRoot],
        ownStateRoots: [ownStateRoot],
      });
      const resolution = await resolver.resolve(statePrompt);

      assert.strictEqual(
        resolution.status,
        PROMPT_FILE_RESOLUTION_STATUSES.RESOLVED
      );
      assert.strictEqual(resolution.path, statePrompt);
    } finally {
      await fs.rm(ownStateRoot, { recursive: true, force: true });
    }
  });

  test("ignores a source-definition directory outside trusted roots", async () => {
    const outsideDirectory = path.join(path.dirname(workspaceRoot), "workflow");
    const outsidePrompt = path.join(outsideDirectory, "prompt.md");
    await fs.mkdir(outsideDirectory, { recursive: true });
    await fs.writeFile(outsidePrompt, "outside", "utf8");
    try {
      const resolver = new PromptFileResolver({
        workspaceRoot,
        trustedRoots: [workspaceRoot],
      });
      const resolution = await resolver.resolve(
        "./prompt.md",
        path.join(outsideDirectory, "workflow.yaml")
      );

      assert.strictEqual(
        resolution.status,
        PROMPT_FILE_RESOLUTION_STATUSES.MISSING
      );
      assert.ok(
        resolution.candidates.every(
          (candidate) => !candidate.startsWith(outsideDirectory)
        )
      );
    } finally {
      await fs.rm(outsideDirectory, { recursive: true, force: true });
    }
  });

  test("fails closed for workflow-relative refs with an outside definition", async () => {
    const promptFile = path.join(workspaceRoot, "prompt.md");
    await fs.writeFile(promptFile, "execution content", "utf8");
    const resolver = new PromptFileResolver({
      workspaceRoot,
      trustedRoots: [workspaceRoot],
      allowWorkflowRelativeReferences: false,
    });

    const resolution = await resolver.resolve(
      "./prompt.md",
      path.join(path.dirname(workspaceRoot), "outside", "workflow.yaml")
    );

    assert.strictEqual(
      resolution.status,
      PROMPT_FILE_RESOLUTION_STATUSES.MISSING
    );
    assert.deepStrictEqual(resolution.candidates, []);
  });

  function createWorktreeResolver(
    sourceCheckoutRoot: string
  ): PromptFileResolver {
    return new PromptFileResolver({
      workspaceRoot,
      trustedRoots: [workspaceRoot],
      sourceCheckoutRoot,
    });
  }

  async function createSourceRepository(): Promise<string> {
    const sourceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-source-checkout-")
    );
    temporaryDirectories.push(sourceRoot);
    await writeFile(path.join(sourceRoot, ".gitignore"), "runtime/\n");
    git(sourceRoot, "init", "-q");
    git(sourceRoot, "add", ".gitignore");
    git(sourceRoot, "commit", "-m", "initial commit");
    return sourceRoot;
  }

  async function writeFile(filePath: string, content: string): Promise<void> {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, content, "utf8");
  }

  function git(repositoryRoot: string, ...args: string[]): void {
    const gitArgs =
      args[0] === GIT_COMMIT_SUBCOMMAND
        ? [
            "-c",
            "user.name=ctrlyoke-test",
            "-c",
            "user.email=ctrlyoke-test@example.com",
            ...args,
          ]
        : args;
    execFileSync("git", ["-C", repositoryRoot, ...gitArgs], {
      stdio: "ignore",
    });
  }
});
