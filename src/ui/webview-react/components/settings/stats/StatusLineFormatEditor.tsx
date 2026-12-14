import { useEffect, useRef, useState } from "react";
import { ActionButton } from "@components/shared/ActionButton";
import { Button } from "@components/shared/Button";
import { LocalTextInput } from "@components/shared/LocalInputs";
import { DndContext, closestCenter, type DragEndEvent } from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
  useSortable,
  arrayMove,
} from "@dnd-kit/sortable";
import {
  DEFAULT_STATUS_LINE_FORMAT,
  STATUS_LINE_COLOR_IDS,
  STATUS_LINE_COLOR_SWATCHES,
  STATUS_LINE_FIELD_IDS,
  STATUS_LINE_FIELD_REGISTRY,
  STATUS_LINE_FORMAT_SEGMENT_TYPES,
  STATUS_LINE_FORMAT_HARNESSES,
  STATUS_LINE_COLOR_NAMES,
  type StatusLineColorId,
  type StatusLineFieldId,
  type StatusLineSegment,
  type StatusLineFormatHarness,
  type UsagePercentDirection,
} from "@root/utils/StatuslineFormat";
import type { HarnessUsageSnapshot } from "@root/types/UsageTypes";
import { DRAG_HANDLE_TOUCH_ACTION_STYLE } from "@utils/dndKit";
import { useSortableDndSensors } from "@hooks/useSortableDndSensors";
import { StatusLinePreview } from "./StatusLinePreview";
import { Icon } from "../../shared/Icon";

const MAX_LITERAL_LENGTH = 64;
const STATUS_LINE_FIELD_LIST: readonly StatusLineFieldId[] = Object.values(
  STATUS_LINE_FIELD_IDS
);
const STATUS_LINE_COLOR_LIST = Object.keys(
  STATUS_LINE_COLOR_IDS
) as StatusLineColorId[];

interface Props {
  format: StatusLineSegment[];
  onCommit: (format: StatusLineSegment[]) => void;
  harness?: StatusLineFormatHarness;
  snapshot?: HarnessUsageSnapshot;
  percentDirection?: UsagePercentDirection;
  hidePreview?: boolean;
  onDraftChange?: (format: StatusLineSegment[]) => void;
  title?: string;
  searchId?: string;
}

function cloneDefaultFormat(): StatusLineSegment[] {
  return DEFAULT_STATUS_LINE_FORMAT.map((segment): StatusLineSegment => ({
    ...segment,
  }));
}

function fieldLabel(field: StatusLineFieldId): string {
  return STATUS_LINE_FIELD_REGISTRY[field].label;
}

function colorLabel(color: StatusLineColorId): string {
  return color === STATUS_LINE_COLOR_NAMES.DEFAULT
    ? "Default"
    : `${color.slice(0, 1).toUpperCase()}${color.slice(1)}`;
}

type SegmentRowProps = {
  id: string;
  index: number;
  segment: StatusLineSegment;
  onUpdateLiteral: (index: number, text: string) => void;
  onUpdateFieldLabel: (index: number, label: string) => void;
  onUpdateColor: (index: number, color: StatusLineColorId) => void;
  onRemove: (index: number) => void;
};

function SortableSegmentRow({
  id,
  index,
  segment,
  onUpdateLiteral,
  onUpdateFieldLabel,
  onUpdateColor,
  onRemove,
}: SegmentRowProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id });
  const style = {
    // Restrict to vertical axis only — prevent horizontal drift during drag
    transform: transform ? `translate3d(0, ${transform.y}px, 0)` : undefined,
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className="flex flex-wrap items-center gap-2 rounded-sm border border-input-border bg-input-bg px-2 py-1"
    >
      <span
        className="flex shrink-0 cursor-grab active:cursor-grabbing items-center justify-center text-description-fg hover:text-foreground"
        style={DRAG_HANDLE_TOUCH_ACTION_STYLE}
        {...listeners}
        {...attributes}
        aria-label={`Drag to reorder segment ${index + 1}`}
      >
        <Icon name="grabber" className="text-xs" />
      </span>
      <span
        className="text-xs text-description-fg w-5 shrink-0 text-center"
        data-settings-search-ignore
      >
        {index + 1}
      </span>
      {segment.type === STATUS_LINE_FORMAT_SEGMENT_TYPES.FIELD ? (
        <div className="flex min-w-0 flex-1 items-center gap-2 text-sm text-foreground">
          <span
            className="truncate"
            title={STATUS_LINE_FIELD_REGISTRY[segment.field].description}
          >
            {fieldLabel(segment.field)}
          </span>
          {STATUS_LINE_FIELD_REGISTRY[segment.field].labelSlot && (
            <LocalTextInput
              value={segment.label ?? ""}
              onCommit={(label) => onUpdateFieldLabel(index, label)}
              maxLength={MAX_LITERAL_LENGTH}
              aria-label={`Custom label for ${fieldLabel(segment.field)}`}
              placeholder="Default label"
              className="min-w-0 w-32 bg-input-bg border border-input-border rounded-sm px-2 py-1 text-xs text-foreground focus:outline-hidden focus:border-focus-border"
            />
          )}
        </div>
      ) : (
        <LocalTextInput
          value={segment.text.slice(0, MAX_LITERAL_LENGTH)}
          onCommit={(text) => onUpdateLiteral(index, text)}
          maxLength={MAX_LITERAL_LENGTH}
          aria-label={`Custom text segment ${index + 1}`}
          placeholder="Custom text"
          className="min-w-0 flex-1 bg-input-bg border border-input-border rounded-sm px-2 py-1 text-sm text-foreground focus:outline-hidden focus:border-focus-border font-mono"
        />
      )}
      <div
        // order-1 (mobile) drops this below the remove button onto its own
        // full-width line so the field name/input has room to breathe on
        // narrow screens; order-0 + w-auto restores the original inline
        // layout from the sm breakpoint up.
        className="order-1 sm:order-0 flex w-full sm:w-auto shrink-0 items-center justify-center gap-1 pt-1 sm:justify-start sm:gap-0.5 sm:pt-0"
        role="group"
        aria-label={`Color for segment ${index + 1}`}
      >
        {STATUS_LINE_COLOR_LIST.map((color) => (
          <button
            key={color}
            type="button"
            onClick={() => onUpdateColor(index, color)}
            aria-label={`${colorLabel(color)} color for segment ${index + 1}`}
            aria-pressed={
              (segment.color ?? STATUS_LINE_COLOR_NAMES.DEFAULT) === color
            }
            title={colorLabel(color)}
            className={`h-4 w-4 rounded-full border transition-transform ${
              (segment.color ?? STATUS_LINE_COLOR_NAMES.DEFAULT) === color
                ? "scale-125 border-2 border-focus-border ring-2 ring-focus-border ring-offset-2 ring-offset-input-bg"
                : "border-input-border"
            }`}
            style={{ backgroundColor: STATUS_LINE_COLOR_SWATCHES[color] }}
          />
        ))}
      </div>
      <Button
        type="button"
        variant="danger"
        size="sm"
        onClick={() => onRemove(index)}
        aria-label={`Remove segment ${index + 1}`}
        title="Remove segment"
        className="shrink-0 px-1.5"
      >
        <Icon name="trash" />
      </Button>
    </div>
  );
}

export function StatusLineFormatEditor({
  format,
  onCommit,
  harness = STATUS_LINE_FORMAT_HARNESSES.CLAUDE,
  snapshot,
  percentDirection = "used",
  hidePreview = false,
  onDraftChange,
  title = "Status line format",
  searchId = "landmark:statusline:format",
}: Props) {
  const [draftFormat, setDraftFormat] = useState(format);
  const idCounterRef = useRef(0);
  const nextId = () => `statusline-segment-${idCounterRef.current++}`;
  const [segmentIds, setSegmentIds] = useState<string[]>(() =>
    format.map(() => nextId())
  );

  useEffect(() => {
    setDraftFormat(format);
    setSegmentIds(format.map(() => nextId()));
  }, [format]);

  const commit = (nextFormat: StatusLineSegment[]) => {
    setDraftFormat(nextFormat);
    onDraftChange?.(nextFormat);
    onCommit(nextFormat);
  };

  const excludeField = (index: number) => {
    commit(draftFormat.filter((_, segmentIndex) => segmentIndex !== index));
    setSegmentIds((prev) =>
      prev.filter((_, segmentIndex) => segmentIndex !== index)
    );
  };

  const includeField = (field: StatusLineFieldId) => {
    commit([...draftFormat, { type: "field", field }]);
    setSegmentIds((prev) => [...prev, nextId()]);
  };

  const updateLiteral = (index: number, text: string) => {
    const nextFormat = draftFormat.map((segment, segmentIndex) =>
      segmentIndex === index &&
      segment.type === STATUS_LINE_FORMAT_SEGMENT_TYPES.LITERAL
        ? { ...segment, text: text.slice(0, MAX_LITERAL_LENGTH) }
        : segment
    );
    commit(nextFormat);
  };

  const updateSegmentColor = (index: number, color: StatusLineColorId) => {
    const nextFormat = draftFormat.map((segment, segmentIndex) =>
      segmentIndex === index
        ? {
            ...segment,
            ...(color === STATUS_LINE_COLOR_NAMES.DEFAULT
              ? { color: undefined }
              : { color }),
          }
        : segment
    );
    commit(nextFormat);
  };

  const updateFieldLabel = (index: number, label: string) => {
    const nextFormat = draftFormat.map((segment, segmentIndex) =>
      segmentIndex === index &&
      segment.type === STATUS_LINE_FORMAT_SEGMENT_TYPES.FIELD
        ? { ...segment, label: label.slice(0, MAX_LITERAL_LENGTH) }
        : segment
    );
    commit(nextFormat);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const oldIndex = segmentIds.indexOf(String(active.id));
    const newIndex = segmentIds.indexOf(String(over.id));
    if (oldIndex === -1 || newIndex === -1) return;

    setSegmentIds((prev) => arrayMove(prev, oldIndex, newIndex));
    commit(arrayMove(draftFormat, oldIndex, newIndex));
  };

  const sensors = useSortableDndSensors();

  const includedFields = new Set(
    draftFormat.flatMap((segment) =>
      segment.type === STATUS_LINE_FORMAT_SEGMENT_TYPES.FIELD
        ? [segment.field]
        : []
    )
  );

  return (
    <section
      className="rounded-sm border border-panel-border bg-panel-bg p-2 space-y-2"
      aria-label="Status line format"
    >
      <div>
        <h4
          data-settings-search-id={searchId}
          className="text-xs font-semibold uppercase text-description-fg tracking-wide"
        >
          {title}
        </h4>
        <p className="text-xs text-description-fg mt-1">
          Choose the fields to show and arrange them in terminal order.
        </p>
        <p className="text-xs text-description-fg mt-1">
          An explicit color overrides a field&apos;s automatic coloring,
          including the context warning/danger bands.
        </p>
      </div>

      {!hidePreview && (
        <StatusLinePreview
          format={draftFormat}
          harness={harness}
          snapshot={snapshot}
          percentDirection={percentDirection}
        />
      )}

      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={handleDragEnd}
      >
        <SortableContext
          items={segmentIds}
          strategy={verticalListSortingStrategy}
        >
          <div className="space-y-1" aria-label="Status line format segments">
            {draftFormat.map((segment, index) => (
              <SortableSegmentRow
                key={segmentIds[index]}
                id={segmentIds[index]}
                index={index}
                segment={segment}
                onUpdateLiteral={updateLiteral}
                onUpdateFieldLabel={updateFieldLabel}
                onUpdateColor={updateSegmentColor}
                onRemove={excludeField}
              />
            ))}
          </div>
        </SortableContext>
      </DndContext>

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => {
            commit([...draftFormat, { type: "literal", text: "" }]);
            setSegmentIds((prev) => [...prev, nextId()]);
          }}
        >
          Add custom text
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => {
            const next = cloneDefaultFormat();
            commit(next);
            setSegmentIds(next.map(() => nextId()));
          }}
        >
          Reset to default
        </Button>
      </div>

      {STATUS_LINE_FIELD_LIST.some((field) => !includedFields.has(field)) && (
        <div className="border-t border-panel-border pt-2">
          <p className="text-xs text-description-fg mb-1">Available fields</p>
          <div className="flex flex-wrap gap-2">
            {STATUS_LINE_FIELD_LIST.filter(
              (field) => !includedFields.has(field)
            ).map((field) => (
              <ActionButton
                key={field}
                label={fieldLabel(field)}
                icon="add"
                onClick={() => includeField(field)}
                title={STATUS_LINE_FIELD_REGISTRY[field].description}
                ariaLabel={`Include ${fieldLabel(field)}`}
              />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
