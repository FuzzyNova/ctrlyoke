# Headless Server First Run Follow-ups

**Status:** Open (split out 2026-12-29 from
[`HEADLESS_SERVER_FIRST_RUN_PLAN.md`](../implemented/HEADLESS_SERVER_FIRST_RUN_PLAN.md)).

## Test the CLI restart rollback

`restartServer` in `src/platform/NodeHostServices.ts` starts the previous
settings again when the new ones can't start, so a headless machine is never
left without a server. Nothing under `src/test` covers it, although the plan
(§6g) asked for it.

Cover: a restart whose new settings fail to bind brings the old server back with
the old token, calls `onRestartFailed`, and reports the error.
