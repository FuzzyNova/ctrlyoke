import * as assert from "assert";
import { CLI_EVENT_TYPES } from "../../types/DashboardConstants";
import {
  isPagedStructuredEventType,
  RUN_VIEW_STUB_FIELDS,
} from "../../utils/RunViewPaging";

suite("RunViewPaging", () => {
  test("pages exactly the always-placeholdered structured types", () => {
    const paged = [
      CLI_EVENT_TYPES.TOOL_CALL,
      CLI_EVENT_TYPES.TOOL_RESULT,
      CLI_EVENT_TYPES.BASH_COMMAND,
      CLI_EVENT_TYPES.FILE_EDIT,
      CLI_EVENT_TYPES.FILE_WRITE,
      CLI_EVENT_TYPES.FILE_READ,
      CLI_EVENT_TYPES.FILE_DELETE,
      CLI_EVENT_TYPES.MCP_TOOL_CALL,
    ];
    assert.deepStrictEqual(
      Object.keys(RUN_VIEW_STUB_FIELDS).sort(),
      [...paged].sort()
    );
    for (const type of Object.values(CLI_EVENT_TYPES)) {
      assert.strictEqual(
        isPagedStructuredEventType(type),
        paged.includes(type as (typeof paged)[number]),
        type
      );
    }
  });
});
