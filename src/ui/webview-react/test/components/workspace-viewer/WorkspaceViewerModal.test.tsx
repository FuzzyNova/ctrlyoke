/**
 * Tests for WorkspaceViewerModal.
 *
 * WorkspaceViewerModal depends on:
 *   - workspaceViewerStore (isOpen, activeTab, fileDirty, etc.)
 *   - WorkspaceExplorerPane (pane sub-component — stubbed)
 *   - WorkspaceSourceControlPane (pane sub-component — stubbed)
 *   - WorkspaceSearchPane (pane sub-component — stubbed)
 *   - WorkspaceViewerHeader (header with tab buttons + close)
 *
 * Strategy: stub all heavy sub-components and hostedApi, preset store state,
 * render, and assert modal visibility / tab switching / close-guard behavior.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkspaceViewerModal } from "@components/workspace-viewer/WorkspaceViewerModal";
import { useSettingsStore } from "@store/settingsStore";
import { useWorkspaceViewerStore } from "@store/workspaceViewerStore";

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

// Stub both content panes so they don't kick off API calls on mount.
vi.mock("@components/workspace-viewer/WorkspaceExplorerPane", () => ({
  WorkspaceExplorerPane: () => (
    <div data-testid="explorer-pane">ExplorerPane</div>
  ),
}));

vi.mock("@components/workspace-viewer/WorkspaceSourceControlPane", () => ({
  WorkspaceSourceControlPane: () => (
    <div data-testid="source-control-pane">SourceControlPane</div>
  ),
}));

vi.mock("@components/workspace-viewer/WorkspaceSearchPane", () => ({
  WorkspaceSearchPane: () => <div data-testid="search-pane">SearchPane</div>,
}));

// ---------------------------------------------------------------------------
// Store reset
// ---------------------------------------------------------------------------

beforeEach(() => {
  useWorkspaceViewerStore.getState().reset();
  useSettingsStore.getState().updateGlobalSetting("workspaceRoot", "");
});

// ---------------------------------------------------------------------------
// Visibility
// ---------------------------------------------------------------------------

describe("WorkspaceViewerModal — visibility", () => {
  it("renders nothing when isOpen is false", () => {
    render(<WorkspaceViewerModal />);

    expect(screen.queryByText("ctrlyoke Workspace")).not.toBeInTheDocument();
  });

  it("renders the modal when isOpen is true", () => {
    useWorkspaceViewerStore.setState({ isOpen: true });
    render(<WorkspaceViewerModal />);

    expect(screen.getByTestId("workspace-name")).toBeInTheDocument();
    // Text grows on a touchscreen across the viewer, and the title bar's
    // icons grow with it.
    expect(
      screen.getByTestId("workspace-name").closest(".cy-touch-text")
    ).not.toBeNull();
    expect(
      screen.getByTestId("workspace-name").closest(".cy-touch-toolbar")
    ).not.toBeNull();
  });

  it("shows the explorer pane by default", () => {
    useWorkspaceViewerStore.setState({ isOpen: true });
    render(<WorkspaceViewerModal />);

    expect(screen.getByTestId("explorer-pane")).toBeInTheDocument();
    expect(screen.queryByTestId("source-control-pane")).not.toBeInTheDocument();
  });

  it("keeps rendering when reopened before the close animation timer fires", () => {
    vi.useFakeTimers();
    try {
      useWorkspaceViewerStore.setState({ isOpen: true });
      render(<WorkspaceViewerModal />);

      act(() => {
        useWorkspaceViewerStore.getState().close();
      });
      act(() => {
        useWorkspaceViewerStore.getState().open();
      });
      act(() => {
        vi.advanceTimersByTime(221);
      });

      expect(screen.getByTestId("workspace-name")).toBeInTheDocument();
      expect(useWorkspaceViewerStore.getState().isOpen).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

// ---------------------------------------------------------------------------
// Tab switching
// ---------------------------------------------------------------------------

describe("WorkspaceViewerModal — tabs", () => {
  it("switches to the Source Control pane when tab is clicked", async () => {
    const user = userEvent.setup();
    useWorkspaceViewerStore.setState({ isOpen: true });
    render(<WorkspaceViewerModal />);

    const scTab = screen.getByRole("tab", { name: /source control/i });
    await user.click(scTab);

    expect(screen.getByTestId("source-control-pane")).toBeInTheDocument();
    expect(screen.queryByTestId("explorer-pane")).not.toBeInTheDocument();
  });

  it("switches back to explorer pane when Explorer tab is clicked", async () => {
    const user = userEvent.setup();
    useWorkspaceViewerStore.setState({
      isOpen: true,
      activeTab: "sourceControl",
    });
    render(<WorkspaceViewerModal />);

    const explorerTab = screen.getByRole("tab", { name: /explorer/i });
    await user.click(explorerTab);

    expect(screen.getByTestId("explorer-pane")).toBeInTheDocument();
    expect(screen.queryByTestId("source-control-pane")).not.toBeInTheDocument();
  });

  it("switches to the Search pane when the Search tab is clicked", async () => {
    const user = userEvent.setup();
    useWorkspaceViewerStore.setState({ isOpen: true });
    render(<WorkspaceViewerModal />);

    await user.click(screen.getByRole("tab", { name: /search/i }));

    expect(useWorkspaceViewerStore.getState().activeTab).toBe("search");
    expect(screen.getByTestId("search-pane")).toBeInTheDocument();
    expect(screen.queryByTestId("explorer-pane")).not.toBeInTheDocument();
  });

  it("marks the active tab with aria-selected=true", () => {
    useWorkspaceViewerStore.setState({
      isOpen: true,
      activeTab: "sourceControl",
    });
    render(<WorkspaceViewerModal />);

    const scTab = screen.getByRole("tab", { name: /source control/i });
    const explorerTab = screen.getByRole("tab", { name: /explorer/i });
    expect(scTab).toHaveAttribute("aria-selected", "true");
    expect(explorerTab).toHaveAttribute("aria-selected", "false");
  });
});

// ---------------------------------------------------------------------------
// Header title
// ---------------------------------------------------------------------------

describe("WorkspaceViewerModal — header title", () => {
  it("shows the selected explorer file name and path in the header", () => {
    useWorkspaceViewerStore.setState({
      isOpen: true,
      selectedFilePath: "src/index.ts",
      fileDirty: true,
    });
    useSettingsStore
      .getState()
      .updateGlobalSetting("workspaceRoot", "C:\\dev\\ctrlyoke");

    render(<WorkspaceViewerModal />);

    expect(screen.getByText("index.ts")).toBeInTheDocument();
    expect(screen.getByText("ctrlyoke/src/index.ts")).toBeInTheDocument();
    expect(screen.getByTitle("Unsaved changes")).toBeInTheDocument();
  });

  it("shows the selected source-control diff file name and path in the header", () => {
    useWorkspaceViewerStore.setState({
      isOpen: true,
      activeTab: "sourceControl",
      selectedDiffPath: "src/fileA.ts",
    });
    useSettingsStore
      .getState()
      .updateGlobalSetting("workspaceRoot", "C:\\dev\\ctrlyoke");

    render(<WorkspaceViewerModal />);

    expect(screen.getByText("fileA.ts")).toBeInTheDocument();
    expect(screen.getByText("ctrlyoke/src/fileA.ts")).toBeInTheDocument();
  });

  it("names the commit and its file count while a ref diff is shown", () => {
    useWorkspaceViewerStore.setState({
      isOpen: true,
      activeTab: "sourceControl",
      selectedDiffPath: "src/fileA.ts",
      diffTitle: { label: "Commit abc1234", fileCount: 3 },
    });

    render(<WorkspaceViewerModal />);

    expect(screen.getByTestId("workspace-name")).toHaveTextContent(
      "Commit abc1234"
    );
    expect(screen.getByText("3 files")).toBeInTheDocument();
  });

  it("names the file and its path while its history is shown", () => {
    useWorkspaceViewerStore.setState({
      isOpen: true,
      activeTab: "sourceControl",
      fileHistoryActive: true,
      fileHistoryPath: "src/fileA.ts",
      diffTitle: { label: "Commit abc1234", fileCount: 3 },
    });
    useSettingsStore
      .getState()
      .updateGlobalSetting("workspaceRoot", "C:\\dev\\ctrlyoke");

    render(<WorkspaceViewerModal />);

    expect(screen.getByTestId("workspace-name")).toHaveTextContent(
      "File History: fileA.ts"
    );
    expect(screen.getByText("ctrlyoke/src/fileA.ts")).toBeInTheDocument();
  });

  it("normalizes a Windows path when the drive letter casing differs", () => {
    useWorkspaceViewerStore.setState({
      isOpen: true,
      selectedFilePath: "c:/dev/ctrlyoke/src/index.ts",
    });
    useSettingsStore
      .getState()
      .updateGlobalSetting("workspaceRoot", "C:\\dev\\ctrlyoke");

    render(<WorkspaceViewerModal />);

    expect(screen.getByText("ctrlyoke/src/index.ts")).toBeInTheDocument();
  });

  it.each([
    ["a Windows drive path", "D:/scratch/shot.png", false],
    ["the user settings file", "~/.ctrlyoke/settings.json", true],
    ["an absolute path under the user's home", "/Users/me/a.txt", true],
  ])("shows %s without the workspace name", (_name, path, external) => {
    useWorkspaceViewerStore.setState({
      isOpen: true,
      selectedFilePath: path,
      selectedFileExternal: external,
    });
    useSettingsStore
      .getState()
      .updateGlobalSetting("workspaceRoot", "C:\\dev\\ctrlyoke");

    render(<WorkspaceViewerModal />);

    expect(screen.getByText(path)).toBeInTheDocument();
  });

  it("shows an absolute path outside the workspace as it is", () => {
    useWorkspaceViewerStore.setState({
      isOpen: true,
      selectedFilePath: "/tmp/other/file.ts",
    });
    useSettingsStore
      .getState()
      .updateGlobalSetting("workspaceRoot", "/workspace/project");

    render(<WorkspaceViewerModal />);

    expect(screen.getByText("/tmp/other/file.ts")).toBeInTheDocument();
  });

  it("does not prefix an already-relative path when no workspace name is set", () => {
    useWorkspaceViewerStore.setState({
      isOpen: true,
      selectedFilePath: "src/index.ts",
    });

    render(<WorkspaceViewerModal />);

    expect(screen.getByText("src/index.ts")).toBeInTheDocument();
  });

  it("does not show a selected explorer file while the Search tab is active", () => {
    useWorkspaceViewerStore.setState({
      isOpen: true,
      activeTab: "search",
      selectedFilePath: "src/index.ts",
    });

    render(<WorkspaceViewerModal />);

    expect(
      screen.getByText("Workspace: ctrlyoke Workspace")
    ).toBeInTheDocument();
    expect(screen.queryByText("index.ts")).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Close button — clean file
// ---------------------------------------------------------------------------

describe("WorkspaceViewerModal — close (no dirty file)", () => {
  it("closes the modal when close button is clicked without a dirty file", async () => {
    const user = userEvent.setup();
    useWorkspaceViewerStore.setState({ isOpen: true, fileDirty: false });
    render(<WorkspaceViewerModal />);

    await user.click(
      screen.getByRole("button", { name: /close workspace viewer/i })
    );

    expect(useWorkspaceViewerStore.getState().isOpen).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Close button — dirty file keeps cached changes
// ---------------------------------------------------------------------------

describe("WorkspaceViewerModal — close (dirty file)", () => {
  it("closes immediately and leaves dirty editor state cached", async () => {
    const user = userEvent.setup();
    useWorkspaceViewerStore.setState({
      isOpen: true,
      fileDirty: true,
      selectedFilePath: "src/index.ts",
      fileContent: "changed",
      originalFileContent: "original",
    });
    render(<WorkspaceViewerModal />);

    await user.click(
      screen.getByRole("button", { name: /close workspace viewer/i })
    );

    expect(useWorkspaceViewerStore.getState().isOpen).toBe(false);
    expect(useWorkspaceViewerStore.getState().fileContent).toBe("changed");
    expect(useWorkspaceViewerStore.getState().fileDirty).toBe(true);
  });
});

describe("workspaceViewerStore — file read-only state", () => {
  it("setFileReadOnly(true) sets fileReadOnly and reason", () => {
    useWorkspaceViewerStore.getState().setFileReadOnly(true, "Binary file");

    const state = useWorkspaceViewerStore.getState();
    expect(state.fileReadOnly).toBe(true);
    expect(state.fileReadOnlyReason).toBe("Binary file");
  });

  it("setFileReadOnly(false) clears fileReadOnlyReason", () => {
    useWorkspaceViewerStore.setState({
      fileReadOnly: true,
      fileReadOnlyReason: "Binary file",
    });

    useWorkspaceViewerStore.getState().setFileReadOnly(false);

    expect(useWorkspaceViewerStore.getState().fileReadOnly).toBe(false);
    expect(
      useWorkspaceViewerStore.getState().fileReadOnlyReason
    ).toBeUndefined();
  });

  it("selectFile resets fileReadOnly state", () => {
    useWorkspaceViewerStore.setState({
      fileReadOnly: true,
      fileReadOnlyReason: "Path not allowed",
    });

    useWorkspaceViewerStore.getState().selectFile("src/index.ts");

    expect(useWorkspaceViewerStore.getState().fileReadOnly).toBe(false);
    expect(
      useWorkspaceViewerStore.getState().fileReadOnlyReason
    ).toBeUndefined();
  });

  it("clearFile resets fileReadOnly state", () => {
    useWorkspaceViewerStore.setState({
      fileReadOnly: true,
      fileReadOnlyReason: "File not found",
    });

    useWorkspaceViewerStore.getState().clearFile();

    expect(useWorkspaceViewerStore.getState().fileReadOnly).toBe(false);
    expect(
      useWorkspaceViewerStore.getState().fileReadOnlyReason
    ).toBeUndefined();
  });
});

describe("workspaceViewerStore — save state", () => {
  it("markFileSaved clears dirty state after a successful save", () => {
    useWorkspaceViewerStore.setState({
      selectedFilePath: "src/index.ts",
      fileContent: "updated",
      originalFileContent: "original",
      fileDirty: true,
    });

    useWorkspaceViewerStore.getState().markFileSaved("src/index.ts", "updated");

    const state = useWorkspaceViewerStore.getState();
    expect(state.fileContent).toBe("updated");
    expect(state.originalFileContent).toBe("updated");
    expect(state.fileDirty).toBe(false);
  });
});

describe("workspaceViewerStore — cached file drafts", () => {
  it("caches dirty content per file", () => {
    useWorkspaceViewerStore.getState().selectFile("src/index.ts");
    useWorkspaceViewerStore
      .getState()
      .setLoadedFileContent("src/index.ts", "original");

    useWorkspaceViewerStore.getState().setFileContent("changed");

    const state = useWorkspaceViewerStore.getState();
    expect(state.fileDirty).toBe(true);
    expect(state.fileDrafts["src/index.ts"]?.content).toBe("changed");
  });

  it("reopens a file with its cached dirty content after loading disk content", () => {
    useWorkspaceViewerStore.setState({
      fileDrafts: { "src/index.ts": { content: "changed" } },
    });

    useWorkspaceViewerStore.getState().selectFile("src/index.ts");
    useWorkspaceViewerStore
      .getState()
      .setLoadedFileContent("src/index.ts", "original");

    const state = useWorkspaceViewerStore.getState();
    expect(state.fileContent).toBe("changed");
    expect(state.originalFileContent).toBe("original");
    expect(state.fileDirty).toBe(true);
  });

  it("clears the cached draft after saving", () => {
    useWorkspaceViewerStore.setState({
      selectedFilePath: "src/index.ts",
      fileContent: "changed",
      originalFileContent: "original",
      fileDirty: true,
      fileDrafts: { "src/index.ts": { content: "changed" } },
    });

    useWorkspaceViewerStore.getState().markFileSaved("src/index.ts", "changed");

    expect(useWorkspaceViewerStore.getState().fileDirty).toBe(false);
    expect(
      useWorkspaceViewerStore.getState().fileDrafts["src/index.ts"]
    ).toBeUndefined();
  });

  it("clears the cached draft when discarding back to disk content", () => {
    useWorkspaceViewerStore.setState({
      selectedFilePath: "src/index.ts",
      fileContent: "changed",
      originalFileContent: "original",
      fileDirty: true,
      fileDrafts: { "src/index.ts": { content: "changed" } },
    });

    useWorkspaceViewerStore.getState().discardFileDraft("src/index.ts", "disk");

    const state = useWorkspaceViewerStore.getState();
    expect(state.fileContent).toBe("disk");
    expect(state.originalFileContent).toBe("disk");
    expect(state.fileDirty).toBe(false);
    expect(state.fileDrafts["src/index.ts"]).toBeUndefined();
  });
});

describe("workspaceViewerStore — diff state", () => {
  it("clearDiff resets the selected diff and payload", () => {
    useWorkspaceViewerStore.setState({
      selectedDiffPath: "src/fileA.ts",
      diffOldContent: "before",
      diffNewContent: "after",
      diffLanguage: "typescript",
      diffKind: "modified",
      diffLoading: true,
    });

    useWorkspaceViewerStore.getState().clearDiff();

    const state = useWorkspaceViewerStore.getState();
    expect(state.selectedDiffPath).toBeNull();
    expect(state.diffOldContent).toBe("");
    expect(state.diffNewContent).toBe("");
    expect(state.diffLanguage).toBeUndefined();
    expect(state.diffKind).toBeNull();
    expect(state.diffLoading).toBe(false);
  });

  it("setSourceControlFiles clears the diff when the selected file disappears", () => {
    useWorkspaceViewerStore.setState({
      selectedDiffPath: "src/fileA.ts",
      diffOldContent: "before",
      diffNewContent: "after",
      diffLanguage: "typescript",
      diffKind: "modified",
    });

    useWorkspaceViewerStore.getState().setSourceControlFiles([
      {
        path: "src/fileB.ts",
        stagedStatus: "M",
        unstagedStatus: null,
        kind: "modified",
      },
    ]);

    const state = useWorkspaceViewerStore.getState();
    expect(state.selectedDiffPath).toBeNull();
    expect(state.diffOldContent).toBe("");
    expect(state.diffNewContent).toBe("");
    expect(state.diffLanguage).toBeUndefined();
    expect(state.diffKind).toBeNull();
  });
});
