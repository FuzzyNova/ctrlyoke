import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { EventEmitter } from "node:events";
import {
  createMessageConnection,
  StreamMessageReader,
  StreamMessageWriter,
  type MessageConnection,
} from "vscode-jsonrpc/node";
import {
  CTRLYOKE_SETTINGS_DEFAULTS,
  type CtrlYokeGlobalSettings,
  type LanguageServerDefinition,
  type LanguageServersSettings,
} from "../../types/CtrlYokeSettings";
import {
  LANGUAGE_SERVER_REQUEST_ORIGINS,
  LANGUAGE_SERVER_STATUSES,
  type LanguageServerRequestOrigin,
  LSP_METHODS,
} from "../../types/DashboardConstants";
import type { KeyValueStore } from "../../core/HostPorts";
import type { UserInteractionPort } from "../../ui/UserInteractionPort";
import {
  isPathWithinDirectory,
  realpathOrSelf,
} from "../../utils/PathSecurity";
import {
  createNodeLanguageServerResolverDependencies,
  getWorkspaceExecutionOptionEntries,
  resolveLanguageServer,
  type LanguageServerResolverDependencies,
  type ResolvedLanguageServer,
} from "./LanguageServerResolver";
import type {
  LanguageServerBackend,
  LanguageServerDescriptor,
  LanguageServerResolution,
} from "./LanguageServerBackend";
import { LANGUAGE_SERVER_RESOLUTION_REASONS } from "./LanguageServerBackend";
import type { WorkspacePathContext } from "./WorkspacePathContainment";
import {
  containmentRoots,
  safeResolveWorkspacePath,
} from "./WorkspacePathContainment";
import { LANGUAGE_SERVER_CATALOG } from "./LanguageServerCatalog";
import { ctrlyokeStateHome } from "../../utils/ProjectStatePaths";
import { Log } from "../../utils/Log";
import { getErrorMessage } from "../../utils/ErrorUtils";
import { escapeUntrustedDisplayText } from "../../utils/EscapeUntrustedDisplayText";

export type LanguageServerStatus =
  (typeof LANGUAGE_SERVER_STATUSES)[keyof typeof LANGUAGE_SERVER_STATUSES];
export interface LanguageServerStatusChange {
  readonly id: string;
  readonly rootPath: string;
  readonly status: LanguageServerStatus;
  readonly detail?: string;
}
export interface ManagedLanguageServerBackendOptions {
  readonly workspaceRoot: string;
  readonly userSettings: () => Pick<CtrlYokeGlobalSettings, "languageServers">;
  readonly workspaceSettings: () => Pick<
    CtrlYokeGlobalSettings,
    "languageServers"
  >;
  readonly approvalStore: KeyValueStore;
  readonly interactionPort: UserInteractionPort;
  readonly isWorkspaceTrusted: () => boolean;
  readonly pathEntries?: readonly string[];
  readonly toolBinDirectory?: string;
  readonly platform?: NodeJS.Platform;
  readonly resolverDependencies?: LanguageServerResolverDependencies;
  readonly spawnProcess?: typeof spawn;
  readonly setTimer?: typeof setTimeout;
  readonly clearTimer?: typeof clearTimeout;
}

interface RunningServer {
  readonly key: string;
  readonly resolved: ResolvedLanguageServer;
  readonly descriptor: LanguageServerDescriptor;
  readonly connection: MessageConnection;
  readonly child: ChildProcess;
  openDocuments: number;
  initialized: boolean;
  lastUsed: number;
  idleTimer?: ReturnType<typeof setTimeout>;
  stderrLine?: string;
  intentionalStop: boolean;
  restartCount: number;
}
const APPROVAL_KEY = "languageServers.workspaceDefinitionApprovals";
const INITIALIZE_TIMEOUT_MS = 60_000;
const INITIALIZE_TIMEOUT_SECONDS = INITIALIZE_TIMEOUT_MS / 1_000;

function formatWorkspaceDefinitionDetail(
  definition: LanguageServerDefinition,
  settings: Record<string, unknown>
): string {
  const sections = [
    `Command:\n${escapeUntrustedDisplayText(JSON.stringify(definition.command, null, 2))}`,
  ];
  const envEntries = Object.entries(definition.env ?? {}).sort(
    ([left], [right]) => left.localeCompare(right)
  );
  if (envEntries.length) {
    sections.push(
      `Environment:\n${envEntries
        .map(
          ([key, value]) =>
            `${escapeUntrustedDisplayText(key, { escapeNewlines: true })}=${escapeUntrustedDisplayText(String(value), { escapeNewlines: true })}`
        )
        .join("\n")}`
    );
  }
  const executionOptions = getWorkspaceExecutionOptionEntries(settings);
  if (executionOptions.length) {
    sections.push(
      `Execution options:\n${executionOptions
        .map((entry) =>
          escapeUntrustedDisplayText(entry, { escapeNewlines: true })
        )
        .join("\n")}`
    );
  }
  return sections.join("\n\n");
}

/** Spawns and supervises stdio language servers for a single workspace host. */
export class ManagedLanguageServerBackend implements LanguageServerBackend {
  private readonly servers = new Map<string, RunningServer>();
  private readonly statuses = new EventEmitter();
  private readonly roots: WorkspacePathContext;
  private readonly deps: LanguageServerResolverDependencies;
  private readonly starting = new Map<string, Promise<MessageConnection>>();
  private readonly restartCounts = new Map<string, number>();
  private readonly userStoppedServers = new Set<string>();
  private readonly userStoppedDetails = new Map<
    string,
    {
      key: string;
      resolved: ResolvedLanguageServer;
      descriptor: LanguageServerDescriptor;
      restartCount: number;
    }
  >();
  private readonly restartTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private approvalPrompt?: Promise<boolean>;
  private approvalDismissed = false;
  private disposed = false;

  constructor(private readonly options: ManagedLanguageServerBackendOptions) {
    this.roots = {
      workspaceRoot: path.resolve(options.workspaceRoot),
      namedRoots: [],
    };
    this.deps =
      options.resolverDependencies ??
      createNodeLanguageServerResolverDependencies();
  }

  onStatusChanged(listener: (event: LanguageServerStatusChange) => void): {
    dispose(): void;
  } {
    this.statuses.on("change", listener);
    return { dispose: () => this.statuses.off("change", listener) };
  }

  get runningServerCount(): number {
    return this.servers.size;
  }

  getApprovedWorkspaceDefinitionIds(): string[] {
    const settings = this.normalize(
      this.options.workspaceSettings().languageServers
    );
    const approvals = this.getApprovals();
    return Object.entries(settings.definitions)
      .filter(
        ([id, definition]) =>
          approvals[id] ===
          this.definitionHash(definition, settings.settings[id])
      )
      .map(([id]) => id);
  }

  async resolveForPath(
    viewerPath: string,
    roots: WorkspacePathContext,
    origin: LanguageServerRequestOrigin
  ): Promise<LanguageServerResolution> {
    if (this.disposed)
      return { reason: LANGUAGE_SERVER_RESOLUTION_REASONS.NO_SERVER };
    if (!this.options.isWorkspaceTrusted())
      return { reason: LANGUAGE_SERVER_RESOLUTION_REASONS.UNTRUSTED };
    const absolutePath = safeResolveWorkspacePath(viewerPath, roots);
    if (!absolutePath)
      return { reason: LANGUAGE_SERVER_RESOLUTION_REASONS.NO_SERVER };
    const languageId = this.languageForPath(absolutePath);
    if (!languageId)
      return { reason: LANGUAGE_SERVER_RESOLUTION_REASONS.NO_SERVER };
    const userSettings = {
      languageServers: this.normalize(
        this.options.userSettings().languageServers
      ),
    };
    const workspaceSettings = {
      languageServers: this.normalize(
        this.options.workspaceSettings().languageServers
      ),
    };
    const approved = this.getApprovals();
    const selected = workspaceSettings.languageServers.use[languageId];
    if (
      typeof selected === "string" &&
      !userSettings.languageServers.definitions[selected] &&
      workspaceSettings.languageServers.definitions[selected] &&
      approved[selected] !==
        this.definitionHash(
          workspaceSettings.languageServers.definitions[selected],
          workspaceSettings.languageServers.settings[selected]
        )
    ) {
      const approval =
        origin === LANGUAGE_SERVER_REQUEST_ORIGINS.EDITOR &&
        (await this.approveWorkspaceDefinitions([selected]));
      if (!approval)
        return { reason: LANGUAGE_SERVER_RESOLUTION_REASONS.NEEDS_APPROVAL };
    }
    const refreshedApprovals = this.getApprovals();
    const ids = new Set(
      Object.entries(workspaceSettings.languageServers.definitions)
        .filter(
          ([id, definition]) =>
            refreshedApprovals[id] ===
            this.definitionHash(
              definition,
              workspaceSettings.languageServers.settings[id]
            )
        )
        .map(([id]) => id)
    );
    const rootMarkers = this.rootMarkersForLanguage(
      languageId,
      userSettings.languageServers,
      workspaceSettings.languageServers
    );
    const rootPath = await this.findServerRoot(
      absolutePath,
      rootMarkers,
      roots
    );
    const resolved = await resolveLanguageServer(
      this.resolverOptions(
        languageId,
        rootPath,
        userSettings,
        workspaceSettings,
        ids
      ),
      this.deps
    );
    if (!resolved) {
      // Background lookups (completion warm-up and symbol queries) must stay
      // quiet; status rows are refreshed by explicit catalog/manager actions.
      if (origin === LANGUAGE_SERVER_REQUEST_ORIGINS.EDITOR) {
        this.emitStatus({
          id: String(
            workspaceSettings.languageServers.use[languageId] ?? languageId
          ),
          rootPath,
          status: LANGUAGE_SERVER_STATUSES.NOT_INSTALLED,
        });
      }
      return { reason: LANGUAGE_SERVER_RESOLUTION_REASONS.NO_SERVER };
    }
    const key = this.serverKey(resolved.id, rootPath);
    if (this.userStoppedServers.has(resolved.id)) {
      return { reason: LANGUAGE_SERVER_RESOLUTION_REASONS.STOPPED };
    }
    const running = this.servers.get(key);
    if (running?.initialized) {
      return {
        descriptor: {
          id: resolved.id,
          languageId,
          rootPath,
          capabilities: running.descriptor.capabilities,
          serverInfo: running.descriptor.serverInfo,
        },
      };
    }
    const inFlight = this.starting.get(key);
    if (inFlight) {
      try {
        await inFlight;
      } catch {
        return { reason: LANGUAGE_SERVER_RESOLUTION_REASONS.NO_SERVER };
      }
      const initialized = this.servers.get(key);
      if (initialized?.initialized) {
        return {
          descriptor: {
            id: resolved.id,
            languageId,
            rootPath,
            capabilities: initialized.descriptor.capabilities,
            serverInfo: initialized.descriptor.serverInfo,
          },
        };
      }
    }
    // Capacity is only checked here; the slot is reserved (and any eviction
    // happens) synchronously in startRegistered, the one path every start
    // takes, so concurrent starts cannot both pass the cap.
    if (
      !this.servers.has(key) &&
      !this.starting.has(key) &&
      this.occupiedSlots(key) >= this.maxRunning() &&
      !this.evictionCandidate(key, origin)
    ) {
      if (origin === LANGUAGE_SERVER_REQUEST_ORIGINS.EDITOR)
        this.emitStatus({
          id: resolved.id,
          rootPath,
          status: LANGUAGE_SERVER_STATUSES.LIMIT_REACHED,
        });
      return { reason: LANGUAGE_SERVER_RESOLUTION_REASONS.LIMIT_REACHED };
    }
    const descriptor: LanguageServerDescriptor = {
      id: resolved.id,
      languageId,
      rootPath,
      capabilities: {},
      serverInfo: { name: resolved.id },
    };
    return { descriptor };
  }

  async getConnection(
    descriptor: LanguageServerDescriptor,
    origin: LanguageServerRequestOrigin
  ): Promise<MessageConnection> {
    const key = this.serverKey(descriptor.id, descriptor.rootPath);
    if (this.userStoppedServers.has(descriptor.id))
      throw new Error(`Language server ${descriptor.id} is stopped.`);
    const existing = this.servers.get(key);
    if (existing) {
      if (!existing.initialized) {
        const pending = this.starting.get(key);
        if (pending) await pending;
      }
      const initialized = this.servers.get(key);
      if (!initialized?.initialized) {
        throw new Error(`Language server ${descriptor.id} is not initialized.`);
      }
      (descriptor as { capabilities: Record<string, unknown> }).capabilities =
        initialized.descriptor.capabilities;
      initialized.lastUsed = Date.now();
      this.resetIdle(initialized);
      return initialized.connection;
    }
    const pending = this.starting.get(key);
    if (pending) {
      const connection = await pending;
      const initialized = this.servers.get(key);
      if (!initialized?.initialized)
        throw new Error(`Language server ${descriptor.id} is not initialized.`);
      (descriptor as { capabilities: Record<string, unknown> }).capabilities =
        initialized.descriptor.capabilities;
      return connection;
    }
    const resolved = await this.resolveByDescriptor(descriptor);
    if (!resolved) {
      const error = new Error(
        `Language server ${descriptor.id} is no longer available.`
      );
      this.emitStatus({
        id: descriptor.id,
        rootPath: descriptor.rootPath,
        status: LANGUAGE_SERVER_STATUSES.CRASHED,
        detail: error.message,
      });
      throw error;
    }
    const connection = await this.startRegistered(
      key,
      resolved,
      descriptor,
      this.restartCounts.get(key) ?? 0,
      origin
    );
    const initialized = this.servers.get(key);
    if (!initialized?.initialized || this.userStoppedServers.has(descriptor.id))
      throw new Error(
        `Language server ${descriptor.id} stopped during startup.`
      );
    (descriptor as { capabilities: Record<string, unknown> }).capabilities =
      initialized.descriptor.capabilities;
    return connection;
  }

  private startRegistered(
    key: string,
    resolved: ResolvedLanguageServer,
    descriptor: LanguageServerDescriptor,
    restartCount: number,
    origin: LanguageServerRequestOrigin
  ): Promise<MessageConnection> {
    const pending = this.starting.get(key);
    if (pending) return pending;
    if (this.disposed)
      return Promise.reject(new Error("Language server backend is disposed."));
    try {
      this.reserveSlot(key, origin, resolved.id, descriptor.rootPath);
    } catch (error) {
      return Promise.reject(error);
    }
    const starting = Promise.resolve().then(async () => {
      if (this.disposed)
        throw new Error("Language server backend is disposed.");
      if (this.userStoppedServers.has(resolved.id))
        throw new Error(`Language server ${resolved.id} is stopped.`);
      const connection = await this.startServer(
        key,
        resolved,
        descriptor,
        restartCount
      );
      const server = this.servers.get(key);
      if (this.disposed) {
        if (server)
          await this.stopServer(server, LANGUAGE_SERVER_STATUSES.STOPPED);
        throw new Error("Language server backend is disposed.");
      }
      if (this.userStoppedServers.has(resolved.id) || !server?.initialized) {
        if (server)
          await this.stopServer(server, LANGUAGE_SERVER_STATUSES.STOPPED);
        throw new Error(
          `Language server ${resolved.id} stopped during startup.`
        );
      }
      return connection;
    });
    this.starting.set(key, starting);
    const clearStarting = (): void => {
      if (this.starting.get(key) === starting) this.starting.delete(key);
    };
    void starting.then(clearStarting, clearStarting);
    return starting;
  }

  listenConnection(_connection: MessageConnection): void {
    // The managed process must be listened to while initialize is in flight;
    // LanguageIntelligenceHost uses this hook to avoid listening twice.
  }

  documentOpened(descriptor: LanguageServerDescriptor): void {
    const server = this.servers.get(
      this.serverKey(descriptor.id, descriptor.rootPath)
    );
    if (!server) return;
    server.openDocuments += 1;
    server.lastUsed = Date.now();
    this.clearIdle(server);
  }
  documentClosed(descriptor: LanguageServerDescriptor): void {
    const server = this.servers.get(
      this.serverKey(descriptor.id, descriptor.rootPath)
    );
    if (!server) return;
    server.openDocuments = Math.max(0, server.openDocuments - 1);
    server.lastUsed = Date.now();
    if (server.openDocuments === 0) {
      this.emitStatus({
        id: server.resolved.id,
        rootPath: server.descriptor.rootPath,
        status: LANGUAGE_SERVER_STATUSES.IDLE,
      });
      this.resetIdle(server);
    }
  }

  async startLanguages(languageIds: readonly string[]): Promise<void> {
    for (const languageId of languageIds) {
      const extension = this.extensionForLanguage(languageId);
      if (!extension) continue;
      const result = await this.resolveForPath(
        path.join(
          this.options.workspaceRoot,
          `__ctrlyoke_start__.${extension}`
        ),
        this.roots,
        LANGUAGE_SERVER_REQUEST_ORIGINS.BACKGROUND
      );
      if ("descriptor" in result) {
        const key = this.serverKey(
          result.descriptor.id,
          result.descriptor.rootPath
        );
        if (this.servers.has(key) || this.starting.has(key)) continue;
        try {
          await this.getConnection(
            result.descriptor,
            LANGUAGE_SERVER_REQUEST_ORIGINS.BACKGROUND
          );
        } catch {
          /* status carries the failure */
        }
      }
    }
  }

  async restartServer(id: string): Promise<void> {
    if (!this.options.isWorkspaceTrusted()) {
      throw new Error(
        "The workspace must be trusted before restarting a language server."
      );
    }
    // One id can run in several roots: the workspace and any run's worktree.
    const running = this.serversWithId(id);
    this.userStoppedServers.delete(id);
    const stopped = this.userStoppedDetails.get(id);
    this.userStoppedDetails.delete(id);
    if (running.length) {
      await Promise.all(
        running.map(async (server) => {
          const { descriptor, resolved, key, restartCount } = server;
          await this.stopServer(server, LANGUAGE_SERVER_STATUSES.STOPPED);
          await this.startRegistered(
            key,
            resolved,
            descriptor,
            restartCount,
            LANGUAGE_SERVER_REQUEST_ORIGINS.EDITOR
          );
        })
      );
      return;
    }
    if (stopped) {
      await this.startRegistered(
        stopped.key,
        stopped.resolved,
        stopped.descriptor,
        stopped.restartCount,
        LANGUAGE_SERVER_REQUEST_ORIGINS.EDITOR
      );
      return;
    }
    const extension = this.extensionForServer(id);
    if (!extension) throw new Error(`Language server ${id} is not configured.`);
    const resolution = await this.resolveForPath(
      path.join(
        this.options.workspaceRoot,
        `__ctrlyoke_restart__.${extension}`
      ),
      this.roots,
      LANGUAGE_SERVER_REQUEST_ORIGINS.EDITOR
    );
    if (!("descriptor" in resolution))
      throw new Error(`Language server ${id} is not available.`);
    await this.getConnection(
      resolution.descriptor,
      LANGUAGE_SERVER_REQUEST_ORIGINS.EDITOR
    );
  }

  async stopManagedServer(id: string): Promise<void> {
    this.userStoppedServers.add(id);
    const running = this.serversWithId(id);
    if (running.length) {
      // Restart brings back the first; the others start again on demand.
      const [server] = running;
      this.userStoppedDetails.set(id, {
        key: server.key,
        resolved: server.resolved,
        descriptor: server.descriptor,
        restartCount: server.restartCount,
      });
      await Promise.all(
        running.map((entry) =>
          this.stopServer(entry, LANGUAGE_SERVER_STATUSES.STOPPED)
        )
      );
      return;
    }
    const starts = [...this.starting.entries()]
      .filter(([key]) => key.startsWith(`${id}\n`))
      .map(([, pending]) => pending);
    await Promise.allSettled(starts);
  }

  async stopServersInRoots(
    matches: (rootPath: string) => boolean
  ): Promise<void> {
    const matchesKey = (key: string): boolean =>
      matches(key.slice(key.indexOf("\n") + 1));
    for (const [key, timer] of this.restartTimers) {
      if (!matchesKey(key)) continue;
      (this.options.clearTimer ?? clearTimeout)(timer);
      this.restartTimers.delete(key);
      this.restartCounts.delete(key);
    }
    // Restart must not bring back a server in a directory that may be gone.
    for (const [id, stopped] of this.userStoppedDetails)
      if (matchesKey(stopped.key)) this.userStoppedDetails.delete(id);
    await Promise.all(
      [...this.servers.values()]
        .filter((server) => matchesKey(server.key))
        .map((server) =>
          this.stopServer(server, LANGUAGE_SERVER_STATUSES.STOPPED)
        )
    );
  }

  private serversWithId(id: string): RunningServer[] {
    return [...this.servers.values()].filter(
      (server) => server.resolved.id === id
    );
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    for (const timer of this.restartTimers.values())
      (this.options.clearTimer ?? clearTimeout)(timer);
    this.restartTimers.clear();
    const running = [...this.servers.values()];
    await Promise.all(
      running.map((server) =>
        this.stopServer(server, LANGUAGE_SERVER_STATUSES.STOPPED)
      )
    );
    await Promise.allSettled([...this.starting.values()]);
    this.statuses.removeAllListeners();
  }

  async requestWorkspaceApproval(): Promise<boolean> {
    this.approvalDismissed = false;
    return this.approveWorkspaceDefinitions();
  }

  private async approveWorkspaceDefinitions(
    onlyIds?: readonly string[]
  ): Promise<boolean> {
    if (this.approvalDismissed) return false;
    if (this.approvalPrompt) return this.approvalPrompt;
    const settings = this.normalize(
      this.options.workspaceSettings().languageServers
    );
    const definitions = settings.definitions;
    const approvals = this.getApprovals();
    const pending = Object.entries(definitions).filter(([id, definition]) => {
      if (onlyIds && !onlyIds.includes(id)) return false;
      const hash = this.definitionHash(definition, settings.settings[id]);
      return approvals[id] !== hash && approvals[id] !== `!${hash}`;
    });
    if (!pending.length) return true;
    this.emitStatus({
      id: pending[0][0],
      rootPath: this.options.workspaceRoot,
      status: LANGUAGE_SERVER_STATUSES.NEEDS_APPROVAL,
    });
    if (!this.options.interactionPort.canPrompt()) {
      this.approvalDismissed = true;
      return false;
    }
    const hashes = new Map(
      pending.map(([id, definition]) => [
        id,
        this.definitionHash(definition, settings.settings[id]),
      ])
    );
    const prompt = this.options.interactionPort.requestBatchApproval({
      id: `language-servers-${createHash("sha256").update(path.resolve(this.options.workspaceRoot)).digest("hex").slice(0, 16)}`,
      title: "Approve workspace language servers",
      description:
        "These workspace definitions can run commands on this machine. Review each executable before allowing it.",
      items: pending.map(([id, definition]) => ({
        value: `${id}:${hashes.get(id)}`,
        label: `${escapeUntrustedDisplayText(id)}: ${definition.command
          .map((part) => escapeUntrustedDisplayText(part))
          .join(" ")}`,
        detail: formatWorkspaceDefinitionDetail(
          definition,
          settings.settings[id] ?? {}
        ),
        checked: false,
      })),
    });
    this.approvalPrompt = prompt
      .then(async (response) => {
        if (!response) {
          this.approvalDismissed = true;
          return false;
        }
        for (const value of response.approvedValues) {
          const [id, hash] = value.split(":");
          if (id && hash) approvals[id] = hash;
        }
        for (const value of response.deniedValues) {
          const [id, hash] = value.split(":");
          if (id && hash) approvals[id] = `!${hash}`;
        }
        await this.options.approvalStore.update(APPROVAL_KEY, {
          ...this.options.approvalStore.get<
            Record<string, Record<string, string>>
          >(APPROVAL_KEY),
          [path.resolve(this.options.workspaceRoot)]: approvals,
        });
        return true;
      })
      .finally(() => {
        this.approvalPrompt = undefined;
      });
    return this.approvalPrompt;
  }

  private getApprovals(): Record<string, string> {
    const all =
      this.options.approvalStore.get<Record<string, Record<string, string>>>(
        APPROVAL_KEY
      ) ?? {};
    return { ...(all[path.resolve(this.options.workspaceRoot)] ?? {}) };
  }
  private definitionHash(
    definition: LanguageServerDefinition,
    settings: Record<string, unknown> = {}
  ): string {
    return createHash("sha256")
      .update(
        JSON.stringify({
          command: definition.command,
          env: definition.env ?? {},
          initializationOptions: settings,
          executionOptions: getWorkspaceExecutionOptionEntries(settings),
        })
      )
      .digest("hex");
  }
  private languageForPath(filePath: string): string | undefined {
    const extension = path.extname(filePath).slice(1).toLowerCase();
    const candidates = [
      ...Object.entries(
        this.normalize(this.options.workspaceSettings().languageServers)
          .definitions
      ),
      ...Object.entries(
        this.normalize(this.options.userSettings().languageServers).definitions
      ),
    ];
    for (const [, definition] of candidates)
      if (
        definition.extensions.some((value) => value.toLowerCase() === extension)
      )
        return definition.languages[0];
    return LANGUAGE_SERVER_CATALOG.find((entry) =>
      entry.extensions.some((value) => value.toLowerCase() === extension)
    )?.languages[0];
  }
  private extensionForLanguage(languageId: string): string | undefined {
    return LANGUAGE_SERVER_CATALOG.find((entry) =>
      entry.languages.includes(languageId)
    )?.extensions[0];
  }
  private extensionForServer(id: string): string | undefined {
    const catalogExtension = LANGUAGE_SERVER_CATALOG.find(
      (entry) => entry.id === id
    )?.extensions[0];
    if (catalogExtension) return catalogExtension;
    const definitions = [
      this.options.userSettings().languageServers.definitions,
      this.options.workspaceSettings().languageServers.definitions,
    ];
    return definitions
      .map((entries) => entries[id]?.extensions[0])
      .find((extension): extension is string => Boolean(extension));
  }
  private async resolveByDescriptor(
    descriptor: LanguageServerDescriptor
  ): Promise<ResolvedLanguageServer | undefined> {
    const userSettings = {
      languageServers: this.normalize(
        this.options.userSettings().languageServers
      ),
    };
    const workspaceSettings = {
      languageServers: this.normalize(
        this.options.workspaceSettings().languageServers
      ),
    };
    const approvals = this.getApprovals();
    const ids = new Set(
      Object.entries(workspaceSettings.languageServers.definitions)
        .filter(
          ([id, def]) =>
            approvals[id] ===
            this.definitionHash(
              def,
              workspaceSettings.languageServers.settings[id]
            )
        )
        .map(([id]) => id)
    );
    return resolveLanguageServer(
      this.resolverOptions(
        descriptor.languageId,
        descriptor.rootPath,
        userSettings,
        workspaceSettings,
        ids
      ),
      this.deps
    );
  }

  private resolverOptions(
    languageId: string,
    workspaceRoot: string,
    userSettings: { languageServers: LanguageServersSettings },
    workspaceSettings: { languageServers: LanguageServersSettings },
    approvedWorkspaceDefinitionIds: ReadonlySet<string>
  ) {
    return {
      languageId,
      userSettings,
      workspaceSettings,
      approvedWorkspaceDefinitionIds,
      pathEntries:
        this.options.pathEntries ??
        (process.env.PATH ?? "").split(path.delimiter),
      toolBinDirectory:
        this.options.toolBinDirectory ??
        path.join(ctrlyokeStateHome(), "lsp", "node_modules", ".bin"),
      workspaceRoot,
      platform: this.options.platform ?? process.platform,
    };
  }

  private rootMarkersForLanguage(
    languageId: string,
    userSettings: LanguageServersSettings,
    workspaceSettings: LanguageServersSettings
  ): readonly string[] {
    const hasWorkspaceSelection = Object.prototype.hasOwnProperty.call(
      workspaceSettings.use,
      languageId
    );
    const hasUserSelection = Object.prototype.hasOwnProperty.call(
      userSettings.use,
      languageId
    );
    const selected = hasWorkspaceSelection
      ? workspaceSettings.use[languageId]
      : hasUserSelection
        ? userSettings.use[languageId]
        : undefined;
    if (typeof selected === "string") {
      const definition =
        userSettings.definitions[selected] ??
        workspaceSettings.definitions[selected];
      if (definition) return definition.rootMarkers;
      const entry = LANGUAGE_SERVER_CATALOG.find(
        (candidate) => candidate.id === selected
      );
      if (entry) return entry.rootMarkers;
    }
    return (
      LANGUAGE_SERVER_CATALOG.find((entry) =>
        entry.languages.includes(languageId)
      )?.rootMarkers ?? []
    );
  }

  private async findServerRoot(
    filePath: string,
    markers: readonly string[],
    roots: WorkspacePathContext
  ): Promise<string> {
    const resolveRealRoot = (rootPath: string): string => {
      return realpathOrSelf(path.resolve(rootPath));
    };
    // Includes the worktrees of live runs, so a worktree file gets a server
    // rooted in that worktree and navigation stays in its own copy.
    const containingRoots = containmentRoots(roots)
      .map(resolveRealRoot)
      .filter((root) => isPathWithinDirectory(filePath, root))
      .sort((a, b) => b.length - a.length);
    const workspaceRoot =
      containingRoots[0] ?? resolveRealRoot(roots.workspaceRoot);
    let current = path.dirname(filePath);
    while (isPathWithinDirectory(current, workspaceRoot)) {
      if (await this.hasRootMarker(current, markers)) return current;
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
    return workspaceRoot;
  }

  private async hasRootMarker(
    directory: string,
    markers: readonly string[]
  ): Promise<boolean> {
    for (const marker of markers) {
      if (!marker.includes("*") && !marker.includes("?")) {
        try {
          await fs.promises.access(path.join(directory, marker));
          return true;
        } catch {
          continue;
        }
      }
      const globPattern = [...marker]
        .map((character) => {
          if (character === "*") return ".*";
          if (character === "?") return ".";
          return "\\.^$+()|{}[]".includes(character)
            ? `\\${character}`
            : character;
        })
        .join("");
      const pattern = new RegExp(`^${globPattern}$`);
      try {
        if (
          (await fs.promises.readdir(directory)).some((entry) =>
            pattern.test(entry)
          )
        )
          return true;
      } catch {
        /* root can disappear during lookup */
      }
    }
    return false;
  }
  private async startServer(
    key: string,
    resolved: ResolvedLanguageServer,
    descriptor: LanguageServerDescriptor,
    restartCount: number
  ): Promise<MessageConnection> {
    this.emitStatus({
      id: resolved.id,
      rootPath: descriptor.rootPath,
      status: LANGUAGE_SERVER_STATUSES.STARTING,
    });
    const command = resolved.command;
    const env = { ...process.env, ...resolved.env } as NodeJS.ProcessEnv;
    let child: ChildProcess;
    try {
      child = (this.options.spawnProcess ?? spawn)(
        command.command,
        command.args,
        {
          cwd: descriptor.rootPath,
          env,
          stdio: ["pipe", "pipe", "pipe"],
          ...(command.requiresShellVerbatimArgs
            ? { windowsVerbatimArguments: true }
            : {}),
        }
      );
    } catch (error) {
      this.emitStatus({
        id: resolved.id,
        rootPath: descriptor.rootPath,
        status: LANGUAGE_SERVER_STATUSES.CRASHED,
        detail: String(error),
      });
      throw error;
    }
    const reader = new StreamMessageReader(child.stdout!);
    const writer = new StreamMessageWriter(child.stdin!);
    const connection = createMessageConnection(reader, writer);
    const server: RunningServer = {
      key,
      resolved,
      descriptor,
      connection,
      child,
      openDocuments: 0,
      initialized: false,
      lastUsed: Date.now(),
      intentionalStop: false,
      restartCount,
    };
    this.servers.set(key, server);
    connection.onError((errors) => {
      if (server.intentionalStop || this.disposed) return;
      const detail = errors.map((error) => getErrorMessage(error)).join("; ");
      this.crashed(
        server,
        new Error(detail || "Language server JSON-RPC connection failed.")
      );
    });
    child.stderr?.on("data", (data: Buffer) => {
      const lines = `${server.stderrLine ?? ""}${data.toString("utf8")}`.split(
        /\r?\n/
      );
      server.stderrLine = lines.pop();
      const nonEmpty = lines.filter(Boolean);
      const line = nonEmpty[nonEmpty.length - 1];
      if (line) server.stderrLine = line;
    });
    child.once("error", (error) => this.crashed(server, error));
    child.once("exit", (code, signal) => {
      if (!server.intentionalStop)
        this.crashed(
          server,
          new Error(
            `Language server exited (${code ?? signal}). ${server.stderrLine ?? ""}`
          )
        );
    });
    connection.onRequest(
      "workspace/configuration",
      (params: { items?: Array<{ section?: string }> }) =>
        (params.items ?? []).map((item) =>
          this.configurationValue(resolved.settings, item.section)
        )
    );
    connection.onRequest("client/registerCapability", () => null);
    connection.onRequest("client/unregisterCapability", () => null);
    connection.listen();
    try {
      const initialized = await this.withTimeout(
        connection.sendRequest(LSP_METHODS.INITIALIZE, {
          processId: process.pid,
          rootUri: pathToFileURL(descriptor.rootPath).toString(),
          capabilities: {
            workspace: { configuration: true },
            textDocument: {
              completion: { completionItem: { snippetSupport: true } },
              hover: {},
              publishDiagnostics: {},
            },
          },
          initializationOptions: resolved.settings,
        }),
        INITIALIZE_TIMEOUT_MS,
        `Language server ${resolved.id} did not answer initialize within ${INITIALIZE_TIMEOUT_SECONDS}s.`
      );
      const caps =
        (initialized as { capabilities?: Record<string, unknown> })
          .capabilities ?? {};
      if (this.userStoppedServers.has(resolved.id))
        throw new Error(
          `Language server ${resolved.id} was stopped during startup.`
        );
      (
        server.descriptor as { capabilities: Record<string, unknown> }
      ).capabilities = caps;
      server.initialized = true;
      try {
        await connection.sendNotification(LSP_METHODS.INITIALIZED, {});
      } catch (error) {
        Log.warn(
          "[LanguageServerBackend] Could not notify server that initialization completed:",
          error
        );
      }
      this.emitStatus({
        id: resolved.id,
        rootPath: descriptor.rootPath,
        status: LANGUAGE_SERVER_STATUSES.RUNNING,
      });
      if (server.openDocuments === 0)
        this.emitStatus({
          id: resolved.id,
          rootPath: descriptor.rootPath,
          status: LANGUAGE_SERVER_STATUSES.IDLE,
        });
      this.resetIdle(server);
      return connection;
    } catch (error) {
      if (this.servers.get(key) === server) {
        await this.stopServer(server, LANGUAGE_SERVER_STATUSES.CRASHED);
      } else {
        // crashed() already removed this server and may have scheduled a
        // backoff restart; leave that timer in place.
        server.intentionalStop = true;
        server.connection.dispose();
        if (server.child.exitCode === null) server.child.kill();
      }
      throw error;
    }
  }
  private configurationValue(
    settings: Record<string, unknown>,
    section?: string
  ): unknown {
    if (!section) return settings;
    return section
      .split(".")
      .reduce<unknown>(
        (value, key) =>
          value && typeof value === "object"
            ? (value as Record<string, unknown>)[key]
            : undefined,
        settings
      );
  }
  private normalize(
    value: Partial<LanguageServersSettings>
  ): LanguageServersSettings {
    const defaults = CTRLYOKE_SETTINGS_DEFAULTS.languageServers;
    return {
      ...defaults,
      ...value,
      definitions: value.definitions ?? {},
      use: value.use ?? {},
      settings: value.settings ?? {},
    };
  }
  private crashed(server: RunningServer, error: Error): void {
    if (this.servers.get(server.key) !== server) return;
    this.servers.delete(server.key);
    this.clearIdle(server);
    try {
      if (server.child.exitCode === null) server.child.kill();
    } catch {
      /* process may already have exited */
    }
    this.emitStatus({
      id: server.resolved.id,
      rootPath: server.descriptor.rootPath,
      status: LANGUAGE_SERVER_STATUSES.CRASHED,
      detail: error.message,
    });
    // Status listeners have invalidated proxies; the transport is dead.
    server.connection.dispose();
    if (
      !this.disposed &&
      (server.openDocuments > 0 || server.restartCount > 0) &&
      server.restartCount < 5
    ) {
      const restartCount = server.restartCount + 1;
      this.restartCounts.set(server.key, restartCount);
      const delay = Math.min(30_000, 500 * 2 ** server.restartCount);
      this.emitStatus({
        id: server.resolved.id,
        rootPath: server.descriptor.rootPath,
        status: LANGUAGE_SERVER_STATUSES.STARTING,
        detail: `Restarting in ${delay} ms`,
      });
      const timer = (this.options.setTimer ?? setTimeout)(() => {
        this.restartTimers.delete(server.key);
        if (
          this.disposed ||
          this.servers.has(server.key) ||
          this.starting.has(server.key)
        )
          return;
        void this.startRegistered(
          server.key,
          server.resolved,
          server.descriptor,
          restartCount,
          LANGUAGE_SERVER_REQUEST_ORIGINS.BACKGROUND
        ).catch((error: unknown) => {
          if (this.servers.has(server.key) || this.starting.has(server.key))
            return;
          this.emitStatus({
            id: server.resolved.id,
            rootPath: server.descriptor.rootPath,
            status: LANGUAGE_SERVER_STATUSES.STOPPED,
            detail: `Not restarted: ${getErrorMessage(error)}`,
          });
        });
      }, delay);
      this.restartTimers.set(server.key, timer);
    }
  }
  private resetIdle(server: RunningServer): void {
    this.clearIdle(server);
    if (server.openDocuments > 0) return;
    const minutes = this.normalize(
      this.options.userSettings().languageServers
    ).idleShutdownMinutes;
    server.idleTimer = (this.options.setTimer ?? setTimeout)(
      () => {
        if (server.openDocuments === 0)
          void this.stopServer(server, LANGUAGE_SERVER_STATUSES.STOPPED);
      },
      Math.max(0, minutes) * 60_000
    );
  }
  private clearIdle(server: RunningServer): void {
    if (server.idleTimer)
      (this.options.clearTimer ?? clearTimeout)(server.idleTimer);
    server.idleTimer = undefined;
  }
  private async stopServer(
    server: RunningServer,
    status: LanguageServerStatus
  ): Promise<void> {
    this.clearIdle(server);
    server.intentionalStop = true;
    const restartTimer = this.restartTimers.get(server.key);
    if (restartTimer) (this.options.clearTimer ?? clearTimeout)(restartTimer);
    this.restartTimers.delete(server.key);
    this.restartCounts.delete(server.key);
    const ownsServer = this.servers.get(server.key) === server;
    if (ownsServer) this.servers.delete(server.key);
    // The host invalidates browser proxies while the connection is still
    // alive, so their didClose notifications cannot hit a disposed transport.
    if (ownsServer)
      this.emitStatus({
        id: server.resolved.id,
        rootPath: server.descriptor.rootPath,
        status,
      });
    try {
      await this.withTimeout(
        server.connection.sendRequest(LSP_METHODS.SHUTDOWN),
        1_000
      );
    } catch {
      /* process may be gone or ignoring shutdown */
    }
    try {
      await server.connection.sendNotification(LSP_METHODS.EXIT);
    } catch {
      /* already disposed */
    }
    await this.waitForExit(server.child);
    if (server.child.exitCode === null) server.child.kill();
    server.connection.dispose();
  }
  private maxRunning(): number {
    return Math.max(
      1,
      this.normalize(this.options.userSettings().languageServers).maxRunning
    );
  }
  /** Slots held by running and starting servers, other than `key` itself. */
  private occupiedSlots(key: string): number {
    const keys = new Set([...this.servers.keys(), ...this.starting.keys()]);
    keys.delete(key);
    return keys.size;
  }
  /** Only an editor request may evict, and only an idle initialized server. */
  private evictionCandidate(
    key: string,
    origin: LanguageServerRequestOrigin
  ): RunningServer | undefined {
    if (origin !== LANGUAGE_SERVER_REQUEST_ORIGINS.EDITOR) return undefined;
    return [...this.servers.values()]
      .filter(
        (server) =>
          server.key !== key && server.initialized && server.openDocuments === 0
      )
      .sort((a, b) => a.lastUsed - b.lastUsed)[0];
  }
  /**
   * Reserve a server slot synchronously, evicting for editor requests. The
   * caller registers in `starting` in the same tick, and stopServer frees the
   * victim's slot before its first await, so no other start can take it.
   */
  private reserveSlot(
    key: string,
    origin: LanguageServerRequestOrigin,
    id: string,
    rootPath: string
  ): void {
    const maxRunning = this.maxRunning();
    if (this.occupiedSlots(key) < maxRunning) return;
    const victim = this.evictionCandidate(key, origin);
    if (!victim) {
      if (origin === LANGUAGE_SERVER_REQUEST_ORIGINS.EDITOR)
        this.emitStatus({
          id,
          rootPath,
          status: LANGUAGE_SERVER_STATUSES.LIMIT_REACHED,
        });
      throw new Error(`Language server limit (${maxRunning}) reached.`);
    }
    void this.stopServer(victim, LANGUAGE_SERVER_STATUSES.STOPPED).catch(
      (error: unknown) =>
        Log.warn("[LanguageServerBackend] Eviction stop failed:", error)
    );
  }
  private async waitForExit(child: ChildProcess): Promise<void> {
    if (child.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.off("exit", onExit);
        resolve();
      }, 1_000);
      const onExit = (): void => {
        clearTimeout(timer);
        resolve();
      };
      child.once("exit", onExit);
    });
  }
  private async withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
    timeoutMessage = "Language server shutdown timed out."
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          timer = (this.options.setTimer ?? setTimeout)(
            () => reject(new Error(timeoutMessage)),
            timeoutMs
          );
        }),
      ]);
    } finally {
      if (timer) (this.options.clearTimer ?? clearTimeout)(timer);
    }
  }
  private serverKey(id: string, root: string): string {
    return `${id}\n${path.resolve(root)}`;
  }
  private emitStatus(event: LanguageServerStatusChange): void {
    this.statuses.emit("change", event);
  }
}
