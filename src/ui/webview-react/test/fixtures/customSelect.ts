import { fireEvent, within } from "@testing-library/react";

/** The listbox a CustomSelect trigger controls, opening it first if needed. */
export function openCustomSelect(trigger: HTMLElement): HTMLElement {
  if (trigger.getAttribute("aria-expanded") !== "true")
    fireEvent.click(trigger);
  const listboxId = trigger.getAttribute("aria-controls");
  const listbox = listboxId ? document.getElementById(listboxId) : null;
  if (!listbox) {
    throw new Error(
      `No listbox for trigger "${trigger.textContent ?? ""}" (aria-controls=${listboxId ?? "none"}).`
    );
  }
  return listbox;
}

function optionButtons(listbox: HTMLElement): HTMLElement[] {
  // Each option row's first button is the option itself; the rest are its
  // hide/unhide toggles, which carry an aria-label of their own.
  return within(listbox)
    .queryAllByRole("button")
    .filter(
      (button) =>
        !/^(Hide|Unhide) this /.test(button.getAttribute("aria-label") ?? "")
    );
}

function optionText(button: HTMLElement): string {
  return (button.textContent ?? "").trim();
}

/** The option labels a CustomSelect lists, in order. */
export function customSelectOptionLabels(trigger: HTMLElement): string[] {
  const labels = optionButtons(openCustomSelect(trigger)).map(optionText);
  fireEvent.click(trigger);
  return labels;
}

/**
 * Open a CustomSelect and click the option whose text starts with `label` (a
 * row's text also holds its description line) or matches `label`.
 */
export function chooseCustomSelectOption(
  trigger: HTMLElement,
  label: string | RegExp
): void {
  const options = optionButtons(openCustomSelect(trigger));
  const match = options.find((option) =>
    typeof label === "string"
      ? optionText(option).startsWith(label)
      : label.test(optionText(option))
  );
  if (!match) {
    throw new Error(
      `No option matching ${String(label)}. Saw: ${options
        .map((option) => JSON.stringify(optionText(option)))
        .join(", ")}`
    );
  }
  fireEvent.click(match);
}
