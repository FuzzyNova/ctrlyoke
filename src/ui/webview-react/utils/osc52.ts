/**
 * OSC 52 ("manipulate selection data") support for the dashboard terminal.
 *
 * TUIs that draw their own selection (Claude Code with mouse tracking on, vim,
 * tmux) copy by writing `ESC ] 52 ; <targets> ; <base64> BEL` to the terminal
 * instead of through xterm's selection. xterm.js ignores the sequence unless a
 * handler is registered, so without one the copy never reaches the clipboard of
 * the machine the dashboard is open on — only the PTY host's native clipboard,
 * which is a different machine for a remote browser.
 */

/** OSC identifier for clipboard writes. */
export const OSC52_CLIPBOARD_IDENT = 52;

/** Payload a program sends to ask for the clipboard contents (never answered). */
const OSC52_QUERY_PAYLOAD = "?";

/**
 * Decodes the data of an OSC 52 sequence (`<targets>;<base64>`, as xterm hands
 * it to the handler) into the text to copy. Returns null for a clipboard read
 * query, a clear request (empty payload) and malformed data, none of which may
 * touch the local clipboard.
 */
export function decodeOsc52Data(data: string): string | null {
  const separator = data.indexOf(";");
  if (separator < 0) return null;
  const payload = data.slice(separator + 1).trim();
  if (!payload || payload === OSC52_QUERY_PAYLOAD) return null;
  try {
    const binary = atob(payload);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text || null;
  } catch {
    return null;
  }
}
