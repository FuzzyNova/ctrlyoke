import * as assert from "assert";
import type { ModelReasoningEffortLookup } from "../../types/CapabilitiesTypes";
import { suite, test } from "mocha";
import {
  enumerateCompatibilityTargets,
  analyzeCompatibility,
} from "../../types/CompatibilityAnalyzer";
import { resolveExecutionProperties } from "../../types/ExecutionPropertyResolver";
import {
  CAPABILITY_DOMAINS,
  CAPABILITY_FIDELITIES,
  COMPATIBILITY_DIAGNOSTIC_SEVERITIES,
  FINAL_STEP_PHASES,
  HARNESS_IDS,
  HARNESS_VERSION_STATUSES,
  HOOK_EVENT_NAMES,
  HOOK_EVENT_ORDER,
  MCP_CAPABILITY_KEYS,
  PROMPT_INPUT_CAPABILITY_KEYS,
  type HarnessVersionStatus,
  type HookEvent,
  type HarnessId,
} from "../../types/DashboardConstants";
import {
  COMPATIBILITY_DIAGNOSTIC_CODES,
  getCompatibilityCaveatMessage,
  PERMISSION_CAVEAT_CODES,
  type HarnessCapabilityRegistrySnapshot,
  type InstalledHarnessCapabilities,
} from "../../types/CompatibilityTypes";
import { CODEX_PERMISSION_CAPABILITIES } from "../../core/harness/codex/CodexToolPermissionMapper";
import type { PromptFile } from "../../types/CtrlYokeTypes";
import type { PromptStep } from "../../types/CtrlYokeTypes";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "../../types/CtrlYokeSettings";
import { mergeServerDeniedTools } from "../../utils/ToolPermissionUtils";

const defaults = {
  harness: HARNESS_IDS.CODEX_CLI,
  modelsByHarness: {},
  additionalArgsByHarness: {},
  executionMode: "headless" as const,
  resumeSession: false,
};

function installed(
  harnessId: HarnessId,
  available: boolean,
  fidelity: "exact" | "partial" | "unsupported",
  verification: "verified" | "unknown"
): InstalledHarnessCapabilities {
  const state = {
    fidelity,
    mechanism:
      fidelity === CAPABILITY_FIDELITIES.UNSUPPORTED ? "none" : "native",
    verification,
  } as const;
  const declaration = {
    fidelity,
    mechanism: state.mechanism,
    verification: {
      kind: "manual" as const,
      reference: "test",
      basis: "cli-version" as const,
      verifiedVersions: ["1.0.0"],
    },
  };
  const hookState = Object.fromEntries(
    HOOK_EVENT_ORDER.map((event) => [event, state])
  ) as Record<HookEvent, typeof state>;
  const hookDeclarations = Object.fromEntries(
    HOOK_EVENT_ORDER.map((event) => [event, declaration])
  ) as Record<HookEvent, typeof declaration>;
  return {
    available,
    version: "1.0.0",
    descriptor: {
      harnessId,
      permissions: {
        mode: declaration,
        autoMode: declaration,
        allowedTools: declaration,
        deniedTools: declaration,
      },
      hooks: hookDeclarations,
      mcp: { perServerToolFiltering: declaration },
      promptInputs: { images: declaration },
      sandbox: { terminal: declaration },
      reasoning: { effort: declaration },
    },
    effective: {
      permissions: {
        mode: state,
        autoMode: state,
        allowedTools: state,
        deniedTools: state,
      },
      hooks: hookState,
      mcp: { perServerToolFiltering: state },
      promptInputs: { images: state },
      sandbox: { terminal: state },
      reasoning: { effort: state },
    },
  };
}

function snapshot(
  overrides: Partial<Record<HarnessId, InstalledHarnessCapabilities>> = {}
): HarnessCapabilityRegistrySnapshot {
  const harnesses = {} as Record<HarnessId, InstalledHarnessCapabilities>;
  for (const harnessId of Object.values(HARNESS_IDS) as HarnessId[]) {
    harnesses[harnessId] =
      overrides[harnessId] ?? installed(harnessId, true, "exact", "verified");
  }
  return {
    schemaVersion: 1,
    enabledDomains: [
      CAPABILITY_DOMAINS.PERMISSIONS,
      CAPABILITY_DOMAINS.SANDBOX,
      CAPABILITY_DOMAINS.REASONING,
      CAPABILITY_DOMAINS.PROMPT_INPUTS,
      CAPABILITY_DOMAINS.HOOKS,
      CAPABILITY_DOMAINS.MCP,
    ],
    harnesses,
  };
}

function withImageCapability(
  base: InstalledHarnessCapabilities,
  fidelity: "exact" | "partial" | "unsupported",
  verification: "verified" | "unknown" = "verified"
): InstalledHarnessCapabilities {
  const state = {
    fidelity,
    mechanism:
      fidelity === CAPABILITY_FIDELITIES.UNSUPPORTED ? "none" : "native",
    verification,
  } as const;
  const declaration = {
    fidelity,
    mechanism: state.mechanism,
    verification: {
      kind: "manual" as const,
      reference: "test",
      basis: "cli-version" as const,
      verifiedVersions: ["1.0.0"],
    },
  };
  return {
    ...base,
    descriptor: {
      ...base.descriptor,
      promptInputs: { images: declaration },
    },
    effective: {
      ...base.effective,
      promptInputs: { images: state },
    },
  };
}

function analyze(workflow: PromptFile, capabilities = snapshot()) {
  const targets = enumerateCompatibilityTargets(workflow, (prompt, file) =>
    resolveExecutionProperties(prompt, file, {
      defaults,
      hostCanProvidePty: false,
    })
  );
  return analyzeCompatibility({
    workflow,
    executionTargets: targets,
    capabilities,
  });
}

function mixedWorkflow(overrides: Partial<PromptFile> = {}): PromptFile {
  return {
    harness: HARNESS_IDS.CODEX_CLI,
    toolPermissions: {
      mode: "custom",
      allowedTools: ["shell(git:*)"],
      deniedTools: ["shell(rm:*)"],
    },
    steps: [
      { prompt: "Claude target", harness: HARNESS_IDS.CLAUDE_CLI },
      { prompt: "Codex target" },
      { type: "script", script: "echo script" },
    ],
    ...overrides,
  };
}

suite("CompatibilityAnalyzer", () => {
  test("warns when detected CLI version cannot use auto permission mode", () => {
    const base = installed(HARNESS_IDS.CLAUDE_CLI, true, "exact", "unknown");
    const workflow = mixedWorkflow({
      harness: HARNESS_IDS.CLAUDE_CLI,
      steps: [{ prompt: "Auto target" }],
      toolPermissions: { mode: "auto", allowedTools: [], deniedTools: [] },
    });
    const capabilitiesFor = (installedVersion?: string) =>
      snapshot({
        [HARNESS_IDS.CLAUDE_CLI]: {
          ...base,
          descriptor: {
            ...base.descriptor,
            permissions: {
              ...base.descriptor!.permissions!,
              autoMode: {
                ...base.descriptor!.permissions!.autoMode,
                autoModeMinimumVersion: ">=2.1.170",
              },
            },
          },
          versionAssessment: {
            status: HARNESS_VERSION_STATUSES.UNKNOWN,
            ...(installedVersion ? { installedVersion } : {}),
            minimumVersion: "1.0.0",
            testedWithVersion: "2.1.170",
            updateCommand: "claude update",
          },
        },
      });
    const fallback = (version?: string) =>
      analyze(workflow, capabilitiesFor(version)).filter(
        (item) =>
          item.code ===
          COMPATIBILITY_DIAGNOSTIC_CODES.AUTO_PERMISSION_MODE_FALLBACK
      );
    assert.strictEqual(fallback("2.1.169").length, 1);
    assert.strictEqual(fallback().length, 1);
    assert.strictEqual(fallback("2.1.170").length, 0);
  });

  test("uses autoMode capability only for auto permissions", () => {
    const base = installed(HARNESS_IDS.OPENCODE_CLI, true, "exact", "verified");
    const unsupported = {
      fidelity: CAPABILITY_FIDELITIES.UNSUPPORTED,
      mechanism: "none" as const,
      verification: "verified" as const,
    };
    const capabilities = snapshot({
      [HARNESS_IDS.OPENCODE_CLI]: {
        ...base,
        descriptor: {
          ...base.descriptor,
          permissions: {
            ...base.descriptor!.permissions!,
            autoMode: {
              fidelity: CAPABILITY_FIDELITIES.UNSUPPORTED,
              mechanism: "none",
              verification: {
                kind: "manual",
                reference: "test",
                basis: "cli-version",
                verifiedVersions: ["1"],
              },
            },
          },
        },
        effective: {
          ...base.effective,
          permissions: {
            ...base.effective!.permissions!,
            autoMode: unsupported,
          },
        },
      },
    });
    const diagnostics = analyze(
      mixedWorkflow({
        harness: HARNESS_IDS.OPENCODE_CLI,
        steps: [{ prompt: "Auto target" }],
        toolPermissions: { mode: "auto", allowedTools: [], deniedTools: [] },
      }),
      capabilities
    );
    assert.ok(
      diagnostics.some(
        (item) =>
          item.code ===
          COMPATIBILITY_DIAGNOSTIC_CODES.AUTO_PERMISSION_MODE_FALLBACK
      )
    );
    const customDiagnostics = analyze(
      mixedWorkflow({
        harness: HARNESS_IDS.OPENCODE_CLI,
        steps: [{ prompt: "Custom target" }],
        toolPermissions: { mode: "custom", allowedTools: [], deniedTools: [] },
      }),
      capabilities
    );
    assert.ok(
      !customDiagnostics.some(
        (item) =>
          item.code ===
          COMPATIBILITY_DIAGNOSTIC_CODES.AUTO_PERMISSION_MODE_FALLBACK
      )
    );
  });

  test("applies the autoMode override for the step's execution mode", () => {
    const base = installed(HARNESS_IDS.COPILOT_CLI, true, "exact", "verified");
    const capabilities = snapshot({
      [HARNESS_IDS.COPILOT_CLI]: {
        ...base,
        descriptor: {
          ...base.descriptor,
          permissions: {
            ...base.descriptor!.permissions!,
            autoMode: {
              ...base.descriptor!.permissions!.autoMode,
              modeOverrides: {
                interactive: {
                  fidelity: CAPABILITY_FIDELITIES.UNSUPPORTED,
                  mechanism: "none",
                  caveatCode:
                    PERMISSION_CAVEAT_CODES.COPILOT_AUTO_MODE_HEADLESS_ONLY,
                },
              },
            },
          },
        },
      },
    });
    const fallbackFor = (executionMode: "interactive" | "headless") => {
      const workflow = mixedWorkflow({
        harness: HARNESS_IDS.COPILOT_CLI,
        executionMode,
        steps: [{ prompt: "Auto target" }],
        toolPermissions: { mode: "auto", allowedTools: [], deniedTools: [] },
      });
      return analyzeCompatibility({
        workflow,
        executionTargets: enumerateCompatibilityTargets(
          workflow,
          (prompt, file) =>
            resolveExecutionProperties(prompt, file, {
              defaults,
              hostCanProvidePty: true,
            })
        ),
        capabilities,
      }).find(
        (item) =>
          item.code ===
          COMPATIBILITY_DIAGNOSTIC_CODES.AUTO_PERMISSION_MODE_FALLBACK
      );
    };
    const interactive = fallbackFor("interactive");
    assert.ok(interactive, "interactive Copilot auto falls back");
    assert.match(interactive.message, /\/permissions assisted/);
    assert.strictEqual(fallbackFor("headless"), undefined);
  });

  test("diagnoses explicit sandbox requests by harness support", () => {
    const unsupported = [
      HARNESS_IDS.COPILOT_CLI,
      HARNESS_IDS.ANTIGRAVITY_CLI,
      HARNESS_IDS.QWEN_CLI,
      HARNESS_IDS.OPENCODE_CLI,
    ];
    for (const harnessId of unsupported) {
      const result = analyze(
        { steps: [{ prompt: "test", sandbox: true, harness: harnessId }] },
        snapshot({
          [harnessId]: installed(harnessId, true, "unsupported", "verified"),
        })
      );
      const diagnostic = result.find(
        (item) =>
          item.code === COMPATIBILITY_DIAGNOSTIC_CODES.SANDBOX_UNSUPPORTED
      );
      assert.strictEqual(
        diagnostic?.severity,
        COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR
      );
      assert.strictEqual(diagnostic?.propertyPointer, "/steps/0/sandbox");
    }
    for (const harnessId of [HARNESS_IDS.CLAUDE_CLI, HARNESS_IDS.CODEX_CLI]) {
      const result = analyze(
        { steps: [{ prompt: "test", sandbox: true, harness: harnessId }] },
        snapshot({
          [harnessId]: installed(harnessId, true, "partial", "verified"),
        })
      );
      // Partial support is documented, not flagged on every sandboxed step.
      assert.deepStrictEqual(
        result.filter((item) => item.capability === "terminal"),
        [],
        harnessId
      );
    }
    assert.deepStrictEqual(
      analyze({ steps: [{ prompt: "test", sandbox: false }] }),
      []
    );
    assert.deepStrictEqual(analyze({ steps: [{ prompt: "test" }] }), []);
  });
  test("notes a sandboxMode that has no effect because sandbox isn't true", () => {
    const unused = (step: PromptStep) =>
      analyze({ steps: [step] }).filter(
        (item) =>
          item.code === COMPATIBILITY_DIAGNOSTIC_CODES.SANDBOX_MODE_UNUSED
      );
    for (const sandbox of [false, null, undefined]) {
      const [diagnostic] = unused({
        prompt: "test",
        sandbox,
        sandboxMode: "read-only",
      });
      assert.strictEqual(
        diagnostic?.severity,
        COMPATIBILITY_DIAGNOSTIC_SEVERITIES.INFO,
        String(sandbox)
      );
      assert.strictEqual(diagnostic?.propertyPointer, "/steps/0/sandboxMode");
    }
    assert.deepStrictEqual(
      unused({ prompt: "test", sandbox: true, sandboxMode: "read-only" }),
      []
    );
    // The inherited default mode is never authored, so it is never flagged.
    assert.deepStrictEqual(unused({ prompt: "test" }), []);
  });
  test("points a sandbox diagnostic at the tier that authored it", () => {
    const qwen = HARNESS_IDS.QWEN_CLI;
    const caps = snapshot({
      [qwen]: installed(qwen, true, "unsupported", "verified"),
    });
    const find = (items: ReturnType<typeof analyze>) =>
      items.find(
        (item) =>
          item.code === COMPATIBILITY_DIAGNOSTIC_CODES.SANDBOX_UNSUPPORTED
      );
    assert.strictEqual(
      find(
        analyze(
          { harness: qwen, sandbox: true, steps: [{ prompt: "w" }] },
          caps
        )
      )?.propertyPointer,
      "/sandbox"
    );
    const fromDefaults = (
      analyzeCompatibility({
        workflow: { harness: qwen, steps: [{ prompt: "d" }] },
        executionTargets: enumerateCompatibilityTargets(
          { harness: qwen, steps: [{ prompt: "d" }] },
          (prompt, file) =>
            resolveExecutionProperties(prompt, file, {
              defaults: { ...defaults, sandbox: true },
              hostCanProvidePty: false,
            })
        ),
        capabilities: caps,
      }) as ReturnType<typeof analyze>
    ).find(
      (item) =>
        item.code === COMPATIBILITY_DIAGNOSTIC_CODES.SANDBOX_DEFAULT_SKIPPED
    );
    // A defaults.sandbox: true is skipped with a warning, not refused.
    assert.ok(fromDefaults, "defaults.sandbox: true reports the skip");
    assert.strictEqual(
      fromDefaults.severity,
      COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING
    );
    assert.strictEqual(fromDefaults.propertyPointer, undefined);
    const authored = find(
      analyze({ harness: qwen, steps: [{ prompt: "s", sandbox: true }] }, caps)
    );
    assert.strictEqual(
      authored?.severity,
      COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR
    );
  });
  test("resolves sandbox prompt, workflow, defaults, and absent sources", () => {
    const workflow = {
      harness: HARNESS_IDS.CODEX_CLI,
      steps: [],
    } as PromptFile;
    const prompt = { prompt: "test" } as PromptStep;
    const make = (
      p: boolean | undefined,
      w: boolean | undefined,
      d: boolean | undefined
    ) =>
      resolveExecutionProperties(
        { ...prompt, sandbox: p },
        { ...workflow, sandbox: w },
        { defaults: { ...defaults, sandbox: d }, hostCanProvidePty: false }
      );

    assert.deepStrictEqual(make(true, false, false).sources.sandbox, "prompt");
    assert.deepStrictEqual(
      make(undefined, true, false).sources.sandbox,
      "workflow"
    );
    assert.deepStrictEqual(
      make(undefined, undefined, true).sources.sandbox,
      "defaults"
    );
    const absent = make(undefined, undefined, undefined);
    assert.strictEqual(absent.properties.sandbox, undefined);
    assert.strictEqual(absent.sources.sandbox, "defaults");
  });
  test("points merged workflow and step hook diagnostics at their authored fields", () => {
    const workflow: PromptFile = {
      hooks: [
        { event: "error", command: "workflow A" },
        { event: "sessionStart", command: "workflow B" },
      ],
      steps: [
        {
          prompt: "Target",
          hooks: [{ event: "sessionStart", command: "step B prime" }],
        },
      ],
    };
    const diagnostics = analyze(
      workflow,
      snapshot({
        [HARNESS_IDS.CODEX_CLI]: installed(
          HARNESS_IDS.CODEX_CLI,
          true,
          "partial",
          "verified"
        ),
      })
    );

    assert.deepStrictEqual(
      diagnostics
        .filter((diagnostic) =>
          ["error", "sessionStart"].includes(diagnostic.capability)
        )
        .map(({ capability, sourceTier, propertyPointer }) => ({
          capability,
          sourceTier,
          propertyPointer,
        })),
      [
        {
          capability: "error",
          sourceTier: "workflow",
          propertyPointer: "/hooks/0/event",
        },
        {
          capability: "sessionStart",
          sourceTier: "prompt",
          propertyPointer: "/steps/0/hooks/0/event",
        },
      ]
    );
  });

  test("resolves mixed harness consumers independently", () => {
    const diagnostics = analyze(
      mixedWorkflow(),
      snapshot({
        [HARNESS_IDS.CLAUDE_CLI]: installed(
          HARNESS_IDS.CLAUDE_CLI,
          true,
          "exact",
          "verified"
        ),
        [HARNESS_IDS.CODEX_CLI]: {
          ...installed(HARNESS_IDS.CODEX_CLI, true, "exact", "verified"),
          effective: {
            permissions: {
              mode: {
                fidelity: "exact",
                mechanism: "native",
                verification: "verified",
              },

              autoMode: {
                fidelity: "exact",
                mechanism: "native",
                verification: "verified",
              },
              allowedTools: {
                fidelity: "unsupported",
                mechanism: "none",
                verification: "verified",
              },
              deniedTools: {
                fidelity: "unsupported",
                mechanism: "none",
                verification: "verified",
              },
            },
          },
        },
      })
    );

    assert.deepStrictEqual(
      diagnostics.map(({ code, consumer, harnessId, sourceTier }) => ({
        code,
        consumer,
        harnessId,
        sourceTier,
      })),
      [
        {
          code: "compatibility.permissions.allowedTools.notEnforced",
          consumer: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
          harnessId: HARNESS_IDS.CODEX_CLI,
          sourceTier: "workflow",
        },
        {
          code: "compatibility.permissions.deniedTools.notEnforced",
          consumer: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
          harnessId: HARNESS_IDS.CODEX_CLI,
          sourceTier: "workflow",
        },
      ]
    );
    assert.ok(
      diagnostics.every(
        (diagnostic) =>
          diagnostic.severity === COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING
      )
    );
    assert.ok(
      diagnostics.every((diagnostic) =>
        diagnostic.message.includes("NOT ENFORCED")
      )
    );
  });

  test("does not warn for an unused workflow harness default", () => {
    const workflow = mixedWorkflow({
      steps: [{ prompt: "Claude target", harness: HARNESS_IDS.CLAUDE_CLI }],
    });
    const diagnostics = analyze(
      workflow,
      snapshot({
        [HARNESS_IDS.CODEX_CLI]: installed(
          HARNESS_IDS.CODEX_CLI,
          true,
          "unsupported",
          "verified"
        ),
      })
    );
    assert.deepStrictEqual(diagnostics, []);
  });

  test("enumerates authored image references for compatibility consumers", () => {
    const workflow: PromptFile = {
      steps: [
        { prompt: "Review @diagram.png and @notes.txt" },
        { prompt: "Ignore this:\n```\n@code.png\n```" },
      ],
      finalStep: { prompt: "Review @final.webp" },
    };
    const targets = enumerateCompatibilityTargets(workflow, (prompt, file) =>
      resolveExecutionProperties(prompt, file, {
        defaults,
        hostCanProvidePty: false,
      })
    );

    assert.deepStrictEqual(
      targets.map((target) => target.imageFileRefs),
      [["diagram.png"], undefined, ["final.webp"]]
    );
  });

  test("analyzes only resolved image attachments, including final-step consumers", () => {
    const workflow: PromptFile = {
      steps: [
        { prompt: "Review @shot.png", harness: HARNESS_IDS.CODEX_CLI },
        {
          prompt: "Ignore @disabled.png",
          harness: HARNESS_IDS.CODEX_CLI,
          enabled: false,
        },
        { type: "script", script: "echo @script.png" },
      ],
      finalStep: {
        prompt: "Review @final.webp",
        harness: HARNESS_IDS.CODEX_CLI,
      },
    };
    const base = snapshot();
    const capabilities = {
      ...base,
      harnesses: {
        ...base.harnesses,
        [HARNESS_IDS.CODEX_CLI]: withImageCapability(
          base.harnesses[HARNESS_IDS.CODEX_CLI],
          "unsupported"
        ),
      },
    };
    const targets = enumerateCompatibilityTargets(workflow, (prompt, file) =>
      resolveExecutionProperties(prompt, file, {
        defaults,
        hostCanProvidePty: false,
      })
    ).map((target) => ({
      ...target,
      imageFileRefs:
        target.consumer.kind === FINAL_STEP_PHASES.QUEUE
          ? target.consumer.stepIndex === 0
            ? ["shot.png"]
            : []
          : ["final.webp"],
    }));

    const diagnostics = analyzeCompatibility({
      workflow,
      executionTargets: targets,
      capabilities,
    });
    assert.deepStrictEqual(
      diagnostics.map((diagnostic) => ({
        code: diagnostic.code,
        consumer: diagnostic.consumer,
        capability: diagnostic.capability,
        propertyPointer: diagnostic.propertyPointer,
      })),
      [
        {
          code: COMPATIBILITY_DIAGNOSTIC_CODES.IMAGE_INPUT_UNSUPPORTED,
          consumer: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          capability: PROMPT_INPUT_CAPABILITY_KEYS.IMAGES,
          propertyPointer: "/steps/0/prompt",
        },
        {
          code: COMPATIBILITY_DIAGNOSTIC_CODES.IMAGE_INPUT_UNSUPPORTED,
          consumer: { kind: FINAL_STEP_PHASES.FINAL_STEP },
          capability: PROMPT_INPUT_CAPABILITY_KEYS.IMAGES,
          propertyPointer: "/finalStep/prompt",
        },
      ]
    );
  });

  test("applies image capability fidelity overrides for the resolved execution mode", () => {
    const opencode = installed(
      HARNESS_IDS.OPENCODE_CLI,
      true,
      "exact",
      "verified"
    );
    opencode.descriptor.promptInputs!.images.modeOverrides = {
      interactive: { fidelity: "partial", mechanism: "native" },
    };
    const workflow: PromptFile = {
      steps: [
        {
          prompt: "Describe @interactive.png",
          harness: HARNESS_IDS.OPENCODE_CLI,
          executionMode: "interactive",
        },
        {
          prompt: "Describe @headless.png",
          harness: HARNESS_IDS.OPENCODE_CLI,
          executionMode: "headless",
        },
      ],
    };
    const executionTargets = enumerateCompatibilityTargets(
      workflow,
      (prompt, file) =>
        resolveExecutionProperties(prompt, file, {
          defaults,
          hostCanProvidePty: true,
        })
    );
    const diagnostics = analyzeCompatibility({
      workflow,
      executionTargets,
      capabilities: snapshot({ [HARNESS_IDS.OPENCODE_CLI]: opencode }),
    });

    assert.strictEqual(diagnostics.length, 1);
    assert.strictEqual(
      diagnostics[0].code,
      COMPATIBILITY_DIAGNOSTIC_CODES.IMAGE_INPUT_PARTIAL
    );
    assert.strictEqual(diagnostics[0].consumer?.kind, FINAL_STEP_PHASES.QUEUE);
    assert.strictEqual(diagnostics[0].consumer?.stepIndex, 0);
    assert.strictEqual(diagnostics[0].state.fidelity, "partial");
  });

  test("emits a blocking unavailable error only for an actual consumer", () => {
    const unavailableCodex = installed(
      HARNESS_IDS.CODEX_CLI,
      false,
      "exact",
      "verified"
    );
    const claudeOnly = analyze(
      mixedWorkflow({
        steps: [{ prompt: "Claude target", harness: HARNESS_IDS.CLAUDE_CLI }],
      }),
      snapshot({ [HARNESS_IDS.CODEX_CLI]: unavailableCodex })
    );
    assert.deepStrictEqual(claudeOnly, []);

    const mixed = analyze(
      mixedWorkflow(),
      snapshot({ [HARNESS_IDS.CODEX_CLI]: unavailableCodex })
    );
    assert.strictEqual(
      mixed.filter(
        (diagnostic) => diagnostic.code === "compatibility.harness.unavailable"
      ).length,
      1
    );
    assert.strictEqual(mixed[0].severity, "error");
  });

  test("warns, without blocking, when a consumer's CLI is below the minimum version", () => {
    const versionAssessment = (status: HarnessVersionStatus) => ({
      status,
      installedVersion: "0.100.0",
      minimumVersion: "0.146.0",
      testedWithVersion: "0.162.1",
      updateCommand: "codex update",
    });
    const workflow = mixedWorkflow({
      toolPermissions: undefined,
      steps: [{ prompt: "Codex target" }],
    });
    const belowMinimum = analyze(
      workflow,
      snapshot({
        [HARNESS_IDS.CODEX_CLI]: {
          ...installed(HARNESS_IDS.CODEX_CLI, true, "exact", "verified"),
          versionAssessment: versionAssessment(
            HARNESS_VERSION_STATUSES.BELOW_MINIMUM
          ),
        },
      })
    );
    assert.deepStrictEqual(
      belowMinimum.map(({ code, severity, message }) => ({
        code,
        severity,
        message,
      })),
      [
        {
          code: COMPATIBILITY_DIAGNOSTIC_CODES.HARNESS_BELOW_MINIMUM,
          severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING,
          message:
            "Codex 0.100.0 is older than the minimum supported version 0.146.0 and may not work correctly. Update with: codex update",
        },
      ]
    );

    const supported = analyze(
      workflow,
      snapshot({
        [HARNESS_IDS.CODEX_CLI]: {
          ...installed(HARNESS_IDS.CODEX_CLI, true, "exact", "verified"),
          versionAssessment: versionAssessment(
            HARNESS_VERSION_STATUSES.SUPPORTED
          ),
        },
      })
    );
    assert.deepStrictEqual(supported, []);
  });

  test("keeps unmodeled domains silent and evaluates only non-empty lists", () => {
    const workflow = mixedWorkflow({
      toolPermissions: {
        mode: "custom",
        allowedTools: [],
        deniedTools: ["shell(rm:*)"],
      },
      steps: [{ prompt: "Codex target" }],
    });
    const diagnostics = analyze(
      workflow,
      snapshot({
        [HARNESS_IDS.CODEX_CLI]: {
          ...installed(HARNESS_IDS.CODEX_CLI, true, "exact", "verified"),
          effective: {
            permissions: {
              mode: {
                fidelity: "exact",
                mechanism: "native",
                verification: "verified",
              },

              autoMode: {
                fidelity: "exact",
                mechanism: "native",
                verification: "verified",
              },
              allowedTools: {
                fidelity: "unsupported",
                mechanism: "none",
                verification: "verified",
              },
              deniedTools: {
                fidelity: "unsupported",
                mechanism: "none",
                verification: "verified",
              },
            },
          },
        },
      })
    );
    assert.deepStrictEqual(
      diagnostics.map((diagnostic) => diagnostic.capability),
      ["deniedTools"]
    );
    assert.ok(
      !diagnostics.some((diagnostic) => diagnostic.capability === "hooks")
    );
  });

  test("does not analyze capability domains outside the snapshot rollout", () => {
    const workflow = mixedWorkflow({
      steps: [
        {
          prompt: "Review @diagram.png",
          hooks: [{ event: "error", command: "node hook.js" }],
          mcpServers: [{ id: "server", deniedTools: ["blocked"] }],
        },
      ],
    });
    const capabilities = snapshot({
      [HARNESS_IDS.CODEX_CLI]: installed(
        HARNESS_IDS.CODEX_CLI,
        true,
        "unsupported",
        "verified"
      ),
    });
    capabilities.enabledDomains = [CAPABILITY_DOMAINS.PERMISSIONS];

    const diagnostics = analyze(workflow, capabilities);

    assert.ok(
      diagnostics.every(
        (diagnostic) =>
          diagnostic.capability === "mode" ||
          diagnostic.capability === "allowedTools" ||
          diagnostic.capability === "deniedTools"
      )
    );
  });

  test("analyzes unsupported MCP denials in the MCP domain", () => {
    const toolPermissions = {
      mode: "custom" as const,
      allowedTools: [],
      deniedTools: [],
    };
    const workflow = mixedWorkflow({
      harness: HARNESS_IDS.ANTIGRAVITY_CLI,
      toolPermissions,
      mcpServers: [{ id: "ctrlyoke", deniedTools: ["append_queue"] }],
      steps: [{ prompt: "Antigravity target" }],
    });
    const merged = mergeServerDeniedTools(toolPermissions, workflow.mcpServers);
    assert.deepStrictEqual(merged?.deniedTools, [
      "mcp__ctrlyoke__append_queue",
    ]);

    const diagnostics = analyze(
      workflow,
      snapshot({
        [HARNESS_IDS.ANTIGRAVITY_CLI]: installed(
          HARNESS_IDS.ANTIGRAVITY_CLI,
          true,
          "unsupported",
          "verified"
        ),
      })
    );
    assert.deepStrictEqual(
      diagnostics
        .filter(
          (diagnostic) =>
            diagnostic.capability ===
            MCP_CAPABILITY_KEYS.PER_SERVER_TOOL_FILTERING
        )
        .map(({ code, capability, sourceTier, propertyPointer }) => ({
          code,
          capability,
          sourceTier,
          propertyPointer,
        })),
      [
        {
          code: "compatibility.mcp.perServerToolFiltering.unsupported",
          capability: "perServerToolFiltering",
          sourceTier: "workflow",
          propertyPointer: "/mcpServers/0/deniedTools",
        },
      ]
    );
    assert.strictEqual(
      diagnostics.some((diagnostic) => diagnostic.capability === "deniedTools"),
      false
    );
  });

  test("points prompt-authored MCP denials at the prompt mcpServers entry", () => {
    const workflow = mixedWorkflow({
      harness: HARNESS_IDS.ANTIGRAVITY_CLI,
      toolPermissions: {
        mode: "custom",
        allowedTools: [],
        deniedTools: [],
      },
      steps: [
        {
          prompt: "Antigravity target",
          mcpServers: [{ id: "ctrlyoke", deniedTools: ["append_queue"] }],
        },
      ],
    });
    const diagnostics = analyze(
      workflow,
      snapshot({
        [HARNESS_IDS.ANTIGRAVITY_CLI]: installed(
          HARNESS_IDS.ANTIGRAVITY_CLI,
          true,
          "unsupported",
          "verified"
        ),
      })
    );
    const denial = diagnostics.find(
      (diagnostic) =>
        diagnostic.capability === MCP_CAPABILITY_KEYS.PER_SERVER_TOOL_FILTERING
    );
    assert.ok(denial);
    assert.strictEqual(denial.sourceTier, "prompt");
    assert.strictEqual(
      denial.propertyPointer,
      "/steps/0/mcpServers/0/deniedTools"
    );
  });

  test("diagnoses every server filter with its authored pointer", () => {
    const workflow = mixedWorkflow({
      harness: HARNESS_IDS.ANTIGRAVITY_CLI,
      toolPermissions: undefined,
      mcpServers: [
        { id: "first", deniedTools: ["one"] },
        { id: "second", deniedTools: ["two"] },
      ],
      steps: [{ prompt: "Antigravity target" }],
    });
    const diagnostics = analyze(
      workflow,
      snapshot({
        [HARNESS_IDS.ANTIGRAVITY_CLI]: installed(
          HARNESS_IDS.ANTIGRAVITY_CLI,
          true,
          "unsupported",
          "verified"
        ),
      })
    ).filter(
      (diagnostic) =>
        diagnostic.capability === MCP_CAPABILITY_KEYS.PER_SERVER_TOOL_FILTERING
    );

    assert.deepStrictEqual(
      diagnostics.map((diagnostic) => ({
        sourceTier: diagnostic.sourceTier,
        propertyPointer: diagnostic.propertyPointer,
      })),
      [
        {
          sourceTier: "workflow",
          propertyPointer: "/mcpServers/0/deniedTools",
        },
        {
          sourceTier: "workflow",
          propertyPointer: "/mcpServers/1/deniedTools",
        },
      ]
    );
  });

  test("does not turn Codex native server denials into a general permission warning", () => {
    const codex = installed(
      HARNESS_IDS.CODEX_CLI,
      true,
      "unsupported",
      "verified"
    );
    const exactMcp = codex.descriptor.mcp!.perServerToolFiltering;
    codex.descriptor.mcp = { perServerToolFiltering: exactMcp };
    codex.effective.mcp = {
      perServerToolFiltering: {
        fidelity: "exact",
        mechanism: "native",
        verification: "verified",
      },
    };
    const diagnostics = analyze(
      mixedWorkflow({
        harness: HARNESS_IDS.CODEX_CLI,
        mcpServers: [{ id: "codex", deniedTools: ["server_tool"] }],
        steps: [{ prompt: "Codex target" }],
      }),
      snapshot({ [HARNESS_IDS.CODEX_CLI]: codex })
    );

    assert.strictEqual(
      diagnostics.some(
        (diagnostic) =>
          diagnostic.capability ===
          MCP_CAPABILITY_KEYS.PER_SERVER_TOOL_FILTERING
      ),
      false
    );
    assert.deepStrictEqual(
      diagnostics.map((diagnostic) => diagnostic.capability),
      ["mode", "allowedTools", "deniedTools"]
    );
  });

  test("is silent when no server filter is authored", () => {
    const diagnostics = analyze(
      mixedWorkflow({
        harness: HARNESS_IDS.ANTIGRAVITY_CLI,
        toolPermissions: undefined,
        mcpServers: [{ id: "server" }],
        steps: [{ prompt: "Antigravity target" }],
      }),
      snapshot({
        [HARNESS_IDS.ANTIGRAVITY_CLI]: installed(
          HARNESS_IDS.ANTIGRAVITY_CLI,
          true,
          "unsupported",
          "verified"
        ),
      })
    );
    assert.deepStrictEqual(diagnostics, []);
  });

  test("warns that Antigravity allowAll is only partially translated", () => {
    const workflow = mixedWorkflow({
      harness: HARNESS_IDS.ANTIGRAVITY_CLI,
      toolPermissions: {
        mode: "allowAll",
        allowedTools: [],
        deniedTools: [],
      },
      steps: [{ prompt: "Antigravity target" }],
    });
    const diagnostics = analyze(
      workflow,
      snapshot({
        [HARNESS_IDS.ANTIGRAVITY_CLI]: installed(
          HARNESS_IDS.ANTIGRAVITY_CLI,
          true,
          "partial",
          "verified"
        ),
      })
    );

    assert.deepStrictEqual(
      diagnostics.map(({ code, capability, harnessId }) => ({
        code,
        capability,
        harnessId,
      })),
      [
        {
          code: COMPATIBILITY_DIAGNOSTIC_CODES.PERMISSION_MODE_PARTIAL,
          capability: "mode",
          harnessId: HARNESS_IDS.ANTIGRAVITY_CLI,
        },
      ]
    );
  });

  test("keeps the allowAll deny-list warning visible on Antigravity", () => {
    const workflow = mixedWorkflow({
      harness: HARNESS_IDS.ANTIGRAVITY_CLI,
      toolPermissions: {
        mode: "allowAll",
        allowedTools: [],
        deniedTools: ["shell(rm:*)"],
      },
      steps: [{ prompt: "Antigravity target" }],
    });
    const antigravity = installed(
      HARNESS_IDS.ANTIGRAVITY_CLI,
      true,
      "partial",
      "verified"
    );
    antigravity.effective!.permissions!.deniedTools = {
      fidelity: "unsupported",
      mechanism: "none",
      verification: "verified",
    };
    const diagnostics = analyze(
      workflow,
      snapshot({ [HARNESS_IDS.ANTIGRAVITY_CLI]: antigravity })
    );

    assert.deepStrictEqual(
      diagnostics.map(({ code, capability }) => ({ code, capability })),
      [
        {
          code: COMPATIBILITY_DIAGNOSTIC_CODES.PERMISSION_MODE_PARTIAL,
          capability: "mode",
        },
        {
          code: COMPATIBILITY_DIAGNOSTIC_CODES.DENIED_TOOLS_NOT_ENFORCED,
          capability: "deniedTools",
        },
      ]
    );
  });

  test("reports an unenforced shipped-default deny list as info, not a warning", () => {
    const deniedToolSeverity = (deniedTools: string[]) => {
      const antigravity = installed(
        HARNESS_IDS.ANTIGRAVITY_CLI,
        true,
        "partial",
        "verified"
      );
      antigravity.effective!.permissions!.deniedTools = {
        fidelity: "unsupported",
        mechanism: "none",
        verification: "verified",
      };
      return analyze(
        mixedWorkflow({
          harness: HARNESS_IDS.ANTIGRAVITY_CLI,
          toolPermissions: { mode: "allowAll", allowedTools: [], deniedTools },
          steps: [{ prompt: "Antigravity target" }],
        }),
        snapshot({ [HARNESS_IDS.ANTIGRAVITY_CLI]: antigravity })
      ).find(({ capability }) => capability === "deniedTools")?.severity;
    };
    const shipped =
      CTRLYOKE_SETTINGS_DEFAULTS.defaults.toolPermissions!.deniedTools;

    assert.strictEqual(
      deniedToolSeverity([...shipped]),
      COMPATIBILITY_DIAGNOSTIC_SEVERITIES.INFO
    );
    assert.strictEqual(
      deniedToolSeverity(shipped.slice(1)),
      COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING
    );
  });

  test("ignores a leftover allow list in allowAll mode, which never applies it", () => {
    const claude = installed(
      HARNESS_IDS.CLAUDE_CLI,
      true,
      "partial",
      "verified"
    );
    claude.descriptor.permissions!.allowedTools = {
      ...claude.descriptor.permissions!.allowedTools,
      caveatCode: "permissions.claudePreapprovedSettings",
    };
    const diagnostics = analyze(
      mixedWorkflow({
        harness: HARNESS_IDS.CLAUDE_CLI,
        toolPermissions: {
          mode: "allowAll",
          allowedTools: ["shell(git:*)"],
          deniedTools: ["shell(rm:*)"],
        },
        steps: [{ prompt: "Claude target" }],
      }),
      snapshot({ [HARNESS_IDS.CLAUDE_CLI]: claude })
    );

    assert.ok(
      !diagnostics.some(
        (diagnostic) => diagnostic.capability === "allowedTools"
      )
    );
    assert.ok(
      diagnostics.some((diagnostic) => diagnostic.capability === "deniedTools")
    );
  });

  test("suppresses every diagnostic when mode is dangerouslyAllowAll, even with stale leftover lists", () => {
    const workflow = mixedWorkflow({
      toolPermissions: {
        mode: "dangerouslyAllowAll",
        allowedTools: ["shell(git:*)"],
        deniedTools: ["shell(rm:*)"],
      },
      mcpServers: [{ id: "ctrlyoke", deniedTools: ["append_queue"] }],
      steps: [{ prompt: "Codex target" }],
    });
    const diagnostics = analyze(
      workflow,
      snapshot({
        [HARNESS_IDS.CODEX_CLI]: {
          ...installed(HARNESS_IDS.CODEX_CLI, true, "exact", "verified"),
          effective: {
            permissions: {
              mode: {
                fidelity: "exact",
                mechanism: "native",
                verification: "unknown",
              },

              autoMode: {
                fidelity: "exact",
                mechanism: "native",
                verification: "unknown",
              },
              allowedTools: {
                fidelity: "unsupported",
                mechanism: "none",
                verification: "verified",
              },
              deniedTools: {
                fidelity: "unsupported",
                mechanism: "none",
                verification: "verified",
              },
            },
          },
        },
      })
    );
    assert.deepStrictEqual(diagnostics, []);
  });

  test("suppresses every diagnostic when mode is none", () => {
    const workflow = mixedWorkflow({
      toolPermissions: {
        mode: "none",
        allowedTools: ["shell(git:*)"],
        deniedTools: ["shell(rm:*)"],
      },
      steps: [{ prompt: "Codex target" }],
    });
    const diagnostics = analyze(
      workflow,
      snapshot({
        [HARNESS_IDS.CODEX_CLI]: installed(
          HARNESS_IDS.CODEX_CLI,
          true,
          "unsupported",
          "verified"
        ),
      })
    );
    assert.deepStrictEqual(diagnostics, []);
    assert.strictEqual(
      mergeServerDeniedTools(null, [
        { id: "ctrlyoke", deniedTools: ["append_queue"] },
      ]),
      null
    );
  });

  test("folds the caveat reason into a permanently unsupported capability's message and omits 'unverified'", () => {
    // A permanently unsupported capability (Codex's granular tool lists) is an
    // architectural fact, not a claim that erodes when the installed CLI
    // version falls outside the verified range. Even with `verification:
    // "unknown"`, the message must explain *why* it's unsupported rather than
    // implying ctrlyoke merely hasn't checked.
    const workflow = mixedWorkflow({
      steps: [{ prompt: "Codex target" }],
    });
    const diagnostics = analyze(
      workflow,
      snapshot({
        [HARNESS_IDS.CODEX_CLI]: {
          available: true,
          version: "999.0.0",
          descriptor: {
            harnessId: HARNESS_IDS.CODEX_CLI,
            permissions: CODEX_PERMISSION_CAPABILITIES,
          },
          effective: {
            permissions: {
              mode: {
                fidelity: "exact",
                mechanism: "native",
                verification: "verified",
              },

              autoMode: {
                fidelity: "exact",
                mechanism: "native",
                verification: "verified",
              },
              allowedTools: {
                fidelity: "unsupported",
                mechanism: "none",
                verification: "unknown",
              },
              deniedTools: {
                fidelity: "unsupported",
                mechanism: "none",
                verification: "unknown",
              },
            },
          },
        },
      })
    );

    assert.ok(
      !diagnostics.some((diagnostic) =>
        diagnostic.code.endsWith(".unverified")
      ),
      "an unsupported capability must not also be flagged unverified"
    );

    const allowedToolsDiagnostics = diagnostics.filter(
      (diagnostic) => diagnostic.capability === "allowedTools"
    );
    assert.strictEqual(allowedToolsDiagnostics.length, 1);
    assert.strictEqual(
      allowedToolsDiagnostics[0].code,
      "compatibility.permissions.allowedTools.notEnforced"
    );
    const caveat = getCompatibilityCaveatMessage(
      CODEX_PERMISSION_CAPABILITIES.allowedTools.caveatCode
    );
    assert.ok(caveat);
    assert.ok(allowedToolsDiagnostics[0].message.includes(caveat!));
  });

  test("reports partial and unverified facts as warnings", () => {
    const workflow = mixedWorkflow({
      steps: [{ prompt: "Target", harness: HARNESS_IDS.CLAUDE_CLI }],
    });
    const diagnostics = analyze(
      workflow,
      snapshot({
        [HARNESS_IDS.CLAUDE_CLI]: installed(
          HARNESS_IDS.CLAUDE_CLI,
          true,
          "partial",
          "unknown"
        ),
      })
    );
    assert.ok(
      diagnostics.some((diagnostic) => diagnostic.code.endsWith("partial"))
    );
    assert.ok(
      diagnostics.some((diagnostic) => diagnostic.code.endsWith("unverified"))
    );
    assert.ok(
      diagnostics.every(
        (diagnostic) =>
          diagnostic.severity === COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING
      )
    );
  });

  test("reports advisory partial Claude tool lists as enforced information", () => {
    const claude = installed(
      HARNESS_IDS.CLAUDE_CLI,
      true,
      "partial",
      "verified"
    );
    claude.descriptor.permissions!.allowedTools = {
      ...claude.descriptor.permissions!.allowedTools,
      caveatCode: "permissions.claudePreapprovedSettings",
    };
    const diagnostics = analyze(
      mixedWorkflow({
        steps: [{ prompt: "Claude target", harness: HARNESS_IDS.CLAUDE_CLI }],
      }),
      snapshot({ [HARNESS_IDS.CLAUDE_CLI]: claude })
    );
    const allowedTools = diagnostics.find(
      (diagnostic) => diagnostic.capability === "allowedTools"
    );

    assert.ok(allowedTools);
    assert.strictEqual(
      allowedTools.code,
      COMPATIBILITY_DIAGNOSTIC_CODES.ALLOWED_TOOLS_ENFORCED_WITH_CAVEAT
    );
    assert.strictEqual(
      allowedTools.severity,
      COMPATIBILITY_DIAGNOSTIC_SEVERITIES.INFO
    );
    assert.match(
      allowedTools.message,
      /Allowed Tools are enforced by the Claude Code harness/
    );
    assert.match(
      allowedTools.message,
      /Claude's own settings allow rules can add to this list/
    );
    assert.ok(!allowedTools.message.includes("partially translated"));
    assert.strictEqual(allowedTools.remediation, undefined);

    const codex = installed(HARNESS_IDS.CODEX_CLI, true, "partial", "verified");
    codex.descriptor.permissions!.allowedTools = {
      ...codex.descriptor.permissions!.allowedTools,
      caveatCode: "permissions.mcpToolDenialsOnly",
    };
    const nonAdvisoryDiagnostics = analyze(
      mixedWorkflow({
        steps: [{ prompt: "Codex target", harness: HARNESS_IDS.CODEX_CLI }],
      }),
      snapshot({ [HARNESS_IDS.CODEX_CLI]: codex })
    );
    assert.strictEqual(
      nonAdvisoryDiagnostics.find(
        (diagnostic) => diagnostic.capability === "allowedTools"
      )?.severity,
      COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING
    );
  });

  test("warns only for configured hook events and preserves source pointers", () => {
    const workflow = mixedWorkflow({
      steps: [
        {
          prompt: "Target",
          harness: HARNESS_IDS.CODEX_CLI,
          hooks: [{ event: HOOK_EVENT_NAMES.ERROR, command: "node ./hook.js" }],
        },
      ],
    });
    const codex = installed(HARNESS_IDS.CODEX_CLI, true, "exact", "verified");
    codex.descriptor.hooks!.error = {
      ...codex.descriptor.hooks!.error,
      fidelity: "unsupported",
      mechanism: "none",
    };
    codex.effective!.hooks!.error = {
      fidelity: "unsupported",
      mechanism: "none",
      verification: "verified",
    };
    const diagnostics = analyze(
      workflow,
      snapshot({ [HARNESS_IDS.CODEX_CLI]: codex })
    );

    assert.deepStrictEqual(
      diagnostics
        .filter(
          (diagnostic) => diagnostic.capability === HOOK_EVENT_NAMES.ERROR
        )
        .map(({ code, sourceTier, propertyPointer, consumer }) => ({
          code,
          sourceTier,
          propertyPointer,
          consumer,
        })),
      [
        {
          code: COMPATIBILITY_DIAGNOSTIC_CODES.HOOK_EVENT_UNSUPPORTED,
          sourceTier: "prompt",
          propertyPointer: "/steps/0/hooks/0/event",
          consumer: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        },
      ]
    );
    assert.ok(
      diagnostics
        .find((diagnostic) => diagnostic.capability === HOOK_EVENT_NAMES.ERROR)
        ?.message.toLowerCase()
        .includes("error")
    );
    assert.ok(diagnostics[0].remediation);

    const unused = analyze(
      mixedWorkflow({
        steps: [{ prompt: "Target", harness: HARNESS_IDS.CODEX_CLI }],
      }),
      snapshot({ [HARNESS_IDS.CODEX_CLI]: codex })
    );
    assert.ok(
      !unused.some(
        (diagnostic) => diagnostic.capability === HOOK_EVENT_NAMES.ERROR
      )
    );
  });

  test("warns that notification hooks are unsupported on Codex, Antigravity, and OpenCode", () => {
    for (const harnessId of [
      HARNESS_IDS.CODEX_CLI,
      HARNESS_IDS.ANTIGRAVITY_CLI,
      HARNESS_IDS.OPENCODE_CLI,
    ]) {
      const workflow = mixedWorkflow({
        steps: [
          {
            prompt: "Target",
            harness: harnessId,
            hooks: [{ event: "notification", command: "node notify.js" }],
          },
        ],
      });
      const target = installed(harnessId, true, "exact", "verified");
      target.descriptor.hooks!.notification = {
        ...target.descriptor.hooks!.notification,
        fidelity: "unsupported",
        mechanism: "none",
      };
      target.effective!.hooks!.notification = {
        fidelity: "unsupported",
        mechanism: "none",
        verification: "verified",
      };
      const diagnostics = analyze(workflow, snapshot({ [harnessId]: target }));
      assert.ok(
        diagnostics.some(
          (diagnostic) =>
            diagnostic.capability === HOOK_EVENT_NAMES.NOTIFICATION &&
            diagnostic.code ===
              COMPATIBILITY_DIAGNOSTIC_CODES.HOOK_EVENT_UNSUPPORTED
        ),
        harnessId
      );
    }
  });
});

suite("CompatibilityAnalyzer reasoning effort", () => {
  const CODES = COMPATIBILITY_DIAGNOSTIC_CODES;
  const SEVERITIES = COMPATIBILITY_DIAGNOSTIC_SEVERITIES;
  const MODEL_FOR: Partial<Record<HarnessId, string>> = {
    [HARNESS_IDS.OPENCODE_CLI]: "opencode/gpt-6-luna",
  };

  /** Effort diagnostics for a one-step workflow; `defaultEffort` is every harness's `defaults.reasoningEfforts` entry. */
  function effortDiagnostics(
    workflow: PromptFile,
    defaultEffort?: string | null,
    modelReasoningEfforts?: ModelReasoningEffortLookup
  ) {
    const targets = enumerateCompatibilityTargets(workflow, (prompt, file) =>
      resolveExecutionProperties(prompt, file, {
        defaults: {
          ...defaults,
          reasoningEffortByHarness:
            defaultEffort === undefined
              ? undefined
              : Object.fromEntries(
                  Object.values(HARNESS_IDS).map((id) => [id, defaultEffort])
                ),
        },
        hostCanProvidePty: false,
      })
    );
    return analyzeCompatibility({
      workflow,
      executionTargets: targets,
      capabilities: snapshot(),
      modelReasoningEfforts,
    }).filter((item) => item.capability === "effort");
  }

  const stepWith = (
    harness: HarnessId,
    step: Partial<PromptStep> = {},
    workflow: Partial<PromptFile> = {}
  ): PromptFile => ({
    harness,
    ...(MODEL_FOR[harness] ? { model: MODEL_FOR[harness] } : {}),
    ...workflow,
    steps: [{ prompt: "s", ...step } as PromptStep],
  });

  test("reports nothing without an effort, or with None", () => {
    for (const harnessId of Object.values(HARNESS_IDS)) {
      assert.deepStrictEqual(effortDiagnostics(stepWith(harnessId)), []);
      assert.deepStrictEqual(
        effortDiagnostics(stepWith(harnessId, { reasoningEffort: null })),
        []
      );
    }
  });

  test("accepts a level every harness lists", () => {
    for (const harnessId of Object.values(HARNESS_IDS)) {
      assert.deepStrictEqual(
        effortDiagnostics(stepWith(harnessId, { reasoningEffort: "high" })),
        [],
        harnessId
      );
    }
  });

  test("fails the step on Antigravity and OpenCode for a level written in the step", () => {
    for (const harnessId of [
      HARNESS_IDS.ANTIGRAVITY_CLI,
      HARNESS_IDS.OPENCODE_CLI,
    ]) {
      // `minimal` is Copilot's; `bogus` is nobody's. Antigravity lists neither.
      const [diagnostic] = effortDiagnostics(
        stepWith(harnessId, { reasoningEffort: "bogus" })
      );
      assert.strictEqual(
        diagnostic?.code,
        CODES.REASONING_EFFORT_LEVEL_UNSUPPORTED,
        harnessId
      );
      assert.strictEqual(diagnostic.severity, SEVERITIES.ERROR, harnessId);
      assert.strictEqual(
        diagnostic.propertyPointer,
        "/steps/0/reasoningEffort"
      );
      assert.match(diagnostic.message, /"bogus"/);
    }
    const [fromWorkflow] = effortDiagnostics(
      stepWith(HARNESS_IDS.ANTIGRAVITY_CLI, {}, { reasoningEffort: "minimal" })
    );
    assert.strictEqual(fromWorkflow.severity, SEVERITIES.ERROR);
    assert.strictEqual(fromWorkflow.propertyPointer, "/reasoningEffort");
  });

  test("only warns on Claude, Qwen, Codex and Copilot", () => {
    const cases: Array<[HarnessId, string]> = [
      [HARNESS_IDS.CLAUDE_CLI, "minimal"],
      [HARNESS_IDS.QWEN_CLI, "minimal"],
      [HARNESS_IDS.CODEX_CLI, "bogus"],
      [HARNESS_IDS.COPILOT_CLI, "bogus"],
    ];
    for (const [harnessId, level] of cases) {
      const [diagnostic] = effortDiagnostics(
        stepWith(harnessId, { reasoningEffort: level })
      );
      assert.strictEqual(
        diagnostic?.code,
        CODES.REASONING_EFFORT_LEVEL_UNSUPPORTED,
        harnessId
      );
      assert.strictEqual(diagnostic.severity, SEVERITIES.WARNING, harnessId);
    }
  });

  test("uses the model's own reported levels", () => {
    const lookup: ModelReasoningEffortLookup = {
      [HARNESS_IDS.OPENCODE_CLI]: [
        {
          value: "opencode/deepseek-v4-pro",
          reasoningEfforts: ["high", "max"],
        },
      ],
      [HARNESS_IDS.CODEX_CLI]: [
        { value: "gpt-old", reasoningEfforts: ["low", "high"] },
      ],
    };
    const [refused] = effortDiagnostics(
      stepWith(HARNESS_IDS.OPENCODE_CLI, {
        reasoningEffort: "low",
        model: "opencode/deepseek-v4-pro",
      }),
      undefined,
      lookup
    );
    assert.strictEqual(refused?.code, CODES.REASONING_EFFORT_LEVEL_UNSUPPORTED);
    assert.strictEqual(refused.severity, SEVERITIES.ERROR);
    const [warned] = effortDiagnostics(
      stepWith(HARNESS_IDS.CODEX_CLI, {
        reasoningEffort: "ultra",
        model: "gpt-old",
      }),
      undefined,
      lookup
    );
    assert.strictEqual(warned?.code, CODES.REASONING_EFFORT_LEVEL_UNSUPPORTED);
    assert.strictEqual(warned.severity, SEVERITIES.WARNING);
  });

  test("never fails a step over an inherited default", () => {
    for (const harnessId of [
      HARNESS_IDS.ANTIGRAVITY_CLI,
      HARNESS_IDS.OPENCODE_CLI,
      HARNESS_IDS.CLAUDE_CLI,
    ]) {
      const diagnostics = effortDiagnostics(stepWith(harnessId), "bogus");
      assert.deepStrictEqual(
        diagnostics.map((item) => [item.code, item.severity]),
        [[CODES.REASONING_EFFORT_DEFAULT_SKIPPED, SEVERITIES.WARNING]],
        harnessId
      );
      assert.strictEqual(diagnostics[0].propertyPointer, undefined);
    }
    // A default the harness accepts is not reported.
    assert.deepStrictEqual(
      effortDiagnostics(stepWith(HARNESS_IDS.ANTIGRAVITY_CLI), "low"),
      []
    );
  });

  test("warns that OpenCode needs a model, and does not fail", () => {
    const [diagnostic] = effortDiagnostics({
      harness: HARNESS_IDS.OPENCODE_CLI,
      steps: [{ prompt: "s", reasoningEffort: "high", model: "none" }],
    });
    assert.strictEqual(diagnostic?.code, CODES.REASONING_EFFORT_NEEDS_MODEL);
    assert.strictEqual(diagnostic.severity, SEVERITIES.WARNING);
    // Another harness has no such need.
    assert.deepStrictEqual(
      effortDiagnostics({
        harness: HARNESS_IDS.CLAUDE_CLI,
        steps: [{ prompt: "s", reasoningEffort: "high", model: "none" }],
      }),
      []
    );
  });

  test("warns when Additional Args set the harness's own effort flag", () => {
    const conflicts: Array<[HarnessId, string]> = [
      [HARNESS_IDS.CLAUDE_CLI, "--effort high"],
      [HARNESS_IDS.ANTIGRAVITY_CLI, "--effort=low"],
      [HARNESS_IDS.COPILOT_CLI, "--reasoning-effort low"],
      [HARNESS_IDS.CODEX_CLI, '-c model_reasoning_effort="high"'],
    ];
    for (const [harnessId, additionalArgs] of conflicts) {
      const [diagnostic] = effortDiagnostics(
        stepWith(harnessId, { reasoningEffort: "medium", additionalArgs })
      );
      assert.strictEqual(
        diagnostic?.code,
        CODES.REASONING_EFFORT_ADDITIONAL_ARGS_CONFLICT,
        harnessId
      );
      assert.strictEqual(diagnostic.severity, SEVERITIES.WARNING);
    }
    // Unrelated flags, another harness's flag, or no effort set: no conflict.
    for (const [harnessId, additionalArgs, effort] of [
      [HARNESS_IDS.CLAUDE_CLI, "--max-turns 10", "medium"],
      [HARNESS_IDS.COPILOT_CLI, "--effort high", "medium"],
      [HARNESS_IDS.CODEX_CLI, "-c model=gpt-6", "medium"],
      [HARNESS_IDS.CLAUDE_CLI, "--effort high", null],
    ] as Array<[HarnessId, string, string | null]>) {
      assert.deepStrictEqual(
        effortDiagnostics(
          stepWith(harnessId, { reasoningEffort: effort, additionalArgs })
        ),
        [],
        `${harnessId} ${additionalArgs}`
      );
    }
  });

  test("notes an Antigravity model suffix the effort replaces", () => {
    const [diagnostic] = effortDiagnostics(
      stepWith(HARNESS_IDS.ANTIGRAVITY_CLI, {
        model: "gemini-4-neon-high",
        reasoningEffort: "low",
      })
    );
    assert.strictEqual(
      diagnostic?.code,
      CODES.REASONING_EFFORT_MODEL_SUFFIX_OVERRIDDEN
    );
    assert.strictEqual(diagnostic.severity, SEVERITIES.INFO);
    assert.match(diagnostic.message, /gemini-4-neon-high/);
    // The same level or no effort: nothing to note.
    for (const step of [
      { model: "gemini-4-neon-high", reasoningEffort: "high" },
      { model: "gemini-4-neon-high", reasoningEffort: null },
    ]) {
      assert.deepStrictEqual(
        effortDiagnostics(stepWith(HARNESS_IDS.ANTIGRAVITY_CLI, step)),
        []
      );
    }
    // An unsuffixed model has no suffix to replace; it offers no levels at
    // all, so the effort is refused instead (static family fallback).
    assert.deepStrictEqual(
      effortDiagnostics(
        stepWith(HARNESS_IDS.ANTIGRAVITY_CLI, {
          model: "gemini-pro-orchestrator",
          reasoningEffort: "low",
        })
      ).map((d) => d.code),
      [CODES.REASONING_EFFORT_LEVEL_UNSUPPORTED]
    );
  });

  test("a harness without effort support ignores the value with a warning", () => {
    const harnessId = HARNESS_IDS.QWEN_CLI;
    const caps = snapshot({
      [harnessId]: installed(harnessId, true, "unsupported", "verified"),
    });
    const workflow = stepWith(harnessId, { reasoningEffort: "high" });
    const [diagnostic] = analyzeCompatibility({
      workflow,
      executionTargets: enumerateCompatibilityTargets(
        workflow,
        (prompt, file) =>
          resolveExecutionProperties(prompt, file, {
            defaults,
            hostCanProvidePty: false,
          })
      ),
      capabilities: caps,
    }).filter((item) => item.capability === "effort");
    assert.strictEqual(diagnostic?.code, CODES.REASONING_EFFORT_UNSUPPORTED);
    assert.strictEqual(diagnostic.severity, SEVERITIES.WARNING);
  });
});
