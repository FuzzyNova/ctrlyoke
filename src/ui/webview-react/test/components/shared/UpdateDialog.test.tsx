import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UPDATE_CHANGELOG_URL } from "@root/types/DashboardConstants";
import { UPDATE_CHECK_STATUSES } from "@root/types/UpdateCheckTypes";
import { useUpdateCheckStore } from "@store/updateCheckStore";
import { UpdateDialog } from "@components/shared/UpdateDialog";
import {
  resetUpdateCheckStore,
  updateStatus,
} from "../../fixtures/updateCheck";

describe("UpdateDialog", () => {
  const onClose = vi.fn();

  beforeEach(() => {
    resetUpdateCheckStore();
    onClose.mockReset();
  });

  afterEach(() => {
    cleanup();
    resetUpdateCheckStore();
  });

  it("shows versions, changelog, exact install command, copy control and restart instructions", () => {
    useUpdateCheckStore.getState().setStatus(
      updateStatus({
        runningVersion: "1.2.3",
        evaluation: {
          status: UPDATE_CHECK_STATUSES.UPDATE_AVAILABLE,
          latestVersion: "2.0.0",
        },
      })
    );
    render(<UpdateDialog isOpen onClose={onClose} />);
    expect(
      screen.getByText("Current version:").parentElement
    ).toHaveTextContent("1.2.3");
    expect(screen.getByText("New version:").parentElement).toHaveTextContent(
      "2.0.0"
    );
    expect(screen.getByRole("link", { name: "What's new" })).toHaveAttribute(
      "href",
      UPDATE_CHANGELOG_URL
    );
    expect(
      screen.getByText("npm install -g ctrlyoke@2.0.0")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Copy install command" })
    ).toBeInTheDocument();
    expect(
      screen.getByText(/After installing, stop ctrlyoke server/)
    ).toBeInTheDocument();
  });

  it("shows both versions and the required Node range without an install command", () => {
    useUpdateCheckStore.getState().setStatus(
      updateStatus({
        runningVersion: "1.2.3",
        evaluation: {
          status: UPDATE_CHECK_STATUSES.NODE_UNSUPPORTED,
          latestVersion: "2.0.0",
          requiredNodeRange: ">=22.0.0",
        },
      })
    );
    render(<UpdateDialog isOpen onClose={onClose} />);
    expect(
      screen.getByText("Current version:").parentElement
    ).toHaveTextContent("1.2.3");
    expect(screen.getByText("New version:").parentElement).toHaveTextContent(
      "2.0.0"
    );
    expect(
      screen.getByText(/requires Node\.js >=22\.0\.0/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/npm install -g/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "What's new" })
    ).not.toBeInTheDocument();
  });

  it("shows the installed version and restart instruction without an install command", () => {
    useUpdateCheckStore.getState().setStatus(
      updateStatus({
        runningVersion: "1.2.3",
        evaluation: {
          status: UPDATE_CHECK_STATUSES.INSTALLED_NOT_RUNNING,
          installedVersion: "2.0.0",
          runningVersion: "1.2.3",
        },
      })
    );
    render(<UpdateDialog isOpen onClose={onClose} />);
    expect(
      screen.getByRole("dialog", { name: "Restart to finish updating" })
    ).toBeVisible();
    expect(
      screen.getByText("Current version:").parentElement
    ).toHaveTextContent("1.2.3");
    expect(
      screen.getByText("Installed version:").parentElement
    ).toHaveTextContent("2.0.0");
    expect(
      screen.getByText(
        /To finish updating, stop ctrlyoke server and start it again/
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/npm install -g/)).not.toBeInTheDocument();
  });

  it("closes when the current status no longer needs an action", () => {
    useUpdateCheckStore.getState().setStatus(
      updateStatus({
        evaluation: {
          status: UPDATE_CHECK_STATUSES.UPDATE_AVAILABLE,
          latestVersion: "2.0.0",
        },
      })
    );
    render(<UpdateDialog isOpen onClose={onClose} />);
    act(() =>
      useUpdateCheckStore.getState().setStatus(
        updateStatus({
          evaluation: {
            status: UPDATE_CHECK_STATUSES.UP_TO_DATE,
            latestVersion: "2.0.0",
          },
        })
      )
    );
    expect(onClose).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows a changed actionable status while the dialog stays open", () => {
    useUpdateCheckStore.getState().setStatus(
      updateStatus({
        runningVersion: "1.2.3",
        evaluation: {
          status: UPDATE_CHECK_STATUSES.UPDATE_AVAILABLE,
          latestVersion: "2.0.0",
        },
      })
    );
    render(<UpdateDialog isOpen onClose={onClose} />);
    act(() =>
      useUpdateCheckStore.getState().setStatus(
        updateStatus({
          runningVersion: "1.2.3",
          evaluation: {
            status: UPDATE_CHECK_STATUSES.NODE_UNSUPPORTED,
            latestVersion: "2.0.0",
            requiredNodeRange: ">=22.0.0",
          },
        })
      )
    );
    expect(
      screen.getByRole("dialog", { name: "Update ctrlyoke" })
    ).toBeVisible();
    expect(
      screen.getByText(/requires Node\.js >=22\.0\.0/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/npm install -g/)).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes from the footer", () => {
    useUpdateCheckStore.getState().setStatus(
      updateStatus({
        evaluation: {
          status: UPDATE_CHECK_STATUSES.UPDATE_AVAILABLE,
          latestVersion: "2.0.0",
        },
      })
    );
    render(<UpdateDialog isOpen onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
