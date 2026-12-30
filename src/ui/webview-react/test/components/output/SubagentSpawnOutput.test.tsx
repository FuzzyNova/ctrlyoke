import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { SubagentSpawnOutput } from "@components/output/SubagentSpawnOutput";
import {
  SUBAGENT_SPAWN_STATES,
  TOOL_CALL_EXPANSION_SECTIONS,
} from "@root/types/DashboardConstants";
import { DEFAULT_TOOL_CALL_EXPANSION_STATE } from "@utils/toolCallLayout";

describe("SubagentSpawnOutput", () => {
  it("uses child state after the spawn tool result arrives", () => {
    render(
      <SubagentSpawnOutput
        name="task"
        spawn={{
          description: "Inspect the workspace",
          agentType: "Explore",
          prompt: "Find the relevant implementation",
          statusLine: "Reading files",
          state: SUBAGENT_SPAWN_STATES.RUNNING,
        }}
        result={{ success: true, output: "Spawn accepted" }}
      />
    );

    expect(screen.getByText("Running")).toBeInTheDocument();
    expect(screen.getByText("Reading files")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show response" }));
    expect(screen.getByText("Spawn accepted")).toBeInTheDocument();
  });

  it("labels the card as a subagent", () => {
    render(
      <SubagentSpawnOutput
        name="Agent"
        spawn={{
          description: "Weather for 64113",
          state: SUBAGENT_SPAWN_STATES.RUNNING,
        }}
      />
    );

    expect(screen.getByText("Subagent: Weather for 64113")).toBeInTheDocument();
  });

  it("wraps the status and toggle below the title together in a narrow pane", () => {
    render(
      <SubagentSpawnOutput
        name="Agent"
        spawn={{
          description: "Confirm AWS web search details",
          agentType: "web-fetch",
          state: SUBAGENT_SPAWN_STATES.RUNNING,
        }}
        groups={[{ groupKey: "g1", label: "Confirm" }]}
        onSubagentHiddenChange={vi.fn()}
      />
    );

    // jsdom has no layout: check what makes the header wrap instead.
    const title = screen.getByText("Subagent: Confirm AWS web search details");
    expect(title).toHaveClass("basis-[16em]");
    expect(title).not.toHaveClass("flex-1");
    const details = screen.getByText("Running").parentElement;
    expect(details).toHaveClass("flex-wrap");
    expect(details).not.toContainElement(title);
    expect(details).toContainElement(screen.getByText("web-fetch"));
    expect(details).toContainElement(
      screen.getByRole("button", { name: "Hide output" })
    );
  });

  it("collapses the prompt and response by default", () => {
    render(
      <SubagentSpawnOutput
        name="task"
        spawn={{
          prompt: "Find the weather",
          state: SUBAGENT_SPAWN_STATES.COMPLETED,
        }}
        result={{ success: true, output: "It is sunny" }}
      />
    );

    expect(screen.queryByText("Find the weather")).not.toBeInTheDocument();
    expect(screen.queryByText("It is sunny")).not.toBeInTheDocument();

    const promptToggle = screen.getByRole("button", { name: "Show prompt" });
    expect(promptToggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(promptToggle);
    expect(screen.getByText("Find the weather")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hide prompt" })).toHaveAttribute(
      "aria-expanded",
      "true"
    );

    fireEvent.click(screen.getByRole("button", { name: "Show response" }));
    expect(screen.getByText("It is sunny")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Hide response" }));
    expect(screen.queryByText("It is sunny")).not.toBeInTheDocument();
  });

  it("reports toggles to a controlling row and renders its state", () => {
    const changes: Array<[string, boolean]> = [];
    render(
      <SubagentSpawnOutput
        name="task"
        spawn={{
          prompt: "Find the weather",
          state: SUBAGENT_SPAWN_STATES.FAILED,
        }}
        result={{ success: false, error: "Agent crashed" }}
        expansion={{
          ...DEFAULT_TOOL_CALL_EXPANSION_STATE,
          subagentPromptExpanded: true,
        }}
        onExpansionChange={(section, expanded) =>
          changes.push([section, expanded])
        }
      />
    );

    expect(screen.getByText("Find the weather")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Hide prompt" }));
    fireEvent.click(screen.getByRole("button", { name: "Show error" }));

    expect(changes).toEqual([
      [TOOL_CALL_EXPANSION_SECTIONS.SUBAGENT_PROMPT, false],
      [TOOL_CALL_EXPANSION_SECTIONS.ERROR, true],
    ]);
  });

  describe("hide toggles", () => {
    const spawn = {
      description: "Workers",
      state: SUBAGENT_SPAWN_STATES.RUNNING,
    };
    const single = [{ groupKey: "g1", label: "Workers" }];
    const multi = [
      { groupKey: "ga", label: "Alpha" },
      { groupKey: "gb", label: "Beta" },
    ];

    it("hides a single-child spawn from the header button and marks it hidden", () => {
      const onChange = vi.fn();
      const { rerender } = render(
        <SubagentSpawnOutput
          name="task"
          spawn={spawn}
          groups={single}
          hiddenSubagentKeys={new Set()}
          onSubagentHiddenChange={onChange}
        />
      );
      expect(screen.queryByText("hidden")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Hide output" }));
      expect(onChange).toHaveBeenCalledWith(["g1"], true);

      rerender(
        <SubagentSpawnOutput
          name="task"
          spawn={spawn}
          groups={single}
          hiddenSubagentKeys={new Set(["g1"])}
          onSubagentHiddenChange={onChange}
        />
      );
      expect(screen.getByText("hidden")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Show output" }));
      expect(onChange).toHaveBeenLastCalledWith(["g1"], false);
    });

    it("gives a multi-child spawn one toggle per child plus a header button for all", () => {
      const onChange = vi.fn();
      const { rerender } = render(
        <SubagentSpawnOutput
          name="task"
          spawn={spawn}
          groups={multi}
          hiddenSubagentKeys={new Set(["ga"])}
          onSubagentHiddenChange={onChange}
        />
      );
      // One child still visible: the header button hides everything.
      fireEvent.click(screen.getByRole("button", { name: "Hide output" }));
      expect(onChange).toHaveBeenLastCalledWith(["ga", "gb"], true);
      expect(screen.queryByText("hidden")).toBeNull();

      fireEvent.click(
        screen.getByRole("button", { name: "Hide output of subagent Beta" })
      );
      expect(onChange).toHaveBeenLastCalledWith(["gb"], true);
      fireEvent.click(
        screen.getByRole("button", { name: "Show output of subagent Alpha" })
      );
      expect(onChange).toHaveBeenLastCalledWith(["ga"], false);

      rerender(
        <SubagentSpawnOutput
          name="task"
          spawn={spawn}
          groups={multi}
          hiddenSubagentKeys={new Set(["ga", "gb"])}
          onSubagentHiddenChange={onChange}
        />
      );
      expect(screen.getByText("hidden")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Show output" }));
      expect(onChange).toHaveBeenLastCalledWith(["ga", "gb"], false);
    });

    it("has no toggles in a sticky copy or without a handler", () => {
      const { rerender } = render(
        <SubagentSpawnOutput
          name="task"
          spawn={spawn}
          groups={multi}
          onSubagentHiddenChange={vi.fn()}
          isStickyCopy
        />
      );
      expect(screen.queryByRole("button", { name: /output/ })).toBeNull();
      rerender(
        <SubagentSpawnOutput name="task" spawn={spawn} groups={multi} />
      );
      expect(screen.queryByRole("button", { name: /output/ })).toBeNull();
    });
  });

  it("does not present a background launch acknowledgement as the result", () => {
    render(
      <SubagentSpawnOutput
        name="Agent"
        spawn={{ background: true, state: SUBAGENT_SPAWN_STATES.COMPLETED }}
        result={{ success: true, output: "Async agent launched successfully." }}
      />
    );

    expect(
      screen.queryByText("Async agent launched successfully.")
    ).not.toBeInTheDocument();
  });
});
