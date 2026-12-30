import { AsyncBuffer, FileMetaData } from "hyparquet";
import {
  AcrossReplicateWeighting,
  CalendarPeriod,
  ParsedV2Query,
  V2Filter,
  V2WhenFilter,
  WithinReplicateOp,
  generateCalendarPeriods,
  isEventSurveyed,
} from "@seasketch/data-tables";
import {
  CompiledV2Filter,
  PruneResult,
  ReadV2Column,
  V2ColumnInfo,
  compileV2Filters,
  createV2ColumnReader,
  decodeV2Spans,
  extractV2Columns,
  matchesV2Filter,
  normalizeV2Value,
  pruneRowGroupsV2,
  rowMatchesV2When,
} from "./parquetReader";
import {
  V2QueryError,
  V2_EVENT_ID_COLUMN,
  V2_REPLICATE_ID_COLUMN,
  V2_WHEN_END_COLUMN,
  V2_WHEN_START_COLUMN,
} from "./params";
import {
  SurveyedRangeStore,
  loadSurveyedMaskV2,
} from "./surveyedReader";

export const MAX_V2_WHEN_STEPS = 40000;

export interface V2SeriesStepStat {
  step: string;
  rows: number;
  groups: number;
}

export interface V2QuerySeries {
  step: string;
  steps: string[];
  min: number;
  max: number;
  scaleMin: number;
  scaleMax: number;
  hasZero: boolean;
  stepStats: V2SeriesStepStat[];
}

export interface V2AggregateGroupRow {
  [key: string]: unknown;
  mean: number | null;
  replicatesSurveyed: number;
  replicatesZero: number;
  replicatesNoValue: number;
  replicatesNotSurveyed: number;
}

export interface V2ExecutionStats {
  eventsTotal: number;
  eventsScanned: number;
  eventsMatched: number;
  observationsTotal: number;
  observationsScanned: number;
  observationsMatched: number;
  eventRowGroupsTotal: number;
  eventRowGroupsScanned: number;
  observationRowGroupsTotal: number;
  observationRowGroupsScanned: number;
  surveyedRangesFetched: number;
  surveyedBytesFetched: number;
  eventsMs: number;
  surveyedMs: number;
  observationsMs: number;
  finalizeMs: number;
}

export interface V2QueryInput {
  eventsFile: AsyncBuffer;
  eventsMetadata: FileMetaData;
  observationsFile: AsyncBuffer;
  observationsMetadata: FileMetaData;
  /** Optional `surveyed.bin` store & key (null for summary tables without a subject column). */
  surveyedStore?: SurveyedRangeStore | null;
  surveyedKey?: string | null;
  /** Configured subject column name (from `column-stats.json` v2 metadata), or `null`. */
  subjectColumn: string | null;
  query: ParsedV2Query;
  /** Optional cache key prefixes (e.g. `${revPrefix}/events@${etag}`). */
  eventsCacheKey?: string;
  observationsCacheKey?: string;
}

export interface V2AggregateResult {
  groups: V2AggregateGroupRow[];
  series?: V2QuerySeries;
  stats: V2ExecutionStats;
}

/**
 * Shared Step 1 output: active events after `q.*` and `when.*` filtering,
 * mapped onto dense local replicate slots `0..localRepCount-1`.
 *
 * Used identically by both `executeV2` (aggregated) and `executeRawV2` (QA/QC)
 * so raw-row inspection and aggregated statistics can never diverge.
 */
export interface ActiveEventsScanResult {
  eventCount: number;
  /** `eventToLocalRep[eventId]` is `0..localRepCount-1` if active, `-1` if filtered out. */
  eventToLocalRep: Int32Array;
  minActiveEventId: number;
  maxActiveEventId: number;
  localRepCount: number;
  /** Original `replicate_id` from `events.parquet` for each local replicate `0..localRepCount-1`. */
  localRepOriginalId: Int32Array;
  /** Compact group index `0..groupValues.length-1` per local replicate (empty if `!query.groupBy`). */
  localRepGroupIdx: Int32Array;
  /** Representative `event_id` for each local replicate (first active event encountered). */
  localRepFirstEventId: Int32Array;
  /** Number of active events mapped to each local replicate. */
  localRepEventCount: Uint32Array;
  /** Unique `groupBy` values indexed by `localRepGroupIdx`. */
  groupValues: unknown[];
  /** `_when_start` / `_when_end` (epoch seconds) per local replicate when temporal columns exist. */
  localRepWhenStart: Float64Array | null;
  localRepWhenEnd: Float64Array | null;
  /** Positive survey-level weight per local replicate when `query.weightColumn` lives in `events.parquet` (0 if missing/non-positive). */
  localRepEventWeight: Float64Array | null;
  hasWhenColumns: boolean;
  eventColumns: Map<string, V2ColumnInfo>;
  eventsPrune: PruneResult;
  eventsScanned: number;
  eventsMatched: number;
  readEventsColumn: ReadV2Column;
}

/**
 * Shared Step 2 output: per-replicate surveyed flags (`Uint8Array(localRepCount)`).
 */
export interface SurveyedEvaluationResult {
  /** `repSurveyed[rIdx] === 1` iff at least one active event in replicate `rIdx` was surveyed. */
  repSurveyed: Uint8Array;
  /** Event-level bitset mask from `surveyed.bin` (or `null` when no `surveyed.bin` exists). */
  eventSurveyedMask: Uint8Array | null;
  /** True when `surveyed.bin` was present and loaded. */
  hasSurveyedBin: boolean;
  rangesFetched: number;
  bytesFetched: number;
}

/**
 * Shared Step 3 output: per-replicate observation accumulators (`within` collapse).
 */
export interface ReplicateObservationAccumulators {
  /** Sum of matched numeric values for `query.column` in each local replicate. */
  repSum: Float64Array;
  /** Count of matched non-null numeric values for `query.column` in each local replicate. */
  repValCount: Uint32Array;
  /** Weighted sum `SUM(val * w)` over rows with finite `val` and `w > 0` (when weight column is in `observations.parquet`). */
  repWeightedSum: Float64Array | null;
  /** Sum of positive weights `SUM(w)` over rows with finite `val` and `w > 0` (when weight column is in `observations.parquet`). */
  repWeightSum: Float64Array | null;
  /** Count of rows with finite `val` and positive weight `w > 0` (when weight column is in `observations.parquet`). */
  repWeightValCount: Uint32Array | null;
  /** Where the active `query.weightColumn` resides (`"observations"`, `"events"`, or `null`). */
  weightLocation: "observations" | "events" | null;
  /** Count of all matched observation rows (including non-null/null) in each local replicate. */
  repRowCount: Uint32Array;
  /** `1` if any matched observation row in this replicate had an explicit `NULL` for `query.column`. */
  repSawExplicitNull: Uint8Array;
  obsColumns: Map<string, V2ColumnInfo>;
  obsPrune: PruneResult;
  observationsScanned: number;
  observationsMatched: number;
  readObsColumn: ReadV2Column;
}

export function resolveV2WeightColumn(
  weightColumn: string | null | undefined,
  eventColumns: Map<string, V2ColumnInfo>,
  obsColumns: Map<string, V2ColumnInfo>,
): { column: string | null; location: "observations" | "events" | null } {
  if (!weightColumn) {
    return { column: null, location: null };
  }
  const obsCol = obsColumns.get(weightColumn);
  if (obsCol) {
    if (obsCol.kind !== "number") {
      throw new V2QueryError(
        `Weight column "${weightColumn}" in observations.parquet must be numeric.`,
        400,
      );
    }
    return { column: weightColumn, location: "observations" };
  }
  const evCol = eventColumns.get(weightColumn);
  if (evCol) {
    if (evCol.kind !== "number") {
      throw new V2QueryError(
        `Weight column "${weightColumn}" in events.parquet must be numeric.`,
        400,
      );
    }
    return { column: weightColumn, location: "events" };
  }
  throw new V2QueryError(
    `Unknown weight column "${weightColumn}" in v2 table.`,
    400,
  );
}

/** Converts Parquet values to clean JSON-safe primitives. */
export function toV2JsonValue(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value === "bigint") return Number(value);
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Uint8Array) return new TextDecoder().decode(value);
  return value;
}

function comparableV2Value(value: unknown): unknown {
  if (typeof value === "bigint") return Number(value);
  if (value instanceof Date) return value.getTime();
  if (value instanceof Uint8Array) return new TextDecoder().decode(value);
  return value;
}

export function compareV2Values(rawA: unknown, rawB: unknown): number {
  const a = comparableV2Value(rawA);
  const b = comparableV2Value(rawB);
  if (a === null || a === undefined) {
    return b === null || b === undefined ? 0 : 1;
  }
  if (b === null || b === undefined) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/**
 * Step 1 (shared): scan `events.parquet` reading only `event_id`, `replicate_id`,
 * `groupBy` (when requested), `_when_start`/`_when_end` (when temporal filtering
 * or `when.step` is active), and active `q.*` columns.
 */
export async function scanActiveEventsV2(
  input: V2QueryInput,
  options?: { alwaysReadWhen?: boolean },
): Promise<ActiveEventsScanResult> {
  const {
    eventsFile,
    eventsMetadata,
    observationsMetadata,
    query,
    eventsCacheKey,
  } = input;
  const eventColumns = extractV2Columns(eventsMetadata);
  const obsColumnsForWeight = extractV2Columns(observationsMetadata);
  const weightInfo = resolveV2WeightColumn(
    query.weightColumn,
    eventColumns,
    obsColumnsForWeight,
  );
  const eventWeightCol =
    weightInfo.location === "events" ? weightInfo.column : null;

  if (!eventColumns.has(V2_EVENT_ID_COLUMN)) {
    throw new V2QueryError(
      `events.parquet is missing required "${V2_EVENT_ID_COLUMN}" column.`,
      500,
    );
  }
  if (!eventColumns.has(V2_REPLICATE_ID_COLUMN)) {
    throw new V2QueryError(
      `events.parquet is missing required "${V2_REPLICATE_ID_COLUMN}" column.`,
      500,
    );
  }
  if (query.groupBy && !eventColumns.has(query.groupBy)) {
    throw new V2QueryError(
      `Unknown groupBy column "${query.groupBy}" in events.parquet.`,
      400,
    );
  }

  const compiledSurveyFilters = compileV2Filters(
    query.surveyFilters,
    eventColumns,
    "events.parquet",
  );
  const hasWhenColumns =
    eventColumns.has(V2_WHEN_START_COLUMN) &&
    eventColumns.has(V2_WHEN_END_COLUMN);
  const activeWhen: V2WhenFilter | null =
    query.when && hasWhenColumns ? query.when : null;

  const eventsPrune = await pruneRowGroupsV2({
    metadata: eventsMetadata,
    filters: compiledSurveyFilters,
    when: activeWhen,
    file: eventsFile,
  });

  const eventCount = eventsPrune.totalRows;
  const eventToLocalRep = new Int32Array(eventCount);
  eventToLocalRep.fill(-1);

  const readEventsColumn = createV2ColumnReader({
    file: eventsFile,
    metadata: eventsMetadata,
    cacheKey: eventsCacheKey,
  });

  const needWhenForOutput =
    hasWhenColumns &&
    Boolean(activeWhen?.step || options?.alwaysReadWhen);

  // Map original replicate_id -> compact local replicate index 0..K-1.
  const origRepToLocal = new Map<number, number>();
  const localRepOriginalIdList: number[] = [];
  const localRepGroupIdxList: number[] = [];
  const localRepFirstEventIdList: number[] = [];
  const localRepEventCountList: number[] = [];
  const localRepWhenStartList: number[] = [];
  const localRepWhenEndList: number[] = [];
  const localRepEventWeightSumList: number[] = [];
  const localRepEventWeightCountList: number[] = [];

  const groupKeyToIdx = new Map<string, number>();
  const groupValues: unknown[] = [];

  let minActiveEventId = eventCount;
  let maxActiveEventId = -1;
  let eventsScanned = 0;
  let eventsMatched = 0;

  const filterColNames = Array.from(
    new Set(compiledSurveyFilters.map((f) => f.column)),
  );

  for (const span of decodeV2Spans(eventsPrune.spans)) {
    const spanLen = span.rowEnd - span.rowStart;
    eventsScanned += spanLen;

    const needWhenThisSpan =
      needWhenForOutput || Boolean(activeWhen && !span.whenSaturated);

    const colsToRead = new Set<string>([
      V2_EVENT_ID_COLUMN,
      V2_REPLICATE_ID_COLUMN,
      ...filterColNames,
    ]);
    if (query.groupBy) colsToRead.add(query.groupBy);
    if (eventWeightCol) colsToRead.add(eventWeightCol);
    if (needWhenThisSpan) {
      colsToRead.add(V2_WHEN_START_COLUMN);
      colsToRead.add(V2_WHEN_END_COLUMN);
    }

    const loaded = new Map<string, unknown[]>();
    await Promise.all(
      [...colsToRead].map(async (name) => {
        loaded.set(name, await readEventsColumn(name, span));
      }),
    );

    const evIdData = loaded.get(V2_EVENT_ID_COLUMN)!;
    const repIdData = loaded.get(V2_REPLICATE_ID_COLUMN)!;
    const groupData = query.groupBy ? loaded.get(query.groupBy)! : null;
    const eventWeightData = eventWeightCol ? loaded.get(eventWeightCol)! : null;
    const whenStartData = needWhenThisSpan
      ? loaded.get(V2_WHEN_START_COLUMN)!
      : null;
    const whenEndData = needWhenThisSpan
      ? loaded.get(V2_WHEN_END_COLUMN)!
      : null;
    const filterColumnsData = compiledSurveyFilters.map(
      (f) => [f, loaded.get(f.column)!] as const,
    );

    const checkWhenPerRow = Boolean(activeWhen && !span.whenSaturated);

    for (let i = 0; i < spanLen; i++) {
      if (checkWhenPerRow) {
        if (!rowMatchesV2When(whenStartData![i], whenEndData![i], activeWhen!)) {
          continue;
        }
      }
      let ok = true;
      for (let fi = 0; fi < filterColumnsData.length; fi++) {
        const [f, colArr] = filterColumnsData[fi];
        if (!matchesV2Filter(colArr[i], f)) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;

      const eventId = Number(evIdData[i]);
      const origRepId = Number(repIdData[i]);
      if (eventId < 0 || eventId >= eventCount) continue;

      eventsMatched += 1;
      if (eventId < minActiveEventId) minActiveEventId = eventId;
      if (eventId > maxActiveEventId) maxActiveEventId = eventId;

      let localRep = origRepToLocal.get(origRepId);
      if (localRep === undefined) {
        localRep = localRepOriginalIdList.length;
        origRepToLocal.set(origRepId, localRep);
        localRepOriginalIdList.push(origRepId);
        localRepFirstEventIdList.push(eventId);
        localRepEventCountList.push(1);

        if (groupData) {
          const gVal = toV2JsonValue(groupData[i]);
          const gKey = gVal === null ? "\0__NULL__" : `${typeof gVal}:${String(gVal)}`;
          let gIdx = groupKeyToIdx.get(gKey);
          if (gIdx === undefined) {
            gIdx = groupValues.length;
            groupKeyToIdx.set(gKey, gIdx);
            groupValues.push(gVal);
          }
          localRepGroupIdxList.push(gIdx);
        } else {
          localRepGroupIdxList.push(0);
        }

        if (needWhenForOutput) {
          const ws = normalizeV2Value(whenStartData![i], "number");
          const we = normalizeV2Value(whenEndData![i], "number");
          localRepWhenStartList.push(typeof ws === "number" ? ws : Number.NaN);
          localRepWhenEndList.push(typeof we === "number" ? we : Number.NaN);
        }

        if (eventWeightData) {
          const w = normalizeV2Value(eventWeightData[i], "number");
          if (typeof w === "number" && Number.isFinite(w) && w > 0) {
            localRepEventWeightSumList.push(w);
            localRepEventWeightCountList.push(1);
          } else {
            localRepEventWeightSumList.push(0);
            localRepEventWeightCountList.push(0);
          }
        }
      } else {
        localRepEventCountList[localRep] += 1;
        if (eventWeightData) {
          const w = normalizeV2Value(eventWeightData[i], "number");
          if (typeof w === "number" && Number.isFinite(w) && w > 0) {
            localRepEventWeightSumList[localRep] += w;
            localRepEventWeightCountList[localRep] += 1;
          }
        }
      }

      eventToLocalRep[eventId] = localRep;
    }
  }

  let localRepEventWeight: Float64Array | null = null;
  if (eventWeightCol) {
    localRepEventWeight = new Float64Array(localRepOriginalIdList.length);
    for (let r = 0; r < localRepOriginalIdList.length; r++) {
      const cnt = localRepEventWeightCountList[r];
      localRepEventWeight[r] =
        cnt > 0 ? localRepEventWeightSumList[r] / cnt : 0;
    }
  }

  return {
    eventCount,
    eventToLocalRep,
    minActiveEventId,
    maxActiveEventId,
    localRepCount: localRepOriginalIdList.length,
    localRepOriginalId: Int32Array.from(localRepOriginalIdList),
    localRepGroupIdx: Int32Array.from(localRepGroupIdxList),
    localRepFirstEventId: Int32Array.from(localRepFirstEventIdList),
    localRepEventCount: Uint32Array.from(localRepEventCountList),
    groupValues,
    localRepWhenStart: needWhenForOutput
      ? Float64Array.from(localRepWhenStartList)
      : null,
    localRepWhenEnd: needWhenForOutput
      ? Float64Array.from(localRepWhenEndList)
      : null,
    localRepEventWeight,
    hasWhenColumns,
    eventColumns,
    eventsPrune,
    eventsScanned,
    eventsMatched,
    readEventsColumn,
  };
}

/**
 * Step 2 (shared): resolve `repSurveyed` for every active local replicate using
 * `v2/{rev}/surveyed.bin` (or all-surveyed when no `surveyed.bin` exists, e.g.
 * summary tables without a `subjectColumn`).
 */
export async function evaluateSurveyedReplicatesV2(
  input: V2QueryInput,
  eventsScan: ActiveEventsScanResult,
): Promise<SurveyedEvaluationResult> {
  const { surveyedStore, surveyedKey, subjectColumn, query } = input;
  const repSurveyed = new Uint8Array(eventsScan.localRepCount);

  if (eventsScan.localRepCount === 0) {
    return {
      repSurveyed,
      eventSurveyedMask: null,
      hasSurveyedBin: Boolean(surveyedStore && surveyedKey && subjectColumn),
      rangesFetched: 0,
      bytesFetched: 0,
    };
  }

  if (!surveyedStore || !surveyedKey || !subjectColumn) {
    // Summary table without `subjectColumn`: every active event in `events.parquet`
    // is a surveyed replicate (null values for a specific column are tracked via
    // `repSawExplicitNull` / `repValCount` in Step 3).
    repSurveyed.fill(1);
    return {
      repSurveyed,
      eventSurveyedMask: null,
      hasSurveyedBin: false,
      rangesFetched: 0,
      bytesFetched: 0,
    };
  }

  const subjectFilters: V2Filter[] = query.observationFilters.filter(
    (f) => f.column === subjectColumn,
  );
  const loadedMask = await loadSurveyedMaskV2({
    store: surveyedStore,
    key: surveyedKey,
    subjectFilters,
  });

  if (!loadedMask) {
    repSurveyed.fill(1);
    return {
      repSurveyed,
      eventSurveyedMask: null,
      hasSurveyedBin: false,
      rangesFetched: 0,
      bytesFetched: 0,
    };
  }

  const { mask } = loadedMask;
  const { eventToLocalRep, minActiveEventId, maxActiveEventId } = eventsScan;

  // Mark a local replicate as surveyed if ANY of its active events has bit = 1.
  for (let e = minActiveEventId; e <= maxActiveEventId; e++) {
    const rIdx = eventToLocalRep[e];
    if (rIdx >= 0 && repSurveyed[rIdx] === 0 && isEventSurveyed(mask, e)) {
      repSurveyed[rIdx] = 1;
    }
  }

  return {
    repSurveyed,
    eventSurveyedMask: mask,
    hasSurveyedBin: true,
    rangesFetched: loadedMask.rangesFetched,
    bytesFetched: loadedMask.bytesFetched,
  };
}

/**
 * Step 3 (shared): scan pruned `observations.parquet` keyed by `event_id` and
 * accumulate per-replicate values (`repSum`, `repValCount`, `repRowCount`,
 * `repSawExplicitNull`).
 */
export async function scanObservationsV2(
  input: V2QueryInput,
  eventsScan: ActiveEventsScanResult,
  surveyed: SurveyedEvaluationResult,
): Promise<ReplicateObservationAccumulators> {
  const {
    observationsFile,
    observationsMetadata,
    query,
    observationsCacheKey,
  } = input;

  const obsColumns = extractV2Columns(observationsMetadata);
  if (!obsColumns.has(V2_EVENT_ID_COLUMN)) {
    throw new V2QueryError(
      `observations.parquet is missing required "${V2_EVENT_ID_COLUMN}" column.`,
      500,
    );
  }
  if (query.column && !obsColumns.has(query.column)) {
    throw new V2QueryError(
      `Unknown column "${query.column}" in observations.parquet.`,
      400,
    );
  }

  const weightInfo = resolveV2WeightColumn(
    query.weightColumn,
    eventsScan.eventColumns,
    obsColumns,
  );
  const obsWeightCol =
    weightInfo.location === "observations" ? weightInfo.column : null;

  const compiledObsFilters = compileV2Filters(
    query.observationFilters,
    obsColumns,
    "observations.parquet",
  );

  const readObsColumn = createV2ColumnReader({
    file: observationsFile,
    metadata: observationsMetadata,
    cacheKey: observationsCacheKey,
  });

  const repSum = new Float64Array(eventsScan.localRepCount);
  const repValCount = new Uint32Array(eventsScan.localRepCount);
  const repWeightedSum = obsWeightCol
    ? new Float64Array(eventsScan.localRepCount)
    : null;
  const repWeightSum = obsWeightCol
    ? new Float64Array(eventsScan.localRepCount)
    : null;
  const repWeightValCount = obsWeightCol
    ? new Uint32Array(eventsScan.localRepCount)
    : null;
  const repRowCount = new Uint32Array(eventsScan.localRepCount);
  const repSawExplicitNull = new Uint8Array(eventsScan.localRepCount);

  if (eventsScan.localRepCount === 0 || eventsScan.maxActiveEventId < eventsScan.minActiveEventId) {
    return {
      repSum,
      repValCount,
      repWeightedSum,
      repWeightSum,
      repWeightValCount,
      weightLocation: weightInfo.location,
      repRowCount,
      repSawExplicitNull,
      obsColumns,
      obsPrune: {
        spans: [],
        rowGroupsTotal: observationsMetadata.row_groups.length,
        rowGroupsScanned: 0,
        totalRows: observationsMetadata.row_groups.reduce(
          (acc, rg) => acc + Number(rg.num_rows),
          0,
        ),
      },
      observationsScanned: 0,
      observationsMatched: 0,
      readObsColumn,
    };
  }

  const obsPrune = await pruneRowGroupsV2({
    metadata: observationsMetadata,
    filters: compiledObsFilters,
    eventIdRange: {
      min: eventsScan.minActiveEventId,
      max: eventsScan.maxActiveEventId,
    },
    file: observationsFile,
  });

  const { eventToLocalRep, eventCount } = eventsScan;
  const { eventSurveyedMask } = surveyed;
  const aggCol = query.column;
  const aggKind = aggCol ? obsColumns.get(aggCol)!.kind : null;

  const filterColNames = Array.from(
    new Set(compiledObsFilters.map((f) => f.column)),
  );

  let observationsScanned = 0;
  let observationsMatched = 0;

  for (const span of decodeV2Spans(obsPrune.spans)) {
    const spanLen = span.rowEnd - span.rowStart;
    observationsScanned += spanLen;

    const colsToRead = new Set<string>([V2_EVENT_ID_COLUMN, ...filterColNames]);
    if (aggCol) colsToRead.add(aggCol);
    if (aggCol && obsWeightCol) colsToRead.add(obsWeightCol);

    const loaded = new Map<string, unknown[]>();
    await Promise.all(
      [...colsToRead].map(async (name) => {
        loaded.set(name, await readObsColumn(name, span));
      }),
    );

    const evIdData = loaded.get(V2_EVENT_ID_COLUMN)!;
    const aggData = aggCol ? loaded.get(aggCol)! : null;
    const obsWeightData = aggCol && obsWeightCol ? loaded.get(obsWeightCol)! : null;
    const filterData = compiledObsFilters.map(
      (f) => [f, loaded.get(f.column)!] as const,
    );

    for (let i = 0; i < spanLen; i++) {
      const eventId = Number(evIdData[i]);
      if (eventId < 0 || eventId >= eventCount) continue;
      const rIdx = eventToLocalRep[eventId];
      if (rIdx < 0) continue;

      if (eventSurveyedMask && !isEventSurveyed(eventSurveyedMask, eventId)) {
        continue;
      }

      let ok = true;
      for (let fi = 0; fi < filterData.length; fi++) {
        const [f, colArr] = filterData[fi];
        if (!matchesV2Filter(colArr[i], f)) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;

      observationsMatched += 1;
      repRowCount[rIdx] += 1;

      if (aggData && aggKind) {
        const val = normalizeV2Value(aggData[i], aggKind);
        if (typeof val === "number" && Number.isFinite(val)) {
          repSum[rIdx] += val;
          repValCount[rIdx] += 1;
          if (obsWeightData) {
            const w = normalizeV2Value(obsWeightData[i], "number");
            if (typeof w === "number" && Number.isFinite(w) && w > 0) {
              repWeightedSum![rIdx] += val * w;
              repWeightSum![rIdx] += w;
              repWeightValCount![rIdx] += 1;
            }
          }
        } else if (aggData[i] === null || aggData[i] === undefined) {
          repSawExplicitNull[rIdx] = 1;
        }
      }
    }
  }

  return {
    repSum,
    repValCount,
    repWeightedSum,
    repWeightSum,
    repWeightValCount,
    weightLocation: weightInfo.location,
    repRowCount,
    repSawExplicitNull,
    obsColumns,
    obsPrune,
    observationsScanned,
    observationsMatched,
    readObsColumn,
  };
}

/**
 * Evaluates a single local replicate's collapsed contribution to the across-replicate `mean`.
 * Shared between `executeV2` (aggregated) and `rawV2` (QA/QC explain) so the
 * two can never disagree on zero vs. no-value vs. not-surveyed semantics.
 */
export function evaluateReplicateOutcome(args: {
  surveyed: boolean;
  hasSurveyedBin: boolean;
  hasColumn: boolean;
  within: WithinReplicateOp;
  sum: number;
  valCount: number;
  sawExplicitNull: boolean;
  weightLocation?: "observations" | "events" | null;
  weightedSum?: number;
  weightSum?: number;
  weightValCount?: number;
  eventWeight?: number;
}): {
  status: "observed" | "surveyed — 0 observed" | "no_value" | "not_surveyed";
  value: number | null;
  weight: number;
  contributes: boolean;
  isZero: boolean;
} {
  const {
    surveyed,
    hasSurveyedBin,
    hasColumn,
    within,
    sum,
    valCount,
    sawExplicitNull,
    weightLocation = null,
    weightedSum = 0,
    weightSum = 0,
    weightValCount = 0,
    eventWeight = 0,
  } = args;

  if (!surveyed) {
    return {
      status: "not_surveyed",
      value: null,
      weight: 0,
      contributes: false,
      isZero: false,
    };
  }

  if (!hasColumn) {
    return {
      status: valCount > 0 ? "observed" : "surveyed — 0 observed",
      value: null,
      weight: 0,
      contributes: false,
      isZero: false,
    };
  }

  if (valCount > 0) {
    if (weightLocation === "observations") {
      if (weightValCount > 0 && weightSum > 0) {
        if (within === "mean") {
          const val = weightedSum / weightSum;
          return {
            status: "observed",
            value: val,
            weight: weightSum,
            contributes: true,
            isZero: val === 0,
          };
        }
        // `within === "sum"` with observation-level survey effort weight (e.g. per-species `Transect_n`):
        // sum values within the replicate and use the mean positive weight across matched rows so
        // multi-species queries on the same survey do not double-count survey effort.
        return {
          status: "observed",
          value: sum,
          weight: weightSum / weightValCount,
          contributes: true,
          isZero: sum === 0,
        };
      }
      // Rows matched but none had a positive weight -> exclude from weighted average.
      return {
        status: "no_value",
        value: null,
        weight: 0,
        contributes: false,
        isZero: false,
      };
    }

    if (weightLocation === "events") {
      if (!(eventWeight > 0)) {
        return {
          status: "no_value",
          value: null,
          weight: 0,
          contributes: false,
          isZero: false,
        };
      }
      const val = within === "mean" ? sum / valCount : sum;
      return {
        status: "observed",
        value: val,
        weight: eventWeight,
        contributes: true,
        isZero: val === 0,
      };
    }

    const val = within === "mean" ? sum / valCount : sum;
    return {
      status: "observed",
      value: val,
      weight: 1,
      contributes: true,
      isZero: val === 0,
    };
  }

  // No positive/non-null observation matched this replicate.
  // - If a summary table (no `surveyed.bin`) had an explicit NULL or was filtered out
  //   by `v.*`, or a multi-value row explicitly carried NULL for the queried column,
  //   do NOT fabricate 0 — report `no_value`.
  if (!hasSurveyedBin || sawExplicitNull) {
    return {
      status: "no_value",
      value: null,
      weight: 0,
      contributes: false,
      isZero: false,
    };
  }

  // Surveyed subject(s), 0 observed:
  // - `within === "sum"` (counts/cover/biomass): contributes `0` to across-replicate mean.
  // - `within === "mean"` (sizes/lengths/measurements): `noValue` (excluded from mean).
  if (within === "sum") {
    if (weightLocation === "events") {
      if (!(eventWeight > 0)) {
        return {
          status: "no_value",
          value: null,
          weight: 0,
          contributes: false,
          isZero: false,
        };
      }
      return {
        status: "surveyed — 0 observed",
        value: 0,
        weight: eventWeight,
        contributes: true,
        isZero: true,
      };
    }
    if (weightLocation === "observations") {
      // No observation row carried a positive weight for this replicate.
      return {
        status: "no_value",
        value: null,
        weight: 0,
        contributes: false,
        isZero: false,
      };
    }
    return {
      status: "surveyed — 0 observed",
      value: 0,
      weight: 1,
      contributes: true,
      isZero: true,
    };
  }

  return {
    status: "surveyed — 0 observed",
    value: null,
    weight: 0,
    contributes: false,
    isZero: false,
  };
}

function enumerateV2WhenPeriods(when: V2WhenFilter): CalendarPeriod[] {
  if (!when.step || !(when.endSec > when.startSec)) return [];
  const startIso = new Date(when.startSec * 1000).toISOString();
  // `generateCalendarPeriods` treats maxIso as inclusive; subtract 1s from exclusive endSec.
  const endInclusiveSec = Math.max(when.startSec, when.endSec - 1);
  const endIso = new Date(endInclusiveSec * 1000).toISOString();
  const periods = generateCalendarPeriods(startIso, endIso, when.step);
  if (periods.length > MAX_V2_WHEN_STEPS) {
    throw new V2QueryError(
      `when.step="${when.step}" produces more than ${MAX_V2_WHEN_STEPS} bins in this range. Use a coarser step.`,
      400,
      { code: "when_step_limit", step: when.step, maxSteps: MAX_V2_WHEN_STEPS },
    );
  }
  return periods;
}

/** Binary-search first index `i` where `periods[i].endSec > startSec`. */
function firstOverlappingPeriodIndex(
  periods: CalendarPeriod[],
  startSec: number,
): number {
  let lo = 0;
  let hi = periods.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (periods[mid].endSec <= startSec) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

export function finalizeAggregatedGroupsV2(args: {
  query: ParsedV2Query;
  eventsScan: ActiveEventsScanResult;
  surveyed: SurveyedEvaluationResult;
  obs: ReplicateObservationAccumulators;
}): { groups: V2AggregateGroupRow[]; series?: V2QuerySeries } {
  const { query, eventsScan, surveyed, obs } = args;
  const G = eventsScan.groupValues.length;
  const K = eventsScan.localRepCount;
  const hasColumn = query.column !== null;
  const within = query.within;
  const acrossWeighting: AcrossReplicateWeighting = !obs.weightLocation
    ? "equal"
    : within === "sum"
      ? "weighted"
      : query.acrossWeighting === "weighted"
        ? "weighted"
        : "equal";
  const useWeightedAcross =
    obs.weightLocation !== null && acrossWeighting === "weighted";

  const activeWhenStep =
    query.when?.step && eventsScan.hasWhenColumns && eventsScan.localRepWhenStart
      ? query.when
      : null;

  let groups: V2AggregateGroupRow[] = [];
  let series: V2QuerySeries | undefined;

  if (!activeWhenStep) {
    // Fast path: flat typed-array accumulation over 0..G-1.
    const grpSum = new Float64Array(G);
    const grpWeight = new Float64Array(G);
    const grpSurveyed = new Uint32Array(G);
    const grpZero = new Uint32Array(G);
    const grpNoValue = new Uint32Array(G);
    const grpNotSurveyed = new Uint32Array(G);

    for (let r = 0; r < K; r++) {
      const gIdx = eventsScan.localRepGroupIdx[r];
      const outcome = evaluateReplicateOutcome({
        surveyed: surveyed.repSurveyed[r] === 1,
        hasSurveyedBin: surveyed.hasSurveyedBin,
        hasColumn,
        within,
        sum: obs.repSum[r],
        valCount: obs.repValCount[r],
        sawExplicitNull: obs.repSawExplicitNull[r] === 1,
        weightLocation: obs.weightLocation,
        weightedSum: obs.repWeightedSum ? obs.repWeightedSum[r] : 0,
        weightSum: obs.repWeightSum ? obs.repWeightSum[r] : 0,
        weightValCount: obs.repWeightValCount ? obs.repWeightValCount[r] : 0,
        eventWeight: eventsScan.localRepEventWeight
          ? eventsScan.localRepEventWeight[r]
          : 0,
      });

      if (outcome.status === "not_surveyed") {
        grpNotSurveyed[gIdx] += 1;
        continue;
      }

      grpSurveyed[gIdx] += 1;
      if (outcome.contributes && outcome.value !== null) {
        const w = useWeightedAcross ? outcome.weight : 1;
        if (w > 0) {
          grpSum[gIdx] += outcome.value * w;
          grpWeight[gIdx] += w;
          if (outcome.isZero) grpZero[gIdx] += 1;
        } else if (hasColumn) {
          grpNoValue[gIdx] += 1;
        }
      } else if (hasColumn) {
        grpNoValue[gIdx] += 1;
      }
    }

    groups = new Array<V2AggregateGroupRow>(G);
    for (let g = 0; g < G; g++) {
      const mean = grpWeight[g] > 0 ? grpSum[g] / grpWeight[g] : null;
      groups[g] = {
        ...(query.groupBy ? { [query.groupBy]: eventsScan.groupValues[g] } : {}),
        mean,
        replicatesSurveyed: grpSurveyed[g],
        replicatesZero: grpZero[g],
        replicatesNoValue: grpNoValue[g],
        replicatesNotSurveyed: grpNotSurveyed[g],
      };
    }
  } else {
    // Multi-step time-series mode (`when.step`).
    const periods = enumerateV2WhenPeriods(activeWhenStep);
    const P = periods.length;
    const whenStartArr = eventsScan.localRepWhenStart!;
    const whenEndArr = eventsScan.localRepWhenEnd!;

    // Sparse map keyed by `stepIdx * G + gIdx` so empty (step, site) pairs cost 0.
    interface CellAcc {
      stepIdx: number;
      gIdx: number;
      sum: number;
      weightSum: number;
      surveyed: number;
      zero: number;
      noValue: number;
      notSurveyed: number;
    }
    const cells = new Map<number, CellAcc>();
    const stepRepCounts = new Uint32Array(P);

    for (let r = 0; r < K; r++) {
      const ws = whenStartArr[r];
      const we = whenEndArr[r];
      if (!Number.isFinite(ws) || !Number.isFinite(we)) continue;
      let effStart: number;
      let effEnd: number;
      if (we <= ws) {
        // Point-in-time event: overlaps the single period containing `ws`.
        if (ws < activeWhenStep.startSec || ws >= activeWhenStep.endSec) {
          continue;
        }
        effStart = ws;
        effEnd = ws + 1e-6;
      } else {
        effStart = Math.max(ws, activeWhenStep.startSec);
        effEnd = Math.min(we, activeWhenStep.endSec);
        if (!(effStart < effEnd)) continue;
      }

      const gIdx = eventsScan.localRepGroupIdx[r];
      const outcome = evaluateReplicateOutcome({
        surveyed: surveyed.repSurveyed[r] === 1,
        hasSurveyedBin: surveyed.hasSurveyedBin,
        hasColumn,
        within,
        sum: obs.repSum[r],
        valCount: obs.repValCount[r],
        sawExplicitNull: obs.repSawExplicitNull[r] === 1,
        weightLocation: obs.weightLocation,
        weightedSum: obs.repWeightedSum ? obs.repWeightedSum[r] : 0,
        weightSum: obs.repWeightSum ? obs.repWeightSum[r] : 0,
        weightValCount: obs.repWeightValCount ? obs.repWeightValCount[r] : 0,
        eventWeight: eventsScan.localRepEventWeight
          ? eventsScan.localRepEventWeight[r]
          : 0,
      });

      for (
        let pIdx = firstOverlappingPeriodIndex(periods, effStart);
        pIdx < P && periods[pIdx].startSec < effEnd;
        pIdx++
      ) {
        stepRepCounts[pIdx] += 1;
        const cellKey = pIdx * G + gIdx;
        let acc = cells.get(cellKey);
        if (!acc) {
          acc = {
            stepIdx: pIdx,
            gIdx,
            sum: 0,
            weightSum: 0,
            surveyed: 0,
            zero: 0,
            noValue: 0,
            notSurveyed: 0,
          };
          cells.set(cellKey, acc);
        }
        if (outcome.status === "not_surveyed") {
          acc.notSurveyed += 1;
        } else {
          acc.surveyed += 1;
          if (outcome.contributes && outcome.value !== null) {
            const w = useWeightedAcross ? outcome.weight : 1;
            if (w > 0) {
              acc.sum += outcome.value * w;
              acc.weightSum += w;
              if (outcome.isZero) acc.zero += 1;
            } else if (hasColumn) {
              acc.noValue += 1;
            }
          } else if (hasColumn) {
            acc.noValue += 1;
          }
        }
      }
    }

    const stepGroupCounts = new Uint32Array(P);
    let globalMin = Infinity;
    let globalMax = -Infinity;
    let posMin = Infinity;
    let hasZero = false;

    const sortedCells = [...cells.values()].sort(
      (a, b) =>
        a.stepIdx - b.stepIdx ||
        compareV2Values(
          eventsScan.groupValues[a.gIdx],
          eventsScan.groupValues[b.gIdx],
        ),
    );

    groups = sortedCells.map((acc) => {
      const mean = acc.weightSum > 0 ? acc.sum / acc.weightSum : null;
      stepGroupCounts[acc.stepIdx] += 1;
      if (mean !== null) {
        if (mean < globalMin) globalMin = mean;
        if (mean > globalMax) globalMax = mean;
        if (mean === 0) hasZero = true;
        if (mean > 0 && mean < posMin) posMin = mean;
      }
      return {
        step: periods[acc.stepIdx].key,
        ...(query.groupBy
          ? { [query.groupBy]: eventsScan.groupValues[acc.gIdx] }
          : {}),
        mean,
        replicatesSurveyed: acc.surveyed,
        replicatesZero: acc.zero,
        replicatesNoValue: acc.noValue,
        replicatesNotSurveyed: acc.notSurveyed,
      };
    });

    const hasFinite = Number.isFinite(globalMin) && Number.isFinite(globalMax);
    const scaleMin = hasFinite
      ? hasZero && Number.isFinite(posMin)
        ? posMin
        : globalMin
      : 0;
    const scaleMax = hasFinite ? globalMax : 0;

    series = {
      step: activeWhenStep.step!,
      steps: periods.map((p) => p.key),
      min: hasFinite ? globalMin : 0,
      max: hasFinite ? globalMax : 0,
      scaleMin,
      scaleMax,
      hasZero,
      stepStats: periods.map((p, idx) => ({
        step: p.key,
        rows: stepRepCounts[idx],
        groups: stepGroupCounts[idx],
      })),
    };
  }

  // Deterministic ordering & pagination.
  if (query.orderBy) {
    const { key, direction } = query.orderBy;
    const validOrderKeys = new Set<string>([
      "mean",
      "step",
      "replicatesSurveyed",
      "replicatesZero",
      "replicatesNoValue",
      "replicatesNotSurveyed",
      ...(query.groupBy ? [query.groupBy] : []),
    ]);
    if (!validOrderKeys.has(key)) {
      throw new V2QueryError(
        `Invalid orderBy key "${key}" for aggregated v2 query.`,
        400,
      );
    }
    const mult = direction === "desc" ? -1 : 1;
    groups.sort((a, b) => mult * compareV2Values(a[key], b[key]));
  } else if (!activeWhenStep && query.groupBy) {
    const gKey = query.groupBy;
    groups.sort((a, b) => compareV2Values(a[gKey], b[gKey]));
  }

  const start = query.offset;
  const end = query.limit !== null ? start + query.limit : undefined;
  const paged = start > 0 || end !== undefined ? groups.slice(start, end) : groups;

  return { groups: paged, series };
}

/**
 * Routes any `q.<col>` survey filter whose column was promoted by the v2 compiler
 * to `observations.parquet` (absent from `events.parquet`, present in
 * `observations.parquet`) into `observationFilters` so clients filtering on
 * compiler-promoted observation attributes (e.g. `common_name`, `notes`,
 * row-level metadata) do not receive HTTP 400. Genuinely unknown columns remain
 * in `surveyFilters` so `compileV2Filters` still rejects them with HTTP 400.
 */
export function normalizeV2QueryFilters(input: V2QueryInput): V2QueryInput {
  if (input.query.surveyFilters.length === 0) return input;
  const eventColumns = extractV2Columns(input.eventsMetadata);
  const obsColumns = extractV2Columns(input.observationsMetadata);

  let rerouted = false;
  const nextSurvey: V2Filter[] = [];
  const promotedToObs: V2Filter[] = [];
  for (const filter of input.query.surveyFilters) {
    if (!eventColumns.has(filter.column) && obsColumns.has(filter.column)) {
      promotedToObs.push(filter);
      rerouted = true;
    } else {
      nextSurvey.push(filter);
    }
  }
  if (!rerouted) return input;
  return {
    ...input,
    query: {
      ...input.query,
      surveyFilters: nextSurvey,
      observationFilters: [...input.query.observationFilters, ...promotedToObs],
    },
  };
}

/**
 * 4-step typed-array v2 aggregation engine:
 *   1. Scan `events.parquet` (`q.*` + `when.*`) → `eventToLocalRep: Int32Array(E)`
 *   2. Range-read `surveyed.bin` (`v.<subject>` or `_any_subject`) → `repSurveyed`
 *   3. Scan pruned `observations.parquet` (`v.*` + `event_id` bounds) → `repSum`, `repValCount`
 *   4. Collapse replicates (`within = sum | mean`) → across-replicate `mean` per group (and optional `when.step`)
 */
export async function executeV2(
  input: V2QueryInput,
): Promise<V2AggregateResult> {
  const resolvedInput = normalizeV2QueryFilters(input);
  const t0 = Date.now();
  const eventsScan = await scanActiveEventsV2(resolvedInput);
  const t1 = Date.now();

  const surveyed = await evaluateSurveyedReplicatesV2(resolvedInput, eventsScan);
  const t2 = Date.now();

  const obs = await scanObservationsV2(resolvedInput, eventsScan, surveyed);
  const t3 = Date.now();

  const { groups, series } = finalizeAggregatedGroupsV2({
    query: resolvedInput.query,
    eventsScan,
    surveyed,
    obs,
  });
  const t4 = Date.now();

  return {
    groups,
    ...(series !== undefined ? { series } : {}),
    stats: {
      eventsTotal: eventsScan.eventsPrune.totalRows,
      eventsScanned: eventsScan.eventsScanned,
      eventsMatched: eventsScan.eventsMatched,
      observationsTotal: obs.obsPrune.totalRows,
      observationsScanned: obs.observationsScanned,
      observationsMatched: obs.observationsMatched,
      eventRowGroupsTotal: eventsScan.eventsPrune.rowGroupsTotal,
      eventRowGroupsScanned: eventsScan.eventsPrune.rowGroupsScanned,
      observationRowGroupsTotal: obs.obsPrune.rowGroupsTotal,
      observationRowGroupsScanned: obs.obsPrune.rowGroupsScanned,
      surveyedRangesFetched: surveyed.rangesFetched,
      surveyedBytesFetched: surveyed.bytesFetched,
      eventsMs: t1 - t0,
      surveyedMs: t2 - t1,
      observationsMs: t3 - t2,
      finalizeMs: t4 - t3,
    },
  };
}
