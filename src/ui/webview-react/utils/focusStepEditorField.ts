/**
 * Focus the step editor's first writable control: the prompt editor, the
 * script field, or (for a sub-workflow step) the first control of the form.
 * Returns whether something took focus.
 *
 * Called twice by the Add step flow. iOS only raises the keyboard when
 * `focus()` runs inside the tap's own task, so the first call is synchronous
 * in the tap handler against whatever editor is showing; the second runs once
 * the new step is selected and the editor has switched to its kind. A focused
 * editable already holds the keyboard up, so moving focus to the right field
 * a moment later keeps it open.
 */
export function focusStepEditorField(root: ParentNode = document): boolean {
  const editor = root.querySelector<HTMLElement>(".prompt-editor");
  if (!editor) return false;
  const target =
    editor.querySelector<HTMLElement>(
      ".prompt-editor-wrapper .cm-content[contenteditable='true']"
    ) ??
    editor.querySelector<HTMLElement>(
      "textarea:not(:disabled), .cm-content[contenteditable='true']"
    ) ??
    editor
      .querySelector<HTMLElement>("[data-add-step-focus]")
      ?.querySelector<HTMLElement>(
        "button:not(:disabled), input:not(:disabled)"
      ) ??
    null;
  if (!target) return false;
  target.focus({ preventScroll: true });
  return document.activeElement === target;
}
