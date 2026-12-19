import * as assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sameOrganismConfigForReuse } from "./compileV2";

describe("sameOrganismConfigForReuse", () => {
  it("matches identical column/role mappings regardless of role key order", () => {
    const prev = {
      column: "classcode",
      classJoinColumn: "classcode",
      roles: {
        classcode: "code",
        sci_name: "scientificName",
        common: "commonName",
      },
      counts: { total: 187, worms: 180 },
    };
    const next = {
      column: "classcode",
      classJoinColumn: "classcode",
      roles: {
        common: "commonName",
        classcode: "code",
        sci_name: "scientificName",
      },
    };
    assert.equal(sameOrganismConfigForReuse(prev, next, "classcode"), true);
  });

  it("returns false when subject column changes", () => {
    const prev = { column: "classcode", roles: { classcode: "code" } };
    const next = { column: "species", roles: { species: "code" } };
    assert.equal(sameOrganismConfigForReuse(prev, next, "species"), false);
  });

  it("returns false when roles or classJoinColumn change", () => {
    const prev = {
      column: "classcode",
      classJoinColumn: "code_a",
      roles: { classcode: "code" },
    };
    const next = {
      column: "classcode",
      classJoinColumn: "code_b",
      roles: { classcode: "code" },
    };
    assert.equal(sameOrganismConfigForReuse(prev, next, "classcode"), false);

    const changedRoles = {
      column: "classcode",
      classJoinColumn: "code_a",
      roles: { classcode: "code", genus: "genus" },
    };
    assert.equal(
      sameOrganismConfigForReuse(prev, changedRoles, "classcode"),
      false,
    );
  });

  it("handles null, undefined, and non-object inputs defensively", () => {
    assert.equal(sameOrganismConfigForReuse(null, {}, "classcode"), false);
    assert.equal(sameOrganismConfigForReuse({}, undefined, "classcode"), false);
    assert.equal(sameOrganismConfigForReuse("bad", "bad", "classcode"), false);
    assert.equal(
      sameOrganismConfigForReuse(
        { column: "classcode", roles: {} },
        { column: "classcode", roles: {} },
        "",
      ),
      false,
    );
  });
});
