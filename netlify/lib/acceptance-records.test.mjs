import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  acceptanceRecordKey,
  deleteAcceptanceRecord,
  loadAcceptanceRecord,
  purgeUnpaidRecords,
  saveAcceptanceRecord,
} from "./acceptance-records.ts";

function memoryStore() {
  const entries = new Map();
  return {
    entries,
    setJSON: async (key, value) => entries.set(key, JSON.stringify(value)),
    get: async (key) => JSON.parse(entries.get(key) ?? "null"),
    delete: async (key) => void entries.delete(key),
    list: async () => ({ blobs: [...entries.keys()].map((key) => ({ key })) }),
  };
}

const seconds = (iso) => Date.parse(iso) / 1000;
const session = { id: "cs_test_1", created: seconds("2026-12-21T23:59:59Z") };
const record = { schemaVersion: 1, product: "pro" };

describe("acceptance records", () => {
  it("round-trips a record and deletes it", async () => {
    const store = memoryStore();
    await saveAcceptanceRecord(store, session, record);
    assert.equal(acceptanceRecordKey(session), "2026-12-21/cs_test_1");
    assert.deepEqual(await loadAcceptanceRecord(store, session), record);
    await deleteAcceptanceRecord(store, session);
    assert.equal(await loadAcceptanceRecord(store, session), null);
  });

  it("purges only checkouts older than 28 days", async () => {
    const store = memoryStore();
    const old = { id: "cs_old", created: seconds("2026-11-22T12:00:00Z") };
    const recent = { id: "cs_new", created: seconds("2026-11-24T12:00:00Z") };
    await saveAcceptanceRecord(store, old, record);
    await saveAcceptanceRecord(store, recent, record);
    const removed = await purgeUnpaidRecords(
      store,
      new Date("2026-12-21T15:30:00Z")
    );
    assert.equal(removed, 1);
    assert.deepEqual([...store.entries.keys()], ["2026-11-24/cs_new"]);
  });
});
