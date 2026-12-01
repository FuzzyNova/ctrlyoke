import { useSubWorkflowChooser } from "@hooks/useSubWorkflowChooser";
/**
 * Copy from existing… / Inline a copy: both entry points send the request, the
 * confirmation shows what the copy left out, and Confirm puts the definition
 * in the step draft. Replies go through the real inbound router.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  SUB_WORKFLOW_EDITOR_CONTROL_IDS,
  SubWorkflowStepFields,
} from "@components/editor/SubWorkflowStepFields";
import { INLINE_COPY_MODAL_CONTROL_IDS } from "@components/editor/InlineCopyConfirmModal";
import { getSubWorkflowInlineCopyChange } from "@utils/subWorkflowStepProperties";
import { useEditorStore } from "@store/editorStore";
import { useInlineCopyStore } from "@store/inlineCopyStore";
import { useUiStore, type RecentWorkflow } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { createMessageHandlers } from "@/messaging/inboundMessageRouter";
import {
  FINAL_STEP_PHASES,
  INLINE_COPY_PROVENANCE_ACTIONS,
  INLINE_COPY_REFUSAL_CODES,
  INLINE_COPY_REQUEST_SOURCE_KINDS,
  INLINE_COPY_SOURCE_KINDS,
  INLINE_COPY_TARGETS,
  INLINE_WORKFLOW_CARD_TEXT,
  MESSAGE_TYPES,
  STEP_TYPES,
  SUB_WORKFLOW_EDITOR_FORMS,
  UNRESOLVABLE_REFERENCE_REASONS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type {
  AuthoredInlineWorkflowDefinition,
  InlineCopyReport,
  WorkflowLineageViewAddress,
  WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";

const host = vi.hoisted(() => ({ standalone: false }));
vi.mock("@hooks/useVsCodeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hooks/useVsCodeApi")>()),
  get isStandalone() {
    return host.standalone;
  },
}));

const postMessage = vi.fn();

const PARENT: WorkflowLineageViewAddress = {
  workflowKey: "parent" as never,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
};
const OTHER: WorkflowLineageViewAddress = {
  workflowKey: "other" as never,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
};

function recent(
  address: WorkflowViewAddress,
  workflowName: string
): RecentWorkflow {
  return { address, workflowName, executionState: "idle" };
}

const DEFINITION = {
  name: "Copied",
  steps: [{ prompt: "hello" }],
} as unknown as AuthoredInlineWorkflowDefinition;

function report(overrides: Partial<InlineCopyReport> = {}): InlineCopyReport {
  return {
    source: { kind: INLINE_COPY_SOURCE_KINDS.FILE, path: "flows/other.yaml" },
    droppedFileKeys: [],
    droppedDefaultedKeys: [],
    defaultedKeysInferred: false,
    excludedCliVars: [],
    unresolvableReferences: [],
    ...overrides,
  };
}

/** The request the last click sent. */
function lastRequest(): {
  requestId: string;
  address: unknown;
  source: unknown;
} {
  const calls = postMessage.mock.calls
    .map(([message]) => message)
    .filter((m) => m.type === MESSAGE_TYPES.COPY_INLINE_DEFINITION);
  expect(calls.length).toBeGreaterThan(0);
  return calls[calls.length - 1];
}

function reply(payload: Record<string, unknown>) {
  act(() => {
    createMessageHandlers(false)[MESSAGE_TYPES.INLINE_DEFINITION_COPIED]({
      type: MESSAGE_TYPES.INLINE_DEFINITION_COPIED,
      address: PARENT,
      ...payload,
    } as never);
  });
}

function replyCopied(
  requestId: string,
  copyReport: InlineCopyReport = report()
) {
  reply({ requestId, ok: true, definition: DEFINITION, report: copyReport });
}

beforeEach(() => {
  host.standalone = false;
  useWorkflowStore.getState().resetWorkflow();
  useEditorStore.getState().resetEditor();
  useEditorStore.getState().setStepType(STEP_TYPES.WORKFLOW);
  useInlineCopyStore.getState().dismiss();
  useUiStore.setState({
    displayedViewAddress: PARENT,
    appliedViewAddress: PARENT,
    recentWorkflows: [
      recent(PARENT, "Parent flow"),
      recent(OTHER, "Other flow"),
      {
        ...recent(
          {
            workflowKey: "child" as never,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
          },
          "Child flow"
        ),
        parentLineage: {
          workflowKey: "other" as never,
          stepKey: "s1",
          stepLabel: "Step 1",
        },
      },
    ],
    recentWorkflowsLoaded: true,
  });
  (
    window.vscodeApi as unknown as { postMessage: typeof postMessage }
  ).postMessage = postMessage;
  postMessage.mockClear();
});

describe("Copy from existing…", () => {
  beforeEach(() => {
    useEditorStore
      .getState()
      .setSubWorkflowForm(SUB_WORKFLOW_EDITOR_FORMS.INLINE);
  });

  it("lists the project's workflows without the lineage being edited or child lineages, and sends the copy request", () => {
    render(<SubWorkflowStepFields disabled={false} />);
    fireEvent.click(
      document.getElementById(SUB_WORKFLOW_EDITOR_CONTROL_IDS.copyFromExisting)!
    );
    expect(
      within(screen.getByRole("listbox")).getByText("Other flow")
    ).toBeTruthy();
    expect(
      within(screen.getByRole("listbox")).queryByText("Parent flow")
    ).toBeNull();
    expect(
      within(screen.getByRole("listbox")).queryByText("Child flow")
    ).toBeNull();

    fireEvent.click(
      within(screen.getByRole("listbox")).getByText("Other flow")
    );
    expect(lastRequest()).toMatchObject({
      address: PARENT,
      source: {
        kind: INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE,
        workflowKey: "other",
      },
    });
  });
});

describe("Inline a copy", () => {
  it("is disabled while the path is empty and sends the file request otherwise", () => {
    render(<SubWorkflowStepFields disabled={false} />);
    const button = screen.getByRole("button", {
      name: INLINE_WORKFLOW_CARD_TEXT.INLINE_A_COPY,
    });
    expect(button).toBeDisabled();

    act(() => useEditorStore.getState().setSubWorkflowPath("flows/other.yaml"));
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(lastRequest()).toMatchObject({
      address: PARENT,
      source: {
        kind: INLINE_COPY_REQUEST_SOURCE_KINDS.FILE,
        path: "flows/other.yaml",
      },
    });
  });
});

describe("the confirmation", () => {
  function startFileCopy() {
    useEditorStore.getState().setSubWorkflowPath("flows/other.yaml");
    render(<SubWorkflowStepFields disabled={false} />);
    fireEvent.click(
      screen.getByRole("button", {
        name: INLINE_WORKFLOW_CARD_TEXT.INLINE_A_COPY,
      })
    );
    return lastRequest().requestId;
  }

  it("shows the source, dropped keys, trust roots, defaulted keys and warnings", () => {
    const requestId = startFileCopy();
    replyCopied(
      requestId,
      report({
        droppedFileKeys: ["$schema", "schemaVersion"],
        droppedTrustedExternalRoots: ["/shared/prompts"],
        droppedDefaultedKeys: ["harness", "model"],
        defaultedKeysInferred: true,
        excludedCliVars: ["FROM_CLI"],
        unresolvableReferences: [
          {
            pointer: "/steps/0/prompt",
            reference: "@missing.md",
            reason: UNRESOLVABLE_REFERENCE_REASONS.NOT_FOUND,
          },
        ],
      })
    );
    expect(screen.getByText("flows/other.yaml")).toBeTruthy();
    expect(screen.getByText(/runs are not included/)).toBeTruthy();
    expect(screen.getByText("$schema")).toBeTruthy();
    expect(screen.getByText("schemaVersion")).toBeTruthy();
    expect(screen.getByText("/shared/prompts")).toBeTruthy();
    expect(screen.getByText(/now need this workflow's trust/)).toBeTruthy();
    expect(screen.getByText("harness")).toBeTruthy();
    expect(screen.getByText("model")).toBeTruthy();
    expect(screen.getByText(/These were guessed/)).toBeTruthy();
    expect(screen.getByText(/Variables supplied by --var/)).toBeTruthy();
    expect(screen.getByText("FROM_CLI")).toBeTruthy();
    expect(screen.getByText("@missing.md")).toBeTruthy();
    expect(
      document.getElementById(INLINE_COPY_MODAL_CONTROL_IDS.confirm)
    ).toBeEnabled();
  });

  it("names the head run or draft when the copy did not come from a file", () => {
    const requestId = startFileCopy();
    replyCopied(
      requestId,
      report({
        source: {
          kind: INLINE_COPY_SOURCE_KINDS.HEAD,
          workingFilePath: "/x/draft/workflow.ctrlyoke.json",
        },
      })
    );
    expect(screen.getByText(/workflow's draft/)).toBeTruthy();
    expect(screen.queryByText(/runs are not included/)).toBeNull();
  });

  it("disables Confirm for a reference with no valid spelling", () => {
    const requestId = startFileCopy();
    replyCopied(
      requestId,
      report({
        unresolvableReferences: [
          {
            pointer: "/steps/0/prompt",
            reference: "@./local.md",
            reason: UNRESOLVABLE_REFERENCE_REASONS.NO_SOURCE_BASE,
          },
          {
            pointer: "/steps/1/prompt",
            reference: "@/etc/hosts",
            reason: UNRESOLVABLE_REFERENCE_REASONS.OUTSIDE_WORKSPACE,
          },
        ],
      })
    );
    const confirm = document.getElementById(
      INLINE_COPY_MODAL_CONTROL_IDS.confirm
    )!;
    expect(confirm).toBeDisabled();
    expect(screen.getByText("@./local.md")).toBeTruthy();
    expect(screen.getByText("@/etc/hosts")).toBeTruthy();
    fireEvent.click(confirm);
    expect(useEditorStore.getState().subWorkflowInline).toBeNull();
  });

  it("applies the definition to the draft on Confirm and switches to Inline", () => {
    const requestId = startFileCopy();
    useEditorStore.setState({ isDirty: false });
    replyCopied(requestId);
    fireEvent.click(
      document.getElementById(INLINE_COPY_MODAL_CONTROL_IDS.confirm)!
    );
    const state = useEditorStore.getState();
    expect(state.subWorkflowInline).toEqual({ definition: DEFINITION });
    expect(state.isDirty).toBe(true);
    expect(
      document.getElementById(INLINE_COPY_MODAL_CONTROL_IDS.confirm)
    ).toBeNull();
    // The step now shows the summary card, not the Copy controls.
    expect(
      screen.queryByRole("button", {
        name: INLINE_WORKFLOW_CARD_TEXT.INLINE_A_COPY,
      })
    ).toBeNull();
  });

  it("changes nothing on Cancel", () => {
    const requestId = startFileCopy();
    replyCopied(requestId);
    fireEvent.click(
      document.getElementById(INLINE_COPY_MODAL_CONTROL_IDS.cancel)!
    );
    expect(useEditorStore.getState().subWorkflowInline).toBeNull();
    expect(useInlineCopyStore.getState().outcome).toBeNull();
  });

  it("shows a typed refusal's message and changes nothing", () => {
    const requestId = startFileCopy();
    reply({
      requestId,
      ok: false,
      code: INLINE_COPY_REFUSAL_CODES.FILE_NOT_FOUND,
      message: 'Workflow file "flows/other.yaml" was not found.',
    });
    expect(
      screen.getByText('Workflow file "flows/other.yaml" was not found.')
    ).toBeTruthy();
    expect(
      document.getElementById(INLINE_COPY_MODAL_CONTROL_IDS.confirm)
    ).toBeNull();
    fireEvent.click(
      document.getElementById(INLINE_COPY_MODAL_CONTROL_IDS.cancel)!
    );
    expect(useEditorStore.getState().subWorkflowInline).toBeNull();
  });

  it("ignores a reply that is not the pending request", () => {
    startFileCopy();
    replyCopied("some-other-request");
    expect(useInlineCopyStore.getState().outcome).toBeNull();
    expect(
      document.getElementById(INLINE_COPY_MODAL_CONTROL_IDS.confirm)
    ).toBeNull();
  });

  it("ignores a reply after the viewed address changed", () => {
    const requestId = startFileCopy();
    act(() => useUiStore.setState({ displayedViewAddress: OTHER }));
    replyCopied(requestId);
    expect(useInlineCopyStore.getState().outcome).toBeNull();
    expect(useInlineCopyStore.getState().pending).toBeNull();
  });

  it("ignores a reply after the editor moved to another step", () => {
    const requestId = startFileCopy();
    act(() =>
      useEditorStore.setState({
        selectionTarget: { kind: FINAL_STEP_PHASES.FINAL_STEP },
      })
    );
    replyCopied(requestId);
    expect(useInlineCopyStore.getState().outcome).toBeNull();
  });

  it("ignores a reply that arrives after the editor closed", () => {
    useEditorStore.getState().setSubWorkflowPath("flows/other.yaml");
    const { unmount } = render(<SubWorkflowStepFields disabled={false} />);
    fireEvent.click(
      screen.getByRole("button", {
        name: INLINE_WORKFLOW_CARD_TEXT.INLINE_A_COPY,
      })
    );
    const { requestId } = lastRequest();
    unmount();
    replyCopied(requestId);
    expect(useInlineCopyStore.getState().outcome).toBeNull();
  });
});

describe("the copy source the draft carries (I6)", () => {
  const FILE_SOURCE = {
    kind: INLINE_COPY_REQUEST_SOURCE_KINDS.FILE,
    path: "flows/other.yaml",
  };
  const RECORD_FILE = {
    action: INLINE_COPY_PROVENANCE_ACTIONS.RECORD,
    source: FILE_SOURCE,
  };

  function confirmFileCopy() {
    useEditorStore.getState().setSubWorkflowPath("flows/other.yaml");
    render(<SubWorkflowStepFields disabled={false} />);
    fireEvent.click(
      screen.getByRole("button", {
        name: INLINE_WORKFLOW_CARD_TEXT.INLINE_A_COPY,
      })
    );
    replyCopied(lastRequest().requestId);
    fireEvent.click(
      document.getElementById(INLINE_COPY_MODAL_CONTROL_IDS.confirm)!
    );
  }

  it("a confirmed file copy names the file as written, and the save carries it", () => {
    confirmFileCopy();
    const state = useEditorStore.getState();
    expect(state.subWorkflowInlineCopy).toEqual(RECORD_FILE);
    expect(getSubWorkflowInlineCopyChange(state)).toEqual(RECORD_FILE);
  });

  it("a confirmed lineage copy names the lineage", () => {
    act(() => {
      useInlineCopyStore.getState().request({
        kind: INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE,
        workflowKey: "other" as never,
      });
    });
    replyCopied(lastRequest().requestId);
    act(() => useInlineCopyStore.getState().confirm());
    expect(useEditorStore.getState().subWorkflowInlineCopy).toEqual({
      action: INLINE_COPY_PROVENANCE_ACTIONS.RECORD,
      source: { kind: "lineage", workflowKey: "other" },
    });
  });

  it("a Cancel or a refusal leaves the draft without a copy source", () => {
    useEditorStore.getState().setSubWorkflowPath("flows/other.yaml");
    render(<SubWorkflowStepFields disabled={false} />);
    fireEvent.click(
      screen.getByRole("button", {
        name: INLINE_WORKFLOW_CARD_TEXT.INLINE_A_COPY,
      })
    );
    replyCopied(lastRequest().requestId);
    fireEvent.click(
      document.getElementById(INLINE_COPY_MODAL_CONTROL_IDS.cancel)!
    );
    expect(useEditorStore.getState().subWorkflowInlineCopy).toBeNull();
  });

  it("is lost when the draft switches to the File form, and the File save clears the record", () => {
    confirmFileCopy();
    act(() =>
      useEditorStore
        .getState()
        .setSubWorkflowForm(SUB_WORKFLOW_EDITOR_FORMS.FILE)
    );
    const state = useEditorStore.getState();
    expect(state.subWorkflowInlineCopy).toBeNull();
    expect(getSubWorkflowInlineCopyChange(state)).toEqual({
      action: INLINE_COPY_PROVENANCE_ACTIONS.CLEAR,
    });
  });

  it("switching back restores the set-aside definition without a change, a fresh one clears", () => {
    useEditorStore.getState().setSubWorkflowInlineDefinition(DEFINITION);
    expect(useEditorStore.getState().subWorkflowInlineCopy).toBeNull();
    act(() => {
      useEditorStore
        .getState()
        .setSubWorkflowForm(SUB_WORKFLOW_EDITOR_FORMS.FILE);
      useEditorStore
        .getState()
        .setSubWorkflowForm(SUB_WORKFLOW_EDITOR_FORMS.INLINE);
    });
    // The step's own definition came back: its recorded source stands.
    expect(useEditorStore.getState().subWorkflowInline).toEqual({
      definition: DEFINITION,
    });
    expect(
      getSubWorkflowInlineCopyChange(useEditorStore.getState())
    ).toBeUndefined();

    // A New inline workflow replaces the definition and so forgets the source.
    useEditorStore.getState().resetEditor();
    useEditorStore.getState().setStepType(STEP_TYPES.WORKFLOW);
    act(() =>
      useEditorStore
        .getState()
        .setSubWorkflowForm(SUB_WORKFLOW_EDITOR_FORMS.INLINE)
    );
    expect(useEditorStore.getState().subWorkflowInlineCopy).toEqual({
      action: INLINE_COPY_PROVENANCE_ACTIONS.CLEAR,
    });
  });

  it("stays with the definition it describes across a step-kind toggle, and is gone once the editor resets", () => {
    confirmFileCopy();
    act(() => useEditorStore.getState().setStepType(STEP_TYPES.PROMPT));
    act(() => useEditorStore.getState().setStepType(STEP_TYPES.WORKFLOW));
    expect(useEditorStore.getState().subWorkflowInline).toEqual({
      definition: DEFINITION,
    });
    expect(useEditorStore.getState().subWorkflowInlineCopy).toEqual(
      RECORD_FILE
    );
    act(() => useEditorStore.getState().resetEditor());
    expect(useEditorStore.getState().subWorkflowInlineCopy).toBeNull();
  });

  it("editing the step after a copy was saved sends no change (the record is kept)", () => {
    useEditorStore.getState().setSubWorkflowInlineDefinition(DEFINITION);
    useEditorStore.getState().setPromptName("renamed");
    expect(
      getSubWorkflowInlineCopyChange(useEditorStore.getState())
    ).toBeUndefined();
  });
});

describe("Refresh from source", () => {
  const source = {
    kind: INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE,
    workflowKey: "other" as never,
  };
  function open() {
    useEditorStore
      .getState()
      .selectPrompt({ kind: FINAL_STEP_PHASES.QUEUE, index: 0 }, {
        type: STEP_TYPES.WORKFLOW,
        workflow: DEFINITION,
      } as never);
    render(<SubWorkflowStepFields disabled={false} />);
    return postMessage.mock.calls
      .map(([message]) => message)
      .find(
        (message) => message.type === MESSAGE_TYPES.LOAD_INLINE_COPY_SOURCE
      );
  }
  function answer(request: Record<string, unknown>, exists?: boolean) {
    act(() =>
      createMessageHandlers(false)[MESSAGE_TYPES.INLINE_COPY_SOURCE_LOADED]({
        ...request,
        type: MESSAGE_TYPES.INLINE_COPY_SOURCE_LOADED,
        ...(exists === undefined
          ? {}
          : { source: { provenance: source, exists, label: "Other flow" } }),
      } as never)
    );
  }
  it("hides refresh without a record", () => {
    const request = open();
    answer(request);
    expect(screen.queryByRole("button", { name: /Refresh from/ })).toBeNull();
  });
  it("hides refresh when the source is gone", () => {
    const request = open();
    answer(request, false);
    expect(screen.queryByRole("button", { name: /Refresh from/ })).toBeNull();
  });
  it("requests the source, confirms replacement and retains provenance", () => {
    const request = open();
    answer(request, true);
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh from Other flow" })
    );
    expect(lastRequest()).toMatchObject({ address: PARENT, source });
    replyCopied(lastRequest().requestId);
    expect(
      screen.getByText(INLINE_WORKFLOW_CARD_TEXT.REFRESH_REPLACES)
    ).toBeTruthy();
    fireEvent.click(
      document.getElementById(INLINE_COPY_MODAL_CONTROL_IDS.confirm)!
    );
    expect(useEditorStore.getState().subWorkflowInline).toEqual({
      definition: DEFINITION,
    });
    expect(getSubWorkflowInlineCopyChange(useEditorStore.getState())).toEqual({
      action: INLINE_COPY_PROVENANCE_ACTIONS.RECORD,
      source,
    });
  });
});

describe("queue an existing workflow", () => {
  it.each(["end", "next", "parallelWithCurrent"] as const)(
    "confirms a copy at %s with the captured mutation",
    (position) => {
      const mutation = {
        address: PARENT,
        expectedDefinitionRevision: 2,
        expectedDescriptorRevision: 3,
      };
      const source = {
        kind: INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE,
        workflowKey: "other" as never,
      };
      act(() =>
        useInlineCopyStore
          .getState()
          .requestQueue(source, PARENT, position, mutation)
      );
      expect(lastRequest()).toMatchObject({ address: PARENT, source });
      replyCopied(lastRequest().requestId);
      act(() => useInlineCopyStore.getState().confirm());
      expect(postMessage).toHaveBeenCalledWith({
        type: MESSAGE_TYPES.APPEND_INLINE_SUB_WORKFLOW,
        definition: DEFINITION,
        position,
        mutation,
        inlineCopy: { action: INLINE_COPY_PROVENANCE_ACTIONS.RECORD, source },
      });
    }
  );

  it("drops replies after the view changes", () => {
    act(() =>
      useInlineCopyStore.getState().requestQueue(
        {
          kind: INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE,
          workflowKey: "other" as never,
        },
        PARENT,
        "end",
        undefined
      )
    );
    const requestId = lastRequest().requestId;
    useUiStore.setState({ displayedViewAddress: OTHER });
    replyCopied(requestId);
    expect(useInlineCopyStore.getState().outcome).toBeNull();
  });
});

function QueueChooserFixture() {
  const { requestSubWorkflow, chooserModal } = useSubWorkflowChooser();
  return (
    <>
      <button onClick={() => requestSubWorkflow("end")}>Open chooser</button>
      {chooserModal}
    </>
  );
}

describe("queue chooser", () => {
  it("lists authored workflows and requests the selected copy", () => {
    render(<QueueChooserFixture />);
    fireEvent.click(screen.getByText("Open chooser"));
    expect(screen.queryByText("Parent flow")).not.toBeInTheDocument();
    expect(screen.queryByText("Child flow")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("Other flow"));
    expect(lastRequest()).toMatchObject({
      address: PARENT,
      source: {
        kind: INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE,
        workflowKey: "other",
      },
    });
  });
  it("continues to the file picker", () => {
    render(<QueueChooserFixture />);
    fireEvent.click(screen.getByText("Open chooser"));
    fireEvent.click(screen.getByText("Browse for a file…"));
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.APPEND_FILE,
        position: "end",
      })
    );
  });
});

describe("queue ownership", () => {
  it("keeps a queue request when the editor is dismissed and refuses an editor request", () => {
    const source = {
      kind: INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE,
      workflowKey: "other" as never,
    };
    act(() =>
      useInlineCopyStore
        .getState()
        .requestQueue(source, PARENT, "end", undefined)
    );
    const pending = useInlineCopyStore.getState().pending;
    act(() =>
      useInlineCopyStore.getState().dismiss(INLINE_COPY_TARGETS.EDITOR)
    );
    expect(useInlineCopyStore.getState().pending).toEqual(pending);
    expect(useInlineCopyStore.getState().request(source)).toBe(false);
    expect(useInlineCopyStore.getState().pending).toEqual(pending);
  });
  it("does not replace an editor request with a queue request", () => {
    const source = {
      kind: INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE,
      workflowKey: "other" as never,
    };
    act(() => {
      useInlineCopyStore.getState().request(source);
    });
    const pending = useInlineCopyStore.getState().pending;
    act(() =>
      useInlineCopyStore
        .getState()
        .requestQueue(source, PARENT, "end", undefined)
    );
    expect(useInlineCopyStore.getState().pending).toEqual(pending);
  });
  it("closes the chooser on navigation", () => {
    render(<QueueChooserFixture />);
    fireEvent.click(screen.getByText("Open chooser"));
    act(() => useUiStore.setState({ displayedViewAddress: OTHER }));
    expect(screen.queryByText("Browse for a file…")).toBeNull();
  });
  it("renders one confirmation across chooser instances", () => {
    render(
      <>
        <QueueChooserFixture />
        <QueueChooserFixture />
      </>
    );
    fireEvent.click(screen.getAllByText("Open chooser")[0]);
    fireEvent.click(screen.getByText("Other flow"));
    replyCopied(lastRequest().requestId);
    expect(
      screen.getAllByRole("button", {
        name: INLINE_WORKFLOW_CARD_TEXT.COPY_CONFIRM,
      })
    ).toHaveLength(1);
  });
});

describe("queue confirmation", () => {
  function choose() {
    render(
      <>
        <QueueChooserFixture />
        <SubWorkflowStepFields disabled={false} />
      </>
    );
    fireEvent.click(screen.getByText("Open chooser"));
    fireEvent.click(screen.getByText("Other flow"));
    return lastRequest().requestId;
  }

  it.each([
    UNRESOLVABLE_REFERENCE_REASONS.NO_SOURCE_BASE,
    UNRESOLVABLE_REFERENCE_REASONS.OUTSIDE_WORKSPACE,
  ])("blocks queue confirmation for %s", (reason) => {
    const id = choose();
    replyCopied(
      id,
      report({
        unresolvableReferences: [
          { pointer: "/steps/0/prompt", reference: "@bad", reason },
        ],
      })
    );
    expect(
      document.getElementById(INLINE_COPY_MODAL_CONTROL_IDS.confirm)
    ).toBeDisabled();
    expect(postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.APPEND_INLINE_SUB_WORKFLOW,
      })
    );
  });

  it("shows a host refusal in the queue modal and dismisses it", () => {
    const id = choose();
    reply({
      requestId: id,
      ok: false,
      code: INLINE_COPY_REFUSAL_CODES.FILE_NOT_FOUND,
      message: "Cannot copy",
    });
    expect(screen.getByText("Cannot copy")).toBeInTheDocument();
    fireEvent.click(
      document.getElementById(INLINE_COPY_MODAL_CONTROL_IDS.cancel)!
    );
    expect(screen.queryByText("Cannot copy")).toBeNull();
    expect(useInlineCopyStore.getState().outcome).toBeNull();
  });

  it("renders a queue outcome only in its owning modal", () => {
    replyCopied(choose());
    expect(
      screen.getAllByRole("button", {
        name: INLINE_WORKFLOW_CARD_TEXT.COPY_CONFIRM,
      })
    ).toHaveLength(1);
  });

  it("renders an editor outcome only in the editor modal", () => {
    render(
      <>
        <QueueChooserFixture />
        <SubWorkflowStepFields disabled={false} />
      </>
    );
    act(() => useEditorStore.getState().setSubWorkflowPath("flows/other.yaml"));
    fireEvent.click(
      screen.getByRole("button", {
        name: INLINE_WORKFLOW_CARD_TEXT.INLINE_A_COPY,
      })
    );
    replyCopied(lastRequest().requestId);
    expect(
      screen.getAllByRole("button", {
        name: INLINE_WORKFLOW_CARD_TEXT.COPY_CONFIRM,
      })
    ).toHaveLength(1);
  });

  it("captures the mutation when opening the chooser and confirms the selected workflow", () => {
    host.standalone = true;
    useUiStore.setState({
      displayedDefinitionRevision: 2,
      displayedDescriptorRevision: 3,
    });
    render(<QueueChooserFixture />);
    fireEvent.click(screen.getByText("Open chooser"));
    act(() => useUiStore.setState({ displayedDefinitionRevision: 4 }));
    fireEvent.click(screen.getByText("Other flow"));
    replyCopied(lastRequest().requestId);
    fireEvent.click(
      document.getElementById(INLINE_COPY_MODAL_CONTROL_IDS.confirm)!
    );
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.APPEND_INLINE_SUB_WORKFLOW,
        definition: DEFINITION,
        mutation: expect.objectContaining({
          expectedDefinitionRevision: 2,
          expectedDescriptorRevision: 3,
        }),
      })
    );
  });
});
