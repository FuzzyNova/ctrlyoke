/**
 * Antigravity bakes the reasoning effort into its model IDs
 * (`gemini-4-neon-high`). A "family" is the base ID (`gemini-4-neon`) with the
 * levels its suffixed IDs carry; `agy --model <base> --effort <level>` accepts
 * the base ID (probed with agy 1.6.1, 2026-12-18). An ID with no suffix
 * (`gemini-pro-orchestrator`) is its own family with no levels, and agy fails
 * the launch when it is given any `--effort`.
 *
 * Lives here rather than in `ModelConstants.ts` because
 * `sync-models:discover` rewrites that file wholesale. Webview-safe: no
 * imports beyond types.
 */

import type { CapabilitiesModel } from "../types/CapabilitiesTypes";

/** Effort tiers agy puts in a model ID's suffix, in the harness's level order. */
export const ANTIGRAVITY_MODEL_SUFFIX_LEVELS = [
  "low",
  "medium",
  "high",
  "xhigh",
] as const;

const ANTIGRAVITY_MODEL_SUFFIX = new RegExp(
  `^(.+)-(${ANTIGRAVITY_MODEL_SUFFIX_LEVELS.join("|")})$`
);

/** A display label's trailing tier, as in "Gemini 4 Neon (High)". */
const ANTIGRAVITY_LABEL_TIER = new RegExp(
  `\\s*\\((?:${ANTIGRAVITY_MODEL_SUFFIX_LEVELS.join("|")})\\)\\s*$`,
  "i"
);

/** The base ID and effort of an Antigravity model ID with an effort suffix. */
export function splitAntigravityModelEffort(
  model: string | undefined
): { base: string; effort: string } | undefined {
  const match = model ? ANTIGRAVITY_MODEL_SUFFIX.exec(model) : null;
  return match ? { base: match[1], effort: match[2] } : undefined;
}

export interface AntigravityModelFamily {
  /** The ID `--model` takes beside `--effort`; the ID itself when unsuffixed. */
  base: string;
  /** Levels the family's suffixed IDs carry, low to high. Empty: none offered. */
  levels: string[];
  /** The first ID seen for the family, for label lookup. */
  firstId: string;
}

/** Group model IDs into families, in first-appearance order. */
export function groupAntigravityModelFamilies(
  ids: readonly string[]
): AntigravityModelFamily[] {
  const families = new Map<string, AntigravityModelFamily>();
  for (const id of ids) {
    const split = splitAntigravityModelEffort(id);
    const base = split?.base ?? id;
    let family = families.get(base);
    if (!family) {
      family = { base, levels: [], firstId: id };
      families.set(base, family);
    }
    if (split && !family.levels.includes(split.effort)) {
      family.levels.push(split.effort);
    }
  }
  for (const family of families.values()) {
    family.levels.sort(
      (a, b) =>
        ANTIGRAVITY_MODEL_SUFFIX_LEVELS.indexOf(
          a as (typeof ANTIGRAVITY_MODEL_SUFFIX_LEVELS)[number]
        ) -
        ANTIGRAVITY_MODEL_SUFFIX_LEVELS.indexOf(
          b as (typeof ANTIGRAVITY_MODEL_SUFFIX_LEVELS)[number]
        )
    );
  }
  return [...families.values()];
}

/**
 * One picker entry per family. The label is the family's first label with its
 * effort tier removed ("Gemini 4 Neon (High)" -> "Gemini 4 Neon"). `reasoningEfforts`
 * is always set: `[]` means the model offers no levels, not that they are unknown.
 */
export function antigravityFamilyModelOptions(
  ids: readonly string[],
  labelFor: (id: string) => string
): CapabilitiesModel[] {
  return groupAntigravityModelFamilies(ids).map((family) => ({
    value: family.base,
    label:
      family.levels.length > 0
        ? labelFor(family.firstId).replace(ANTIGRAVITY_LABEL_TIER, "")
        : labelFor(family.firstId),
    reasoningEfforts: [...family.levels],
  }));
}
