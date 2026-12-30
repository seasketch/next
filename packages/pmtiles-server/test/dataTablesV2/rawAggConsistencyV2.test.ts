import { describe, expect, it } from "vitest";
import { parquetWriteBuffer } from "hyparquet-writer";
import {
  encodeSurveyedBin,
  parseV2QueryParams,
} from "@seasketch/data-tables";
import type { AsyncBuffer } from "hyparquet";
import {
  executeV2,
  type V2AggregateResult,
} from "../../src/dataTablesV2/executeV2";
import {
  executeRawV2,
  V2_ZERO_OBSERVED_STATUS,
  type ExplainedV2Replicate,
} from "../../src/dataTablesV2/rawV2";
import {
  bufferSurveyedStore,
  loadSurveyedMaskV2,
  resetSurveyedReaderCache,
  type SurveyedRangeStore,
} from "../../src/dataTablesV2/surveyedReader";
import {
  getV2ParquetMetadata,
  resetV2ParquetCaches,
} from "../../src/dataTablesV2/parquetReader";

function bufferToAsync(buf: ArrayBuffer): AsyncBuffer {
  return {
    byteLength: buf.byteLength,
    slice(start: number, end?: number) {
      return buf.slice(start, end ?? buf.byteLength);
    },
  };
}

interface EventRow {
  event_id: number;
  replicate_id: number;
  site: string;
  zone: string;
  campus: string;
  _when_start: number; // epoch seconds
  _when_end?: number; // epoch seconds
}

interface ObsRow {
  event_id: number;
  classcode?: string | null;
  sex?: string | null;
  count?: number | null;
  biomass?: number | null;
  size_cm?: number | null;
  delta_temp?: number | null;
}

function buildEventsParquet(rows: EventRow[], hasWhenEnd = false): AsyncBuffer {
  const columnData: Array<{
    name: string;
    data: unknown[];
    type?: "INT32" | "INT64" | "DOUBLE" | "STRING";
  }> = [
    { name: "event_id", data: rows.map((r) => r.event_id), type: "INT32" },
    {
      name: "replicate_id",
      data: rows.map((r) => r.replicate_id),
      type: "INT32",
    },
    { name: "site", data: rows.map((r) => r.site), type: "STRING" },
    { name: "zone", data: rows.map((r) => r.zone), type: "STRING" },
    { name: "campus", data: rows.map((r) => r.campus), type: "STRING" },
    {
      name: "_when_start",
      data: rows.map((r) => BigInt(r._when_start)),
      type: "INT64",
    },
  ];
  if (hasWhenEnd) {
    columnData.push({
      name: "_when_end",
      data: rows.map((r) => BigInt(r._when_end ?? r._when_start)),
      type: "INT64",
    });
  }
  const buf = parquetWriteBuffer({
    columnData,
    rowGroupSize: 4, // force multiple row groups to exercise pruning
  });
  return bufferToAsync(buf);
}

function buildObsParquet(
  rows: ObsRow[],
  options: { includeSubject?: boolean } = {},
): AsyncBuffer {
  const includeSubject = options.includeSubject ?? true;
  // Sort by event_id like the real v2 compiler does.
  const sorted = [...rows].sort((a, b) => a.event_id - b.event_id);
  const columnData: Array<{
    name: string;
    data: unknown[];
    type?: "INT32" | "DOUBLE" | "STRING";
  }> = [
    { name: "event_id", data: sorted.map((r) => r.event_id), type: "INT32" },
  ];
  if (includeSubject) {
    columnData.push(
      {
        name: "classcode",
        data: sorted.map((r) => r.classcode ?? null),
        type: "STRING",
      },
      {
        name: "sex",
        data: sorted.map((r) => r.sex ?? null),
        type: "STRING",
      },
    );
  }
  columnData.push(
    {
      name: "count",
      data: sorted.map((r) => (r.count === undefined ? null : r.count)),
      type: "DOUBLE",
    },
    {
      name: "biomass",
      data: sorted.map((r) => (r.biomass === undefined ? null : r.biomass)),
      type: "DOUBLE",
    },
    {
      name: "size_cm",
      data: sorted.map((r) => (r.size_cm === undefined ? null : r.size_cm)),
      type: "DOUBLE",
    },
    {
      name: "delta_temp",
      data: sorted.map((r) =>
        r.delta_temp === undefined ? null : r.delta_temp,
      ),
      type: "DOUBLE",
    },
  );

  const buf = parquetWriteBuffer({
    columnData,
    rowGroupSize: 3, // force multiple row groups to exercise event_id & subject pruning
  });
  return bufferToAsync(buf);
}

function makeMask(eventCount: number, surveyedIds: number[]): Uint8Array {
  const bytes = new Uint8Array(Math.ceil(eventCount / 8));
  for (const id of surveyedIds) {
    bytes[id >> 3] |= 1 << (id & 7);
  }
  return bytes;
}

const sec = (year: number, monthIdx: number, day: number) =>
  Math.floor(Date.UTC(year, monthIdx, day) / 1000);

const TS_2022_06 = sec(2022, 5, 15);
const TS_2022_08 = sec(2022, 7, 15);
const TS_2023_03 = sec(2023, 2, 10);
const TS_2023_09 = sec(2023, 8, 20);
const TS_2024_05 = sec(2024, 4, 1);

/**
 * Independent oracle that recomputes aggregated group stats strictly from the
 * `executeRawV2` `replicates` (`explain=1`) output, verifying 100% consistency
 * between the aggregate engine (`executeV2`) and the QA/QC path (`executeRawV2`).
 */
function assertAggMatchesRaw(
  agg: V2AggregateResult,
  groupBy: string,
  replicates: ExplainedV2Replicate[],
) {
  type Bucket = {
    sum: number;
    surveyed: number;
    zero: number;
    noValue: number;
    notSurveyed: number;
    contributed: number;
  };
  const expected = new Map<string, Bucket>();

  for (const rep of replicates) {
    const k = String(rep.group ?? "");
    let b = expected.get(k);
    if (!b) {
      b = {
        sum: 0,
        surveyed: 0,
        zero: 0,
        noValue: 0,
        notSurveyed: 0,
        contributed: 0,
      };
      expected.set(k, b);
    }
    if (rep.status === "not_surveyed") {
      b.notSurveyed += 1;
    } else if (!rep.contributes || rep.value === null) {
      b.surveyed += 1;
      b.noValue += 1;
    } else {
      b.surveyed += 1;
      b.sum += rep.value;
      b.contributed += 1;
      if (rep.value === 0) b.zero += 1;
    }
  }

  expect(agg.groups.length).toBe(expected.size);
  for (const g of agg.groups) {
    const k = String(g[groupBy] ?? "");
    const b = expected.get(k);
    expect(b, `missing group ${k}`).toBeDefined();
    expect(g.replicatesSurveyed).toBe(b!.surveyed);
    expect(g.replicatesZero).toBe(b!.zero);
    expect(g.replicatesNoValue).toBe(b!.noValue);
    expect(g.replicatesNotSurveyed).toBe(b!.notSurveyed);
    if (b!.contributed === 0) {
      expect(g.mean).toBeNull();
    } else {
      expect(g.mean).toBeCloseTo(b!.sum / b!.contributed, 10);
    }
  }
}

describe("dataTablesV2 aggregate & raw/explain consistency", () => {
  // 10 events across 3 sites, 2 zones, 2 campuses, 3 years (1 event per replicate).
  const events: EventRow[] = [
    { event_id: 0, replicate_id: 0, site: "S1", zone: "INNER", campus: "UCSB", _when_start: TS_2022_06 },
    { event_id: 1, replicate_id: 1, site: "S1", zone: "INNER", campus: "UCSB", _when_start: TS_2022_08 },
    { event_id: 2, replicate_id: 2, site: "S1", zone: "OUTER", campus: "UCSB", _when_start: TS_2023_03 },
    { event_id: 3, replicate_id: 3, site: "S1", zone: "OUTER", campus: "UCSB", _when_start: TS_2023_09 },
    { event_id: 4, replicate_id: 4, site: "S2", zone: "INNER", campus: "UCSB", _when_start: TS_2022_06 },
    { event_id: 5, replicate_id: 5, site: "S2", zone: "OUTER", campus: "VRG", _when_start: TS_2023_03 },
    { event_id: 6, replicate_id: 6, site: "S2", zone: "OUTER", campus: "VRG", _when_start: TS_2023_09 },
    { event_id: 7, replicate_id: 7, site: "S3", zone: "INNER", campus: "VRG", _when_start: TS_2023_03 },
    { event_id: 8, replicate_id: 8, site: "S3", zone: "OUTER", campus: "VRG", _when_start: TS_2024_05 },
    { event_id: 9, replicate_id: 9, site: "S3", zone: "OUTER", campus: "UCSB", _when_start: TS_2024_05 },
  ];

  // Observations covering:
  // - Multiple rows per replicate (SPUL M + F on event 0)
  // - Zero-observed surveyed replicates (event 1 for SPUL, event 4 for SPUL)
  // - Not-surveyed replicates (VRG events 5..8 did not survey STRPURAD; explicit NULL on event 5)
  // - Multi-value partial NULL (event 2 has count=0, biomass=null -> CPUE=0, BPUE=noValue)
  // - Explicit 0 count (event 6 has count=0, biomass=0, size_cm=null)
  // - Negative values (delta_temp < 0)
  const observations: ObsRow[] = [
    { event_id: 0, classcode: "SPUL", sex: "MALE", count: 4, biomass: 12.5, size_cm: 30, delta_temp: -1.5 },
    { event_id: 0, classcode: "SPUL", sex: "FEMALE", count: 6, biomass: 9.5, size_cm: 20, delta_temp: -0.5 },
    { event_id: 0, classcode: "RF_A", sex: null, count: 2, biomass: 3.0, size_cm: 15, delta_temp: 0.5 },
    // Event 1: SPUL surveyed, 0 observed (no SPUL row); RF_B observed
    { event_id: 1, classcode: "RF_B", sex: null, count: 5, biomass: 10.0, size_cm: 22, delta_temp: -2.0 },
    // Event 2: SPUL explicit count=0, biomass=null (multi-value partial null)
    { event_id: 2, classcode: "SPUL", sex: "MALE", count: 0, biomass: null, size_cm: null, delta_temp: 0 },
    // Event 3: SPUL observed, RF_A observed
    { event_id: 3, classcode: "SPUL", sex: "FEMALE", count: 8, biomass: 16.0, size_cm: 40, delta_temp: 1.0 },
    { event_id: 3, classcode: "RF_A", sex: null, count: 3, biomass: 4.5, size_cm: 18, delta_temp: -1.0 },
    // Event 4: UCSB surveyed SPUL + STRPURAD, 0 observed for SPUL, STRPURAD observed
    { event_id: 4, classcode: "STRPURAD", sex: null, count: 10, biomass: 5.0, size_cm: 5, delta_temp: -3.0 },
    // Event 5: VRG did NOT survey STRPURAD (explicit NULL row like Benthic Swath!), DID survey SPUL & RF_A
    { event_id: 5, classcode: "STRPURAD", sex: null, count: null, biomass: null, size_cm: null, delta_temp: null },
    { event_id: 5, classcode: "RF_A", sex: null, count: 7, biomass: 14.0, size_cm: 25, delta_temp: -0.25 },
    // Event 6: explicit zero count & biomass for SPUL, null size_cm
    { event_id: 6, classcode: "SPUL", sex: "MALE", count: 0, biomass: 0, size_cm: null, delta_temp: 0 },
    // Event 7: RF_B observed
    { event_id: 7, classcode: "RF_B", sex: null, count: 9, biomass: 18.0, size_cm: 28, delta_temp: 2.5 },
    // Event 8: SPUL surveyed & observed
    { event_id: 8, classcode: "SPUL", sex: "MALE", count: 12, biomass: 24.0, size_cm: 35, delta_temp: -4.0 },
    // Event 9: UCSB surveyed SPUL & STRPURAD, 0 observed for both (no rows at all!)
  ];

  // Survey coverage:
  // - SPUL: ALL events surveyed (ALL_ONES fast path!)
  // - RF_A: events 0,1,2,3,5,6,7,8,9 (event 4 NOT surveyed)
  // - RF_B: events 0,1,2,3,4,5,6,7 (events 8,9 NOT surveyed)
  // - STRPURAD: UCSB only (events 0,1,2,3,4,9); VRG (5,6,7,8) NOT surveyed
  // - _any_subject: ALL events surveyed
  const E = events.length;
  const surveyedBytes = encodeSurveyedBin({
    eventCount: E,
    subjects: {
      SPUL: makeMask(E, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]),
      RF_A: makeMask(E, [0, 1, 2, 3, 5, 6, 7, 8, 9]),
      RF_B: makeMask(E, [0, 1, 2, 3, 4, 5, 6, 7]),
      STRPURAD: makeMask(E, [0, 1, 2, 3, 4, 9]),
    },
    anySubject: makeMask(E, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]),
  });

  async function runPair(
    queryString: string,
    options?: {
      eventsRows?: EventRow[];
      obsRows?: ObsRow[];
      hasWhenEnd?: boolean;
      surveyedStore?: SurveyedRangeStore | null;
      subjectColumn?: string | null;
      skipRawCheck?: boolean;
    },
  ) {
    resetV2ParquetCaches();
    resetSurveyedReaderCache();
    const evBuf = buildEventsParquet(
      options?.eventsRows ?? events,
      options?.hasWhenEnd ?? false,
    );
    const obBuf = buildObsParquet(options?.obsRows ?? observations, {
      includeSubject: (options?.subjectColumn ?? "classcode") !== null,
    });
    const [evMeta, obMeta] = await Promise.all([
      getV2ParquetMetadata({ buffer: evBuf, etag: "test-ev" }),
      getV2ParquetMetadata({ buffer: obBuf, etag: "test-ob" }),
    ]);
    const surveyedStore =
      options?.surveyedStore === undefined
        ? bufferSurveyedStore(surveyedBytes)
        : options.surveyedStore;
    const subjectColumn =
      options?.subjectColumn === undefined ? "classcode" : options.subjectColumn;

    const query = parseV2QueryParams(queryString);
    const agg = await executeV2({
      eventsFile: evBuf,
      eventsMetadata: evMeta,
      observationsFile: obBuf,
      observationsMetadata: obMeta,
      surveyedStore,
      surveyedKey: surveyedStore ? "test/surveyed.bin" : null,
      subjectColumn,
      query,
    });

    const rawQuery = parseV2QueryParams(`${queryString}&raw=1&explain=1&limit=500`);
    const raw = await executeRawV2({
      eventsFile: evBuf,
      eventsMetadata: evMeta,
      observationsFile: obBuf,
      observationsMetadata: obMeta,
      surveyedStore,
      surveyedKey: surveyedStore ? "test/surveyed.bin" : null,
      subjectColumn,
      query: rawQuery,
    });

    if (!options?.skipRawCheck && query.groupBy && !query.when?.step) {
      expect(raw.replicates).toBeDefined();
      assertAggMatchesRaw(agg, query.groupBy, raw.replicates!);
      // Also verify `raw.groups` returned by explain=1 matches `agg.groups` identically.
      expect(raw.groups).toEqual(agg.groups);
    }
    return { agg, raw };
  }

  it("handles single species (ALL_ONES fast path) with zero-observed replicates for within=sum", async () => {
    const { agg, raw } = await runPair(
      "column=count&groupBy=site&v.classcode=SPUL&within=sum",
    );

    // S1 events: 0 (4+6=10), 1 (0 surveyed), 2 (0 explicit), 3 (8) -> mean = 18/4 = 4.5
    // S2 events: 4 (0 surveyed), 5 (0 surveyed), 6 (0 explicit) -> mean = 0
    // S3 events: 7 (0 surveyed), 8 (12), 9 (0 surveyed) -> mean = 12/3 = 4
    const bySite = new Map(agg.groups.map((g) => [g.site, g]));
    expect(bySite.get("S1")).toMatchObject({
      mean: 4.5,
      replicatesSurveyed: 4,
      replicatesZero: 2,
      replicatesNoValue: 0,
      replicatesNotSurveyed: 0,
    });
    expect(bySite.get("S2")).toMatchObject({
      mean: 0,
      replicatesSurveyed: 3,
      replicatesZero: 3,
      replicatesNoValue: 0,
      replicatesNotSurveyed: 0,
    });
    expect(bySite.get("S3")).toMatchObject({
      mean: 4,
      replicatesSurveyed: 3,
      replicatesZero: 2,
      replicatesNoValue: 0,
      replicatesNotSurveyed: 0,
    });

    // QA/QC raw rows must include synthetic zero-observed surveyed replicates with _status.
    const zeroRows = raw.rows.filter((r) => r._status === V2_ZERO_OBSERVED_STATUS);
    expect(
      zeroRows.map((r) => Number(r._replicateId)).sort((a, b) => a - b),
    ).toEqual([1, 4, 5, 7, 9]);
    for (const zr of zeroRows) {
      expect(zr.count).toBe(0);
    }
  });

  it("handles detail filter v.classcode=SPUL&v.sex=MALE with surveyed zeros preserved", async () => {
    const { agg } = await runPair(
      "column=count&groupBy=site&v.classcode=SPUL&v.sex=MALE&within=sum",
    );

    // S1: event 0 -> 4 (MALE only), event 1 -> 0, event 2 -> 0, event 3 -> 0 (only FEMALE) => mean = 1
    // S2: 0/3 = 0
    // S3: event 8 -> 12, events 7,9 -> 0 => mean = 4
    const bySite = new Map(agg.groups.map((g) => [g.site, g]));
    expect(bySite.get("S1")).toMatchObject({ mean: 1, replicatesSurveyed: 4, replicatesZero: 3 });
    expect(bySite.get("S2")).toMatchObject({ mean: 0, replicatesSurveyed: 3, replicatesZero: 3 });
    expect(bySite.get("S3")).toMatchObject({ mean: 4, replicatesSurveyed: 3, replicatesZero: 2 });
  });

  it("treats zero-observed replicates as noValue (not 0) for within=mean (size/length)", async () => {
    const { agg, raw } = await runPair(
      "column=size_cm&groupBy=site&v.classcode=SPUL&within=mean",
    );

    // S1: event 0 -> avg(30,20)=25, event 1 -> noValue (0 obs), event 2 -> noValue (explicit null), event 3 -> 40
    //     mean = (25 + 40) / 2 = 32.5, replicatesSurveyed = 4, replicatesNoValue = 2
    // S2: events 4,5 -> noValue (0 obs), event 6 -> noValue (explicit null) -> mean = null, replicatesNoValue = 3
    // S3: events 7,9 -> noValue (0 obs), event 8 -> 35 -> mean = 35, replicatesNoValue = 2
    const bySite = new Map(agg.groups.map((g) => [g.site, g]));
    expect(bySite.get("S1")).toMatchObject({
      mean: 32.5,
      replicatesSurveyed: 4,
      replicatesNoValue: 2,
      replicatesNotSurveyed: 0,
    });
    expect(bySite.get("S2")).toMatchObject({
      mean: null,
      replicatesSurveyed: 3,
      replicatesNoValue: 3,
      replicatesNotSurveyed: 0,
    });
    expect(bySite.get("S3")).toMatchObject({
      mean: 35,
      replicatesSurveyed: 3,
      replicatesNoValue: 2,
      replicatesNotSurveyed: 0,
    });

    // Synthetic zero-observed rows report null for within=mean!
    const zeroRows = raw.rows.filter((r) => r._status === V2_ZERO_OBSERVED_STATUS);
    expect(zeroRows.length).toBe(5);
    for (const zr of zeroRows) {
      expect(zr.size_cm).toBeNull();
    }
  });

  it("preserves explicit NULL on multi-value rows (count=0, biomass=null -> CPUE=0, BPUE=noValue)", async () => {
    const { agg } = await runPair(
      "column=biomass&groupBy=site&v.classcode=SPUL&within=sum",
    );

    // S1: event 0 -> 12.5+9.5=22, event 1 -> 0 (0 observed), event 2 -> noValue (explicit null biomass!), event 3 -> 16
    //     mean = (22 + 0 + 16) / 3 = 38 / 3, replicatesSurveyed = 4, replicatesNoValue = 1
    const s1 = agg.groups.find((g) => g.site === "S1")!;
    expect(s1.replicatesSurveyed).toBe(4);
    expect(s1.replicatesNoValue).toBe(1);
    expect(s1.replicatesNotSurveyed).toBe(0);
    expect(s1.mean).toBeCloseTo(38 / 3, 10);
  });

  it("treats both omitted rows and explicit NULL rows as notSurveyed when surveyed.bin bit = 0 (Benthic Swath)", async () => {
    const { agg } = await runPair(
      "column=count&groupBy=campus&v.classcode=STRPURAD&within=sum",
    );

    const byCampus = new Map(agg.groups.map((g) => [g.campus, g]));
    // UCSB surveyed events 0,1,2,3,4,9: only event 4 has count=10, rest 0 -> mean = 10/6
    expect(byCampus.get("UCSB")!.replicatesSurveyed).toBe(6);
    expect(byCampus.get("UCSB")!.replicatesNotSurveyed).toBe(0);
    expect(byCampus.get("UCSB")!.mean).toBeCloseTo(10 / 6, 10);
    // VRG (events 5,6,7,8): NOT surveyed for STRPURAD (event 5 even had an explicit NULL row!)
    expect(byCampus.get("VRG")).toMatchObject({
      mean: null,
      replicatesSurveyed: 0,
      replicatesNotSurveyed: 4,
      replicatesNoValue: 0,
    });
  });

  it("supports multi-species IN queries (OR of subject surveyed masks) and unfiltered All-fish (_any_subject)", async () => {
    // RF_A missing event 4; RF_B missing events 8,9.
    // Union (OR) of RF_A and RF_B surveyed masks covers all events 0..9!
    const { agg: multiAgg } = await runPair(
      "column=count&groupBy=site&v.classcode=in.(RF_A,RF_B)&within=sum",
    );
    const bySite = new Map(multiAgg.groups.map((g) => [g.site, g]));
    // S1: 0(2), 1(5), 2(0), 3(3) -> mean=2.5
    // S2: 4(0), 5(7), 6(0) -> mean=7/3
    // S3: 7(9), 8(0), 9(0) -> mean=3
    expect(bySite.get("S1")).toMatchObject({ mean: 2.5, replicatesSurveyed: 4, replicatesNotSurveyed: 0 });
    expect(bySite.get("S2")!.mean).toBeCloseTo(7 / 3, 10);
    expect(bySite.get("S3")).toMatchObject({ mean: 3, replicatesSurveyed: 3, replicatesNotSurveyed: 0 });

    // Unfiltered ("All fish"): uses _any_subject slice.
    const { agg: allAgg } = await runPair(
      "column=count&groupBy=site&within=sum",
    );
    const allBySite = new Map(allAgg.groups.map((g) => [g.site, g]));
    // S1: 0(12), 1(5), 2(0), 3(11) -> mean=7
    // S2: 4(10), 5(7), 6(0) -> mean=17/3
    // S3: 7(9), 8(12), 9(0) -> mean=7
    expect(allBySite.get("S1")).toMatchObject({ mean: 7, replicatesSurveyed: 4 });
    expect(allBySite.get("S2")!.mean).toBeCloseTo(17 / 3, 10);
    expect(allBySite.get("S3")).toMatchObject({ mean: 7, replicatesSurveyed: 3 });
  });

  it("handles negative values cleanly for both within=sum and within=mean", async () => {
    const { agg: sumAgg } = await runPair(
      "column=delta_temp&groupBy=site&q.site=S1&v.classcode=SPUL&within=sum",
    );
    // S1 SPUL delta_temp: event 0 (-1.5 + -0.5 = -2.0), event 1 (0), event 2 (0), event 3 (1.0) => mean = -0.25
    expect(sumAgg.groups[0]).toMatchObject({
      site: "S1",
      mean: -0.25,
      replicatesSurveyed: 4,
    });

    const { agg: meanAgg } = await runPair(
      "column=delta_temp&groupBy=site&q.site=S1&v.classcode=SPUL&within=mean",
    );
    // S1 SPUL delta_temp (within=mean): event 0 (avg(-1.5,-0.5)=-1.0), event 1 (noValue), event 2 (0), event 3 (1.0)
    // mean = (-1 + 0 + 1) / 3 = 0, replicatesNoValue = 1
    expect(meanAgg.groups[0]).toMatchObject({
      site: "S1",
      mean: 0,
      replicatesSurveyed: 4,
      replicatesNoValue: 1,
    });
  });

  it("collapses multiple event_ids sharing a single replicate_id before across-replicate mean", async () => {
    const multiEventPerRep: EventRow[] = [
      // Replicate 10 has TWO events (0 and 1) -> counts summed within replicate 10: 3 + 7 = 10
      { event_id: 0, replicate_id: 10, site: "S1", zone: "A", campus: "UCSB", _when_start: TS_2023_03 },
      { event_id: 1, replicate_id: 10, site: "S1", zone: "A", campus: "UCSB", _when_start: TS_2023_03 },
      // Replicate 11 has ONE event (2) with 0 observed -> value = 0
      { event_id: 2, replicate_id: 11, site: "S1", zone: "A", campus: "UCSB", _when_start: TS_2023_09 },
    ];
    const multiObs: ObsRow[] = [
      { event_id: 0, classcode: "SPUL", sex: null, count: 3, biomass: 3, size_cm: 10, delta_temp: 0 },
      { event_id: 1, classcode: "SPUL", sex: null, count: 7, biomass: 7, size_cm: 20, delta_temp: 0 },
    ];
    const multiSurveyed = encodeSurveyedBin({
      eventCount: 3,
      subjects: { SPUL: makeMask(3, [0, 1, 2]) },
      anySubject: makeMask(3, [0, 1, 2]),
    });

    const { agg } = await runPair(
      "column=count&groupBy=site&v.classcode=SPUL&within=sum",
      {
        eventsRows: multiEventPerRep,
        obsRows: multiObs,
        surveyedStore: bufferSurveyedStore(multiSurveyed),
      },
    );
    // Two replicates: rep 10 = 10, rep 11 = 0 -> across-replicate mean = 5 (NOT 10/3!)
    expect(agg.groups[0]).toMatchObject({
      site: "S1",
      mean: 5,
      replicatesSurveyed: 2,
      replicatesZero: 1,
    });
  });

  it("supports q.* filters, when.* interval overlaps, and when.step=year calendar series", async () => {
    const intervalEvents: EventRow[] = [
      {
        event_id: 0,
        replicate_id: 0,
        site: "S1",
        zone: "INNER",
        campus: "UCSB",
        _when_start: sec(2022, 11, 15), // spans Dec 2022 -> Jan 2023!
        _when_end: sec(2023, 0, 15),
      },
      {
        event_id: 1,
        replicate_id: 1,
        site: "S1",
        zone: "OUTER",
        campus: "UCSB",
        _when_start: sec(2023, 5, 1),
        _when_end: sec(2023, 5, 1),
      },
      {
        event_id: 2,
        replicate_id: 2,
        site: "S2",
        zone: "INNER",
        campus: "UCSB",
        _when_start: sec(2024, 2, 1),
        _when_end: sec(2024, 2, 1),
      },
    ];
    const intervalObs: ObsRow[] = [
      { event_id: 0, classcode: "SPUL", sex: "MALE", count: 10, biomass: 10, size_cm: 20, delta_temp: 0 },
      { event_id: 1, classcode: "SPUL", sex: "MALE", count: 4, biomass: 4, size_cm: 20, delta_temp: 0 },
      { event_id: 2, classcode: "SPUL", sex: "MALE", count: 6, biomass: 6, size_cm: 20, delta_temp: 0 },
    ];
    const intervalSurveyed = encodeSurveyedBin({
      eventCount: 3,
      subjects: { SPUL: makeMask(3, [0, 1, 2]) },
      anySubject: makeMask(3, [0, 1, 2]),
    });

    const startSec = sec(2022, 0, 1);
    const endSec = sec(2025, 0, 1);

    const { agg } = await runPair(
      `column=count&groupBy=site&q.campus=UCSB&v.classcode=SPUL&when.start=${startSec}&when.end=${endSec}&when.step=year&within=sum`,
      {
        eventsRows: intervalEvents,
        obsRows: intervalObs,
        hasWhenEnd: true,
        surveyedStore: bufferSurveyedStore(intervalSurveyed),
      },
    );

    expect(agg.series).toBeDefined();
    expect(agg.series!.steps).toEqual(["2022", "2023", "2024"]);

    const bySiteStep = new Map(
      agg.groups.map((g) => [`${g.site}|${g.step}`, g]),
    );
    // S1 in 2022: event 0 (10) -> mean 10
    expect(bySiteStep.get("S1|2022")).toMatchObject({ mean: 10, replicatesSurveyed: 1 });
    // S1 in 2023: event 0 (10, spans into 2023!) + event 1 (4) -> mean 7
    expect(bySiteStep.get("S1|2023")).toMatchObject({ mean: 7, replicatesSurveyed: 2 });
    // S2 in 2024: event 2 (6) -> mean 6
    expect(bySiteStep.get("S2|2024")).toMatchObject({ mean: 6, replicatesSurveyed: 1 });
  });

  it("supports summary tables without surveyed.bin or subjectColumn (e.g. Human Use)", async () => {
    const summaryEvents: EventRow[] = [
      { event_id: 0, replicate_id: 0, site: "S1", zone: "A", campus: "HU", _when_start: TS_2023_03 },
      { event_id: 1, replicate_id: 1, site: "S1", zone: "A", campus: "HU", _when_start: TS_2023_09 },
      { event_id: 2, replicate_id: 2, site: "S1", zone: "A", campus: "HU", _when_start: TS_2024_05 },
    ];
    const summaryObs: ObsRow[] = [
      { event_id: 0, count: 0, biomass: 0, size_cm: null, delta_temp: 0 },
      { event_id: 1, count: 12, biomass: 12, size_cm: null, delta_temp: 0 },
      { event_id: 2, count: null, biomass: null, size_cm: null, delta_temp: null },
    ];

    const { agg } = await runPair("column=count&groupBy=site&within=sum", {
      eventsRows: summaryEvents,
      obsRows: summaryObs,
      surveyedStore: null,
      subjectColumn: null,
    });

    // Event 0: explicit 0; Event 1: 12; Event 2: explicit NULL -> noValue!
    expect(agg.groups).toHaveLength(1);
    expect(agg.groups[0]).toMatchObject({
      site: "S1",
      mean: 6,
      replicatesSurveyed: 3,
      replicatesZero: 1,
      replicatesNoValue: 1,
      replicatesNotSurveyed: 0,
    });
  });

  it("short-circuits ALL_ONES slices with 0 extra reads and coalesces multi-species ranges", async () => {
    resetSurveyedReaderCache();
    let rangeReadCalls = 0;
    const baseStore = bufferSurveyedStore(surveyedBytes);
    const countingStore: SurveyedRangeStore = {
      async stat(key) {
        return baseStore.stat(key);
      },
      async getRange(key, offset, length) {
        rangeReadCalls += 1;
        return baseStore.getRange(key, offset, length);
      },
    };

    // First call reads directory (1 range GET), then SPUL is ALL_ONES (0 slice reads!).
    const spulRes = await loadSurveyedMaskV2({
      store: countingStore,
      key: "counting/surveyed.bin",
      subjectFilters: [{ column: "classcode", op: "eq", value: "SPUL" }],
    });
    expect(spulRes).not.toBeNull();
    expect(spulRes!.rangesFetched).toBe(0);
    expect(spulRes!.bytesFetched).toBe(0);
    expect(rangeReadCalls).toBe(1); // directory only!

    // Second call uses cached directory AND coalesces RF_A + RF_B + STRPURAD into ONE range GET!
    const multiRes = await loadSurveyedMaskV2({
      store: countingStore,
      key: "counting/surveyed.bin",
      subjectFilters: [
        { column: "classcode", op: "in", values: ["RF_A", "RF_B", "STRPURAD"] },
      ],
    });
    expect(multiRes).not.toBeNull();
    expect(multiRes!.rangesFetched).toBe(1);
    expect(rangeReadCalls).toBe(2); // 1 coalesced range GET for all 3 slices!
  });

  it("routes q.<col> filters on promoted observation columns to observations.parquet and still rejects unknown columns with 400", async () => {
    // `sex` lives on observations.parquet (not events.parquet). A client sending
    // `q.sex=MALE` (e.g. for a compiler-promoted observation column not listed in
    // `observationDetailColumns`) must match `v.sex=MALE` identically in both
    // `executeV2` and `executeRawV2`.
    const viaQ = await runPair(
      "column=count&groupBy=site&v.classcode=SPUL&q.sex=MALE&within=sum",
    );
    const viaV = await runPair(
      "column=count&groupBy=site&v.classcode=SPUL&v.sex=MALE&within=sum",
    );
    expect(viaQ.agg.groups).toEqual(viaV.agg.groups);
    expect(viaQ.raw.rows).toEqual(viaV.raw.rows);

    // A genuinely nonexistent column must still fail with HTTP 400.
    await expect(
      runPair("column=count&groupBy=site&q.no_such_col=foo&within=sum"),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("Data Tables v2 weighted mean aggregation (executeV2 + rawV2)", () => {
  it("computes row-level frequency-weighted mean (pooled vs equal across replicates), handles zero/negative/null weights, and supports when.step", async () => {
    resetV2ParquetCaches();
    resetSurveyedReaderCache();

    // 4 surveys at S1 across 2023 and 2024:
    //   ev 0 (2023): rows (size=2, count=1), (size=10, count=9) -> within weighted = 9.2, weight = 10
    //   ev 1 (2023): rows (size=4, count=20)                    -> within weighted = 4.0, weight = 20
    //   ev 2 (2024): rows (size=5, count=0), (size=9, count=-2), (size=7, count=null) -> ALL invalid weights => no_value!
    //   ev 3 (2024): rows (size=6, count=3), (size=12, count=0), (size=10, count=1)   -> ignores count=0 => (18+10)/4 = 7.0, weight = 4
    // Site S1 overall:
    //   acrossWeighting=weighted: (92 + 80 + 28) / (10 + 20 + 4) = 200 / 34 = 5.882352941...
    //   acrossWeighting=equal:    (9.2 + 4.0 + 7.0) / 3 = 20.2 / 3 = 6.733333333...
    const eventsFile = bufferToAsync(
      parquetWriteBuffer({
        columnData: [
          { name: "event_id", data: [0, 1, 2, 3], type: "INT32" },
          { name: "replicate_id", data: [0, 1, 2, 3], type: "INT32" },
          { name: "site", data: ["S1", "S1", "S1", "S1"], type: "STRING" },
          {
            name: "_when_start",
            data: [
              BigInt(Math.floor(Date.UTC(2023, 4, 1) / 1000)),
              BigInt(Math.floor(Date.UTC(2023, 6, 1) / 1000)),
              BigInt(Math.floor(Date.UTC(2024, 4, 1) / 1000)),
              BigInt(Math.floor(Date.UTC(2024, 6, 1) / 1000)),
            ],
            type: "INT64",
          },
          {
            name: "_when_end",
            data: [
              BigInt(Math.floor(Date.UTC(2023, 4, 1) / 1000)),
              BigInt(Math.floor(Date.UTC(2023, 6, 1) / 1000)),
              BigInt(Math.floor(Date.UTC(2024, 4, 1) / 1000)),
              BigInt(Math.floor(Date.UTC(2024, 6, 1) / 1000)),
            ],
            type: "INT64",
          },
        ],
      }),
    );

    const obsFile = bufferToAsync(
      parquetWriteBuffer({
        columnData: [
          { name: "event_id", data: [0, 0, 1, 2, 2, 2, 3, 3, 3], type: "INT32" },
          {
            name: "classcode",
            data: [
              "STRPUR",
              "STRPUR",
              "STRPUR",
              "STRPUR",
              "STRPUR",
              "STRPUR",
              "STRPUR",
              "STRPUR",
              "STRPUR",
            ],
            type: "STRING",
          },
          {
            name: "size_cm",
            data: [2, 10, 4, 5, 9, 7, 6, 12, 10],
            type: "DOUBLE",
          },
          {
            name: "count",
            data: [1, 9, 20, 0, -2, null, 3, 0, 1],
            type: "DOUBLE",
          },
        ],
      }),
    );

    const mask = new Uint8Array([0b1111]);
    const surveyedBytes = encodeSurveyedBin({
      eventCount: 4,
      subjects: { STRPUR: mask },
      anySubject: mask,
    });
    const surveyedStore = bufferSurveyedStore(surveyedBytes);
    const [eventsMetadata, observationsMetadata] = await Promise.all([
      getV2ParquetMetadata({ buffer: eventsFile, etag: "weighted-ev" }),
      getV2ParquetMetadata({ buffer: obsFile, etag: "weighted-obs" }),
    ]);

    const run = async (qs: string) => {
      const base = {
        eventsFile,
        eventsMetadata,
        observationsFile: obsFile,
        observationsMetadata,
        surveyedStore,
        surveyedKey: "weighted-mean-test/surveyed.bin",
        subjectColumn: "classcode",
      };
      const agg = await executeV2({
        ...base,
        query: parseV2QueryParams(new URLSearchParams(qs)),
      });
      const raw = await executeRawV2({
        ...base,
        query: parseV2QueryParams(new URLSearchParams(`${qs}&explain=1`)),
      });
      return { agg, raw };
    };

    // 1. Pooled individual-weighted mean (`acrossWeighting=weighted`)
    const pooled = await run(
      "column=size_cm&groupBy=site&v.classcode=STRPUR&within=mean&weight=count&acrossWeighting=weighted",
    );
    expect(pooled.agg.groups).toHaveLength(1);
    expect(pooled.agg.groups[0].mean).toBeCloseTo(200 / 34, 10);
    expect(pooled.agg.groups[0].replicatesSurveyed).toBe(4);
    expect(pooled.agg.groups[0].replicatesNoValue).toBe(1);
    expect(pooled.raw.groups).toEqual(pooled.agg.groups);

    // Recompute weighted mean directly from `raw.replicates` to confirm 1:1 consistency
    const contribReps = pooled.raw.replicates!.filter((r) => r.contributes);
    expect(contribReps.map((r) => r.weight)).toEqual([10, 20, 4]);
    const recomputedPooled =
      contribReps.reduce((acc, r) => acc + r.value! * r.weight!, 0) /
      contribReps.reduce((acc, r) => acc + r.weight!, 0);
    expect(recomputedPooled).toBeCloseTo(pooled.agg.groups[0].mean!, 10);

    // 2. Equal-per-replicate mean of weighted transect means (`acrossWeighting=equal`)
    const equalRep = await run(
      "column=size_cm&groupBy=site&v.classcode=STRPUR&within=mean&weight=count&acrossWeighting=equal",
    );
    expect(equalRep.agg.groups[0].mean).toBeCloseTo((9.2 + 4.0 + 7.0) / 3, 10);
    expect(equalRep.raw.groups).toEqual(equalRep.agg.groups);

    // 3. Time-series (`when.step=year`) pooled weighted mean
    const ts = await executeV2({
      eventsFile,
      eventsMetadata,
      observationsFile: obsFile,
      observationsMetadata,
      surveyedStore,
      surveyedKey: "weighted-mean-test/surveyed.bin",
      subjectColumn: "classcode",
      query: parseV2QueryParams(
        new URLSearchParams(
          `column=size_cm&groupBy=site&v.classcode=STRPUR&within=mean&weight=count&acrossWeighting=weighted&when.start=${Math.floor(Date.UTC(2023, 0, 1) / 1000)}&when.end=${Math.floor(Date.UTC(2025, 0, 1) / 1000)}&when.step=year`,
        ),
      ),
    });
    const y2023 = ts.groups.find((g) => g.step === "2023")!;
    const y2024 = ts.groups.find((g) => g.step === "2024")!;
    // 2023: (92 + 80) / (10 + 20) = 172 / 30
    expect(y2023.mean).toBeCloseTo(172 / 30, 10);
    // 2024: only ev 3 contributes -> 7.0, ev 2 is noValue
    expect(y2024.mean).toBeCloseTo(7.0, 10);
    expect(y2024.replicatesNoValue).toBe(1);

    // 4. Rejects unknown or non-numeric weight column with 400
    await expect(
      run("column=size_cm&groupBy=site&within=mean&weight=missing_col"),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      run("column=size_cm&groupBy=site&within=mean&weight=classcode"),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("computes event-level effort-weighted sum across observed and folded-zero replicates (MARINe CBS area weighting)", async () => {
    resetV2ParquetCaches();
    resetSurveyedReaderCache();

    // 3 surveys at S1:
    //   ev 0: density=0.5, area_m2=200 (observed)
    //   ev 1: 0 observed (folded into surveyed.bin), area_m2=100 -> contributes 0 with weight 100!
    //   ev 2: density=1.0, area_m2=0 (non-positive area) -> excluded as no_value!
    // Weighted density = (0.5 * 200 + 0 * 100) / (200 + 100) = 100 / 300 = 1/3
    const eventsFile = bufferToAsync(
      parquetWriteBuffer({
        columnData: [
          { name: "event_id", data: [0, 1, 2], type: "INT32" },
          { name: "replicate_id", data: [0, 1, 2], type: "INT32" },
          { name: "site", data: ["S1", "S1", "S1"], type: "STRING" },
          { name: "area_m2", data: [200, 100, 0], type: "DOUBLE" },
        ],
      }),
    );
    const obsFile = bufferToAsync(
      parquetWriteBuffer({
        columnData: [
          { name: "event_id", data: [0, 2], type: "INT32" },
          { name: "species", data: ["PISOCH", "PISOCH"], type: "STRING" },
          { name: "density", data: [0.5, 1.0], type: "DOUBLE" },
        ],
      }),
    );
    const mask = new Uint8Array([0b111]);
    const surveyedBytes = encodeSurveyedBin({
      eventCount: 3,
      subjects: { PISOCH: mask },
      anySubject: mask,
    });
    const surveyedStore = bufferSurveyedStore(surveyedBytes);
    const [eventsMetadata, observationsMetadata] = await Promise.all([
      getV2ParquetMetadata({ buffer: eventsFile, etag: "weighted-ev" }),
      getV2ParquetMetadata({ buffer: obsFile, etag: "weighted-obs" }),
    ]);

    const query = parseV2QueryParams(
      new URLSearchParams(
        "column=density&groupBy=site&v.species=PISOCH&within=sum&weight=area_m2&acrossWeighting=weighted",
      ),
    );
    const agg = await executeV2({
      eventsFile,
      eventsMetadata,
      observationsFile: obsFile,
      observationsMetadata,
      surveyedStore,
      surveyedKey: "area-weight-test/surveyed.bin",
      subjectColumn: "species",
      query,
    });
    expect(agg.groups[0].mean).toBeCloseTo(1 / 3, 10);
    expect(agg.groups[0].replicatesSurveyed).toBe(3);
    expect(agg.groups[0].replicatesZero).toBe(1);
    expect(agg.groups[0].replicatesNoValue).toBe(1);

    const raw = await executeRawV2({
      eventsFile,
      eventsMetadata,
      observationsFile: obsFile,
      observationsMetadata,
      surveyedStore,
      surveyedKey: "area-weight-test/surveyed.bin",
      subjectColumn: "species",
      query: { ...query, raw: true, explain: true },
    });
    expect(raw.groups).toEqual(agg.groups);
    expect(raw.replicates!.map((r) => ({ status: r.status, value: r.value, weight: r.weight }))).toEqual([
      { status: "observed", value: 0.5, weight: 200 },
      { status: V2_ZERO_OBSERVED_STATUS, value: 0, weight: 100 },
      { status: "no_value", value: null, weight: null },
    ]);
  });

  it("computes observation-level effort-weighted sum without double-counting multi-species surveys (Reef Check Transect_n)", async () => {
    resetV2ParquetCaches();
    resetSurveyedReaderCache();

    // 2 surveys at S1 with explicit zeros preserved in observations.parquet:
    //   ev 0: WOLF_EEL (count=0, transect_n=6), KELP_BASS (count=4, transect_n=18), SHEEPHEAD (count=2, transect_n=18)
    //   ev 1: WOLF_EEL (count=1, transect_n=12), KELP_BASS (count=1, transect_n=6), SHEEPHEAD (count=1, transect_n=6)
    const eventsFile = bufferToAsync(
      parquetWriteBuffer({
        columnData: [
          { name: "event_id", data: [0, 1], type: "INT32" },
          { name: "replicate_id", data: [0, 1], type: "INT32" },
          { name: "site", data: ["S1", "S1"], type: "STRING" },
        ],
      }),
    );
    const obsFile = bufferToAsync(
      parquetWriteBuffer({
        columnData: [
          { name: "event_id", data: [0, 0, 0, 1, 1, 1], type: "INT32" },
          {
            name: "species",
            data: ["WOLF_EEL", "KELP_BASS", "SHEEPHEAD", "WOLF_EEL", "KELP_BASS", "SHEEPHEAD"],
            type: "STRING",
          },
          { name: "count", data: [0, 4, 2, 1, 1, 1], type: "DOUBLE" },
          { name: "transect_n", data: [6, 18, 18, 12, 6, 6], type: "DOUBLE" },
        ],
      }),
    );
    const mask = new Uint8Array([0b11]);
    const surveyedBytes = encodeSurveyedBin({
      eventCount: 2,
      subjects: { WOLF_EEL: mask, KELP_BASS: mask, SHEEPHEAD: mask },
      anySubject: mask,
    });
    const surveyedStore = bufferSurveyedStore(surveyedBytes);
    const [eventsMetadata, observationsMetadata] = await Promise.all([
      getV2ParquetMetadata({ buffer: eventsFile, etag: "weighted-ev" }),
      getV2ParquetMetadata({ buffer: obsFile, etag: "weighted-obs" }),
    ]);

    // Single species WOLF_EEL: (0 * 6 + 1 * 12) / (6 + 12) = 12 / 18 = 2/3
    const wolf = await executeV2({
      eventsFile,
      eventsMetadata,
      observationsFile: obsFile,
      observationsMetadata,
      surveyedStore,
      surveyedKey: "transect-weight-test/surveyed.bin",
      subjectColumn: "species",
      query: parseV2QueryParams(
        new URLSearchParams(
          "column=count&groupBy=site&v.species=WOLF_EEL&within=sum&weight=transect_n&acrossWeighting=weighted",
        ),
      ),
    });
    expect(wolf.groups[0].mean).toBeCloseTo(12 / 18, 10);

    // Multi-species KELP_BASS + SHEEPHEAD:
    //   ev 0: sum = 4 + 2 = 6, weight = avg(18, 18) = 18 (NOT 36!)
    //   ev 1: sum = 1 + 1 = 2, weight = avg(6, 6) = 6 (NOT 12!)
    //   weighted mean = (6 * 18 + 2 * 6) / (18 + 6) = 120 / 24 = 5.0
    const multi = await executeV2({
      eventsFile,
      eventsMetadata,
      observationsFile: obsFile,
      observationsMetadata,
      surveyedStore,
      surveyedKey: "transect-weight-test/surveyed.bin",
      subjectColumn: "species",
      query: parseV2QueryParams(
        new URLSearchParams(
          "column=count&groupBy=site&v.species=in.(KELP_BASS,SHEEPHEAD)&within=sum&weight=transect_n&acrossWeighting=weighted",
        ),
      ),
    });
    expect(multi.groups[0].mean).toBeCloseTo(5.0, 10);
  });
});
