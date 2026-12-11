import { afterEach, describe, expect, it, jest } from "@jest/globals";
import {
  clockAwarePaintKey,
  DataTableQueryManager,
  tableHasRowTemporal,
} from "./DataTableQueryManager";

const rowTemporal = {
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

const layerTemporal = {
  version: 1,
  granularity: "layer",
  coverage: {
    kind: "interval",
    start: "2018",
    end: "2019",
    precision: "year",
  },
  nativeResolution: "year",
  defaultViewResolution: "year",
};

const clock = {
  mode: "instant" as const,
  start: "2018",
  end: "2019",
  viewResolution: "year" as const,
};

describe("tableHasRowTemporal", () => {
  it("accepts row-mapped TemporalInfo", () => {
    expect(tableHasRowTemporal(rowTemporal)).toBe(true);
  });

  it("rejects layer-granularity and invalid values", () => {
    expect(tableHasRowTemporal(layerTemporal)).toBe(false);
    expect(tableHasRowTemporal(null)).toBe(false);
    expect(tableHasRowTemporal(undefined)).toBe(false);
    expect(tableHasRowTemporal({})).toBe(false);
  });
});

describe("clockAwarePaintKey", () => {
  it("suffixes the clock only for row-temporal tables", () => {
    expect(clockAwarePaintKey("q1", clock, rowTemporal)).toBe(
      "q1#instant:2018:2019"
    );
  });

  it("leaves the query key alone when the table is not row-temporal", () => {
    expect(clockAwarePaintKey("q1", clock, layerTemporal)).toBe("q1");
    expect(clockAwarePaintKey("q1", clock, null)).toBe("q1");
    expect(clockAwarePaintKey("q1", clock, undefined)).toBe("q1");
  });

  it("leaves the query key alone when there is no clock", () => {
    expect(clockAwarePaintKey("q1", null, rowTemporal)).toBe("q1");
  });
});

describe("getTooltipRangeLabel", () => {
  it("labels a window clock and stays quiet for instant clocks", () => {
    const manager = new DataTableQueryManager(null);
    manager.setTemporalClock({
      mode: "window",
      start: "1999",
      end: "2025",
      viewResolution: "year",
    });
    expect(manager.getTooltipRangeLabel()).toBe("1999 – 2024");
    manager.setTemporalClock(clock);
    expect(manager.getTooltipRangeLabel()).toBeUndefined();
  });
});

describe("DataTableQueryManager v2 vs v1 routing", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("queries queryV2Url with minimal v2 params for derivedProductVersion === 2 and leaves v1 on queryUrl", async () => {
    const requestedUrls: string[] = [];
    const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : String(input);
      requestedUrls.push(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          values: { S1: 12.5 },
          counts: { S1: 4 },
          totalRows: 4,
          stats: { min: 12.5, max: 12.5, mean: 12.5, count: 1 },
        }),
      } as unknown as Response;
    });
    const prevFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      const manager = new DataTableQueryManager(null);
      await (manager as any).query(
        {
          id: 1,
          stableId: "tbl-v2",
          title: "Fish v2",
          joinColumn: "site",
          derivedProductVersion: 2,
          derivedProductRevision: 1,
          withinReplicateOp: "SUM",
          queryUrl:
            "https://uploads.seasketch.org/projects/ca/public/11111111-1111-1111-1111-111111111111/dataTables/tbl-v2/query",
          queryV2Url:
            "https://uploads.seasketch.org/projects/ca/public/11111111-1111-1111-1111-111111111111/dataTables/tbl-v2/v2/1/query",
        },
        {
          column: "count",
          op: "sum",
          filters: [{ column: "zone", op: "eq", value: "INNER" }],
          contributionFilters: [
            { column: "classcode", op: "eq", value: "SPUL" },
          ],
        },
        false
      );
      await (manager as any).query(
        {
          id: 2,
          stableId: "tbl-v1",
          title: "Fish v1",
          joinColumn: "site",
          derivedProductVersion: 1,
          queryUrl:
            "https://uploads.seasketch.org/projects/ca/public/11111111-1111-1111-1111-111111111111/dataTables/tbl-v1/query",
        },
        {
          column: "count",
          op: "mean",
          filters: [{ column: "classcode", op: "eq", value: "SPUL" }],
        },
        false
      );

      expect(requestedUrls).toHaveLength(2);
      const v2Url = new URL(requestedUrls[0]);
      expect(v2Url.pathname).toContain("/v2/1/query");
      expect(v2Url.searchParams.get("column")).toBe("count");
      expect(v2Url.searchParams.get("groupBy")).toBe("site");
      expect(v2Url.searchParams.get("v.classcode")).toBe("SPUL");
      expect(v2Url.searchParams.get("q.zone")).toBe("INNER");
      expect(v2Url.searchParams.has("op")).toBe(false);
      expect(v2Url.searchParams.has("f")).toBe(false);
      expect(v2Url.searchParams.has("coverageMode")).toBe(false);

      const v1Url = new URL(requestedUrls[1]);
      expect(v1Url.pathname).not.toContain("/v2/");
      expect(v1Url.searchParams.get("op")).toBe("mean");
      expect(v1Url.searchParams.get("f")).toBe("json");
    } finally {
      globalThis.fetch = prevFetch;
    }
  });
});
