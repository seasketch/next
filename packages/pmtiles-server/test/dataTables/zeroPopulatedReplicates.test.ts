import { beforeAll, describe, expect, it } from "vitest";
import { AsyncBuffer, FileMetaData, parquetMetadataAsync } from "hyparquet";
import { parquetWriteBuffer } from "hyparquet-writer";
import { buildCoverageIndex } from "@seasketch/geostats-types";
import { parseQueryParams } from "../../src/dataTables/params";
import { planQuery } from "../../src/dataTables/engine/plan";
import {
  SURVEY_ROW_COUNT_COLUMN,
  SurveyEventsSource,
  executeQuery,
  resetEngineCaches,
  surveyObservedColumn,
} from "../../src/dataTables/engine/execute";

function asyncBufferFromArrayBuffer(buffer: ArrayBuffer): AsyncBuffer {
  return {
    byteLength: buffer.byteLength,
    slice: (start: number, end?: number) => buffer.slice(start, end),
  };
}

const sec = (iso: string) => BigInt(Math.floor(Date.parse(iso) / 1000));

type ObsRow = {
  campus: string;
  site: string;
  zone: string;
  transect: string;
  classcode: string;
  sex: string | null;
  count: number;
  fish_tl: number | null;
  extra_note: string | null;
  _when_start: bigint;
  _when_end: bigint;
};

/**
 * Synthetic pre-zero-populated monitoring dataset partitioned non-zero-first
 * across 3 row groups (rowGroupSize = 20):
 * - Row group 0: positive observations across sites/years/species/size-classes
 * - Row groups 1..N: pure zero-count, null-length rows from zero-population
 */
function buildZeroPopulatedFixtures(): {
  dataBuffer: ArrayBuffer;
  surveyEventsBuffer: ArrayBuffer;
  positiveRowGroupRows: number;
  surveyEventsRowCount: number;
} {
  const sites = [
    { site: "ANACAPA", campus: "UCSB" },
    { site: "GULL", campus: "UCSB" },
    { site: "PT_LOBOS", campus: "UCSC" },
  ];
  const zones = ["INNER", "OUTER"];
  const transects = ["1", "2"];
  const years = [
    { start: sec("2020-01-01T00:00:00Z"), end: sec("2021-01-01T00:00:00Z") },
    { start: sec("2021-01-01T00:00:00Z"), end: sec("2022-01-01T00:00:00Z") },
  ];
  const taxa = ["SMEL", "SCAR", "SATR", "SPUL", "OPEL"];

  const allRows: ObsRow[] = [];
  const surveyEvents: Array<{
    campus: string;
    site: string;
    zone: string;
    transect: string;
    _when_start: bigint;
    _when_end: bigint;
    _survey_row_count: number;
    _survey_obs_fish_tl: boolean;
  }> = [];

  for (const { site, campus } of sites) {
    for (const zone of zones) {
      for (const transect of transects) {
        for (const yr of years) {
          let passRows = 0;
          let passHasFishTl = false;
          for (const taxon of taxa) {
            if (site === "ANACAPA" && taxon === "SMEL" && transect === "1") {
              // Multi-size-class observations within the same replicate
              allRows.push({
                campus,
                site,
                zone,
                transect,
                classcode: taxon,
                sex: "MALE",
                count: 3,
                fish_tl: 15,
                extra_note: "small",
                _when_start: yr.start,
                _when_end: yr.end,
              });
              allRows.push({
                campus,
                site,
                zone,
                transect,
                classcode: taxon,
                sex: "FEMALE",
                count: 5,
                fish_tl: 28,
                extra_note: "adult",
                _when_start: yr.start,
                _when_end: yr.end,
              });
              passRows += 2;
              passHasFishTl = true;
            } else if (site === "PT_LOBOS" && taxon === "SCAR" && zone === "OUTER") {
              allRows.push({
                campus,
                site,
                zone,
                transect,
                classcode: taxon,
                sex: "MALE",
                count: 4,
                fish_tl: 22,
                extra_note: null,
                _when_start: yr.start,
                _when_end: yr.end,
              });
              passRows += 1;
              passHasFishTl = true;
            } else {
              allRows.push({
                campus,
                site,
                zone,
                transect,
                classcode: taxon,
                sex: null,
                count: 0,
                fish_tl: null,
                extra_note: site === "GULL" && transect === "2" ? "kelp-dense" : null,
                _when_start: yr.start,
                _when_end: yr.end,
              });
              passRows += 1;
            }
          }
          surveyEvents.push({
            campus,
            site,
            zone,
            transect,
            _when_start: yr.start,
            _when_end: yr.end,
            _survey_row_count: passRows,
            _survey_obs_fish_tl: passHasFishTl,
          });
        }
      }
    }
  }

  // Partition non-zero-first, then classcode, matching clusterParquet.ts
  const sorted = [...allRows].sort((a, b) => {
    const aNz = a.count !== 0 || a.fish_tl !== null ? 0 : 1;
    const bNz = b.count !== 0 || b.fish_tl !== null ? 0 : 1;
    if (aNz !== bNz) return aNz - bNz;
    return a.classcode.localeCompare(b.classcode);
  });

  const rowGroupSize = 20;
  const dataBuffer = parquetWriteBuffer({
    rowGroupSize,
    columnData: [
      { name: "campus", data: sorted.map((r) => r.campus), type: "STRING" },
      { name: "site", data: sorted.map((r) => r.site), type: "STRING" },
      { name: "zone", data: sorted.map((r) => r.zone), type: "STRING" },
      { name: "transect", data: sorted.map((r) => r.transect), type: "STRING" },
      { name: "classcode", data: sorted.map((r) => r.classcode), type: "STRING" },
      { name: "sex", data: sorted.map((r) => r.sex), type: "STRING" },
      { name: "count", data: sorted.map((r) => r.count), type: "INT32" },
      { name: "fish_tl", data: sorted.map((r) => r.fish_tl), type: "DOUBLE" },
      { name: "extra_note", data: sorted.map((r) => r.extra_note), type: "STRING" },
      { name: "_when_start", data: sorted.map((r) => r._when_start), type: "INT64" },
      { name: "_when_end", data: sorted.map((r) => r._when_end), type: "INT64" },
    ],
  });

  const surveyEventsBuffer = parquetWriteBuffer({
    columnData: [
      { name: "campus", data: surveyEvents.map((r) => r.campus), type: "STRING" },
      { name: "site", data: surveyEvents.map((r) => r.site), type: "STRING" },
      { name: "zone", data: surveyEvents.map((r) => r.zone), type: "STRING" },
      { name: "transect", data: surveyEvents.map((r) => r.transect), type: "STRING" },
      { name: "_when_start", data: surveyEvents.map((r) => r._when_start), type: "INT64" },
      { name: "_when_end", data: surveyEvents.map((r) => r._when_end), type: "INT64" },
      {
        name: SURVEY_ROW_COUNT_COLUMN,
        data: surveyEvents.map((r) => r._survey_row_count),
        type: "INT32",
      },
      {
        name: surveyObservedColumn("fish_tl"),
        data: surveyEvents.map((r) => r._survey_obs_fish_tl),
        type: "BOOLEAN",
      },
    ],
  });

  return {
    dataBuffer,
    surveyEventsBuffer,
    positiveRowGroupRows: rowGroupSize,
    surveyEventsRowCount: surveyEvents.length,
  };
}

let dataFile: AsyncBuffer;
let dataMeta: FileMetaData;
let surveyEvents: SurveyEventsSource;
let expectedMaxPass1PlusPass2Rows: number;

beforeAll(async () => {
  const built = buildZeroPopulatedFixtures();
  dataFile = asyncBufferFromArrayBuffer(built.dataBuffer);
  dataMeta = await parquetMetadataAsync(dataFile);
  const seFile = asyncBufferFromArrayBuffer(built.surveyEventsBuffer);
  const seMeta = await parquetMetadataAsync(seFile);
  surveyEvents = { file: seFile, metadata: seMeta };
  expectedMaxPass1PlusPass2Rows =
    built.surveyEventsRowCount + built.positiveRowGroupRows;
});

async function runBoth(
  qs: string,
  coverage?: ReturnType<typeof buildCoverageIndex>
) {
  resetEngineCaches();
  const query = parseQueryParams(new URLSearchParams(qs));
  const plan = await planQuery(dataMeta, query, dataFile);
  const withoutSidecar = await executeQuery({
    file: dataFile,
    metadata: dataMeta,
    query,
    plan,
    coverage,
  });
  resetEngineCaches();
  const withSidecar = await executeQuery({
    file: dataFile,
    metadata: dataMeta,
    query,
    plan,
    coverage,
    surveyEvents,
  });
  return { withoutSidecar, withSidecar };
}

const BASE =
  "groupBy=site&replicateBy=transect,zone&within=sum&op=mean,count,sum,min,max&column=count&subjectColumn=classcode&detailColumns=fish_tl,sex&coverageMode=all_surveyed&orderBy=site";

describe("zero-populated replicate optimizations", () => {
  it("matches full-table results for single taxon, multi-species IN, and size-class detail filters while pruning zero row groups", async () => {
    const queries = [
      `${BASE}&v.classcode=SMEL`,
      `${BASE}&v.classcode=in.(SMEL,SCAR,SATR)&when.start=1577836800&when.end=1640995200&when.step=year`,
      `${BASE}&v.classcode=SMEL&v.fish_tl=gte.20`,
      `${BASE}&v.classcode=OPEL`, // 100% zero across all replicates
      `${BASE}&q.campus=UCSB&v.classcode=in.(SMEL,SCAR)`,
    ];

    for (const qs of queries) {
      const { withoutSidecar, withSidecar } = await runBoth(qs);
      expect(withSidecar.groups).toEqual(withoutSidecar.groups);
      expect(withSidecar.series).toEqual(withoutSidecar.series);
      expect(withSidecar.rowsMatched).toBe(withoutSidecar.rowsMatched);
      // Sidecar Pass 1 (24 rows) + pruned Pass 2 (<= 1 positive row group of 20 rows)
      // must be dramatically smaller than scanning all 128 observation rows.
      expect(withSidecar.rowsScanned).toBeLessThanOrEqual(
        expectedMaxPass1PlusPass2Rows
      );
    }
  });

  it("prunes 100%-null detail-measurement row groups for within=mean", async () => {
    const qs =
      "groupBy=site&replicateBy=transect,zone&within=mean&op=mean,count&column=fish_tl&subjectColumn=classcode&detailColumns=fish_tl,sex&coverageMode=all_surveyed&v.classcode=in.(SMEL,SCAR)&orderBy=site";
    const { withoutSidecar, withSidecar } = await runBoth(qs);
    expect(withSidecar.groups).toEqual(withoutSidecar.groups);
    expect(withSidecar.rowsMatched).toBe(withoutSidecar.rowsMatched);
    expect(withSidecar.rowsScanned).toBeLessThanOrEqual(
      expectedMaxPass1PlusPass2Rows
    );
  });

  it("preserves coverage_file scopeColumns and explain=1 contributing row counts", async () => {
    const coverage = buildCoverageIndex(
      [
        {
          subject: { classcode: "SCAR" },
          scope: { campus: "UCSC" },
          start: "2020-01-01",
          end: "2022-01-01",
        },
      ],
      "classcode"
    );
    const covQs =
      "groupBy=site&replicateBy=transect,zone&within=sum&op=mean,count&column=count&subjectColumn=classcode&coverageMode=coverage_file&v.classcode=SCAR&orderBy=site";
    const { withoutSidecar, withSidecar } = await runBoth(covQs, coverage);
    expect(withSidecar.groups).toEqual(withoutSidecar.groups);

    const explainQs =
      "groupBy=site&replicateBy=transect,zone&within=sum&op=mean,count&column=count&subjectColumn=classcode&coverageMode=all_surveyed&joinColumn=site&q.site=ANACAPA&v.classcode=SMEL&explain=1";
    const explained = await runBoth(explainQs);
    const sortReplicates = <T extends { key: Record<string, unknown> }>(
      items: T[]
    ) =>
      [...items].sort((a, b) =>
        JSON.stringify(a.key).localeCompare(JSON.stringify(b.key))
      );
    expect(sortReplicates(explained.withSidecar.replicates!)).toEqual(
      sortReplicates(explained.withoutSidecar.replicates!)
    );
    const zeroCounted = explained.withSidecar.replicates!.find(
      (r) => r.key.transect === "2"
    );
    expect(zeroCounted?.status).toBe("counted");
    expect(zeroCounted?.contributingRows).toBe(1);
  });

  it("falls back cleanly to data.parquet when a survey filter references a column absent from survey-events.parquet", async () => {
    const qs = `${BASE}&q.extra_note=kelp-dense&v.classcode=SMEL`;
    const { withoutSidecar, withSidecar } = await runBoth(qs);
    expect(withSidecar.groups).toEqual(withoutSidecar.groups);
    expect(withSidecar.rowsMatched).toBe(withoutSidecar.rowsMatched);
  });

  it("skips loadSurveyEvents completely on warm rosterCache hits", async () => {
    resetEngineCaches();
    let loaderCalls = 0;
    const loadSurveyEvents = async () => {
      loaderCalls++;
      return surveyEvents;
    };

    const q1 = parseQueryParams(new URLSearchParams(`${BASE}&v.classcode=SMEL`));
    const p1 = await planQuery(dataMeta, q1, dataFile);
    await executeQuery({
      file: dataFile,
      metadata: dataMeta,
      query: q1,
      plan: p1,
      cacheKey: "zp@etag1",
      loadSurveyEvents,
    });
    expect(loaderCalls).toBe(1);

    const q2 = parseQueryParams(new URLSearchParams(`${BASE}&v.classcode=SCAR`));
    const p2 = await planQuery(dataMeta, q2, dataFile);
    await executeQuery({
      file: dataFile,
      metadata: dataMeta,
      query: q2,
      plan: p2,
      cacheKey: "zp@etag1",
      loadSurveyEvents,
    });
    expect(loaderCalls).toBe(1);
  });

  it("preserves null-only replicate exclusion across within=max/min and rare-null zero-populated tables", async () => {
    for (const within of ["max", "min"] as const) {
      const qs =
        `groupBy=site&replicateBy=transect,zone&within=${within}&op=mean,min,max,count` +
        `&column=fish_tl&subjectColumn=classcode&v.classcode=SMEL&orderBy=site`;
      const { withoutSidecar, withSidecar } = await runBoth(qs);
      expect(withSidecar.groups).toEqual(withoutSidecar.groups);
      const gull = withSidecar.groups!.find((g) => g.site === "GULL")!;
      expect(gull.mean).toBeNull();
      expect(gull.replicatesZero).toBe(0);
      expect(gull.replicatesNoValue).toBe(8);
    }

    // Build a multi-row-group zero-populated table where LAMREC has count=null
    // (unsampled) in partition 0 while trailing row groups are pure zeros.
    const rareNullRows: Array<{
      site: string;
      transect: string;
      classcode: string;
      sex: string | null;
      count: number | null;
      _when_start: bigint;
      _when_end: bigint;
    }> = [];
    const t0 = sec("2020-01-01T00:00:00Z");
    const t1 = sec("2021-01-01T00:00:00Z");
    const species = ["SMEL", "LAMREC", "SCAR", "SATR", "SPUL", "OPEL", "GBY", "CPRI"];
    for (const site of ["S1", "S2"]) {
      for (const transect of ["1", "2", "3", "4"]) {
        for (const sp of species) {
          if (sp === "LAMREC") {
            rareNullRows.push({
              site,
              transect,
              classcode: sp,
              sex: null,
              count: null,
              _when_start: t0,
              _when_end: t1,
            });
          } else if (sp === "SMEL" && site === "S1" && transect === "1") {
            rareNullRows.push({
              site,
              transect,
              classcode: sp,
              sex: "FEMALE",
              count: 6,
              _when_start: t0,
              _when_end: t1,
            });
          } else {
            rareNullRows.push({
              site,
              transect,
              classcode: sp,
              sex: null,
              count: 0,
              _when_start: t0,
              _when_end: t1,
            });
          }
        }
      }
    }
    rareNullRows.sort((a, b) => {
      const aPart = a.count === null || a.count !== 0 ? 0 : 1;
      const bPart = b.count === null || b.count !== 0 ? 0 : 1;
      if (aPart !== bPart) return aPart - bPart;
      return a.classcode.localeCompare(b.classcode);
    });

    const rnBuf = parquetWriteBuffer({
      rowGroupSize: 16,
      columnData: [
        { name: "site", data: rareNullRows.map((r) => r.site), type: "STRING" },
        { name: "transect", data: rareNullRows.map((r) => r.transect), type: "STRING" },
        { name: "classcode", data: rareNullRows.map((r) => r.classcode), type: "STRING" },
        { name: "sex", data: rareNullRows.map((r) => r.sex), type: "STRING" },
        { name: "count", data: rareNullRows.map((r) => r.count), type: "DOUBLE" },
        { name: "_when_start", data: rareNullRows.map((r) => r._when_start), type: "INT64" },
        { name: "_when_end", data: rareNullRows.map((r) => r._when_end), type: "INT64" },
      ],
    });
    const rnFile = asyncBufferFromArrayBuffer(rnBuf);
    const rnMeta = await parquetMetadataAsync(rnFile);

    const runRn = async (qs: string) => {
      resetEngineCaches();
      const q = parseQueryParams(new URLSearchParams(qs));
      const p = await planQuery(rnMeta, q, rnFile);
      return executeQuery({ file: rnFile, metadata: rnMeta, query: q, plan: p });
    };

    const lamrec = await runRn(
      "groupBy=site&replicateBy=transect&within=sum&op=mean,sum,count&column=count&subjectColumn=classcode&detailColumns=sex&v.classcode=LAMREC&orderBy=site"
    );
    expect(lamrec.groups).toEqual([
      {
        site: "S1",
        mean: null,
        sum: null,
        count: 0,
        replicatesSurveyed: 4,
        replicatesZero: 0,
        replicatesNoValue: 4,
        replicatesNotSurveyed: 0,
      },
      {
        site: "S2",
        mean: null,
        sum: null,
        count: 0,
        replicatesSurveyed: 4,
        replicatesZero: 0,
        replicatesNoValue: 4,
        replicatesNotSurveyed: 0,
      },
    ]);

    const lamrecDetail = await runRn(
      "groupBy=site&replicateBy=transect&within=sum&op=mean,count&column=count&subjectColumn=classcode&detailColumns=sex&v.classcode=LAMREC&v.sex=FEMALE&orderBy=site"
    );
    expect(lamrecDetail.groups![0]).toMatchObject({
      site: "S1",
      mean: null,
      count: 0,
      replicatesNoValue: 4,
      replicatesZero: 0,
    });

    const smel = await runRn(
      "groupBy=site&replicateBy=transect&within=sum&op=mean,sum,count&column=count&subjectColumn=classcode&v.classcode=SMEL&orderBy=site"
    );
    expect(smel.groups![0]).toMatchObject({
      site: "S1",
      sum: 6,
      mean: 1.5,
      count: 4,
      replicatesZero: 3,
      replicatesNoValue: 0,
    });
    // Partition 0 is 16 rows (row group 0); pure-zero row groups 1..3 (48 rows)
    // are skipped in Pass 2 for SMEL!
    expect(smel.rowsScanned).toBeLessThan(64 + 64);
  });
});
