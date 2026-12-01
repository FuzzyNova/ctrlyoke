import React from "react";
import {
  INLINE_COPY_SOURCE_KINDS,
  INLINE_WORKFLOW_CARD_TEXT as TEXT,
} from "@root/types/DashboardConstants";
import type {
  InlineCopyReport,
  UnresolvableReference,
} from "@root/types/CtrlYokeTypes";
import {
  blockingReferences,
  useInlineCopyStore,
  warningReferences,
} from "@store/inlineCopyStore";
import { Modal } from "../shared/Modal";
import { Button } from "../shared/Button";

/** Control ids, literal in webview source like the editor's other controls. */
export const INLINE_COPY_MODAL_CONTROL_IDS = {
  confirm: "inline-copy-confirm",
  cancel: "inline-copy-cancel",
} as const;

const LIST_CLASS = "mt-1 list-disc pl-5 text-sm text-foreground";
const NOTE_CLASS = "mt-1 text-sm text-description-fg";

const KeyList: React.FC<{ intro: string; items: readonly string[] }> = ({
  intro,
  items,
}) => (
  <section className="mt-3">
    <p className="text-foreground">{intro}</p>
    <ul className={LIST_CLASS}>
      {items.map((item) => (
        <li key={item} className="font-mono">
          {item}
        </li>
      ))}
    </ul>
  </section>
);

const ReferenceList: React.FC<{
  intro: string;
  references: readonly UnresolvableReference[];
  role?: "alert";
}> = ({ intro, references, role }) => (
  <section className="mt-3" role={role}>
    <p className="text-foreground">{intro}</p>
    <ul className={LIST_CLASS}>
      {references.map((reference) => (
        <li key={`${reference.pointer}\n${reference.reference}`}>
          <span className="font-mono">{reference.reference}</span>{" "}
          <span className="text-description-fg">
            ({TEXT.COPY_UNRESOLVABLE_REASONS[reference.reason]},{" "}
            <span className="font-mono">{reference.pointer}</span>)
          </span>
        </li>
      ))}
    </ul>
  </section>
);

const SourceSection: React.FC<{ report: InlineCopyReport }> = ({ report }) => {
  const { source } = report;
  if (source.kind === INLINE_COPY_SOURCE_KINDS.FILE) {
    return (
      <section>
        <p className="text-foreground">{TEXT.COPY_SOURCE_FILE}</p>
        <p className="mt-1 break-all font-mono text-sm text-foreground">
          {source.path}
        </p>
      </section>
    );
  }
  return (
    <section>
      <p className="text-foreground">
        {source.runRef
          ? TEXT.COPY_SOURCE_HEAD_RUN
          : TEXT.COPY_SOURCE_HEAD_DRAFT}
      </p>
    </section>
  );
};

/**
 * Confirms (or explains the refusal of) a copy before it touches the step
 * draft: where the copy came from and what it left out. Nothing is written
 * until Confirm, and a refusal changes nothing. Our own modal, never a native
 * dialog, so hosted browser clients see it too.
 */
export const InlineCopyConfirmModal: React.FC<{ queue?: boolean }> = ({
  queue = false,
}) => {
  const outcome = useInlineCopyStore((s) => s.outcome);
  if (!outcome || !!outcome.queue !== queue) return null;
  const close = () => useInlineCopyStore.getState().dismiss();

  if (!outcome.ok) {
    return (
      <Modal
        isOpen
        onClose={close}
        title={TEXT.COPY_REFUSED_TITLE}
        size="sm"
        footer={
          <Button
            id={INLINE_COPY_MODAL_CONTROL_IDS.cancel}
            variant="secondary"
            size="md"
            onClick={close}
          >
            {TEXT.COPY_CLOSE}
          </Button>
        }
      >
        <p role="alert" className="text-foreground">
          {outcome.message}
        </p>
      </Modal>
    );
  }

  const { report } = outcome;
  const blocking = blockingReferences(report);
  const warnings = warningReferences(report);
  const trustRoots = report.droppedTrustedExternalRoots;
  return (
    <Modal
      isOpen
      onClose={close}
      title={TEXT.COPY_CONFIRM_TITLE}
      size="md"
      footer={
        <>
          <Button
            id={INLINE_COPY_MODAL_CONTROL_IDS.cancel}
            variant="secondary"
            size="md"
            onClick={close}
          >
            {TEXT.COPY_CANCEL}
          </Button>
          <Button
            id={INLINE_COPY_MODAL_CONTROL_IDS.confirm}
            variant="primary"
            size="md"
            disabled={blocking.length > 0}
            onClick={() => useInlineCopyStore.getState().confirm()}
          >
            {TEXT.COPY_CONFIRM}
          </Button>
        </>
      }
    >
      <SourceSection report={report} />
      {outcome.refresh && <p className={NOTE_CLASS}>{TEXT.REFRESH_REPLACES}</p>}
      {report.droppedFileKeys.length > 0 && (
        <KeyList
          intro={TEXT.COPY_DROPPED_FILE_KEYS}
          items={report.droppedFileKeys}
        />
      )}
      {trustRoots !== undefined &&
        (trustRoots === null || trustRoots.length === 0 ? (
          <section className="mt-3">
            <p className="text-foreground">
              {TEXT.COPY_DROPPED_TRUST_ROOTS_NONE}
            </p>
          </section>
        ) : (
          <KeyList intro={TEXT.COPY_DROPPED_TRUST_ROOTS} items={trustRoots} />
        ))}
      {report.droppedDefaultedKeys.length > 0 && (
        <section className="mt-3">
          <p className="text-foreground">{TEXT.COPY_DROPPED_DEFAULTED_KEYS}</p>
          <ul className={LIST_CLASS}>
            {report.droppedDefaultedKeys.map((key) => (
              <li key={key} className="font-mono">
                {key}
              </li>
            ))}
          </ul>
          {report.defaultedKeysInferred && (
            <p className={NOTE_CLASS}>{TEXT.COPY_DEFAULTED_KEYS_INFERRED}</p>
          )}
        </section>
      )}
      {report.excludedCliVars.length > 0 && (
        <KeyList
          intro={TEXT.COPY_EXCLUDED_CLI_VARS}
          items={report.excludedCliVars}
        />
      )}
      {blocking.length > 0 && (
        <ReferenceList
          intro={TEXT.COPY_UNRESOLVABLE_BLOCKING}
          references={blocking}
          role="alert"
        />
      )}
      {warnings.length > 0 && (
        <ReferenceList
          intro={TEXT.COPY_UNRESOLVABLE_WARNING}
          references={warnings}
        />
      )}
    </Modal>
  );
};
