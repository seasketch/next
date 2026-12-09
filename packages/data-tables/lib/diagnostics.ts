/**
 * Authoring Coverage Summary & persisted `diagnostics.json` contract.
 *
 * Shared 1:1 between the synchronous `action: "authoringCoverage"` Lambda call
 * and the persisted `v2/{rev}/diagnostics.json` emitted by `compileV2`.
 */
import {
  DataTableV2Config,
  ExclusionRule,
  SentinelRule,
  WithinReplicateOp,
  ZeroPopulationMode,
  isWithinReplicateOp,
  isZeroPopulationMode,
} from "./config.js";

export type TimelineResolution = "day" | "week" | "month" | "quarter" | "year";

export const TIMELINE_RESOLUTIONS: readonly TimelineResolution[] = [
  "day",
  "week",
  "month",
  "quarter",
  "year",
];

export function isTimelineResolution(
  value: unknown
): value is TimelineResolution {
  return (
    typeof value === "string" &&
    (TIMELINE_RESOLUTIONS as readonly string[]).includes(value)
  );
}

export type SiteOrientation = "north-south" | "west-east";

export function isSiteOrientation(value: unknown): value is SiteOrientation {
  return value === "north-south" || value === "west-east";
}

export interface AuthoringCoverageRequest {
  sourceParquetRemote: string;
  taxonSourceRemote?: string | null;
  overlayFeatureIndexRemote?: string | null;
  config: DataTableV2Config;
  preferredResolution?: TimelineResolution;
  maxTimelineColumns?: number;
  siteMatrixDimensionColumn?: string | null;
}

export interface FunnelExclusionRuleImpact {
  ruleId: string;
  label?: string;
  droppedRows: number;
}

export interface FunnelNodataColumnImpact {
  column: string;
  matchedCells: number;
  beforeMin?: number | null;
  afterMin?: number | null;
  beforeMean?: number | null;
  afterMean?: number | null;
  isJoinOrReplicateColumn?: boolean;
}

export interface FunnelUnmatchedKeySample {
  key: string;
  rowCount: number;
}

export interface AuthoringCoverageFunnel {
  sourceRows: number;
  retainedRows: number;
  events: number;
  replicates: number;
  observations: number;
  foldedZeroRows: number;
  nullUnsurveyedPairs: number;
  allNullExcludedEvents: number;
  exclusions: {
    totalDroppedRows: number;
    perRule: FunnelExclusionRuleImpact[];
  };
  nodata: {
    totalCellsConverted: number;
    perColumn: FunnelNodataColumnImpact[];
  };
  unknownJoinFeatures: {
    distinctCount: number;
    rowCount: number;
    samples: FunnelUnmatchedKeySample[];
  };
  unknownSubjects: {
    taxonSourcePresent: boolean;
    distinctCount: number;
    rowCount: number;
    samples: FunnelUnmatchedKeySample[];
  };
  unparseableDates: {
    rowCount: number;
    samples: string[];
  };
}

export interface AuthoringTimelinePeriod {
  /** Period label: `"2020"`, `"2020-Q1"`, `"2020-03"`, `"2020-W05"`, `"2020-03-15"`. */
  key: string;
  startIso: string;
  endIso: string;
  startSec: number;
  endSec: number;
  eventCount: number;
  replicateCount: number;
  observationCount: number;
  siteCount: number;
}

export interface AuthoringSiteEntry {
  joinKey: string;
  label?: string;
  lon?: number | null;
  lat?: number | null;
  matchedInOverlay: boolean;
  totalReplicates: number;
  totalEvents: number;
  totalObservations: number;
}

/**
 * Sparse cell tuple for the Site x Time matrix:
 * `[siteIdx, periodIdx, replicateCount, eventCount, observationCount, surveyedSubjectCount, dimensionIdx?]`
 */
export type SiteMatrixCell =
  | [number, number, number, number, number, number]
  | [number, number, number, number, number, number, number];

export interface AuthoringSiteMatrix {
  orientation: SiteOrientation;
  latSpanKm: number;
  lonSpanKm: number;
  sites: AuthoringSiteEntry[];
  /** Sparse cells referencing indices into `sites` and `timeline.periods`. */
  cells: SiteMatrixCell[];
  dimensionColumn?: string | null;
  dimensionValues?: string[];
}

export interface ReplicateSpotCheck {
  joinKey: string;
  periodKey: string;
  replicateIdentifiers: Record<string, string | null>;
  eventCount: number;
  observationCount: number;
  valueColumn: string;
  withinSum: number | null;
  withinMean: number | null;
}

export interface AuthoringReplicateDiagnostics {
  totalReplicates: number;
  totalEvents: number;
  eventsPerReplicateQuantiles: {
    min: number;
    p50: number;
    p95: number;
    max: number;
  };
  observationsPerReplicateQuantiles: {
    min: number;
    p50: number;
    p95: number;
    max: number;
  };
  withinEventVaryingSurveyColumns: string[];
  spotChecks: ReplicateSpotCheck[];
}

export interface AuthoringCoverageSanity {
  zeroPopulationMode: ZeroPopulationMode;
  withinReplicateOp: WithinReplicateOp;
  distinctSubjects: number;
  explicitZeroRowCount: number;
  explicitNullRowCount: number;
  positiveRowCount: number;
  negativeRowCount: number;
  /** True when mode is `any_missing_subjects` yet data looks zero-populated (or vice versa). */
  modeMismatchSuggested?: ZeroPopulationMode | null;
}

export interface SentinelRuleHit {
  ruleId: string;
  label?: string;
  effect: "zero" | "null";
  matchedRows: number;
  affectedEvents: number;
}

export interface SentinelCandidate {
  column: string;
  value: string;
  rowCount: number;
  zeroOrNullShare: number;
  sampleNotes: string[];
}

export interface AuthoringSentinelDiagnostics {
  applied: SentinelRuleHit[];
  candidates: SentinelCandidate[];
}

export interface AuthoringDiagnosticWarning {
  code: string;
  severity: "error" | "warning" | "info";
  message: string;
  details?: Record<string, unknown>;
}

export interface AuthoringCoverageSummary {
  schemaVersion: 2;
  computedAt: string;
  durationMs: number;
  funnel: AuthoringCoverageFunnel;
  timeline: {
    resolution: TimelineResolution;
    periods: AuthoringTimelinePeriod[];
  };
  siteMatrix: AuthoringSiteMatrix;
  replicates: AuthoringReplicateDiagnostics;
  coverage: AuthoringCoverageSanity;
  sentinels: AuthoringSentinelDiagnostics;
  warnings: AuthoringDiagnosticWarning[];
}

export interface DiagnosticsReport extends AuthoringCoverageSummary {
  revision: number;
  artifactBytes: {
    eventsParquet: number;
    observationsParquet: number;
    surveyedBin: number;
    columnStatsJson: number;
    diagnosticsJson: number;
  };
  appliedExclusionRules?: ExclusionRule[];
  appliedSentinelRules?: SentinelRule[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function isAuthoringCoverageSummary(
  value: unknown
): value is AuthoringCoverageSummary {
  if (!isPlainRecord(value)) return false;
  if (value.schemaVersion !== 2) return false;
  if (typeof value.computedAt !== "string") return false;
  if (!isFiniteNumber(value.durationMs)) return false;

  if (!isPlainRecord(value.funnel)) return false;
  if (
    !isFiniteNumber(value.funnel.sourceRows) ||
    !isFiniteNumber(value.funnel.retainedRows) ||
    !isFiniteNumber(value.funnel.events) ||
    !isFiniteNumber(value.funnel.replicates) ||
    !isFiniteNumber(value.funnel.observations)
  ) {
    return false;
  }

  if (!isPlainRecord(value.timeline)) return false;
  if (
    !isTimelineResolution(value.timeline.resolution) ||
    !Array.isArray(value.timeline.periods)
  ) {
    return false;
  }

  if (!isPlainRecord(value.siteMatrix)) return false;
  if (
    !isSiteOrientation(value.siteMatrix.orientation) ||
    !Array.isArray(value.siteMatrix.sites) ||
    !Array.isArray(value.siteMatrix.cells)
  ) {
    return false;
  }

  if (!isPlainRecord(value.replicates)) return false;
  if (
    !isFiniteNumber(value.replicates.totalReplicates) ||
    !isFiniteNumber(value.replicates.totalEvents)
  ) {
    return false;
  }

  if (!isPlainRecord(value.coverage)) return false;
  if (
    !isZeroPopulationMode(value.coverage.zeroPopulationMode) ||
    !isWithinReplicateOp(value.coverage.withinReplicateOp)
  ) {
    return false;
  }

  if (!isPlainRecord(value.sentinels)) return false;
  if (
    !Array.isArray(value.sentinels.applied) ||
    !Array.isArray(value.sentinels.candidates)
  ) {
    return false;
  }

  if (!Array.isArray(value.warnings)) return false;

  return true;
}

export function isDiagnosticsReport(
  value: unknown
): value is DiagnosticsReport {
  if (!isAuthoringCoverageSummary(value)) return false;
  const rec = value as unknown as Record<string, unknown>;
  if (!isFiniteNumber(rec.revision) || rec.revision < 1) return false;
  if (!isPlainRecord(rec.artifactBytes)) return false;
  const bytes = rec.artifactBytes;
  return (
    isFiniteNumber(bytes.eventsParquet) &&
    isFiniteNumber(bytes.observationsParquet) &&
    isFiniteNumber(bytes.surveyedBin) &&
    isFiniteNumber(bytes.columnStatsJson) &&
    isFiniteNumber(bytes.diagnosticsJson)
  );
}
