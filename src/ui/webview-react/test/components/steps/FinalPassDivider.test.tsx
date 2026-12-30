import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FinalPassDivider } from "@components/steps/FinalPassDivider";
import { useUiStore } from "@store/uiStore";
import { getTargetKey } from "@utils/outputProjection";
import { FINAL_STEP_PHASES } from "@root/types/DashboardConstants";

describe("FinalPassDivider", () => {
  it("renders the pass, duration and in-view bar, and selects the pass", () => {
    const onSelect = vi.fn();
    useUiStore.setState({
      outputInViewTargetKeys: [
        getTargetKey({ kind: FINAL_STEP_PHASES.FINAL_STEP, index: 1 }),
      ],
    });
    render(
      <FinalPassDivider
        loopIndex={1}
        durationSeconds={90}
        iconClass="codicon-comment"
        stepColor="#123456"
        onSelect={onSelect}
      />
    );
    const button = screen.getByRole("button", { name: "Final Step Pass 2" });
    expect(button).toHaveTextContent("Final Step Pass 2");
    expect(button).toHaveTextContent("1m 30s");
    expect(button.querySelector(".codicon-comment")).not.toBeNull();
    expect(button.querySelector('[aria-hidden="true"]')).toBeInTheDocument();
    fireEvent.click(button);
    expect(onSelect).toHaveBeenCalledWith(1);
  });

  it("stops a right-click before the list background can open its paste menu", () => {
    render(
      <FinalPassDivider
        loopIndex={0}
        iconClass="codicon-comment"
        onSelect={vi.fn()}
      />
    );
    expect(
      fireEvent.contextMenu(
        screen.getByRole("button", { name: "Final Step Pass 1" })
      )
    ).toBe(false);
  });
});
