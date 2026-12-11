import {
  activeDataTableQueryUrl,
  buildDataTableV2QuerySearchParams,
  deriveDataTableV2CalculationRowsQuery,
  filterReadyEndUserDataTables,
  isDataTableReadyForEndUsers,
  isDataTableV2,
  normalizeV2WithinReplicateOp,
  parseDataTableV2CalculationAuditBody,
  parseDataTableV2CalculationRowsBody,
  partitionDataTableFilters,
  replicateQueryFields,
  resolveDataTableVisualizationSettings,
  V2_ZERO_OBSERVED_STATUS,
} from "./dataTableQueryApi";
import { orgQueryUrlForTable } from "./orgQueryApi";
import { collectEnrichedDataTables } from "./overlayTaxonSearch";
import { columnStatsUrlForTable } from "./useDataTableColumnStats";

const V1_URL =
  "https://uploads.seasketch.org/projects/ca/public/11111111-1111-1111-1111-111111111111/dataTables/tbl-1/query";
const V2_URL =
  "https://uploads.seasketch.org/projects/ca/public/11111111-1111-1111-1111-111111111111/dataTables/tbl-1/v2/3/query";

describe("Data Tables v2 readiness gate and versioned routing", () => {
  it("hides derivedProductVersion === 0 tables from end users", () => {
    const tables = [
      { id: 1, derivedProductVersion: 0, queryUrl: V1_URL, queryV2Url: null },
      { id: 2, derivedProductVersion: 1, queryUrl: V1_URL, queryV2Url: null },
      { id: 3, derivedProductVersion: 2, queryUrl: V1_URL, queryV2Url: V2_URL },
    ];
    expect(isDataTableReadyForEndUsers(tables[0])).toBe(false);
    expect(isDataTableReadyForEndUsers(tables[1])).toBe(true);
    expect(isDataTableReadyForEndUsers(tables[2])).toBe(true);
    expect(filterReadyEndUserDataTables(tables).map((t) => t.id)).toEqual([
      2, 3,
    ]);

    expect(activeDataTableQueryUrl(tables[0])).toBeNull();
    expect(activeDataTableQueryUrl(tables[1])).toBe(V1_URL);
    expect(activeDataTableQueryUrl(tables[2])).toBe(V2_URL);
    expect(isDataTableV2(tables[1])).toBe(false);
    expect(isDataTableV2(tables[2])).toBe(true);
  });

  it("routes orgQueryUrl, overlayTaxonSearch, and columnStatsUrl to v2/{rev}/", () => {
    const organism = {
      version: 1,
      column: "classcode",
      valueKind: "code",
      roles: {},
    };

    expect(
      orgQueryUrlForTable({
        derivedProductVersion: 0,
        queryUrl: V1_URL,
        organism,
      })
    ).toBeNull();

    expect(
      orgQueryUrlForTable({
        derivedProductVersion: 2,
        queryUrl: V1_URL,
        queryV2Url: V2_URL,
        organism,
      })
    ).toBe(
      "https://uploads.seasketch.org/orgQuery?tables=projects%2Fca%2Fpublic%2F11111111-1111-1111-1111-111111111111%2FdataTables%2Ftbl-1%2Fv2%2F3"
    );

    expect(
      columnStatsUrlForTable({
        derivedProductVersion: 2,
        queryUrl: V1_URL,
        queryV2Url: V2_URL,
      })
    ).toBe(
      "https://uploads.seasketch.org/projects/ca/public/11111111-1111-1111-1111-111111111111/dataTables/tbl-1/v2/3/column-stats.json"
    );

    const enriched = collectEnrichedDataTables([
      {
        id: 10,
        stableId: "layer-1",
        title: "Kelp Forest",
        overlayDataTables: [
          {
            id: 1,
            stableId: "t0",
            derivedProductVersion: 0,
            queryUrl: V1_URL,
            organism,
          },
          {
            id: 2,
            stableId: "t2",
            derivedProductVersion: 2,
            queryUrl: V1_URL,
            queryV2Url: V2_URL,
            organism,
          },
        ],
      },
    ]);
    expect(enriched).toHaveLength(1);
    expect(enriched[0].table.stableId).toBe("t2");
    expect(enriched[0].prefix).toBe(
      "projects/ca/public/11111111-1111-1111-1111-111111111111/dataTables/tbl-1/v2/3"
    );
  });

  it("forces across-replicate op to mean and builds minimal v2 query params", () => {
    expect(normalizeV2WithinReplicateOp("MEAN")).toBe("mean");
    expect(normalizeV2WithinReplicateOp("SUM")).toBe("sum");
    expect(normalizeV2WithinReplicateOp("mean")).toBe("mean");

    const v2Constraints = {
      derivedProductVersion: 2,
      withinReplicateOp: "MEAN",
      visualizationColumns: ["size", "count"],
      visualizationOps: ["sum", "max"], // legacy leftovers ignored in v2
      subjectColumn: "classcode",
      observationDetailColumns: ["sex"],
      coverageMode: "rows_only",
      effortMarkerValues: ["NO_ORG"],
      excludedValues: { campus: ["TEST"] },
      additionalReplicateIdentifiers: ["transect", "zone"],
    };

    const resolved = resolveDataTableVisualizationSettings(v2Constraints, {
      column: "size",
      op: "sum",
    });
    expect(resolved.op).toBe("mean");
    expect(resolved.column).toBe("size");

    expect(replicateQueryFields(v2Constraints, "size")).toEqual({
      within: "mean",
    });

    const partitioned = partitionDataTableFilters(
      [
        { column: "campus", op: "eq", value: "UCSB" },
        { column: "classcode", op: "eq", value: "SPUL" },
        { column: "sex", op: "eq", value: "MALE" },
      ],
      v2Constraints,
      "site"
    );
    expect(partitioned).toEqual({
      filters: [{ column: "campus", op: "eq", value: "UCSB" }],
      contributionFilters: [
        { column: "classcode", op: "eq", value: "SPUL" },
        { column: "sex", op: "eq", value: "MALE" },
      ],
    });

    const params = buildDataTableV2QuerySearchParams({
      groupBy: "site",
      column: "size",
      op: "mean",
      within: "mean",
      replicateBy: ["transect"],
      coverageMode: "rows_only",
      effortMarkers: ["NO_ORG"],
      subjectColumn: "classcode",
      detailColumns: ["sex"],
      joinColumn: "site",
      filters: partitioned.filters,
      contributionFilters: partitioned.contributionFilters,
    });
    expect(params.get("groupBy")).toBe("site");
    expect(params.get("column")).toBe("size");
    expect(params.get("within")).toBe("mean");
    expect(params.get("q.campus")).toBe("UCSB");
    expect(params.get("v.classcode")).toBe("SPUL");
    expect(params.get("v.sex")).toBe("MALE");
    // All legacy v1 query params must be omitted:
    expect(params.has("op")).toBe(false);
    expect(params.has("f")).toBe(false);
    expect(params.has("replicateBy")).toBe(false);
    expect(params.has("coverageMode")).toBe(false);
    expect(params.has("effortMarkers")).toBe(false);
    expect(params.has("subjectColumn")).toBe(false);
    expect(params.has("detailColumns")).toBe(false);
    expect(params.has("joinColumn")).toBe(false);
  });

  it("derives and parses v2 QA/QC raw+explain responses including zero-observed replicates", () => {
    const rawQuery = deriveDataTableV2CalculationRowsQuery(
      {
        groupBy: "site",
        column: "count",
        op: "mean",
        within: "sum",
        filters: [{ column: "campus", op: "eq", value: "UCSB" }],
        contributionFilters: [{ column: "classcode", op: "eq", value: "SPUL" }],
        when: { start: 1672531200, end: 1704067200 },
      },
      "site",
      "120_REEF"
    );

    const params = buildDataTableV2QuerySearchParams(rawQuery);
    expect(params.get("raw")).toBe("1");
    expect(params.get("explain")).toBe("1");
    expect(params.getAll("q.site")).toEqual(["120_REEF"]);
    expect(params.getAll("q.campus")).toEqual(["UCSB"]);
    expect(params.getAll("v.classcode")).toEqual(["SPUL"]);

    const serverBody = {
      rows: [
        {
          site: "120_REEF",
          transect: "1",
          classcode: "SPUL",
          count: 4,
          _replicateId: 10,
          _status: "observed",
        },
        {
          site: "120_REEF",
          transect: "2",
          count: 0,
          _replicateId: 11,
          _status: V2_ZERO_OBSERVED_STATUS,
        },
      ],
      totalMatchedRows: 2,
      groups: [
        {
          site: "120_REEF",
          mean: 2,
          replicatesSurveyed: 2,
          replicatesZero: 1,
          replicatesNoValue: 0,
          replicatesNotSurveyed: 0,
        },
      ],
      replicates: [
        {
          replicateId: 10,
          group: "120_REEF",
          status: "observed",
          value: 4,
          contributes: true,
          observationRowCount: 1,
          eventCount: 1,
          whenStart: 1680000000,
          whenEnd: 1680086400,
          surveyContext: { site: "120_REEF", transect: "1" },
        },
        {
          replicateId: 11,
          group: "120_REEF",
          status: V2_ZERO_OBSERVED_STATUS,
          value: 0,
          contributes: true,
          observationRowCount: 0,
          eventCount: 1,
          whenStart: 1680000000,
          whenEnd: 1680086400,
          surveyContext: { site: "120_REEF", transect: "2" },
        },
      ],
      stats: {
        eventsScanned: 2,
        observationsScanned: 1,
        observationsMatched: 1,
      },
    };

    const parsedRows = parseDataTableV2CalculationRowsBody(serverBody, rawQuery);
    expect(parsedRows.rows).toHaveLength(2);
    expect(parsedRows.rows[1]._status).toBe(V2_ZERO_OBSERVED_STATUS);
    expect(parsedRows.rowsMatched).toBe(2);

    const parsedAudit = parseDataTableV2CalculationAuditBody(
      serverBody,
      rawQuery
    );
    expect(parsedAudit.group?.mean).toBe(2);
    expect(parsedAudit.group?.replicatesSurveyed).toBe(2);
    expect(parsedAudit.group?.replicatesZero).toBe(1);
    expect(parsedAudit.replicates).toHaveLength(2);
    expect(parsedAudit.replicates![0]).toMatchObject({
      status: "counted",
      value: 4,
      rowCount: 1,
      contributingRows: 1,
    });
    expect(parsedAudit.replicates![1]).toMatchObject({
      status: "zero",
      value: 0,
      rowCount: 0,
      contributingRows: 0,
    });
  });
});
