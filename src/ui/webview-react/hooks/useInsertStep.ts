import { insertStepAndWait } from "@utils/insertStepAndWait";

export type { InsertStepRequest } from "@utils/insertStepAndWait";

/** The Add step menu's insert-and-wait (`insertStepAndWait`), as a hook. */
export function useInsertStep() {
  return insertStepAndWait;
}
