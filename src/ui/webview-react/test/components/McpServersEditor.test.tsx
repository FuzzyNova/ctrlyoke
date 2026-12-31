import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Ajv from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { afterEach, describe, expect, it, vi } from "vitest";
import workflowSchema from "../../../../../schemas/workflow-schema.json";
import {
  CTRLYOKE_TOOL_GROUPS,
  McpServersEditor,
  CTRLYOKE_USER_TOOLS,
} from "@components/shared/McpServersEditor";
import {
  MCP_COORDINATION_TOOL_NAMES,
  MCP_WORKFLOW_TOOL_NAMES,
} from "@root/utils/McpToolDefinitions";
import {
  SETTING_SCOPES,
  SPECIAL_TARGET_IDS,
} from "@root/types/DashboardConstants";
import { useMcpManagerStore } from "@store/mcpManagerStore";

afterEach(cleanup);

describe("CTRLYOKE_USER_TOOLS", () => {
  it("emits a built-in denied-tools entry accepted by the workflow schema", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <McpServersEditor
        value={["ctrlyoke"]}
        onChange={onChange}
        showDefault={false}
      />
    );

    await user.click(screen.getByRole("button", { name: /append step/i }));

    const [mcpServers] = onChange.mock.lastCall as [unknown[]];
    const ajv = new Ajv({ allErrors: true, allowUnionTypes: true });
    addFormats(ajv);
    const validate = ajv.compile(workflowSchema);
    const workflow = {
      mcpServers,
      steps: [{ prompt: "Read the queue." }],
    };
    expect(validate(workflow), JSON.stringify(validate.errors)).toBe(true);
    expect(mcpServers).toEqual([
      { id: "ctrlyoke", deniedTools: ["append_step"] },
    ]);
  });

  it("covers every workflow and coordination tool the built-in server exposes", () => {
    // The per-tool checkboxes are the only way to deny an individual ctrlyoke
    // tool, and the header renders "N of CTRLYOKE_USER_TOOLS.length enabled".
    // A tool added to either list but not here is unreachable in the UI and
    // miscounted, with nothing else to catch it.
    const listed = CTRLYOKE_USER_TOOLS.map((tool) => tool.id);
    expect([...listed].sort()).toEqual(
      [...MCP_WORKFLOW_TOOL_NAMES, ...MCP_COORDINATION_TOOL_NAMES].sort()
    );
  });

  it("assigns each tool to the group that delivers it", () => {
    const idsInGroup = (group: string) =>
      CTRLYOKE_USER_TOOLS.filter((tool) => tool.group === group)
        .map((tool) => tool.id)
        .sort();

    expect(idsInGroup(CTRLYOKE_TOOL_GROUPS.WORKFLOW)).toEqual(
      [...MCP_WORKFLOW_TOOL_NAMES].sort()
    );
    expect(idsInGroup(CTRLYOKE_TOOL_GROUPS.COORDINATION)).toEqual(
      [...MCP_COORDINATION_TOOL_NAMES].sort()
    );
  });

  it("gives every tool a distinct label and description", () => {
    const labels = CTRLYOKE_USER_TOOLS.map((tool) => tool.label);
    const descriptions = CTRLYOKE_USER_TOOLS.map((tool) => tool.description);
    expect(new Set(labels).size).toBe(labels.length);
    expect(new Set(descriptions).size).toBe(descriptions.length);
  });
});

describe("McpServersEditor installed-server rows", () => {
  afterEach(() => {
    useMcpManagerStore.setState({
      managedServers: undefined,
      isLoadingRegistry: false,
      registryErrors: [],
    });
  });

  it("shows why the list couldn't be read, with a refresh, not an empty list", async () => {
    const user = userEvent.setup();
    const requestServers = vi.fn();
    useMcpManagerStore.setState({
      managedServers: [],
      isLoadingRegistry: false,
      registryErrors: ["Couldn't read MCP registry: invalid JSON"],
      requestServers,
    });
    const { rerender } = render(
      <McpServersEditor value={[]} onChange={vi.fn()} showDefault={false} />
    );
    expect(screen.getByRole("alert")).toHaveTextContent(/invalid JSON/);
    expect(screen.queryByText(/no servers installed/i)).toBeNull();

    await user.click(
      screen.getByRole("button", { name: "Refresh MCP servers" })
    );
    expect(requestServers).toHaveBeenCalledOnce();

    // Whether a selected server is installed is unknown until the read works.
    rerender(
      <McpServersEditor
        value={["playwright"]}
        onChange={vi.fn()}
        showDefault={false}
      />
    );
    expect(screen.queryByText(/not installed in MCP Manager/i)).toBeNull();
  });

  it("shows the install scope once, below the title, both collapsed and expanded", async () => {
    const user = userEvent.setup();
    useMcpManagerStore.setState({
      managedServers: [
        {
          id: "exa",
          displayName: "Exa search",
          config: { id: "exa", url: "https://mcp.exa.ai/mcp" },
          locations: [
            {
              targetId: SPECIAL_TARGET_IDS.CTRLYOKE,
              scope: SETTING_SCOPES.WORKSPACE,
              path: "/repo/.ctrlyoke/mcp.json",
            },
          ],
        },
      ],
      isLoadingRegistry: false,
      requestServers: vi.fn(),
    });
    render(
      <McpServersEditor value={[]} onChange={vi.fn()} showDefault={false} />
    );

    const titleButton = screen.getByRole("button", { name: /exa search/i });
    // The title line carries no scope; it lives on the summary line instead.
    expect(within(titleButton).queryByText("workspace")).toBeNull();
    expect(screen.getAllByText("workspace")).toHaveLength(1);
    expect(screen.getByText("workspace")).toHaveAttribute(
      "title",
      "Installed in workspace MCP config"
    );

    await user.click(titleButton);

    expect(screen.getByText(/installed in/i)).toBeInTheDocument();
    expect(screen.getAllByText("workspace")).toHaveLength(1);
  });
});
