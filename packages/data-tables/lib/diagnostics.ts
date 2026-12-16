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

/** Uniform UTC calendar bucket resolution used for timelines and Site x Time matrices. */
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

/**
 * Primary geographic axis along which sites are ordered in the Site x Time matrix:
 * - `"north-south"`: sorted by latitude descending (north to south).
 * - `"west-east"`: sorted by longitude ascending (west to east).
 */
export type SiteOrientation = "north-south" | "west-east";

export function isSiteOrientation(value: unknown): value is SiteOrientation {
  return value === "north-south" || value === "west-east";
}

/** Input payload for the synchronous `action: "authoringCoverage"` Lambda preview. */
export interface AuthoringCoverageRequest {
  /** R2 URI of the immutable pre-nodata `source.parquet` generated on upload. */
  sourceParquetRemote: string;
  /** Optional R2 URI of the uploaded taxonomy lookup CSV (`taxon-source.csv`) for unknown-subject checks. */
  taxonSourceRemote?: string | null;
  /** Parent overlay layer geometry remote (FlatGeobuf/GeoJSON from `data_upload_outputs`) for unmatched-key checks and geographic site ordering. */
  overlayGeometryRemote?: string | null;
  /** Feature property on `overlayGeometryRemote` that matches `config.joinColumn`. */
  overlayJoinColumn?: string | null;
  /** Proposed (possibly unsaved) v2 configuration to evaluate against `source.parquet`. */
  config: DataTableV2Config;
  /** Optional admin-selected timeline bucket size; coarsens automatically if it would exceed `maxTimelineColumns`. */
  preferredResolution?: TimelineResolution;
  /** Cap on dense calendar columns returned in `timeline.periods` and `siteMatrix` (default 120). */
  maxTimelineColumns?: number;
  /**
   * Optional categorical event column (e.g. `"campus"`, `"zone"`, `"method"`) used to
   * stratify Site x Time matrix cells by group (appending `dimensionIdx` to each `SiteMatrixCell`).
   */
  siteMatrixDimensionColumn?: string | null;
}

/** Number of raw rows dropped by one configured `ExclusionRule`. */
export interface FunnelExclusionRuleImpact {
  ruleId: string;
  label?: string;
  droppedRows: number;
}

/**
 * Before/after numeric distribution impact of coercing `nodataValues` to `NULL`
 * on a single column (helps admins spot whether e.g. `-999` was skewing means or
 * accidentally matching a join/replicate key).
 */
export interface FunnelNodataColumnImpact {
  column: string;
  matchedCells: number;
  beforeMin?: number | null;
  afterMin?: number | null;
  beforeMean?: number | null;
  afterMean?: number | null;
  /** True if `nodataValues` matched values inside `joinColumn` or `additionalReplicateIdentifiers`. */
  isJoinOrReplicateColumn?: boolean;
}

/** Sample unmatched key (overlay join key or subject code) and how many rows referenced it. */
export interface FunnelUnmatchedKeySample {
  key: string;
  rowCount: number;
}

/**
 * Row-accounting funnel from raw `source.parquet` through exclusions, nodata coercion,
 * sentinel classification, event deduplication, and zero-folding into compiled artifacts.
 */
export interface AuthoringCoverageFunnel {
  /** Total rows in `source.parquet` before any v2 rules are applied. */
  sourceRows: number;
  /** Rows remaining after `exclusionRules` and aborted (`"null"`) sentinels are removed. */
  retainedRows: number;
  /** Distinct compiled sampling events written to `events.parquet`. */
  events: number;
  /** Distinct replicate instances (distinct `(joinColumn, date, additionalReplicateIdentifiers)`). */
  replicates: number;
  /** Non-zero observation rows written to `observations.parquet`. */
  observations: number;
  /** Explicit zero-valued rows folded into `surveyed.bin` instead of stored in `observations.parquet`. */
  foldedZeroRows: number;
  /** Explicit `NULL` `(event, subject)` pairs left unsurveyed (`0` in `surveyed.bin`) under `filtered_subjects_only`. */
  nullUnsurveyedPairs: number;
  /** Events dropped from `surveyed.bin` because every row in the event had `NULL` values and no `"zero"` sentinel. */
  allNullExcludedEvents: number;
  exclusions: {
    /** Total rows dropped across all `exclusionRules` (deduplicated when rules overlap). */
    totalDroppedRows: number;
    perRule: FunnelExclusionRuleImpact[];
  };
  nodata: {
    totalCellsConverted: number;
    perColumn: FunnelNodataColumnImpact[];
  };
  /** Table `joinColumn` values that do not match any feature in the parent overlay layer. */
  unknownJoinFeatures: {
    distinctCount: number;
    rowCount: number;
    samples: FunnelUnmatchedKeySample[];
  };
  /** Table `subjectColumn` values missing from `taxon-source.csv` (when a taxon source is attached). */
  unknownSubjects: {
    taxonSourcePresent: boolean;
    distinctCount: number;
    rowCount: number;
    samples: FunnelUnmatchedKeySample[];
  };
  /** Rows whose date/time columns failed `TRY_CAST` / `TRY_STRPTIME` (e.g. out-of-range calendar dates like `2023-8-32`). */
  unparseableDates: {
    rowCount: number;
    samples: string[];
  };
}

/** One uniform UTC calendar bucket in `timeline.periods` (emitted even when counts are `0` so gaps stay visible). */
export interface AuthoringTimelinePeriod {
  /** Period label: `"2020"`, `"2020-Q1"`, `"2020-03"`, `"2020-W05"`, `"2020-03-15"`. */
  key: string;
  /** Inclusive UTC ISO-8601 start of the period. */
  startIso: string;
  /** Exclusive UTC ISO-8601 end of the period. */
  endIso: string;
  /** Inclusive UTC Unix epoch seconds (`floor(startMs / 1000)`). */
  startSec: number;
  /** Exclusive UTC Unix epoch seconds (`floor(endMs / 1000)`). */
  endSec: number;
  eventCount: number;
  replicateCount: number;
  observationCount: number;
  /** Number of distinct sites with at least one event in this period. */
  siteCount: number;
}

/** One row (geographic site / overlay feature) in `AuthoringSiteMatrix.sites`. */
export interface AuthoringSiteEntry {
  /** Value of `joinColumn` identifying this site. */
  joinKey: string;
  label?: string;
  /** Centroid longitude (WGS84 degrees) from the parent overlay layer, if matched. */
  lon?: number | null;
  /** Centroid latitude (WGS84 degrees) from the parent overlay layer, if matched. */
  lat?: number | null;
  /** False when this `joinKey` appeared in the table but not in the parent overlay geometry. */
  matchedInOverlay: boolean;
  totalReplicates: number;
  totalEvents: number;
  totalObservations: number;
}

/**
 * Sparse cell tuple for the Site x Time matrix:
 * `[siteIdx, periodIdx, replicateCount, eventCount, observationCount, surveyedSubjectCount, dimensionIdx?]`
 *
 * - `siteIdx`: index into `AuthoringSiteMatrix.sites`
 * - `periodIdx`: index into `AuthoringCoverageSummary.timeline.periods`
 * - `surveyedSubjectCount`: distinct subjects with `surveyed = 1` in this cell
 * - `dimensionIdx` (optional 7th element): index into `AuthoringSiteMatrix.dimensionValues`
 *   when `siteMatrixDimensionColumn` was requested
 */
export type SiteMatrixCell =
  | [number, number, number, number, number, number]
  | [number, number, number, number, number, number, number];

/** Geographically ordered Site x Time coverage matrix rendered as a heatmap in the admin preview. */
export interface AuthoringSiteMatrix {
  orientation: SiteOrientation;
  /** North-south geographic extent of matched sites in kilometers. */
  latSpanKm: number;
  /** Cosine-corrected east-west geographic extent of matched sites in kilometers. */
  lonSpanKm: number;
  sites: AuthoringSiteEntry[];
  /** Sparse cells referencing indices into `sites` and `timeline.periods`. */
  cells: SiteMatrixCell[];
  /** Categorical event column used to split cells when requested, otherwise `null`. */
  dimensionColumn?: string | null;
  /** Distinct values of `dimensionColumn` indexed by `SiteMatrixCell[6]`. */
  dimensionValues?: string[];
}

/**
 * Concrete sample replicate shown in the admin UI so authors can verify their
 * replicate key and compare `withinReplicateOp: "sum"` vs `"mean"` on real rows.
 */
export interface ReplicateSpotCheck {
  joinKey: string;
  periodKey: string;
  /** Values of each column in `additionalReplicateIdentifiers` for this sample replicate. */
  replicateIdentifiers: Record<string, string | null>;
  eventCount: number;
  observationCount: number;
  valueColumn: string;
  withinSum: number | null;
  withinMean: number | null;
}

/** Diagnostics verifying whether `additionalReplicateIdentifiers` cleanly partitions sampling events. */
export interface AuthoringReplicateDiagnostics {
  totalReplicates: number;
  totalEvents: number;
  /** Quantiles of compiled events per replicate (ideally `p50 = p95 = 1`; values > 1 signal missing replicate identifiers). */
  eventsPerReplicateQuantiles: {
    min: number;
    p50: number;
    p95: number;
    max: number;
  };
  /** Quantiles of non-zero observation rows per replicate. */
  observationsPerReplicateQuantiles: {
    min: number;
    p50: number;
    p95: number;
    max: number;
  };
  /**
   * Non-detail columns that take multiple distinct values inside the same replicate event
   * (candidates to either add to `observationDetailColumns` or to `additionalReplicateIdentifiers`).
   */
  withinEventVaryingSurveyColumns: string[];
  spotChecks: ReplicateSpotCheck[];
}

/** Quantiles of a `0..1` fraction across subjects (e.g. share of events where each subject is marked surveyed). */
export interface AuthoringFractionQuantiles {
  min: number;
  p25: number;
  p50: number;
  p75: number;
  max: number;
}

/** Geographic coordinate range along the primary axis (`lat` for `"north-south"`, `lon` for `"west-east"`). */
export interface AuthoringCoordinateSpan {
  min: number;
  max: number;
}

/**
 * Per-subject survey effort vs. detection summary used in the admin Preview to
 * help scientists audit species checklists, spot never-observed codes (effort
 * markers or zero-fill leftovers), and notice regional species that were
 * accidentally zero-filled across the entire study area.
 */
export interface AuthoringSubjectCoverageEntry {
  /** Subject value from `subjectColumn` (e.g. a species code like `"SPUL"` or `"NO_ORG"`). */
  subject: string;
  /** Number of compiled sampling events where this subject is marked surveyed (`surveyed = 1`). */
  surveyedEvents: number;
  /** Fraction (`0..1`) of all compiled events where this subject is marked surveyed. */
  surveyedEventShare: number;
  /** Number of compiled sampling events with at least one non-zero observation of this subject. */
  observedEvents: number;
  /** Number of distinct sites where this subject is marked surveyed. */
  surveyedSites: number;
  /** Number of distinct sites where this subject was actually observed (non-zero). */
  observedSites: number;
  /** Geographic range spanned by sites where this subject is marked surveyed (when overlay coordinates exist). */
  surveyedSpan?: AuthoringCoordinateSpan | null;
  /** Geographic range spanned by sites where this subject was actually observed (non-zero). */
  observedSpan?: AuthoringCoordinateSpan | null;
}

/** Sanity metrics checking whether `zeroPopulationMode` and upstream zero-filling match the observed data. */
export interface AuthoringCoverageSanity {
  zeroPopulationMode: ZeroPopulationMode;
  withinReplicateOp: WithinReplicateOp;
  distinctSubjects: number;
  explicitZeroRowCount: number;
  explicitNullRowCount: number;
  positiveRowCount: number;
  negativeRowCount: number;
  /** Suggested alternative mode when data looks zero-populated under `any_missing_subjects` (or sparse under `filtered_subjects_only`). */
  modeMismatchSuggested?: ZeroPopulationMode | null;
  /**
   * Number of distinct subjects marked surveyed in 100% of compiled events.
   * When equal to `distinctSubjects` under `filtered_subjects_only` (e.g. 155/155),
   * it signals a uniform statewide/global zero-fill that may not reflect regional checklists.
   */
  universalSubjectCount?: number;
  /** Quantiles of per-subject `surveyedEventShare` (`0..1`) across all distinct subjects (`null` if no subjects or events). */
  subjectCoverageQuantiles?: AuthoringFractionQuantiles | null;
  /** Number of subjects marked surveyed in >= 1 event that have 0 non-zero observations anywhere in the table. */
  neverObservedSubjectCount?: number;
  /**
   * Per-subject surveyed-vs-observed breakdown (sorted to surface potential issues first,
   * e.g. never-observed codes and wide surveyed-vs-observed geographic mismatches; capped at e.g. 500 entries).
   */
  subjectSummaries?: AuthoringSubjectCoverageEntry[];
  /** True when `distinctSubjects` exceeded the `subjectSummaries` cap and the list was truncated. */
  subjectSummariesTruncated?: boolean;
}

/** Observed impact of one configured `SentinelRule`. */
export interface SentinelRuleHit {
  ruleId: string;
  label?: string;
  effect: "zero" | "null";
  matchedRows: number;
  affectedEvents: number;
}

/** Auto-detected string value that looks like an unconfigured effort/sentinel marker (e.g. `NO_ORG`, `NONE`). */
export interface SentinelCandidate {
  column: string;
  value: string;
  rowCount: number;
  /** Fraction (`0..1`) of matching rows whose measurement values are `0` or `NULL`. */
  zeroOrNullShare: number;
  /** Sample values from notes/detail columns on matching rows to help the admin confirm intent. */
  sampleNotes: string[];
}

/** Configured sentinel hits alongside auto-detected sentinel candidates. */
export interface AuthoringSentinelDiagnostics {
  applied: SentinelRuleHit[];
  candidates: SentinelCandidate[];
}

/**
 * Standard machine-readable codes emitted in `AuthoringCoverageSummary.warnings`.
 * UI components may match these codes for tailored guidance or quick-fix buttons
 * while still displaying unknown codes generically via `message`.
 */
export type KnownAuthoringWarningCode =
  | "UNMATCHED_JOIN_KEYS"
  | "UNKNOWN_SUBJECTS"
  | "UNPARSEABLE_DATES"
  | "NODATA_MATCHED_KEY_COLUMN"
  | "ZERO_POPULATION_MODE_MISMATCH"
  | "UNIFORM_SUBJECT_CHECKLIST"
  | "SUBJECTS_NEVER_OBSERVED"
  | "WITHIN_EVENT_VARYING_COLUMNS"
  | "UNCONFIGURED_SENTINEL_CANDIDATES"
  | "MISSING_CONFIGURED_COLUMNS"
  | "EXCLUSION_TYPE_MISMATCH";

/** Structured diagnostic notice surfaced in the admin Preview tab and persisted in `diagnostics.json`. */
export interface AuthoringDiagnosticWarning {
  /** Machine-readable warning identifier (see `KnownAuthoringWarningCode`). */
  code: KnownAuthoringWarningCode | string;
  severity: "error" | "warning" | "info";
  /** Plain-language explanation written in monitoring/science terminology (avoiding internal storage jargon). */
  message: string;
  details?: Record<string, unknown>;
}

/** One non-empty calendar bucket at the table's recorded date granularity. */
export interface AuthoringNativeHistogramBucket {
  /** UTC calendar key matching `nativeHistogram.resolution` (e.g. "2024-07-15", "2024-07", "2024"). */
  key: string;
  /** Inclusive UTC Unix epoch seconds for the start of this bucket. */
  startSec: number;
  replicateCount: number;
  observationCount: number;
}

/**
 * Sparse non-empty effort series at the finest calendar resolution of the
 * recorded dates (`"day"`, `"month"`, or `"year"`).
 */
export interface AuthoringNativeHistogram {
  resolution: TimelineResolution;
  buckets: AuthoringNativeHistogramBucket[];
}

/**
 * Full authoring preview payload returned by `previewOverlayDataTableCoverage`
 * (without writing to Postgres or R2).
 */
export interface AuthoringCoverageSummary {
  schemaVersion: 2;
  /** UTC ISO-8601 timestamp when the summary was computed. */
  computedAt: string;
  /** Wall-clock DuckDB execution time in milliseconds. */
  durationMs: number;
  funnel: AuthoringCoverageFunnel;
  timeline: {
    resolution: TimelineResolution;
    periods: AuthoringTimelinePeriod[];
    nativeHistogram?: AuthoringNativeHistogram;
  };
  siteMatrix: AuthoringSiteMatrix;
  replicates: AuthoringReplicateDiagnostics;
  coverage: AuthoringCoverageSanity;
  sentinels: AuthoringSentinelDiagnostics;
  warnings: AuthoringDiagnosticWarning[];
}

/**
 * Persisted `v2/{rev}/diagnostics.json` artifact written by `compileV2`:
 * extends `AuthoringCoverageSummary` with compile revision, output artifact sizes,
 * and the exact rules baked into that revision.
 */
export interface DiagnosticsReport extends AuthoringCoverageSummary {
  /** Monotonic v2 compile revision matching `overlay_data_tables.derived_product_revision`. */
  revision: number;
  /** Byte sizes of each compiled artifact written under `v2/{rev}/`. */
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
  if (value.timeline.nativeHistogram !== undefined) {
    if (
      !isPlainRecord(value.timeline.nativeHistogram) ||
      !isTimelineResolution(value.timeline.nativeHistogram.resolution) ||
      !Array.isArray(value.timeline.nativeHistogram.buckets)
    ) {
      return false;
    }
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
  if (
    value.coverage.subjectSummaries !== undefined &&
    !Array.isArray(value.coverage.subjectSummaries)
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
