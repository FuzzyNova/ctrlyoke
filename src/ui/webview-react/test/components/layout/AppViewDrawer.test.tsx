import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Modal } from "@components/shared/Modal";
import { AppViewDrawer, AppViewHost } from "@components/layout/AppViewDrawer";
import { useFocusModeEscape } from "@hooks/useFocusModeEscape";
import { useUiStore } from "@store/uiStore";

function FocusModeEscape() {
  useFocusModeEscape();
  return null;
}

function Harness({ onExited }: { onExited: () => void }) {
  const [open, setOpen] = useState(true);
  return (
    <AppViewDrawer
      open={open}
      onRequestClose={() => setOpen(false)}
      onExited={onExited}
      title="Step changes"
      icon="diff"
      subtitle="Step 1 · 2 files"
      closeLabel="Close step changes"
      footer={<button type="button">Undo</button>}
    >
      <p>body</p>
    </AppViewDrawer>
  );
}

describe("AppViewDrawer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useUiStore.getState().resetUi();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders into the app view host, below the header, when App provides one", () => {
    render(
      <>
        <div data-testid="app-views">
          <AppViewHost />
        </div>
        <div data-testid="output">
          <Harness onExited={vi.fn()} />
        </div>
      </>
    );

    const drawer = screen.getByRole("dialog", { name: "Step changes" });
    expect(screen.getByTestId("app-views")).toContainElement(drawer);
    expect(screen.getByTestId("output")).not.toContainElement(drawer);
    expect(screen.getByText("Step 1 · 2 files")).toBeInTheDocument();
  });

  it("covers the whole window above desktop focus mode, keeping it on", () => {
    useUiStore.getState().setFocusModeOpen(true);
    render(
      <>
        <div data-testid="app-views">
          <AppViewHost />
        </div>
        <Harness onExited={vi.fn()} />
      </>
    );

    const drawer = screen.getByRole("dialog", { name: "Step changes" });
    expect(screen.getByTestId("app-views")).not.toContainElement(drawer);
    expect(drawer.parentElement).toBe(document.body);
    expect(drawer).toHaveClass("fixed", "z-modal");
    expect(
      drawer.querySelector('.safe-area-spacer[aria-hidden="true"]')
    ).not.toBeNull();
    expect(useUiStore.getState().focusModeOpen).toBe(true);
  });

  it("closes the drawer before exiting desktop focus mode on Escape", () => {
    useUiStore.getState().setFocusModeOpen(true);
    render(
      <>
        <FocusModeEscape />
        <AppViewHost />
        <Harness onExited={vi.fn()} />
      </>
    );

    const drawer = screen.getByRole("dialog", { name: "Step changes" });
    fireEvent.keyDown(drawer, { key: "Escape" });
    expect(useUiStore.getState().focusModeOpen).toBe(true);
    expect(drawer).toHaveAttribute("aria-hidden", "true");

    fireEvent.keyDown(document, { key: "Escape" });
    expect(useUiStore.getState().focusModeOpen).toBe(false);
  });

  it("slides away before reporting it has closed", () => {
    const onExited = vi.fn();
    render(<Harness onExited={onExited} />);
    act(() => vi.runOnlyPendingTimers());

    fireEvent.click(screen.getByRole("button", { name: "Close step changes" }));
    const drawer = screen.getByText("Step changes").closest('[role="dialog"]');
    expect(drawer).toHaveClass("-translate-y-full");
    expect(onExited).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(250));
    expect(onExited).toHaveBeenCalledTimes(1);
  });

  it("lets a modal handle Escape before the drawer", () => {
    const onExited = vi.fn();
    const onModalClose = vi.fn();
    render(
      <>
        <Harness onExited={onExited} />
        <Modal isOpen onClose={onModalClose} title="Export run">
          Dialog
        </Modal>
      </>
    );

    fireEvent.keyDown(document, { key: "Escape" });

    expect(onModalClose).toHaveBeenCalledTimes(1);
    expect(onExited).not.toHaveBeenCalled();
  });

  it("closes on Escape and when another app view opens", () => {
    const onEscape = vi.fn();
    const escapeView = render(<Harness onExited={onEscape} />);
    fireEvent.keyDown(document, { key: "Escape" });
    act(() => vi.advanceTimersByTime(250));
    expect(onEscape).toHaveBeenCalledTimes(1);
    escapeView.unmount();

    const onSettings = vi.fn();
    render(<Harness onExited={onSettings} />);
    act(() => useUiStore.getState().toggleGlobalSettings());
    act(() => vi.advanceTimersByTime(250));
    expect(onSettings).toHaveBeenCalledTimes(1);
  });
});
