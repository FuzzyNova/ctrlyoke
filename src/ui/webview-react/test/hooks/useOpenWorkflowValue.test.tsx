import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useOpenWorkflowValue } from "@hooks/useOpenWorkflowValue";
import {
  EDIT_WORKFLOW_VALUE_TITLE,
  SHOW_WORKFLOW_VALUE_TITLE,
} from "@components/shared/InheritEditButton";
import { useUiStore } from "@store/uiStore";

const media = vi.hoisted(() => ({ mobile: false }));
vi.mock("@hooks/useMediaQuery", () => ({ useIsMobile: () => media.mobile }));

describe("useOpenWorkflowValue", () => {
  beforeEach(() => {
    media.mobile = false;
    useUiStore.getState().resetUi();
  });

  it("opens the requested page in the wide panel", () => {
    const { result } = renderHook(() => useOpenWorkflowValue("permissions"));
    act(() => result.current.onEditInherited());
    expect(useUiStore.getState().workflowPropertiesActivePage).toBe(
      "permissions"
    );
    expect(useUiStore.getState().settingsCollapsed).toBe(false);
  });

  it("opens the mobile properties overlay on narrow layouts", () => {
    media.mobile = true;
    const { result } = renderHook(() => useOpenWorkflowValue("harness"));
    act(() => result.current.onEditInherited());
    expect(useUiStore.getState().mobileWorkflowPropsOpen).toBe(true);
  });

  it("closes the popup before opening Workflow Properties", () => {
    const order: string[] = [];
    const open = useUiStore.getState().openWorkflowPropertiesPage;
    useUiStore.setState({
      openWorkflowPropertiesPage: ((...args) => {
        order.push("open");
        open(...args);
      }) as typeof open,
    });
    const { result } = renderHook(() =>
      useOpenWorkflowValue("harness", () => order.push("close"))
    );
    act(() => result.current.onEditInherited());
    expect(order).toEqual(["close", "open"]);
  });

  it("uses the view tooltip when the active workflow is read-only", () => {
    useUiStore.setState({
      activeWorkflowId: "external",
      loadedWorkflows: [{ id: "external", externalOwner: "cli" } as never],
    });
    const { result } = renderHook(() => useOpenWorkflowValue("harness"));
    expect(result.current.editInheritedTitle).toBe(SHOW_WORKFLOW_VALUE_TITLE);
    expect(EDIT_WORKFLOW_VALUE_TITLE).toBe("Edit workflow value");
  });
});
