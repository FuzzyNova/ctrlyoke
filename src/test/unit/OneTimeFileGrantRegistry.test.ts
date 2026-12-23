import * as assert from "assert";
import * as os from "os";
import * as path from "path";
import { suite, test } from "mocha";
import { OneTimeFileGrantRegistry } from "../../utils/OneTimeFileGrantRegistry";

suite("OneTimeFileGrantRegistry", () => {
  test("covers exactly the granted files until cleared", () => {
    const registry = new OneTimeFileGrantRegistry();
    const folder = path.join(os.tmpdir(), "cy-grants");
    const file = path.join(folder, "note.txt");
    registry.grant(file);

    assert.strictEqual(registry.has(file), true);
    assert.strictEqual(registry.has(folder), false);
    assert.strictEqual(registry.has(path.join(folder, "other.txt")), false);
    assert.strictEqual(registry.has(path.join(file, "child")), false);

    registry.clear();
    assert.strictEqual(registry.has(file), false);
  });
});
