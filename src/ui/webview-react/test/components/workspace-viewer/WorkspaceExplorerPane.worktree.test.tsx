import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceExplorerPane } from "@components/workspace-viewer/WorkspaceExplorerPane";
import { useSettingsStore } from "@store/settingsStore";
import { useWorkspaceViewerStore } from "@store/workspaceViewerStore";
import { HOSTED_WORKSPACE_FILE_CHANGED_EVENT } from "@/types/messages";

const mocks = vi.hoisted(() => ({
  postMessage: vi.fn(),
  workspaceFile: vi.fn(),
  workspaceTree: vi.fn(),
  workspaceFileWatch: vi.fn(),
  workspaceStatus: vi.fn(),
}));

vi.mock("@utils/hostedApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@utils/hostedApi")>()),
  workspaceFile: mocks.workspaceFile,
  workspaceTree: mocks.workspaceTree,
  workspaceFileWatch: mocks.workspaceFileWatch,
  workspaceStatus: mocks.workspaceStatus,
}));
vi.mock("@hooks/useVsCodeApi", () => ({
  useVsCodeApi: () => ({ postMessage: mocks.postMessage }),
}));
vi.mock("@hooks/useMediaQuery", () => ({
  useIsMobile: () => false,
  useIsCoarsePointer: () => false,
}));
vi.mock("@components/workspace-viewer/WorkspaceFileEditor", () => ({
  WorkspaceFileEditor: () => <div data-testid="file-editor" />,
}));
vi.mock("@components/output/MarkdownText", () => ({
  MarkdownText: () => <div data-testid="preview" />,
}));

// jsdom has no layout, so the virtualized list would render no rows.
vi.mock("@components/shared", () => ({
  VirtualizedPagedList: (props: {
    totalCount: number;
    getItem: (index: number) => unknown;
    renderItem: (item: unknown) => React.ReactNode;
  }) => (
    <>
      {Array.from({ length: props.totalCount }, (_, index) => {
        const item = props.getItem(index);
        return item ? <div key={index}>{props.renderItem(item)}</div> : null;
      })}
    </>
  ),
}));

const WORKTREE = "/home/me/state/worktrees/lane";
const FILE = `${WORKTREE}/note.md`;
const CHANGES = ["Cut", "Copy", "Paste", "View File History", "Delete"];

/** `external` is the server's word; the path is absolute either way. */
function serve(external: boolean) {
  mocks.workspaceTree.mockImplementation(async ({ path }) => {
    const outside = path.startsWith("/");
    const entries = outside
      ? [{ name: "note.md", path: FILE, kind: "file" }]
      : [];
    return {
      listingId: `listing:${path}`,
      pageSize: 100,
      entries,
      path,
      parentPath: path === "src" ? "" : null,
      rootLabel: "workspace",
      isGitRepo: false,
      isRootsList: false,
      totalEntries: entries.length,
      offset: 0,
      ...(outside && external
        ? { external: true, externalRootPath: WORKTREE }
        : {}),
    };
  });
  mocks.workspaceFile.mockImplementation(async (path: string) => ({
    path,
    content: "text",
    modifiedAt: 1,
    ...(external && path.startsWith("/")
      ? { external: true, parentListable: true }
      : {}),
  }));
}

async function open(path: string) {
  await act(async () => {
    useWorkspaceViewerStore.getState().openToFile(path);
  });
}

const button = (name: string) => screen.queryByRole("button", { name });
const menuLabels = () =>
  screen.queryAllByRole("menuitem").map((item) => item.textContent?.trim());

function openEntryMenu() {
  fireEvent.contextMenu(screen.getByRole("listitem").firstElementChild!);
}

beforeEach(() => {
  vi.clearAllMocks();
  useWorkspaceViewerStore.getState().reset();
  useSettingsStore
    .getState()
    .updateGlobalSetting("workspaceRoot", "/workspace/project");
  mocks.workspaceFileWatch.mockResolvedValue(undefined);
  mocks.workspaceStatus.mockResolvedValue({ files: [] });
});

describe("WorkspaceExplorerPane runtime worktrees", () => {
  it("offers every action for an absolute path that is not external", async () => {
    serve(false);
    render(<WorkspaceExplorerPane />);

    await open(FILE);

    expect(button("Add File to ctrlyoke")).toBeInTheDocument();
    expect(button("View File History")).toBeInTheDocument();
    expect(button("Delete")).toBeInTheDocument();
    expect(button("Sync explorer to open file")).toBeEnabled();

    openEntryMenu();
    for (const label of [...CHANGES, "Add File to ctrlyoke"]) {
      expect(menuLabels()).toContain(label);
    }
  });

  it("offers none of the refused actions for an external one", async () => {
    serve(true);
    render(<WorkspaceExplorerPane />);

    await open(FILE);

    expect(button("Add File to ctrlyoke")).toBeInTheDocument();
    expect(button("View File History")).not.toBeInTheDocument();
    expect(button("Delete")).not.toBeInTheDocument();

    openEntryMenu();
    expect(menuLabels()).toEqual(["Copy Path", "Add File to ctrlyoke"]);
  });

  it("goes back from the top of a worktree to the last workspace folder", async () => {
    serve(false);
    render(<WorkspaceExplorerPane />);
    await open("src/a.ts");

    await open(FILE);
    expect(useWorkspaceViewerStore.getState().explorerPath).toBe(WORKTREE);
    expect(useWorkspaceViewerStore.getState().lastWorkspaceExplorerPath).toBe(
      "src"
    );

    await act(async () => {
      fireEvent.click(button("Go to parent directory")!);
    });

    expect(useWorkspaceViewerStore.getState().explorerPath).toBe("src");
  });
});

describe("WorkspaceExplorerPane before the server has answered", () => {
  it("offers no refused action while an outside file loads", async () => {
    serve(false);
    mocks.workspaceFile.mockReturnValue(new Promise(() => {}));
    render(<WorkspaceExplorerPane />);

    await open(FILE);

    expect(button("Add File to ctrlyoke")).not.toBeInTheDocument();
    expect(button("View File History")).not.toBeInTheDocument();
    expect(button("Delete")).not.toBeInTheDocument();
    expect(button("Sync explorer to open file")).toBeDisabled();
  });

  it("keeps the actions of a workspace file while it loads", async () => {
    serve(false);
    mocks.workspaceFile.mockReturnValue(new Promise(() => {}));
    render(<WorkspaceExplorerPane />);

    await open("src/a.ts");

    expect(button("View File History")).toBeInTheDocument();
    expect(button("Delete")).toBeInTheDocument();
  });

  it("offers no refused action for a missing outside file, and no trust", async () => {
    serve(true);
    mocks.workspaceFile.mockResolvedValue({
      path: FILE,
      content: "",
      readOnly: true,
      reason: "File not found",
      external: true,
    });
    render(<WorkspaceExplorerPane />);

    await open(FILE);

    expect(screen.getByRole("status")).toHaveTextContent("File not found");
    expect(button("View File History")).not.toBeInTheDocument();
    expect(button("Delete")).not.toBeInTheDocument();
    expect(mocks.postMessage).not.toHaveBeenCalled();
  });
});

describe("WorkspaceExplorerPane read-only notice", () => {
  /** The notice has its own row above the box the editor and preview fill. */
  function expectNoticeAboveContent() {
    const notice = screen.getByRole("status");
    const content = screen
      .getByTestId("file-editor")
      .closest("[role=presentation]")!.parentElement!;
    expect(notice.nextElementSibling).toBe(content);
    expect(notice).not.toHaveClass("absolute");
    expect(notice.parentElement).toHaveClass("flex-col");
  }

  const readOnly = {
    path: "notes.md",
    content: "# title",
    modifiedAt: 2,
    readOnly: true,
    reason: "Contains secrets",
  };

  it("sits above the editor", async () => {
    serve(false);
    mocks.workspaceFile.mockResolvedValue(readOnly);
    render(<WorkspaceExplorerPane />);

    await open("notes.md");

    expectNoticeAboveContent();
  });

  it("sits above the editor when a previewed file turns read-only, keeping the editor mounted", async () => {
    serve(false);
    render(<WorkspaceExplorerPane />);
    await open("notes.md");
    const editor = screen.getByTestId("file-editor");

    fireEvent.click(button("Preview file")!);
    expect(screen.getByTestId("preview")).toBeInTheDocument();
    expect(screen.getByTestId("file-editor")).toBe(editor);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    mocks.workspaceFile.mockResolvedValue(readOnly);
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent(HOSTED_WORKSPACE_FILE_CHANGED_EVENT, {
          detail: { path: "notes.md", modifiedAt: 2 },
        })
      );
    });

    // A read-only file has no preview, so the editor is what shows.
    expect(screen.queryByTestId("preview")).not.toBeInTheDocument();
    expectNoticeAboveContent();
  });
});
