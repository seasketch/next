import { describe, expect, it } from "@jest/globals";
import { DataTablesColumnStats, GeostatsAttribute } from "@seasketch/geostats-types";
import {
  columnRowDenominator,
  computeColumnNullStats,
  extractSecondarySubjectColumns,
  isV2ColumnStatsMeta,
  orderColumnsForRoleTable,
  resolveColumnRole,
  sampleCategoricalValues,
} from "./columnRoleMetadata";

function makeStats(
  columns: GeostatsAttribute[],
  rowCount = 1000,
  v2?: unknown
): DataTablesColumnStats {
  const base: DataTablesColumnStats = {
    table: "test.csv",
    rowCount,
    columns,
    join: {
      column: "site",
      overlayAttribute: "site",
      matchRate: 1,
      matchedRows: rowCount,
      unmatchedRows: 0,
      unmatchedOverlayValues: 0,
    },
  };
  if (v2 !== undefined) {
    return Object.assign(base, { v2 });
  }
  return base;
}

describe("columnRoleMetadata", () => {
  describe("isV2ColumnStatsMeta", () => {
    it("rejects null, undefined, primitives, arrays, and partial objects", () => {
      expect(isV2ColumnStatsMeta(null)).toBe(false);
      expect(isV2ColumnStatsMeta(undefined)).toBe(false);
      expect(isV2ColumnStatsMeta("v2")).toBe(false);
      expect(isV2ColumnStatsMeta(42)).toBe(false);
      expect(isV2ColumnStatsMeta([])).toBe(false);
      expect(isV2ColumnStatsMeta({ eventColumns: ["site"] })).toBe(false);
      expect(
        isV2ColumnStatsMeta({
          eventColumns: [123],
          observationColumns: [],
          eventCount: 10,
          observationCount: 20,
        })
      ).toBe(false);
    });

    it("accepts valid v2 metadata", () => {
      expect(
        isV2ColumnStatsMeta({
          eventColumns: ["site", "depth"],
          observationColumns: ["classcode", "pct_cov"],
          eventCount: 32692,
          observationCount: 232588,
        })
      ).toBe(true);
    });
  });

  describe("computeColumnNullStats", () => {
    it("uses v2 eventCount for event columns and observationCount for observation columns", () => {
      const depthAttr: GeostatsAttribute = {
        attribute: "depth",
        count: 31585,
        countDistinct: 699,
        type: "number",
        min: 0,
        max: 32.3,
        values: { "10": 100 },
      };
      const notesAttr: GeostatsAttribute = {
        attribute: "notes",
        count: 4913,
        countDistinct: 531,
        type: "string",
        values: { kelp: 10 },
      };
      const siteAttr: GeostatsAttribute = {
        attribute: "site",
        count: 32692,
        countDistinct: 361,
        type: "string",
        values: { A: 100 },
      };
      const stats = makeStats([siteAttr, depthAttr, notesAttr], 2397226, {
        eventColumns: ["site", "depth"],
        observationColumns: ["notes"],
        eventCount: 32692,
        observationCount: 232588,
      });

      expect(columnRowDenominator("depth", stats)).toBe(32692);
      expect(columnRowDenominator("notes", stats)).toBe(232588);

      expect(computeColumnNullStats(siteAttr, stats)).toEqual({
        nullCount: 0,
        totalCount: 32692,
        nullShare: 0,
        hasNulls: false,
      });

      const depthNulls = computeColumnNullStats(depthAttr, stats);
      expect(depthNulls?.hasNulls).toBe(true);
      expect(depthNulls?.nullCount).toBe(32692 - 31585);
      expect(depthNulls?.totalCount).toBe(32692);

      const notesNulls = computeColumnNullStats(notesAttr, stats);
      expect(notesNulls?.hasNulls).toBe(true);
      expect(notesNulls?.nullCount).toBe(232588 - 4913);
    });

    it("falls back to rowCount for v1 tables", () => {
      const attr: GeostatsAttribute = {
        attribute: "depth",
        count: 900,
        countDistinct: 20,
        type: "number",
        min: 1,
        max: 20,
        values: {},
      };
      const stats = makeStats([attr], 1000);
      expect(computeColumnNullStats(attr, stats)).toEqual({
        nullCount: 100,
        totalCount: 1000,
        nullShare: 0.1,
        hasNulls: true,
      });
    });
  });

  describe("sampleCategoricalValues", () => {
    it("classifies low-cardinality columns and sorts samples by frequency", () => {
      const attr: GeostatsAttribute = {
        attribute: "zone",
        count: 100,
        countDistinct: 4,
        type: "string",
        values: { DEEP: 5, INNER: 50, OUTER: 30, MID: 15 },
      };
      expect(sampleCategoricalValues(attr)).toEqual({
        samples: ["INNER", "OUTER", "MID", "DEEP"],
        remainingCount: 0,
        totalDistinct: 4,
        isLowCardinality: true,
      });
    });

    it("truncates high-cardinality columns and reports remainingCount", () => {
      const attr: GeostatsAttribute = {
        attribute: "observer",
        count: 1000,
        countDistinct: 327,
        type: "string",
        values: { Alice: 200, Bob: 150, Carol: 100, Dave: 50 },
      };
      expect(sampleCategoricalValues(attr)).toEqual({
        samples: ["Alice", "Bob", "Carol"],
        remainingCount: 324,
        totalDistinct: 327,
        isLowCardinality: false,
      });
    });
  });

  describe("extractSecondarySubjectColumns", () => {
    it("extracts taxonomic identity roles while excluding primary subject and description", () => {
      expect(
        extractSecondarySubjectColumns(
          {
            classcode: "code",
            common_name: "commonName",
            Genus: "genus",
            notes: "description",
          },
          "classcode"
        )
      ).toEqual(["common_name", "Genus"]);
      expect(extractSecondarySubjectColumns(undefined, "classcode")).toEqual([]);
      expect(extractSecondarySubjectColumns({ genus: "genus" }, null)).toEqual([]);
    });
  });

  describe("resolveColumnRole", () => {
    const base = {
      joinColumn: "site",
      dateColumns: ["survey_year"],
      subjectColumn: "classcode",
      secondarySubjectColumns: ["common_name"],
      valueColumns: ["pct_cov"],
      additionalReplicateIdentifiers: ["transect", "zone"],
      observationDetailColumns: ["size_cm"],
    };

    it("assigns locked roles and editable roles cleanly", () => {
      expect(resolveColumnRole("site", base)).toEqual({
        role: "join_key",
        locked: true,
      });
      expect(resolveColumnRole("survey_year", base)).toEqual({
        role: "date_time",
        locked: true,
        managedInTab: "dates",
      });
      expect(resolveColumnRole("classcode", base)).toEqual({
        role: "subject_id",
        locked: true,
        managedInTab: "species",
      });
      expect(resolveColumnRole("common_name", base)).toEqual({
        role: "secondary_subject_id",
        locked: true,
        managedInTab: "species",
      });
      expect(resolveColumnRole("pct_cov", base)).toEqual({
        role: "value_quantity",
        locked: false,
      });
      expect(
        resolveColumnRole("pct_cov", {
          ...base,
          columnCalculations: { pct_cov: { withinReplicateOp: "mean" } },
        })
      ).toEqual({
        role: "value_measurement",
        locked: false,
      });
      expect(resolveColumnRole("transect", base)).toEqual({
        role: "replicate_key",
        locked: false,
      });
      expect(resolveColumnRole("size_cm", base)).toEqual({
        role: "observation_detail",
        locked: false,
      });
      expect(resolveColumnRole("depth", base)).toEqual({
        role: "survey_attribute",
        locked: false,
      });
    });
  });

  describe("orderColumnsForRoleTable", () => {
    it("places locked roles first in canonical order and preserves CSV order for editable columns", () => {
      const attrs: GeostatsAttribute[] = [
        "notes",
        "pct_cov",
        "transect",
        "classcode",
        "depth",
        "site",
        "common_name",
        "survey_year",
        "zone",
      ].map((attribute) => ({
        attribute,
        count: 10,
        countDistinct: 5,
        type: "string" as const,
        values: {},
      }));

      const ordered = orderColumnsForRoleTable(attrs, {
        joinColumn: "site",
        dateColumns: ["survey_year"],
        subjectColumn: "classcode",
        secondarySubjectColumns: ["common_name"],
        valueColumns: ["pct_cov"],
        additionalReplicateIdentifiers: ["transect", "zone"],
        observationDetailColumns: [],
      });

      expect(ordered.map((e) => e.attribute.attribute)).toEqual([
        "site",
        "survey_year",
        "classcode",
        "common_name",
        "notes",
        "pct_cov",
        "transect",
        "depth",
        "zone",
      ]);
      expect(ordered.slice(0, 4).every((e) => e.assignment.locked)).toBe(true);
      expect(ordered.slice(4).every((e) => !e.assignment.locked)).toBe(true);
    });
  });
});
