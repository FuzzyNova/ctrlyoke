import { useEffect } from "react";
import {
  CLI_DISTRIBUTION_LABELS,
  getHarnessDisplayName,
  HARNESS_DISPLAY_ORDER,
  HARNESS_STATUS_STRINGS,
  type HarnessId,
} from "@root/types/DashboardConstants";
import type { DashboardAboutInfo } from "@root/utils/CliAboutInfo";
import { formatHarnessVersionGuidance } from "@root/utils/HarnessVersion";
import { useAboutStore } from "@store/aboutStore";
import { useSettingsStore, type HarnessStatus } from "@store/settingsStore";
import { CopyButton } from "../shared/CopyButton";
import { HarnessIcon } from "../shared/HarnessIcon";
import { Icon } from "../shared/Icon";
import { COLUMN_HEADING_CLASS } from "../shared/headingStyles";
import { settingsSearchSection } from "./settingsSearchAnchors";

interface HarnessRow {
  harnessId: HarnessId;
  name: string;
  installed: string;
  minimum: string;
  testedWith: string;
  warning?: string;
}

function installedLabel(status: HarnessStatus): string {
  if (status.status === HARNESS_STATUS_STRINGS.CHECKING) return "Checking…";
  if (!status.available) return "Not installed";
  return status.version?.installedVersion ?? "Version unknown";
}

function harnessRows(
  info: DashboardAboutInfo,
  statuses: Record<HarnessId, HarnessStatus>
): HarnessRow[] {
  return HARNESS_DISPLAY_ORDER.flatMap((harnessId) => {
    const policy = info.harnesses.find((h) => h.harnessId === harnessId);
    if (!policy) return [];
    const status = statuses[harnessId];
    const name = getHarnessDisplayName(harnessId);
    return [
      {
        harnessId,
        name,
        installed: installedLabel(status),
        minimum: policy.minimumVersion,
        testedWith: policy.testedWithVersion,
        warning: status.available
          ? formatHarnessVersionGuidance(name, status.version)
          : undefined,
      },
    ];
  });
}

function hostFacts(info: DashboardAboutInfo): [string, string][] {
  return [
    ["Version", info.version],
    ["Installed as", CLI_DISTRIBUTION_LABELS[info.distribution]],
    ["Node.js", info.nodeVersion],
    ["Package path", info.packageRoot],
  ];
}

/** The plain text a user pastes into a bug report. */
function bugReportText(
  info: DashboardAboutInfo,
  rows: readonly HarnessRow[]
): string {
  return [
    "ctrlyoke",
    ...hostFacts(info).map(([label, value]) => `${label}: ${value}`),
    "",
    "Harnesses",
    ...rows.map(
      (row) =>
        `${row.name}: ${row.installed} (minimum ${row.minimum}, tested with ${row.testedWith})`
    ),
  ].join("\n");
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="text-description-fg">{label}</dt>
      <dd
        className="min-w-0 wrap-break-word text-foreground"
        data-settings-search-ignore
      >
        {value}
      </dd>
    </>
  );
}

/** Read-only version facts about ctrlyoke and each harness CLI. */
export function AboutSection() {
  const info = useAboutStore((state) => state.info);
  const open = useAboutStore((state) => state.open);
  const close = useAboutStore((state) => state.close);
  const statuses = useSettingsStore((state) => state.harnessStatus);

  useEffect(() => {
    open();
    return close;
  }, [open, close]);

  const rows = info ? harnessRows(info, statuses) : [];

  return (
    <div
      className="space-y-4 text-sm"
      data-settings-search-id="landmark:about:version"
    >
      {!info ? (
        <p
          role="status"
          className="text-description-fg"
          data-settings-search-ignore
        >
          Loading version details…
        </p>
      ) : (
        <>
          <section
            className="space-y-2"
            {...settingsSearchSection("about.ctrlyoke")}
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className={COLUMN_HEADING_CLASS}>ctrlyoke</h3>
              <CopyButton
                text={bugReportText(info, rows)}
                label="Copy version details"
              />
            </div>
            <p className="text-xs text-description-fg">
              Copy these details, including harness versions, into a bug report.
            </p>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
              {hostFacts(info).map(([label, value]) => (
                <Fact key={label} label={label} value={value} />
              ))}
            </dl>
          </section>

          <section
            className="space-y-2"
            {...settingsSearchSection("about.harnesses")}
          >
            <h3 className={COLUMN_HEADING_CLASS}>Harnesses</h3>
            <p className="text-xs text-description-fg">
              The AI command-line tools that ctrlyoke can run.
            </p>
            <ul className="divide-y divide-panel-border">
              {rows.map((row) => (
                <li
                  key={row.harnessId}
                  aria-label={row.name}
                  className="space-y-1 py-2"
                >
                  <div
                    className="flex items-center gap-1.5 font-medium text-foreground"
                    data-settings-search-ignore
                  >
                    <HarnessIcon harnessId={row.harnessId} size={14} />
                    {row.name}
                  </div>
                  <dl className="grid grid-cols-3 gap-2">
                    {[
                      ["Installed", row.installed],
                      ["Minimum", row.minimum],
                      ["Tested with", row.testedWith],
                    ].map(([label, value]) => (
                      <div key={label} className="min-w-0">
                        <dt className="text-xs text-description-fg">{label}</dt>
                        <dd
                          className="wrap-break-word text-foreground"
                          data-settings-search-ignore
                        >
                          {value}
                        </dd>
                      </div>
                    ))}
                  </dl>
                  {row.warning && (
                    <p
                      className="flex items-start gap-1.5 text-xs text-warning"
                      data-settings-search-ignore
                    >
                      <Icon name="warning" />
                      <span className="min-w-0 wrap-break-word">
                        {row.warning}
                      </span>
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
