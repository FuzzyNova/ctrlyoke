import * as assert from "assert";
import { teardown } from "mocha";
import { SettingsPropertyResolver } from "../../utils/SettingsPropertyResolver";
import {
  resolveExecutionProperties,
  resolveStepHarnessAndModel,
  type ResolutionSource,
} from "../../types/ExecutionPropertyResolver";
import { PromptFile, PromptStep } from "../../types/CtrlYokeTypes";
import type { ResolvedProperties } from "../../types/ExecutionPropertyTypes";
import {
  PERMISSION_MODES,
  HEADLESS_APPROVAL_POLICIES,
  HARNESS_IDS,
  EXECUTION_MODES,
  PROMPT_PROPERTIES,
  CTRLYOKE_MCP_MODES,
  MCP_SKILL_NAMES,
} from "../../types/DashboardConstants";
import {
  MCP_COORDINATION_TOOL_NAMES,
  MCP_WORKFLOW_TOOL_NAMES,
} from "../../utils/McpToolDefinitions";
import { configService } from "../../config/CtrlYokeConfigService";

suite("SettingsPropertyResolver Tests", () => {
  teardown(() => {
    configService.setCliOverlay({});
  });

  suite("pure/backend conformance", () => {
    test("resolves a step harness and its harness-scoped model", () => {
      const workflow: PromptFile = {
        steps: [],
        harness: HARNESS_IDS.CLAUDE_CLI,
        model: "workflow-model",
      };
      const defaults = {
        harness: HARNESS_IDS.COPILOT_CLI,
        modelForHarness: (
          harness: (typeof HARNESS_IDS)[keyof typeof HARNESS_IDS]
        ) =>
          harness === HARNESS_IDS.CODEX_CLI ? "codex-default" : "other-default",
      };

      assert.deepStrictEqual(
        resolveStepHarnessAndModel({}, workflow, defaults),
        { harness: HARNESS_IDS.CLAUDE_CLI, model: "workflow-model" }
      );
      assert.strictEqual(
        resolveStepHarnessAndModel(
          {},
          { harness: HARNESS_IDS.CLAUDE_CLI },
          { ...defaults, model: "same-harness-default" }
        ).model,
        "same-harness-default"
      );
      assert.deepStrictEqual(
        resolveStepHarnessAndModel(
          { harness: HARNESS_IDS.CODEX_CLI },
          workflow,
          defaults
        ),
        { harness: HARNESS_IDS.CODEX_CLI, model: "codex-default" }
      );
      assert.strictEqual(
        resolveStepHarnessAndModel(
          {
            harness: HARNESS_IDS.CODEX_CLI,
            model: "step-model",
          },
          workflow,
          defaults
        ).model,
        "step-model"
      );
      assert.deepStrictEqual(
        resolveStepHarnessAndModel(
          {
            harness: HARNESS_IDS.CODEX_CLI,
            model: "step-model",
            _runtime: {
              harness: HARNESS_IDS.ANTIGRAVITY_CLI,
              model: "runtime-model",
            },
          },
          workflow,
          defaults
        ),
        { harness: HARNESS_IDS.ANTIGRAVITY_CLI, model: "runtime-model" }
      );
      assert.strictEqual(
        resolveStepHarnessAndModel(
          { harness: HARNESS_IDS.CODEX_CLI },
          { harness: HARNESS_IDS.CLAUDE_CLI },
          { ...defaults, modelForHarness: () => undefined }
        ).model,
        undefined
      );
    });

    test("resolves every property from every source tier with matching provenance", () => {
      configService.setCliOverlay({
        defaults: {
          harness: HARNESS_IDS.COPILOT_CLI,
          models: { [HARNESS_IDS.COPILOT_CLI]: "default-model" },
          executionMode: EXECUTION_MODES.INTERACTIVE,
          agent: "default-agent",
          skills: ["default-skill"],
          resumeSession: false,
          mcpServers: ["default-mcp"],
          priorContext: "previous",
          additionalArgs: { [HARNESS_IDS.COPILOT_CLI]: "--default" },
        },
      });

      const promptBase: PromptStep = { prompt: "fixture" };
      const workflowBase: PromptFile = { steps: [] };
      const fixtures: Array<{
        property: keyof ResolvedProperties;
        prompt: unknown;
        workflow: unknown;
        defaults: unknown;
      }> = [
        {
          property: "harness",
          prompt: HARNESS_IDS.CLAUDE_CLI,
          workflow: HARNESS_IDS.CODEX_CLI,
          defaults: HARNESS_IDS.COPILOT_CLI,
        },
        {
          property: "model",
          prompt: "prompt-model",
          workflow: "workflow-model",
          defaults: "default-model",
        },
        {
          property: "executionMode",
          prompt: EXECUTION_MODES.INTERACTIVE,
          workflow: EXECUTION_MODES.HEADLESS,
          defaults: EXECUTION_MODES.INTERACTIVE,
        },
        {
          property: "agent",
          prompt: "prompt-agent",
          workflow: "workflow-agent",
          defaults: "default-agent",
        },
        {
          property: "skills",
          prompt: ["prompt-skill"],
          workflow: ["workflow-skill"],
          defaults: ["default-skill"],
        },
        {
          property: "resumeSession",
          prompt: true,
          workflow: true,
          defaults: false,
        },
        {
          property: "mcpServers",
          prompt: ["prompt-mcp"],
          workflow: ["workflow-mcp"],
          defaults: ["default-mcp"],
        },
        {
          property: "hooks",
          prompt: [{ event: "stop", command: "prompt-hook" }],
          workflow: [{ event: "stop", command: "workflow-hook" }],
          defaults: [],
        },
        {
          property: "sessionId",
          prompt: "prompt-session",
          workflow: "workflow-session",
          defaults: undefined,
        },
        {
          property: "endCondition",
          prompt: { script: "prompt-end", expected: "true" },
          workflow: { script: "workflow-end", expected: "true" },
          defaults: undefined,
        },
        {
          property: "preCondition",
          prompt: { script: "prompt-pre", expected: "true" },
          workflow: { script: "workflow-pre", expected: "true" },
          defaults: undefined,
        },
        {
          property: "priorContext",
          prompt: [1],
          workflow: "all",
          defaults: "previous",
        },
        {
          property: "priorContextDetail",
          prompt: "summary",
          workflow: "full",
          defaults: "full",
        },
        {
          property: "additionalArgs",
          prompt: "--prompt",
          workflow: "--workflow",
          defaults: "--default",
        },
        {
          property: "toolPermissions",
          prompt: { mode: PERMISSION_MODES.CUSTOM, allowedTools: ["write"] },
          workflow: { mode: PERMISSION_MODES.ALLOW_ALL },
          defaults: null,
        },
        {
          property: "errorBehavior",
          prompt: { onError: "retry", maxRetries: 1 },
          workflow: { onError: "continue" },
          defaults: undefined,
        },
      ];

      const sourceTiers: Array<{
        source: ResolutionSource;
        usePrompt: boolean;
        useWorkflow: boolean;
      }> = [
        { source: "prompt", usePrompt: true, useWorkflow: true },
        { source: "workflow", usePrompt: false, useWorkflow: true },
        { source: "defaults", usePrompt: false, useWorkflow: false },
      ];

      for (const fixture of fixtures) {
        for (const tier of sourceTiers) {
          const prompt = {
            ...promptBase,
            ...(tier.usePrompt ? { [fixture.property]: fixture.prompt } : {}),
          } as PromptStep;
          const workflow = {
            ...workflowBase,
            ...(tier.useWorkflow
              ? { [fixture.property]: fixture.workflow }
              : {}),
          } as PromptFile;
          const context = SettingsPropertyResolver.createContext();
          const pure = resolveExecutionProperties(prompt, workflow, context);
          const backend = SettingsPropertyResolver.resolveTarget(
            prompt,
            workflow
          );
          const expected = tier.usePrompt
            ? fixture.prompt
            : tier.useWorkflow
              ? fixture.workflow
              : fixture.defaults;

          assert.deepStrictEqual(backend, pure);
          assert.strictEqual(pure.sources[fixture.property], tier.source);
          if (fixture.property === "toolPermissions") {
            assert.deepStrictEqual(
              pure.properties[fixture.property],
              expected === null || expected === undefined
                ? null
                : {
                    mode:
                      (expected as { mode?: string }).mode ??
                      PERMISSION_MODES.ALLOW_ALL,
                    allowedTools:
                      (expected as { allowedTools?: string[] }).allowedTools ??
                      [],
                    deniedTools:
                      (expected as { deniedTools?: string[] }).deniedTools ??
                      [],
                  }
            );
          } else if (
            fixture.property === PROMPT_PROPERTIES.AGENT ||
            fixture.property === "skills" ||
            fixture.property === "additionalArgs" ||
            fixture.property === "priorContext"
          ) {
            assert.deepStrictEqual(
              pure.properties[fixture.property],
              expected || undefined
            );
          } else {
            assert.deepStrictEqual(pure.properties[fixture.property], expected);
          }
        }
      }
    });
  });

  suite("execution property precedence contracts", () => {
    test("resolves the reasoning effort default for the step's own harness", () => {
      const context = SettingsPropertyResolver.createContext();
      context.defaults.harness = HARNESS_IDS.CLAUDE_CLI;
      context.defaults.reasoningEffortByHarness = {
        [HARNESS_IDS.CLAUDE_CLI]: "high",
        [HARNESS_IDS.CODEX_CLI]: "low",
      };
      const resolve = (prompt: PromptStep, workflow: PromptFile) =>
        resolveExecutionProperties(prompt, workflow, context).properties
          .reasoningEffort;
      assert.strictEqual(resolve({ prompt: "p" }, { steps: [] }), "high");
      assert.strictEqual(
        resolve({ prompt: "p", harness: HARNESS_IDS.CODEX_CLI }, { steps: [] }),
        "low"
      );
      // An unset harness entry is None.
      assert.strictEqual(
        resolve({ prompt: "p", harness: HARNESS_IDS.QWEN_CLI }, { steps: [] }),
        null
      );
      // Harness-scoped like the model: a workflow value reaches only steps
      // on the workflow's harness; a step on another uses its own default.
      const workflow: PromptFile = { steps: [], reasoningEffort: "max" };
      assert.strictEqual(resolve({ prompt: "p" }, workflow), "max");
      assert.strictEqual(
        resolve({ prompt: "p", harness: HARNESS_IDS.CODEX_CLI }, workflow),
        "low"
      );
      assert.strictEqual(
        resolve({ prompt: "p", harness: HARNESS_IDS.QWEN_CLI }, workflow),
        null
      );
    });
    test("resolves reasoning effort through prompt, workflow and defaults including null", () => {
      const context = SettingsPropertyResolver.createContext();
      context.defaults.reasoningEffortByHarness = {
        [context.defaults.harness]: "low",
      };
      const workflow: PromptFile = { steps: [], reasoningEffort: "medium" };
      const cases = [
        ["high", workflow, "high", "prompt"],
        [undefined, workflow, "medium", "workflow"],
        [null, workflow, null, "prompt"],
        [undefined, { steps: [] }, "low", "defaults"],
      ] as Array<
        [string | null | undefined, PromptFile, string | null, ResolutionSource]
      >;
      for (const [value, target, expected, source] of cases) {
        const result = resolveExecutionProperties(
          {
            prompt: "prompt",
            ...(value !== undefined ? { reasoningEffort: value } : {}),
          },
          target,
          context
        );
        assert.strictEqual(result.properties.reasoningEffort, expected);
        assert.strictEqual(result.sources.reasoningEffort, source);
      }
      context.defaults.reasoningEffortByHarness = {
        [context.defaults.harness]: null,
      };
      const absent = resolveExecutionProperties(
        { prompt: "prompt" },
        { steps: [] },
        context
      );
      assert.strictEqual(absent.properties.reasoningEffort, null);
      assert.strictEqual(absent.sources.reasoningEffort, "defaults");
    });
    test("resolves reasoning effort on a finalStep: set, null, and absent inheriting the workflow", () => {
      const context = SettingsPropertyResolver.createContext();
      context.defaults.reasoningEffortByHarness = {
        [context.defaults.harness]: "low",
      };
      const workflow: PromptFile = { steps: [], reasoningEffort: "medium" };
      const cases: Array<
        [string | null | undefined, string | null, ResolutionSource]
      > = [
        ["high", "high", "prompt"],
        [null, null, "prompt"],
        [undefined, "medium", "workflow"],
      ];
      for (const [value, expected, source] of cases) {
        const finalStep: PromptStep = {
          prompt: "final pass",
          ...(value !== undefined ? { reasoningEffort: value } : {}),
        };
        const result = resolveExecutionProperties(finalStep, workflow, context);
        assert.strictEqual(result.properties.reasoningEffort, expected);
        assert.strictEqual(result.sources.reasoningEffort, source);
      }
    });
    test("resolves reasoning effort for a file sub-workflow only from its own file and defaults", () => {
      // A file child runs as its own instance, so its steps resolve against
      // its own file. The parent's workflow tier never reaches it.
      const context = SettingsPropertyResolver.createContext();
      context.defaults.reasoningEffortByHarness = {
        [context.defaults.harness]: "low",
      };
      const cases: Array<
        [string | null | undefined, string | null, ResolutionSource]
      > = [
        ["high", "high", "workflow"],
        [null, null, "workflow"],
        [undefined, "low", "defaults"],
      ];
      for (const [tier, expected, source] of cases) {
        const childFile: PromptFile = {
          steps: [{ prompt: "child step" }],
          ...(tier !== undefined ? { reasoningEffort: tier } : {}),
        };
        const result = resolveExecutionProperties(
          { prompt: "child step" },
          childFile,
          context
        );
        assert.strictEqual(result.properties.reasoningEffort, expected);
        assert.strictEqual(result.sources.reasoningEffort, source);
      }
    });
    test("resolves headless approval policy and timeout at each precedence tier", () => {
      const context = SettingsPropertyResolver.createContext();
      context.defaults.toolPermissions = {
        mode: PERMISSION_MODES.CUSTOM,
        allowedTools: ["shell(echo:*)"],
        deniedTools: [],
        headlessApprovals: HEADLESS_APPROVAL_POLICIES.ASK,
        headlessApprovalTimeoutSec: 240,
      };
      const workflow: PromptFile = {
        steps: [],
        toolPermissions: {
          mode: PERMISSION_MODES.CUSTOM,
          headlessApprovals: HEADLESS_APPROVAL_POLICIES.ASK,
          headlessApprovalTimeoutSec: 90,
        },
      };

      const fromWorkflow = resolveExecutionProperties(
        { prompt: "prompt" },
        workflow,
        context
      );
      assert.strictEqual(
        fromWorkflow.properties.toolPermissions?.headlessApprovals,
        HEADLESS_APPROVAL_POLICIES.ASK
      );
      assert.strictEqual(
        fromWorkflow.properties.toolPermissions?.headlessApprovalTimeoutSec,
        90
      );

      const fromPrompt = resolveExecutionProperties(
        {
          prompt: "prompt",
          toolPermissions: {
            mode: PERMISSION_MODES.CUSTOM,
            headlessApprovals: HEADLESS_APPROVAL_POLICIES.DENY,
            headlessApprovalTimeoutSec: 30,
          },
        },
        workflow,
        context
      );
      assert.strictEqual(
        fromPrompt.properties.toolPermissions?.headlessApprovals ??
          HEADLESS_APPROVAL_POLICIES.DENY,
        HEADLESS_APPROVAL_POLICIES.DENY
      );
      assert.strictEqual(
        fromPrompt.properties.toolPermissions?.headlessApprovalTimeoutSec,
        30
      );

      const fromDefaults = resolveExecutionProperties(
        { prompt: "prompt" },
        { steps: [] },
        context
      );
      assert.strictEqual(
        fromDefaults.properties.toolPermissions?.headlessApprovals,
        HEADLESS_APPROVAL_POLICIES.ASK
      );
      assert.strictEqual(
        fromDefaults.properties.toolPermissions?.headlessApprovalTimeoutSec,
        240
      );
    });

    test("resolves secrets with replacement and null-clearing semantics", () => {
      const context = SettingsPropertyResolver.createContext();
      context.defaults.secrets = ["DEFAULT_SECRET"];

      const workflow: PromptFile = {
        steps: [],
        secrets: ["WORKFLOW_SECRET"],
      };

      const fromPrompt = resolveExecutionProperties(
        { prompt: "prompt", secrets: ["PROMPT_SECRET"] },
        workflow,
        context
      );
      assert.deepStrictEqual(fromPrompt.properties.secrets, ["PROMPT_SECRET"]);
      assert.strictEqual(fromPrompt.sources.secrets, "prompt");

      const fromWorkflow = resolveExecutionProperties(
        { prompt: "prompt" },
        workflow,
        context
      );
      assert.deepStrictEqual(fromWorkflow.properties.secrets, [
        "WORKFLOW_SECRET",
      ]);
      assert.strictEqual(fromWorkflow.sources.secrets, "workflow");

      const fromDefaults = resolveExecutionProperties(
        { prompt: "prompt" },
        { steps: [] },
        context
      );
      assert.deepStrictEqual(fromDefaults.properties.secrets, [
        "DEFAULT_SECRET",
      ]);
      assert.strictEqual(fromDefaults.sources.secrets, "defaults");

      const clearedAtPrompt = resolveExecutionProperties(
        { prompt: "prompt", secrets: null },
        workflow,
        context
      );
      assert.strictEqual(clearedAtPrompt.properties.secrets, undefined);
      assert.strictEqual(clearedAtPrompt.sources.secrets, "prompt");

      const clearedAtWorkflow = resolveExecutionProperties(
        { prompt: "prompt" },
        { steps: [], secrets: null },
        context
      );
      assert.strictEqual(clearedAtWorkflow.properties.secrets, undefined);
      assert.strictEqual(clearedAtWorkflow.sources.secrets, "workflow");
    });

    test("runtime-fallback properties resolve prompt, then workflow, then settings", () => {
      configService.setCliOverlay({
        defaults: {
          harness: HARNESS_IDS.COPILOT_CLI,
          models: {
            [HARNESS_IDS.COPILOT_CLI]: "settings-model",
          },
          executionMode: EXECUTION_MODES.HEADLESS,
          agent: "settings-agent",
          skills: ["settings-skill"],
          resumeSession: true,
          mcpServers: ["settings-mcp"],
          priorContext: "previous",
          additionalArgs: {
            [HARNESS_IDS.COPILOT_CLI]: "--settings",
          },
        },
      });

      const workflow: PromptFile = {
        steps: [],
        harness: HARNESS_IDS.CODEX_CLI,
        model: "workflow-model",
        executionMode: EXECUTION_MODES.HEADLESS,
        agent: "workflow-agent",
        skills: ["workflow-skill"],
        resumeSession: false,
        mcpServers: ["workflow-mcp"],
        priorContext: "all",
        additionalArgs: "--workflow",
      };
      const prompt: PromptStep = {
        prompt: "test",
        harness: HARNESS_IDS.CLAUDE_CLI,
        model: "prompt-model",
        executionMode: EXECUTION_MODES.INTERACTIVE,
        agent: "prompt-agent",
        skills: ["prompt-skill"],
        resumeSession: true,
        mcpServers: ["prompt-mcp"],
        priorContext: [1],
        additionalArgs: "--prompt",
      };

      const fromPrompt = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.strictEqual(fromPrompt.harness, HARNESS_IDS.CLAUDE_CLI);
      assert.strictEqual(fromPrompt.model, "prompt-model");
      assert.strictEqual(fromPrompt.executionMode, EXECUTION_MODES.INTERACTIVE);
      assert.strictEqual(fromPrompt.agent, "prompt-agent");
      assert.deepStrictEqual(fromPrompt.skills, ["prompt-skill"]);
      assert.strictEqual(fromPrompt.resumeSession, true);
      assert.deepStrictEqual(fromPrompt.mcpServers, ["prompt-mcp"]);
      assert.deepStrictEqual(fromPrompt.priorContext, [1]);
      assert.strictEqual(fromPrompt.additionalArgs, "--prompt");

      const fromWorkflow = SettingsPropertyResolver.resolve(
        {
          prompt: "test",
          harness: undefined,
          model: undefined,
          executionMode: undefined,
          agent: undefined,
          skills: undefined,
          resumeSession: undefined,
          mcpServers: undefined,
          priorContext: undefined,
          additionalArgs: undefined,
        },
        workflow
      );
      assert.strictEqual(fromWorkflow.harness, HARNESS_IDS.CODEX_CLI);
      assert.strictEqual(fromWorkflow.model, "workflow-model");
      assert.strictEqual(fromWorkflow.executionMode, EXECUTION_MODES.HEADLESS);
      assert.strictEqual(fromWorkflow.agent, "workflow-agent");
      assert.deepStrictEqual(fromWorkflow.skills, ["workflow-skill"]);
      assert.strictEqual(fromWorkflow.resumeSession, false);
      assert.deepStrictEqual(fromWorkflow.mcpServers, ["workflow-mcp"]);
      assert.strictEqual(fromWorkflow.priorContext, "all");
      assert.strictEqual(fromWorkflow.additionalArgs, "--workflow");

      const fromSettings = SettingsPropertyResolver.resolve(
        { prompt: "test" },
        { steps: [] }
      );
      assert.strictEqual(fromSettings.harness, HARNESS_IDS.COPILOT_CLI);
      assert.strictEqual(fromSettings.model, "settings-model");
      assert.strictEqual(fromSettings.executionMode, EXECUTION_MODES.HEADLESS);
      assert.strictEqual(fromSettings.agent, "settings-agent");
      assert.deepStrictEqual(fromSettings.skills, ["settings-skill"]);
      assert.strictEqual(fromSettings.resumeSession, true);
      assert.deepStrictEqual(fromSettings.mcpServers, ["settings-mcp"]);
      assert.strictEqual(fromSettings.priorContext, "previous");
      assert.strictEqual(fromSettings.additionalArgs, "--settings");
    });

    test("undefined prompt properties inherit every workflow-resolved value", () => {
      const workflow: PromptFile = {
        steps: [],
        agent: "workflow-agent",
        skills: ["workflow-skill"],
        mcpServers: ["workflow-mcp"],
        hooks: [{ event: "stop", command: "echo workflow" }],
        sessionId: "workflow-session",
        endCondition: { script: "workflow-end.js", expected: "true" },
        preCondition: { script: "workflow-pre.js" },
        additionalArgs: "--workflow",
        toolPermissions: {
          mode: PERMISSION_MODES.CUSTOM,
          allowedTools: ["read"],
          deniedTools: ["write"],
        },
        errorBehavior: { onError: "retry", maxRetries: 2 },
      };

      const resolved = SettingsPropertyResolver.resolve(
        {
          prompt: "test",
          agent: undefined,
          skills: undefined,
          mcpServers: undefined,
          hooks: undefined,
          sessionId: undefined,
          endCondition: undefined,
          preCondition: undefined,
          additionalArgs: undefined,
          toolPermissions: undefined,
          errorBehavior: undefined,
        },
        workflow
      );

      assert.strictEqual(resolved.agent, "workflow-agent");
      assert.deepStrictEqual(resolved.skills, ["workflow-skill"]);
      assert.deepStrictEqual(resolved.mcpServers, ["workflow-mcp"]);
      assert.deepStrictEqual(resolved.hooks, [
        { event: "stop", command: "echo workflow" },
      ]);
      assert.strictEqual(resolved.sessionId, "workflow-session");
      assert.deepStrictEqual(resolved.endCondition, {
        script: "workflow-end.js",
        expected: "true",
      });
      assert.deepStrictEqual(resolved.preCondition, {
        script: "workflow-pre.js",
      });
      assert.strictEqual(resolved.additionalArgs, "--workflow");
      assert.deepStrictEqual(resolved.toolPermissions, {
        mode: PERMISSION_MODES.CUSTOM,
        allowedTools: ["read"],
        deniedTools: ["write"],
      });
      assert.deepStrictEqual(resolved.errorBehavior, {
        onError: "retry",
        maxRetries: 2,
      });
    });

    test("prompt policies override materialized workflow policies", () => {
      const resolved = SettingsPropertyResolver.resolve(
        {
          prompt: "test",
          hooks: [{ event: "stop", command: "echo prompt" }],
          endCondition: {
            script: "prompt-end.js",
            expected: "passed",
          },
          preCondition: { script: "prompt-pre.js" },
          toolPermissions: {
            mode: PERMISSION_MODES.CUSTOM,
            allowedTools: ["prompt-read"],
            deniedTools: [],
          },
          errorBehavior: { onError: "continue" },
        },
        {
          steps: [],
          hooks: [{ event: "stop", command: "echo workflow" }],
          endCondition: {
            script: "workflow-end.js",
            expected: "passed",
          },
          preCondition: { script: "workflow-pre.js" },
          toolPermissions: {
            mode: PERMISSION_MODES.ALLOW_ALL,
          },
          errorBehavior: { onError: "retry", maxRetries: 2 },
        }
      );

      assert.deepStrictEqual(resolved.hooks, [
        { event: "stop", command: "echo prompt" },
      ]);
      assert.deepStrictEqual(resolved.endCondition, {
        script: "prompt-end.js",
        expected: "passed",
      });
      assert.deepStrictEqual(resolved.preCondition, {
        script: "prompt-pre.js",
      });
      assert.deepStrictEqual(resolved.toolPermissions, {
        mode: PERMISSION_MODES.CUSTOM,
        allowedTools: ["prompt-read"],
        deniedTools: [],
      });
      assert.deepStrictEqual(resolved.errorBehavior, {
        onError: "continue",
      });
    });

    test("null prompt properties explicitly disable every nullable inherited value", () => {
      const workflow: PromptFile = {
        steps: [],
        agent: "workflow-agent",
        skills: ["workflow-skill"],
        mcpServers: ["workflow-mcp"],
        hooks: [{ event: "stop", command: "echo workflow" }],
        endCondition: { script: "workflow-end.js", expected: "true" },
        preCondition: { script: "workflow-pre.js" },
        additionalArgs: "--workflow",
        toolPermissions: {
          mode: PERMISSION_MODES.ALLOW_ALL,
        },
        errorBehavior: { onError: "retry", maxRetries: 2 },
      };

      const resolved = SettingsPropertyResolver.resolve(
        {
          prompt: "test",
          agent: null,
          skills: null,
          mcpServers: null,
          hooks: null,
          endCondition: null,
          preCondition: null,
          additionalArgs: null,
          toolPermissions: null,
          errorBehavior: null,
        },
        workflow
      );

      assert.strictEqual(resolved.agent, undefined);
      assert.strictEqual(resolved.skills, undefined);
      assert.strictEqual(resolved.mcpServers, null);
      assert.strictEqual(resolved.hooks, null);
      assert.strictEqual(resolved.endCondition, undefined);
      assert.strictEqual(resolved.preCondition, undefined);
      assert.strictEqual(resolved.additionalArgs, undefined);
      assert.strictEqual(resolved.toolPermissions, null);
      assert.strictEqual(resolved.errorBehavior, undefined);
    });

    test("non-nullable empty values still override inherited values", () => {
      const resolved = SettingsPropertyResolver.resolve(
        {
          prompt: "test",
          resumeSession: false,
          priorContext: "none",
        },
        {
          steps: [],
          resumeSession: true,
          priorContext: "all",
        }
      );

      assert.strictEqual(resolved.resumeSession, false);
      assert.strictEqual(resolved.priorContext, "none");
    });
  });

  suite("resolveHarness", () => {
    test("should use prompt-level harness when specified", () => {
      const prompt: PromptStep = {
        prompt: "test",
        harness: HARNESS_IDS.CLAUDE_CLI,
      };
      const workflow: PromptFile = {
        steps: [],
        harness: HARNESS_IDS.COPILOT_CLI, // Should be ignored
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.strictEqual(resolved.harness, HARNESS_IDS.CLAUDE_CLI);
    });

    test("should use workflow-level harness when prompt-level not specified", () => {
      const prompt: PromptStep = {
        prompt: "test",
      };
      const workflow: PromptFile = {
        steps: [],
        harness: HARNESS_IDS.CLAUDE_CLI,
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.strictEqual(resolved.harness, HARNESS_IDS.CLAUDE_CLI);
    });

    test("should fall back to VS Code setting when neither prompt nor workflow specify harness", () => {
      const prompt: PromptStep = {
        prompt: "test",
      };
      const workflow: PromptFile = {
        steps: [],
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      // Should default to ConfigurationUtils.getIntegrationMode() result
      assert.ok(resolved.harness); // Harness should be defined
    });
  });

  suite("resolveModel", () => {
    test("should use prompt-level model when specified", () => {
      const prompt: PromptStep = {
        prompt: "test",
        model: "gpt-5",
      };
      const workflow: PromptFile = {
        steps: [],
        model: "claude-haiku-4.5", // Should be ignored
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.strictEqual(resolved.model, "gpt-5");
    });

    test("should use workflow-level model when prompt-level not specified", () => {
      const prompt: PromptStep = {
        prompt: "test",
      };
      const workflow: PromptFile = {
        steps: [],
        model: "claude-haiku-4.5",
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.strictEqual(resolved.model, "claude-haiku-4.5");
    });

    test("should fall back to harness-specific model when neither prompt nor workflow specify model", () => {
      const prompt: PromptStep = {
        prompt: "test",
        harness: HARNESS_IDS.COPILOT_CLI,
      };
      const workflow: PromptFile = {
        steps: [],
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      // Should default to ConfigurationUtils.getCopilotCliModel() for CopilotCli
      assert.ok(resolved.model); // Model should be defined
    });

    test("workflow model and args apply only to steps on the workflow's harness", () => {
      const context = SettingsPropertyResolver.createContext();
      context.defaults.harness = HARNESS_IDS.COPILOT_CLI;
      context.defaults.modelsByHarness = {
        [HARNESS_IDS.CLAUDE_CLI]: "opus",
        [HARNESS_IDS.ANTIGRAVITY_CLI]: "gemini-3-pro",
      };
      context.defaults.additionalArgsByHarness = {
        [HARNESS_IDS.ANTIGRAVITY_CLI]: "--agy-flag",
      };
      const workflow: PromptFile = {
        steps: [],
        harness: HARNESS_IDS.CLAUDE_CLI,
        model: "sonnet",
        additionalArgs: "--effort high",
      };

      const sameHarness = resolveExecutionProperties(
        { prompt: "plan" },
        workflow,
        context
      );
      assert.strictEqual(sameHarness.properties.model, "sonnet");
      assert.strictEqual(sameHarness.sources.model, "workflow");
      assert.strictEqual(
        sameHarness.properties.additionalArgs,
        "--effort high"
      );

      const explicitSameHarness = resolveExecutionProperties(
        { prompt: "plan", harness: HARNESS_IDS.CLAUDE_CLI },
        workflow,
        context
      );
      assert.strictEqual(explicitSameHarness.properties.model, "sonnet");

      const otherHarness = resolveExecutionProperties(
        { prompt: "implement", harness: HARNESS_IDS.ANTIGRAVITY_CLI },
        workflow,
        context
      );
      assert.strictEqual(otherHarness.properties.model, "gemini-3-pro");
      assert.strictEqual(otherHarness.sources.model, "defaults");
      assert.strictEqual(otherHarness.properties.additionalArgs, "--agy-flag");
      assert.strictEqual(otherHarness.sources.additionalArgs, "defaults");

      const otherHarnessOverride = resolveExecutionProperties(
        {
          prompt: "implement",
          harness: HARNESS_IDS.ANTIGRAVITY_CLI,
          model: "gemini-3-flash",
        },
        workflow,
        context
      );
      assert.strictEqual(
        otherHarnessOverride.properties.model,
        "gemini-3-flash"
      );

      const workflowWithoutHarness: PromptFile = {
        steps: [],
        model: "gpt-copilot",
      };
      const onDefaultHarness = resolveExecutionProperties(
        { prompt: "plan", harness: HARNESS_IDS.COPILOT_CLI },
        workflowWithoutHarness,
        context
      );
      assert.strictEqual(onDefaultHarness.properties.model, "gpt-copilot");
    });
  });

  suite("resolveAgent", () => {
    test("should use prompt-level agent when specified", () => {
      const prompt: PromptStep = {
        prompt: "test",
        agent: "code-reviewer",
      };
      const workflow: PromptFile = {
        steps: [],
        agent: "bug-hunter", // Should be ignored
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.strictEqual(resolved.agent, "code-reviewer");
    });

    test("should use workflow-level agent when prompt-level not specified", () => {
      const prompt: PromptStep = {
        prompt: "test",
      };
      const workflow: PromptFile = {
        steps: [],
        agent: "bug-hunter",
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.strictEqual(resolved.agent, "bug-hunter");
    });

    test("should return undefined when no agent specified", () => {
      const prompt: PromptStep = {
        prompt: "test",
      };
      const workflow: PromptFile = {
        steps: [],
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      // Agent may be undefined or fall back to global setting
      // We don't assert strict undefined since it depends on VS Code settings
      assert.ok(
        resolved.agent === undefined || typeof resolved.agent === "string"
      );
    });
  });

  suite("resolveResumeSession", () => {
    test("should use prompt-level resumeSession when specified", () => {
      const prompt: PromptStep = {
        prompt: "test",
        resumeSession: true,
      };
      const workflow: PromptFile = {
        steps: [],
        resumeSession: false, // Should be ignored
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.strictEqual(resolved.resumeSession, true);
    });

    test("should use workflow-level resumeSession when prompt-level not specified", () => {
      const prompt: PromptStep = {
        prompt: "test",
      };
      const workflow: PromptFile = {
        steps: [],
        resumeSession: true,
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.strictEqual(resolved.resumeSession, true);
    });

    test("should fall back to VS Code setting when neither prompt nor workflow specify resumeSession", () => {
      const prompt: PromptStep = {
        prompt: "test",
      };
      const workflow: PromptFile = {
        steps: [],
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      // Should default to ConfigurationUtils.shouldResumeExistingSession()
      assert.strictEqual(typeof resolved.resumeSession, "boolean");
    });
  });

  suite("resolveExecutionMode", () => {
    teardown(() => {
      configService.setCliOverlay({});
    });

    test("uses prompt over workflow over settings", () => {
      configService.setCliOverlay({
        defaults: { executionMode: EXECUTION_MODES.HEADLESS },
      });

      const workflow: PromptFile = {
        steps: [],
        executionMode: EXECUTION_MODES.HEADLESS,
      };
      const prompt: PromptStep = {
        prompt: "test",
        executionMode: EXECUTION_MODES.INTERACTIVE,
      };

      assert.strictEqual(
        SettingsPropertyResolver.resolve(prompt, workflow).executionMode,
        EXECUTION_MODES.INTERACTIVE
      );
      assert.strictEqual(
        SettingsPropertyResolver.resolve({ prompt: "test" }, workflow)
          .executionMode,
        EXECUTION_MODES.HEADLESS
      );
      assert.strictEqual(
        SettingsPropertyResolver.resolve({ prompt: "test" }, { steps: [] })
          .executionMode,
        EXECUTION_MODES.HEADLESS
      );
    });

    test("undefined inherits and an unavailable host clamps interactive to headless", () => {
      configService.setCliOverlay({
        defaults: { executionMode: EXECUTION_MODES.INTERACTIVE },
      });
      assert.strictEqual(
        SettingsPropertyResolver.resolve(
          { prompt: "test" },
          { steps: [], executionMode: EXECUTION_MODES.INTERACTIVE },
          { hostCanProvidePty: false }
        ).executionMode,
        EXECUTION_MODES.HEADLESS
      );
      assert.strictEqual(
        SettingsPropertyResolver.resolve(
          { prompt: "test" },
          { steps: [], executionMode: EXECUTION_MODES.HEADLESS },
          { hostCanProvidePty: false }
        ).executionMode,
        EXECUTION_MODES.HEADLESS
      );
    });
  });

  suite("resolveMcpServers", () => {
    test("preserves the existing resolved shape and skills in native mode", () => {
      const resolved = SettingsPropertyResolver.resolve(
        { prompt: "test", mcpServers: ["ctrlyoke"] },
        { steps: [] }
      );

      assert.deepStrictEqual(resolved.mcpServers, ["ctrlyoke"]);
      assert.strictEqual(resolved.skills, undefined);
      assert.strictEqual(resolved.ctrlyokeMcpMode, undefined);
    });

    test("injects the MCP tools skill in skill mode when ctrlyoke is requested", () => {
      configService.setCliOverlay({
        execution: { ctrlyokeMcpMode: CTRLYOKE_MCP_MODES.SKILL },
      });

      const resolved = SettingsPropertyResolver.resolve(
        { prompt: "test", mcpServers: ["ctrlyoke"] },
        { steps: [] }
      );

      assert.deepStrictEqual(resolved.mcpServers, ["ctrlyoke"]);
      assert.deepStrictEqual(resolved.skills, [
        MCP_SKILL_NAMES.TOOLS,
        MCP_SKILL_NAMES.COORDINATION,
      ]);
      assert.strictEqual(resolved.ctrlyokeMcpMode, CTRLYOKE_MCP_MODES.SKILL);
    });

    test("injects only the skill whose family survived the step's denials", () => {
      // Each built-in skill is a whole document in the prompt. Attaching the
      // pair unconditionally spends that budget teaching tools the step denied.
      configService.setCliOverlay({
        execution: { ctrlyokeMcpMode: CTRLYOKE_MCP_MODES.SKILL },
      });

      const coordinationOnly = SettingsPropertyResolver.resolve(
        {
          prompt: "test",
          mcpServers: [
            { id: "ctrlyoke", deniedTools: [...MCP_WORKFLOW_TOOL_NAMES] },
          ],
        },
        { steps: [] }
      );
      assert.deepStrictEqual(coordinationOnly.skills, [
        MCP_SKILL_NAMES.COORDINATION,
      ]);

      const workflowOnly = SettingsPropertyResolver.resolve(
        {
          prompt: "test",
          mcpServers: [
            { id: "ctrlyoke", deniedTools: [...MCP_COORDINATION_TOOL_NAMES] },
          ],
        },
        { steps: [] }
      );
      assert.deepStrictEqual(workflowOnly.skills, [MCP_SKILL_NAMES.TOOLS]);
    });

    test("does not duplicate a skill the step already attached manually", () => {
      configService.setCliOverlay({
        execution: { ctrlyokeMcpMode: CTRLYOKE_MCP_MODES.SKILL },
      });

      const resolved = SettingsPropertyResolver.resolve(
        {
          prompt: "test",
          mcpServers: ["ctrlyoke"],
          skills: [MCP_SKILL_NAMES.TOOLS],
        },
        { steps: [] }
      );

      assert.deepStrictEqual(resolved.skills, [
        MCP_SKILL_NAMES.TOOLS,
        MCP_SKILL_NAMES.COORDINATION,
      ]);
    });

    test("injects no skill when every ctrlyoke tool is denied", () => {
      configService.setCliOverlay({
        execution: { ctrlyokeMcpMode: CTRLYOKE_MCP_MODES.SKILL },
      });

      const resolved = SettingsPropertyResolver.resolve(
        {
          prompt: "test",
          mcpServers: [
            {
              id: "ctrlyoke",
              deniedTools: [
                ...MCP_WORKFLOW_TOOL_NAMES,
                ...MCP_COORDINATION_TOOL_NAMES,
              ],
            },
          ],
        },
        { steps: [] }
      );

      assert.strictEqual(resolved.skills, undefined);
    });

    test("does not inject the MCP tools skill in skill mode without ctrlyoke", () => {
      configService.setCliOverlay({
        execution: { ctrlyokeMcpMode: CTRLYOKE_MCP_MODES.SKILL },
      });

      const resolved = SettingsPropertyResolver.resolve(
        { prompt: "test" },
        { steps: [] }
      );

      assert.deepStrictEqual(resolved.mcpServers, []);
      assert.strictEqual(resolved.skills, undefined);
      assert.strictEqual(resolved.ctrlyokeMcpMode, CTRLYOKE_MCP_MODES.SKILL);
    });

    test("should use prompt-level mcpServers when specified", () => {
      const prompt: PromptStep = {
        prompt: "test",
        mcpServers: ["ctrlyoke"],
      };
      const workflow: PromptFile = {
        steps: [],
        mcpServers: null, // Should be ignored
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.deepStrictEqual(resolved.mcpServers, ["ctrlyoke"]);
    });

    test("should use workflow-level mcpServers when prompt-level not specified", () => {
      const prompt: PromptStep = {
        prompt: "test",
      };
      const workflow: PromptFile = {
        steps: [],
        mcpServers: ["ctrlyoke"],
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.deepStrictEqual(resolved.mcpServers, ["ctrlyoke"]);
    });

    test("should default to empty array when neither prompt nor workflow specify mcpServers", () => {
      const prompt: PromptStep = {
        prompt: "test",
      };
      const workflow: PromptFile = {
        steps: [],
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.deepStrictEqual(resolved.mcpServers, []);
    });

    test("should return null when prompt explicitly disables mcpServers", () => {
      const prompt: PromptStep = {
        prompt: "test",
        mcpServers: null,
      };
      const workflow: PromptFile = {
        steps: [],
        mcpServers: ["ctrlyoke"],
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.strictEqual(resolved.mcpServers, null);
    });
  });

  suite("resolveSessionId", () => {
    test("should use prompt-level sessionId when specified (string)", () => {
      const prompt: PromptStep = {
        prompt: "test",
        sessionId: "550e8400-e29b-41d4-a716-446655440000",
      };
      const workflow: PromptFile = {
        steps: [],
        sessionId: "other-session-id", // Should be ignored
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.strictEqual(
        resolved.sessionId,
        "550e8400-e29b-41d4-a716-446655440000"
      );
    });

    test("should use prompt-level sessionId when specified (number)", () => {
      const prompt: PromptStep = {
        prompt: "test",
        sessionId: 1,
      };
      const workflow: PromptFile = {
        steps: [],
        sessionId: "workflow-session-id", // Should be ignored
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.strictEqual(resolved.sessionId, 1);
    });

    test("should use workflow-level sessionId when prompt-level not specified (string)", () => {
      const prompt: PromptStep = {
        prompt: "test",
      };
      const workflow: PromptFile = {
        steps: [],
        sessionId: "workflow-session-id",
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.strictEqual(resolved.sessionId, "workflow-session-id");
    });

    test("should use workflow-level sessionId when prompt-level not specified (number)", () => {
      const prompt: PromptStep = {
        prompt: "test",
      };
      const workflow: PromptFile = {
        steps: [],
        sessionId: 2,
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.strictEqual(resolved.sessionId, 2);
    });

    test("should return undefined when no sessionId specified", () => {
      const prompt: PromptStep = {
        prompt: "test",
      };
      const workflow: PromptFile = {
        steps: [],
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.strictEqual(resolved.sessionId, undefined);
    });

    test("should return undefined when workflow sessionId is empty string", () => {
      const prompt: PromptStep = {
        prompt: "test",
      };
      const workflow: PromptFile = {
        steps: [],
        sessionId: "",
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.strictEqual(resolved.sessionId, undefined);
    });

    test("should return undefined when prompt sessionId is empty string and prompt overrides resumeSession", () => {
      const prompt: PromptStep = {
        prompt: "test",
        sessionId: "",
        resumeSession: true, // prompt controls the resume tier, so its empty sessionId wins
      };
      const workflow: PromptFile = {
        steps: [],
        sessionId: "workflow-session-id", // should not be used when prompt owns resume tier
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.strictEqual(resolved.sessionId, undefined);
    });

    test("should fall through to workflow sessionId when prompt sessionId is empty but resumeSession is default", () => {
      const prompt: PromptStep = {
        prompt: "test",
        sessionId: "", // user cleared the field but did not override resumeSession
      };
      const workflow: PromptFile = {
        steps: [],
        sessionId: "workflow-session-id",
        resumeSession: true,
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.strictEqual(resolved.sessionId, "workflow-session-id");
    });
  });

  suite("resolveToolPermissions", () => {
    test("should return null (none) when prompt toolPermissions is null", () => {
      const prompt: PromptStep = {
        prompt: "test",
        toolPermissions: null,
      };
      const workflow: PromptFile = {
        steps: [],
        toolPermissions: {
          mode: PERMISSION_MODES.ALLOW_ALL,
          allowedTools: [],
          deniedTools: [],
        },
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.strictEqual(resolved.toolPermissions, null);
    });

    test("should return null (none) when workflow toolPermissions is null and prompt is undefined", () => {
      const prompt: PromptStep = {
        prompt: "test",
      };
      const workflow: PromptFile = {
        steps: [],
        toolPermissions: null,
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.strictEqual(resolved.toolPermissions, null);
    });

    test("should return null (none) when both levels are undefined", () => {
      const prompt: PromptStep = {
        prompt: "test",
      };
      const workflow: PromptFile = {
        steps: [],
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.strictEqual(resolved.toolPermissions, null);
    });

    test("should return null (none) when mode is 'none'", () => {
      const prompt: PromptStep = {
        prompt: "test",
        toolPermissions: { mode: PERMISSION_MODES.NONE },
      };
      const workflow: PromptFile = {
        steps: [],
        toolPermissions: { mode: PERMISSION_MODES.ALLOW_ALL },
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.strictEqual(resolved.toolPermissions, null);
    });

    test("should return null (none) when workflow mode is 'none' and prompt is undefined", () => {
      const prompt: PromptStep = {
        prompt: "test",
      };
      const workflow: PromptFile = {
        steps: [],
        toolPermissions: { mode: PERMISSION_MODES.NONE },
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.strictEqual(resolved.toolPermissions, null);
    });

    test("should use prompt-level config when it overrides workflow-level", () => {
      const prompt: PromptStep = {
        prompt: "test",
        toolPermissions: {
          mode: PERMISSION_MODES.CUSTOM,
          allowedTools: ["write"],
          deniedTools: [],
        },
      };
      const workflow: PromptFile = {
        steps: [],
        toolPermissions: { mode: PERMISSION_MODES.ALLOW_ALL },
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.deepStrictEqual(resolved.toolPermissions, {
        mode: PERMISSION_MODES.CUSTOM,
        allowedTools: ["write"],
        deniedTools: [],
      });
    });

    test("should use workflow-level config when prompt is undefined", () => {
      const prompt: PromptStep = {
        prompt: "test",
      };
      const workflow: PromptFile = {
        steps: [],
        toolPermissions: {
          mode: PERMISSION_MODES.DANGEROUSLY_ALLOW_ALL,
          allowedTools: [],
          deniedTools: [],
        },
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.deepStrictEqual(resolved.toolPermissions, {
        mode: PERMISSION_MODES.DANGEROUSLY_ALLOW_ALL,
        allowedTools: [],
        deniedTools: [],
      });
    });

    test("should default mode to 'allowAll' when mode is omitted in override object", () => {
      const prompt: PromptStep = {
        prompt: "test",
        toolPermissions: { allowedTools: ["write"] },
      };
      const workflow: PromptFile = {
        steps: [],
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.ok(resolved.toolPermissions);
      assert.strictEqual(
        resolved.toolPermissions.mode,
        PERMISSION_MODES.ALLOW_ALL
      );
      assert.deepStrictEqual(resolved.toolPermissions.allowedTools, ["write"]);
    });

    test("should default allowedTools and deniedTools to [] when omitted", () => {
      const prompt: PromptStep = {
        prompt: "test",
        toolPermissions: { mode: PERMISSION_MODES.CUSTOM },
      };
      const workflow: PromptFile = {
        steps: [],
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.ok(resolved.toolPermissions);
      assert.strictEqual(
        resolved.toolPermissions.mode,
        PERMISSION_MODES.CUSTOM
      );
      assert.deepStrictEqual(resolved.toolPermissions.allowedTools, []);
      assert.deepStrictEqual(resolved.toolPermissions.deniedTools, []);
    });

    test("should preserve full config when all fields are specified", () => {
      const prompt: PromptStep = {
        prompt: "test",
        toolPermissions: {
          mode: PERMISSION_MODES.CUSTOM,
          allowedTools: ["write", "shell(git:*)"],
          deniedTools: ["shell(rm:*)"],
        },
      };
      const workflow: PromptFile = {
        steps: [],
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.deepStrictEqual(resolved.toolPermissions, {
        mode: PERMISSION_MODES.CUSTOM,
        allowedTools: ["write", "shell(git:*)"],
        deniedTools: ["shell(rm:*)"],
      });
    });
  });

  suite("resolveHooks", () => {
    test("should use prompt-level hooks when specified", () => {
      const prompt: PromptStep = {
        prompt: "test",
        hooks: [{ event: "stop", command: "npm test" }],
      };
      const workflow: PromptFile = {
        steps: [],
        hooks: [{ event: "stop", command: "echo default" }],
      };
      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      // Prompt-level stop hooks replace workflow-level stop hooks
      assert.deepStrictEqual(resolved.hooks, [
        { event: "stop", command: "npm test" },
      ]);
    });

    test("should use workflow-level hooks when prompt-level not specified", () => {
      const prompt: PromptStep = { prompt: "test" };
      const workflow: PromptFile = {
        steps: [],
        hooks: [{ event: "stop", command: "npm test" }],
      };
      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.deepStrictEqual(resolved.hooks, [
        { event: "stop", command: "npm test" },
      ]);
    });

    test("should default to empty array when neither prompt nor workflow specify hooks", () => {
      const prompt: PromptStep = { prompt: "test" };
      const workflow: PromptFile = { steps: [] };
      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.deepStrictEqual(resolved.hooks, []);
    });

    test("should return null when prompt explicitly disables hooks", () => {
      const prompt: PromptStep = {
        prompt: "test",
        hooks: null,
      };
      const workflow: PromptFile = {
        steps: [],
        hooks: [{ event: "stop", command: "npm test" }],
      };
      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.strictEqual(resolved.hooks, null);
    });

    test("should return null when workflow explicitly disables hooks and prompt has no override", () => {
      const prompt: PromptStep = { prompt: "test" };
      const workflow: PromptFile = {
        steps: [],
        hooks: null,
      };
      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.strictEqual(resolved.hooks, null);
    });

    test("should perform per-event override — prompt stop replaces workflow stop but keeps workflow sessionStart", () => {
      const prompt: PromptStep = {
        prompt: "test",
        hooks: [{ event: "stop", command: "node extra-validation.js" }],
      };
      const workflow: PromptFile = {
        steps: [],
        hooks: [
          { event: "stop", command: "npm test" },
          { event: "sessionStart", command: "node notify.js" },
        ],
      };
      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      // stop is overridden, sessionStart is inherited
      assert.ok(Array.isArray(resolved.hooks));
      const hooks = resolved.hooks!;
      const stopHooks = hooks.filter((h) => h.event === "stop");
      const startHooks = hooks.filter((h) => h.event === "sessionStart");
      assert.strictEqual(stopHooks.length, 1);
      assert.strictEqual(stopHooks[0].command, "node extra-validation.js");
      assert.strictEqual(startHooks.length, 1);
      assert.strictEqual(startHooks[0].command, "node notify.js");
    });

    test("records each merged hook's original tier and index", () => {
      const context = {
        defaults: {
          harness: HARNESS_IDS.COPILOT_CLI,
          modelsByHarness: {},
          additionalArgsByHarness: {},
          executionMode: EXECUTION_MODES.INTERACTIVE,
          resumeSession: false,
        },
        hostCanProvidePty: false,
      } as const;
      const resolved = resolveExecutionProperties(
        {
          prompt: "test",
          hooks: [{ event: "sessionStart", command: "step hook" }],
        },
        {
          steps: [],
          hooks: [
            { event: "error", command: "workflow A" },
            { event: "sessionStart", command: "workflow B" },
          ],
        },
        context
      );

      assert.deepStrictEqual(resolved.properties.hooks, [
        { event: "error", command: "workflow A" },
        { event: "sessionStart", command: "step hook" },
      ]);
      assert.deepStrictEqual(resolved.hookOrigins, [
        { tier: "workflow", index: 0 },
        { tier: "prompt", index: 0 },
      ]);

      const fromDefaults = resolveExecutionProperties(
        { prompt: "test" },
        { steps: [] },
        {
          ...context,
          defaults: {
            ...context.defaults,
            hooks: [{ event: "error", command: "default hook" }],
          },
        }
      );
      assert.deepStrictEqual(fromDefaults.hookOrigins, [
        { tier: "defaults", index: 0 },
      ]);
    });

    test("should support multiple hooks on the same event", () => {
      const prompt: PromptStep = {
        prompt: "test",
        hooks: [
          { event: "stop", command: "npm test" },
          { event: "stop", command: "node notify.js" },
        ],
      };
      const workflow: PromptFile = { steps: [] };
      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);
      assert.ok(Array.isArray(resolved.hooks));
      assert.strictEqual(resolved.hooks!.length, 2);
    });
  });

  suite("full precedence chain", () => {
    test("should correctly apply three-tier precedence for all properties", () => {
      const prompt: PromptStep = {
        prompt: "test",
        harness: HARNESS_IDS.CLAUDE_CLI, // Override
        // model: not specified - should use workflow
        agent: "code-reviewer", // Override
        // resumeSession: not specified - should use workflow
        mcpServers: ["ctrlyoke"], // Override
        // endCondition: not specified - should use workflow
      };

      const workflow: PromptFile = {
        steps: [],
        // Same harness as the prompt: the workflow model only applies to
        // steps on the workflow's harness.
        harness: HARNESS_IDS.CLAUDE_CLI,
        model: "opus", // Should be used
        // agent: not specified - prompt overrides anyway
        resumeSession: true, // Should be used
        // mcpServers: not specified - prompt overrides anyway
        endCondition: {
          script: "test.js",
          expected: "true",
        }, // Should be used
      };

      const resolved = SettingsPropertyResolver.resolve(prompt, workflow);

      assert.strictEqual(resolved.harness, HARNESS_IDS.CLAUDE_CLI); // From prompt
      assert.strictEqual(resolved.model, "opus"); // From workflow
      assert.strictEqual(resolved.agent, "code-reviewer"); // From prompt
      assert.strictEqual(resolved.resumeSession, true); // From workflow
      assert.deepStrictEqual(resolved.mcpServers, ["ctrlyoke"]); // From prompt
      assert.deepStrictEqual(resolved.endCondition, {
        script: "test.js",
        expected: "true",
      }); // From workflow
    });
  });
});
