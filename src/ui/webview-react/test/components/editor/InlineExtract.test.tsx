import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SubWorkflowStepFields } from "@components/editor/SubWorkflowStepFields";
import { useEditorStore } from "@store/editorStore";
import { useInlineExtractStore } from "@store/inlineExtractStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { createMessageHandlers } from "@/messaging/inboundMessageRouter";
import {
  FINAL_STEP_PHASES,
  INLINE_EXTRACT_PHASES,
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
  useWorkflowStore.setState({ finalStep: { prompt: "hello" } as never });
  useEditorStore.getState().resetEditor();
  useEditorStore.getState().setStepType(STEP_TYPES.WORKFLOW);
  useEditorStore.setState({
    selectionTarget: { kind: FINAL_STEP_PHASES.FINAL_STEP },
  });
  useEditorStore.getState().setSubWorkflowInlineDefinition({
    name: "Lane",
    steps: [{ prompt: "hello" }],
  } as never);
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
  it("previews, displays the report and commits", () => {
    render(<SubWorkflowStepFields disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: TEXT.EXTRACT }));
    expect(screen.getByLabelText(TEXT.EXTRACT_PATH)).toHaveValue(
      ".ctrlyoke/lane.ctrlyoke.yaml"
    );
    fireEvent.click(screen.getByRole("button", { name: TEXT.EXTRACT_PREVIEW }));
    const preview = request();
    expect(preview).toMatchObject({
      phase: INLINE_EXTRACT_PHASES.PREVIEW,
      targetPath: report.filePath,
    });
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
  });
  it("ignores stale replies and shows a refusal", () => {
    render(<SubWorkflowStepFields disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: TEXT.EXTRACT }));
    fireEvent.click(screen.getByRole("button", { name: TEXT.EXTRACT_PREVIEW }));
    const preview = request();
    reply({ ...preview, requestId: "stale", ok: false, message: "stale" });
    expect(screen.queryByText("stale")).toBeNull();
    reply({ ...preview, ok: false, message: "Cannot extract" });
    expect(screen.getByRole("alert")).toHaveTextContent("Cannot extract");
  });
});
