# Sonnet 5.5 cache reads are priced at twice the real rate

- **Found:** 2026-12-24 by an agent, while refreshing model pricing for 0.15.0
- **Area:** `src/utils/modelPricingCorrections.json`
- **Resolution:** fixed in this commit

## Symptom

Cost estimates price Sonnet 5.5 cache reads at $0.20 per million tokens. Anthropic's
[pricing page](https://platform.claude.com/docs/en/about-claude/pricing) lists $0.10.

## Steps to Reproduce

1. Call `getModelPricingFromRegistry("claude-cli", "claude-sonnet-5-5")`.
2. `cachedInputPerMTok` is `0.2`, not `0.1`.

Since the 2026-12-24 pricing refresh, the `sonnet` alias resolves to Sonnet 5.6, which has no
correction and is priced correctly at $0.10. Only runs that name Sonnet 5.5 are affected.

## Root Cause

`modelPricingCorrections.json` overrides models.dev's $0.10 because "Anthropic cache reads are 10% of
the $2/M input rate". That rule does not hold for Sonnet 5.5, Sonnet 5.6, Opus 5.5, or Opus 5.6, whose
cache reads cost 5% of the input price. models.dev was right.

## Suggested Fix

Remove the `anthropic` entry, and update the "applies the Sonnet 5.5 bundled cache-read correction" test
in `src/test/unit/ModelPricing.test.ts`. The `github-copilot` entry gives the same reason, so it is
probably wrong too, but check GitHub's own Copilot pricing before removing it. Add a **Fixed** entry to
`CHANGELOG.md`, because the wrong price has shipped since 0.3.0.
