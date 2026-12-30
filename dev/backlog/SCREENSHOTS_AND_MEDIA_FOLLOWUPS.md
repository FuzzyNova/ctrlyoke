# Screenshots and Media Follow-ups

**Status:** Open (split out 2026-12-29).

What is left of
[`SCREENSHOTS_AND_MEDIA_PLAN.md`](../implemented/SCREENSHOTS_AND_MEDIA_PLAN.md)
and
[`MEDIA_CAPTURE_AUTOMATION_PLAN.md`](../implemented/MEDIA_CAPTURE_AUTOMATION_PLAN.md).
Those keep the capture setup, per-shot prep notes, and pipeline design; `#` and
`D` numbers below refer to them.

## Stale text (fix first)

- `README.md` and `scripts/npm-package/README.md` still describe the demo GIF as
  "A six-step workflow…". It now shows a single conversation.
- The landing hero video's `label` in `landing/src/pages/index.astro` describes
  only the multi-step workflow.

## Slot existing assets

- #9 prompt editor video in `docs/workflows/context-files.md`.
- #14 "visual or YAML" video in `docs/workflows/yaml-format.md`.
- #13a (`walkthrough-open-panel-*`) at the top of
  `docs/workflows/properties-panel.md`.

## New docs shots

- D9: the walkthrough page (`<!-- SHOT D9 -->` in
  `docs/guide/installation.md`).
- D19: footer usage chip and pre-run near-limit warning in
  `docs/guide/usage-and-stats.md`. The demo project's `docs-quota-warmup` then
  `docs-quota` workflows reproduce the warning.
- D20: the editor context menu in `docs/guide/concepts.md#context-references`.

## Phone session

One session with a real iPhone. Follow `media/phone/SHOOTING_SCRIPT.md`, then
pick the times (`from`, `to`, `at`, and `sync` in `media/phone/*.json`), render
with `npm run media -- phone`, and slot the results.

- Retake the landing take-control video (`ctrlyoke-take-control-1080p.mp4`, from
  2026-09-11). It shows the old header and has no poster or AV1 version.
- #7: phone prompt editor clip.
- #10: iPhone stills and the edit-and-commit clip.
- D14: mobile terminal control bar in `docs/guide/terminal.md`.

`media/lib/phone.ts` encodes with `libwebp_anim` and has no fallback, so check
that the machine's ffmpeg has it before processing footage on a Mac.

## Dropped

Not worth the effort unless a page comes to need them: #2 theme composite, #3
desktop and mobile still, annotated iOS stills, D10 paste GIF, D17 commit message
button, D28 activated machines list, and #4/#5 on the landing page (a usage card
is tracked in [`MARKETING_IMPROVEMENTS.md`](MARKETING_IMPROVEMENTS.md)).
