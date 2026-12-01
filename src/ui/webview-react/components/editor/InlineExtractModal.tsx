import React, { useEffect, useState } from "react";
import {
  INLINE_EXTRACT_TRUST_SCOPES,
  INLINE_WORKFLOW_CARD_TEXT as TEXT,
} from "@root/types/DashboardConstants";
import { useInlineExtractStore } from "@store/inlineExtractStore";
import { Modal } from "../shared/Modal";
import { Button } from "../shared/Button";

export const InlineExtractModal: React.FC = () => {
  const context = useInlineExtractStore((s) => s.context);
  const pending = useInlineExtractStore((s) => s.pending);
  const error = useInlineExtractStore((s) => s.error);
  const outcome = useInlineExtractStore((s) => s.outcome);
  const [path, setPath] = useState("");
  useEffect(() => {
    if (outcome?.ok) setPath(outcome.report.filePath);
  }, [outcome]);
  if (!context) return null;
  const close = () => useInlineExtractStore.getState().dismiss();
  const list = (label: string, items: readonly string[]) =>
    items.length > 0 && (
      <section className="mt-3">
        <p>{label}</p>
        <ul className="list-disc pl-5">
          {items.map((item) => (
            <li className="font-mono" key={item}>
              {item}
            </li>
          ))}
        </ul>
      </section>
    );
  return (
    <Modal
      isOpen
      onClose={close}
      title={TEXT.EXTRACT_TITLE}
      size="md"
      footer={
        <>
          <Button variant="secondary" size="md" onClick={close}>
            {TEXT.COPY_CANCEL}
          </Button>
          {outcome?.ok && path.trim() === outcome.report.filePath ? (
            <Button
              variant="primary"
              size="md"
              disabled={!!pending}
              onClick={() => useInlineExtractStore.getState().confirm()}
            >
              {TEXT.EXTRACT_CONFIRM}
            </Button>
          ) : (
            <Button
              variant="primary"
              size="md"
              disabled={!!pending || !path.trim()}
              onClick={() =>
                useInlineExtractStore.getState().request(path.trim())
              }
            >
              {TEXT.EXTRACT_PREVIEW}
            </Button>
          )}
        </>
      }
    >
      {
        <label className="flex flex-col gap-1">
          {TEXT.EXTRACT_PATH}
          <input
            className="bg-input-bg text-input-fg border border-input-border p-1"
            value={path}
            onChange={(event) => setPath(event.target.value)}
          />
        </label>
      }
      {error && <div role="alert">{error}</div>}
      {outcome && !outcome.ok && (
        <div role="alert" className="mt-3">
          {outcome.message}
          {outcome.createdFile && !outcome.createdFile.removed && (
            <p>
              {TEXT.EXTRACT_KEPT} {outcome.createdFile.path}
            </p>
          )}
        </div>
      )}
      {outcome?.ok && (
        <>
          <p className="font-mono">{outcome.report.filePath}</p>
          {list(TEXT.EXTRACT_KEYS, outcome.report.addedKeys)}
          {list(TEXT.EXTRACT_VARS, outcome.report.addedVars)}
          {list(TEXT.EXTRACT_DROPPED_KEYS, outcome.report.droppedDefaultedKeys)}
          {list(TEXT.EXTRACT_DROPPED_VARS, outcome.report.droppedVars)}
          {list(TEXT.EXTRACT_CLI_VARS, outcome.report.excludedCliVars)}
          {!outcome.report.secretGrantsChecked && (
            <p>{TEXT.EXTRACT_SECRETS_UNCHECKED}</p>
          )}
          {list(
            TEXT.EXTRACT_REFERENCES,
            outcome.report.unresolvableReferences.map(
              (r) =>
                `${r.reference} (${r.pointer}: ${TEXT.COPY_UNRESOLVABLE_REASONS[r.reason]})`
            )
          )}
          <p className="mt-3">
            {TEXT.EXTRACT_TRUST}{" "}
            {TEXT.EXTRACT_TRUST_SCOPE_LABELS[outcome.report.trust.scope]}
          </p>
          {outcome.report.trust.scope ===
            INLINE_EXTRACT_TRUST_SCOPES.RESTRICTED &&
            list(TEXT.EXTRACT_TRUST, outcome.report.trust.roots)}
          <p>{TEXT.EXTRACT_APPROVALS}</p>
          {list(
            TEXT.EXTRACT_PENDING_ROOTS,
            outcome.report.pendingExternalRoots
          )}
          {list(TEXT.EXTRACT_SECRETS, outcome.report.unapprovedSecretGrants)}
          {outcome.report.defaultedKeysInferred && (
            <p>{TEXT.EXTRACT_DEFAULTS}</p>
          )}
        </>
      )}
    </Modal>
  );
};
