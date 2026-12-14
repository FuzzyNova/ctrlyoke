import * as assert from "assert";
import { CLI_EVENT_TYPES } from "../../types/DashboardConstants";
import {
  historyEventKindForCliEventType,
  STRUCTURAL_CLI_EVENT_TYPES,
} from "../../utils/HistoryEventKinds";

suite("History event kinds", () => {
  test("classifies every rendered CLI event", () => {
    for (const type of Object.values(CLI_EVENT_TYPES)) {
      if (type === CLI_EVENT_TYPES.CONTEXT_WINDOW_SYNC) continue;
      assert.ok(
        historyEventKindForCliEventType(type) ||
          STRUCTURAL_CLI_EVENT_TYPES.includes(type),
        `Unclassified event: ${type}`
      );
    }
  });
});
