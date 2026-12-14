import { useEffect, useMemo, useState } from "react";
import { LocalTextInput } from "../shared/LocalInputs";
import {
  CUSTOM_SHELL_OPTION,
  UI_PLATFORMS,
  type TerminalCursorStyle,
  type TerminalMobileControlBar,
} from "@root/types/DashboardConstants";
import { detectPlatform } from "@utils/platform";
import type {
  FullGlobalSettings,
  SettingSource,
  SettingWriteScope,
} from "@root/types/WebviewMessageTypes";
import { CustomSelect } from "../shared/CustomSelect";
import { NumberField, SettingInputRow, SettingToggleRow } from "../shared";
import { FONT_SIZE_LIMITS } from "@root/types/CtrlYokeSettings";
import { TerminalControlBarEditor } from "./TerminalControlBarEditor";
import { FontSizeStepper } from "./FontSizeStepper";
import { settingsSearchSection } from "./settingsSearchAnchors";
import {
  TERMINAL_CURSOR_STYLE_OPTIONS_META,
  TERMINAL_MOBILE_CONTROL_BAR_OPTIONS_META,
  toSelectOptions,
} from "@root/types/SchemaUiMetadata";

interface Props {
  settings: FullGlobalSettings;
  activeScope: SettingWriteScope;
  onUpdate: (path: string, value: unknown) => void;
  onReset: (path: string) => void;
}

const WINDOWS_SHELL_OPTIONS = [
  { value: "", label: "Auto-detect" },
  { value: "pwsh.exe", label: "PowerShell 7 (pwsh)" },
  { value: "powershell.exe", label: "Windows PowerShell" },
  {
    value: "C:\\Program Files\\Git\\bin\\bash.exe",
    label: "Git Bash",
  },
  { value: "C:\\Windows\\System32\\wsl.exe", label: "WSL" },
  {
    value: CUSTOM_SHELL_OPTION,
    label: "Custom path...",
    pseudo: { writes: 'terminal.shellExecutable: "<custom path>"' },
  },
];

export function TerminalSection({
  settings,
  activeScope,
  onUpdate,
  onReset,
}: Props) {
  const terminal = settings.settings.terminal;
  const execution = settings.settings.execution;
  const sources = settings.sources as Record<string, SettingSource>;
  const platform = useMemo(() => detectPlatform(), []);
  const knownWindowsShell = WINDOWS_SHELL_OPTIONS.some(
    (option) => option.value === terminal.shellExecutable
  );
  const [showCustomShell, setShowCustomShell] = useState(
    Boolean(terminal.shellExecutable && !knownWindowsShell)
  );

  useEffect(() => {
    setShowCustomShell(Boolean(terminal.shellExecutable && !knownWindowsShell));
  }, [knownWindowsShell, terminal.shellExecutable]);

  const shellWarning = terminal.shellExecutable
    .split(/[/\\]/)
    .pop()
    ?.toLowerCase();

  const rowProps = { sources, onReset, activeScope };

  return (
    <div className="space-y-5">
      <section
        className="space-y-4"
        {...settingsSearchSection("terminal.appearance")}
      >
        <h3 className="text-xs font-semibold uppercase text-description-fg mb-3 tracking-wide">
          Terminal Appearance
        </h3>

        <SettingInputRow settingKey="terminal.fontSize" {...rowProps}>
          <FontSizeStepper
            value={terminal.fontSize}
            limits={FONT_SIZE_LIMITS.terminal}
            subject="terminal font size"
            onChange={(v) => onUpdate("terminal.fontSize", v)}
          />
        </SettingInputRow>

        <NumberField
          id="terminal-line-height"
          settingKey="terminal.lineHeight"
          value={terminal.lineHeight}
          min={1}
          max={2}
          step={0.1}
          onChange={(v) => onUpdate("terminal.lineHeight", v)}
          {...rowProps}
        />

        <NumberField
          id="terminal-scrollback"
          settingKey="terminal.scrollback"
          value={terminal.scrollback}
          min={1000}
          max={50000}
          step={1000}
          onChange={(v) => onUpdate("terminal.scrollback", v)}
          {...rowProps}
        />

        <SettingInputRow
          settingKey="terminal.cursorStyle"
          id="terminal-cursor-style"
          {...rowProps}
        >
          <CustomSelect
            id="terminal-cursor-style"
            value={terminal.cursorStyle}
            onChange={(v) =>
              onUpdate("terminal.cursorStyle", v as TerminalCursorStyle)
            }
            schemaPath="terminal.cursorStyle"
            options={toSelectOptions(
              TERMINAL_CURSOR_STYLE_OPTIONS_META,
              "terminal.cursorStyle"
            )}
          />
        </SettingInputRow>

        <SettingToggleRow
          settingKey="terminal.cursorBlink"
          checked={terminal.cursorBlink}
          onChange={(v) => onUpdate("terminal.cursorBlink", v)}
          {...rowProps}
        />
      </section>

      <section
        className="space-y-4 pt-3 border-t border-panel-border"
        {...settingsSearchSection("terminal.behavior")}
      >
        <h3 className="text-xs font-semibold uppercase text-description-fg mb-3 tracking-wide">
          Terminal Behavior
        </h3>

        <SettingToggleRow
          settingKey="execution.closeTerminalOnComplete"
          checked={execution.closeTerminalOnComplete}
          onChange={(v) => onUpdate("execution.closeTerminalOnComplete", v)}
          {...rowProps}
        />

        <SettingToggleRow
          settingKey="execution.reuseRunningTerminal"
          {...{
            description: execution.closeTerminalOnComplete
              ? "Unavailable — terminal reuse requires keeping the terminal open. Disable 'Close terminal on completion' to enable this."
              : "Type a resumed step's prompt into its still-open terminal instead of restarting the harness — faster.",
          }}
          checked={execution.reuseRunningTerminal ?? false}
          onChange={(v) => onUpdate("execution.reuseRunningTerminal", v)}
          disabled={execution.closeTerminalOnComplete}
          {...rowProps}
        />

        <SettingToggleRow
          settingKey="terminal.macOptionIsMeta"
          checked={terminal.macOptionIsMeta}
          onChange={(v) => onUpdate("terminal.macOptionIsMeta", v)}
          {...rowProps}
        />

        <SettingInputRow
          settingKey="terminal.wordSeparators"
          id="terminal-word-separators"
          {...rowProps}
        >
          <LocalTextInput
            id="terminal-word-separators"
            value={terminal.wordSeparators}
            placeholder={" ()[]{}',\"`"}
            onCommit={(v) => onUpdate("terminal.wordSeparators", v)}
            className="w-full bg-input-bg border border-input-border rounded-sm px-2 py-1 text-sm text-foreground focus:outline-hidden focus:border-focus-border"
          />
        </SettingInputRow>

        <NumberField
          id="terminal-replay-buffer"
          settingKey="terminal.replayBufferKb"
          value={terminal.replayBufferKb}
          min={10}
          max={500}
          step={10}
          onChange={(v) => onUpdate("terminal.replayBufferKb", v)}
          {...rowProps}
        />
      </section>

      <section
        className="space-y-4 pt-3 border-t border-panel-border"
        {...settingsSearchSection("terminal.shell")}
      >
        <h3 className="text-xs font-semibold uppercase text-description-fg mb-3 tracking-wide">
          Shell
        </h3>

        {platform === UI_PLATFORMS.WINDOWS ? (
          <>
            <SettingInputRow
              settingKey="terminal.shellExecutable.windows"
              id="terminal-shell"
              {...rowProps}
            >
              <CustomSelect
                id="terminal-shell"
                value={
                  showCustomShell
                    ? CUSTOM_SHELL_OPTION
                    : terminal.shellExecutable
                }
                onChange={(v) => {
                  if (v === CUSTOM_SHELL_OPTION) {
                    setShowCustomShell(true);
                    return;
                  }
                  setShowCustomShell(false);
                  onUpdate("terminal.shellExecutable", v);
                }}
                schemaPath="terminal.shellExecutable"
                options={WINDOWS_SHELL_OPTIONS}
              />
            </SettingInputRow>

            {showCustomShell && (
              <SettingInputRow
                settingKey="terminal.shellExecutable.custom"
                {...rowProps}
              >
                <LocalTextInput
                  value={terminal.shellExecutable}
                  placeholder="C:\\Program Files\\PowerShell\\7\\pwsh.exe"
                  onCommit={(v) => onUpdate("terminal.shellExecutable", v)}
                  className="w-full bg-input-bg border border-input-border rounded-sm px-2 py-1 text-sm text-foreground focus:outline-hidden focus:border-focus-border"
                />
              </SettingInputRow>
            )}

            {shellWarning === "cmd.exe" && (
              <p className="text-xs text-warning-fg">
                cmd.exe is not recommended for interactive terminal sessions.
                Use PowerShell, Git Bash, or WSL.
              </p>
            )}

            <p className="text-xs text-description-fg">
              AI harness sessions always run natively on Windows regardless of
              this setting.
            </p>
          </>
        ) : (
          <>
            <SettingInputRow
              settingKey="terminal.shellExecutable.other"
              id="terminal-shell"
              {...rowProps}
            >
              <LocalTextInput
                id="terminal-shell"
                value={terminal.shellExecutable}
                placeholder={
                  platform === UI_PLATFORMS.MAC
                    ? "Auto-detected from $SHELL, then /bin/zsh"
                    : "Auto-detected from $SHELL, then /bin/bash"
                }
                onCommit={(v) => onUpdate("terminal.shellExecutable", v)}
                className="w-full bg-input-bg border border-input-border rounded-sm px-2 py-1 text-sm text-foreground focus:outline-hidden focus:border-focus-border"
              />
            </SettingInputRow>

            <p className="text-xs text-description-fg">
              Use this only when VS Code was launched without inheriting your
              login shell environment.
            </p>

            {platform === UI_PLATFORMS.MAC &&
              terminal.shellExecutable === "/bin/bash" && (
                <p className="text-xs text-warning-fg">
                  The system bash on macOS may fail with Permission denied under
                  SIP. Use Homebrew bash (/usr/local/bin/bash) instead.
                </p>
              )}
          </>
        )}
      </section>

      <section
        className="space-y-4 pt-3 border-t border-panel-border"
        {...settingsSearchSection("terminal.mobileControlBar")}
      >
        <h3 className="text-xs font-semibold uppercase text-description-fg mb-3 tracking-wide">
          Mobile Control Bar
        </h3>

        <SettingInputRow
          settingKey="terminal.mobileControlBar"
          id="terminal-mobile-control-bar"
          {...rowProps}
        >
          <CustomSelect
            id="terminal-mobile-control-bar"
            value={terminal.mobileControlBar}
            onChange={(v) =>
              onUpdate(
                "terminal.mobileControlBar",
                v as TerminalMobileControlBar
              )
            }
            schemaPath="terminal.mobileControlBar"
            options={toSelectOptions(
              TERMINAL_MOBILE_CONTROL_BAR_OPTIONS_META,
              "terminal.mobileControlBar"
            )}
          />
          <p className="text-xs text-description-fg mt-1">
            Auto shows the bar for touch browsers connected to the ctrlyoke
            server.
          </p>
        </SettingInputRow>

        <TerminalControlBarEditor
          settings={settings}
          activeScope={activeScope}
          onUpdate={onUpdate}
          onReset={onReset}
        />
      </section>
    </div>
  );
}
