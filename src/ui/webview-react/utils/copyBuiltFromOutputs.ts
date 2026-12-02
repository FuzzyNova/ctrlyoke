import type { CliOutput } from "@/types/cliEvents";
import { USER_FEEDBACK_SEVERITY } from "@root/types/DashboardConstants";
import { getErrorMessage } from "@root/utils/ErrorUtils";
import { writeClipboardText, writeClipboardTextDeferred } from "./clipboard";
import { WebviewLog } from "./logger";
import { notifyUser } from "./notifyUser";
import {
  fillOutputFromPages,
  hasStubbedBodies,
  loadBodiesFor,
} from "./runViewBodies";
import { reportRunViewBodiesFailure } from "./runViewPageLoader";

export type OutputResolver = (output: CliOutput) => CliOutput;
export const KEEP_OUTPUT: OutputResolver = (output) => output;

const CLIPBOARD_FAILURE_MESSAGE = "Could not copy to the clipboard. Try again.";

/** Tells the user a clipboard write that had text to write was refused. */
export function reportClipboardWriteFailure(): void {
  notifyUser(CLIPBOARD_FAILURE_MESSAGE, USER_FEEDBACK_SEVERITY.ERROR);
}

/**
 * Copies text built from CLI outputs. Outputs of a paged run view hold stubs
 * in place of tool-call, command and file bodies, so when any of the outputs
 * `build` reads is stubbed their pages are loaded first and `build` runs on the
 * filled outputs; a stub is never copied as if it were the content. `build`
 * receives the resolver to apply to every output it reads (it is called once
 * to learn which outputs those are). An unpaged run copies synchronously, as
 * before.
 *
 * Call it synchronously from the click handler: the paged path starts the
 * clipboard write inside the gesture with a promise for the text, because
 * the user activation a clipboard write needs expires during the page wait.
 * A failed page load reports that error and writes nothing; a refused
 * clipboard write is reported separately.
 */
export async function copyBuiltFromOutputs(
  build: (resolve: OutputResolver) => string | undefined
): Promise<void> {
  const read: CliOutput[] = [];
  build((output) => {
    read.push(output);
    return output;
  });
  if (!hasStubbedBodies(read)) {
    const text = build(KEEP_OUTPUT);
    if (text) await writeClipboardText(text);
    return;
  }
  let produced = false;
  const text = loadBodiesFor(read).then(
    ({ pages }) => {
      const built = build((output) => fillOutputFromPages(output, pages));
      produced = !!built;
      return built;
    },
    (error: unknown) => {
      WebviewLog.warn(
        `[RunViewPaging] copy could not load bodies: ${getErrorMessage(error)}`
      );
      reportRunViewBodiesFailure();
      return null;
    }
  );
  const written = await writeClipboardTextDeferred(text);
  if (!written && produced) reportClipboardWriteFailure();
}
