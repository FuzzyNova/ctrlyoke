import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExportOutputModal } from "@components/layout/output-section/ExportOutputModal";

function renderModal(hasOutputFilters: boolean, onChange = vi.fn()) {
  render(
    <ExportOutputModal
      hasOutputFilters={hasOutputFilters}
      applyOutputFilters={hasOutputFilters}
      onApplyOutputFiltersChange={onChange}
      includeCommand
      includeMetadata
      isStandaloneMode={false}
      stepRange=""
      stepRangeError={false}
      totalCliSteps={1}
      onClose={vi.fn()}
      onConfirm={vi.fn()}
      onCopy={vi.fn()}
      onIncludeCommandChange={vi.fn()}
      onIncludeMetadataChange={vi.fn()}
      onStepRangeChange={vi.fn()}
    />
  );
  return onChange;
}

describe("ExportOutputModal", () => {
  afterEach(cleanup);

  it("hides Apply output filters when no filter is active", () => {
    renderModal(false);
    expect(screen.queryByLabelText("Apply output filters")).toBeNull();
  });

  it("shows Apply output filters ticked when a filter is active", () => {
    const onChange = renderModal(true);
    const box = screen.getByLabelText("Apply output filters");
    expect(box).toBeChecked();
    fireEvent.click(box);
    expect(onChange).toHaveBeenCalledWith(false);
  });
});
