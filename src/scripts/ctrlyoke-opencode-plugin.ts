// ctrlyoke OpenCode Completion Plugin
//
// Source: src/scripts/ctrlyoke-opencode-plugin.ts
// Loaded by OpenCode from the extension installation through inline config.
//
// This file must remain TypeScript with ESM import/export syntax. It must
// export only CtrlYokeHook: OpenCode 1 calls every exported function as a
// plugin, and object (default) entrypoints need OpenCode 1.18.29+, above
// ctrlyoke's minimum.
//
// OpenCode 2 cannot load this file directly: its plugins are directories that
// default-export { id, setup }. ctrlyoke-opencode-plugin-v2/index.ts is that
// entry; it translates OpenCode 2 events and tool hooks into the OpenCode 1
// shapes handled below, so the behaviour stays in one place.
//
// ctrlyoke injects environment variables into the OpenCode process:
//   CTRLYOKE_NOTIFY_DIR      — absolute path to the notification directory
//   CTRLYOKE_RUN_ID          — per-run UUID for collision-free start file naming
//   CTRLYOKE_WORKSPACE_ROOT  — workspace root directory
//
// A resumed interactive launch also sets (OPENCODE_RESUME_PROMPT_ENV in
// src/core/harness/opencode/OpenCodeProtocolConstants.ts; keep in step):
//   CTRLYOKE_OPENCODE_RESUME_PROMPT   — prompt to submit to the resumed session
//   CTRLYOKE_OPENCODE_RESUME_SESSION  — the resumed session's ID
//   CTRLYOKE_OPENCODE_RESUME_MODEL    — optional provider/model for the prompt
//   CTRLYOKE_OPENCODE_RESUME_VARIANT  — optional model variant for the prompt
// OpenCode's TUI ignores --prompt when --session is also given
// (anomalyco/opencode#21829), so ctrlyoke omits --prompt and the plugin submits
// the prompt through OpenCode's server once the plugin has loaded.
//
// User hooks are loaded at startup from CTRLYOKE_OPENCODE_HOOKS.
// Format: [{ "event": "stop"|"sessionStart"|"error"|"permissionRequest"|..., "command": "node ...", "timeoutSec": 30 }, ...]
//
// Plugin behaviour:
//  - Tracks CHILD sessions (with parentID) via session.created to avoid false stops
//  - On session.status idle: fires stop hooks for any session NOT known to be a child
//  - On session.status busy: fires userPromptSubmit hooks for non-child sessions
//  - Writes {runId}-start.json on session.created / session.updated for main sessions
//  - Writes {sessionId}-stop.json on session.status idle for completion detection
//  - permission.asked event: runs permissionRequest hooks as notifications
//  - tool.execute.before/after handled as trigger hooks (not via event callback)
//
// Session tracking rationale:
//  - OpenCode bug #14808: session.created may not fire to the plugin for the MAIN session
//    because the event is published before the plugin's event subscription is active.
//  - Child (sub-agent) sessions are created DURING execution, so their session.created
//    events reliably reach the plugin. We track these as childSessions.
//  - By checking "NOT in childSessions" instead of "in mainSessions", we correctly
//    identify the main session even when session.created misses.
//  - session.updated is also used as a fallback to capture the main session id for
//    start file writing.
//
// Diagnostic logging:
//  - Enabled when CTRLYOKE_DIAGNOSTIC_LOGS=true
//  - Logs written to .ctrlyoke/logs/ctrlyoke-opencode-plugin-debug.log

import {
  writeFileSync,
  mkdirSync,
  appendFileSync,
  readFileSync,
  renameSync,
  statSync,
} from "fs";
import { spawn, spawnSync } from "child_process";
import path from "path";

const OPENCODE_BOOLEAN_TRUE = "true" as const;

const NOTIFY_DIR: string | undefined = process.env.CTRLYOKE_NOTIFY_DIR;
const RUN_ID: string | undefined = process.env.CTRLYOKE_RUN_ID;
const workspaceRoot: string =
  process.env.CTRLYOKE_WORKSPACE_ROOT || process.cwd();
const ENABLED_HOOK_EVENTS = new Set(
  (process.env.CTRLYOKE_NOTIFY_HOOK_EVENTS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)
);
const AWAITING_INPUT_RULE = process.env.CTRLYOKE_NOTIFY_AWAITING_INPUT;

function matchesAwaitingInputRule(
  logicalEvent: string,
  hookInput: unknown
): boolean {
  if (!AWAITING_INPUT_RULE) {
    return false;
  }
  const separatorIndex = AWAITING_INPUT_RULE.indexOf(":");
  const ruleEvent =
    separatorIndex === -1
      ? AWAITING_INPUT_RULE
      : AWAITING_INPUT_RULE.slice(0, separatorIndex);
  if (ruleEvent !== logicalEvent) {
    return false;
  }
  if (separatorIndex === -1) {
    return true;
  }
  const notificationTypes = AWAITING_INPUT_RULE.slice(separatorIndex + 1)
    .split(",")
    .filter(Boolean);
  return (
    notificationTypes.length > 0 &&
    typeof hookInput === "object" &&
    hookInput !== null &&
    "notification_type" in hookInput &&
    notificationTypes.includes(String(hookInput.notification_type))
  );
}

interface HookArtifact {
  runId: string;
  timestamp: number;
  workflowId: string;
  workflowName: string;
  promptIndex: number;
  promptName: string;
  /** Raw logical hook event or the derived "awaitingInput" event. */
  hookEvent: string;
  nativeHookEvent: string;
  harnessId: string;
  sessionId?: string;
  toolName?: string;
  rawHookData: unknown;
}

// Track CHILD sessions (sub-agents) to avoid treating them as completion events.
// Child sessions have a parentID and are created DURING execution, so their
// session.created events reach the plugin reliably (unlike the main session).
const childSessions = new Set<string>();

/** OpenCode wire values this standalone plugin compares against. */
const OPENCODE_SESSION_STATUS = {
  BUSY: "busy",
  IDLE: "idle",
} as const;
const OPENCODE_TOOL_PART_TYPE = "tool";
/** OpenCode 1 `task` and OpenCode 2 `subagent` spawn a child session. */
const OPENCODE_SUBAGENT_TOOLS = new Set(["task", "subagent"]);
const OPENCODE_SUBAGENT_RECORD_TYPES = {
  PART: "part",
  TASK_RUNNING: "task-running",
  CHILD_IDLE: "child-idle",
} as const;

interface OpenCodeSidecarPart {
  type: string;
  id: string;
  sessionID: string;
  messageID: string;
  callID?: string;
  tool?: string;
  modelID?: string;
  state?: {
    status?: string;
    metadata?: { sessionId?: string };
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

type OpenCodeSubagentRecord =
  | {
      kind: typeof OPENCODE_SUBAGENT_RECORD_TYPES.PART;
      childSessionId: string;
      part: OpenCodeSidecarPart;
    }
  | {
      kind: typeof OPENCODE_SUBAGENT_RECORD_TYPES.TASK_RUNNING;
      childSessionId: string;
      part: OpenCodeSidecarPart;
    }
  | {
      kind: typeof OPENCODE_SUBAGENT_RECORD_TYPES.CHILD_IDLE;
      childSessionId: string;
    };

const childParents = new Map<string, string>();
const childCallIds = new Map<string, string>();
const subagentSidecarPath =
  NOTIFY_DIR && RUN_ID
    ? path.join(NOTIFY_DIR, `${RUN_ID}-subagents.jsonl`)
    : undefined;

function _appendSubagentRecord(record: OpenCodeSubagentRecord): void {
  if (!subagentSidecarPath) return;
  try {
    mkdirSync(path.dirname(subagentSidecarPath), { recursive: true });
    appendFileSync(subagentSidecarPath, JSON.stringify(record) + "\n");
  } catch (error) {
    _debugLog("❌ Failed to append subagent sidecar", { error: String(error) });
  }
}

// Track main sessions for start file deduplication.
const mainSessions = new Set<string>();

// Track which sessions have had their start file written.
const startFilesWritten = new Set<string>();
let hookArtifactCounter = 0;

// Read once, then removed from this process's environment so shell tools and
// any nested OpenCode the agent starts cannot inherit it and resubmit.
const RESUME_PROMPT = process.env.CTRLYOKE_OPENCODE_RESUME_PROMPT;
const RESUME_SESSION = process.env.CTRLYOKE_OPENCODE_RESUME_SESSION;
const RESUME_MODEL = process.env.CTRLYOKE_OPENCODE_RESUME_MODEL;
const RESUME_VARIANT = process.env.CTRLYOKE_OPENCODE_RESUME_VARIANT;
delete process.env.CTRLYOKE_OPENCODE_RESUME_PROMPT;
delete process.env.CTRLYOKE_OPENCODE_RESUME_SESSION;
delete process.env.CTRLYOKE_OPENCODE_RESUME_MODEL;
delete process.env.CTRLYOKE_OPENCODE_RESUME_VARIANT;
let resumePromptSubmitted = false;

/** The slice of OpenCode's plugin input this plugin uses. */
interface OpenCodePluginInput {
  client?: {
    session?: {
      promptAsync?: (options: {
        path: { id: string };
        body: {
          parts: Array<{ type: "text"; text: string }>;
          model?: { providerID: string; modelID: string };
          variant?: string;
        };
      }) => Promise<{ error?: unknown }>;
    };
  };
}

/** Split "provider/model" at the first slash; model IDs may contain more. */
function _parseModel(
  model: string | undefined
): { providerID: string; modelID: string } | undefined {
  const slash = model?.indexOf("/") ?? -1;
  if (!model || slash <= 0 || slash === model.length - 1) return undefined;
  return { providerID: model.slice(0, slash), modelID: model.slice(slash + 1) };
}

// Load user hooks from the process-local JSON environment value.
// Format: [{ event: "stop"|"sessionStart"|"error"|"permissionRequest"|..., command: string, timeoutSec?: number }]
interface UserHook {
  event: string;
  command: string;
  timeoutSec?: number;
  envFile?: string;
  envId?: string;
}
let _userHooks: UserHook[] = [];
try {
  const hooksJson = process.env.CTRLYOKE_OPENCODE_HOOKS;
  if (hooksJson) {
    _userHooks = JSON.parse(hooksJson) as UserHook[];
  }
} catch {
  /* malformed env = no user hooks, safe to ignore */
}

/**
 * End-of-turn events whose user hooks run synchronously. OpenCode 2.4's
 * `opencode run` exits as soon as the session goes idle or errors, without
 * awaiting plugin event handlers, so an awaited hook was cut loose and
 * finished after the step (and often the whole ctrlyoke run) had ended.
 * Blocking the plugin host keeps OpenCode alive until the hook finishes, the
 * way other harnesses wait for their native Stop hooks. Tool hooks are
 * trigger hooks OpenCode awaits itself, so they stay asynchronous.
 */
const BLOCKING_USER_HOOK_EVENTS: ReadonlySet<string> = new Set([
  "stop",
  "error",
]);

/**
 * Hook stdin has a stable shape: hook_event_name and session_id when known,
 * plus tool_name, tool_input, and tool_output for tool hooks. Native event
 * properties are preserved for additional context.
 */
async function _runUserHooks(
  event: string,
  payload: Record<string, unknown>
): Promise<void> {
  const input = JSON.stringify(payload);
  for (const hook of _userHooks) {
    if (hook.event !== event) continue;
    if (BLOCKING_USER_HOOK_EVENTS.has(event)) {
      _runHookBlocking(hook, input);
      continue;
    }
    try {
      await _runHook(hook.command, input, {
        cwd: workspaceRoot,
        env: _getUserHookEnv(hook),
        timeoutSec: hook.timeoutSec,
        captureStdout: false,
      });
    } catch (_e) {}
  }
}

/**
 * Run a user hook to completion before returning (see
 * BLOCKING_USER_HOOK_EVENTS). On timeout only the shell is killed; on
 * Windows a grandchild it started can outlive it.
 */
function _runHookBlocking(hook: UserHook, input: string): void {
  const result = spawnSync(hook.command, {
    cwd: workspaceRoot,
    env: _getUserHookEnv(hook),
    shell: true,
    input,
    stdio: ["pipe", "inherit", "inherit"],
    timeout: hook.timeoutSec !== undefined ? hook.timeoutSec * 1000 : undefined,
    killSignal: "SIGKILL",
    windowsHide: true,
  });
  if (result.error) {
    _debugLog("⏱️ User hook failed or timed out", {
      command: hook.command,
      error: String(result.error),
    });
  }
}

interface UserHookRunOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutSec?: number;
  captureStdout: boolean;
}

function _runHook(
  command: string,
  input: string,
  options: UserHookRunOptions
): Promise<{ exitCode: number | null; stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      cwd: options.cwd,
      env: options.env,
      shell: true,
      detached: process.platform !== "win32",
      stdio: ["pipe", options.captureStdout ? "pipe" : "inherit", "inherit"],
    });
    let stdout = "";
    let timedOut = false;
    if (options.captureStdout) {
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => {
        stdout += chunk;
      });
    }
    child.once("error", reject);
    child.once("close", (exitCode) => resolve({ exitCode, stdout }));
    // A hook that exits without reading stdin makes this write fail with
    // EPIPE; unhandled, that error would crash OpenCode's plugin host.
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);

    if (options.timeoutSec !== undefined) {
      const timeout = setTimeout(() => {
        timedOut = true;
        _killProcessTree(child);
      }, options.timeoutSec * 1000);
      child.once("close", () => clearTimeout(timeout));
    }
    child.once("close", () => {
      if (timedOut) {
        _debugLog("⏱️ User hook timed out", { command });
      }
    });
  });
}

function _killProcessTree(child: ReturnType<typeof spawn>): void {
  if (!child.pid) return;
  if (process.platform === "win32") {
    const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    killer.once("error", () => child.kill("SIGKILL"));
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

function _getUserHookEnv(hook: UserHook): NodeJS.ProcessEnv {
  let hookEnv: Record<string, string> = {};
  if (hook.envFile && hook.envId) {
    try {
      const envByHookId = JSON.parse(
        readFileSync(hook.envFile, "utf8")
      ) as Record<string, { env: Record<string, string> }>;
      hookEnv = envByHookId[hook.envId]?.env ?? {};
    } catch {
      // A missing or malformed per-step file gives the hook no extra values.
    }
  }
  return { ...process.env, ...hookEnv };
}

// Diagnostic logging — derive logs dir from NOTIFY_DIR (interactive) or workspaceRoot (headless).
const _logsDir = NOTIFY_DIR
  ? path.resolve(NOTIFY_DIR, "..", "..", "logs")
  : path.join(workspaceRoot, ".ctrlyoke", "logs");
let _logPath: string | null = null;
try {
  if (
    process.env.CTRLYOKE_DIAGNOSTIC_LOGS === OPENCODE_BOOLEAN_TRUE &&
    _logsDir
  ) {
    mkdirSync(_logsDir, { recursive: true });
    _logPath = path.join(_logsDir, "ctrlyoke-opencode-plugin-debug.log");
  }
} catch (_e) {}

// Same cap as appendDebugLog in ctrlyoke-hook-utils.js. It is repeated here because
// the .opencode/plugin/ fallback copies this file alone.
const DEBUG_LOG_MAX_BYTES = 20 * 1024 * 1024;

function _rotateDebugLog(logPath: string): void {
  try {
    if (statSync(logPath).size >= DEBUG_LOG_MAX_BYTES) {
      renameSync(logPath, logPath.replace(/\.log$/, ".old.log"));
    }
  } catch (_e) {}
}

function _debugLog(message: string, data?: unknown): void {
  if (!_logPath) return;
  try {
    const ts = new Date().toISOString();
    let entry = `[${ts}] ${message}`;
    if (data !== undefined && data !== null)
      entry += "\n" + JSON.stringify(data, null, 2);
    _rotateDebugLog(_logPath);
    appendFileSync(_logPath, entry + "\n---\n");
  } catch (_e) {}
}

export const CtrlYokeHook = async (hookContext: OpenCodePluginInput) => {
  _debugLog("🚀 ctrlyoke OpenCode plugin loaded", {
    notifyDir: NOTIFY_DIR,
    runId: RUN_ID,
    workspaceRoot,
    userHookCount: _userHooks.length,
    diagnosticsEnabled: _logPath !== null,
    resumeSession: RESUME_SESSION,
  });

  /**
   * Write {sessionId}-error.json so ctrlyoke's completion monitor fails the
   * step instead of waiting for a stop that will never come.
   */
  function _writeErrorFile(
    sessionId: string,
    hookEvent: string,
    rawHookData: unknown
  ): void {
    if (!NOTIFY_DIR) return;
    try {
      mkdirSync(NOTIFY_DIR, { recursive: true });
      const errorFile = `${NOTIFY_DIR}/${sessionId}-error.json`;
      writeFileSync(
        errorFile,
        JSON.stringify({
          hookEvent,
          runId: RUN_ID,
          sessionId,
          status: "error",
          timestamp: Date.now(),
          rawHookData,
        })
      );
      _debugLog("✅ Wrote error file", { file: errorFile, sessionId });
    } catch (e) {
      _debugLog("❌ Failed to write error file", {
        error: String(e),
      });
    }
  }

  /** Submit a resumed session's prompt; see the RESUME_* note at the top. */
  async function _submitResumePrompt(
    sessionId: string,
    text: string
  ): Promise<void> {
    const failure = (error: unknown): void => {
      _debugLog("❌ Resume prompt submission failed", {
        sessionId,
        error: String(error),
      });
      _writeErrorFile(sessionId, "ctrlyoke.resume-prompt", {
        message: `ctrlyoke could not submit the prompt to resumed OpenCode session ${sessionId}: ${String(error)}`,
      });
    };
    const promptAsync = hookContext.client?.session?.promptAsync;
    if (!promptAsync) {
      failure(
        "this OpenCode version's plugin client has no session.promptAsync"
      );
      return;
    }
    try {
      // OpenCode's /session/{id}/prompt_async endpoint accepts body.variant.
      const model = _parseModel(RESUME_MODEL);
      const result = await promptAsync.call(hookContext.client!.session, {
        path: { id: sessionId },
        body: {
          parts: [{ type: "text", text }],
          ...(model ? { model } : {}),
          ...(RESUME_VARIANT ? { variant: RESUME_VARIANT } : {}),
        },
      });
      if (result?.error) {
        failure(JSON.stringify(result.error));
        return;
      }
      _debugLog("📨 Submitted resume prompt", {
        sessionId,
        length: text.length,
      });
    } catch (e) {
      failure(e);
    }
  }

  if (RESUME_PROMPT && RESUME_SESSION && !resumePromptSubmitted) {
    resumePromptSubmitted = true;
    // Deferred so OpenCode finishes initialising plugins before the prompt
    // reaches its server; awaiting here would hold up plugin loading.
    setTimeout(
      () => void _submitResumePrompt(RESUME_SESSION, RESUME_PROMPT),
      0
    );
  }

  /**
   * Write the start notification file for a main session (once per session).
   * Called from both session.created and session.updated handlers so that
   * the file is written even when session.created misses due to OpenCode bug #14808.
   */
  function _writeStartFile(sessionId: string): void {
    if (!NOTIFY_DIR || startFilesWritten.has(sessionId)) return;
    startFilesWritten.add(sessionId);
    try {
      mkdirSync(NOTIFY_DIR, { recursive: true });
      const startName = RUN_ID || sessionId;
      const startFile = `${NOTIFY_DIR}/${startName}-start.json`;
      writeFileSync(
        startFile,
        JSON.stringify({
          hookEvent: "SessionStart",
          sessionId,
          status: "started",
          timestamp: Date.now(),
        })
      );
      _debugLog("✅ Wrote start file", {
        file: startFile,
        runId: RUN_ID,
        sessionId,
      });
    } catch (e) {
      _debugLog("❌ Failed to write start file", { error: String(e) });
    }
  }

  function _resolveSessionId(
    properties: Record<string, unknown>
  ): string | null {
    const directSessionId =
      typeof properties.sessionID === "string"
        ? properties.sessionID
        : typeof properties.sessionId === "string"
          ? properties.sessionId
          : typeof properties.session_id === "string"
            ? properties.session_id
            : null;

    if (directSessionId) {
      return directSessionId;
    }

    const info = properties.info as
      { id?: unknown; sessionID?: unknown; sessionId?: unknown } | undefined;
    if (typeof info?.id === "string") {
      return info.id;
    }
    if (typeof info?.sessionID === "string") {
      return info.sessionID;
    }
    if (typeof info?.sessionId === "string") {
      return info.sessionId;
    }

    return null;
  }

  function _buildHookArtifactBase(): Omit<
    HookArtifact,
    "hookEvent" | "nativeHookEvent" | "rawHookData"
  > | null {
    let turnContext: {
      runId?: string;
      promptIndex?: number;
      promptName?: string;
      workflowId?: string;
      workflowName?: string;
    } = {};
    const turnContextFile = process.env.CTRLYOKE_HOOK_CONTEXT_FILE;
    if (turnContextFile) {
      try {
        turnContext = JSON.parse(readFileSync(turnContextFile, "utf8"));
      } catch {
        // Keep hook delivery best-effort while the runner rotates turn context.
      }
    }
    const runId = turnContext.runId || RUN_ID;
    if (!NOTIFY_DIR || !runId) {
      return null;
    }
    return {
      runId,
      timestamp: Date.now(),
      workflowId:
        turnContext.workflowId || process.env.CTRLYOKE_WORKFLOW_ID || "",
      workflowName:
        turnContext.workflowName || process.env.CTRLYOKE_WORKFLOW_NAME || "",
      promptIndex: Number.isInteger(turnContext.promptIndex)
        ? turnContext.promptIndex!
        : parseInt(process.env.CTRLYOKE_PROMPT_INDEX || "0", 10),
      promptName:
        turnContext.promptName || process.env.CTRLYOKE_PROMPT_NAME || "",
      harnessId: process.env.CTRLYOKE_HARNESS_ID || "",
    };
  }

  function _writeHookArtifact(
    hookEvent: string,
    nativeHookEvent: string,
    rawHookData: unknown,
    extras: {
      sessionId?: string;
      toolName?: string;
    } = {}
  ): void {
    const isAwaitingInput = matchesAwaitingInputRule(hookEvent, rawHookData);
    if (
      (!isAwaitingInput && !ENABLED_HOOK_EVENTS.has(hookEvent)) ||
      !NOTIFY_DIR
    ) {
      return;
    }

    const base = _buildHookArtifactBase();
    if (!base) {
      return;
    }

    try {
      mkdirSync(NOTIFY_DIR, { recursive: true });
      const artifact: HookArtifact = {
        ...base,
        hookEvent: isAwaitingInput ? "awaitingInput" : hookEvent,
        nativeHookEvent,
        sessionId: extras.sessionId,
        toolName: extras.toolName,
        rawHookData,
      };
      const filePath = path.join(
        NOTIFY_DIR,
        `${artifact.runId}-hook-${artifact.timestamp}-${process.pid}-${hookArtifactCounter++}.json`
      );
      writeFileSync(filePath, JSON.stringify(artifact));
      _debugLog("📤 Wrote hook artifact", {
        hookEvent,
        nativeHookEvent,
        filePath,
      });
    } catch (error) {
      _debugLog("❌ Failed to write hook artifact", { error: String(error) });
    }
  }

  return {
    event: async ({
      event,
    }: {
      event: { type: string; properties: Record<string, unknown> };
    }) => {
      _debugLog("📥 Event received", { type: event.type });

      // OpenCode 1.19.4 publishes permission.asked through the event callback.
      // The permission.ask plugin hook is present in the SDK types but is not
      // invoked by the installed runtime. This bus event can notify the user
      // hook, but it has no response channel for an allow/deny decision.
      if (event.type === "permission.asked") {
        _writeHookArtifact(
          "permissionRequest",
          "permission.asked",
          event.properties,
          {
            sessionId: _resolveSessionId(event.properties) ?? undefined,
            toolName:
              typeof event.properties.type === "string"
                ? event.properties.type
                : undefined,
          }
        );
        await _runUserHooks("permissionRequest", {
          ...event.properties,
          hook_event_name: "permissionRequest",
          session_id: _resolveSessionId(event.properties),
          tool_name: event.properties.type,
        });
      }

      if (event.type === "session.created") {
        const session = event.properties.info as {
          id: string;
          parentID?: string;
        };
        _debugLog("🔍 session.created", {
          sessionId: session.id,
          parentID: session.parentID ?? null,
        });
        if (session.parentID) {
          // Track child (sub-agent) sessions so we can ignore their idle events.
          childSessions.add(session.id);
          childParents.set(session.id, session.parentID);
          _debugLog("👶 Tracking child session", { sessionId: session.id });
        } else {
          // Main session — track it and write start file.
          mainSessions.add(session.id);
          _writeStartFile(session.id);
          _writeHookArtifact("sessionStart", "session.created", session, {
            sessionId: session.id,
          });
          await _runUserHooks("sessionStart", {
            ...session,
            hook_event_name: "sessionStart",
            session_id: session.id,
          });
        }
      }

      if (event.type === "message.part.updated") {
        const part = event.properties.part as Record<string, any> | undefined;
        if (
          part &&
          typeof part.sessionID === "string" &&
          childSessions.has(part.sessionID)
        ) {
          _appendSubagentRecord({
            kind: OPENCODE_SUBAGENT_RECORD_TYPES.PART,
            childSessionId: part.sessionID,
            part: part as OpenCodeSidecarPart,
          });
        } else if (
          part &&
          part?.type === OPENCODE_TOOL_PART_TYPE &&
          OPENCODE_SUBAGENT_TOOLS.has(part.tool) &&
          typeof part.sessionID === "string" &&
          typeof part.state?.metadata?.sessionId === "string"
        ) {
          const childSessionId = part.state.metadata.sessionId;
          childCallIds.set(childSessionId, part.callID);
          _appendSubagentRecord({
            kind: OPENCODE_SUBAGENT_RECORD_TYPES.TASK_RUNNING,
            childSessionId,
            part: part as OpenCodeSidecarPart,
          });
        }
      }

      // session.updated fires reliably during execution (e.g., when title is generated).
      // Use it as a fallback to capture the main session when session.created was missed
      // due to the plugin subscription race condition (OpenCode bug #14808).
      if (event.type === "session.updated") {
        const session = event.properties.info as {
          id: string;
          parentID?: string;
        };
        if (!session.parentID && !mainSessions.has(session.id)) {
          mainSessions.add(session.id);
          _debugLog("🔄 session.updated — captured main session (fallback)", {
            sessionId: session.id,
          });
          _writeStartFile(session.id);
          _writeHookArtifact("sessionStart", "session.updated", session, {
            sessionId: session.id,
          });
          // Do NOT fire sessionStart user hook here — it may have already fired
          // via session.created, and we don't want to fire it twice.
        }
      }

      if (event.type === "session.deleted") {
        const deletedId = (event.properties.info as { id: string }).id;
        mainSessions.delete(deletedId);
        childSessions.delete(deletedId);
        childParents.delete(deletedId);
        childCallIds.delete(deletedId);
        _debugLog("🗑️ session.deleted", { sessionId: deletedId });
      }

      if (event.type === "session.status") {
        const { sessionID, status } = event.properties as {
          sessionID: string;
          status: { type: string };
        };
        if (
          status.type === OPENCODE_SESSION_STATUS.IDLE &&
          childSessions.has(sessionID)
        ) {
          _appendSubagentRecord({
            kind: OPENCODE_SUBAGENT_RECORD_TYPES.CHILD_IDLE,
            childSessionId: sessionID,
          });
        }
      }

      if (event.type === "session.status") {
        const { sessionID, status } = event.properties as {
          sessionID: string;
          status: { type: string };
        };
        // Treat any non-child session as the main session.
        // This is intentional: session.created for the MAIN session may not reach the
        // plugin due to a startup timing race (bug #14808), so we cannot rely on
        // mainSessions.has(). Child sessions are created during execution and their
        // session.created events DO reach the plugin reliably.
        const isChildSession = childSessions.has(sessionID);
        _debugLog("🔄 session.status", {
          sessionID,
          statusType: status.type,
          isChild: isChildSession,
        });

        if (!isChildSession) {
          if (status.type === OPENCODE_SESSION_STATUS.BUSY) {
            _debugLog("⏩ session.status busy (main)", { sessionID });
            _writeHookArtifact(
              "userPromptSubmit",
              "session.status busy",
              event.properties,
              { sessionId: sessionID }
            );
            await _runUserHooks("userPromptSubmit", {
              ...event.properties,
              hook_event_name: "userPromptSubmit",
              session_id: sessionID,
            });
          } else if (status.type === OPENCODE_SESSION_STATUS.IDLE) {
            _debugLog("🛑 session.status idle (main)", { sessionID });
            _writeHookArtifact(
              "stop",
              "session.status idle",
              event.properties,
              {
                sessionId: sessionID,
              }
            );
            if (NOTIFY_DIR) {
              try {
                mkdirSync(NOTIFY_DIR, { recursive: true });
                const stopFile = `${NOTIFY_DIR}/${sessionID}-stop.json`;
                writeFileSync(
                  stopFile,
                  JSON.stringify({
                    hookEvent: "Stop",
                    runId: RUN_ID,
                    sessionId: sessionID,
                    status: "completed",
                    timestamp: Date.now(),
                  })
                );
                _debugLog("✅ Wrote stop file", { file: stopFile, sessionID });
              } catch (e) {
                _debugLog("❌ Failed to write stop file", {
                  error: String(e),
                });
              }
            }
            await _runUserHooks("stop", {
              ...event.properties,
              hook_event_name: "stop",
              session_id: sessionID,
            });
          }
        }
      }

      if (event.type === "session.error") {
        const sessionId = _resolveSessionId(event.properties);
        _debugLog("❌ session.error", {
          sessionId,
          properties: event.properties,
        });

        if (!sessionId) {
          _debugLog("⚠️ session.error missing session identifier", {
            properties: event.properties,
          });
          return;
        }

        _writeHookArtifact("error", "session.error", event.properties, {
          sessionId,
        });
        _writeErrorFile(sessionId, "session.error", event.properties);

        await _runUserHooks("error", {
          ...event.properties,
          hook_event_name: "error",
          session_id: sessionId,
        });
      }
    },

    // tool.execute.before and tool.execute.after are OpenCode trigger hooks —
    // they are called directly by the OpenCode runtime (not via the event bus).
    // They must be returned as top-level keys on the hooks object, NOT handled
    // inside the event callback (which would never receive them).
    "tool.execute.before": async (
      _input: { tool: string; sessionID: string; callID: string },
      _output: { args: unknown }
    ) => {
      _debugLog("🔧 tool.execute.before", {
        tool: _input.tool,
        sessionID: _input.sessionID,
      });
      _writeHookArtifact("preToolUse", "tool.execute.before", _input, {
        sessionId: _input.sessionID,
        toolName: _input.tool,
      });
      await _runUserHooks("preToolUse", {
        ..._input,
        hook_event_name: "preToolUse",
        session_id: _input.sessionID,
        tool_name: _input.tool,
        tool_input: _output.args,
      });
    },

    "tool.execute.after": async (
      _input: {
        tool: string;
        sessionID: string;
        callID: string;
        args: unknown;
      },
      _output: { title: string; output: string; metadata: unknown }
    ) => {
      _debugLog("✅ tool.execute.after", {
        tool: _input.tool,
        sessionID: _input.sessionID,
      });
      _writeHookArtifact("postToolUse", "tool.execute.after", _input, {
        sessionId: _input.sessionID,
        toolName: _input.tool,
      });
      await _runUserHooks("postToolUse", {
        ..._input,
        hook_event_name: "postToolUse",
        session_id: _input.sessionID,
        tool_name: _input.tool,
        tool_input: _input.args,
        tool_output: _output,
      });
    },
  };
};
