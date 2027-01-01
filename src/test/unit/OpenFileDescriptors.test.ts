import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { suite, test } from "mocha";
import {
  closeOpenFiles,
  listOpenFiles,
  type DescriptorOperations,
} from "../../utils/OpenFileDescriptors";

suite("OpenFileDescriptors", () => {
  test("closes the files opened since start, and nothing else", () => {
    const closed: number[] = [];
    const operations: DescriptorOperations = {
      list: () => [0, 1, 2, 3, 4, 5, 6, 7],
      isFile: (descriptor) => {
        // 6 was the listing's own descriptor; 5 is a socket.
        if (descriptor === 6) throw new Error("EBADF");
        return descriptor !== 5;
      },
      close: (descriptor) => {
        closed.push(descriptor);
        if (descriptor === 4) throw new Error("EBADF");
      },
    };

    closeOpenFiles(new Set([3]), operations);

    assert.deepStrictEqual(closed, [4, 7]);
  });

  test("lists a file this process has open", function () {
    if (process.platform === "win32") this.skip();
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "cy-descriptors-"));
    const descriptor = fs.openSync(path.join(folder, "open.txt"), "w");
    try {
      assert.ok(listOpenFiles().includes(descriptor));
    } finally {
      fs.closeSync(descriptor);
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
});
