import * as assert from "assert";
import { suite, test } from "mocha";
import { decodeGitPath } from "../../utils/GitPath";

suite("GitPath", () => {
  suite("decodeGitPath", () => {
    test("decodes octal UTF-8 escapes", () => {
      assert.strictEqual(decodeGitPath('"caf\\303\\251.txt"'), "café.txt");
    });

    test("decodes simple C escapes", () => {
      assert.strictEqual(decodeGitPath('"a\\tb\\n\\\\\\\"c"'), 'a\tb\n\\"c');
    });

    test("passes through unquoted paths", () => {
      assert.strictEqual(decodeGitPath("plain/😀.txt"), "plain/😀.txt");
    });

    test("keeps raw astral characters inside quoted paths", () => {
      assert.strictEqual(
        decodeGitPath('"say \\\"hi\\\" 😀.txt"'),
        'say "hi" 😀.txt'
      );
    });
  });
});
