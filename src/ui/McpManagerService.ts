import {
  MCP_CONFIG_KEYS,
  MESSAGE_TYPES,
  SPECIAL_TARGET_IDS,
} from "../types/DashboardConstants";
import type {
  DeleteMcpFromHarnessMessage,
  DeleteMcpRegistryServerMessage,
  ExportMcpToHarnessMessage,
  RequestMcpConfigPreviewMessage,
  ManagedMcpServer,
  RequestMcpRegistrySearchMessage,
  SaveMcpRegistryServerMessage,
} from "../types/WebviewMessageTypes";
import { getErrorMessage } from "../utils/ErrorUtils";
import { HarnessMcpExporter } from "../utils/HarnessMcpExporter";
import {
  safeDiscoverLocalMcpServers,
  safeFetchMcpRegistry,
} from "../utils/McpDiscoveryUtils";
import {
  CTRLYOKE_BUILTIN_MCP_SERVER_INFO,
  McpRegistryFileManager,
  resolveCtrlYokeMcpInvocation,
} from "../utils/McpRegistryFileManager";
import { REDACTION_MARKER } from "../types/PreviewRedactor";
import type { DashboardClientContext } from "./DashboardClientContext";

/** Never send literal MCP env/header values back through the preview modal. */
function redactMcpConfigPreview(config: unknown): string {
  const redacted = JSON.parse(
    JSON.stringify(config, (key, value: unknown) => {
      if (
        (key === MCP_CONFIG_KEYS.ENV || key === MCP_CONFIG_KEYS.HEADERS) &&
        value &&
        typeof value === "object"
      ) {
        return Object.fromEntries(
          Object.entries(value as Record<string, unknown>).map(
            ([name, entry]) => [
              name,
              typeof entry === "string" && entry.includes("${secret:")
                ? entry
                : REDACTION_MARKER,
            ]
          )
        );
      }
      return value;
    })
  );
  return JSON.stringify(redacted, null, 2);
}

/**
 * MCP manager message handlers: manage ctrlyoke's MCP registry, discover MCP
 * servers in local harness configs and the remote registry, and export/remove
 * server definitions in harness config files.
 *
 * The dispatch table remains in {@link DashboardMessageRouter}; this service owns
 * the filesystem/discovery behavior and only needs a workspace root plus the
 * originating client's reply context.
 */
export class McpManagerService {
  constructor(private readonly getWorkspaceRoot: () => string) {}

  private getRegistryFileManager(): McpRegistryFileManager {
    const workspaceRoot = this.getWorkspaceRoot();
    return new McpRegistryFileManager(workspaceRoot || undefined);
  }

  private getHarnessExporter(): HarnessMcpExporter {
    const workspaceRoot = this.getWorkspaceRoot();
    return new HarnessMcpExporter(workspaceRoot || undefined);
  }

  private async emitManagedRegistryServers(
    ctx: DashboardClientContext
  ): Promise<void> {
    // The manager edits the registry files as written, including workspace
    // entries still awaiting approval; execution paths read them gated.
    // Always replies: a client shows its list as loading until this arrives.
    const errors: string[] = [];
    let servers: ManagedMcpServer[] = [];
    try {
      servers = await this.getRegistryFileManager().readAll({
        includeUntrustedWorkspaceServers: true,
        onReadError: (message) => errors.push(message),
      });
    } catch (error) {
      errors.push(
        `Failed to load MCP registry servers: ${getErrorMessage(error)}`
      );
    }
    ctx.emit({
      type: MESSAGE_TYPES.MCP_REGISTRY_SERVERS_UPDATE,
      servers,
      ...(errors.length > 0 ? { errors } : {}),
    });
  }

  private async emitLocalScan(ctx: DashboardClientContext): Promise<void> {
    const result = await safeDiscoverLocalMcpServers(this.getWorkspaceRoot());
    ctx.emit({
      type: MESSAGE_TYPES.MCP_LOCAL_SCAN_RESULT,
      servers: result.servers,
      userConfigPaths: this.getHarnessExporter().describeUserConfigPaths(),
      ...(result.error ? { error: result.error } : {}),
    });
  }

  private emitActionFailure(
    ctx: DashboardClientContext,
    action: string,
    error: string
  ): void {
    ctx.emit({
      type: MESSAGE_TYPES.WORKFLOW_ACTION_FAILED,
      action,
      error,
    });
  }

  async handleRequestRegistryServers(
    ctx: DashboardClientContext
  ): Promise<void> {
    await this.emitManagedRegistryServers(ctx);
  }

  async handleSaveRegistryServer(
    ctx: DashboardClientContext,
    message: SaveMcpRegistryServerMessage
  ): Promise<void> {
    try {
      const manager = this.getRegistryFileManager();
      if (message.previousId && message.previousId !== message.server.id) {
        await manager.rename(message.previousId, message.server, message.scope);
      } else if (!message.previousId) {
        await manager.add(message.server, message.scope);
      } else {
        await manager.addOrUpdate(message.server, message.scope);
      }
    } catch (error) {
      const errorMessage = `Failed to save MCP registry server: ${getErrorMessage(error)}`;
      this.emitActionFailure(ctx, "save MCP registry server", errorMessage);
    }
    await this.emitManagedRegistryServers(ctx);
  }

  async handleDeleteRegistryServer(
    ctx: DashboardClientContext,
    message: DeleteMcpRegistryServerMessage
  ): Promise<void> {
    try {
      await this.getRegistryFileManager().remove(message.id, message.scope);
    } catch (error) {
      const errorMessage = `Failed to delete MCP registry server: ${getErrorMessage(error)}`;
      this.emitActionFailure(ctx, "delete MCP registry server", errorMessage);
    }
    await this.emitManagedRegistryServers(ctx);
  }

  async handleRequestLocalScan(ctx: DashboardClientContext): Promise<void> {
    await this.emitLocalScan(ctx);
  }

  async handleRequestRegistrySearch(
    ctx: DashboardClientContext,
    message: RequestMcpRegistrySearchMessage
  ): Promise<void> {
    const result = await safeFetchMcpRegistry({
      cursor: message.cursor,
      search: message.query || undefined,
      updatedSince: message.updatedSince,
    });
    ctx.emit({
      type: MESSAGE_TYPES.MCP_REGISTRY_SEARCH_RESULT,
      requestId: message.requestId,
      servers: result.servers,
      nextCursor: result.nextCursor,
      ...(result.error ? { error: result.error } : {}),
    });
  }

  async handleExportToHarness(
    ctx: DashboardClientContext,
    message: ExportMcpToHarnessMessage
  ): Promise<void> {
    try {
      const result = await this.getHarnessExporter().export(
        message.servers ?? [],
        message.targetId,
        message.scope
      );
      if (result.exportedCount === 0) {
        this.emitActionFailure(
          ctx,
          "export MCP servers",
          `No stdio MCP servers were exported to ${result.filePath}.`
        );
        return;
      }
      await this.emitLocalScan(ctx);
    } catch (error) {
      const errorMessage = `Failed to export MCP servers: ${getErrorMessage(error)}`;
      this.emitActionFailure(ctx, "export MCP servers", errorMessage);
    }
  }

  async handleDeleteFromHarness(
    ctx: DashboardClientContext,
    message: DeleteMcpFromHarnessMessage
  ): Promise<void> {
    try {
      await this.getHarnessExporter().remove(
        message.ids ?? [],
        message.targetId,
        message.scope,
        message.filePath
      );
      await this.emitLocalScan(ctx);
    } catch (error) {
      const errorMessage = `Failed to delete MCP servers from harness config: ${getErrorMessage(error)}`;
      this.emitActionFailure(
        ctx,
        "delete MCP servers from harness config",
        errorMessage
      );
    }
  }

  /**
   * Resolve a `/mcp:<name>` reference to the exact JSON config that would be
   * attached, for the prompt editor's content preview modal. An unresolved
   * name (deleted registry entry, typo) reports `found: false` rather than
   * throwing — the modal surfaces that as "not found" instead of erroring.
   */
  async handleRequestMcpConfigPreview(
    ctx: DashboardClientContext,
    message: RequestMcpConfigPreviewMessage
  ): Promise<void> {
    const mcpServerName = message.mcpServerName;

    if (mcpServerName === SPECIAL_TARGET_IDS.CTRLYOKE) {
      ctx.emit({
        type: MESSAGE_TYPES.MCP_CONFIG_PREVIEW_RESULT,
        mcpServerName,
        content: JSON.stringify(
          { ...CTRLYOKE_BUILTIN_MCP_SERVER_INFO, type: "built-in" },
          null,
          2
        ),
        found: true,
      });
      return;
    }

    const servers = await this.getRegistryFileManager().readAll();
    const config = resolveCtrlYokeMcpInvocation(servers, mcpServerName);
    ctx.emit({
      type: MESSAGE_TYPES.MCP_CONFIG_PREVIEW_RESULT,
      mcpServerName,
      content: config ? redactMcpConfigPreview(config) : "",
      found: Boolean(config),
    });
  }
}
