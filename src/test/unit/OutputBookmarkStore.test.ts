import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, test, setup, teardown } from "mocha";
import {
  OutputBookmarkStore,
  MalformedOutputBookmarksFileError,
  OutputBookmarkLimitError,
} from "../../core/orchestration/OutputBookmarkStore";
import type { OutputBookmarkAnchor } from "../../types/OutputBookmarkTypes";
import {
  OUTPUT_BOOKMARKS_MAX_ENTRIES,
  OUTPUT_BOOKMARKS_READ_STATUS,
  readOutputBookmarksFile,
} from "../../utils/OutputBookmarksFile";
import {
  RunSecretRedactor,
  secretRedactionService,
} from "../../utils/SecretRedactionService";
import { removeTempDir } from "../helpers/tempWorkspace";

const anchor = (sequence: number, snippet = "event"): OutputBookmarkAnchor => ({
  sequence,
  eventIndex: 0,
  eventType: "text",
  snippet,
});

suite("OutputBookmarkStore", () => {
  let dir: string;
  let file: string;
  let unregister: (() => void) | undefined;

  setup(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-bookmarks-"));
    file = path.join(dir, "bookmarks.json");
  });

  teardown(async () => {
    unregister?.();
    unregister = undefined;
    await removeTempDir(dir);
  });

  test("refuses a bookmark past the limit and keeps the file as it was", async () => {
    const full = {
      schemaVersion: 1,
      bookmarks: Array.from(
        { length: OUTPUT_BOOKMARKS_MAX_ENTRIES },
        (_, i) => ({
          id: `b${i}`,
          anchor: anchor(i),
          color: "orange",
          createdAt: 1,
        })
      ),
    };
    await fs.writeFile(file, JSON.stringify(full));
    const store = new OutputBookmarkStore(file);
    await assert.rejects(
      store.add({ anchor: anchor(OUTPUT_BOOKMARKS_MAX_ENTRIES) }),
      OutputBookmarkLimitError
    );
    assert.deepStrictEqual(JSON.parse(await fs.readFile(file, "utf8")), full);
  });

  test("adds, updates, and removes bookmarks through a round trip", async () => {
    const store = new OutputBookmarkStore(file);
    const added = await store.add({ anchor: anchor(1), name: "first" });
    assert.strictEqual(added.length, 1);
    assert.deepStrictEqual(await readOutputBookmarksFile(file), {
      status: OUTPUT_BOOKMARKS_READ_STATUS.OK,
      file: { schemaVersion: 1, bookmarks: added },
    });
    const updated = await store.update(added[0].id, {
      name: "renamed",
      color: "purple",
    });
    assert.strictEqual(updated[0].name, "renamed");
    assert.strictEqual(updated[0].color, "purple");
    assert.deepStrictEqual(await store.remove(added[0].id), []);
  });

  test("a long multi-byte name is cut to what the reader accepts", async () => {
    const added = await new OutputBookmarkStore(file).add({
      anchor: anchor(1),
      name: "\u{1F516}".repeat(80),
    });
    const result = await readOutputBookmarksFile(file);
    assert.strictEqual(result.status, OUTPUT_BOOKMARKS_READ_STATUS.OK);
    if (result.status === OUTPUT_BOOKMARKS_READ_STATUS.OK)
      assert.deepStrictEqual(result.file.bookmarks, added);
    assert.strictEqual(added[0].name, "\u{1F516}".repeat(40));
  });

  test("concurrent adds from separate stores both survive", async () => {
    const first = new OutputBookmarkStore(file);
    const second = new OutputBookmarkStore(file);
    await Promise.all([
      first.add({ anchor: anchor(1) }),
      second.add({ anchor: anchor(2) }),
    ]);
    const result = await readOutputBookmarksFile(file);
    assert.strictEqual(result.status, OUTPUT_BOOKMARKS_READ_STATUS.OK);
    if (result.status === OUTPUT_BOOKMARKS_READ_STATUS.OK)
      assert.deepStrictEqual(
        result.file.bookmarks.map((item) => item.anchor.sequence).sort(),
        [1, 2]
      );
  });

  test("newer format is read-only and malformed files are preserved", async () => {
    await fs.writeFile(
      file,
      JSON.stringify({ schemaVersion: 2, bookmarks: [] })
    );
    assert.strictEqual(
      (await readOutputBookmarksFile(file)).status,
      OUTPUT_BOOKMARKS_READ_STATUS.NEWER
    );
    await assert.rejects(() =>
      new OutputBookmarkStore(file).add({ anchor: anchor(1) })
    );
    assert.strictEqual(
      JSON.parse(await fs.readFile(file, "utf8")).schemaVersion,
      2
    );
    await fs.writeFile(file, "not json");
    assert.strictEqual(
      (await readOutputBookmarksFile(file)).status,
      OUTPUT_BOOKMARKS_READ_STATUS.MALFORMED
    );
    await assert.rejects(
      () => new OutputBookmarkStore(file).remove("missing"),
      MalformedOutputBookmarksFileError
    );
    assert.strictEqual(await fs.readFile(file, "utf8"), "not json");
  });

  test("drops invalid entries, duplicate ids, and entries after the cap", async () => {
    const valid = {
      id: "same",
      anchor: anchor(1),
      color: "orange",
      createdAt: 1,
    };
    await fs.writeFile(
      file,
      JSON.stringify({
        schemaVersion: 1,
        bookmarks: [
          valid,
          { ...valid, anchor: { ...anchor(2), eventType: "unknown" } },
          { ...valid, id: "bad-color", color: "unknown" },
          {
            ...valid,
            id: "bad-anchor",
            anchor: { ...anchor(3), eventIndex: -1 },
          },
          { ...valid, id: "same", anchor: anchor(3) },
          { ...valid, id: "long", name: "x".repeat(81) },
          ...Array.from({ length: 510 }, (_, index) => ({
            ...valid,
            id: `id-${index}`,
            anchor: anchor(index + 4),
          })),
        ],
      })
    );
    const result = await readOutputBookmarksFile(file);
    assert.strictEqual(result.status, OUTPUT_BOOKMARKS_READ_STATUS.OK);
    if (result.status === OUTPUT_BOOKMARKS_READ_STATUS.OK) {
      assert.strictEqual(result.file.bookmarks.length, 500);
      assert.deepStrictEqual(result.file.bookmarks[0].anchor, anchor(1));
      assert.ok(!result.file.bookmarks.some((item) => item.id === "long"));
    }
  });

  test("returns existing bookmark for the same event anchor", async () => {
    const store = new OutputBookmarkStore(file);
    const first = await store.add({ anchor: anchor(8), name: "one" });
    const duplicate = await store.add({
      anchor: { ...anchor(8), snippet: "changed" },
      name: "two",
    });
    assert.deepStrictEqual(duplicate, first);
  });

  test("redacts secrets in names and snippets before applying length limits", async () => {
    const redactor = new RunSecretRedactor();
    redactor.addResolvedValues({ token: "secret-value" });
    unregister = secretRedactionService.register(redactor);
    const name = `${"x".repeat(78)}secret-value`;
    const store = new OutputBookmarkStore(file);
    const added = await store.add({
      anchor: anchor(9, `prefix secret-value ${"y".repeat(130)}`),
      name,
    });
    assert.ok(!added[0].name?.includes("secret-value"));
    assert.ok((added[0].name?.length ?? 0) <= 80);
    assert.ok(!added[0].anchor.snippet?.includes("secret-value"));
    assert.ok((added[0].anchor.snippet?.length ?? 0) <= 120);
  });

  test("does not create a missing run directory", async () => {
    const missing = path.join(dir, "missing", "bookmarks.json");
    assert.deepStrictEqual(
      await new OutputBookmarkStore(missing).add({ anchor: anchor(1) }),
      []
    );
    await assert.rejects(() => fs.stat(path.dirname(missing)), {
      code: "ENOENT",
    });
  });
});
