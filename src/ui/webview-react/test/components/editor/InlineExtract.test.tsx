import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { StepEditor } from "@components/editor/StepEditor";
import { SubWorkflowStepFields } from "@components/editor/SubWorkflowStepFields";
import { useEditorStore } from "@store/editorStore";
import { useInlineCopyStore } from "@store/inlineCopyStore";
import { useInlineExtractStore } from "@store/inlineExtractStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { createMessageHandlers } from "@/messaging/inboundMessageRouter";
import {
  EDITOR_TARGET_KINDS,
  FINAL_STEP_PHASES,
  INLINE_EXTRACT_PHASES,
  INLINE_COPY_REQUEST_SOURCE_KINDS,
  INLINE_WORKFLOW_CARD_TEXT as TEXT,
  MESSAGE_TYPES,
  STEP_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";

const postMessage = vi.fn();
const address = {
  workflowKey: "parent" as never,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
};
const report = {
  filePath: ".ctrlyoke/lane.ctrlyoke.yaml",
  format: "yaml",
  workflowReference: ".ctrlyoke/lane.ctrlyoke.yaml",
  addedKeys: ["model"],
  addedVars: ["TOKEN"],
  droppedDefaultedKeys: [],
  defaultedKeysInferred: false,
  droppedVars: [],
  excludedCliVars: [],
  trust: { scope: "restricted", roots: ["/external"] },
  pendingExternalRoots: ["/external"],
  unapprovedSecretGrants: ["SECRET"],
  secretGrantsChecked: true,
  unresolvableReferences: [
    { reference: "./missing", pointer: "/steps/0/prompt", reason: "notFound" },
  ],
};
function request() {
  const calls = postMessage.mock.calls
    .map(([m]) => m)
    .filter((m) => m.type === MESSAGE_TYPES.EXTRACT_INLINE_DEFINITION);
  return calls[calls.length - 1];
}
function reply(payload: object) {
  act(() =>
    createMessageHandlers(false)[MESSAGE_TYPES.INLINE_DEFINITION_EXTRACTED]({
      type: MESSAGE_TYPES.INLINE_DEFINITION_EXTRACTED,
      ...payload,
    } as never)
  );
}
beforeEach(() => {
  useWorkflowStore.getState().resetWorkflow();
  useWorkflowStore.setState({
    finalStep: {
      type: STEP_TYPES.WORKFLOW,
      workflow: { name: "Lane", steps: [{ prompt: "hello" }] },
    } as never,
  });
  useEditorStore.getState().resetEditor();
  useEditorStore.getState().setStepType(STEP_TYPES.WORKFLOW);
  useEditorStore.setState({
    selectionTarget: { kind: FINAL_STEP_PHASES.FINAL_STEP },
  });
  useEditorStore.getState().setSubWorkflowInlineDefinition({
    name: "Lane",
    steps: [{ prompt: "hello" }],
  } as never);
  useEditorStore.setState({ isDirty: false });
  useInlineExtractStore.getState().dismiss();
  useUiStore.setState({
    displayedViewAddress: address,
    appliedViewAddress: address,
  });
  (
    window.vscodeApi as unknown as { postMessage: typeof postMessage }
  ).postMessage = postMessage;
  postMessage.mockClear();
});
describe("Extract inline workflow", () => {
  it("requires a saved draft", () => {
    useEditorStore.setState({ isDirty: true });
    render(<SubWorkflowStepFields disabled={false} />);
    expect(screen.getByRole("button", { name: TEXT.EXTRACT })).toBeDisabled();
    expect(screen.getByRole("button", { name: TEXT.EXTRACT })).toHaveAttribute(
      "title",
      TEXT.EXTRACT_SAVE_FIRST
    );
  });
  it("previews, displays the report and commits", () => {
    render(<SubWorkflowStepFields disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: TEXT.EXTRACT }));
    const preview = request();
    expect(preview).toMatchObject({
      phase: INLINE_EXTRACT_PHASES.PREVIEW,
    });
    expect(preview.targetPath).toBeUndefined();
    reply({ ...preview, ok: true, report, content: "" });
    for (const value of ["model", "TOKEN", "./missing", "/external", "SECRET"])
      expect(
        screen.getAllByText(new RegExp(value.replace("/", "\\/"))).length
      ).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: TEXT.EXTRACT_CONFIRM }));
    expect(request()).toMatchObject({
      phase: INLINE_EXTRACT_PHASES.COMMIT,
      targetPath: report.filePath,
    });
    reply({ ...request(), ok: true, report, content: "" });
    expect(useEditorStore.getState()).toMatchObject({
      subWorkflowPath: report.workflowReference,
      subWorkflowInline: null,
      subWorkflowInlineCopy: null,
      isDirty: false,
    });
  });
  describe("the host's snapshot after the commit", () => {
    const FILE_STEP = {
      type: STEP_TYPES.WORKFLOW,
      workflow: report.workflowReference,
    };
    /** A write is followed by a snapshot that cancels the open edit, then carries the new step. */
    function snapshotArrives() {
      act(() => {
        useEditorStore.getState().cancelEdit();
        useWorkflowStore.setState({ finalStep: FILE_STEP as never });
      });
    }
    function startCommit() {
      render(<SubWorkflowStepFields disabled={false} />);
      fireEvent.click(screen.getByRole("button", { name: TEXT.EXTRACT }));
      reply({ ...request(), ok: true, report, content: "" });
      fireEvent.click(
        screen.getByRole("button", { name: TEXT.EXTRACT_CONFIRM })
      );
    }
    function expectFileForm() {
      expect(useEditorStore.getState()).toMatchObject({
        stepType: STEP_TYPES.WORKFLOW,
        selectionTarget: { kind: FINAL_STEP_PHASES.FINAL_STEP },
        subWorkflowInline: null,
        subWorkflowPath: report.workflowReference,
      });
      expect(useInlineExtractStore.getState().reselect).toBeNull();
    }

    it("keeps the File form when the snapshot follows the reply", () => {
      startCommit();
      reply({ ...request(), ok: true, report, content: "" });
      snapshotArrives();
      expectFileForm();
    });

    it("lands on the File form when the snapshot arrives before the reply", () => {
      startCommit();
      snapshotArrives();
      // The edit was cancelled, so the editor is on a blank new step.
      expect(useEditorStore.getState().selectionTarget.kind).toBe(
        EDITOR_TARGET_KINDS.NEW_PROMPT
      );
      reply({ ...request(), ok: true, report, content: "" });
      expectFileForm();
    });

    it("does not reselect once the user has moved to another step", () => {
      startCommit();
      reply({ ...request(), ok: true, report, content: "" });
      act(() => useEditorStore.getState().enterEditMode(1, { prompt: "x" }));
      expect(useInlineExtractStore.getState().reselect).toBeNull();
      snapshotArrives();
      expect(useEditorStore.getState().selectionTarget.kind).not.toBe(
        FINAL_STEP_PHASES.FINAL_STEP
      );
    });
  });

  it("commits the revision captured for the preview", () => {
    useUiStore.setState({
      displayedDefinitionRevision: 2,
      displayedDescriptorRevision: 3,
    });
    render(<SubWorkflowStepFields disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: TEXT.EXTRACT }));
    reply({ ...request(), ok: true, report, content: "" });
    act(() => useUiStore.setState({ displayedDefinitionRevision: 4 }));
    fireEvent.click(screen.getByRole("button", { name: TEXT.EXTRACT_CONFIRM }));
    expect(request().mutation).toMatchObject({
      expectedDefinitionRevision: 2,
      expectedDescriptorRevision: 3,
    });
  });
  it("previews an edited target and reports omitted values", () => {
    render(<SubWorkflowStepFields disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: TEXT.EXTRACT }));
    reply({
      ...request(),
      ok: true,
      report: {
        ...report,
        droppedDefaultedKeys: ["harness"],
        droppedVars: ["OLD"],
        excludedCliVars: ["FROM_CLI"],
        defaultedKeysInferred: true,
        secretGrantsChecked: false,
      },
      content: "",
    });
    expect(screen.getByText("harness")).toBeInTheDocument();
    expect(screen.getByText("OLD")).toBeInTheDocument();
    expect(screen.getByText(TEXT.EXTRACT_CLI_VARS)).toBeInTheDocument();
    expect(screen.getByText("FROM_CLI")).toBeInTheDocument();
    expect(
      screen.getByText(TEXT.EXTRACT_SECRETS_UNCHECKED)
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(TEXT.EXTRACT_PATH), {
      target: { value: "other.ctrlyoke.json" },
    });
    fireEvent.click(screen.getByRole("button", { name: TEXT.EXTRACT_PREVIEW }));
    expect(request().targetPath).toBe("other.ctrlyoke.json");
  });
  it("reports a moved editor on confirm", () => {
    render(<SubWorkflowStepFields disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: TEXT.EXTRACT }));
    reply({ ...request(), ok: true, report, content: "" });
    act(() =>
      useUiStore.setState({
        displayedViewAddress: { ...address, workflowKey: "other" as never },
      })
    );
    fireEvent.click(screen.getByRole("button", { name: TEXT.EXTRACT_CONFIRM }));
    expect(screen.getByRole("alert")).toHaveTextContent(TEXT.EXTRACT_MOVED);
  });
  it("ignores stale replies and shows a refusal", () => {
    render(<SubWorkflowStepFields disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: TEXT.EXTRACT }));
    const preview = request();
    reply({ ...preview, requestId: "stale", ok: false, message: "stale" });
    expect(screen.queryByText("stale")).toBeNull();
    reply({
      ...preview,
      ok: false,
      message: "Cannot extract",
      createdFile: { path: "kept.yaml", removed: false },
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Cannot extract");
    expect(screen.getByRole("alert")).toHaveTextContent("kept.yaml");
  });
});

describe("Extract guards", () => {
  it("requires the saved definition to match even when the editor is clean", () => {
    useWorkflowStore.setState({
      finalStep: {
        type: STEP_TYPES.WORKFLOW,
        workflow: { name: "Different", steps: [] },
      } as never,
    });
    render(<SubWorkflowStepFields disabled={false} />);
    expect(screen.getByRole("button", { name: TEXT.EXTRACT })).toBeDisabled();
  });

  it("fills the path with the host's proposal", () => {
    render(<SubWorkflowStepFields disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: TEXT.EXTRACT }));
    reply({ ...request(), ok: true, report, content: "" });
    expect(screen.getByLabelText(TEXT.EXTRACT_PATH)).toHaveValue(
      report.filePath
    );
  });

  it("disables Refresh during Extract and Extract during Refresh", () => {
    render(<SubWorkflowStepFields disabled={false} />);
    act(() =>
      useInlineCopyStore.setState({
        sourceInfo: {
          provenance: {
            kind: INLINE_COPY_REQUEST_SOURCE_KINDS.FILE,
            path: "flow.yaml",
          },
          exists: true,
          label: "flow",
        },
      })
    );
    const refresh = screen.getByRole("button", { name: "Refresh from flow" });
    fireEvent.click(screen.getByRole("button", { name: TEXT.EXTRACT }));
    expect(refresh).toBeDisabled();
    act(() => useInlineExtractStore.getState().dismiss());
    fireEvent.click(refresh);
    expect(screen.getByRole("button", { name: TEXT.EXTRACT })).toBeDisabled();
  });
});

it("sends the extracted file reference on a subsequent Update", () => {
  render(<StepEditor />);
  fireEvent.click(screen.getByRole("button", { name: TEXT.EXTRACT }));
  reply({ ...request(), ok: true, report, content: "" });
  fireEvent.click(screen.getByRole("button", { name: TEXT.EXTRACT_CONFIRM }));
  reply({ ...request(), ok: true, report, content: "" });
  act(() => useEditorStore.getState().setPromptName("Renamed"));
  fireEvent.click(screen.getByRole("button", { name: "Update" }));
  expect(postMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      type: MESSAGE_TYPES.UPDATE_FINAL_PROMPT,
      finalStep: expect.objectContaining({
        workflow: report.workflowReference,
      }),
    })
  );
});
