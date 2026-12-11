import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  translateV1ExclusionRules,
  translateV1SentinelRules,
  translateV1ToV2Config,
  translateV1WithinReplicateOp,
  translateV1ZeroPopulationMode,
} from "../lib/v1Translate.js";

describe("translateV1ToV2Config", () => {
  it("translates rows_only + mean size table (Invertebrate Size)", () => {
    const cfg = translateV1ToV2Config({
      joinColumn: "site",
      overlayJoinColumn: "site",
      visualizationColumns: ["size"],
      subjectColumn: "classcode",
      additionalReplicateIdentifiers: ["transect", "zone"],
      replicateLabel: "custom",
      replicateLabelCustom: "transect",
      coverageMode: "rows_only",
      withinReplicateOperations: { size: "mean", count: "mean" },
    });
    assert.equal(cfg.withinReplicateOp, "mean");
    assert.equal(cfg.zeroPopulationMode, "filtered_subjects_only");
    assert.deepEqual(cfg.sentinelRules, []);
    assert.deepEqual(cfg.exclusionRules, []);
  });

  it("translates all_surveyed + effort markers + excluded values + nodata (Estuaries Seine)", () => {
    const cfg = translateV1ToV2Config({
      joinColumn: "estuaryname",
      overlayJoinColumn: "name",
      visualizationColumns: ["abundance"],
      subjectColumn: "scientificname",
      additionalReplicateIdentifiers: ["netreplicate", "stationno"],
      coverageMode: "all_surveyed",
      withinReplicateOperations: { abundance: "sum" },
      effortMarkerValues: ["Not recorded"],
      excludedValues: { method: ["pa", "PA"] },
      nodataValues: [-88],
    });
    assert.equal(cfg.withinReplicateOp, "sum");
    assert.equal(cfg.zeroPopulationMode, "any_missing_subjects");
    assert.deepEqual(cfg.sentinelRules, [
      {
        id: "v1-effort-markers",
        label: "Empty-survey codes",
        column: "scientificname",
        values: ["Not recorded"],
        effect: "zero",
      },
    ]);
    assert.deepEqual(cfg.exclusionRules, [
      {
        id: "v1-exclude-method",
        label: "Exclude method",
        conditions: [{ column: "method", op: "in", values: ["pa", "PA"] }],
      },
    ]);
    assert.deepEqual(cfg.nodataValues, [-88]);
  });

  it("handles null/empty v1 fields defensively", () => {
    assert.equal(translateV1WithinReplicateOp(null, []), "sum");
    assert.equal(translateV1ZeroPopulationMode(undefined), "any_missing_subjects");
    assert.deepEqual(translateV1SentinelRules(null, ["NO_ORG"]), []);
    assert.deepEqual(translateV1ExclusionRules({ empty: [] }), []);
  });
});
