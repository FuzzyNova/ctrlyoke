import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  EXTERNAL_FILE_TRUST_SCOPES,
  MESSAGE_TYPES,
} from "@root/types/DashboardConstants";
import { useChoiceStore } from "@store/choiceStore";
import { ChoiceModal } from "@components/shared/ChoiceModal";

const { sendMessage } = vi.hoisted(() => ({ sendMessage: vi.fn() }));
vi.mock("@messaging/sendMessage", () => ({ sendMessage }));

beforeEach(() => {
  sendMessage.mockClear();
  useChoiceStore.setState({ requests: [] });
});

describe("ChoiceModal", () => {
  it("renders the supplied options and returns the selected value", async () => {
    const user = userEvent.setup();
    useChoiceStore.getState().setPendingRequest({
      id: "choice-1",
      title: "Trust Parent Folder",
      detail: "Choose a scope",
      choices: [
        {
          value: EXTERNAL_FILE_TRUST_SCOPES.USER,
          label: "Trust for me (all workspaces)",
        },
        {
          value: EXTERNAL_FILE_TRUST_SCOPES.WORKSPACE,
          label: "Trust for this workspace",
        },
      ],
    });

    render(<ChoiceModal />);
    await user.click(
      screen.getByRole("radio", { name: "Trust for this workspace" })
    );
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(sendMessage).toHaveBeenCalledWith(MESSAGE_TYPES.CHOICE_RESPONSE, {
      id: "choice-1",
      value: EXTERNAL_FILE_TRUST_SCOPES.WORKSPACE,
    });
    expect(useChoiceStore.getState().requests).toEqual([]);
  });

  it("keeps the detail's line breaks and names the choices after the title", () => {
    useChoiceStore.getState().setPendingRequest({
      id: "choice-paths",
      title: "Open external file",
      detail: "Link path: /tmp/link\nReal path: /private/tmp/file",
      choices: [{ value: "first", label: "/private/tmp" }],
    });

    render(<ChoiceModal />);

    const detail = screen.getByText(/Link path/);
    expect(detail.textContent).toContain("\nReal path");
    expect(detail).toHaveClass("whitespace-pre-wrap", "wrap-break-word");
    expect(
      screen.getByRole("group", { name: "Open external file" })
    ).toHaveClass("min-w-0");
    expect(screen.getByText("/private/tmp")).toHaveClass("wrap-break-word");
  });

  it("answers queued requests in order", async () => {
    const user = userEvent.setup();
    const firstRequest = {
      id: "choice-first",
      title: "First choice",
      detail: "Choose the first scope",
      choices: [{ value: "first", label: "First scope" }],
    };
    const secondRequest = {
      id: "choice-second",
      title: "Second choice",
      detail: "Choose the second scope",
      choices: [{ value: "second", label: "Second scope" }],
    };
    useChoiceStore.getState().setPendingRequest(firstRequest);
    useChoiceStore.getState().setPendingRequest(secondRequest);

    render(<ChoiceModal />);
    expect(
      screen.getByRole("heading", { name: "First choice" })
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(sendMessage).toHaveBeenLastCalledWith(
      MESSAGE_TYPES.CHOICE_RESPONSE,
      {
        id: "choice-first",
        value: "first",
      }
    );
    expect(
      screen.getByRole("heading", { name: "Second choice" })
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Continue" }));

    expect(sendMessage).toHaveBeenLastCalledWith(
      MESSAGE_TYPES.CHOICE_RESPONSE,
      {
        id: "choice-second",
        value: "second",
      }
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(useChoiceStore.getState().requests).toEqual([]);
  });

  it("dismisses without selecting a scope", async () => {
    const user = userEvent.setup();
    useChoiceStore.getState().setPendingRequest({
      id: "choice-2",
      title: "Trust Parent Folder",
      detail: "Choose a scope",
      choices: [
        {
          value: EXTERNAL_FILE_TRUST_SCOPES.USER,
          label: "Trust for me (all workspaces)",
        },
      ],
    });

    render(<ChoiceModal />);
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(sendMessage).toHaveBeenCalledWith(MESSAGE_TYPES.CHOICE_RESPONSE, {
      id: "choice-2",
      value: null,
    });
  });
});
