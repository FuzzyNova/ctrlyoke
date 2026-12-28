import { syntaxTree } from "@codemirror/language";
import { RangeSetBuilder, type Extension } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type PluginValue,
  type ViewUpdate,
} from "@codemirror/view";
import { MESSAGE_TYPES } from "@/types/messages";
import { getVsCodeApi, isStandalone } from "@hooks/useVsCodeApi";
import { isWebLinkHref } from "@root/utils/WebLink";
import { PROMPT_MARKDOWN_NODE_NAMES } from "@utils/codemirrorLanguage";

/** Marks a web address the editors' shared link handler can open. */
export const WEB_LINK_CLASS = "cm-web-link";
export const WEB_LINK_HREF_ATTRIBUTE = "data-href";

/**
 * The address to open for a markdown `URL` node's text, or null when it isn't
 * a web or email address (a relative file link, or any other scheme).
 */
export function toWebLinkHref(text: string): string | null {
  const url = text.replace(/^<|>$/g, "");
  if (isWebLinkHref(url)) return url;
  if (/^www\.[^\s]+$/i.test(url)) return `https://${url}`;
  if (/^[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+$/.test(url)) return `mailto:${url}`;
  return null;
}

/**
 * Open a web address outside the dashboard. The VS Code panel has to ask the
 * extension: a webview ignores `window.open`, and forwards an anchor click only
 * when it is a real user click (`event.isTrusted`), never `anchor.click()`.
 */
export function openWebLink(href: string): void {
  if (!isStandalone) {
    getVsCodeApi().postMessage({ type: MESSAGE_TYPES.OPEN_WEB_LINK, href });
    return;
  }
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.target = "_blank";
  anchor.rel = "noreferrer noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

/**
 * The address of the web link drawn at the given client coordinates. It asks
 * the DOM rather than the document position, which also matches a click in the
 * empty space after a link that ends its line.
 */
export function findWebLinkHrefAtCoords(
  view: EditorView,
  x: number,
  y: number
): string | null {
  const link = view.dom.ownerDocument
    .elementFromPoint(x, y)
    ?.closest(`.${WEB_LINK_CLASS}`);
  return link && view.dom.contains(link)
    ? link.getAttribute(WEB_LINK_HREF_ATTRIBUTE)
    : null;
}

function buildWebLinkDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const tree = syntaxTree(view.state);
  let lastTo = -1;
  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from,
      to,
      enter: (node) => {
        if (node.name !== PROMPT_MARKDOWN_NODE_NAMES.URL) return;
        // One node can touch two visible ranges.
        if (node.from < lastTo) return;
        const href = toWebLinkHref(view.state.sliceDoc(node.from, node.to));
        if (!href) return;
        lastTo = node.to;
        builder.add(
          node.from,
          node.to,
          Decoration.mark({
            class: WEB_LINK_CLASS,
            attributes: { [WEB_LINK_HREF_ATTRIBUTE]: href },
          })
        );
      },
    });
  }
  return builder.finish();
}

/**
 * Make the web addresses the markdown language recognizes into link targets.
 * The click itself is handled by `createReferenceLinkHandlerExtension`. The
 * color stays the syntax palette's.
 */
export function createWebLinkExtension(): Extension {
  return [
    ViewPlugin.fromClass(
      class implements PluginValue {
        decorations: DecorationSet;

        constructor(view: EditorView) {
          this.decorations = buildWebLinkDecorations(view);
        }

        update(update: ViewUpdate) {
          // The parser works in slices, so the tree can grow without an edit.
          if (
            update.docChanged ||
            update.viewportChanged ||
            syntaxTree(update.startState) !== syntaxTree(update.state)
          ) {
            this.decorations = buildWebLinkDecorations(update.view);
          }
        }
      },
      { decorations: (plugin) => plugin.decorations }
    ),
    EditorView.baseTheme({
      [`.${WEB_LINK_CLASS}`]: {
        textDecoration: "underline",
        cursor: "pointer",
      },
    }),
  ];
}
