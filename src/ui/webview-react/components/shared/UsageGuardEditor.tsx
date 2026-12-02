import { useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { DndContext, closestCenter, type DragEndEvent } from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import type { WorkflowUsageGuard } from "@root/types/CtrlYokeTypes";
import {
  DEFAULT_USAGE_GUARD_PAUSE_PERCENT,
  HARNESS_DISPLAY_ORDER,
  HARNESS_INFO,
  type HarnessId,
} from "@root/types/DashboardConstants";
import { schemaAriaLabel, schemaFieldTitle } from "@utils/schemaPropertyLabels";
import { DRAG_HANDLE_TOUCH_ACTION_STYLE } from "@utils/dndKit";
import { useSortableDndSensors } from "@hooks/useSortableDndSensors";
import { HarnessIcon } from "./HarnessIcon";
import { Icon } from "./Icon";

const MIN_PERCENT = 1;
const MAX_PERCENT = 100;
/** Tooltip and screen-reader text for the outlined primary-harness row. */
const PRIMARY_HARNESS_HINT =
  "This workflow's harness. Steps running on it never fall back to it.";

/** The guard a toggle turns on: the settings default when there is one, else 90%. */
export function initialUsageGuard(
  settingsDefault: WorkflowUsageGuard | null | undefined
): WorkflowUsageGuard {
  return (
    settingsDefault ?? {
      pauseAtPercentUsed: DEFAULT_USAGE_GUARD_PAUSE_PERCENT,
    }
  );
}

/** A whole percentage the schema accepts, or undefined. */
function parsePercent(text: string): number | undefined {
  const value = Number(text);
  return Number.isInteger(value) && value >= MIN_PERCENT && value <= MAX_PERCENT
    ? value
    : undefined;
}

/** `guard` with its fallback list replaced; an empty list drops the key. */
function withFallbacks(
  guard: WorkflowUsageGuard,
  fallbackHarnesses: HarnessId[]
): WorkflowUsageGuard {
  const { fallbackHarnesses: _previous, ...rest } = guard;
  return fallbackHarnesses.length > 0 ? { ...rest, fallbackHarnesses } : rest;
}

interface UsageGuardEditorProps {
  /** The guard being edited. Only rendered while the guard is on. */
  value: WorkflowUsageGuard;
  onChange: (next: WorkflowUsageGuard) => void;
  /** `usageGuard` in a workflow, `defaults.usageGuard` in settings. */
  schemaPath: string;
  idPrefix: string;
  /** Marked in the fallback list: a step never falls back to its own harness. */
  primaryHarness?: HarnessId;
}

/**
 * The quota guard's controls once it is on: the pause threshold, resume at
 * reset, and an ordered fallback-harness list. Used by the workflow
 * properties panel and the settings defaults page, which own the on/off
 * toggle and decide what "off" writes.
 */
export function UsageGuardEditor({
  value,
  onChange,
  schemaPath,
  idPrefix,
  primaryHarness,
}: UsageGuardEditorProps) {
  const percentId = `${idPrefix}-percent`;
  const resumeId = `${idPrefix}-resume`;
  const fallbacksId = `${idPrefix}-fallbacks`;

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-1">
        <label
          htmlFor={percentId}
          title={schemaFieldTitle(
            "Pause at",
            `${schemaPath}.pauseAtPercentUsed`
          )}
          className="text-xs text-description-fg"
        >
          Pause when a quota window reaches
        </label>
        <PercentInput
          id={percentId}
          value={value.pauseAtPercentUsed}
          ariaLabel={schemaAriaLabel(
            "Pause at percent used",
            `${schemaPath}.pauseAtPercentUsed`
          )}
          onCommit={(pauseAtPercentUsed) =>
            onChange({ ...value, pauseAtPercentUsed })
          }
        />
      </div>

      <label
        htmlFor={resumeId}
        title={schemaFieldTitle(
          "Resume after reset",
          `${schemaPath}.resumeAtReset`
        )}
        className="flex items-center gap-2 text-xs text-foreground cursor-pointer"
      >
        <input
          id={resumeId}
          type="checkbox"
          checked={value.resumeAtReset !== false}
          onChange={(event) => {
            // true is the default, so turning it back on drops the key.
            const { resumeAtReset: _previous, ...rest } = value;
            onChange(
              event.target.checked ? rest : { ...rest, resumeAtReset: false }
            );
          }}
          className="w-4 h-4 accent-focus-border cursor-pointer"
        />
        Resume automatically after the window resets
      </label>

      <FallbackHarnessList
        id={fallbacksId}
        schemaPath={`${schemaPath}.fallbackHarnesses`}
        selected={value.fallbackHarnesses ?? []}
        primaryHarness={primaryHarness}
        onChange={(fallbackHarnesses) =>
          onChange(withFallbacks(value, fallbackHarnesses))
        }
      />
    </div>
  );
}

/**
 * A whole-number percent field with a trailing `%`. Keeps the typed text
 * locally and commits only a valid 1–100 value, so clearing the field to
 * retype never turns the guard off; blur restores the committed value.
 */
function PercentInput({
  id,
  value,
  ariaLabel,
  onCommit,
}: {
  id: string;
  value: number;
  ariaLabel: string;
  onCommit: (value: number) => void;
}) {
  const [text, setText] = useState(String(value));
  const focused = useRef(false);

  useEffect(() => {
    if (!focused.current) setText(String(value));
  }, [value]);

  const invalid = parsePercent(text) === undefined;

  return (
    <div
      className={`flex w-28 items-center rounded-sm border bg-input-bg focus-within:border-focus-border ${
        invalid ? "border-input-error-border" : "border-input-border"
      }`}
    >
      <input
        id={id}
        type="number"
        inputMode="numeric"
        min={MIN_PERCENT}
        max={MAX_PERCENT}
        step={1}
        value={text}
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        onFocus={() => {
          focused.current = true;
        }}
        onChange={(event) => {
          setText(event.target.value);
          const next = parsePercent(event.target.value);
          if (next !== undefined && next !== value) onCommit(next);
        }}
        onBlur={() => {
          focused.current = false;
          setText(String(value));
        }}
        className="min-w-0 flex-1 bg-transparent px-2 py-1 text-sm text-foreground focus:outline-hidden"
      />
      <span className="pr-2 text-sm text-description-fg" aria-hidden="true">
        %
      </span>
    </div>
  );
}

/**
 * Every harness in one vertical list: the chosen fallbacks first, in the
 * order they are tried, each with a drag handle; the rest below, unchecked.
 * Checking a harness appends it to the order and unchecking removes it, so
 * the list on screen is always exactly what is saved.
 */
function FallbackHarnessList({
  id,
  schemaPath,
  selected,
  primaryHarness,
  onChange,
}: {
  id: string;
  schemaPath: string;
  selected: readonly HarnessId[];
  primaryHarness?: HarnessId;
  onChange: (next: HarnessId[]) => void;
}) {
  const sensors = useSortableDndSensors();
  const unselected = HARNESS_DISPLAY_ORDER.filter(
    (harnessId) => !selected.includes(harnessId)
  );

  const handleDragEnd = (event: DragEndEvent) => {
    if (!event.over || event.active.id === event.over.id) return;
    const from = selected.indexOf(event.active.id as HarnessId);
    const to = selected.indexOf(event.over.id as HarnessId);
    if (from === -1 || to === -1) return;
    onChange(arrayMove([...selected], from, to));
  };

  return (
    <div className="flex flex-col gap-1">
      <span
        id={`${id}-label`}
        title={schemaFieldTitle("Fallback harnesses", schemaPath)}
        className="text-xs text-description-fg"
      >
        Instead of pausing, move the step to the first fallback with room. Drag
        to set the order they are tried in.
      </span>
      <div
        role="list"
        aria-labelledby={`${id}-label`}
        className="flex flex-col gap-1"
      >
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
        >
          <SortableContext
            items={[...selected]}
            strategy={verticalListSortingStrategy}
          >
            {selected.map((harnessId, index) => (
              <SortableFallbackRow
                key={harnessId}
                id={id}
                harnessId={harnessId}
                position={index + 1}
                isPrimary={harnessId === primaryHarness}
                onRemove={() =>
                  onChange(selected.filter((other) => other !== harnessId))
                }
              />
            ))}
          </SortableContext>
        </DndContext>
        {unselected.map((harnessId) => (
          <FallbackRowBody
            key={harnessId}
            id={id}
            harnessId={harnessId}
            checked={false}
            isPrimary={harnessId === primaryHarness}
            onToggle={() => onChange([...selected, harnessId])}
          />
        ))}
      </div>
    </div>
  );
}

function SortableFallbackRow({
  id,
  harnessId,
  position,
  isPrimary,
  onRemove,
}: {
  id: string;
  harnessId: HarnessId;
  position: number;
  isPrimary: boolean;
  onRemove: () => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: harnessId });
  const name = HARNESS_INFO[harnessId].name;

  return (
    <FallbackRowBody
      id={id}
      harnessId={harnessId}
      checked
      isPrimary={isPrimary}
      onToggle={onRemove}
      rowRef={setNodeRef}
      style={{
        transform: transform
          ? `translate3d(0, ${transform.y}px, 0)`
          : undefined,
        transition,
        opacity: isDragging ? 0.5 : 1,
      }}
      handle={
        <button
          type="button"
          className="shrink-0 cursor-grab text-description-fg hover:text-foreground active:cursor-grabbing"
          style={DRAG_HANDLE_TOUCH_ACTION_STYLE}
          {...listeners}
          {...attributes}
          aria-label={`Drag to reorder ${name}, fallback ${position}`}
        >
          <Icon name="grabber" className="text-xs" />
        </button>
      }
    />
  );
}

function FallbackRowBody({
  id,
  harnessId,
  checked,
  isPrimary,
  onToggle,
  rowRef,
  style,
  handle,
}: {
  id: string;
  harnessId: HarnessId;
  checked: boolean;
  isPrimary: boolean;
  onToggle: () => void;
  rowRef?: (node: HTMLElement | null) => void;
  style?: CSSProperties;
  handle?: ReactNode;
}) {
  const checkboxId = `${id}-${harnessId}`;
  const name = HARNESS_INFO[harnessId].name;
  // The workflow's own harness is outlined rather than labelled, so the
  // narrow panel keeps room for the harness name.
  const borderClass = isPrimary
    ? "border-focus-border"
    : checked
      ? "border-input-border"
      : "border-transparent";

  return (
    <div
      ref={rowRef}
      role="listitem"
      style={style}
      title={isPrimary ? PRIMARY_HARNESS_HINT : undefined}
      className={`flex items-center gap-2 rounded-sm border px-2 py-1 ${borderClass} ${
        checked ? "bg-input-bg" : "opacity-70"
      }`}
    >
      {/* Keeps unchecked rows aligned under the handles of checked ones. */}
      {handle ?? <span className="w-3 shrink-0" aria-hidden="true" />}
      <input
        id={checkboxId}
        type="checkbox"
        checked={checked}
        onChange={onToggle}
        className="w-4 h-4 shrink-0 accent-focus-border cursor-pointer"
        aria-label={`Use ${name} as a fallback`}
      />
      <label
        htmlFor={checkboxId}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm text-foreground"
      >
        <HarnessIcon harnessId={harnessId} size={14} />
        <span className="truncate">{name}</span>
        {isPrimary && <span className="sr-only">, {PRIMARY_HARNESS_HINT}</span>}
      </label>
    </div>
  );
}
