# Editor Support Follow-ups

**Status:** Open (split out 2026-12-29 from
[`EDITOR_SUPPORT_PLAN.md`](../implemented/EDITOR_SUPPORT_PLAN.md), which keeps the
research, the architecture for new plugins, and the reasoning).

## JetBrains plugin (large, gated on demand)

Start only when several users ask for it, or when people using the browser
workflow say the missing integration stops them, and only after
[`BACKGROUND_WORKSPACE_HOST_PLAN.md`](BACKGROUND_WORKSPACE_HOST_PLAN.md) has
shipped. Write a separate plan first, beginning with a spike on JCEF keyboard
and focus behavior in the embedded terminal, remote development, and which IDEs
one build covers. Visual Studio stays behind it
([`VISUAL_STUDIO_EXTENSION_PLAN.md`](VISUAL_STUDIO_EXTENSION_PLAN.md)).

## Small items

- Demand data point: send the Zed user the browser workflow instructions and see
  whether they keep using ctrlyoke.
- Decide which editors, if any, get tested before every release.
- Add a Zed task for `npx ctrlyoke server --open` to the installation guide once
  someone has tested it.

## Revisit when

- Zed ships custom panels or webviews for extensions
  ([issue #21208](https://github.com/zed-industries/zed/issues/21208)).
