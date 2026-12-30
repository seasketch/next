import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  encodeSiteOccupancy,
  siteOccupancyBit,
  siteOccupancyIndex,
} from "../lib/siteOccupancy.js";

describe("site occupancy codec", () => {
  it("round-trips empty, sparse, and dense occupancy", () => {
    for (const flags of [
      [],
      [false, false, false],
      [true, false, true, false, true, true, false, false, true],
      Array.from({ length: 393 }, (_, i) => i % 7 === 0),
    ]) {
      const encoded = encodeSiteOccupancy(flags);
      for (let i = 0; i < flags.length; i++) {
        assert.equal(siteOccupancyBit(encoded, i), flags[i]);
      }
      assert.equal(siteOccupancyBit(encoded, flags.length), false);
      assert.equal(siteOccupancyBit(encoded, -1), false);
    }
  });

  it("indexes join keys in the stored occupancy order", () => {
    const keys = ["MID_B", "NORTH_A", "SOUTH_C"];
    const index = siteOccupancyIndex(keys);
    assert.equal(index.get("NORTH_A"), 1);
    assert.equal(index.get("MISSING"), undefined);
  });
});
