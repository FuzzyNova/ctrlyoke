interface ManagePresetsLinkProps {
  /** Which catalog the link opens, for the accessible name. */
  catalog: string;
  onClick: () => void;
}

/**
 * The small link under a field that picks a preset: it opens the matching
 * section on the Definitions page, where the catalog is edited.
 */
export function ManagePresetsLink({
  catalog,
  onClick,
}: ManagePresetsLinkProps) {
  return (
    <button
      type="button"
      className="self-start text-xxs text-link-fg underline-offset-2 hover:underline cursor-pointer"
      aria-label={`Manage ${catalog} presets`}
      title={`Open the ${catalog} presets on the Definitions page`}
      onClick={onClick}
    >
      Manage presets
    </button>
  );
}
