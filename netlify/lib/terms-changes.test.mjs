import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  TERMS_CHANGE_SUMMARIES,
  laterVersions,
  termsChangesSince,
} from "./terms-changes.ts";

const registry = JSON.parse(readFileSync("legal/versions.json", "utf8"));

describe("terms changes", () => {
  it("has a summary for every version Enterprise customers must be told about", () => {
    const missing = laterVersions(registry.versions)
      .map(({ document, version }) => `${document}@${version}`)
      .filter((key) => !TERMS_CHANGE_SUMMARIES[key]);
    assert.deepEqual(
      missing,
      [],
      "Add a summary of the material changes to netlify/lib/terms-changes.ts. The renewal reminder " +
        "must describe them, or the new version does not apply to renewals."
    );
  });

  const versions = [
    { document: "eula", version: "2.5", published: "2026-12-12" },
    { document: "eula", version: "2.6", published: "2027-01-10" },
    { document: "eula", version: "2.7", published: "2027-05-01" },
    { document: "privacy", version: "2.0", published: "2027-06-01" },
    { document: "dpa", version: "1.1", published: "2027-01-10" },
    { document: "dpa", version: "1.2", published: "2028-02-01" },
  ];
  const summaries = { "eula@2.7": "A.", "dpa@1.2": "B." };
  const since = (date) =>
    termsChangesSince(date, versions, registry.documents, summaries).map(
      ({ url, summary }) => [url, summary]
    );

  it("lists only contract documents published since the date", () => {
    assert.deepEqual(since("2027-01-10"), [
      ["https://ctrlyoke.dev/terms/2.7/", "A."],
      ["https://ctrlyoke.dev/dpa/1.2/", "B."],
    ]);
    assert.deepEqual(since("2027-05-02"), [
      ["https://ctrlyoke.dev/dpa/1.2/", "B."],
    ]);
  });

  it("refuses to leave out a change without a summary", () => {
    assert.throws(
      () => termsChangesSince("2027-01-10", versions, registry.documents, {}),
      /eula@2\.7/
    );
  });
});
