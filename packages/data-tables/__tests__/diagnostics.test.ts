import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isTimelineResolution,
  isSiteOrientation,
  isAuthoringCoverageSummary,
  isDiagnosticsReport,
  isExcludedSourceRowsPage,
  isReplicateSpotChecksPage,
  isSourceRowPointer,
  encodeRowOrdinals,
  decodeRowOrdinals,
} from "../lib/diagnostics.js";

function makeValidSummary() {
  return {
    schemaVersion: 2 as const,
    computedAt: "2026-12-08T12:00:00.000Z",
    durationMs: 680,
    funnel: {
      sourceRows: 15227801,
      retainedRows: 15227801,
      events: 96538,
      replicates: 32180,
      observations: 543319,
      foldedZeroRows: 14684482,
      nullUnsurveyedPairs: 0,
      allNullExcludedEvents: 0,
      exclusions: { totalDroppedRows: 0, perRule: [] },
      nodata: { totalCellsConverted: 0, perColumn: [] },
      unknownJoinFeatures: { distinctCount: 0, rowCount: 0, samples: [] },
      unknownSubjects: {
        taxonSourcePresent: true,
        distinctCount: 5,
        rowCount: 120,
        samples: [{ key: "UNID", rowCount: 120 }],
      },
      unparseableDates: { rowCount: 0, samples: [] },
    },
    timeline: {
      resolution: "year" as const,
      periods: [
        {
          key: "2020",
          startIso: "2020-01-01T00:00:00.000Z",
          endIso: "2021-01-01T00:00:00.000Z",
          startSec: 1577836800,
          endSec: 1609459200,
          eventCount: 4000,
          replicateCount: 1500,
          observationCount: 22000,
          siteCount: 153,
        },
      ],
    },
    siteMatrix: {
      orientation: "north-south" as const,
      latSpanKm: 980,
      lonSpanKm: 420,
      sites: [
        {
          joinKey: "CASPAR_3",
          lon: -123.82,
          lat: 39.36,
          matchedInOverlay: true,
          totalReplicates: 36,
          totalEvents: 108,
          totalObservations: 1450,
        },
      ],
      cells: [[0, 0, 6, 18, 220, 155] as [number, number, number, number, number, number]],
    },
    replicates: {
      totalReplicates: 32180,
      totalEvents: 96538,
      eventsPerReplicateQuantiles: { min: 1, p50: 3, p95: 4, max: 6 },
      observationsPerReplicateQuantiles: { min: 0, p50: 14, p95: 45, max: 120 },
      withinEventVaryingSurveyColumns: [],
      spotChecks: [],
    },
    coverage: {
      zeroPopulationMode: "filtered_subjects_only" as const,
      withinReplicateOp: "sum" as const,
      distinctSubjects: 155,
      explicitZeroRowCount: 14684482,
      explicitNullRowCount: 0,
      positiveRowCount: 543319,
      negativeRowCount: 0,
      modeMismatchSuggested: null,
      universalSubjectCount: 155,
      subjectCoverageQuantiles: {
        min: 1,
        p25: 1,
        p50: 1,
        p75: 1,
        max: 1,
      },
      neverObservedSubjectCount: 4,
      subjectSummaries: [
        {
          subject: "NO_ORG",
          surveyedEvents: 96538,
          surveyedEventShare: 1,
          observedEvents: 0,
          surveyedSites: 393,
          observedSites: 0,
          surveyedSpan: { min: 32.6, max: 41.8 },
          observedSpan: null,
        },
      ],
      subjectSummariesTruncated: false,
    },
    sentinels: {
      applied: [],
      candidates: [],
    },
    warnings: [],
  };
}

describe("diagnostics type guards", () => {
  it("validates TimelineResolution and SiteOrientation defensively", () => {
    for (const r of ["day", "week", "month", "quarter", "year"]) {
      assert.equal(isTimelineResolution(r), true);
    }
    for (const v of [null, undefined, 1, {}, [], "hour", "decade"]) {
      assert.equal(isTimelineResolution(v), false);
    }

    assert.equal(isSiteOrientation("north-south"), true);
    assert.equal(isSiteOrientation("west-east"), true);
    for (const v of [null, undefined, 0, {}, [], "east-west"]) {
      assert.equal(isSiteOrientation(v), false);
    }
  });

  it("validates AuthoringCoverageSummary defensively", () => {
    for (const v of [null, undefined, 0, "x", [], {}, { schemaVersion: 1 }]) {
      assert.equal(isAuthoringCoverageSummary(v), false);
    }
    const summary = makeValidSummary();
    assert.equal(isAuthoringCoverageSummary(summary), true);

    assert.equal(
      isAuthoringCoverageSummary({ ...summary, schemaVersion: 1 }),
      false
    );
    assert.equal(
      isAuthoringCoverageSummary({
        ...summary,
        timeline: { resolution: "decade", periods: [] },
      }),
      false
    );
    assert.equal(
      isAuthoringCoverageSummary({
        ...summary,
        timeline: {
          ...summary.timeline,
          nativeHistogram: { resolution: "day", buckets: [] },
        },
      }),
      true
    );
    assert.equal(
      isAuthoringCoverageSummary({
        ...summary,
        timeline: {
          ...summary.timeline,
          nativeHistogram: { resolution: "hour", buckets: [] },
        },
      }),
      false
    );
    assert.equal(
      isAuthoringCoverageSummary({
        ...summary,
        timeline: {
          ...summary.timeline,
          nativeHistogram: null,
        },
      }),
      false
    );
    assert.equal(
      isAuthoringCoverageSummary({
        ...summary,
        siteMatrix: { ...summary.siteMatrix, orientation: "diagonal" },
      }),
      false
    );
    assert.equal(
      isAuthoringCoverageSummary({
        ...summary,
        coverage: { ...summary.coverage, subjectSummaries: "invalid" },
      }),
      false
    );
  });

  it("validates DiagnosticsReport defensively", () => {
    for (const v of [null, undefined, "bad", [], {}]) {
      assert.equal(isDiagnosticsReport(v), false);
    }
    const summary = makeValidSummary();
    assert.equal(isDiagnosticsReport(summary), false);

    const report = {
      ...summary,
      revision: 1,
      artifactBytes: {
        eventsParquet: 950000,
        observationsParquet: 4200000,
        surveyedBin: 140000,
        columnStatsJson: 18000,
        diagnosticsJson: 65000,
      },
    };
    assert.equal(isDiagnosticsReport(report), true);
    assert.equal(isDiagnosticsReport({ ...report, revision: 0 }), false);
    assert.equal(
      isDiagnosticsReport({
        ...report,
        artifactBytes: { ...report.artifactBytes, surveyedBin: NaN },
      }),
      false
    );
  });

  it("validates SourceRowPointer defensively", () => {
    for (const v of [null, undefined, "bad", 42, [], {}]) {
      assert.equal(isSourceRowPointer(v), false);
    }
    assert.equal(isSourceRowPointer({ parquetRows: [-1] }), false);
    assert.equal(isSourceRowPointer({ parquetRows: [1.5] }), false);
    assert.equal(
      isSourceRowPointer({ parquetRows: [0], sourceRows: [0] }),
      false
    );
    assert.equal(
      isSourceRowPointer({ parquetRows: [0], highlightColumns: [123] }),
      false
    );
    assert.equal(
      isSourceRowPointer({
        parquetRows: [0, 1, 5],
        sourceRows: [2, 3, 18],
        label: "CARP · 2014-07-18 · transect 2",
        summary: "10.5, 11.2",
        highlightColumns: ["depth"],
        totalMatchingRows: 12,
      }),
      true
    );
  });

  it("round-trips compact row ordinal ranges", () => {
    assert.equal(encodeRowOrdinals([]), "");
    assert.equal(encodeRowOrdinals([5, 2, 3, 4, 2, 10, 11]), "2-5,10-11");
    assert.deepEqual(decodeRowOrdinals("2-5,10-11"), [2, 3, 4, 5, 10, 11]);
    assert.deepEqual(decodeRowOrdinals("0"), [0]);
    assert.throws(() => decodeRowOrdinals("10-5"));
    assert.throws(() => decodeRowOrdinals("abc"));
    assert.throws(() => decodeRowOrdinals("0-1000", { maxCount: 500 }));
  });

  it("validates ReplicateSpotChecksPage defensively", () => {
    for (const v of [null, undefined, 0, "bad", [], {}]) {
      assert.equal(isReplicateSpotChecksPage(v), false);
    }
    const valid = {
      items: [],
      totalGroups: 25,
      totalReplicates: 12,
      allReplicatesCount: 100,
      groupedBySubject: true,
      offset: 0,
      limit: 25,
      hasMore: false,
    };
    assert.equal(isReplicateSpotChecksPage(valid), true);
    assert.equal(
      isReplicateSpotChecksPage({
        ...valid,
        totalJoinKeys: 2,
        joinKeys: [
          { value: "SITE_A", replicateCount: 8 },
          { value: "SITE_B", replicateCount: 4 },
        ],
      }),
      true
    );
    assert.equal(
      isReplicateSpotChecksPage({ ...valid, totalJoinKeys: -1 }),
      false
    );
    assert.equal(
      isReplicateSpotChecksPage({ ...valid, joinKeys: ["SITE_A"] }),
      false
    );
    assert.equal(
      isReplicateSpotChecksPage({ ...valid, totalGroups: -1 }),
      false
    );
    assert.equal(isReplicateSpotChecksPage({ ...valid, limit: 0 }), false);
    assert.equal(
      isReplicateSpotChecksPage({ ...valid, hasMore: "no" }),
      false
    );
  });

  it("validates ExcludedSourceRowsPage defensively", () => {
    for (const v of [null, undefined, 0, "bad", [], {}]) {
      assert.equal(isExcludedSourceRowsPage(v), false);
    }
    const valid = {
      rows: [{ parquetRow: 4, sourceRow: 6 }],
      total: 4166,
      offset: 0,
      limit: 200,
      hasMore: true,
      highlightColumns: ["classcode"],
    };
    assert.equal(isExcludedSourceRowsPage(valid), true);
    assert.equal(
      isExcludedSourceRowsPage({
        ...valid,
        rows: [{ parquetRow: 0 }],
      }),
      true
    );
    assert.equal(
      isExcludedSourceRowsPage({
        ...valid,
        rows: [{ parquetRow: -1 }],
      }),
      false
    );
    assert.equal(
      isExcludedSourceRowsPage({
        ...valid,
        rows: [{ parquetRow: 1, sourceRow: 0 }],
      }),
      false
    );
    assert.equal(
      isExcludedSourceRowsPage({ ...valid, rows: [{ parquetRow: 1.5 }] }),
      false
    );
    assert.equal(isExcludedSourceRowsPage({ ...valid, total: -1 }), false);
    assert.equal(isExcludedSourceRowsPage({ ...valid, limit: 0 }), false);
    assert.equal(
      isExcludedSourceRowsPage({ ...valid, hasMore: "yes" }),
      false
    );
    assert.equal(
      isExcludedSourceRowsPage({ ...valid, highlightColumns: [1] }),
      false
    );
  });
});
