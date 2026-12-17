# rehype-harden 1.1.12 renders relative-URL images in untrusted markdown

- **Found:** 2026-12-17 by the 0.13.0 release dependency update (`npm update`)
- **Area:** `src/ui/webview-react/components/output/MarkdownText.tsx` (streamdown), `ReadNotesView.tsx`, `PostNoteView.tsx`
- **Severity:** low

## Symptom

`npm update` moved the transitive `rehype-harden` from 1.1.9 to 1.1.12 (streamdown 2.8.2 and 2.8.3 both accept it). With 1.1.12, markdown such as `![x](x)` in an untrusted coordination note renders an `<img src="x">`. With 1.1.9 the image is blocked. Two tests in `test/components/output/ctrlyokeTools.test.tsx` fail on it: `parses read_notes results, falls back for invalid/error results, and safely renders untrusted markdown` and `renders a note from its result alone as safe markdown with an untrusted marker`.

## Current handling

`package-lock.json` holds `rehype-harden` at 1.1.9 (the 0.13.0 release commit says so). `package.json` has no override, so a fresh `npm update` moves it again.

## Fix

Stop relying on streamdown's default hardening for untrusted content: pass `allowedImagePrefixes` (or `components.img`) from `MarkdownText` so notes never render images, whatever `rehype-harden` does with relative URLs. Then drop the lockfile hold by running `npm update rehype-harden`.
