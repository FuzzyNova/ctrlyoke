import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { suite, test } from "mocha";
import { AgentExpander } from "../../utils/AgentExpander";
import {
  AgentDiscovery,
  type AgentInfo,
  getBuiltInAgentsDirectoryCandidates,
  parseAgentFrontmatter,
} from "../../utils/AgentDiscovery";
import { DISCOVERY_SOURCES } from "../../types/DashboardConstants";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

suite("AgentDiscovery", () => {
  test("findAgentByName resolves the renamed orchestrator by its old name", () => {
    const agent = (name: string): AgentInfo =>
      ({ name, displayName: name, description: "" }) as AgentInfo;
    const renamed = agent("ctrlyoke-workflow-orchestrator");
    const legacy = agent("workflow-orchestrator");
    assert.strictEqual(
      AgentDiscovery.findAgentByName([renamed], "workflow-orchestrator"),
      renamed
    );
    assert.strictEqual(
      AgentDiscovery.findAgentByName(
        [renamed, legacy],
        "workflow-orchestrator"
      ),
      legacy
    );
    assert.strictEqual(
      AgentDiscovery.findAgentByName([renamed], "nope"),
      undefined
    );
  });

  test("reads agent name and folded description from YAML frontmatter", () => {
    const frontmatter = parseAgentFrontmatter(`---
name: Focused Reviewer
description: >
  Reviews a focused change and reports actionable findings
  without modifying files.
---
Agent instructions`);

    assert.strictEqual(frontmatter.name, "Focused Reviewer");
    assert.strictEqual(
      frontmatter.description,
      "Reviews a focused change and reports actionable findings without modifying files.\n"
    );
  });

  test("parses frontmatter with an empty block or padded closing fence", () => {
    assert.deepStrictEqual(parseAgentFrontmatter("---\n---\nAgent body"), {});

    const paddedFence = parseAgentFrontmatter(
      "---\nname: Padded Agent\ndescription: discovered\n--- \nAgent body"
    );
    assert.strictEqual(paddedFence.name, "Padded Agent");
    assert.strictEqual(paddedFence.description, "discovered");

    assert.strictEqual(
      AgentExpander.stripFrontmatter("---\n---\nAgent body", "empty"),
      "Agent body"
    );
    assert.strictEqual(
      AgentExpander.stripFrontmatter(
        "---\nname: Padded Agent\nmodel: ignored\n---\t\nAgent body",
        "padded"
      ),
      "Agent body"
    );
  });

  test("reads declared skills as a YAML list or a comma-separated string", () => {
    assert.deepStrictEqual(
      parseAgentFrontmatter("---\nskills: [alpha, beta, alpha]\n---\nBody")
        .skills,
      ["alpha", "beta"]
    );
    assert.deepStrictEqual(
      parseAgentFrontmatter("---\nskills: alpha, beta\n---\nBody").skills,
      ["alpha", "beta"]
    );
    assert.strictEqual(
      parseAgentFrontmatter("---\nskills: []\n---\nBody").skills,
      undefined
    );
    assert.strictEqual(
      parseAgentFrontmatter("---\nskills: 3\n---\nBody").skills,
      undefined
    );
  });

  test("parses line-anchored frontmatter with inline fences and a BOM", async () => {
    const content =
      "\uFEFF---\nname: Reviewer\ndescription: Reviews diffs --- strictly\nmodel: gpt-5\n---\nAgent body";
    const frontmatter = parseAgentFrontmatter(content);

    assert.strictEqual(frontmatter.name, "Reviewer");
    assert.strictEqual(frontmatter.description, "Reviews diffs --- strictly");
    assert.strictEqual(
      AgentExpander.stripFrontmatter(content, "reviewer"),
      "Agent body"
    );

    const workspaceRoot = makeTempDir("ctrlyoke-bom-agent-");
    const agentDirectory = path.join(workspaceRoot, ".github", "agents");
    const agentPath = path.join(agentDirectory, "bom-agent.md");
    try {
      fs.mkdirSync(agentDirectory, { recursive: true });
      fs.writeFileSync(agentPath, content);
      const agents = await AgentDiscovery.discoverAgents(workspaceRoot);
      const discovered = agents.find((agent) => agent.name === "bom-agent");

      assert.ok(
        discovered,
        "BOM-prefixed plain Markdown agents are discovered"
      );
      assert.strictEqual(discovered?.description, "Reviews diffs --- strictly");
    } finally {
      removeTempDir(workspaceRoot);
    }
  });

  test("resolves the esbuild extension bundle template location", () => {
    const extensionBundleDirectory = path.resolve(__dirname, "../..");
    const candidates = getBuiltInAgentsDirectoryCandidates(
      extensionBundleDirectory
    );

    assert.ok(
      candidates.includes(
        path.join(extensionBundleDirectory, "templates", "agents")
      ),
      "an esbuild bundle in out/ must look for out/templates/agents"
    );
  });

  test("discovers built-in agents with frontmatter descriptions", async () => {
    const agents = await AgentDiscovery.discoverBuiltInAgents();
    const supportAgent = agents.find(
      (agent) => agent.name === "ctrlyoke-tech-support"
    );

    assert.ok(supportAgent, "the bundled support agent should be discovered");
    assert.strictEqual(supportAgent.source, DISCOVERY_SOURCES.BUILT_IN);
    assert.ok(supportAgent.path.endsWith("ctrlyoke-tech-support.agent.md"));
    assert.strictEqual(supportAgent.displayName, "Ctrlyoke Tech Support");
    assert.ok(supportAgent.description?.includes("ctrlyoke setup"));
  });

  test("discovers harness user agents and lets ctrlyoke folders win same-named agents, workspace before user", async () => {
    const tempRoot = makeTempDir("ctrlyoke-agent-precedence-");
    const workspaceRoot = path.join(tempRoot, "workspace");
    const homeRoot = path.join(tempRoot, "home");
    const priorHome = process.env.HOME;
    const priorUserProfile = process.env.USERPROFILE;
    process.env.HOME = homeRoot;
    process.env.USERPROFILE = homeRoot;
    const writeAgent = (filePath: string, body: string) => {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, body);
    };
    try {
      const body = "---\nname: Shared\ndescription: shared agent\n---\nBody";
      const workspaceCopy = path.join(
        workspaceRoot,
        ".ctrlyoke",
        "agents",
        "shared.agent.md"
      );
      writeAgent(workspaceCopy, body);
      writeAgent(
        path.join(homeRoot, ".ctrlyoke", "agents", "shared.agent.md"),
        body
      );
      writeAgent(
        path.join(workspaceRoot, ".github", "agents", "shared.agent.md"),
        `${body}\nchanged`
      );
      const claudeUserAgent = path.join(
        homeRoot,
        ".claude",
        "agents",
        "claude-only.md"
      );
      writeAgent(
        claudeUserAgent,
        "---\nname: Claude Only\ndescription: user harness agent\n---\nBody"
      );

      const agents = await AgentDiscovery.discoverAgents(workspaceRoot);
      const shared = agents.filter((agent) => agent.name === "shared");

      assert.strictEqual(shared.length, 1);
      assert.strictEqual(shared[0].path, workspaceCopy);
      assert.deepStrictEqual(shared[0].shadowedCopies, [
        { displayPath: "~/.ctrlyoke/agents/shared.agent.md", identical: true },
        { displayPath: ".github/agents/shared.agent.md", identical: false },
      ]);
      assert.strictEqual(
        agents.find((agent) => agent.name === "claude-only")?.path,
        claudeUserAgent
      );
    } finally {
      if (priorHome === undefined) delete process.env.HOME;
      else process.env.HOME = priorHome;
      if (priorUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = priorUserProfile;
      removeTempDir(tempRoot);
    }
  });

  test("includes built-in agents when no workspace is supplied", async () => {
    const agents = await AgentDiscovery.discoverAgents();

    assert.ok(
      agents.some((agent) => agent.name === "ctrlyoke-workflow-composer"),
      "built-in agents should be available before a workspace is opened"
    );
  });
});
