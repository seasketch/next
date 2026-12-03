import { beforeAll, describe, expect, it } from "vitest";
import fs from "fs";
import { AsyncBuffer, FileMetaData, parquetMetadataAsync } from "hyparquet";
import { parquetWriteBuffer } from "hyparquet-writer";
import {
  buildCoverageIndex,
  isDataTableCoverage,
  validateDataTableCoverage,
} from "@seasketch/geostats-types";
import { parseQueryParams, QueryError } from "../../src/dataTables/params";
import { planQuery } from "../../src/dataTables/engine/plan";
import { executeQuery, resetEngineCaches } from "../../src/dataTables/engine/execute";

function asyncBufferFromFile(path: string): AsyncBuffer {
  const data = fs.readFileSync(path);
  const buffer = data.buffer.slice(
    data.byteOffset,
    data.byteOffset + data.byteLength
  );
  return {
    byteLength: buffer.byteLength,
    slice: (start: number, end?: number) => buffer.slice(start, end),
  };
}

const SPARSE = "test/dataTables/fixtures/sparse-synthetic.parquet";
const MONTHLY = "test/dataTables/fixtures/monthly-quadrat.parquet";

let fish: AsyncBuffer;
let fishMeta: FileMetaData;
let monthly: AsyncBuffer;
let monthlyMeta: FileMetaData;

beforeAll(async () => {
  fish = asyncBufferFromFile(SPARSE);
  fishMeta = await parquetMetadataAsync(fish);
  monthly = asyncBufferFromFile(MONTHLY);
  monthlyMeta = await parquetMetadataAsync(monthly);
});

async function run(qs: string, coverage?: ReturnType<typeof buildCoverageIndex>, cacheKey?: string) {
  const query = parseQueryParams(new URLSearchParams(qs));
  const plan = await planQuery(fishMeta, query, fish);
  return executeQuery({ file: fish, metadata: fishMeta, query, plan, coverage, cacheKey });
}

const base =
  "op=mean,count&column=count&groupBy=site&replicateBy=zone,transect&within=sum&subjectColumn=classcode&detailColumns=sex&q.site=GULL";

describe("replicate roster cache", () => {
  it("reuses the registered replicates across a species sweep", async () => {
    resetEngineCaches();
    const first = await run(`${base}&v.classcode=SPUL&v.sex=MALE`, undefined, "fish@1");
    expect(first.rowsScanned).toBeGreaterThan(0);
    const second = await run(`${base}&v.classcode=SPUL&v.sex=FEMALE`, undefined, "fish@1");
    const gullFirst = first.groups!.find((row) => row.site === "GULL")!;
    const gullSecond = second.groups!.find((row) => row.site === "GULL")!;
    expect(gullSecond.replicatesSurveyed).toBe(gullFirst.replicatesSurveyed);
    expect(gullSecond.count).toBe(2);
    expect(gullSecond.mean).toBeCloseTo((2 + 4) / 2, 6);
    const uncached = await run(`${base}&v.classcode=SPUL&v.sex=FEMALE`);
    expect(uncached.groups).toEqual(second.groups);
  });
});

describe("sparse replicates", () => {
  it("rejects v.* on a simple aggregate", () => {
    expect(() =>
      parseQueryParams(new URLSearchParams("op=mean&column=count&v.sex=MALE"))
    ).toThrow(QueryError);
  });

  it("rejects filtering a nothing-seen value", () => {
    expect(() =>
      parseQueryParams(
        new URLSearchParams(
          "op=mean&column=count&replicateBy=zone&within=sum&subjectColumn=classcode&effortMarkers=NO_ORG&v.classcode=NO_ORG"
        )
      )
    ).toThrow(/nothing-seen/);
  });

  it("keeps a female-only transect as zero when sex is a detail filter", async () => {
    const result = await run(
      `${base}&v.classcode=SPUL&v.sex=MALE&effortMarkers=NO_ORG`
    );
    const group = result.groups!.find((row) => row.site === "GULL");
    expect(group).toBeTruthy();
    expect(group!.count).toBe(2);
    expect(group!.replicatesZero).toBe(1);
    expect(group!.mean).toBeCloseTo(1.5, 6);
  });

  it("ignores non-numeric excluded values like q.count=not.in.(NA) in replicate mode", async () => {
    const expected = await run(
      `${base}&v.classcode=SPUL&effortMarkers=NO_ORG&coverageMode=rows_only`
    );
    const withNa = await run(
      `${base}&q.count=not.in.(NA)&v.classcode=SPUL&effortMarkers=NO_ORG&coverageMode=rows_only`
    );
    expect(withNa.groups).toEqual(expected.groups);
    expect(withNa.rowsMatched).toBe(expected.rowsMatched);
  });

  it("marks effort rows and non-contributing rows on the raw response", async () => {
    const result = await run(
      "subjectColumn=classcode&detailColumns=sex&effortMarkers=NO_ORG&v.classcode=SPUL&v.sex=MALE&q.site=GULL"
    );
    const rows = result.rows || [];
    const effort = rows.find((row) => row.classcode === "NO_ORG");
    const female = rows.find(
      (row) => row.classcode === "SPUL" && row.sex === "FEMALE" && row.transect === "1"
    );
    const male = rows.find((row) => row.sex === "MALE" && row.site === "GULL");
    expect(effort?._excludedBy).toBe("effort");
    expect(effort?._contributes).toBe(false);
    expect(female?._excludedBy).toBe("detail");
    expect(male?._contributes).toBe(true);
    expect(male?._excludedBy).toBeNull();
  });

  it("leaves a replicate out of a mean of nothing", async () => {
    const result = await run(
      "op=mean,count&column=count&groupBy=site&replicateBy=zone,transect&within=mean&subjectColumn=classcode&detailColumns=sex&q.site=GULL&v.classcode=SPUL&v.sex=MALE"
    );
    const group = result.groups!.find((row) => row.site === "GULL");
    expect(group!.replicatesNoValue).toBe(1);
    expect(group!.count).toBe(1);
  });

  it("matches nothing-seen values against the subject column only", async () => {
    const plain = await run(`${base}&v.classcode=SPUL&effortMarkers=NO_ORG`);
    const withDetailWord = await run(
      `${base}&v.classcode=SPUL&effortMarkers=NO_ORG,FEMALE`
    );
    const a = plain.groups!.find((row) => row.site === "GULL")!;
    const b = withDetailWord.groups!.find((row) => row.site === "GULL")!;
    expect(b.mean).toBe(a.mean);
    expect(b.replicatesZero).toBe(a.replicatesZero);
    // A detail filter on that word is still an ordinary detail filter.
    const females = await run(
      `${base}&v.classcode=SPUL&v.sex=FEMALE&effortMarkers=NO_ORG,FEMALE`
    );
    expect(females.groups!.find((row) => row.site === "GULL")!.mean).toBeCloseTo(
      (2 + 4) / 2,
      6
    );
  });

  it("counts an empty replicate as 0 for max and min", async () => {
    for (const within of ["max", "min"]) {
      const result = await run(
        `op=mean,count&column=count&groupBy=site&replicateBy=zone,transect&within=${within}&subjectColumn=classcode&detailColumns=sex&q.site=GULL&v.classcode=SPUL&v.sex=MALE`
      );
      const group = result.groups!.find((row) => row.site === "GULL");
      expect(group!.replicatesNoValue).toBe(0);
      expect(group!.replicatesZero).toBe(1);
      expect(group!.count).toBe(2);
      expect(group!.mean).toBe(1.5);
    }
  });

  it("explain=1 lists counted and zero replicates for one feature", async () => {
    const result = await run(
      `${base}&v.classcode=SPUL&v.sex=MALE&joinColumn=site&explain=1`
    );
    expect(result.replicates).toHaveLength(2);
    const zero = result.replicates!.find((row) => row.status === "zero");
    const counted = result.replicates!.find((row) => row.status === "counted");
    expect(zero).toMatchObject({ value: 0, contributingRows: 0, rowCount: 2 });
    expect(counted).toMatchObject({ value: 3, contributingRows: 1, rowCount: 2 });
  });

  it("rejects explain without a single join equality", () => {
    expect(() =>
      parseQueryParams(
        new URLSearchParams(
          "op=mean&column=count&replicateBy=zone&within=sum&explain=1&joinColumn=site"
        )
      )
    ).toThrow(/join-column/);
  });

  it("leaves an HSU 2014 subject out when coverage starts in 2016", async () => {
    const coverage = buildCoverageIndex(
      [
        {
          scope: { campus: "HSU" },
          subject: { classcode: "SPUL" },
          start: "2016-01-01",
          end: null,
        },
      ],
      "classcode"
    );
    const result = await run(
      "op=mean,count&column=count&groupBy=site&replicateBy=zone,transect&within=sum&subjectColumn=classcode&coverageMode=coverage_file&q.site=HSU&v.classcode=SPUL&when.start=" +
        Math.floor(Date.UTC(2014, 0, 1) / 1000) +
        "&when.end=" +
        Math.floor(Date.UTC(2015, 0, 1) / 1000),
      coverage
    );
    const group = result.groups!.find((row) => row.site === "HSU");
    expect(group!.replicatesNotSurveyed).toBe(1);
    expect(group!.count).toBe(0);
    expect(group!.mean).toBeNull();
  });
});

describe("coverage file guard", () => {
  it("rejects null, undefined, and non-arrays", () => {
    expect(isDataTableCoverage(null)).toBe(false);
    expect(isDataTableCoverage(undefined)).toBe(false);
    expect(isDataTableCoverage({})).toBe(false);
    expect(
      isDataTableCoverage([
        {
          scope: { campus: "UCSB" },
          subject: { classcode: "SPUL" },
          start: "1999-01-01",
          end: null,
        },
      ])
    ).toBe(true);
  });

  it("reports overlapping periods by record index", () => {
    const result = validateDataTableCoverage(
      [
        {
          scope: { campus: "UCSB" },
          subject: { classcode: "SPUL" },
          start: "1999-01-01",
          end: "2005-01-01",
        },
        {
          scope: { campus: "UCSB" },
          subject: { classcode: "SPUL" },
          start: "2004-01-01",
          end: null,
        },
      ],
      { subjectColumn: "classcode", surveyColumns: ["campus"] }
    );
    expect(result.errors[0].index).toBe(1);
  });
});

describe("monthly replicates stay separate under a yearly step", () => {
  it("averages twelve visits when the slider shows a year", async () => {
    const query = parseQueryParams(
      new URLSearchParams(
        "op=mean,count&column=count&groupBy=site&replicateBy=zone,transect&within=sum&q.site=Q&when.start=" +
          Math.floor(Date.UTC(2024, 0, 1) / 1000) +
          "&when.end=" +
          Math.floor(Date.UTC(2025, 0, 1) / 1000) +
          "&when.step=year"
      )
    );
    const plan = await planQuery(monthlyMeta, query, monthly);
    const result = await executeQuery({
      file: monthly,
      metadata: monthlyMeta,
      query,
      plan,
    });
    const group = result.groups![0];
    expect(group.count).toBe(12);
    expect(group.mean).toBeCloseTo((1 + 12) / 2, 6);
  });
});

describe("null measure values in replicate mode", () => {
  let nullFile: AsyncBuffer;
  let nullMeta: FileMetaData;

  beforeAll(async () => {
    const t2014Start = BigInt(Math.floor(Date.UTC(2014, 5, 29) / 1000));
    const t2014End = BigInt(Math.floor(Date.UTC(2014, 5, 30) / 1000));
    // Rows model pre-expanded and sparse monitoring edge cases:
    // - TRINIDAD_4 (transects 1 & 2): pre-expanded table where CUCMIN has
    //   numeric counts (10, 0) and LAMREC has count=null (not sampled / NA).
    // - MIXED (transect 1): SPUL FEMALE count=5 and SPUL MALE count=null.
    //   MIXED (transect 2): SPUL FEMALE count=4 and SPUL MALE count=2.
    // - ALL_NULL (transect 1): single non-effort row { KELP, count=null }.
    // - EFFORT_NULL (transect 1): single effort-marker row { NO_ORG, count=null }.
    const rows: Array<{
      site: string;
      campus: string;
      zone: string;
      transect: string;
      classcode: string;
      sex: string | null;
      count: number | null;
    }> = [
      {
        site: "TRINIDAD_4",
        campus: "CPH",
        zone: "MID",
        transect: "1",
        classcode: "CUCMIN",
        sex: null,
        count: 10,
      },
      {
        site: "TRINIDAD_4",
        campus: "CPH",
        zone: "MID",
        transect: "1",
        classcode: "LAMREC",
        sex: null,
        count: null,
      },
      {
        site: "TRINIDAD_4",
        campus: "CPH",
        zone: "OUTER",
        transect: "2",
        classcode: "CUCMIN",
        sex: null,
        count: 0,
      },
      {
        site: "TRINIDAD_4",
        campus: "CPH",
        zone: "OUTER",
        transect: "2",
        classcode: "LAMREC",
        sex: null,
        count: null,
      },
      {
        site: "MIXED",
        campus: "UCSB",
        zone: "MID",
        transect: "1",
        classcode: "SPUL",
        sex: "FEMALE",
        count: 5,
      },
      {
        site: "MIXED",
        campus: "UCSB",
        zone: "MID",
        transect: "1",
        classcode: "SPUL",
        sex: "MALE",
        count: null,
      },
      {
        site: "MIXED",
        campus: "UCSB",
        zone: "MID",
        transect: "2",
        classcode: "SPUL",
        sex: "FEMALE",
        count: 4,
      },
      {
        site: "MIXED",
        campus: "UCSB",
        zone: "MID",
        transect: "2",
        classcode: "SPUL",
        sex: "MALE",
        count: 2,
      },
      {
        site: "ALL_NULL",
        campus: "UCSB",
        zone: "MID",
        transect: "1",
        classcode: "KELP",
        sex: null,
        count: null,
      },
      {
        site: "EFFORT_NULL",
        campus: "UCSB",
        zone: "MID",
        transect: "1",
        classcode: "NO_ORG",
        sex: null,
        count: null,
      },
    ];
    const buf = parquetWriteBuffer({
      columnData: [
        { name: "site", data: rows.map((r) => r.site), type: "STRING" },
        { name: "campus", data: rows.map((r) => r.campus), type: "STRING" },
        { name: "zone", data: rows.map((r) => r.zone), type: "STRING" },
        { name: "transect", data: rows.map((r) => r.transect), type: "STRING" },
        {
          name: "classcode",
          data: rows.map((r) => r.classcode),
          type: "STRING",
        },
        { name: "sex", data: rows.map((r) => r.sex), type: "STRING" },
        { name: "count", data: rows.map((r) => r.count), type: "DOUBLE" },
        {
          name: "_when_start",
          data: rows.map(() => t2014Start),
          type: "INT64",
        },
        {
          name: "_when_end",
          data: rows.map(() => t2014End),
          type: "INT64",
        },
      ],
    });
    nullFile = {
      byteLength: buf.byteLength,
      slice: (start: number, end?: number) => buf.slice(start, end),
    };
    nullMeta = await parquetMetadataAsync(nullFile);
  });

  async function runNull(
    qs: string,
    coverage?: ReturnType<typeof buildCoverageIndex>,
    cacheKey?: string
  ) {
    const query = parseQueryParams(new URLSearchParams(qs));
    const plan = await planQuery(nullMeta, query, nullFile);
    return executeQuery({
      file: nullFile,
      metadata: nullMeta,
      query,
      plan,
      coverage,
      cacheKey,
    });
  }

  it("leaves out replicates whose matching subject rows have null count instead of zero-filling", async () => {
    resetEngineCaches();
    const lamrec = await runNull(
      "op=mean,sum,min,max,count&column=count&groupBy=site&replicateBy=zone,transect&within=sum" +
        "&subjectColumn=classcode&coverageMode=rows_only&q.site=TRINIDAD_4&v.classcode=LAMREC" +
        "&joinColumn=site&explain=1",
      undefined,
      "null@1"
    );
    const group = lamrec.groups![0];
    expect(group).toMatchObject({
      site: "TRINIDAD_4",
      mean: null,
      sum: null,
      min: null,
      max: null,
      count: 0,
      replicatesSurveyed: 2,
      replicatesZero: 0,
      replicatesNoValue: 2,
    });
    expect(lamrec.replicates).toHaveLength(2);
    for (const rep of lamrec.replicates!) {
      expect(rep).toMatchObject({
        status: "noValue",
        reason: "nullValue",
        value: null,
        contributingRows: 0,
      });
    }

    // Reusing the cached roster for a sampled species at the same site still
    // counts true zeros (transect 2 has count=0 -> mean=(10+0)/2=5).
    const cucmin = await runNull(
      "op=mean,sum,count&column=count&groupBy=site&replicateBy=zone,transect&within=sum" +
        "&subjectColumn=classcode&coverageMode=rows_only&q.site=TRINIDAD_4&v.classcode=CUCMIN",
      undefined,
      "null@1"
    );
    expect(cucmin.groups![0]).toMatchObject({
      site: "TRINIDAD_4",
      mean: 5,
      sum: 10,
      count: 2,
      replicatesZero: 1,
      replicatesNoValue: 0,
    });
  });

  it("keeps null-only subject replicates left out even when a detail filter is added", async () => {
    const result = await runNull(
      "op=mean,count&column=count&groupBy=site&replicateBy=zone,transect&within=sum" +
        "&subjectColumn=classcode&detailColumns=sex&q.site=TRINIDAD_4&v.classcode=LAMREC&v.sex=FEMALE"
    );
    expect(result.groups![0]).toMatchObject({
      site: "TRINIDAD_4",
      mean: null,
      count: 0,
      replicatesNoValue: 2,
      replicatesZero: 0,
    });
  });

  it("leaves out null-only replicates even inside a coverage_file window", async () => {
    const coverage = buildCoverageIndex(
      [
        {
          scope: { campus: "CPH" },
          subject: { classcode: "LAMREC" },
          start: "2010-01-01",
          end: null,
        },
      ],
      "classcode"
    );
    const result = await runNull(
      "op=mean,count&column=count&groupBy=site&replicateBy=zone,transect&within=sum" +
        "&subjectColumn=classcode&coverageMode=coverage_file&q.site=TRINIDAD_4&v.classcode=LAMREC",
      coverage
    );
    expect(result.groups![0]).toMatchObject({
      site: "TRINIDAD_4",
      mean: null,
      count: 0,
      replicatesNoValue: 2,
      replicatesZero: 0,
      replicatesNotSurveyed: 0,
    });
  });

  it("handles mixed numeric and null rows within a replicate across detail filters", async () => {
    // Unfiltered by sex: transect 1 has [5, null] -> 5; transect 2 has [4, 2] -> 6; mean = 5.5
    const allSex = await runNull(
      "op=mean,sum,count&column=count&groupBy=site&replicateBy=zone,transect&within=sum" +
        "&subjectColumn=classcode&detailColumns=sex&q.site=MIXED&v.classcode=SPUL"
    );
    expect(allSex.groups![0]).toMatchObject({
      site: "MIXED",
      mean: 5.5,
      sum: 11,
      count: 2,
      replicatesNoValue: 0,
    });

    // Filtered to MALE: transect 1's MALE row has count=null -> left out; transect 2 has 2 -> mean=2 (n=1)
    const males = await runNull(
      "op=mean,sum,count&column=count&groupBy=site&replicateBy=zone,transect&within=sum" +
        "&subjectColumn=classcode&detailColumns=sex&q.site=MIXED&v.classcode=SPUL&v.sex=MALE"
    );
    expect(males.groups![0]).toMatchObject({
      site: "MIXED",
      mean: 2,
      sum: 2,
      count: 1,
      replicatesNoValue: 1,
      replicatesZero: 0,
    });

    // Filtered to JUVENILE: SPUL had valid counts on both transects and 0 juveniles -> both zero (mean=0, n=2)
    const juveniles = await runNull(
      "op=mean,sum,count&column=count&groupBy=site&replicateBy=zone,transect&within=sum" +
        "&subjectColumn=classcode&detailColumns=sex&q.site=MIXED&v.classcode=SPUL&v.sex=JUVENILE"
    );
    expect(juveniles.groups![0]).toMatchObject({
      site: "MIXED",
      mean: 0,
      sum: 0,
      count: 2,
      replicatesNoValue: 0,
      replicatesZero: 2,
    });
  });

  it("does not treat a replicate with only null non-effort rows as zero for other subjects, while keeping NO_ORG effort markers as zero", async () => {
    const nonEffortNull = await runNull(
      "op=mean,count&column=count&groupBy=site&replicateBy=zone,transect&within=sum" +
        "&subjectColumn=classcode&effortMarkers=NO_ORG&q.site=ALL_NULL&v.classcode=URCHIN"
    );
    expect(nonEffortNull.groups![0]).toMatchObject({
      site: "ALL_NULL",
      mean: null,
      count: 0,
      replicatesNoValue: 1,
      replicatesZero: 0,
    });

    const effortMarkerNull = await runNull(
      "op=mean,count&column=count&groupBy=site&replicateBy=zone,transect&within=sum" +
        "&subjectColumn=classcode&effortMarkers=NO_ORG&q.site=EFFORT_NULL&v.classcode=URCHIN"
    );
    expect(effortMarkerNull.groups![0]).toMatchObject({
      site: "EFFORT_NULL",
      mean: 0,
      count: 1,
      replicatesNoValue: 0,
      replicatesZero: 1,
    });
  });
});
