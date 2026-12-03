import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import {
  VarSubstitutionValidationError,
  VarSubstitutor,
} from "../../utils/VarSubstitutor";
import {
  describeWorkflowSchemaValue,
  validateWorkflowSchemaValue,
} from "../../utils/WorkflowSchemaValidation";
import type {
  PromptFile,
  PromptStep,
  ScriptStep,
  WorkflowStep,
} from "../../types/CtrlYokeTypes";
import {
  SettingsPropertyResolver,
  type ResolvedProperties,
} from "../../utils/SettingsPropertyResolver";
import { configService } from "../../config/CtrlYokeConfigService";
import {
  VAR_SUBSTITUTION_EXCLUDED_FIELDS,
  VAR_SUBSTITUTION_POLICY,
  VAR_SUBSTITUTION_PHASES,
  VAR_SUBSTITUTION_KINDS,
  VAR_SUBSTITUTION_UNRESOLVED,
  type VarSubstitutionPolicyEntry,
} from "../../utils/VarSubstitutionPolicy";

/**
 * Whether a policy field (authored workflow coordinates, e.g.
 * `steps[].workflow.prompt`) is one of the excluded fields or nested under one.
 */
function isExcludedPolicyField(
  field: string,
  excludedPaths: readonly string[]
): boolean {
  return excludedPaths.some(
    (excluded) => field === excluded || field.startsWith(`${excluded}.`)
  );
}

const POLICY_ENTRIES = Object.entries(VAR_SUBSTITUTION_POLICY) as Array<
  [string, VarSubstitutionPolicyEntry]
>;

type SchemaNode = { [key: string]: any };
const VAR_PLACEHOLDER_SCHEMA_REF = "#/$defs/varPlaceholder";
const INLINE_DEFINITION_REF = "#/$defs/inlineWorkflowDefinition";
/**
 * How many times one `$ref` may repeat on the path being walked. The inline
 * workflow definition contains itself, so the walk unrolls it this many times
 * (the definition and a grandchild) and stops, instead of recursing forever or
 * dropping a sibling branch the way a global visited set would.
 */
const MAX_REF_REPEATS_ON_PATH = 2;

function resolveSchemaRef(schema: SchemaNode, ref: string): SchemaNode {
  return ref
    .slice(2)
    .split("/")
    .reduce<any>((node, key) => node?.[key], schema);
}

function acceptsVarPlaceholder(node: SchemaNode): boolean {
  return (
    Array.isArray(node.oneOf) &&
    node.oneOf.some(
      (choice: SchemaNode) => choice.$ref === VAR_PLACEHOLDER_SCHEMA_REF
    )
  );
}

/**
 * Every authored property path (`steps[].parallel[].harness`) below `start`
 * whose schema accepts a `{{var}}` placeholder, followed through `$ref`,
 * `allOf`/`oneOf`/`anyOf`, `if`/`then` and nested properties/items. A cycle is
 * cut on the active path only: a `$ref` already `MAX_REF_REPEATS_ON_PATH`
 * times above the current node is not entered again.
 */
function placeholderLocations(
  schema: SchemaNode,
  start: SchemaNode,
  startRef?: string
): { locations: Set<string>; nodesVisited: number } {
  const locations = new Set<string>();
  let nodesVisited = 0;
  const walk = (
    node: SchemaNode | undefined,
    location: string,
    refsOnPath: readonly string[]
  ): void => {
    if (!node || typeof node !== "object") return;
    nodesVisited++;
    if (typeof node.$ref === "string") {
      const repeats = refsOnPath.filter((ref) => ref === node.$ref).length;
      if (repeats >= MAX_REF_REPEATS_ON_PATH) return;
      walk(resolveSchemaRef(schema, node.$ref), location, [
        ...refsOnPath,
        node.$ref,
      ]);
    }
    if (acceptsVarPlaceholder(node)) locations.add(location);
    for (const [name, child] of Object.entries(node.properties ?? {})) {
      walk(
        child as SchemaNode,
        location ? `${location}.${name}` : name,
        refsOnPath
      );
    }
    if (node.items) walk(node.items, `${location}[]`, refsOnPath);
    for (const keyword of ["allOf", "oneOf", "anyOf", "if", "then", "else"]) {
      const branches = Array.isArray(node[keyword])
        ? node[keyword]
        : node[keyword]
          ? [node[keyword]]
          : [];
      for (const branch of branches) walk(branch, location, refsOnPath);
    }
  };
  walk(start, "", startRef ? [startRef] : []);
  return { locations, nodesVisited };
}

/** Locations that belong to the definition itself, not to a nested inline workflow or runtime metadata. */
function definitionLevel(locations: ReadonlySet<string>): string[] {
  return [...locations]
    .filter(
      (location) =>
        !/(^|\.)_runtime(\.|$)/.test(location) &&
        !/(^|\.)workflow(\.|\[|$)/.test(location)
    )
    .sort();
}

suite("VarSubstitutionPolicy documentation", () => {
  test("dispatch text policy substitutes supported step fields on a copy", () => {
    const authored = {
      type: "script" as const,
      name: "{{label}}",
      script: "echo hi",
      shell: "{{shell}}",
      expected: "{{expected}}",
      agent: "{{agent}}",
      skills: ["{{skill}}"],
      sessionId: "{{session}}",
      priorContext: { workflow: "{{workflow}}", run: "{{run}}" },
    };
    const resolved = VarSubstitutor.substituteStepView(
      authored as unknown as ScriptStep,
      {
        label: "Build",
        shell: "bash",
        expected: "ok",
        agent: "reviewer",
        skill: "lint",
        session: "abc",
        workflow: "tasks",
        run: "12",
      },
      "dispatch"
    ) as ScriptStep & Record<string, unknown>;
    assert.deepStrictEqual(authored.name, "{{label}}");
    assert.strictEqual(resolved.name, "Build");
    assert.strictEqual(resolved.expected, "ok");
    assert.strictEqual(resolved.shell, "bash");
    assert.strictEqual(resolved.agent, "reviewer");
    assert.deepStrictEqual(resolved.skills, ["lint"]);
    assert.strictEqual(resolved.sessionId, "abc");
    assert.deepStrictEqual(resolved.priorContext, {
      workflow: "tasks",
      run: 12,
    });
  });

  test("coerces and validates dispatch value fields", () => {
    const resolved = VarSubstitutor.substituteStepView(
      {
        type: "script" as const,
        script: "echo hi",
        executionMode: "{{mode}}",
        timeoutSec: "{{timeout}}",
        ignoreCase: "{{case}}",
      } as unknown as WorkflowStep,
      { mode: "headless", timeout: "30", case: "true" },
      "dispatch"
    ) as WorkflowStep & Record<string, any>;
    assert.strictEqual(resolved.executionMode, "headless");
    assert.strictEqual(resolved.timeoutSec, 30);
    assert.strictEqual(resolved.ignoreCase, true);
    assert.throws(
      () =>
        VarSubstitutor.substituteStepView(
          {
            type: "script",
            script: "echo hi",
            timeoutSec: "{{timeout}}",
          } as unknown as WorkflowStep,
          { timeout: "soon" },
          "dispatch",
          2
        ),
      (error: Error) =>
        error instanceof VarSubstitutionValidationError &&
        error.message ===
          'steps[2].timeoutSec: variable "timeout" is "soon", expected a number greater than 0.'
    );
  });

  test("substitutes effective preset parameters and retries, keeping the reference authored", () => {
    const reference = {
      use: "check",
      params: { TARGET: "{{target}}" },
      retryPrompt: "Retry {{target}}",
      passRetryPrompt: "Pass {{target}}",
      maxRetries: "{{retries}}" as unknown as number,
    };
    const vars = { target: "src", retries: "2" };
    const workflow = {
      conditions: {
        check: {
          usedAs: "endCondition" as const,
          script: "check",
          params: ["TARGET"],
          maxRetries: 3,
        },
      },
      endCondition: reference,
    };
    const options = {
      substituteConditionReference:
        VarSubstitutor.conditionReferenceSubstitution(vars),
    };
    const resolved = SettingsPropertyResolver.resolve(
      { prompt: "Run" },
      workflow,
      options
    );
    const dispatched = VarSubstitutor.applyToResolvedProperties(resolved, vars);
    assert.deepStrictEqual(dispatched.endCondition, {
      script: "check",
      env: { TARGET: "src" },
      maxRetries: 2,
      retryPrompt: "Retry src",
      passRetryPrompt: "Pass src",
    });
    assert.strictEqual(workflow.endCondition.params.TARGET, "{{target}}");

    const aboveBudget = SettingsPropertyResolver.resolve(
      { prompt: "Run" },
      workflow,
      {
        substituteConditionReference:
          VarSubstitutor.conditionReferenceSubstitution({
            ...vars,
            retries: "4",
          }),
      }
    );
    assert.match(
      aboveBudget.unresolvedConditions?.endCondition?.message ?? "",
      /exceeds preset/
    );
  });

  test("inherited execution properties are substituted from any level", () => {
    const vars = { mode: "headless", n: "2", f: "continue", resume: "false" };
    const workflow = {
      executionMode: "{{mode}}",
      errorBehavior: { onError: "retry", maxRetries: "{{n}}" },
      endCondition: { script: "echo ok", onFail: "{{f}}" },
      steps: [],
    } as unknown as PromptFile;
    const fromWorkflow = VarSubstitutor.applyToResolvedProperties(
      SettingsPropertyResolver.resolve({ prompt: "x" }, workflow),
      vars
    );
    assert.strictEqual(fromWorkflow.executionMode, "headless");
    assert.deepStrictEqual(fromWorkflow.errorBehavior, {
      onError: "retry",
      maxRetries: 2,
    });
    assert.strictEqual(fromWorkflow.endCondition?.onFail, "continue");
    assert.strictEqual(workflow.executionMode, "{{mode}}");

    const fromStep = VarSubstitutor.applyToResolvedProperties(
      SettingsPropertyResolver.resolve(
        { prompt: "x", resumeSession: "{{resume}}" } as unknown as PromptStep,
        { steps: [] }
      ),
      vars
    );
    assert.strictEqual(fromStep.resumeSession, false);

    configService.setCliOverlay({
      defaults: { executionMode: "{{mode}}" as never },
    });
    try {
      const fromDefaults = VarSubstitutor.applyToResolvedProperties(
        SettingsPropertyResolver.resolve({ prompt: "x" }, { steps: [] }),
        vars
      );
      assert.strictEqual(fromDefaults.executionMode, "headless");
    } finally {
      configService.setCliOverlay({});
    }
  });

  test("keeps numeric expected and session references numeric", () => {
    const resolved = VarSubstitutor.substituteStepView(
      {
        type: "script",
        script: "echo hi",
        expected: 3,
        sessionId: 1,
      } as unknown as ScriptStep,
      { expected: "4", session: "abc" },
      "dispatch"
    ) as ScriptStep & Record<string, unknown>;
    assert.strictEqual(resolved.expected, 3);
    assert.strictEqual(resolved.sessionId, 1);
  });

  test("leaves workflow paths literal and leaves inline definitions for the child run", () => {
    for (const authoredWorkflow of [
      "{{childPath}}.ctrlyoke.yaml",
      {
        prompt: "Run {{task}}",
        worktree: { mode: "managed", branch: "{{branch}}" },
      },
    ]) {
      const authored = {
        type: "workflow" as const,
        workflow: authoredWorkflow,
      } as unknown as WorkflowStep;
      const resolved = VarSubstitutor.substituteStepView(
        authored,
        { childPath: "child", task: "build", branch: "topic" },
        "dispatch"
      ) as WorkflowStep & { workflow: unknown };
      assert.deepStrictEqual(resolved.workflow, authoredWorkflow);
    }
  });

  test("reports unresolved strict fields with their indexed schema path", () => {
    assert.throws(
      () =>
        VarSubstitutor.substituteStepView(
          {
            type: "script",
            script: "echo hi",
            skills: ["{{missing}}"],
          } as unknown as ScriptStep,
          {},
          "dispatch"
        ),
      /steps\[0\]\.skills\[0\].*missing/
    );
  });

  test("worktree selectors are strict run-start text fields", () => {
    for (const field of [
      "worktree.branch",
      "worktree.base",
      "worktree.directory",
      "defaults.worktree.branch",
      "defaults.worktree.base",
      "defaults.worktree.directory",
    ] as const) {
      const { phase, kind, fencedCodeProtected, unresolved } =
        VAR_SUBSTITUTION_POLICY[field];
      assert.deepStrictEqual(
        { phase, kind, fencedCodeProtected, unresolved },
        {
          phase: VAR_SUBSTITUTION_PHASES.RUN_START,
          kind: VAR_SUBSTITUTION_KINDS.TEXT,
          fencedCodeProtected: false,
          unresolved: VAR_SUBSTITUTION_UNRESOLVED.ERROR,
        }
      );
    }
  });
  const repoPath = (...parts: string[]) =>
    path.resolve(__dirname, "../../..", ...parts);

  test("varsConfig schema description names every substituted policy field", () => {
    const schema = JSON.parse(
      fs.readFileSync(repoPath("schemas", "workflow-schema.json"), "utf8")
    ) as { $defs: { varsConfig: { description: string } } };
    const description = schema.$defs.varsConfig.description;

    for (const field of Object.keys(VAR_SUBSTITUTION_POLICY)) {
      assert.ok(
        description.includes(field),
        `schema description omits ${field}`
      );
    }
  });

  test("value entries cover exactly the schema locations accepting varPlaceholder", () => {
    const schema = JSON.parse(
      fs.readFileSync(repoPath("schemas", "workflow-schema.json"), "utf8")
    ) as Record<string, unknown>;
    const VAR_PLACEHOLDER_REF = "#/$defs/varPlaceholder";
    const PLACEHOLDER_REFS = new Set([
      VAR_PLACEHOLDER_REF,
      "#/$defs/templatePlaceholder",
    ]);
    type Node = { [key: string]: any };
    const at = (pointer: string): Node =>
      pointer
        .split("/")
        .slice(1)
        .reduce<any>((node, key) => node?.[key], schema);
    const acceptsVar = (node: Node | undefined): boolean =>
      Array.isArray(node?.oneOf) &&
      node.oneOf.some((choice: Node) => choice.$ref === VAR_PLACEHOLDER_REF);
    const locations: string[] = [];
    const collect = (node: unknown, pointer: string): void => {
      if (!node || typeof node !== "object") return;
      if (acceptsVar(node as Node)) locations.push(pointer);
      for (const [key, child] of Object.entries(node))
        collect(child, `${pointer}/${key}`);
    };
    collect(schema, "");
    assert.ok(locations.length > 0);
    // The original sub-schema: the one non-placeholder branch, following a
    // $ref to its target (and through it when the target accepts placeholders too).
    const original = (
      location: string,
      followed: readonly string[] = []
    ): string => {
      assert.ok(!followed.includes(location), `${location} refers to itself`);
      const branches = (at(location).oneOf as Node[])
        .map((choice, index) => ({
          choice,
          pointer: `${location}/oneOf/${index}`,
        }))
        .filter(({ choice }) => !PLACEHOLDER_REFS.has(choice.$ref));
      assert.strictEqual(branches.length, 1, `${location} original branch`);
      const { choice, pointer } = branches[0]!;
      if (typeof choice.$ref !== "string") return pointer;
      const target = choice.$ref.slice(1);
      return acceptsVar(at(target))
        ? original(target, [...followed, location])
        : target;
    };
    const withoutAnnotations = (node: Node): string =>
      JSON.stringify(node, (key, value) =>
        key === "description" || key === "default" ? undefined : value
      );
    const tableSchemas = new Set(
      POLICY_ENTRIES.flatMap(([, entry]) =>
        entry.kind === VAR_SUBSTITUTION_KINDS.VALUE ? [entry.schema] : []
      )
    );
    const schemaOriginals = new Set(
      locations.map((location) => original(location))
    );
    for (const location of locations) {
      const pointer = original(location);
      assert.ok(
        tableSchemas.has(pointer) ||
          [...tableSchemas].some(
            (tablePointer) =>
              withoutAnnotations(at(tablePointer)) ===
              withoutAnnotations(at(pointer))
          ),
        `${location} accepts varPlaceholder but no value entry validates against ${pointer}`
      );
    }
    for (const [field, entry] of POLICY_ENTRIES) {
      if (entry.kind !== VAR_SUBSTITUTION_KINDS.VALUE) continue;
      assert.ok(
        schemaOriginals.has(entry.schema),
        `${field} validates against ${entry.schema}, which no varPlaceholder location names`
      );
      assert.strictEqual(
        validateWorkflowSchemaValue(entry.schema, "{{name}}"),
        false,
        `${field} schema must not accept a placeholder`
      );
    }
    assert.ok(
      !acceptsVar(at("/$defs/executionProperties/properties/sandboxMode"))
    );
  });

  test("walking placeholder locations terminates on the recursive inline definition", () => {
    const schema = JSON.parse(
      fs.readFileSync(repoPath("schemas", "workflow-schema.json"), "utf8")
    ) as SchemaNode;
    const fromRoot = placeholderLocations(schema, schema);
    const fromInline = placeholderLocations(
      schema,
      schema.$defs.inlineWorkflowDefinition,
      INLINE_DEFINITION_REF
    );
    // Cut on the active path, not globally: a grandchild is still reached.
    for (const location of [
      "steps[].workflow.harness",
      "steps[].workflow.steps[].workflow.harness",
      "finalStep.workflow.finalStep.harness",
    ]) {
      assert.ok(fromRoot.locations.has(location), location);
    }
    assert.ok(fromInline.locations.has("steps[].workflow.harness"));
    // Bounded: a third unrolling of the definition would visit over 4x as many nodes.
    assert.ok(fromRoot.nodesVisited < 250_000, String(fromRoot.nodesVisited));
    assert.doesNotMatch(
      [...fromRoot.locations].join("\n"),
      /(workflow.*){4}/,
      "unrolled past the repeat limit"
    );

    for (const pointer of [
      "/$defs/subWorkflowStep/properties/workflow",
      "/$defs/inlineWorkflowDefinition",
    ]) {
      assert.strictEqual(typeof describeWorkflowSchemaValue(pointer), "string");
    }
  });

  test("an inline definition accepts placeholders at the same places as the workflow root", () => {
    const schema = JSON.parse(
      fs.readFileSync(repoPath("schemas", "workflow-schema.json"), "utf8")
    ) as SchemaNode;
    const root = placeholderLocations(schema, schema).locations;
    const inline = placeholderLocations(
      schema,
      schema.$defs.inlineWorkflowDefinition,
      INLINE_DEFINITION_REF
    ).locations;
    const rootLevel = definitionLevel(root);
    assert.ok(rootLevel.length > 20, "the root accepts placeholders");
    assert.deepStrictEqual(definitionLevel(inline), rootLevel);

    // Seen from the parent, a step's inline workflow is the same set.
    const nested = new Set(
      [...root]
        .filter((location) => location.startsWith("steps[].workflow."))
        .map((location) => location.slice("steps[].workflow.".length))
    );
    assert.deepStrictEqual(definitionLevel(nested), rootLevel);

    // Every value field of the substitution policy lands on a placeholder
    // location at the root, and therefore inside an inline definition.
    const valueEntries = POLICY_ENTRIES.filter(
      ([, entry]) => entry.kind === VAR_SUBSTITUTION_KINDS.VALUE
    );
    assert.ok(valueEntries.length > 0);
    for (const [field, entry] of valueEntries) {
      const property = entry.path.join(".").replace(/\.\[\]/g, "[]");
      const places = [property, `steps[].${property}`, `finalStep.${property}`];
      const matched = places.filter((place) => root.has(place));
      assert.ok(matched.length > 0, `${field} matches no root placeholder`);
      for (const place of matched) {
        assert.ok(inline.has(place), `${field}: ${place} missing in inline`);
      }
    }
  });

  test("every substitutable reference property maps to its effective dispatch policy", () => {
    const schema = JSON.parse(
      fs.readFileSync(repoPath("schemas", "workflow-schema.json"), "utf8")
    ) as SchemaNode;
    const properties = Object.keys(
      schema.$defs.conditionReference.properties
    ).filter((field) => field !== "use");
    const endFields = POLICY_ENTRIES.flatMap(([, entry]) =>
      entry.path[0] === "endCondition" && entry.conditionReferenceFields
        ? [entry.conditionReferenceFields[0]]
        : []
    );
    assert.deepStrictEqual(endFields.sort(), properties.sort());
    assert.deepStrictEqual(
      VAR_SUBSTITUTION_POLICY["preCondition.env.*"].conditionReferenceFields,
      ["params", "*"]
    );
  });

  test("each view path is owned by one entry, and excluded fields have none", () => {
    const seen = new Map<string, string>();
    for (const [field, entry] of POLICY_ENTRIES) {
      const key = `${entry.view}:${entry.path.join(".")}`;
      assert.ok(!seen.has(key), `${field} and ${seen.get(key)} share ${key}`);
      seen.set(key, field);
    }
    const excludedPaths = VAR_SUBSTITUTION_EXCLUDED_FIELDS.map(
      ({ path: excluded }) => excluded
    );
    for (const [field] of POLICY_ENTRIES) {
      assert.ok(
        !isExcludedPolicyField(field, excludedPaths),
        `${field} is excluded but has a policy entry`
      );
    }
  });

  test("an exclusion owns its own field and the fields nested under it", () => {
    assert.ok(
      isExcludedPolicyField("steps[].workflow.prompt", ["steps[].workflow"])
    );
    assert.ok(isExcludedPolicyField("steps[].workflow", ["steps[].workflow"]));
    assert.ok(!isExcludedPolicyField("steps[].prompt", ["steps[].workflow"]));
    assert.ok(
      !isExcludedPolicyField("steps[].workflowName", ["steps[].workflow"])
    );
  });

  test("walker: text fields substitute, keep advisory placeholders, and honor fences", () => {
    const props = {
      model: "{{model}}",
      additionalArgs: "--x {{missing}}",
      hooks: null,
    } as unknown as ResolvedProperties;
    const resolved = VarSubstitutor.applyToResolvedProperties(props, {
      model: "opus",
    });
    assert.strictEqual(resolved.model, "opus");
    assert.strictEqual(resolved.additionalArgs, "--x {{missing}}");
    assert.strictEqual(props.model, "{{model}}");

    const fenced = "```\n{{x}}\n```\n{{x}}";
    assert.strictEqual(
      VarSubstitutor.applyToPromptText(fenced, { x: "y" }),
      "```\n{{x}}\n```\ny"
    );
    const script = VarSubstitutor.applyToScriptStep(
      { type: "script", script: fenced } as ScriptStep,
      { x: "y" }
    );
    assert.strictEqual(script.script, "```\ny\n```\ny");
  });

  test("walker: returns the same object when no field changes", () => {
    const step = {
      prompt: "plain",
      name: "Build",
      endCondition: { script: "echo ok", maxRetries: 2 },
    } as PromptStep;
    assert.strictEqual(
      VarSubstitutor.substituteStepView(step, { x: "y" }, "dispatch"),
      step
    );
    const props = {
      model: "opus",
      hooks: null,
    } as unknown as ResolvedProperties;
    assert.strictEqual(
      VarSubstitutor.applyToResolvedProperties(props, {}),
      props
    );
  });

  test("walker: value fields reject partial and unresolved placeholders", () => {
    const step = (value: string) =>
      ({
        prompt: "x",
        errorBehavior: { onError: value },
      }) as unknown as PromptStep;
    assert.throws(
      () =>
        VarSubstitutor.substituteStepView(
          step("re{{x}}"),
          { x: "try" },
          "dispatch",
          1
        ),
      (error: Error) =>
        error instanceof VarSubstitutionValidationError &&
        error.message.startsWith("steps[1].errorBehavior.onError:")
    );
    assert.throws(
      () =>
        VarSubstitutor.substituteStepView(step("{{x}}"), {}, "dispatch", -1),
      (error: Error) =>
        error instanceof VarSubstitutionValidationError &&
        error.message ===
          'finalStep.errorBehavior.onError: variable "x" in "{{x}}" is not defined.'
    );
    assert.throws(
      () =>
        VarSubstitutor.substituteStepView(
          step("{{x}}"),
          { x: "never" },
          "dispatch"
        ),
      /expected one of "stopWorkflow", "retry", "retryPhase", "continue"\.$/
    );
    const resolved = VarSubstitutor.substituteStepView(
      step("{{x}}"),
      { x: "continue" },
      "dispatch"
    ) as PromptStep;
    assert.strictEqual(resolved.errorBehavior?.onError, "continue");
  });

  test("walker: priorContext.run post-validator rejects other text", () => {
    assert.throws(
      () =>
        VarSubstitutor.substituteStepView(
          {
            prompt: "x",
            priorContext: { workflow: "w", run: "{{run}}" },
          } as unknown as PromptStep,
          { run: "latest" },
          "dispatch"
        ),
      (error: Error) =>
        error instanceof VarSubstitutionValidationError &&
        error.message ===
          'steps[0].priorContext.run: variable "run" is "latest", expected an integer or run reference.'
    );
  });

  test("variables docs name every substituted policy field", () => {
    const docs = fs.readFileSync(
      repoPath("docs", "workflows", "variables.md"),
      "utf8"
    );

    for (const field of Object.keys(VAR_SUBSTITUTION_POLICY)) {
      assert.ok(docs.includes(`\`${field}\``), `variables docs omit ${field}`);
    }
  });
});
