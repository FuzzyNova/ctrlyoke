# Coordination notes load remote images (surfaced by rehype-harden 1.1.12)

- **Found:** 2026-12-17 by the 0.13.0 release dependency update (`npm update`)
- **Area:** `src/ui/webview-react/components/output/MarkdownText.tsx`, `ctrlyoke-tools/ReadNotesView.tsx`, `ctrlyoke-tools/PostNoteView.tsx`
- **Resolution:** fixed in this commit

## Symptom

`npm update` moved the transitive `rehype-harden` from 1.1.9 to 1.1.12, and two `ctrlyokeTools.test.tsx` cases failed: a note containing `![x](x)` rendered an `<img src="x">`.

## Root cause

The failing tests only exposed a larger problem that 1.1.9 shared. Streamdown's default hardening allows every image prefix (`allowedImagePrefixes: ["*"]`, `allowDataImages: true`), and the webview CSP allows `img-src https: data:`. Probing both versions with streamdown's options showed that `![](https://host/p.png?x=1)`, `data:` images, and reference-style images render in 1.1.9 and 1.1.12 alike. The only differences were:

- a bare relative URL such as `x` passes in 1.1.12 and was blocked in 1.1.9;
- a protocol-relative `//host/p.png` is blocked in 1.1.12, and 1.1.9 rewrote it to `/p.png`.

So an agent that posts a note could make the dashboard send a request to a server it chose, with data in the URL, as soon as the note rendered.

## Fix

`MarkdownText` has a `blockImages` prop that replaces every `<img>` with an inert "Image not shown" label. `PostNoteView` and `ReadNotesView` set it. The guarantee no longer depends on `rehype-harden`, and the lockfile hold on 1.1.9 is gone. Tests in `MarkdownText.test.tsx` cover relative, `https:`, `data:`, and raw-HTML images.

## Not covered

Ordinary AI replies in the output pane and `read_output` results still render images. That is a separate policy decision.
