import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FINAL_STEP_PHASES } from "@root/types/DashboardConstants";
import { ReadStepResponseModal } from "@components/shared/ReadStepResponseModal";
import { useReadStepResponseStore } from "@store/readStepResponseStore";

const announceStepResponse = vi.hoisted(() => vi.fn());
vi.mock("@hooks/useOutputAnnouncer", () => ({ announceStepResponse }));

const OPTIONS = [
  {
    target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
    label: "Step 1, Plan",
  },
  {
    target: { kind: FINAL_STEP_PHASES.QUEUE, index: 1 },
    label: "Step 2, Build",
  },
];

describe("ReadStepResponseModal", () => {
  beforeEach(() => {
    announceStepResponse.mockClear();
    useReadStepResponseStore.getState().close();
  });

  it("renders nothing until opened", () => {
    render(<ReadStepResponseModal />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("reads the chosen step and closes", async () => {
    render(<ReadStepResponseModal />);
    act(() => useReadStepResponseStore.getState().open(OPTIONS));

    await userEvent.click(
      screen.getByRole("button", { name: "Step 2, Build" })
    );

    expect(announceStepResponse).toHaveBeenCalledWith(OPTIONS[1].target);
    expect(useReadStepResponseStore.getState().options).toBeNull();
  });
});
