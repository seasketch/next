import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DERIVED_PRODUCT_VERSION,
  isDerivedProductVersion,
  isWithinReplicateOp,
  isZeroPopulationMode,
  isExclusionOp,
  isExclusionCondition,
  isExclusionRule,
  parseExclusionRules,
  isSentinelEffect,
  isSentinelRule,
  parseSentinelRules,
  isDataTableV2Config,
} from "../lib/config.js";

const BAD_PRIMITIVES: unknown[] = [
  null,
  undefined,
  false,
  true,
  0,
  42,
  NaN,
  "",
  "invalid",
  [],
  {},
];

describe("config primitive & enum guards", () => {
  it("validates DerivedProductVersion defensively", () => {
    assert.equal(isDerivedProductVersion(DERIVED_PRODUCT_VERSION.UNCONFIGURED), true);
    assert.equal(isDerivedProductVersion(DERIVED_PRODUCT_VERSION.LEGACY_V1), true);
    assert.equal(isDerivedProductVersion(DERIVED_PRODUCT_VERSION.SPLIT_V2), true);
    for (const v of [null, undefined, -1, 3, "2", {}, []]) {
      assert.equal(isDerivedProductVersion(v), false);
    }
  });

  it("validates WithinReplicateOp defensively", () => {
    assert.equal(isWithinReplicateOp("sum"), true);
    assert.equal(isWithinReplicateOp("mean"), true);
    for (const v of [...BAD_PRIMITIVES, "max", "min", "SUM"]) {
      assert.equal(isWithinReplicateOp(v), false);
    }
  });

  it("validates ZeroPopulationMode defensively", () => {
    assert.equal(isZeroPopulationMode("any_missing_subjects"), true);
    assert.equal(isZeroPopulationMode("filtered_subjects_only"), true);
    for (const v of [...BAD_PRIMITIVES, "all_surveyed", "rows_only"]) {
      assert.equal(isZeroPopulationMode(v), false);
    }
  });

  it("validates SentinelEffect and ExclusionOp defensively", () => {
    assert.equal(isSentinelEffect("zero"), true);
    assert.equal(isSentinelEffect("null"), true);
    for (const v of [...BAD_PRIMITIVES, "exclude", 0]) {
      assert.equal(isSentinelEffect(v), false);
    }

    for (const op of ["in", "notIn", "lt", "lte", "gt", "gte", "between", "isNull", "notNull"]) {
      assert.equal(isExclusionOp(op), true);
    }
    for (const v of [...BAD_PRIMITIVES, "eq", "neq"]) {
      assert.equal(isExclusionOp(v), false);
    }
  });
});

describe("ExclusionCondition and ExclusionRule guards", () => {
  it("rejects null, undefined, non-objects, and malformed conditions", () => {
    for (const v of BAD_PRIMITIVES) {
      assert.equal(isExclusionCondition(v), false);
      assert.equal(isExclusionRule(v), false);
    }
    assert.equal(isExclusionCondition({ column: "", op: "isNull" }), false);
    assert.equal(isExclusionCondition({ column: "method", op: "in", values: [] }), false);
    assert.equal(isExclusionCondition({ column: "method", op: "in", values: [null] }), false);
    assert.equal(isExclusionCondition({ column: "depth", op: "lt" }), false);
    assert.equal(isExclusionCondition({ column: "depth", op: "lt", value: NaN }), false);
    assert.equal(isExclusionCondition({ column: "depth", op: "between", min: 20, max: 10 }), false);
    assert.equal(isExclusionCondition({ column: "depth", op: "between", min: 10 }), false);
    assert.equal(
      isExclusionCondition({ column: "method", op: "isNull", caseInsensitive: "yes" }),
      false
    );
  });

  it("accepts valid conditions and rules across all operators", () => {
    assert.equal(
      isExclusionCondition({
        column: "method",
        op: "in",
        values: ["pa", "PA"],
        caseInsensitive: true,
      }),
      true
    );
    assert.equal(isExclusionCondition({ column: "depth", op: "gte", value: 30 }), true);
    assert.equal(isExclusionCondition({ column: "depth", op: "between", min: 5, max: 30 }), true);
    assert.equal(isExclusionCondition({ column: "notes", op: "isNull" }), true);
    assert.equal(isExclusionCondition({ column: "notes", op: "notNull" }), true);

    const validRule = {
      id: "rule-1",
      label: "Drop presence-only rows",
      conditions: [
        { column: "method", op: "in", values: ["pa"], caseInsensitive: true },
        { column: "abundance", op: "lt", value: 0 },
      ],
    };
    assert.equal(isExclusionRule(validRule), true);
    assert.equal(isExclusionRule({ id: "empty", conditions: [] }), false);
    assert.equal(isExclusionRule({ id: "", conditions: validRule.conditions }), false);
  });

  it("parseExclusionRules filters malformed entries safely", () => {
    assert.deepEqual(parseExclusionRules(null), []);
    assert.deepEqual(parseExclusionRules("not-an-array"), []);
    const parsed = parseExclusionRules([
      null,
      { id: "bad", conditions: [] },
      { id: "ok", conditions: [{ column: "method", op: "in", values: ["PA"] }] },
    ]);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].id, "ok");
  });
});

describe("SentinelRule and DataTableV2Config guards", () => {
  it("validates SentinelRule defensively", () => {
    for (const v of BAD_PRIMITIVES) {
      assert.equal(isSentinelRule(v), false);
    }
    assert.equal(
      isSentinelRule({
        id: "s1",
        label: "No organisms seen",
        column: "classcode",
        values: ["NO_ORG"],
        effect: "zero",
      }),
      true
    );
    assert.equal(
      isSentinelRule({
        id: "s2",
        column: "notes",
        values: ["NO CANOPY, NOT DONE"],
        effect: "null",
        caseInsensitive: true,
      }),
      true
    );
    assert.equal(
      isSentinelRule({ id: "s3", column: "classcode", values: [], effect: "zero" }),
      false
    );
    assert.equal(
      isSentinelRule({ id: "s4", column: "classcode", values: [""], effect: "zero" }),
      false
    );
    assert.equal(
      isSentinelRule({ id: "s5", column: "classcode", values: ["NO_ORG"], effect: "drop" }),
      false
    );

    assert.equal(parseSentinelRules(undefined).length, 0);
    assert.equal(
      parseSentinelRules([
        null,
        { id: "s1", column: "classcode", values: ["NO_ORG"], effect: "zero" },
      ]).length,
      1
    );
  });

  it("validates DataTableV2Config defensively", () => {
    for (const v of BAD_PRIMITIVES) {
      assert.equal(isDataTableV2Config(v), false);
    }

    const valid = {
      joinColumn: "site",
      overlayJoinColumn: "site",
      visualizationColumns: ["count"],
      subjectColumn: "classcode",
      observationDetailColumns: ["sex", "fish_tl"],
      additionalReplicateIdentifiers: ["transect", "zone"],
      replicateLabel: "transect",
      replicateLabelCustom: null,
      withinReplicateOp: "sum",
      zeroPopulationMode: "filtered_subjects_only",
      sentinelRules: [
        { id: "s1", column: "classcode", values: ["NO_ORG"], effect: "zero" },
      ],
      exclusionRules: [
        {
          id: "e1",
          conditions: [{ column: "method", op: "in", values: ["pa"], caseInsensitive: true }],
        },
      ],
      nodataValues: [-88, "NA"],
      temporal: null,
      hiddenFilterColumns: ["site_name_old"],
      requiredFilterColumns: ["classcode"],
      filterColumnLabels: { classcode: "Species" },
    };
    assert.equal(isDataTableV2Config(valid), true);

    // Summary table (subjectColumn: null) is valid
    assert.equal(
      isDataTableV2Config({ ...valid, subjectColumn: null, sentinelRules: [] }),
      true
    );

    // Invalid variants
    assert.equal(isDataTableV2Config({ ...valid, joinColumn: "" }), false);
    assert.equal(isDataTableV2Config({ ...valid, withinReplicateOp: "max" }), false);
    assert.equal(isDataTableV2Config({ ...valid, zeroPopulationMode: "rows_only" }), false);
    assert.equal(isDataTableV2Config({ ...valid, nodataValues: [NaN] }), false);
    assert.equal(isDataTableV2Config({ ...valid, temporal: { bad: true } }), false);
    assert.equal(
      isDataTableV2Config({ ...valid, filterColumnLabels: { a: 123 } }),
      false
    );
  });
});
