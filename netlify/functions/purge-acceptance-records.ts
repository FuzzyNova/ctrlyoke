// Daily scheduled function: deletes the terms-acceptance records of checkouts
// that were never paid (PRIVACY.md §8). Scheduled functions run only on the
// production deploy, so this also cleans up the sandbox store that previews use.
import type { StripeMode } from "../../src/license/StripeConstants";
import { acceptanceStore, purgeUnpaidRecords } from "../lib/acceptance-records";

export const config = { schedule: "30 15 * * *" };

const MODES: readonly StripeMode[] = ["live", "sandbox"];

export default async (): Promise<Response> => {
  let failed = false;
  for (const mode of MODES) {
    try {
      const removed = await purgeUnpaidRecords(
        acceptanceStore(mode),
        new Date()
      );
      console.log(
        `purge-acceptance-records: removed ${removed} ${mode} records`
      );
    } catch (err) {
      failed = true;
      console.error(`purge-acceptance-records: ${mode} store failed:`, err);
    }
  }
  return new Response(failed ? "failed" : "OK", { status: failed ? 500 : 200 });
};
