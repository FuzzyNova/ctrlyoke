import { suite, test, teardown } from "mocha";
import * as assert from "assert";
import * as fs from "fs/promises";
import { existsSync, readFileSync, readdirSync } from "fs";
import * as os from "os";
import * as path from "path";
import Ajv from "ajv/dist/2020";
import {
  createPromotedRun,
  createRoundTripHarness,
  type RoundTripHarness,
  type RunDefinition,
} from "./helpers/propertyRoundTrip";
import {
  COMPARE_SOURCE_OPTIONS_META,
  EXECUTION_MODE_OPTIONS_META,
  HARNESS_OPTIONS_META,
  HEADLESS_APPROVAL_POLICY_OPTIONS_META,
  HOOK_EVENT_OPTIONS_META,
  PERMISSION_MODE_OPTIONS_META,
  PRIOR_CONTEXT_KEYWORD_OPTIONS_META,
  SCRIPT_OPERATOR_OPTIONS_META,
  SCRIPT_STEP_CONDITION_ACTION_OPTIONS_META,
  toSelectOptions,
} from "../../types/SchemaUiMetadata";
import { SCHEMA_ENUMS } from "../../types/generated/SchemaDescriptions";

/**
 * Schema -> dashboard property round trip.
 *
 * `schemas/workflow-schema.json` is the source of truth for what a workflow can
 * express, but the dashboard is the surface most workflows are authored
 * through. This suite enumerates every user-authorable property in the schema
 * and drives it through the real persistence pipeline (`UPDATE_PROMPT` /
 * `UPDATE_FINAL_PROMPT` / `UPDATE_WORKFLOW_PROPERTY` -> `WorkflowOrchestrator`
 * -> `WorkingFileManager` -> disk) so a schema property that no dashboard
 * gesture can survive fails here instead of silently corrupting a user's file.
 *
 * Two invariants, deliberately independent of which controls the UI happens to
 * render today:
 *
 * 1. **Preservation** — a save that does not mention a property must not delete
 *    it. This is the invariant that matters: a property is safe only if the
 *    *persistence layer* keeps it, not because the editor currently remembers
 *    to enumerate it. `executionMode` is the proof — the prompt editor sends it
 *    and the context-menu enable/disable toggle does not, so "the UI sends it"
 *    is not a safety property.
 * 2. **Acceptance** — a property present in a save payload must land on disk.
 *    A property that fails here cannot be fixed by adding a UI control alone;
 *    the message-contract builder has to learn the key first.
 *
 * The `KNOWN_*` sets below intentionally stay empty. If a future regression
 * breaks one of these invariants, the failing test names the surface/property
 * directly instead of normalizing the loss as an expected gap.
 *
 * See `dev/implemented/WORKFLOW_SCHEMA_UI_PARITY_PLAN.md`.
 */

const SCHEMA_PATH = path.resolve(
  __dirname,
  "../../../schemas/workflow-schema.json"
);

const PROMPT_TEXT = "seeded prompt text";
const SCRIPT_TEXT = "npm run seeded";
const WORKFLOW_TEXT = "workflows/seeded.ctrlyoke.yaml";

type SchemaObject = Record<string, unknown>;

const schema = JSON.parse(readFileSync(SCHEMA_PATH, "utf8")) as SchemaObject;

function definition(name: string): SchemaObject {
  const definitions = schema.$defs as Record<string, SchemaObject>;
  const found = definitions[name];
  assert.ok(found, `schema definition ${name} not found`);
  return found;
}

function propertiesOf(node: SchemaObject): Record<string, SchemaObject> {
  return (node.properties ?? {}) as Record<string, SchemaObject>;
}

/**
 * The shared authored multi-step branch that declares the root `steps`.
 */
function workflowRootBranch(): SchemaObject {
  const branches = definition("authoredMultiStep").allOf as SchemaObject[];
  const found = branches.find((branch) => "steps" in propertiesOf(branch));
  assert.ok(found, "workflow root branch declaring `steps` not found");
  return found;
}

/** The `promptStep` allOf member carrying its own (non-executionProperties) keys. */
function promptStepOwnBranch(): SchemaObject {
  const branches = definition("promptStep").allOf as SchemaObject[];
  const found = branches.find((branch) => "prompt" in propertiesOf(branch));
  assert.ok(found, "promptStep branch declaring `prompt` not found");
  return found;
}

/**
 * Not authorable properties, excluded from the matrix with a reason each.
 * Runtime blocks are written by the engine; content and identity keys travel in
 * the message's own dedicated fields (`text`, `promptName`) rather than in
 * `properties`, and are already covered by `promptPropertyRoundTrip`.
 */
const NOT_AUTHORABLE = new Map<string, string>([
  ["_runtime", "engine-written runtime block"],
  ["_templateMeta", "template-authoring surface, not a workflow property"],
  [
    "use",
    "a script step reference's content (the preset name): it travels in the message's `text` like `script`, its editor block is checked by `CONTENT_CONTROLS`, and the reference form as a whole by the dedicated round-trip test below",
  ],
  [
    "params",
    "a script step reference's preset parameters; only valid beside `use`, so a per-property seed (which carries a `script`) cannot exercise it. Preserved and tested by the reference round-trip test below",
  ],
  [
    "mcpLiteralEnvKeys",
    "MCP-written provenance for literal agent values, like `_runtime`; carried through saves by the reference round-trip test below",
  ],
  ["runtimeMetadata", "engine-written runtime block"],
  [
    "resolvedWorkflow",
    "engine-written snapshot of a file child's definition (run files only); a client never supplies one and a save drops it (the carry rule)",
  ],
  ["startedAt", "engine-written timestamp"],
  ["definitionRevision", "engine-written optimistic-concurrency counter"],
  ["steps", "the step list itself, not a property of a step"],
  [
    "parallelGroups",
    "normalized working-file topology; authored as `parallel:` items",
  ],
  ["finalStep", "covered as its own surface below"],
  ["type", "step-kind discriminator carried by the message"],
  ["prompt", "step content carried by the message's `text`"],
  ["script", "step content carried by the message's `text`"],
  [
    "workflow",
    "a sub-workflow step's content: the file path travels in the message's `text` like a command, and an inline definition travels whole; its editor controls are checked by `CONTENT_CONTROLS`, and the inline definition's own keys by the inline surfaces",
  ],
  [
    "name",
    "a step's travels in the message's `promptName`; the workflow's is the lineage descriptor's, edited by the heading-row rename",
  ],
  ["enabled", "carried explicitly by every save payload; see the toggle tests"],
  [
    "returns",
    "rename tombstone: declared as `not: {}` so a stale key errors by name; renamed to `expected`",
  ],
]);

function authorableProperties(node: SchemaObject): string[] {
  return Object.keys(propertiesOf(node))
    .filter((key) => !NOT_AUTHORABLE.has(key))
    .sort();
}

/**
 * One valid value per authorable property. A schema property with no sample
 * fails `sample coverage` below, so adding a property to the schema without
 * deciding how the dashboard round-trips it is a test failure at the moment the
 * schema changes.
 */
const SAMPLES: Record<string, unknown> = {
  color: "#123456",
  sandbox: true,
  sandboxMode: "read-only",
  reasoningEffort: "high",
  conditions: {
    committed: {
      usedAs: "endCondition",
      script: "git status --porcelain",
      compareSource: "stdout",
      operator: "isEmpty",
      params: ["BUG_FILE"],
    },
  },
  worktreePresets: {
    lane: { mode: "managed", merge: true, setup: "npm ci" },
  },
  stepPresets: {
    fix: { description: "Fix it", step: { prompt: "Fix the build." } },
  },
  additionalArgs: "--effort high",
  maxSteps: 30,
  usageGuard: {
    pauseAtPercentUsed: 90,
    resumeAtReset: false,
    fallbackHarnesses: ["copilot-cli"],
  },
  agent: "seeded-agent",
  compareSource: "stdout",
  operator: "contains",
  ignoreCase: true,
  endCondition: {
    script: "npm test",
    expected: "true",
    env: { CI_TOKEN: "${secret:CI_TOKEN}" },
    maxRetries: 2,
  },
  env: { DEPLOY_TOKEN: "${secret:DEPLOY_TOKEN}" },
  errorBehavior: { onError: "retry", maxRetries: 2, retryDelaySec: 0.5 },
  executionMode: "headless",
  harness: "claude-cli",
  hooks: [
    {
      event: "stop",
      command: "echo done",
      env: { HOOK_TOKEN: "${secret:HOOK_TOKEN}" },
      timeoutSec: 30,
    },
  ],
  mcpServers: ["ctrlyoke"],
  model: "sonnet",
  onFail: "continue",
  onPass: "stopWorkflow",
  preCondition: {
    script: "git diff --quiet",
    onFail: "skipPrompt",
    env: { PRE_TOKEN: "${secret:PRE_TOKEN}" },
  },
  priorContext: "previous",
  priorContextDetail: "summary",
  resumeSession: true,
  expected: "OK",
  secrets: ["DEPLOY_TOKEN"],
  sessionId: "seeded-session-id",
  shell: "bash",
  skills: ["seeded-skill"],
  timeoutSec: 45,
  toolPermissions: {
    mode: "custom",
    allowedTools: ["Bash"],
    deniedTools: ["Write"],
    headlessApprovals: "ask",
    headlessApprovalTimeoutSec: 120,
  },
  trustedExternalRoots: ["C:\\trusted\\workflow"],
  vars: { region: "us-east-1" },
  worktree: { mode: "named", branch: "feature/seeded" },
};

/**
 * Properties seeded alongside a sample. `compareSource`, `operator`, and
 * `ignoreCase` do nothing without an `expected` value — the runtime falls back
 * to "the script exited 0" and never applies them — so seeding one alone would
 * round-trip a comparison the UI deliberately reports as incomplete rather
 * than the real control it is meant to exercise. The schema permits the
 * half-configured state; the dashboard warns about it.
 */
const SAMPLE_COMPANIONS: Record<string, readonly string[]> = {
  compareSource: ["expected"],
  operator: ["expected"],
  ignoreCase: ["expected"],
};

/** The sample for `property` plus any companions the schema requires with it. */
function sampleSeeds(property: string): Record<string, unknown> {
  const seeds: Record<string, unknown> = { [property]: sampleFor(property) };
  for (const companion of SAMPLE_COMPANIONS[property] ?? []) {
    seeds[companion] = sampleFor(companion);
  }
  return seeds;
}

function sampleFor(property: string): unknown {
  assert.ok(
    property in SAMPLES,
    `No sample value for schema property "${property}". Add one to SAMPLES and decide which surfaces round-trip it.`
  );
  return JSON.parse(JSON.stringify(SAMPLES[property])) as unknown;
}

interface Surface {
  /** Stable id used in test names and in the KNOWN_* sets (`surface:property`). */
  readonly id: string;
  /** Authorable schema properties this surface can carry. */
  readonly properties: string[];
  /** Write the property into a hand-authored definition head. */
  seed(definitionHead: RunDefinition, property: string, value: unknown): void;
  /** Read back the object the property should live on. */
  read(definitionHead: RunDefinition): SchemaObject | undefined;
  /** A dashboard save that never mentions `property`. */
  saveWithout(harness: RoundTripHarness, property: string): Promise<void>;
  /** A dashboard save whose payload carries `property`. */
  saveWith(
    harness: RoundTripHarness,
    property: string,
    value: unknown
  ): Promise<void>;
  /**
   * Build the workflow used to schema-validate this surface's sample. Takes the
   * whole seed record so a property with schema companions (see
   * SAMPLE_COMPANIONS) can be validated as the coupled set it really is.
   */
  validationDocument(seeds: Record<string, unknown>): SchemaObject;
}

const executionProperties = () =>
  authorableProperties(definition("executionProperties"));

const rootProperties = () =>
  Array.from(
    new Set([
      ...executionProperties(),
      ...authorableProperties(definition("workflowOnlyProperties")),
      ...authorableProperties(workflowRootBranch()),
    ])
  ).sort();

const displayProperties = () =>
  authorableProperties(definition("stepDisplayProperties"));

const promptStepProperties = () =>
  Array.from(
    new Set([
      ...executionProperties(),
      ...displayProperties(),
      ...authorableProperties(promptStepOwnBranch()),
    ])
  ).sort();

const scriptStepProperties = () =>
  Array.from(
    new Set([
      ...displayProperties(),
      ...authorableProperties(definition("scriptStep")),
    ])
  ).sort();

const subWorkflowStepProperties = () =>
  Array.from(
    new Set([
      ...displayProperties(),
      ...authorableProperties(definition("subWorkflowStep")),
    ])
  ).sort();

/**
 * The user-authorable properties of a single-step inline workflow definition,
 * derived from its schema branches so new authored fields join the matrix.
 */
function inlineSubWorkflowProperties(kind: "promptStep" | "scriptStep") {
  const branches = definition("inlineWorkflowDefinition")
    .anyOf as SchemaObject[];
  const stepRef =
    kind === "promptStep" ? "#/$defs/authoredPromptStep" : "#/$defs/scriptStep";
  const branch = branches.find((candidate) =>
    (candidate.allOf as SchemaObject[]).some(
      (member) => member.$ref === stepRef
    )
  );
  assert.ok(branch, `inlineWorkflowDefinition branch ${stepRef} not found`);

  const properties = new Set(
    kind === "promptStep" ? promptStepProperties() : scriptStepProperties()
  );
  for (const member of branch.allOf as SchemaObject[]) {
    if (member.$ref === undefined) {
      authorableProperties(member).forEach((key) => properties.add(key));
    }
  }
  return [...properties].sort();
}

const promptStepSeed = () => ({ prompt: PROMPT_TEXT });
const scriptStepSeed = () => ({ type: "script", script: SCRIPT_TEXT });
const subWorkflowStepSeed = () => ({
  type: "workflow",
  workflow: WORKFLOW_TEXT,
});

/**
 * An inline workflow step surface. Its properties live inside `workflow`,
 * which the editor always sends whole (it is the step's content,
 * like a prompt's text), so a save carries the definition the editor loaded.
 * "Saving without" a property is therefore a save of the step's other fields
 * with the loaded definition unchanged, as the enable toggle and an
 * unrelated editor edit post it; the Vitest round trip in
 * `utils/subWorkflowStepProperties.test.ts` covers the editor building that
 * definition back from what it loaded.
 */
function inlineSubWorkflowSurface(
  id: string,
  kind: "promptStep" | "scriptStep",
  wrappedSeed: () => SchemaObject
): Surface {
  const step = (inline: SchemaObject) => ({
    type: "workflow",
    workflow: inline,
  });
  const inlineOf = (head: RunDefinition) =>
    (head.steps?.[0] as { workflow?: SchemaObject } | undefined)?.workflow;
  return {
    id,
    properties: inlineSubWorkflowProperties(kind),
    seed: (head, property, value) => {
      head.steps = [step({ ...wrappedSeed(), [property]: value })];
    },
    read: inlineOf,
    saveWithout: async (harness) => {
      const loaded = inlineOf(await harness.readRunDefinition());
      await harness.routeUpdatePrompt({
        index: 0,
        text: PROMPT_TEXT,
        properties: { type: "workflow", workflow: loaded, enabled: false },
      });
    },
    saveWith: (harness, property, value) =>
      harness.routeUpdatePrompt({
        index: 0,
        text: PROMPT_TEXT,
        properties: {
          type: "workflow",
          workflow: { ...wrappedSeed(), [property]: value },
        },
      }),
    validationDocument: (seeds) => ({
      steps: [step({ ...wrappedSeed(), ...seeds })],
    }),
  };
}

const SURFACES: Surface[] = [
  {
    id: "workflow root",
    properties: rootProperties(),
    seed: (head, property, value) => {
      head[property] = value;
    },
    read: (head) => head,
    saveWithout: (harness, property) =>
      harness.routeWorkflowPropertyUpdate(
        property === "model" ? "harness" : "model",
        property === "model" ? "codex-cli" : "sonnet"
      ),
    saveWith: (harness, property, value) =>
      harness.routeWorkflowPropertyUpdate(property, value),
    validationDocument: (seeds) => ({
      steps: [promptStepSeed()],
      ...seeds,
    }),
  },
  {
    id: "prompt step",
    properties: promptStepProperties(),
    seed: (head, property, value) => {
      head.steps = [{ ...promptStepSeed(), [property]: value }];
    },
    read: (head) => head.steps?.[0],
    saveWithout: (harness) =>
      harness.routeUpdatePrompt({
        index: 0,
        text: PROMPT_TEXT,
        properties: {},
      }),
    saveWith: (harness, property, value) =>
      harness.routeUpdatePrompt({
        index: 0,
        text: PROMPT_TEXT,
        properties: { [property]: value },
      }),
    validationDocument: (seeds) => ({
      steps: [{ ...promptStepSeed(), ...seeds }],
    }),
  },
  {
    id: "script step",
    properties: scriptStepProperties(),
    seed: (head, property, value) => {
      head.steps = [{ ...scriptStepSeed(), [property]: value }];
    },
    read: (head) => head.steps?.[0],
    saveWithout: (harness) =>
      harness.routeUpdatePrompt({
        index: 0,
        text: SCRIPT_TEXT,
        properties: { type: "script" },
      }),
    saveWith: (harness, property, value) =>
      harness.routeUpdatePrompt({
        index: 0,
        text: SCRIPT_TEXT,
        properties: { type: "script", [property]: value },
      }),
    validationDocument: (seeds) => ({
      steps: [{ ...scriptStepSeed(), ...seeds }],
    }),
  },
  {
    id: "workflow step",
    properties: subWorkflowStepProperties(),
    seed: (head, property, value) => {
      head.steps = [{ ...subWorkflowStepSeed(), [property]: value }];
    },
    read: (head) => head.steps?.[0],
    saveWithout: (harness) =>
      harness.routeUpdatePrompt({
        index: 0,
        text: WORKFLOW_TEXT,
        properties: { type: "workflow" },
      }),
    saveWith: (harness, property, value) =>
      harness.routeUpdatePrompt({
        index: 0,
        text: WORKFLOW_TEXT,
        properties: { type: "workflow", [property]: value },
      }),
    validationDocument: (seeds) => ({
      steps: [{ ...subWorkflowStepSeed(), ...seeds }],
    }),
  },
  inlineSubWorkflowSurface(
    "workflow step (inline prompt)",
    "promptStep",
    promptStepSeed
  ),
  inlineSubWorkflowSurface(
    "workflow step (inline script)",
    "scriptStep",
    scriptStepSeed
  ),
  {
    id: "final step (prompt)",
    properties: promptStepProperties(),
    seed: (head, property, value) => {
      head.finalStep = { ...promptStepSeed(), [property]: value };
    },
    read: (head) => head.finalStep,
    saveWithout: (harness) =>
      harness.routeUpdateFinalPrompt({
        finalStep: { prompt: PROMPT_TEXT },
      }),
    saveWith: (harness, property, value) =>
      harness.routeUpdateFinalPrompt({
        finalStep: { prompt: PROMPT_TEXT, [property]: value } as never,
      }),
    validationDocument: (seeds) => ({
      steps: [promptStepSeed()],
      finalStep: { ...promptStepSeed(), ...seeds },
    }),
  },
  {
    id: "final step (script)",
    properties: scriptStepProperties(),
    seed: (head, property, value) => {
      head.finalStep = { ...scriptStepSeed(), [property]: value };
    },
    read: (head) => head.finalStep,
    saveWithout: (harness) =>
      harness.routeUpdateFinalPrompt({
        finalStep: { type: "script", script: SCRIPT_TEXT } as never,
      }),
    saveWith: (harness, property, value) =>
      harness.routeUpdateFinalPrompt({
        finalStep: {
          type: "script",
          script: SCRIPT_TEXT,
          [property]: value,
        } as never,
      }),
    validationDocument: (seeds) => ({
      steps: [promptStepSeed()],
      finalStep: { ...scriptStepSeed(), ...seeds },
    }),
  },
  {
    id: "final step (workflow)",
    properties: subWorkflowStepProperties(),
    seed: (head, property, value) => {
      head.finalStep = { ...subWorkflowStepSeed(), [property]: value };
    },
    read: (head) => head.finalStep,
    saveWithout: (harness) =>
      harness.routeUpdateFinalPrompt({
        finalStep: subWorkflowStepSeed() as never,
      }),
    saveWith: (harness, property, value) =>
      harness.routeUpdateFinalPrompt({
        finalStep: { ...subWorkflowStepSeed(), [property]: value } as never,
      }),
    validationDocument: (seeds) => ({
      steps: [promptStepSeed()],
      finalStep: { ...subWorkflowStepSeed(), ...seeds },
    }),
  },
];

/**
 * One source-literal control id (or template-literal body) for every
 * authorable schema property. Dynamic ids deliberately use the exact
 * template-literal body from the component, so the source scan below still
 * catches a renamed or removed control without pretending to render React in
 * this extension-host suite.
 */
const UI_CONTROL_IDS: ReadonlyMap<string, readonly string[]> = new Map([
  ["additionalArgs", ["settings-append-args"]],
  ["agent", ["settings-agent"]],
  ["compareSource", ["${idPrefix}-compare-source"]],
  ["color", ["${idPrefix}-color"]],
  ["conditions", ["settings-condition-presets"]],
  ["endCondition", ["settings-end-condition-mode"]],
  ["env", ["${idPrefix}-env"]],
  ["errorBehavior", ["settings-error"]],
  ["executionMode", ["settings-execution-mode"]],
  ["harness", ["settings-harness"]],
  ["hooks", ["hook-${index}-command"]],
  ["mcpServers", ["settings-mcp-servers"]],
  ["maxSteps", ["settings-max-steps"]],
  ["usageGuard", ["settings-usage-guard-enabled"]],
  ["model", ["settings-model"]],
  ["onFail", ["${idPrefix}-on-fail", "sub-workflow-step-on-fail"]],
  ["onPass", ["${idPrefix}-on-pass"]],
  ["preCondition", ["settings-pre-condition-mode"]],
  ["priorContext", ["settings-prior-context"]],
  [
    "priorContextDetail",
    ["settings-prior-context-detail", "prop-prior-context-detail"],
  ],
  ["resumeSession", ["settings-resume-session"]],
  ["sandbox", ["prop-sandbox", "settings-sandbox"]],
  ["sandboxMode", ["prop-sandbox-mode", "settings-sandbox-mode"]],
  ["reasoningEffort", ["prop-reasoning-effort", "settings-reasoning-effort"]],
  ["expected", ["${idPrefix}-expected"]],
  ["ignoreCase", ["${idPrefix}-ignore-case"]],
  ["operator", ["${idPrefix}-operator"]],
  ["secrets", ["${idPrefix}-control"]],
  ["sessionId", ["settings-session-id"]],
  ["shell", ["${idPrefix}-shell"]],
  ["skills", ["settings-skills"]],
  ["timeoutSec", ["${idPrefix}-timeout"]],
  [
    "toolPermissions",
    [
      "settings-permission-mode",
      "settings-headless-approvals",
      "settings-headless-approval-timeout",
      "prop-headless-approvals",
      "prop-headless-approval-timeout",
    ],
  ],
  ["trustedExternalRoots", ["settings-trusted-external-roots-mode"]],
  ["vars", ["settings-vars"]],
  // The shared worktree editor, behind the workflow properties panel
  // (`settings`). An inline workflow's own worktree is edited there too, in
  // its projection.
  ["worktree", ["${idPrefix}-worktree-mode"]],
  // The Worktree presets section of the workflow properties panel.
  ["worktreePresets", ["settings-worktree-presets"]],
  // The Step presets section of the workflow properties panel. It writes the
  // workflow's own map through `SET_WORKFLOW_STEP_PRESET`, not the generic
  // property update, which is why it has a dedicated round-trip test below.
  ["stepPresets", ["settings-step-presets"]],
]);

const UI_CONTROL_OPTOUTS = new Map<string, string>();

/**
 * Editor controls for step content keys, which are `NOT_AUTHORABLE` above
 * because they travel in the message's `text`. Only the newest content key
 * is listed; prompt and script content controls predate this guard.
 *
 * A source scan cannot tell a rendered control from an unused id constant,
 * so each entry also names the Vitest suite that renders the editor and
 * asserts every id sits on its control. This guard proves only what it can:
 * the key is a content key, its ids are still declared in production
 * source, and the render suite that checks them still exists.
 */
const CONTENT_CONTROLS: ReadonlyMap<
  string,
  { readonly ids: readonly string[]; readonly renderSuite: string }
> = new Map([
  [
    "workflow",
    {
      ids: [
        "sub-workflow-step-file",
        "sub-workflow-step-browse",
        "sub-workflow-step-form-file",
        "sub-workflow-step-form-inline",
        "sub-workflow-step-new-inline",
        "inline-workflow-edit",
      ],
      renderSuite: "components/editor/SubWorkflowStepFields.test.tsx",
    },
  ],
  [
    "use",
    {
      ids: ["script-step-source"],
      renderSuite: "components/editor/StepEditor.test.tsx",
    },
  ],
]);

const UI_ENUM_META = [
  { path: "toolPermissions.mode", meta: PERMISSION_MODE_OPTIONS_META },
  {
    path: "toolPermissions.headlessApprovals",
    meta: HEADLESS_APPROVAL_POLICY_OPTIONS_META,
  },
  { path: "executionMode", meta: EXECUTION_MODE_OPTIONS_META },
  { path: "harness", meta: HARNESS_OPTIONS_META },
  { path: "priorContext", meta: PRIOR_CONTEXT_KEYWORD_OPTIONS_META },
  { path: "onFail", meta: SCRIPT_STEP_CONDITION_ACTION_OPTIONS_META },
  { path: "onPass", meta: SCRIPT_STEP_CONDITION_ACTION_OPTIONS_META },
  { path: "compareSource", meta: COMPARE_SOURCE_OPTIONS_META },
  { path: "operator", meta: SCRIPT_OPERATOR_OPTIONS_META },
  { path: "hooks[].event", meta: HOOK_EVENT_OPTIONS_META },
] as const;

const WEBVIEW_SOURCE_ROOT = path.resolve(
  __dirname,
  "../../../src/ui/webview-react"
);

/**
 * Vitest suites live under `src/ui/webview-react/test/` and reference the same
 * control ids they render. Scanning them would let a deleted control keep
 * passing this guard purely because its own test still names the id, which is
 * the opposite of what the guard is for — only production source counts.
 */
const WEBVIEW_TEST_DIRECTORIES = new Set(["test", "__tests__"]);

function webviewSourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return WEBVIEW_TEST_DIRECTORIES.has(entry.name)
        ? []
        : webviewSourceFiles(entryPath);
    }
    return /\.(?:ts|tsx)$/.test(entry.name) ? [entryPath] : [];
  });
}

function webviewSource(): string {
  return webviewSourceFiles(WEBVIEW_SOURCE_ROOT)
    .map((filePath) => readFileSync(filePath, "utf8"))
    .join("\n");
}

/** Keep empty: every authorable property must survive an omitted save payload. */
const KNOWN_LOSSY_PRESERVATION = new Set<string>();

/** Dashboard save payload parity staged with the Phase 3b editor control. */
const KNOWN_UNACCEPTED = new Set<string>();

suite("Schema -> dashboard property round trip", () => {
  let workspace = "";

  async function seededHarness(
    surface: Surface,
    property: string,
    value: unknown,
    options: { seed: boolean } = { seed: true }
  ): Promise<RoundTripHarness> {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-parity-"));
    const run = await createPromotedRun(workspace, {
      steps: [{ prompt: PROMPT_TEXT }],
    });
    const harness = createRoundTripHarness(workspace, run);
    if (options.seed) {
      await harness.patchRunDefinition((head) =>
        surface.seed(head, property, value)
      );
      const seeded = surface.read(await harness.readRunDefinition());
      assert.deepStrictEqual(
        seeded?.[property],
        value,
        `seed did not land on disk for ${surface.id}:${property}`
      );
    }
    return harness;
  }

  teardown(async () => {
    if (workspace) {
      await fs.rm(workspace, { recursive: true, force: true });
      workspace = "";
    }
  });

  test("condition presets validate and survive a dashboard save", async () => {
    const conditions = sampleFor("conditions");
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-presets-"));
    const ajv = new Ajv({ allErrors: true, strict: false });
    const validate = ajv.compile(schema);
    assert.strictEqual(
      validate({ steps: [promptStepSeed()], conditions }),
      true,
      JSON.stringify(validate.errors)
    );

    const run = await createPromotedRun(workspace, {
      steps: [{ prompt: PROMPT_TEXT }],
    });
    const harness = createRoundTripHarness(workspace, run);
    await harness.patchRunDefinition((head) => {
      head.conditions = conditions;
    });
    const reference = { use: "committed", params: { BUG_FILE: "{{file}}" } };
    await harness.routeUpdatePrompt({
      index: 0,
      text: PROMPT_TEXT,
      properties: { endCondition: reference },
    });
    await harness.routeWorkflowPropertyUpdate("model", "sonnet");
    const saved = await harness.readRunDefinition();
    assert.deepStrictEqual(saved.steps?.[0]?.endCondition, reference);
    assert.deepStrictEqual(saved.conditions, conditions);
  });

  test("a script step reference survives dashboard saves unchanged", async () => {
    workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-script-reference-")
    );
    const conditions = {
      typecheck: {
        usedAs: "any",
        script: "npm run typecheck",
        params: ["TARGET"],
        onFail: "stopWorkflow",
      },
    };
    const reference = {
      type: "script",
      use: "typecheck",
      params: { TARGET: "{{dir}}" },
      mcpLiteralEnvKeys: ["TARGET"],
      name: "Type check",
      errorBehavior: { onError: "continue" },
    };
    const ajv = new Ajv({ allErrors: true, strict: false });
    const validate = ajv.compile(schema);
    assert.strictEqual(
      validate({ conditions, steps: [reference] }),
      true,
      JSON.stringify(validate.errors)
    );

    const run = await createPromotedRun(workspace, {
      steps: [reference as never],
    });
    const harness = createRoundTripHarness(workspace, run);
    await harness.patchRunDefinition((head) => {
      head.conditions = conditions as never;
    });

    // The payload StepEditor posts for a reference: the preset name is the
    // message text, and only step fields sit beside `use`.
    await harness.routeUpdatePrompt({
      index: 0,
      text: "typecheck",
      properties: { ...reference, enabled: false },
      promptName: "Type check",
    });
    await harness.routeWorkflowPropertyUpdate("model", "sonnet");
    let saved = await harness.readRunDefinition();
    assert.deepStrictEqual(saved.steps?.[0], {
      ...reference,
      enabled: false,
      _runtime: saved.steps?.[0]?._runtime,
    });
    assert.deepStrictEqual(saved.conditions, conditions);

    // The enable toggle sends only the kind, `use` and `enabled`.
    await harness.routeUpdatePrompt({
      index: 0,
      text: "typecheck",
      properties: { type: "script", use: "typecheck" },
      clearProperties: ["enabled"],
      promptName: "Type check",
    });
    saved = await harness.readRunDefinition();
    assert.deepStrictEqual(saved.steps?.[0], {
      ...reference,
      _runtime: saved.steps?.[0]?._runtime,
    });
  });

  test("worktree presets validate and survive a dashboard save", async () => {
    const worktreePresets = sampleFor("worktreePresets");
    workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-worktree-presets-")
    );
    const ajv = new Ajv({ allErrors: true, strict: false });
    const validate = ajv.compile(schema);
    assert.strictEqual(
      validate({ steps: [promptStepSeed()], worktreePresets }),
      true,
      JSON.stringify(validate.errors)
    );

    const run = await createPromotedRun(workspace, {
      steps: [{ prompt: PROMPT_TEXT }],
    });
    const harness = createRoundTripHarness(workspace, run);
    await harness.patchRunDefinition((head) => {
      head.worktreePresets = worktreePresets;
    });
    await harness.routeWorkflowPropertyUpdate("model", "sonnet");
    assert.deepStrictEqual(
      (await harness.readRunDefinition()).worktreePresets,
      worktreePresets
    );
  });

  test("step presets validate and survive a dashboard save", async () => {
    const stepPresets = sampleFor("stepPresets");
    workspace = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-step-presets-")
    );
    const ajv = new Ajv({ allErrors: true, strict: false });
    const validate = ajv.compile(schema);
    assert.strictEqual(
      validate({ steps: [promptStepSeed()], stepPresets }),
      true,
      JSON.stringify(validate.errors)
    );

    const run = await createPromotedRun(workspace, {
      steps: [{ prompt: PROMPT_TEXT }],
    });
    const harness = createRoundTripHarness(workspace, run);
    await harness.patchRunDefinition((head) => {
      head.stepPresets = stepPresets;
    });
    await harness.routeWorkflowPropertyUpdate("model", "sonnet");
    assert.deepStrictEqual(
      (await harness.readRunDefinition()).stepPresets,
      stepPresets
    );
  });

  suite("sample coverage", () => {
    test("every authorable schema property has a sample value", () => {
      const missing = SURFACES.flatMap((surface) =>
        surface.properties
          .filter((property) => !(property in SAMPLES))
          .map((property) => `${surface.id}:${property}`)
      );
      assert.deepStrictEqual(
        missing,
        [],
        `Schema properties with no sample value: ${missing.join(", ")}`
      );
    });

    test("every sample value validates against the schema", () => {
      const ajv = new Ajv({ allErrors: true, strict: false });
      const validate = ajv.compile(schema);
      const invalid: string[] = [];
      for (const surface of SURFACES) {
        for (const property of surface.properties) {
          const document = surface.validationDocument(sampleSeeds(property));
          if (!validate(document)) {
            invalid.push(
              `${surface.id}:${property} -> ${ajv.errorsText(validate.errors)}`
            );
          }
        }
      }
      assert.deepStrictEqual(
        invalid,
        [],
        `Sample values rejected by the schema:\n${invalid.join("\n")}`
      );
    });

    test("no KNOWN_* entry names a surface/property pair that does not exist", () => {
      const known = new Set(
        SURFACES.flatMap((surface) =>
          surface.properties.map((property) => `${surface.id}:${property}`)
        )
      );
      const stale = [...KNOWN_LOSSY_PRESERVATION, ...KNOWN_UNACCEPTED].filter(
        (entry) => !known.has(entry)
      );
      assert.deepStrictEqual(
        stale,
        [],
        `KNOWN_* entries for properties that no longer exist: ${stale.join(", ")}`
      );
    });

    test("KNOWN_* regression allowances remain limited to documented exceptions", () => {
      assert.strictEqual(
        KNOWN_LOSSY_PRESERVATION.size,
        0,
        "KNOWN_LOSSY_PRESERVATION must stay empty; fix the regression instead"
      );
      assert.deepStrictEqual(
        [...KNOWN_UNACCEPTED].sort(),
        [],
        "All schema-backed workflow properties must have dashboard acceptance"
      );
    });

    test("every authorable schema property has a live UI control id", () => {
      const authorable = new Set(
        SURFACES.flatMap((surface) => surface.properties)
      );
      const registered = new Set(UI_CONTROL_IDS.keys());
      const source = webviewSource();
      const failures: string[] = [];

      for (const property of authorable) {
        if (UI_CONTROL_OPTOUTS.has(property)) continue;
        const controlIds = UI_CONTROL_IDS.get(property);
        if (!controlIds || controlIds.length === 0) {
          failures.push(
            `${property}: missing registry entry — add a UI control, register its id, or opt out with a written reason`
          );
          continue;
        }
        for (const controlId of controlIds) {
          if (!source.includes(controlId)) {
            failures.push(
              `${property}: registered control id "${controlId}" is absent from src/ui/webview-react — add the control, register its current id, or opt out with a written reason`
            );
          }
        }
      }

      for (const property of registered) {
        if (!authorable.has(property) && !UI_CONTROL_OPTOUTS.has(property)) {
          failures.push(
            `${property}: registry entry has no authorable schema property — remove it or add the property to the schema/sample table`
          );
        }
      }

      for (const [property, reason] of UI_CONTROL_OPTOUTS) {
        if (!reason.trim()) {
          failures.push(
            `${property}: UI opt-out must include a written reason`
          );
        }
        if (!authorable.has(property)) {
          failures.push(
            `${property}: UI opt-out names no authorable schema property — remove it or add the property to the schema/sample table`
          );
        }
      }

      assert.deepStrictEqual(
        failures,
        [],
        `Schema → UI control parity failures:\n${failures.join("\n")}`
      );
    });

    test("every registered step content key declares its control ids and keeps its render suite", () => {
      const source = webviewSource();
      const failures: string[] = [];
      for (const [contentKey, { ids, renderSuite }] of CONTENT_CONTROLS) {
        if (!NOT_AUTHORABLE.has(contentKey)) {
          failures.push(
            `${contentKey}: not a NOT_AUTHORABLE content key; register it in UI_CONTROL_IDS instead`
          );
        }
        for (const controlId of ids) {
          if (!source.includes(controlId)) {
            failures.push(
              `${contentKey}: content control id "${controlId}" is absent from src/ui/webview-react`
            );
          }
        }
        const suitePath = path.join(WEBVIEW_SOURCE_ROOT, "test", renderSuite);
        if (!existsSync(suitePath)) {
          failures.push(
            `${contentKey}: render suite ${renderSuite} (which asserts the ids are on rendered controls) is missing`
          );
        }
      }
      assert.deepStrictEqual(failures, []);
    });

    test("workflow enum controls use schema-matched metadata values and labels", () => {
      for (const { path: schemaPath, meta } of UI_ENUM_META) {
        const rows = Object.values(meta);
        assert.deepStrictEqual(
          rows.map((row) => row.value).sort(),
          [...(SCHEMA_ENUMS[schemaPath] ?? [])].sort(),
          `${schemaPath}: option metadata values must match the schema enum`
        );
        assert.deepStrictEqual(
          toSelectOptions(meta, schemaPath).map(({ value, label }) => ({
            value,
            label,
          })),
          rows.map(({ value, label }) => ({ value, label })),
          `${schemaPath}: generated select options must preserve metadata labels`
        );
      }
    });
  });

  /**
   * The matrix above states a contract. This states the user-visible symptom:
   * the exact payload `StepEditor.handleUpdate` posts for a script step whose
   * editable controls are all at their loaded values, against a step a person
   * (or the CLI) hand-authored. Kept concrete so the regression is legible
   * without reading the surface table.
   */
  suite("user-reachable reproduction", () => {
    test("dashboard-authored condition and hook properties survive later saves", async () => {
      workspace = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-parity-"));
      const run = await createPromotedRun(workspace, {
        steps: [{ prompt: PROMPT_TEXT }],
      });
      const harness = createRoundTripHarness(workspace, run);
      const workflowPreCondition = {
        script: "git diff --quiet",
        env: { PRE_TOKEN: "${secret:PRE_TOKEN}" },
      };
      const workflowEndCondition = {
        script: "npm test",
        expected: "true",
        env: { END_TOKEN: "${secret:END_TOKEN}" },
      };
      const workflowHooks = [
        {
          event: "stop",
          command: "echo done",
          env: { HOOK_TOKEN: "${secret:HOOK_TOKEN}" },
          timeoutSec: 30,
        },
      ];
      const stepPreCondition = {
        script: "git diff --quiet",
        env: { STEP_PRE_TOKEN: "${secret:STEP_PRE_TOKEN}" },
      };
      const stepEndCondition = {
        script: "npm test",
        expected: "true",
        env: { STEP_END_TOKEN: "${secret:STEP_END_TOKEN}" },
      };
      const stepHooks = [
        {
          event: "stop",
          command: "echo step done",
          env: { STEP_HOOK_TOKEN: "${secret:STEP_HOOK_TOKEN}" },
          timeoutSec: 45,
        },
      ];

      await harness.routeWorkflowPropertyUpdate(
        "preCondition",
        workflowPreCondition
      );
      await harness.routeWorkflowPropertyUpdate(
        "endCondition",
        workflowEndCondition
      );
      await harness.routeWorkflowPropertyUpdate("hooks", workflowHooks);
      await harness.routeUpdatePrompt({
        index: 0,
        text: PROMPT_TEXT,
        properties: {
          preCondition: stepPreCondition,
          endCondition: stepEndCondition,
          hooks: stepHooks,
        },
      });

      // These unrelated saves model later dashboard gestures. They must not
      // replace the nested condition/hook properties written above.
      await harness.routeWorkflowPropertyUpdate("model", "sonnet");
      await harness.routeUpdatePrompt({
        index: 0,
        text: "updated prompt text",
        properties: {},
      });

      const definition = await harness.readRunDefinition();
      assert.deepStrictEqual(definition.preCondition, workflowPreCondition);
      assert.deepStrictEqual(definition.endCondition, workflowEndCondition);
      assert.deepStrictEqual(definition.hooks, workflowHooks);
      const { _runtime: stepRuntime, ...definitionStep } = definition.steps![0];
      assert.deepStrictEqual(definitionStep, {
        prompt: "updated prompt text",
        preCondition: stepPreCondition,
        endCondition: stepEndCondition,
        hooks: stepHooks,
      });
      assert.ok((stepRuntime as { stepId?: string } | undefined)?.stepId);
    });

    test("saving a hand-authored script step preserves unenumerated properties", async () => {
      workspace = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-parity-"));
      const run = await createPromotedRun(workspace, {
        steps: [{ prompt: PROMPT_TEXT }],
      });
      const harness = createRoundTripHarness(workspace, run);
      await harness.patchRunDefinition((head) => {
        head.steps = [
          {
            type: "script",
            script: "npm run deploy",
            name: "Deploy",
            env: { DEPLOY_TOKEN: "${secret:DEPLOY_TOKEN}" },
            secrets: ["DEPLOY_TOKEN"],
            errorBehavior: { onError: "continue" },
            executionMode: "headless",
            timeoutSec: 60,
          },
        ];
      });

      // StepEditor.handleUpdate, script branch: the user changed nothing.
      await harness.routeUpdatePrompt({
        index: 0,
        text: "npm run deploy",
        promptName: "Deploy",
        properties: {
          type: "script",
          timeoutSec: 60,
          executionMode: "headless",
        },
      });

      assert.deepStrictEqual((await harness.readRunDefinition()).steps?.[0], {
        type: "script",
        script: "npm run deploy",
        name: "Deploy",
        env: { DEPLOY_TOKEN: "${secret:DEPLOY_TOKEN}" },
        secrets: ["DEPLOY_TOKEN"],
        errorBehavior: { onError: "continue" },
        executionMode: "headless",
        timeoutSec: 60,
      });
    });

    test("dashboard-authored script properties survive a later unrelated save", async () => {
      workspace = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-parity-"));
      const run = await createPromotedRun(workspace, {
        steps: [{ prompt: PROMPT_TEXT }],
      });
      const harness = createRoundTripHarness(workspace, run);

      await harness.routeUpdatePrompt({
        index: 0,
        text: "npm run deploy",
        properties: {
          type: "script",
          env: { DEPLOY_TOKEN: "${secret:DEPLOY_TOKEN}" },
          secrets: ["DEPLOY_TOKEN"],
          errorBehavior: { onError: "continue" },
        },
      });

      await harness.routeUpdatePrompt({
        index: 0,
        text: "npm run deploy -- --verbose",
        properties: { type: "script" },
      });

      assert.deepStrictEqual((await harness.readRunDefinition()).steps?.[0], {
        type: "script",
        script: "npm run deploy -- --verbose",
        env: { DEPLOY_TOKEN: "${secret:DEPLOY_TOKEN}" },
        secrets: ["DEPLOY_TOKEN"],
        errorBehavior: { onError: "continue" },
      });
    });

    test("saving default script values clears previously customized fields", async () => {
      workspace = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-parity-"));
      const run = await createPromotedRun(workspace, {
        steps: [{ prompt: PROMPT_TEXT }],
      });
      const harness = createRoundTripHarness(workspace, run);
      await harness.patchRunDefinition((head) => {
        head.steps = [
          {
            type: "script",
            script: SCRIPT_TEXT,
            timeoutSec: 60,
            onPass: "stopWorkflow",
            onFail: "continue",
            compareSource: "stdout",
            expected: "OK",
            executionMode: "headless",
          },
        ];
      });

      await harness.routeUpdatePrompt({
        index: 0,
        text: SCRIPT_TEXT,
        properties: { type: "script" },
        clearProperties: [
          "timeoutSec",
          "onPass",
          "onFail",
          "compareSource",
          "operator",
          "expected",
          "ignoreCase",
          "executionMode",
        ],
      });

      assert.deepStrictEqual((await harness.readRunDefinition()).steps?.[0], {
        type: "script",
        script: SCRIPT_TEXT,
      });
    });

    test("a file workflow step saved from the editor round-trips", async () => {
      workspace = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-parity-"));
      const run = await createPromotedRun(workspace, {
        steps: [{ prompt: PROMPT_TEXT }],
      });
      const harness = createRoundTripHarness(workspace, run);
      await harness.patchRunDefinition((head) => {
        head.steps = [
          {
            type: "workflow",
            workflow: "workflows/verify.ctrlyoke.yaml",
            name: "Verify",
            onFail: "continue",
            color: "#123456",
          },
        ];
        head.finalStep = {
          type: "workflow",
          workflow: "workflows/wrap-up.ctrlyoke.yaml",
        };
      });

      // StepEditor.handleUpdate, Workflow mode: the path changed and onFail
      // went back to its default.
      await harness.routeUpdatePrompt({
        index: 0,
        text: "workflows/checks.ctrlyoke.yaml",
        promptName: "Verify",
        properties: { type: "workflow", color: "#123456" },
        clearProperties: ["onFail", "enabled"],
      });
      await harness.routeUpdateFinalPrompt({
        finalStep: {
          type: "workflow",
          workflow: "workflows/wrap-up.ctrlyoke.yaml",
          onFail: "continue",
        } as never,
        clearProperties: ["color", "enabled", "name"],
      });

      const definition = await harness.readRunDefinition();
      const { _runtime: _stepRuntime, ...step } = definition.steps![0];
      assert.deepStrictEqual(step, {
        type: "workflow",
        workflow: "workflows/checks.ctrlyoke.yaml",
        name: "Verify",
        color: "#123456",
      });
      const { _runtime: _finalRuntime, ...finalStep } =
        definition.finalStep as Record<string, unknown>;
      assert.deepStrictEqual(finalStep, {
        type: "workflow",
        workflow: "workflows/wrap-up.ctrlyoke.yaml",
        onFail: "continue",
      });
    });

    test("an inline workflow step saved from the editor round-trips, and File and Inline replace each other", async () => {
      workspace = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-parity-"));
      const run = await createPromotedRun(workspace, {
        steps: [{ prompt: PROMPT_TEXT }],
      });
      const harness = createRoundTripHarness(workspace, run);
      await harness.patchRunDefinition((head) => {
        head.steps = [
          {
            type: "workflow",
            workflow: "workflows/verify.ctrlyoke.yaml",
            name: "Verify",
            onFail: "continue",
          },
        ];
        head.finalStep = {
          type: "workflow",
          workflow: { prompt: "Wrap up", model: "sonnet" },
        };
      });
      const stepOf = async () => {
        const { _runtime: _omitted, ...step } = (
          await harness.readRunDefinition()
        ).steps![0] as Record<string, unknown>;
        return step;
      };

      // StepEditor.handleUpdate, Workflow mode: File switched to Inline.
      const inline = {
        prompt: PROMPT_TEXT,
        harness: "claude-cli",
        worktree: { mode: "managed", merge: true },
      };
      await harness.routeUpdatePrompt({
        index: 0,
        text: PROMPT_TEXT,
        promptName: "Verify",
        properties: { type: "workflow", workflow: inline, onFail: "continue" },
        clearProperties: ["color", "enabled"],
      });
      assert.deepStrictEqual(await stepOf(), {
        type: "workflow",
        workflow: inline,
        name: "Verify",
        onFail: "continue",
      });

      // Inline prompt to inline script: nothing of the prompt survives.
      const script = { type: "script", script: SCRIPT_TEXT, timeoutSec: 30 };
      await harness.routeUpdatePrompt({
        index: 0,
        text: SCRIPT_TEXT,
        promptName: "Verify",
        properties: { type: "workflow", workflow: script },
        clearProperties: ["onFail", "color", "enabled"],
      });
      assert.deepStrictEqual(await stepOf(), {
        type: "workflow",
        workflow: script,
        name: "Verify",
      });

      // Back to File: the path replaces the definition.
      await harness.routeUpdatePrompt({
        index: 0,
        text: "workflows/checks.ctrlyoke.yaml",
        promptName: "Verify",
        properties: { type: "workflow" },
        clearProperties: ["onFail", "color", "enabled"],
      });
      assert.deepStrictEqual(await stepOf(), {
        type: "workflow",
        workflow: "workflows/checks.ctrlyoke.yaml",
        name: "Verify",
      });

      // The final step's inline definition is replaced whole as well.
      await harness.routeUpdateFinalPrompt({
        finalStep: {
          type: "workflow",
          workflow: { prompt: "Wrap up again", worktree: false },
        } as never,
        clearProperties: ["onFail", "color", "enabled", "name"],
      });
      const { _runtime: _finalRuntime, ...finalStep } = (
        await harness.readRunDefinition()
      ).finalStep as Record<string, unknown>;
      assert.deepStrictEqual(finalStep, {
        type: "workflow",
        workflow: { prompt: "Wrap up again", worktree: false },
      });
    });

    test("prompt to script changes replace the previous step wholesale", async () => {
      workspace = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-parity-"));
      const run = await createPromotedRun(workspace, {
        steps: [{ prompt: PROMPT_TEXT }],
      });
      const harness = createRoundTripHarness(workspace, run);
      await harness.patchRunDefinition((head) => {
        head.steps = [
          {
            prompt: PROMPT_TEXT,
            harness: "claude-cli",
            _runtime: { completedAt: 123 },
          },
        ];
      });

      await harness.routeUpdatePrompt({
        index: 0,
        text: SCRIPT_TEXT,
        properties: { type: "script", executionMode: "headless" },
      });

      assert.deepStrictEqual((await harness.readRunDefinition()).steps?.[0], {
        type: "script",
        script: SCRIPT_TEXT,
        executionMode: "headless",
      });
    });

    test("script to prompt changes replace the previous step wholesale", async () => {
      workspace = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-parity-"));
      const run = await createPromotedRun(workspace, {
        steps: [{ prompt: PROMPT_TEXT }],
      });
      const harness = createRoundTripHarness(workspace, run);
      await harness.patchRunDefinition((head) => {
        head.steps = [
          {
            type: "script",
            script: SCRIPT_TEXT,
            env: { DEPLOY_TOKEN: "${secret:DEPLOY_TOKEN}" },
            _runtime: { completedAt: 123 },
          },
        ];
      });

      await harness.routeUpdatePrompt({
        index: 0,
        text: PROMPT_TEXT,
        properties: {},
      });

      assert.deepStrictEqual((await harness.readRunDefinition()).steps?.[0], {
        prompt: PROMPT_TEXT,
      });
    });
  });

  for (const surface of SURFACES) {
    suite(`preservation - ${surface.id}`, () => {
      for (const property of surface.properties) {
        const key = `${surface.id}:${property}`;
        test(`saving without \`${property}\` keeps it`, async () => {
          const value = sampleFor(property);
          const harness = await seededHarness(surface, property, value);

          await surface.saveWithout(harness, property);

          const after = surface.read(await harness.readRunDefinition());
          const preserved =
            JSON.stringify(after?.[property]) === JSON.stringify(value);

          if (KNOWN_LOSSY_PRESERVATION.has(key)) {
            assert.ok(
              !preserved,
              `${key} now survives a save. Remove it from KNOWN_LOSSY_PRESERVATION.`
            );
            return;
          }
          assert.deepStrictEqual(
            after?.[property],
            value,
            `Saving deleted ${key}. Either fix the persistence path or add "${key}" to KNOWN_LOSSY_PRESERVATION with a reason.`
          );
        });
      }
    });

    suite(`acceptance - ${surface.id}`, () => {
      for (const property of surface.properties) {
        const key = `${surface.id}:${property}`;
        test(`a save payload carrying \`${property}\` persists it`, async () => {
          const value = sampleFor(property);
          const harness = await seededHarness(surface, property, value, {
            seed: false,
          });

          await surface.saveWith(harness, property, value);

          const after = surface.read(await harness.readRunDefinition());
          const accepted =
            JSON.stringify(after?.[property]) === JSON.stringify(value);

          if (KNOWN_UNACCEPTED.has(key)) {
            assert.ok(
              !accepted,
              `${key} now persists. Remove it from KNOWN_UNACCEPTED.`
            );
            return;
          }
          assert.deepStrictEqual(
            after?.[property],
            value,
            `A save payload carrying ${key} did not persist it. Either teach the message-contract builder the key or add "${key}" to KNOWN_UNACCEPTED with a reason.`
          );
        });
      }
    });
  }
});
