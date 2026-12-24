import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceExplorerPane } from "@components/workspace-viewer/WorkspaceExplorerPane";
import { useSettingsStore } from "@store/settingsStore";
import { useWorkspaceViewerStore } from "@store/workspaceViewerStore";
import {
  HOSTED_WORKSPACE_FILE_CHANGED_EVENT,
  MESSAGE_TYPES,
} from "@/types/messages";
import { resendPendingExternalFileAccessRequests } from "@utils/externalFileAccess";

const mocks = vi.hoisted(() => ({
  postMessage: vi.fn(),
  workspaceSaveFile: vi.fn(),
  workspaceFile: vi.fn(),
  workspaceTree: vi.fn(),
  workspaceFileWatch: vi.fn(),
  workspaceStatus: vi.fn(),
  editor: vi.fn(),
}));

vi.mock("@utils/hostedApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@utils/hostedApi")>()),
  workspaceSaveFile: mocks.workspaceSaveFile,
  workspaceFile: mocks.workspaceFile,
  workspaceTree: mocks.workspaceTree,
  workspaceFileWatch: mocks.workspaceFileWatch,
  workspaceStatus: mocks.workspaceStatus,
}));
vi.mock("@hooks/useVsCodeApi", () => ({
  useVsCodeApi: () => ({ postMessage: mocks.postMessage }),
}));
vi.mock("@hooks/useMediaQuery", () => ({ useIsMobile: () => false }));
vi.mock("@hooks/useWorkspaceEditorContextMenu", () => ({
  useWorkspaceEditorContextMenu: () => ({
    openContextMenu: vi.fn(),
    editorContextMenuPortal: null,
    editorLongPressHandlers: {},
  }),
}));
vi.mock("@components/workspace-viewer/WorkspaceFileEditor", () => ({
  WorkspaceFileEditor: (props: {
    content: string;
    readOnly: boolean;
    external: boolean;
    pendingSelection: { startLine: number; endLine: number } | null;
  }) => {
    mocks.editor(props);
    return <div data-testid="file-editor">{props.content}</div>;
  },
}));
vi.mock("@components/output/MarkdownText", () => ({
  MarkdownText: () => <div />,
}));

const FILE = "/private/tmp/scratch/note.txt";
const FOLDER = "/private/tmp/scratch";

const refused = {
  path: FILE,
  content: "",
  readOnly: true,
  reason: "Path is not allowed",
  external: true,
  approvalRequired: true,
};
const openedOnce = {
  path: FILE,
  content: "scratch",
  modifiedAt: 1,
  readOnly: true,
  reason: "Opened once, so it is read-only",
  external: true,
  parentListable: false,
};
const trusted = {
  path: FILE,
  content: "scratch",
  modifiedAt: 1,
  external: true,
  parentListable: true,
};

function listing(path: string, parentPath: string | null) {
  const external = path.startsWith("/");
  return {
    listingId: `listing:${path}`,
    pageSize: 100,
    entries: [],
    path,
    parentPath,
    rootLabel: "workspace",
    isGitRepo: false,
    isRootsList: false,
    totalEntries: 0,
    offset: 0,
    ...(external ? { external: true, externalRootPath: FOLDER } : {}),
  };
}

const listedPaths = () =>
  mocks.workspaceTree.mock.calls.map(([request]) => request.path);
const accessRequests = () =>
  mocks.postMessage.mock.calls
    .map(([message]) => message)
    .filter(
      (message) => message.type === MESSAGE_TYPES.REQUEST_EXTERNAL_FILE_ACCESS
    );

async function answer(granted: boolean) {
  const { requestId } = accessRequests().slice(-1)[0]!;
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          type: MESSAGE_TYPES.EXTERNAL_FILE_ACCESS_RESULT,
          requestId,
          granted,
        },
      })
    );
  });
}

async function open(path: string, startLine?: number, endLine?: number) {
  await act(async () => {
    useWorkspaceViewerStore.getState().openToFile(path, startLine, endLine);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  useWorkspaceViewerStore.getState().reset();
  useSettingsStore
    .getState()
    .updateGlobalSetting("workspaceRoot", "/workspace/project");
  mocks.workspaceTree.mockImplementation(async (request: { path: string }) =>
    listing(request.path, request.path === "src" ? "" : null)
  );
  mocks.workspaceFileWatch.mockResolvedValue(undefined);
  mocks.workspaceStatus.mockResolvedValue({ files: [] });
});

describe("WorkspaceExplorerPane approval offer", () => {
  it("loads the file again once granted, keeping the line selection", async () => {
    mocks.workspaceFile
      .mockResolvedValueOnce(refused)
      .mockResolvedValueOnce(openedOnce);
    render(<WorkspaceExplorerPane />);

    await open(FILE, 3, 5);

    expect(screen.getByText("Path is not allowed")).toBeInTheDocument();
    expect(screen.queryByTestId("file-editor")).not.toBeInTheDocument();
    expect(accessRequests()).toEqual([expect.objectContaining({ path: FILE })]);

    await answer(true);

    expect(screen.getByTestId("file-editor")).toHaveTextContent("scratch");
    expect(mocks.editor).toHaveBeenLastCalledWith(
      expect.objectContaining({
        readOnly: true,
        external: true,
        pendingSelection: expect.objectContaining({
          startLine: 3,
          endLine: 5,
        }),
      })
    );
    await waitFor(() =>
      expect(mocks.workspaceFileWatch).toHaveBeenLastCalledWith(FILE)
    );
    // Its folder is not trusted, so the list never asked for it.
    expect(listedPaths()).not.toContain(FOLDER);
    expect(
      screen.queryByRole("button", { name: "Add File to ctrlyoke" })
    ).not.toBeInTheDocument();
  });

  it("keeps the refusal when the offer is turned down", async () => {
    mocks.workspaceFile.mockResolvedValue(refused);
    render(<WorkspaceExplorerPane />);

    await open(FILE);
    await answer(false);

    expect(screen.getByText("Path is not allowed")).toBeInTheDocument();
    expect(mocks.workspaceFile).toHaveBeenCalledTimes(1);
    expect(listedPaths()).not.toContain(FOLDER);
  });

  it("does not ask again when the reload is refused too", async () => {
    mocks.workspaceFile.mockResolvedValue(refused);
    render(<WorkspaceExplorerPane />);

    await open(FILE);
    await answer(true);

    expect(mocks.workspaceFile).toHaveBeenCalledTimes(2);
    expect(accessRequests()).toHaveLength(1);
    expect(screen.getByText("Path is not allowed")).toBeInTheDocument();
  });

  it("drops the answer when another file has been opened", async () => {
    mocks.workspaceFile.mockImplementation(async (path: string) =>
      path === FILE ? refused : { path, content: "other", modifiedAt: 2 }
    );
    render(<WorkspaceExplorerPane />);

    await open(FILE);
    await open("src/b.ts");
    await answer(true);

    expect(mocks.workspaceFile).toHaveBeenCalledTimes(2);
    expect(useWorkspaceViewerStore.getState().selectedFilePath).toBe(
      "src/b.ts"
    );
    expect(screen.getByTestId("file-editor")).toHaveTextContent("other");
  });

  it("asks once for a path already being asked about, and again after a reconnect", async () => {
    mocks.workspaceFile.mockResolvedValue(refused);
    render(<WorkspaceExplorerPane />);

    await open(FILE);
    await open(FILE);
    expect(accessRequests()).toHaveLength(1);

    resendPendingExternalFileAccessRequests();

    expect(accessRequests()).toHaveLength(2);
    expect(accessRequests()[1]).toEqual(accessRequests()[0]);
  });
});

describe("WorkspaceExplorerPane external files", () => {
  it("lists a trusted folder and returns to the last workspace folder", async () => {
    mocks.workspaceFile.mockImplementation(async (path: string) =>
      path === FILE ? trusted : { path, content: "code", modifiedAt: 2 }
    );
    render(<WorkspaceExplorerPane />);
    await open("src/a.ts");

    await open(FILE);

    await waitFor(() => expect(listedPaths().slice(-1)[0]).toBe(FOLDER));
    expect(accessRequests()).toHaveLength(0);
    expect(
      screen.getByText("scratch", { selector: "span" })
    ).toBeInTheDocument();
    // Ancestors outside the trusted folder are not selectable.
    expect(
      screen.queryByRole("button", { name: "private" })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Sync explorer to open file" })
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Add File to ctrlyoke" })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "View File History" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Delete" })
    ).not.toBeInTheDocument();

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Go to parent directory" })
      );
    });

    expect(listedPaths().slice(-1)[0]).toBe("src");
  });

  it("stays in the workspace folder for a file whose folder cannot be listed", async () => {
    mocks.workspaceFile.mockImplementation(async (path: string) =>
      path === FILE ? openedOnce : { path, content: "code", modifiedAt: 2 }
    );
    render(<WorkspaceExplorerPane />);
    await open("src/a.ts");

    await open(FILE);

    expect(listedPaths().slice(-1)[0]).toBe("src");
    expect(
      screen.getByRole("button", { name: "Sync explorer to open file" })
    ).toBeDisabled();
  });

  describe("through a workspace link that leads out", () => {
    const LINK = "docs-link";
    const goBack = () =>
      screen.getByRole("button", { name: "Go to parent directory" });

    it("lists the trusted folder, and Back returns to the last workspace folder", async () => {
      mocks.workspaceTree.mockImplementation(
        async (request: { path: string }) =>
          listing(request.path === LINK ? FOLDER : request.path, null)
      );
      mocks.workspaceFile.mockImplementation(async (path: string) =>
        path.startsWith(LINK) ? trusted : { path, content: "code" }
      );
      render(<WorkspaceExplorerPane />);
      await open("src/a.ts");

      await open(`${LINK}/note.txt`);

      await waitFor(() =>
        expect(useWorkspaceViewerStore.getState().explorerPath).toBe(FOLDER)
      );
      await act(async () => {
        fireEvent.click(goBack());
      });
      expect(useWorkspaceViewerStore.getState().explorerPath).toBe("src");
    });

    it("lets Back leave the link when its folder is refused", async () => {
      mocks.workspaceTree.mockImplementation(
        async (request: { path: string }) => {
          if (request.path === LINK) throw new Error("Path is not allowed");
          return listing(request.path, null);
        }
      );
      mocks.workspaceFile.mockImplementation(async (path: string) =>
        path.startsWith(LINK) ? openedOnce : { path, content: "code" }
      );
      render(<WorkspaceExplorerPane />);
      await open("src/a.ts");
      await open(`${LINK}/note.txt`);

      await waitFor(() => expect(goBack()).toBeEnabled());
      await act(async () => {
        fireEvent.click(goBack());
      });

      expect(useWorkspaceViewerStore.getState().explorerPath).toBe("src");
      expect(goBack()).toBeDisabled();
    });
  });

  it("does not request the folder of the user settings alias", async () => {
    mocks.workspaceFile.mockResolvedValue({
      ...openedOnce,
      path: "/home/me/.ctrlyoke/settings.json",
      readOnly: false,
    });
    render(<WorkspaceExplorerPane />);

    await act(async () => {
      useWorkspaceViewerStore
        .getState()
        .openToExternalFile("~/.ctrlyoke/settings.json");
    });

    expect(useWorkspaceViewerStore.getState().selectedFileExternal).toBe(true);
    expect(new Set(listedPaths())).toEqual(new Set([""]));
  });

  it("treats a worktree file as external only until the server places it", async () => {
    const path = "/worktrees/lane/src/app.ts";
    mocks.workspaceFile.mockResolvedValue({ path, content: "code" });
    render(<WorkspaceExplorerPane />);
    await open(path);

    expect(mocks.editor).toHaveBeenLastCalledWith(
      expect.objectContaining({ external: false })
    );
    act(() =>
      useWorkspaceViewerStore.setState({ selectedFileAccessKnown: false })
    );
    expect(mocks.editor).toHaveBeenLastCalledWith(
      expect.objectContaining({ external: true })
    );
  });

  it("saves a file in a trusted folder", async () => {
    mocks.workspaceFile.mockResolvedValue(trusted);
    mocks.workspaceSaveFile.mockResolvedValue({ modifiedAt: 9 });
    render(<WorkspaceExplorerPane />);
    await open(FILE);
    act(() => useWorkspaceViewerStore.getState().setFileContent("edited"));

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save file" }));
    });

    expect(mocks.workspaceSaveFile).toHaveBeenCalledWith({
      path: FILE,
      content: "edited",
      baseModifiedAt: 1,
    });
  });

  it("keeps a read-only file read-only after it changes on disk", async () => {
    mocks.workspaceFile
      .mockResolvedValueOnce(openedOnce)
      .mockResolvedValueOnce({ ...openedOnce, content: "newer" });
    render(<WorkspaceExplorerPane />);
    await open(FILE);

    await act(async () => {
      window.dispatchEvent(
        new CustomEvent(HOSTED_WORKSPACE_FILE_CHANGED_EVENT, {
          detail: { path: FILE, modifiedAt: 2 },
        })
      );
    });

    expect(screen.getByTestId("file-editor")).toHaveTextContent("newer");
    expect(useWorkspaceViewerStore.getState().fileReadOnly).toBe(true);
    expect(
      screen.queryByRole("button", { name: "Save file" })
    ).not.toBeInTheDocument();
  });

  it("offers no Compare for an external file that changed under edits", async () => {
    mocks.workspaceFile.mockResolvedValue(trusted);
    render(<WorkspaceExplorerPane />);
    await open(FILE);
    act(() => useWorkspaceViewerStore.getState().setFileContent("edited"));

    act(() => {
      window.dispatchEvent(
        new CustomEvent(HOSTED_WORKSPACE_FILE_CHANGED_EVENT, {
          detail: { path: FILE, modifiedAt: 2 },
        })
      );
    });

    expect(screen.getByText("Keep mine")).toBeInTheDocument();
    expect(screen.queryByText("Compare")).not.toBeInTheDocument();
  });
});
