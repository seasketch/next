import { isEventSurveyed } from "@seasketch/data-tables";
import {
  V2AggregateGroupRow,
  V2ExecutionStats,
  V2QueryInput,
  compareV2Values,
  evaluateReplicateOutcome,
  evaluateSurveyedReplicatesV2,
  finalizeAggregatedGroupsV2,
  normalizeV2QueryFilters,
  scanActiveEventsV2,
  scanObservationsV2,
  toV2JsonValue,
} from "./executeV2";
import {
  compileV2Filters,
  decodeV2Spans,
  matchesV2Filter,
} from "./parquetReader";
import {
  V2QueryError,
  V2_EVENT_ID_COLUMN,
  V2_REPLICATE_ID_COLUMN,
  V2_WHEN_END_COLUMN,
  V2_WHEN_START_COLUMN,
} from "./params";

export const V2_ZERO_OBSERVED_STATUS = "surveyed — 0 observed";

export interface ExplainedV2Replicate {
  replicateId: number;
  group?: unknown;
  status: "observed" | "surveyed — 0 observed" | "no_value" | "not_surveyed";
  /** Collapsed per-replicate value contributed to the across-replicate mean (or null). */
  value: number | null;
  /** Replicate weight when a `weightColumn` is active (or null when non-contributing). */
  weight?: number | null;
  contributes: boolean;
  observationRowCount: number;
  eventCount: number;
  whenStart: number | null;
  whenEnd: number | null;
  /** Survey context attributes from the replicate's representative event row. */
  surveyContext: Record<string, unknown>;
}

export interface V2RawResult {
  rows: Record<string, unknown>[];
  totalMatchedRows: number;
  replicates?: ExplainedV2Replicate[];
  groups?: V2AggregateGroupRow[];
  stats: V2ExecutionStats;
}

/**
 * QA/QC "Rows behind this value" (`raw=1` / `explain=1`) engine.
 *
 * CONSISTENCY INVARIANT:
 * Shares `scanActiveEventsV2`, `evaluateSurveyedReplicatesV2`,
 * `scanObservationsV2`, and `evaluateReplicateOutcome` with `executeV2`, so
 * recomputing across-replicate `mean` from returned `rows` (or `replicates`)
 * ALWAYS matches `executeV2`'s aggregated output.
 */
export async function executeRawV2(
  input: V2QueryInput,
  options?: { includeWhen?: boolean },
): Promise<V2RawResult> {
  const includeWhen = options?.includeWhen ?? false;
  const resolvedInput = normalizeV2QueryFilters(input);
  const { query } = resolvedInput;

  const t0 = Date.now();
  const eventsScan = await scanActiveEventsV2(resolvedInput, {
    alwaysReadWhen: true,
  });
  const t1 = Date.now();

  const surveyed = await evaluateSurveyedReplicatesV2(resolvedInput, eventsScan);
  const t2 = Date.now();

  const obs = await scanObservationsV2(resolvedInput, eventsScan, surveyed);
  const t3 = Date.now();

  // Compute per-replicate outcomes using the EXACT same function as `executeV2`.
  const K = eventsScan.localRepCount;
  const hasColumn = query.column !== null;
  const outcomes = new Array<ReturnType<typeof evaluateReplicateOutcome>>(K);
  for (let r = 0; r < K; r++) {
    outcomes[r] = evaluateReplicateOutcome({
      surveyed: surveyed.repSurveyed[r] === 1,
      hasSurveyedBin: surveyed.hasSurveyedBin,
      hasColumn,
      within: query.within,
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
  }

  // Determine which events we need full survey-context columns for:
  // - All active events that belong to either an observed row, a zero-observed
  //   surveyed replicate, or (when `explain=1`) any active replicate.
  const neededEventIds = new Set<number>();
  for (let r = 0; r < K; r++) {
    const status = outcomes[r].status;
    if (query.explain || status === "surveyed — 0 observed") {
      neededEventIds.add(eventsScan.localRepFirstEventId[r]);
    }
  }
  for (let e = eventsScan.minActiveEventId; e <= eventsScan.maxActiveEventId; e++) {
    const r = eventsScan.eventToLocalRep[e];
    if (r >= 0 && obs.repRowCount[r] > 0) {
      neededEventIds.add(e);
    }
  }

  // Decode survey-context columns from `events.parquet` ONLY for needed active events.
  const eventOutputCols = [...eventsScan.eventColumns.keys()].filter((name) => {
    if (name === V2_EVENT_ID_COLUMN || name === V2_REPLICATE_ID_COLUMN) {
      return false;
    }
    if (
      !includeWhen &&
      (name === V2_WHEN_START_COLUMN || name === V2_WHEN_END_COLUMN)
    ) {
      return false;
    }
    return true;
  });

  const eventContextById = new Map<number, Record<string, unknown>>();
  if (neededEventIds.size > 0) {
    for (const span of decodeV2Spans(eventsScan.eventsPrune.spans)) {
      const evIdData = await eventsScan.readEventsColumn(
        V2_EVENT_ID_COLUMN,
        span,
      );
      const spanMatches: Array<{ idx: number; eventId: number }> = [];
      for (let i = 0; i < evIdData.length; i++) {
        const eventId = Number(evIdData[i]);
        if (neededEventIds.has(eventId)) {
          spanMatches.push({ idx: i, eventId });
        }
      }
      if (spanMatches.length === 0) continue;

      const loadedEventCols = new Map<string, unknown[]>();
      await Promise.all(
        eventOutputCols.map(async (name) => {
          loadedEventCols.set(
            name,
            await eventsScan.readEventsColumn(name, span),
          );
        }),
      );

      for (const { idx, eventId } of spanMatches) {
        const obj: Record<string, unknown> = {};
        for (const name of eventOutputCols) {
          obj[name] = toV2JsonValue(loadedEventCols.get(name)![idx]);
        }
        eventContextById.set(eventId, obj);
      }
    }
  }

  // Materialize matching observed rows from `observations.parquet`.
  const obsOutputCols = [...obs.obsColumns.keys()].filter(
    (name) => name !== V2_EVENT_ID_COLUMN,
  );
  const compiledObsFilters = compileV2Filters(
    query.observationFilters,
    obs.obsColumns,
    "observations.parquet",
  );

  const allRows: Record<string, unknown>[] = [];
  const { eventToLocalRep, eventCount, localRepOriginalId } = eventsScan;
  const { eventSurveyedMask } = surveyed;

  if (obs.observationsMatched > 0) {
    for (const span of decodeV2Spans(obs.obsPrune.spans)) {
      const spanLen = span.rowEnd - span.rowStart;
      const evIdData = await obs.readObsColumn(V2_EVENT_ID_COLUMN, span);

      const filterCols = Array.from(
        new Set(compiledObsFilters.map((f) => f.column)),
      );
      const filterLoaded = new Map<string, unknown[]>();
      await Promise.all(
        filterCols.map(async (name) => {
          filterLoaded.set(name, await obs.readObsColumn(name, span));
        }),
      );
      const filterPairs = compiledObsFilters.map(
        (f) => [f, filterLoaded.get(f.column)!] as const,
      );

      const matchingIndices: Array<{ idx: number; eventId: number; rIdx: number }> = [];
      for (let i = 0; i < spanLen; i++) {
        const eventId = Number(evIdData[i]);
        if (eventId < 0 || eventId >= eventCount) continue;
        const rIdx = eventToLocalRep[eventId];
        if (rIdx < 0) continue;
        if (eventSurveyedMask && !isEventSurveyed(eventSurveyedMask, eventId)) {
          continue;
        }
        let ok = true;
        for (let fi = 0; fi < filterPairs.length; fi++) {
          const [f, colArr] = filterPairs[fi];
          if (!matchesV2Filter(colArr[i], f)) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        // Skip rows from summary-table replicates whose queried column is explicit NULL
        // when `outcomes[rIdx].status === "no_value"` only if they don't contribute.
        matchingIndices.push({ idx: i, eventId, rIdx });
      }
      if (matchingIndices.length === 0) continue;

      const obsLoaded = new Map<string, unknown[]>(filterLoaded);
      await Promise.all(
        obsOutputCols
          .filter((name) => !obsLoaded.has(name))
          .map(async (name) => {
            obsLoaded.set(name, await obs.readObsColumn(name, span));
          }),
      );

      for (const { idx, eventId, rIdx } of matchingIndices) {
        const evCtx = eventContextById.get(eventId) ?? {};
        const row: Record<string, unknown> = { ...evCtx };
        for (const name of obsOutputCols) {
          row[name] = toV2JsonValue(obsLoaded.get(name)![idx]);
        }
        row._replicateId = localRepOriginalId[rIdx];
        row._status =
          outcomes[rIdx].status === "no_value" ? "no_value" : "observed";
        allRows.push(row);
      }
    }
  }

  // Append synthetic QA/QC rows for surveyed replicates with 0 observed rows.
  for (let r = 0; r < K; r++) {
    const outcome = outcomes[r];
    if (outcome.status !== V2_ZERO_OBSERVED_STATUS) continue;
    const repEvId = eventsScan.localRepFirstEventId[r];
    const evCtx = eventContextById.get(repEvId) ?? {};
    const zeroRow: Record<string, unknown> = { ...evCtx };
    if (query.column) {
      zeroRow[query.column] = outcome.value; // 0 for within=sum, null for within=mean
    }
    zeroRow._replicateId = localRepOriginalId[r];
    zeroRow._eventCount = eventsScan.localRepEventCount[r];
    zeroRow._status = V2_ZERO_OBSERVED_STATUS;
    allRows.push(zeroRow);
  }

  // Optional sorting & pagination of `rows`.
  const totalMatchedRows = allRows.length;
  if (query.orderBy) {
    const { key, direction } = query.orderBy;
    const validKey =
      eventsScan.eventColumns.has(key) ||
      obs.obsColumns.has(key) ||
      key === "_replicateId" ||
      key === "_status";
    if (!validKey) {
      throw new V2QueryError(
        `Invalid orderBy column "${key}" for raw v2 query.`,
        400,
      );
    }
    const mult = direction === "desc" ? -1 : 1;
    allRows.sort((a, b) => mult * compareV2Values(a[key], b[key]));
  }

  const start = query.offset;
  const end = query.limit !== null ? start + query.limit : undefined;
  const pagedRows =
    start > 0 || end !== undefined ? allRows.slice(start, end) : allRows;

  // Build `replicates` and `groups` when `explain=1`.
  let replicates: ExplainedV2Replicate[] | undefined;
  let groups: V2AggregateGroupRow[] | undefined;
  if (query.explain) {
    replicates = new Array<ExplainedV2Replicate>(K);
    for (let r = 0; r < K; r++) {
      const outcome = outcomes[r];
      const repEvId = eventsScan.localRepFirstEventId[r];
      const ws = eventsScan.localRepWhenStart
        ? eventsScan.localRepWhenStart[r]
        : Number.NaN;
      const we = eventsScan.localRepWhenEnd
        ? eventsScan.localRepWhenEnd[r]
        : Number.NaN;
      replicates[r] = {
        replicateId: localRepOriginalId[r],
        ...(query.groupBy
          ? { group: eventsScan.groupValues[eventsScan.localRepGroupIdx[r]] }
          : {}),
        status: outcome.status,
        value: outcome.value,
        ...(obs.weightLocation !== null
          ? { weight: outcome.contributes ? outcome.weight : null }
          : {}),
        contributes: outcome.contributes,
        observationRowCount: obs.repRowCount[r],
        eventCount: eventsScan.localRepEventCount[r],
        whenStart: Number.isFinite(ws) ? ws : null,
        whenEnd: Number.isFinite(we) ? we : null,
        surveyContext: eventContextById.get(repEvId) ?? {},
      };
    }

    if (query.groupBy) {
      const agg = finalizeAggregatedGroupsV2({
        query: { ...query, raw: false, limit: null, offset: 0, orderBy: null },
        eventsScan,
        surveyed,
        obs,
      });
      groups = agg.groups;
    }
  }

  const t4 = Date.now();

  return {
    rows: pagedRows,
    totalMatchedRows,
    ...(replicates !== undefined ? { replicates } : {}),
    ...(groups !== undefined ? { groups } : {}),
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
