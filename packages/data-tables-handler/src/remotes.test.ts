import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { copySiblingObject, siblingRemote, storedCsvObjectName } from "./remotes";

describe("storedCsvObjectName", () => {
  it("keeps the uploaded basename", () => {
    assert.equal(storedCsvObjectName("Bird counts.csv"), "Bird counts.csv");
    assert.equal(
      storedCsvObjectName("folder/Bird counts.csv"),
      "Bird counts.csv"
    );
  });

  it("avoids names already used by table artifacts", () => {
    assert.equal(storedCsvObjectName("data.parquet"), "original-data.parquet");
    assert.equal(storedCsvObjectName(""), "data.csv");
    assert.equal(storedCsvObjectName("../birds.csv"), "birds.csv");
  });
});

describe("siblingRemote", () => {
  it("replaces data.parquet with a sidecar filename", () => {
    assert.equal(
      siblingRemote(
        "r2://bucket/projects/ca/public/abc/dataTables/u1/data.parquet",
        "organism-search.json"
      ),
      "r2://bucket/projects/ca/public/abc/dataTables/u1/organism-search.json"
    );
  });

  it("rejects remotes that are not data.parquet", () => {
    assert.equal(siblingRemote("r2://bucket/other.parquet", "x.json"), null);
    assert.equal(siblingRemote(null, "x.json"), null);
  });

  it("skips the copy when either remote is not data.parquet", async () => {
    const copied = await copySiblingObject(
      "r2://bucket/other.parquet",
      "r2://bucket/projects/ca/public/abc/dataTables/u1/data.parquet",
      "birds.csv",
      "text/csv",
    );
    assert.equal(copied, false);
  });
});
