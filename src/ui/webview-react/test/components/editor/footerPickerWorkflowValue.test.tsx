import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessQuickPicker } from "@components/editor/HarnessQuickPicker";
import { ModelQuickPicker } from "@components/editor/ModelQuickPicker";
import { AgentQuickPicker } from "@components/editor/AgentQuickPicker";
import { SkillsQuickPicker } from "@components/editor/SkillsQuickPicker";
import { ContextQuickPicker } from "@components/editor/ContextQuickPicker";
import { PermissionsQuickPicker } from "@components/editor/PermissionsQuickPicker";
import { ExecutionModeQuickPicker } from "@components/editor/ExecutionModeQuickPicker";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { EDIT_WORKFLOW_VALUE_TITLE } from "@components/shared/InheritEditButton";
import { FOOTER_PICKERS } from "@root/types/DashboardConstants";

const media = vi.hoisted(() => ({ mobile: false }));
vi.mock("@hooks/useMediaQuery", () => ({ useIsMobile: () => media.mobile }));

const cases = [
  {
    name: "harness",
    heading: "Prompt Harness",
    picker: FOOTER_PICKERS.HARNESS,
    page: "harness",
    render: (isNarrow: boolean) => (
      <HarnessQuickPicker isNarrow={isNarrow} showLabel />
    ),
  },
  {
    name: "model",
    heading: "Prompt Model",
    picker: FOOTER_PICKERS.MODEL,
    page: "harness",
    render: (isNarrow: boolean) => (
      <ModelQuickPicker isNarrow={isNarrow} showLabel />
    ),
  },
  {
    name: "agent",
    heading: "Prompt Agent",
    picker: FOOTER_PICKERS.AGENT,
    page: "harness",
    render: (isNarrow: boolean) => (
      <AgentQuickPicker isNarrow={isNarrow} showLabel />
    ),
  },
  {
    name: "skills",
    heading: "Prompt Skills",
    picker: FOOTER_PICKERS.SKILLS,
    page: "harness",
    render: (isNarrow: boolean) => (
      <SkillsQuickPicker isNarrow={isNarrow} showLabel />
    ),
  },
  {
    name: "context",
    heading: "Prompt Resume Session",
    picker: FOOTER_PICKERS.CONTEXT,
    page: "harness",
    render: (isNarrow: boolean) => (
      <ContextQuickPicker isNarrow={isNarrow} showLabel />
    ),
  },
  {
    name: "permissions",
    heading: "Prompt Permission Mode",
    picker: FOOTER_PICKERS.PERMISSIONS,
    page: "permissions",
    render: (isNarrow: boolean) => (
      <PermissionsQuickPicker isNarrow={isNarrow} showLabel />
    ),
  },
  {
    name: "execution mode",
    heading: "Prompt Execution Mode",
    picker: FOOTER_PICKERS.EXECUTION_MODE,
    page: "harness",
    render: () => <ExecutionModeQuickPicker />,
  },
];

describe.each(cases)(
  "$name footer workflow value",
  ({ heading, picker, page, render: renderPicker }) => {
    beforeEach(() => {
      media.mobile = false;
      useEditorStore.getState().resetEditor();
      useSettingsStore.getState().resetSettings();
      useUiStore.getState().resetUi();
    });

    it.each([
      { layout: "wide", mobile: false, isNarrow: false },
      { layout: "narrow", mobile: true, isNarrow: true },
      { layout: "narrow footer in wide app", mobile: false, isNarrow: true },
    ])(
      "opens the correct page and closes the popup in $layout layout",
      async ({ mobile, isNarrow }) => {
        media.mobile = mobile;
        const user = userEvent.setup();
        render(renderPicker(isNarrow));
        act(() => useUiStore.getState().setFooterOpenPicker(picker));
        expect(
          await screen.findByRole("heading", { name: heading })
        ).toBeInTheDocument();
        const priorValue = { ...useEditorStore.getState().properties };
        await user.click(
          screen.getByRole("button", { name: EDIT_WORKFLOW_VALUE_TITLE })
        );
        expect(useUiStore.getState().footerOpenPicker).toBeNull();
        expect(useUiStore.getState().workflowPropertiesActivePage).toBe(page);
        expect(useEditorStore.getState().properties).toEqual(priorValue);
        if (mobile)
          expect(useUiStore.getState().mobileWorkflowPropsOpen).toBe(true);
        else expect(useUiStore.getState().settingsCollapsed).toBe(false);
      }
    );
  }
);
