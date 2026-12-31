import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, setup, teardown, test } from "mocha";
import { MESSAGE_TYPES, SETTING_SCOPES } from "../../types/DashboardConstants";
import type { McpRegistryServersUpdateMessage } from "../../types/WebviewMessageTypes";
import { createDashboardClientContext } from "../../ui/DashboardClientContext";
import { McpManagerService } from "../../ui/McpManagerService";
import { getCtrlYokeWorkspaceMcpRegistryPath } from "../../utils/McpConfigPaths";

suite("McpManagerService", () => {
  let workspaceRoot: string;
  let messages: { type: string }[];

  setup(async () => {
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "cy-mcp-mgr-"));
    const registryPath = getCtrlYokeWorkspaceMcpRegistryPath(workspaceRoot);
    await fs.mkdir(path.dirname(registryPath), { recursive: true });
    await fs.writeFile(registryPath, "{ not json");
    messages = [];
  });

  teardown(async () => {
    await fs.rm(workspaceRoot, { recursive: true, force: true });
  });

  const context = () =>
    createDashboardClientContext("browser:1", (message) => {
      messages.push(message as { type: string });
    });

  test("answers a list request with the error when a registry file is malformed", async () => {
    await new McpManagerService(
      () => workspaceRoot
    ).handleRequestRegistryServers(context());

    assert.strictEqual(messages.length, 1);
    const update = messages[0] as McpRegistryServersUpdateMessage;
    assert.strictEqual(update.type, MESSAGE_TYPES.MCP_REGISTRY_SERVERS_UPDATE);
    assert.match(update.errors?.join() ?? "", /invalid JSON/);
  });

  test("a failed save or delete still sends the list, so the client stops loading", async () => {
    const service = new McpManagerService(() => workspaceRoot);
    const expected = [
      MESSAGE_TYPES.WORKFLOW_ACTION_FAILED,
      MESSAGE_TYPES.MCP_REGISTRY_SERVERS_UPDATE,
    ];

    await service.handleSaveRegistryServer(context(), {
      type: MESSAGE_TYPES.SAVE_MCP_REGISTRY_SERVER,
      server: { id: "new", command: "node" },
      scope: SETTING_SCOPES.WORKSPACE,
    });
    assert.deepStrictEqual(
      messages.map((message) => message.type),
      expected
    );

    messages.length = 0;
    await service.handleDeleteRegistryServer(context(), {
      type: MESSAGE_TYPES.DELETE_MCP_REGISTRY_SERVER,
      id: "new",
      scope: SETTING_SCOPES.WORKSPACE,
    });
    assert.deepStrictEqual(
      messages.map((message) => message.type),
      expected
    );
  });
});
