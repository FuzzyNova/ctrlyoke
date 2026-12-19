#!/usr/bin/env node

/**
 * sync-models.mjs - Sync model lists from ModelConstants.ts to package.json and schemas
 *
 * This script reads model constants from ModelConstants.ts and updates:
 * 1. package.json enum arrays for settings:
 *    - ctrlyoke.copilotCliModel (uses COPILOT_CLI_MODEL_IDS)
 *    - ctrlyoke.claudeCliModel (uses CLAUDE_CLI_MODELS - Claude models)
 *    - ctrlyoke.codexCliModel (uses CODEX_CLI_MODELS - Codex models)
 * 2. workflow-schema.json model examples (combines all models for autocomplete)
 *
 * IMPORTANT: Different providers support different model sets!
 * - Copilot CLI models come from `copilot help config` (only source — there is
 *   no separate Chat-model superset; ctrlyoke doesn't query VS Code's Language
 *   Model API or support a chat harness)
 * - Claude CLI models come from the `initialize` reply of Claude Code's
 *   stream-json control protocol (aliases only; pinned versions depend on
 *   the account and are left to runtime discovery)
 * - Codex CLI models come from the Codex app-server's `model/list` (models
 *   Codex shows by default; hidden ones are left to runtime discovery)
 * - Antigravity CLI models come from `agy models`
 * Claude, Codex and Antigravity report their own display labels, so
 * --discover writes their `*_MODEL_LABELS` verbatim; only Copilot's labels
 * are auto-derived by title-casing the ID.
 *
 * Usage:
 *   node scripts/sync-models.mjs             # Sync all models from ModelConstants.ts
 *   node scripts/sync-models.mjs --check     # Check if in sync (CI mode)
 *   node scripts/sync-models.mjs --discover  # Query every installed CLI above and
 *                                             # rewrite its model list (+ labels).
 *                                             # Claude and Codex use the compiled
 *                                             # clients in out/, so run it through
 *                                             # `npm run sync-models:discover`.
 *
 * Workflow for updating CLI models (authoritative, no extension needed):
 *   1. Run: npm run sync-models:discover
 *   2. Run: npm run sync-models (to update package.json and schema)
 *
 * The script preserves formatting and only updates the enum arrays and schema examples.
 */

import { existsSync, readFileSync, writeFileSync } from "fs";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { createRequire } from "module";
import { exec, spawn } from "child_process";
import { promisify } from "util";

const execAsync = promisify(exec);
const require = createRequire(import.meta.url);

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = resolve(__dirname, "..");

const MODEL_CONSTANTS_PATH = resolve(ROOT_DIR, "src/utils/ModelConstants.ts");
const PACKAGE_JSON_PATH = resolve(ROOT_DIR, "package.json");
const SCHEMA_PATH = resolve(ROOT_DIR, "schemas/workflow-schema.json");

/**
 * Parse COPILOT_CLI_MODEL_IDS (CLI models) from ModelConstants.ts
 */
function parseCliModels(content) {
  // Find the COPILOT_CLI_MODEL_IDS array literal
  const cliBlockMatch = content.match(
    /export\s+const\s+COPILOT_CLI_MODEL_IDS\s*=\s*\[([^\]]+)\]/s
  );

  if (!cliBlockMatch) {
    throw new Error(
      "Could not find COPILOT_CLI_MODEL_IDS in ModelConstants.ts"
    );
  }

  const arrayContent = cliBlockMatch[1];
  const modelIds = [];
  const stringRegex = /["']([^"']+)["']/g;
  let match;

  while ((match = stringRegex.exec(arrayContent)) !== null) {
    modelIds.push(match[1]);
  }

  return modelIds;
}

/**
 * Parse CLAUDE_CLI_MODELS (Claude CLI models) from ModelConstants.ts
 */
function parseClaudeModels(content) {
  // Find the CLAUDE_CLI_MODELS array literal (use [\s\S]*? to handle multiline)
  const claudeBlockMatch = content.match(
    /export\s+const\s+CLAUDE_CLI_MODELS\s*=\s*\[([\s\S]*?)\]\s*as\s+const/
  );

  if (!claudeBlockMatch) {
    throw new Error("Could not find CLAUDE_CLI_MODELS in ModelConstants.ts");
  }

  const arrayContent = claudeBlockMatch[1];
  const modelIds = [];
  const stringRegex = /["']([^"']+)["']/g;
  let match;

  while ((match = stringRegex.exec(arrayContent)) !== null) {
    modelIds.push(match[1]);
  }

  return modelIds;
}

/**
 * Parse a string array exported with `as const` from ModelConstants.ts
 */
function parseStringArrayConstant(content, constantName) {
  const blockMatch = content.match(
    new RegExp(
      `export\\s+const\\s+${constantName}\\s*=\\s*\\[([\\s\\S]*?)\\]\\s*as\\s+const`
    )
  );

  if (!blockMatch) {
    throw new Error(`Could not find ${constantName} in ModelConstants.ts`);
  }

  const arrayContent = blockMatch[1];
  const modelIds = [];
  const stringRegex = /["']([^"']+)["']/g;
  let match;

  while ((match = stringRegex.exec(arrayContent)) !== null) {
    modelIds.push(match[1]);
  }

  return modelIds;
}

/**
 * Parse CODEX_CLI_MODELS (Codex CLI models) from ModelConstants.ts
 */
function parseCodexModels(content) {
  return parseStringArrayConstant(content, "CODEX_CLI_MODELS");
}

/**
 * Parse all model constants from ModelConstants.ts
 */
function parseModelConstants() {
  const content = readFileSync(MODEL_CONSTANTS_PATH, "utf-8");

  const cliModels = parseCliModels(content);
  const claudeModels = parseClaudeModels(content);
  const codexModels = parseCodexModels(content);
  const qwenModels = parseStringArrayConstant(content, "QWEN_CLI_MODELS");
  const antigravityModels = parseStringArrayConstant(
    content,
    "ANTIGRAVITY_CLI_MODELS"
  );
  const opencodeFallbackModels = parseStringArrayConstant(
    content,
    "OPENCODE_CLI_FALLBACK_MODELS"
  );

  console.log(`Found ${cliModels.length} CLI models in COPILOT_CLI_MODEL_IDS`);
  console.log(
    `Found ${claudeModels.length} Claude models in CLAUDE_CLI_MODELS`
  );
  console.log(`Found ${codexModels.length} Codex models in CODEX_CLI_MODELS`);
  console.log(`Found ${qwenModels.length} Qwen models in QWEN_CLI_MODELS`);
  console.log(
    `Found ${antigravityModels.length} Antigravity models in ANTIGRAVITY_CLI_MODELS`
  );
  console.log(
    `Found ${opencodeFallbackModels.length} OpenCode fallback models in OPENCODE_CLI_FALLBACK_MODELS`
  );

  return {
    cliModels,
    claudeModels,
    codexModels,
    qwenModels,
    antigravityModels,
    opencodeFallbackModels,
  };
}

/**
 * Auto-derive a `<X>_MODEL_LABELS` map from its matching `<X>_MODELS`/`<X>_MODEL_IDS`
 * array in ModelConstants.ts, so only the ID array needs hand-editing.
 *
 * Shared by Codex and Copilot CLI models — both use the same "id -> generated
 * title-case label" convention.
 */
function updateDerivedLabels(
  modelsConstantName,
  labelsConstantName,
  checkOnly = false
) {
  console.log(`\nUpdating ${labelsConstantName}...`);

  let content = readFileSync(MODEL_CONSTANTS_PATH, "utf-8");
  const modelIds = parseStringArrayConstant(content, modelsConstantName);

  if (modelIds.length === 0) {
    console.log(`  ⚠ No ${modelsConstantName} models found, skipping`);
    return;
  }

  let needsUpdate = false;

  // Auto-generate the expected labels from the model IDs
  const expectedLabels = {};
  modelIds.forEach((id) => {
    expectedLabels[id] = generateDisplayName(id);
  });

  // Parse current labels
  const labelsMatch = content.match(
    new RegExp(
      `export\\s+const\\s+${labelsConstantName}[^=]*=\\s*\\{([^}]+)\\}`,
      "s"
    )
  );
  const currentLabels = {};
  // Hand-written entries keyed by a constant (`[COPILOT_AUTO_MODEL]: "Auto"`)
  // name pseudo-models that the CLI's model list never includes, so they are
  // kept verbatim, ahead of the derived entries.
  const computedEntries = [];
  if (labelsMatch) {
    const kvRegex = /["']([^"']+)["']\s*:\s*["']([^"']+)["']/g;
    let match;
    while ((match = kvRegex.exec(labelsMatch[1])) !== null) {
      currentLabels[match[1]] = match[2];
    }
    const computedRegex = /^\s*(\[[A-Za-z_$][\w$]*\]\s*:\s*["'][^"']*["'])/gm;
    while ((match = computedRegex.exec(labelsMatch[1])) !== null) {
      computedEntries.push(`  ${match[1]}`);
    }
  }

  // Check if labels match
  const labelsDiffer =
    Object.keys(expectedLabels).length !== Object.keys(currentLabels).length ||
    Object.entries(expectedLabels).some(
      ([id, label]) => currentLabels[id] !== label
    );

  if (labelsDiffer) {
    needsUpdate = true;
    console.log(
      `  ${labelsConstantName}: ${Object.keys(currentLabels).length} → ${Object.keys(expectedLabels).length} entries`
    );

    if (!checkOnly) {
      const labelEntries = [
        ...computedEntries,
        ...Object.entries(expectedLabels).map(
          ([id, label]) => `  "${id}": "${label}"`
        ),
      ].join(",\n");
      const newLabelsBlock = `export const ${labelsConstantName}: Record<string, string> = {\n${labelEntries},\n}`;

      content = content.replace(
        new RegExp(
          `export\\s+const\\s+${labelsConstantName}[^=]*=\\s*\\{[^}]+\\}`,
          "s"
        ),
        newLabelsBlock
      );
    }
  } else {
    console.log(`  ${labelsConstantName}: ✓ already in sync`);
  }

  if (needsUpdate && !checkOnly) {
    writeFileSync(MODEL_CONSTANTS_PATH, content);
    console.log("  ✓ ModelConstants.ts updated");
  } else if (needsUpdate && checkOnly) {
    console.log(`\n✗ ${labelsConstantName} is out of sync`);
    process.exit(1);
  }
}

/**
 * Generate display name from model ID (used for auto-derivation)
 * Moved to module scope so it can be used by both import and sync functions
 */
function generateDisplayName(modelId, existingLabels = {}) {
  // Check if we already have a label
  if (existingLabels[modelId]) {
    return existingLabels[modelId];
  }

  // Generate from ID
  return modelId
    .split("-")
    .map((part) => {
      // Keep version numbers as-is
      if (/^\d/.test(part)) return part;
      // GPT should be uppercase
      if (part.toLowerCase() === "gpt") return "GPT";
      // Capitalize first letter
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(" ");
}

/**
 * Update enum arrays in package.json
 */
function updatePackageJson(
  { cliModels, claudeModels, codexModels },
  checkOnly = false
) {
  const content = readFileSync(PACKAGE_JSON_PATH, "utf-8");
  const pkg = JSON.parse(content);

  // Map setting keys to their model lists
  const settingsMap = {
    "ctrlyoke.copilotCliModel": cliModels,
    "ctrlyoke.claudeCliModel": claudeModels,
    "ctrlyoke.codexCliModel": codexModels,
  };

  let needsUpdate = false;
  let foundSettings = 0;

  for (const [settingKey, newEnum] of Object.entries(settingsMap)) {
    const setting = pkg.contributes?.configuration?.properties?.[settingKey];
    if (!setting) {
      continue;
    }
    foundSettings++;

    const currentEnum = setting.enum || [];

    // Check if different
    const isDifferent =
      currentEnum.length !== newEnum.length ||
      !currentEnum.every((id, i) => id === newEnum[i]);

    if (isDifferent) {
      needsUpdate = true;
      console.log(
        `  ${settingKey}: ${currentEnum.length} → ${newEnum.length} models`
      );

      if (!checkOnly) {
        setting.enum = [...newEnum];
      }
    } else {
      console.log(`  ${settingKey}: ✓ already in sync`);
    }
  }

  if (foundSettings === 0) {
    console.log(
      "  package.json: no legacy model setting enums found, skipping"
    );
    return;
  }

  if (needsUpdate && !checkOnly) {
    // Write back with 2-space indentation (standard for package.json)
    writeFileSync(PACKAGE_JSON_PATH, JSON.stringify(pkg, null, 2) + "\n");
    console.log("\n✓ package.json updated");
  } else if (needsUpdate && checkOnly) {
    console.log("\n✗ package.json is out of sync");
    console.log("Run 'npm run sync-models' to update");
    process.exit(1);
  } else {
    console.log("\n✓ All model lists are in sync");
  }
}

/**
 * Update model examples in workflow-schema.json
 * Combines all models from all providers for autocomplete
 */
function updateSchema(
  {
    cliModels,
    claudeModels,
    codexModels,
    qwenModels = [],
    antigravityModels = [],
    opencodeFallbackModels = [],
  },
  checkOnly = false
) {
  console.log("\nUpdating workflow-schema.json...");

  const content = readFileSync(SCHEMA_PATH, "utf-8");
  const schema = JSON.parse(content);

  // Combine all unique models from all providers
  const allModels = [
    ...new Set([
      "none",
      ...cliModels,
      ...claudeModels,
      ...codexModels,
      ...qwenModels,
      ...antigravityModels,
      ...opencodeFallbackModels,
    ]),
  ].sort();

  // Find the model property - it lives in executionProperties (shared mixin)
  const modelProperty =
    schema.$defs?.executionProperties?.properties?.model ||
    schema.$defs?.promptItem?.properties?.model;

  if (!modelProperty) {
    console.warn(
      "Warning: model property not found in schema (checked executionProperties and promptItem)"
    );
    return;
  }

  const currentExamples = modelProperty.examples || [];

  // Check if different
  const isDifferent =
    currentExamples.length !== allModels.length ||
    !currentExamples.every((id, i) => id === allModels[i]);

  if (isDifferent) {
    console.log(
      `  model examples: ${currentExamples.length} → ${allModels.length} models`
    );

    if (!checkOnly) {
      modelProperty.examples = allModels;

      // Write back with 2-space indentation. The schema is kept pure ASCII
      // (non-ASCII as \uXXXX escapes), and JSON.stringify would write those
      // characters raw, rewriting every description that contains one.
      const json = JSON.stringify(schema, null, 2).replace(
        /[\u007f-￿]/g,
        (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`
      );
      writeFileSync(SCHEMA_PATH, json + "\n");
      console.log("  ✓ workflow-schema.json updated");
    }
  } else {
    console.log("  ✓ Schema examples already in sync");
  }

  if (isDifferent && checkOnly) {
    console.log("\n✗ Schema is out of sync");
    process.exit(1);
  }
}

/**
 * Discover models directly from `copilot help config` and write them straight
 * into COPILOT_CLI_MODEL_IDS in ModelConstants.ts.
 *
 * This is the sole authoritative source for Copilot CLI models — it queries
 * the CLI directly rather than any VS Code extension host API.
 */
async function discoverFromCli() {
  console.log("Discovering models from Copilot CLI...\n");

  let stdout;
  try {
    ({ stdout } = await execAsync("copilot help config", { timeout: 10000 }));
  } catch (error) {
    console.error("Failed to run 'copilot help config':", error.message);
    console.log("\nMake sure Copilot CLI is installed and in your PATH.");
    process.exit(1);
  }

  // Parse the `model` section to extract choices
  const modelSectionMatch = stdout.match(
    // The description line itself can contain backticks (1.0.110 added
    // "Refer to `copilot help providers`"), so skip to its end of line.
    /`model`:[^\n]*\r?\n((?:[ \t]+-[ \t]+"[^"]+"\r?\n)+)/i
  );

  if (!modelSectionMatch) {
    console.error(
      "Could not parse model list from 'copilot help config' output"
    );
    process.exit(1);
  }

  const models = modelSectionMatch[1].match(/"([^"]+)"/g);
  const modelIds = models.map((m) => m.replace(/"/g, ""));

  console.log(`Found ${modelIds.length} CLI-supported models:`);
  modelIds.forEach((m) => console.log(`  - "${m}"`));

  const content = readFileSync(MODEL_CONSTANTS_PATH, "utf-8");
  const {
    content: updatedContent,
    added,
    removed,
  } = updateCopilotCliModelIds(content, modelIds);
  writeFileSync(MODEL_CONSTANTS_PATH, updatedContent);

  console.log(
    `\n✓ Updated COPILOT_CLI_MODEL_IDS with ${modelIds.length} models`
  );
  if (added.length > 0) {
    console.log("  New CLI models:");
    added.forEach((id) => console.log(`    + ${id}`));
  }
  if (removed.length > 0) {
    console.log("  Removed CLI models:");
    removed.forEach((id) => console.log(`    - ${id}`));
  }
}

/**
 * Replace the COPILOT_CLI_MODEL_IDS array in ModelConstants.ts source content
 * with `cliModelIds`, returning the updated content plus the added/removed
 * model IDs relative to what was previously there.
 */
function updateCopilotCliModelIds(content, cliModelIds) {
  const currentCliMatch = content.match(
    /export\s+const\s+COPILOT_CLI_MODEL_IDS\s*=\s*\[([\s\S]*?)\]\s*as\s+const/
  );
  const currentCliIds = [];
  if (currentCliMatch) {
    const stringRegex = /["']([^"']+)["']/g;
    let match;
    while ((match = stringRegex.exec(currentCliMatch[1])) !== null) {
      currentCliIds.push(match[1]);
    }
  }

  const cliEntries = cliModelIds.map((id) => `  "${id}"`);
  const newCliBlock = `export const COPILOT_CLI_MODEL_IDS = [\n${cliEntries.join(",\n")},\n] as const`;

  const updatedContent = content.replace(
    /export\s+const\s+COPILOT_CLI_MODEL_IDS\s*=\s*\[[\s\S]*?\]\s*as\s+const/,
    newCliBlock
  );

  const added = cliModelIds.filter((id) => !currentCliIds.includes(id));
  const removed = currentCliIds.filter((id) => !cliModelIds.includes(id));

  return { content: updatedContent, added, removed };
}

/**
 * Run a command with stdin explicitly closed (`stdio: ["ignore", "pipe", "pipe"]`).
 *
 * `agy models` hangs indefinitely under Node's `exec`/`execFile` on Windows: those
 * leave the child's stdin open as an unwritten, unclosed pipe, and the `models`
 * subcommand specifically blocks reading it before printing anything (`agy --version`
 * is unaffected, confirming this is a stdin-read quirk of that one subcommand rather
 * than a general agy startup issue). Closing stdin up front avoids the hang.
 */
function execWithClosedStdin(command, args, timeoutMs) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";

    const timer = setTimeout(() => {
      child.kill();
      rejectPromise(
        new Error(
          `Command timed out after ${timeoutMs}ms: ${command} ${args.join(" ")}`
        )
      );
    }, timeoutMs);

    child.stdout?.on("data", (chunk) => (stdout += chunk));
    child.stderr?.on("data", (chunk) => (stderr += chunk));
    child.on("error", (err) => {
      clearTimeout(timer);
      rejectPromise(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolvePromise(stdout);
      } else {
        rejectPromise(
          new Error(
            `Command failed (exit ${code}): ${stderr.trim() || stdout.trim()}`
          )
        );
      }
    });
  });
}

/**
 * Discover models directly from `agy models` and write them straight into
 * ANTIGRAVITY_CLI_MODELS + ANTIGRAVITY_CLI_MODEL_LABELS in ModelConstants.ts.
 *
 * Unlike Copilot, agy's output already includes verbatim display labels
 * (tab-separated `<id>\t<label>` per line), so labels are written as-is
 * rather than auto-derived by title-casing the ID.
 */
async function discoverAntigravityFromCli() {
  console.log("\nDiscovering models from Antigravity CLI ('agy models')...\n");

  let stdout;
  try {
    stdout = await execWithClosedStdin("agy", ["models"], 15000);
  } catch (error) {
    console.error("Failed to run 'agy models':", error.message);
    console.log(
      "\nMake sure Antigravity CLI (agy) is installed and in your PATH."
    );
    process.exit(1);
  }

  const modelPairs = [];
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    const [id, label] = trimmed.split("\t");
    if (id) {
      modelPairs.push([id, label ?? id]);
    }
  }

  if (modelPairs.length === 0) {
    console.error("Could not parse any models from 'agy models' output");
    process.exit(1);
  }

  console.log(`Found ${modelPairs.length} Antigravity-supported models:`);
  modelPairs.forEach(([id, label]) => console.log(`  - "${id}" -> "${label}"`));

  reportAntigravityFamilies(modelPairs.map(([id]) => id));

  writeModelsAndLabels(
    "Antigravity",
    "ANTIGRAVITY_CLI_MODELS",
    "ANTIGRAVITY_CLI_MODEL_LABELS",
    modelPairs
  );
}

/**
 * Check that every Antigravity family's base ID is derivable from `agy models`.
 *
 * The dashboard offers one entry per family and launches `--model <base>
 * --effort <level>`. Base-ID acceptance was probed once with agy 1.6.1
 * (2026-12-18): `--model gemini-4-neon --effort high` runs, a base ID with no
 * `--effort` runs at agy's default, and a model whose ID has no effort suffix
 * fails with any `--effort`. A per-family live call is too costly, so this
 * only checks the derivation: IDs that end in an effort word agy might add
 * beyond the suffix list in `AntigravityModelFamilies.ts` would be treated as
 * unsuffixed families with no levels, so they are flagged for a re-probe.
 */
function reportAntigravityFamilies(ids) {
  const { groupAntigravityModelFamilies, ANTIGRAVITY_MODEL_SUFFIX_LEVELS } =
    requireCompiled("utils/AntigravityModelFamilies.js");
  const families = groupAntigravityModelFamilies(ids);
  console.log(`\nAntigravity families (${families.length}):`);
  for (const family of families) {
    console.log(
      `  - ${family.base}: ${family.levels.length > 0 ? family.levels.join(", ") : "no levels (unsuffixed)"}`
    );
  }
  const unknownTiers = families.filter(
    (family) =>
      family.levels.length === 0 &&
      /-(none|minimal|max|ultra)$/.test(family.base)
  );
  if (unknownTiers.length > 0) {
    console.warn(
      `\n! These IDs end in an effort word outside the known suffixes (${ANTIGRAVITY_MODEL_SUFFIX_LEVELS.join(", ")}), so they count as unsuffixed. Probe them with agy and extend ANTIGRAVITY_MODEL_SUFFIX_LEVELS:`
    );
    unknownTiers.forEach((family) => console.warn(`    ${family.base}`));
  }
}

/**
 * Replace a `<X>_MODELS` array and its `<X>_MODEL_LABELS` map in
 * ModelConstants.ts with `modelPairs` ([id, label] tuples, in the harness's
 * own order), and report what was added and removed. Used for every harness
 * whose CLI reports its own display labels (Antigravity, Claude, Codex), so
 * the labels are written verbatim instead of derived from the ID.
 */
function writeModelsAndLabels(
  harnessName,
  modelsConstantName,
  labelsConstantName,
  modelPairs
) {
  const content = readFileSync(MODEL_CONSTANTS_PATH, "utf-8");
  const currentIds = parseStringArrayConstant(content, modelsConstantName);

  const modelIds = modelPairs.map(([id]) => id);
  const idEntries = modelIds.map((id) => `  "${id}"`);
  const newIdsBlock = `export const ${modelsConstantName} = [\n${idEntries.join(",\n")},\n] as const`;

  let updatedContent = content.replace(
    new RegExp(
      `export\\s+const\\s+${modelsConstantName}\\s*=\\s*\\[[\\s\\S]*?\\]\\s*as\\s+const`
    ),
    newIdsBlock
  );

  // Prettier writes plain identifiers unquoted; quoting them all is still
  // valid TS, and `npm run format` restores the house style.
  const labelEntries = modelPairs.map(([id, label]) => `  "${id}": "${label}"`);
  const newLabelsBlock = `export const ${labelsConstantName}: Record<string, string> = {\n${labelEntries.join(",\n")},\n}`;

  updatedContent = updatedContent.replace(
    new RegExp(`export\\s+const\\s+${labelsConstantName}[^=]*=\\s*\\{[^}]+\\}`),
    newLabelsBlock
  );
  writeFileSync(MODEL_CONSTANTS_PATH, updatedContent);

  const added = modelIds.filter((id) => !currentIds.includes(id));
  const removed = currentIds.filter((id) => !modelIds.includes(id));

  console.log(
    `\n✓ Updated ${modelsConstantName}/${labelsConstantName} with ${modelPairs.length} models`
  );
  if (added.length > 0) {
    console.log(`  New ${harnessName} models:`);
    added.forEach((id) => console.log(`    + ${id}`));
  }
  if (removed.length > 0) {
    console.log(`  Removed ${harnessName} models:`);
    removed.forEach((id) => console.log(`    - ${id}`));
  }
}

/**
 * Load a compiled module from `out/`. `sync-models:discover` runs
 * `compile-tests` first, so the discovery clients here are the exact code the
 * extension runs, not a copy of their protocol handling.
 */
function requireCompiled(relativePath) {
  const fullPath = resolve(ROOT_DIR, "out", relativePath);
  if (!existsSync(fullPath)) {
    console.error(
      `Missing ${fullPath}. Run 'npm run sync-models:discover', which compiles first.`
    );
    process.exit(1);
  }
  return require(fullPath);
}

/**
 * Discover Claude Code's models from the `initialize` reply of its stream-json
 * control protocol (no turn, no tokens) and write the aliases, with Claude's
 * own labels, into CLAUDE_CLI_MODELS + CLAUDE_CLI_MODEL_LABELS. Pinned
 * versions (`claude-opus-4-6`) come back flagged hidden, as in Claude's own
 * picker, and depend on the account, so they are left to runtime discovery.
 */
async function discoverClaudeFromCli() {
  console.log(
    "\nDiscovering models from Claude Code (initialize request)...\n"
  );
  const { ClaudeModelCatalogClient } = requireCompiled(
    "core/harness/claude/ClaudeModelCatalogClient.js"
  );

  let models;
  try {
    models = await new ClaudeModelCatalogClient().listModels();
  } catch (error) {
    console.error("Failed to query Claude Code:", error.message);
    console.log(
      "\nMake sure Claude Code is installed, signed in and on your PATH."
    );
    process.exit(1);
  }

  console.log(`Claude Code reports ${models.length} models:`);
  models.forEach((m) =>
    console.log(
      `  - "${m.value}" -> "${m.label}"${m.hidden ? " (hidden)" : ""}`
    )
  );

  const aliases = models.filter((m) => !m.hidden);
  if (aliases.length === 0) {
    console.error("Claude Code reported no model aliases");
    process.exit(1);
  }
  writeModelsAndLabels(
    "Claude",
    "CLAUDE_CLI_MODELS",
    "CLAUDE_CLI_MODEL_LABELS",
    aliases.map((m) => [m.value, m.label])
  );
}

/**
 * Discover Codex's models from the app-server's `model/list` and write the
 * ones Codex shows by default, with Codex's own labels, into
 * CODEX_CLI_MODELS + CODEX_CLI_MODEL_LABELS. Hidden models are left to
 * runtime discovery, where they start in the picker's hidden section.
 */
async function discoverCodexFromCli() {
  console.log("\nDiscovering models from Codex (app-server model/list)...\n");
  const { CodexAppServerClient } = requireCompiled(
    "core/harness/codex/CodexAppServerClient.js"
  );

  let models;
  try {
    models = await new CodexAppServerClient().listModels();
  } catch (error) {
    console.error("Failed to query Codex app-server:", error.message);
    console.log("\nMake sure Codex is installed, signed in and on your PATH.");
    process.exit(1);
  }

  console.log(`Codex reports ${models.length} models:`);
  models.forEach((m) =>
    console.log(
      `  - "${m.value}" -> "${m.label}"${m.hidden ? " (hidden)" : ""}`
    )
  );

  const visible = models.filter((m) => !m.hidden);
  if (visible.length === 0) {
    console.error("Codex reported no visible models");
    process.exit(1);
  }
  writeModelsAndLabels(
    "Codex",
    "CODEX_CLI_MODELS",
    "CODEX_CLI_MODEL_LABELS",
    visible.map((m) => [m.value, m.label])
  );
}

// Main
async function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.includes("--check");
  const discover = args.includes("--discover");

  console.log("ctrlyoke Model Sync\n");

  if (discover) {
    await discoverFromCli();
    await discoverAntigravityFromCli();
    await discoverClaudeFromCli();
    await discoverCodexFromCli();
    console.log(
      "\nNext step: Run 'npm run sync-models' to update package.json"
    );
    return;
  }

  try {
    // First, auto-derive the Copilot label map from its model ID array.
    // Claude, Codex and Antigravity labels come verbatim from their CLIs
    // via --discover, so they are not derived here.
    updateDerivedLabels(
      "COPILOT_CLI_MODEL_IDS",
      "COPILOT_CLI_MODEL_LABELS",
      checkOnly
    );

    // Then parse and sync all models to package.json and schema
    const models = parseModelConstants();
    updatePackageJson(models, checkOnly);
    updateSchema(models, checkOnly);
  } catch (error) {
    console.error("Error:", error.message);
    process.exit(1);
  }
}

main();
