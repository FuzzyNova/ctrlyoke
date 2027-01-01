import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWorkspaceExplorerContextMenu } from "@hooks/useWorkspaceExplorerContextMenu";
import { useWorkspaceViewerStore } from "@store/workspaceViewerStore";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import type { WorkspaceEntry } from "@root/types/HostedWorkspaceViewerTypes";
import { MESSAGE_TYPES } from "@/types/messages";
import {
  APPEND_MODES,
  QUEUE_POSITION,
  APPEND_STEPS_FROM_FILE_LABELS,
  SUB_WORKFLOW_QUEUE_LABELS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import { useUiStore } from "@store/uiStore";

const apiMocks = vi.hoisted(() => ({
  workspaceCopyEntry: vi.fn(),
  workspaceDeleteEntry: vi.fn(),
  workspaceMoveEntry: vi.fn(),
}));

const postMessage = vi.hoisted(() => vi.fn());
vi.mock("@hooks/useVsCodeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hooks/useVsCodeApi")>()),
  useVsCodeApi: () => ({ postMessage }),
}));

vi.mock("@utils/hostedApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@utils/hostedApi")>()),
  workspaceCopyEntry: apiMocks.workspaceCopyEntry,
  workspaceDeleteEntry: apiMocks.workspaceDeleteEntry,
  workspaceMoveEntry: apiMocks.workspaceMoveEntry,
}));

function TestHarness({
  entry,
  explorerPath = "src",
  onOpenFile = vi.fn(),
}: {
  entry: WorkspaceEntry;
  explorerPath?: string;
  onOpenFile?: (path: string) => void;
}) {
  const { openContextMenu, explorerContextMenuPortal } =
    useWorkspaceExplorerContextMenu({
      explorerPath,
      isRootsList: false,
      isExternalListing: false,
      onRefresh: vi.fn(),
      onOpenFile,
      onViewFileHistory: onViewFileHistory,
    });

  // Render only what WorkspaceExplorerPane renders, so a modal the pane
  // would drop fails these tests.
  return (
    <>
      <button onClick={() => openContextMenu(20, 20, entry)}>Open menu</button>
      {explorerContextMenuPortal}
    </>
  );
}

const onViewFileHistory = vi.fn();

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useWorkspaceViewerStore.getState().reset();
  useSettingsStore
    .getState()
    .updateGlobalSetting("confirmDeleteOperations", true);
});

describe("useWorkspaceExplorerContextMenu file history", () => {
  it("shows the action only for files and passes a normalized path", () => {
    render(
      <TestHarness
        entry={{ name: "file.ts", path: "src\\file.ts", kind: "file" }}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    fireEvent.click(
      screen.getByRole("menuitem", { name: "View File History" })
    );
    expect(onViewFileHistory).toHaveBeenCalledWith("src/file.ts");

    cleanup();
    render(
      <TestHarness entry={{ name: "src", path: "src", kind: "directory" }} />
    );
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    expect(
      screen.queryByRole("button", { name: "View File History" })
    ).not.toBeInTheDocument();
  });
});

describe("useWorkspaceExplorerContextMenu workflow actions", () => {
  const workflowLabels = [
    "Run Workflow",
    "Load Workflow",
    APPEND_STEPS_FROM_FILE_LABELS.fileMenuItem,
    SUB_WORKFLOW_QUEUE_LABELS.appendFileAsSubWorkflow,
  ];

  it("offers workflow actions for a workflow file and loads it", () => {
    render(
      <TestHarness
        entry={{
          name: "build.ctrlyoke.yaml",
          path: "flows\\build.ctrlyoke.yaml",
          kind: "file",
        }}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    for (const label of workflowLabels)
      expect(screen.getByRole("menuitem", { name: label })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "Load Workflow" }));
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.LOAD_WORKFLOW,
      filePath: "flows/build.ctrlyoke.yaml",
    });
  });

  it("queues a workflow file as one sub-workflow step", () => {
    postMessage.mockClear();
    render(
      <TestHarness
        entry={{
          name: "verify.ctrlyoke.yaml",
          path: "flows\\verify.ctrlyoke.yaml",
          kind: "file",
        }}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    fireEvent.click(
      screen.getByRole("menuitem", {
        name: SUB_WORKFLOW_QUEUE_LABELS.appendFileAsSubWorkflow,
      })
    );
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.APPEND_FILE,
      filePath: "flows/verify.ctrlyoke.yaml",
      appendMode: APPEND_MODES.SUB_WORKFLOW,
      position: QUEUE_POSITION.END,
    });
  });

  it("keeps the append labels on a displayed run, since nothing continues", () => {
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "wf-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-1" as never,
      },
    });
    render(
      <TestHarness
        entry={{
          name: "verify.ctrlyoke.yaml",
          path: "flows/verify.ctrlyoke.yaml",
          kind: "file",
        }}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    expect(
      screen.getByRole("menuitem", {
        name: APPEND_STEPS_FROM_FILE_LABELS.fileMenuItem,
      })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", {
        name: SUB_WORKFLOW_QUEUE_LABELS.appendFileAsSubWorkflow,
      })
    ).toBeInTheDocument();
    expect(screen.queryByText(/Continue/i)).toBeNull();
    useUiStore.setState({ displayedViewAddress: null });
  });

  it.each([
    { name: "file.ts", path: "src/file.ts", kind: "file" as const },
    { name: "flows", path: "flows", kind: "directory" as const },
  ])("omits workflow actions for $path", (entry) => {
    render(<TestHarness entry={entry} />);
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    for (const label of workflowLabels)
      expect(
        screen.queryByRole("menuitem", { name: label })
      ).not.toBeInTheDocument();
  });
});

describe("useWorkspaceExplorerContextMenu references", () => {
  it.each([
    {
      entry: { name: "file.ts", path: "src/file.ts", kind: "file" as const },
      expected: "@src/file.ts",
    },
    {
      entry: {
        name: "my file.ts",
        path: "src/my file.ts",
        kind: "file" as const,
      },
      expected: '@"src/my file.ts"',
    },
    {
      entry: { name: "src", path: "src", kind: "directory" as const },
      expected: "@src/",
    },
    {
      entry: {
        name: "a:b.md",
        path: "docs/a:b.md",
        kind: "file" as const,
      },
      expected: '@"docs/a:b.md"',
    },
    {
      entry: {
        name: "Makefile",
        path: "Makefile",
        kind: "file" as const,
      },
      expected: '@"Makefile"',
    },
  ])(
    "inserts the canonical reference for $entry.path",
    ({ entry, expected }) => {
      render(<TestHarness entry={entry} />);

      fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
      fireEvent.click(
        screen.getByRole("menuitem", {
          name:
            entry.kind === "file"
              ? "Add File to ctrlyoke"
              : "Add Directory to ctrlyoke",
        })
      );

      const inserts = useEditorStore.getState().pendingPromptEditorInserts;
      expect(inserts[inserts.length - 1]?.references).toEqual([expected]);
    }
  );
});

describe("useWorkspaceExplorerContextMenu file mutations", () => {
  it("drops selected drafts after a successful delete", async () => {
    apiMocks.workspaceDeleteEntry.mockResolvedValue(undefined);
    useWorkspaceViewerStore.setState({
      fileDrafts: { "src/file.ts": { content: "draft" } },
    });
    useWorkspaceViewerStore.getState().selectFile("src/file.ts");
    useWorkspaceViewerStore
      .getState()
      .setLoadedFileContent("src/file.ts", "disk");
    useWorkspaceViewerStore.getState().setFileContent("draft");
    render(
      <TestHarness
        entry={{ name: "file.ts", path: "src/file.ts", kind: "file" }}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));

    expect(screen.getByRole("dialog")).toHaveTextContent(
      "Delete “file.ts” permanently?"
    );
    expect(apiMocks.workspaceDeleteEntry).not.toHaveBeenCalled();
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Delete",
      })
    );

    await vi.waitFor(() =>
      expect(useWorkspaceViewerStore.getState().selectedFilePath).toBeNull()
    );
    expect(useWorkspaceViewerStore.getState().fileDrafts).toEqual({});
    expect(apiMocks.workspaceDeleteEntry).toHaveBeenCalledWith({
      path: "src/file.ts",
    });
  });

  it("does nothing when the delete confirmation is canceled", () => {
    render(
      <TestHarness
        entry={{ name: "file.ts", path: "src/file.ts", kind: "file" }}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(apiMocks.workspaceDeleteEntry).not.toHaveBeenCalled();
  });

  it("deletes immediately when delete confirmations are disabled", async () => {
    useSettingsStore
      .getState()
      .updateGlobalSetting("confirmDeleteOperations", false);
    apiMocks.workspaceDeleteEntry.mockResolvedValue(undefined);
    render(
      <TestHarness
        entry={{ name: "file.ts", path: "src/file.ts", kind: "file" }}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));

    await vi.waitFor(() =>
      expect(apiMocks.workspaceDeleteEntry).toHaveBeenCalledWith({
        path: "src/file.ts",
      })
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("re-keys selected drafts after a successful cut and paste", async () => {
    apiMocks.workspaceMoveEntry.mockResolvedValue(undefined);
    useWorkspaceViewerStore.setState({
      fileDrafts: { "src/file.ts": { content: "draft" } },
    });
    useWorkspaceViewerStore.getState().selectFile("src/file.ts");
    useWorkspaceViewerStore
      .getState()
      .setLoadedFileContent("src/file.ts", "disk");
    useWorkspaceViewerStore.getState().setFileContent("draft");
    const onOpenFile = vi.fn();
    render(
      <TestHarness
        entry={{ name: "file.ts", path: "src/file.ts", kind: "file" }}
        explorerPath="archive"
        onOpenFile={onOpenFile}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Cut" }));
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Paste" }));

    await vi.waitFor(() =>
      expect(useWorkspaceViewerStore.getState().selectedFilePath).toBe(
        "archive/file.ts"
      )
    );
    expect(apiMocks.workspaceMoveEntry).toHaveBeenCalledWith({
      sourcePath: "src/file.ts",
      destDir: "archive",
    });
    expect(useWorkspaceViewerStore.getState().fileDrafts).toEqual({
      "archive/file.ts": { content: "draft" },
    });
    expect(onOpenFile).toHaveBeenCalledWith("archive/file.ts");
  });
});

describe("useWorkspaceExplorerContextMenu copy path", () => {
  const entry: WorkspaceEntry = {
    name: "file.ts",
    path: "src/file.ts",
    kind: "file",
  };
  const writeText = vi.fn(() => Promise.resolve());

  beforeEach(() => {
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    useSettingsStore
      .getState()
      .updateGlobalSetting("workspaceRoot", "/home/me/project");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    useSettingsStore.getState().updateGlobalSetting("workspaceRoot", "");
    useSettingsStore.getState().updateGlobalSetting("isMultiRoot", false);
  });

  it.each([
    ["Copy Path", "/home/me/project/src/file.ts"],
    ["Copy Relative Path", "src/file.ts"],
  ])("%s copies %s", (label, expected) => {
    render(<TestHarness entry={entry} />);
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    fireEvent.click(screen.getByRole("menuitem", { name: label }));
    expect(writeText).toHaveBeenCalledWith(expected);
  });

  it("offers only the relative path in a multi-root workspace", () => {
    useSettingsStore.getState().updateGlobalSetting("isMultiRoot", true);
    render(<TestHarness entry={entry} />);
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy Path" }));
    expect(writeText).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Copy Relative Path" })
    );
    expect(writeText).toHaveBeenCalledWith("src/file.ts");
  });
});

describe("useWorkspaceExplorerContextMenu outside the workspace", () => {
  function ExternalHarness() {
    const { openContextMenu, explorerContextMenuPortal } =
      useWorkspaceExplorerContextMenu({
        explorerPath: "/tmp/scratch",
        isRootsList: false,
        isExternalListing: true,
        onRefresh: vi.fn(),
        onOpenFile: vi.fn(),
        onViewFileHistory,
      });
    const entry: WorkspaceEntry = {
      name: "my flow.ctrlyoke.yaml",
      path: "/tmp/scratch/my flow.ctrlyoke.yaml",
      kind: "file",
    };
    return (
      <>
        <button onClick={() => openContextMenu(20, 20, entry)}>
          Open menu
        </button>
        {explorerContextMenuPortal}
      </>
    );
  }

  it("offers the path and the reference, as a quoted absolute path", () => {
    render(<ExternalHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));

    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent?.trim())
    ).toEqual(["Copy Path", "Add File to ctrlyoke"]);
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Add File to ctrlyoke" })
    );

    expect(
      useEditorStore.getState().pendingPromptEditorInserts.slice(-1)[0]
        ?.references
    ).toEqual(['@"/tmp/scratch/my flow.ctrlyoke.yaml"']);
  });
});
