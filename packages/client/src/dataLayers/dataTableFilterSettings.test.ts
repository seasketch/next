import { describe, expect, it } from "@jest/globals";
import {
  allowedDataTableVisualizationColumns,
  buildDataTableQuerySearchParams,
  configuredDataTableVisualizationColumns,
  dataTableFilterLabel,
  dataTableFilterRole,
  effectiveDataTableVisualizationColumn,
  excludedVisualizationFilterColumns,
  filterableMeasurementColumns,
  hiddenDataTableFilterColumns,
  isAlwaysHiddenFilterColumn,
  isFilterColumnLabels,
  parseExcludedValues,
  parseFilterColumnLabels,
  partitionDataTableFilters,
  requiredDataTableFilterColumns,
  replicateQueryFields,
  resolveDataTableVisualizationSettings,
} from "./dataTableQueryApi";

describe("isFilterColumnLabels", () => {
  it("rejects null, undefined, and non-objects", () => {
    expect(isFilterColumnLabels(null)).toBe(false);
    expect(isFilterColumnLabels(undefined)).toBe(false);
    expect(isFilterColumnLabels("year")).toBe(false);
    expect(isFilterColumnLabels(["year"])).toBe(false);
    expect(isFilterColumnLabels(1)).toBe(false);
  });

  it("rejects objects with non-string values", () => {
    expect(isFilterColumnLabels({ year: 2024 })).toBe(false);
    expect(isFilterColumnLabels({ year: { label: "Year" } })).toBe(false);
  });

  it("accepts a string map", () => {
    expect(isFilterColumnLabels({ year: "Year", species: "Species" })).toBe(
      true
    );
    expect(isFilterColumnLabels({})).toBe(true);
  });
});

describe("parseFilterColumnLabels", () => {
  it("returns an empty object for invalid input", () => {
    expect(parseFilterColumnLabels(null)).toEqual({});
    expect(parseFilterColumnLabels(undefined)).toEqual({});
    expect(parseFilterColumnLabels(["year"])).toEqual({});
  });

  it("drops empty keys and whitespace-only labels", () => {
    expect(
      parseFilterColumnLabels({
        year: " Year ",
        species: "   ",
        "": "Nope",
      })
    ).toEqual({ year: "Year" });
  });
});

describe("dataTableFilterLabel", () => {
  it("falls back to the column name", () => {
    expect(dataTableFilterLabel("year")).toBe("year");
    expect(dataTableFilterLabel("year", { species: "Species" })).toBe("year");
    expect(dataTableFilterLabel("year", { year: "  Year  " })).toBe("Year");
  });
});

describe("isAlwaysHiddenFilterColumn", () => {
  const temporal = {
    version: 1,
    granularity: "row",
    coverage: {
      kind: "interval",
      start: "1999",
      end: "2025",
      precision: "year",
    },
    nativeResolution: "day",
    defaultViewResolution: "year",
    mapping: {
      type: "row",
      startColumn: "_when_start",
      endColumn: "_when_end",
      sourceColumns: {
        kind: "components",
        year: "year",
        month: "month",
        day: "day",
      },
    },
    authoredBy: "admin",
  };

  it("hides join, temporal source, and derived when columns", () => {
    expect(isAlwaysHiddenFilterColumn("site", temporal, "site")).toBe(true);
    expect(isAlwaysHiddenFilterColumn("year", temporal, "site")).toBe(true);
    expect(isAlwaysHiddenFilterColumn("month", temporal, "site")).toBe(true);
    expect(isAlwaysHiddenFilterColumn("_when_start", temporal, "site")).toBe(
      true
    );
    expect(isAlwaysHiddenFilterColumn("classcode", temporal, "site")).toBe(
      false
    );
  });

  it("rejects nullish and non-object temporal without treating every column as hidden", () => {
    expect(isAlwaysHiddenFilterColumn("year", null, null)).toBe(false);
    expect(isAlwaysHiddenFilterColumn("_when_end", undefined, "site")).toBe(
      true
    );
    expect(isAlwaysHiddenFilterColumn("", undefined, null)).toBe(true);
  });
});

describe("resolveDataTableVisualizationSettings", () => {
  it("falls back to the first allowed column when the stored pick is not allowed", () => {
    expect(
      resolveDataTableVisualizationSettings(
        { visualizationColumns: ["Amount"] },
        { column: "Latitude", op: "mean" }
      ).column
    ).toBe("Amount");
  });

  it("keeps a stored pick that is still allowed", () => {
    expect(
      resolveDataTableVisualizationSettings(
        { visualizationColumns: ["Amount", "Count"] },
        { column: "Count" }
      ).column
    ).toBe("Count");
  });

  it("keeps a stored pick when any numeric column is allowed", () => {
    expect(
      resolveDataTableVisualizationSettings({}, { column: "Latitude" }).column
    ).toBe("Latitude");
  });
});

describe("effectiveDataTableVisualizationColumn", () => {
  it("prefers the resolved query column over a stale stored pick", () => {
    expect(
      effectiveDataTableVisualizationColumn(
        { column: "Amount" },
        ["Latitude", "Longitude", "Amount"]
      )
    ).toBe("Amount");
  });

  it("picks a numeric default only when nothing is resolved", () => {
    expect(
      effectiveDataTableVisualizationColumn({ column: undefined }, [
        "Latitude",
        "count",
        "Amount",
      ])
    ).toBe("count");
  });
});

describe("allowedDataTableVisualizationColumns", () => {
  it("returns every configured data column, not only a current selection", () => {
    expect(
      allowedDataTableVisualizationColumns(
        { visualizationColumns: ["cpue", "biomass", null, ""] },
        ["cpue", "biomass", "depth"]
      )
    ).toEqual(["cpue", "biomass"]);
  });

  it("falls back to all numeric columns when none are configured", () => {
    expect(
      allowedDataTableVisualizationColumns({}, ["cpue", "biomass"])
    ).toEqual(["cpue", "biomass"]);
    expect(configuredDataTableVisualizationColumns(null)).toEqual([]);
    expect(configuredDataTableVisualizationColumns(undefined)).toEqual([]);
  });
});

describe("hiddenDataTableFilterColumns", () => {
  it("drops empties and required columns", () => {
    expect(
      hiddenDataTableFilterColumns({
        requiredFilterColumns: ["year"],
        hiddenFilterColumns: ["year", "region", "", null],
      })
    ).toEqual(["region"]);
    expect(requiredDataTableFilterColumns({})).toEqual([]);
  });
});

describe("replicate calculation mode", () => {
  it("uses across-replicate ops and keeps a bookmarked op that is still allowed", () => {
    const resolved = resolveDataTableVisualizationSettings(
      {
        calculationMode: "replicates",
        visualizationColumns: ["count"],
        acrossReplicateOperations: { count: ["sum", "mean"] },
        additionalReplicateIdentifiers: ["zone", "transect"],
        withinReplicateOperations: { count: "sum" },
      },
      { column: "count", op: "sum" }
    );
    expect(resolved.op).toBe("sum");
    expect(resolved.column).toBe("count");
  });

  it("clamps a bookmarked op that replicates mode does not allow", () => {
    expect(
      resolveDataTableVisualizationSettings(
        {
          calculationMode: "replicates",
          acrossReplicateOperations: { count: ["mean"] },
        },
        { column: "count", op: "median" }
      ).op
    ).toBe("mean");
  });

  it("sends replicateBy only when identifiers are configured", () => {
    const fields = replicateQueryFields(
      {
        calculationMode: "replicates",
        additionalReplicateIdentifiers: ["zone", "transect"],
        withinReplicateOperations: { count: "sum" },
      },
      "count"
    );
    const params = buildDataTableQuerySearchParams({
      groupBy: "site",
      op: "mean",
      column: "count",
      ...fields,
    });
    expect(params.get("replicateBy")).toBe("zone,transect");
    expect(params.get("within")).toBe("sum");
    expect(
      buildDataTableQuerySearchParams({ op: "mean", column: "count" }).has(
        "replicateBy"
      )
    ).toBe(false);
  });

  it("still aggregates per survey at a site when no extra identifier is set", () => {
    const fields = replicateQueryFields(
      {
        calculationMode: "replicates",
        additionalReplicateIdentifiers: [],
        withinReplicateOperations: { count: "sum" },
        subjectColumn: "classcode",
        observationDetailColumns: ["size"],
      },
      "count"
    );
    const params = buildDataTableQuerySearchParams({
      groupBy: "siteID",
      op: "mean",
      column: "count",
      ...fields,
      ...partitionDataTableFilters(
        [{ column: "size", op: "gte", value: "2" }],
        {
          calculationMode: "replicates",
          subjectColumn: "classcode",
          observationDetailColumns: ["size"],
        }
      ),
    });
    expect(params.has("replicateBy")).toBe(false);
    expect(params.get("within")).toBe("sum");
    expect(params.get("v.size")).toBe("gte.2");
  });
});

describe("partitionDataTableFilters", () => {
  it("sends subject and detail filters as v.* and prepends rows to ignore", () => {
    const split = partitionDataTableFilters(
      [
        { column: "classcode", op: "eq", value: "SPUL" },
        { column: "sex", op: "eq", value: "MALE" },
        { column: "campus", op: "eq", value: "UCSB" },
      ],
      {
        calculationMode: "replicates",
        subjectColumn: "classcode",
        observationDetailColumns: ["sex"],
        effortMarkerValues: ["NO_ORG"],
        coverageMode: "coverage_file",
        excludedValues: { visitor_code: ["PeopleAll"] },
      }
    );
    const params = buildDataTableQuerySearchParams({
      op: "mean",
      column: "count",
      replicateBy: ["zone"],
      within: "sum",
      ...split,
    });
    expect(params.get("v.classcode")).toBe("SPUL");
    expect(params.get("v.sex")).toBe("MALE");
    expect(params.get("q.campus")).toBe("UCSB");
    expect(params.get("q.visitor_code")).toBe("not.in.(PeopleAll)");
    expect(params.get("effortMarkers")).toBe("NO_ORG");
    expect(params.get("coverageMode")).toBe("coverage_file");
    expect(parseExcludedValues(null)).toEqual({});
  });

  it("treats filterable Measurement columns as subject observation details (v.*) and only excludes them when actively visualized", () => {
    const constraints = {
      derivedProductVersion: 2,
      subjectColumn: "classcode",
      visualizationColumns: ["count", "fish_tl"],
      columnCalculations: {
        count: { withinReplicateOp: "sum" },
        fish_tl: {
          withinReplicateOp: "mean",
          weightColumn: "count",
          allowAsFilter: true,
        },
      },
    };

    expect(filterableMeasurementColumns(constraints)).toEqual(["fish_tl"]);
    expect(
      excludedVisualizationFilterColumns(
        constraints,
        ["count", "fish_tl", "depth"],
        "count"
      )
    ).toEqual(["count"]);
    expect(
      excludedVisualizationFilterColumns(
        constraints,
        ["count", "fish_tl", "depth"],
        "fish_tl"
      )
    ).toEqual(["count", "fish_tl"]);

    // Single-column measurement cannot be used as a filter
    expect(
      filterableMeasurementColumns({
        ...constraints,
        visualizationColumns: ["fish_tl"],
      })
    ).toEqual([]);

    // Routed as "detail" (v.fish_tl) for zero-population semantics
    expect(dataTableFilterRole("fish_tl", constraints, "site")).toBe("detail");
    expect(dataTableFilterRole("count", constraints, "site")).toBe("value");

    const split = partitionDataTableFilters(
      [
        { column: "classcode", op: "eq", value: "CPUN" },
        { column: "fish_tl", op: "gte", value: "15" },
        { column: "campus", op: "eq", value: "UCSB" },
      ],
      constraints,
      "site"
    );
    expect(split.contributionFilters).toEqual([
      { column: "classcode", op: "eq", value: "CPUN" },
      { column: "fish_tl", op: "gte", value: "15" },
    ]);
    expect(split.filters).toEqual([
      { column: "campus", op: "eq", value: "UCSB" },
    ]);
  });
});
