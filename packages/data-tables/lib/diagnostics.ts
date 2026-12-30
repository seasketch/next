/**
 * Authoring Coverage Summary & persisted `diagnostics.json` contract.
 *
 * Shared 1:1 between the synchronous `action: "authoringCoverage"` Lambda call
 * and the persisted `v2/{rev}/diagnostics.json` emitted by `compileV2`.
 */
import {
  AcrossReplicateWeighting,
  DataTableV2Config,
  ExclusionRule,
  SentinelRule,
  ValueColumnCalculations,
  WithinReplicateOp,
  ZeroPopulationMode,
  isAcrossReplicateWeighting,
  isValueColumnCalculations,
  isWithinReplicateOp,
  isZeroPopulationMode,
} from "./config.js";

/**
 * Internal column written to `source.parquet` at upload time recording each
 * row's 1-based line number in the original uploaded CSV (header = line 1,
 * first data row = line 2). Excluded from user-facing column pickers and stats.
 */
export const SOURCE_ROW_COLUMN = "_source_row";

/**
 * Reusable pointer to specific raw rows in `source.parquet` (plus their
 * 1-based original CSV line numbers when present).
 *
 * Diagnostics, preview warnings, and calculation audits emit these pointers;
 * the Cloudflare Worker `/source-rows` endpoint resolves them in O(1) via
 * `hyparquet` row-ordinal seeks.
 */
export interface SourceRowPointer {
  /**
   * 0-based physical row ordinals in `source.parquet` for O(1) `hyparquet`
   * row-group seeks without full-table scans.
   */
  parquetRows: number[];
  /**
   * Optional 1-based original CSV line numbers (`_source_row`) corresponding
   * to `parquetRows` when known at diagnostic time.
   */
  sourceRows?: number[];
  /** Optional human-readable label for this group (e.g. site/date/transect key). */
  label?: string;
  /** Optional short summary describing what stands out (e.g. "values: 10.5, 11.2"). */
  summary?: string;
  /** Columns to visually emphasize in the row inspector. */
  highlightColumns?: string[];
  /** Total matching rows in the unit/warning if `parquetRows` is a capped sample. */
  totalMatchingRows?: number;
}

/**
 * Encode an array of non-negative integer row numbers into a compact
 * comma/hyphen range string for URL query parameters (e.g. `[2, 3, 4, 10]` -> `"2-4,10"`).
 * Preserves de-duplicated ascending order.
 */
export function encodeRowOrdinals(rows: readonly number[]): string {
  const clean = Array.from(
    new Set(
      rows.filter((n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0)
    )
  ).sort((a, b) => a - b);
  if (clean.length === 0) return "";
  const parts: string[] = [];
  let start = clean[0];
  let end = clean[0];
  for (let i = 1; i < clean.length; i++) {
    const n = clean[i];
    if (n === end + 1) {
      end = n;
    } else {
      parts.push(start === end ? `${start}` : `${start}-${end}`);
      start = n;
      end = n;
    }
  }
  parts.push(start === end ? `${start}` : `${start}-${end}`);
  return parts.join(",");
}

/**
 * Decode a comma/hyphen range string (e.g. `"2-4,10"`) into an array of
 * non-negative integer row numbers, enforcing `maxCount`. Throws on malformed input.
 */
export function decodeRowOrdinals(
  raw: string,
  options?: { min?: number; maxCount?: number }
): number[] {
  const minVal = options?.min ?? 0;
  const maxCount = options?.maxCount ?? 500;
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const result: number[] = [];
  const seen = new Set<number>();
  for (const token of trimmed.split(",")) {
    const part = token.trim();
    if (!part) continue;
    const dash = part.indexOf("-");
    if (dash === -1) {
      if (!/^\d+$/.test(part)) {
        throw new Error(`Invalid row ordinal "${part}"`);
      }
      const n = Number(part);
      if (!Number.isSafeInteger(n) || n < minVal) {
        throw new Error(`Row ordinal out of range: "${part}"`);
      }
      if (!seen.has(n)) {
        seen.add(n);
        result.push(n);
        if (result.length > maxCount) {
          throw new Error(`Requested more than ${maxCount} rows`);
        }
      }
    } else {
      const left = part.slice(0, dash).trim();
      const right = part.slice(dash + 1).trim();
      if (!/^\d+$/.test(left) || !/^\d+$/.test(right)) {
        throw new Error(`Invalid row range "${part}"`);
      }
      const start = Number(left);
      const end = Number(right);
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < minVal ||
        end < start
      ) {
        throw new Error(`Invalid row range "${part}"`);
      }
      if (end - start + 1 > maxCount) {
        throw new Error(`Requested more than ${maxCount} rows`);
      }
      for (let n = start; n <= end; n++) {
        if (!seen.has(n)) {
          seen.add(n);
          result.push(n);
          if (result.length > maxCount) {
            throw new Error(`Requested more than ${maxCount} rows`);
          }
        }
      }
    }
  }
  return result;
}

export function isSourceRowPointer(value: unknown): value is SourceRowPointer {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const rec = value as Record<string, unknown>;
  if (!Array.isArray(rec.parquetRows)) return false;
  for (const r of rec.parquetRows) {
    if (typeof r !== "number" || !Number.isSafeInteger(r) || r < 0) {
      return false;
    }
  }
  if (rec.sourceRows !== undefined) {
    if (!Array.isArray(rec.sourceRows)) return false;
    for (const r of rec.sourceRows) {
      if (typeof r !== "number" || !Number.isSafeInteger(r) || r < 1) {
        return false;
      }
    }
  }
  if (rec.label !== undefined && typeof rec.label !== "string") return false;
  if (rec.summary !== undefined && typeof rec.summary !== "string") return false;
  if (rec.highlightColumns !== undefined) {
    if (
      !Array.isArray(rec.highlightColumns) ||
      rec.highlightColumns.some((c) => typeof c !== "string")
    ) {
      return false;
    }
  }
  if (
    rec.totalMatchingRows !== undefined &&
    (typeof rec.totalMatchingRows !== "number" ||
      !Number.isFinite(rec.totalMatchingRows))
  ) {
    return false;
  }
  return true;
}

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

/**
 * Number of raw rows dropped by one configured `ExclusionRule`.
 *
 * This is a count only. Matching row ordinals are not stored on the coverage
 * summary or in `diagnostics.json`; they are resolved on demand by the
 * excluded-rows lookup.
 */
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

export interface ReplicateSpotCheckColumnResult {
  withinSum: number | null;
  withinMean: number | null;
  weightColumn?: string | null;
  withinWeightedMean?: number | null;
  withinWeightSum?: number | null;
}

/**
 * Concrete sample shown in the admin UI so authors can compare
 * `withinReplicateOp: "sum"` vs `"mean"` on real rows.
 *
 * Without a subject column, each sample is one replicate. With a subject
 * column, each sample is one species on one replicate, and only combinations
 * with more than one row are included.
 */
export interface ReplicateSpotCheck {
  joinKey: string;
  periodKey: string;
  /** Values of each column in `additionalReplicateIdentifiers` for this sample replicate. */
  replicateIdentifiers: Record<string, string | null>;
  /**
   * Subject value when this sample is one species on one replicate.
   * Absent when the table has no subject column.
   */
  subject?: string | null;
  eventCount: number;
  observationCount: number;
  valueColumn: string;
  withinSum: number | null;
  withinMean: number | null;
  /** Configured weight column name when weighting is active for this spot check. */
  weightColumn?: string | null;
  /** Weighted within-replicate mean (`SUM(val * w) / SUM(w)`) when `weightColumn` is configured. */
  withinWeightedMean?: number | null;
  /** Sum of positive weights (`SUM(w)`) across contributing rows in this spot check. */
  withinWeightSum?: number | null;
  /** Per-value-column evaluations on this exact same replicate/group when multiple value columns are configured. */
  perColumn?: Record<string, ReplicateSpotCheckColumnResult>;
  /**
   * Direct pointer into `source.parquet` for the raw rows contributing to this
   * example (capped to a representative sample when a group has many rows).
   */
  samplePointer?: SourceRowPointer;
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
  /**
   * Structured prevalence & sample row pointers for each column in
   * `withinEventVaryingSurveyColumns` (how many sampling units vary, whether
   * values differ vs blank/non-blank, and direct row pointers to offending units).
   */
  withinEventVaryingDetails?: WithinEventVaryingColumnDetail[];
  spotChecks: ReplicateSpotCheck[];
  /**
   * True when `spotChecks` are replicate-and-subject groups with more than one
   * row. An empty `spotChecks` list then means no species is repeated on a
   * replicate. Absent on summaries computed before this distinction.
   */
  spotChecksGroupedBySubject?: boolean;
  /**
   * Number of distinct replicates that have more than one observation row
   * (when grouped by subject: replicates where at least one subject has >1 row;
   * without a subject column: replicates with >1 row).
   */
  multiRowReplicateCount?: number;
  /**
   * Total number of multi-row groups matching the spot-check criteria
   * (distinct `(replicate, subject)` pairs with >1 row when grouped by subject,
   * or distinct replicates with >1 row otherwise).
   */
  multiRowGroupCount?: number;
  /**
   * Number of distinct spatial join-key values (`config.joinColumn`) across
   * multi-row replicates.
   */
  multiRowJoinKeyCount?: number;
  /**
   * Top distinct spatial join-key values represented among multi-row replicates
   * (ordered by multi-row replicate count descending, capped).
   */
  multiRowJoinKeys?: MultiRowJoinKeySummary[];
}

/** Distinct spatial join-key value represented among multi-row replicates. */
export interface MultiRowJoinKeySummary {
  /** Distinct value from the spatial join column (`config.joinColumn`). */
  value: string;
  /** Number of multi-row replicates (e.g. transects) at this location. */
  replicateCount: number;
}

export function isMultiRowJoinKeySummary(
  value: unknown
): value is MultiRowJoinKeySummary {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.value === "string" &&
    isFiniteNumber(value.replicateCount) &&
    value.replicateCount >= 0
  );
}

/**
 * Total number of multi-row groups matching the spot-check criteria
 * (distinct `(replicate, subject)` pairs with >1 row when grouped by subject,
 * or distinct replicates with >1 row otherwise).
 */
export interface ReplicateSpotChecksRequest {
  sourceParquetRemote: string;
  config: DataTableV2Config;
  offset?: number;
  limit?: number;
  search?: string | null;
}

/**
 * On-demand lookup of raw `source.parquet` rows matched by exclusion rules.
 *
 * Multiple rules are ORed, matching compilation. The response is a page of
 * row ordinals only — cell values are loaded separately from `/source-rows`.
 * Nothing from this lookup is written into `diagnostics.json`.
 */
export interface ExcludedSourceRowsRequest {
  sourceParquetRemote: string;
  rules: ExclusionRule[];
  offset?: number;
  limit?: number;
}

/** One matched raw row, addressed the same way `/source-rows` is. */
export interface ExcludedSourceRowRef {
  /** 0-based physical row ordinal in `source.parquet`. */
  parquetRow: number;
  /** 1-based original CSV line number when `_source_row` is present. */
  sourceRow?: number;
}

/** One page of exclusion-rule matches, in source-file order. */
export interface ExcludedSourceRowsPage {
  rows: ExcludedSourceRowRef[];
  /** Distinct rows matched by the rules (the full set, not just this page). */
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  /** Columns referenced by the rules, in first-seen order, for the row viewer. */
  highlightColumns: string[];
  durationMs?: number;
}

/** Paged response for inspecting all multi-row replicate spot-check examples. */
export interface ReplicateSpotChecksPage {
  items: ReplicateSpotCheck[];
  totalGroups: number;
  totalReplicates: number;
  allReplicatesCount: number;
  /** Number of distinct spatial join-key values across matching multi-row groups. */
  totalJoinKeys?: number;
  /**
   * Top distinct spatial join-key values represented among matching multi-row
   * replicates (ordered by multi-row replicate count descending, capped).
   */
  joinKeys?: MultiRowJoinKeySummary[];
  groupedBySubject: boolean;
  offset: number;
  limit: number;
  hasMore: boolean;
  durationMs?: number;
}

export type WithinEventVarianceKind =
  | "values_differ"
  | "null_and_value"
  | "both";

export interface WithinEventVaryingColumnDetail {
  column: string;
  varyingReplicateCount: number;
  totalReplicateCount: number;
  varianceKind: WithinEventVarianceKind;
  samplePointers: SourceRowPointer[];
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
  /**
   * Base64 bitset of sites where this subject is marked surveyed, aligned to
   * `coverage.siteOccupancyKeys`.
   */
  surveyedOccupancy?: string;
  /**
   * Base64 bitset of sites where this subject was observed, aligned to
   * `coverage.siteOccupancyKeys`.
   */
  observedOccupancy?: string;
}

/** Sanity metrics checking whether `zeroPopulationMode` and upstream zero-filling match the observed data. */
export interface AuthoringCoverageSanity {
  zeroPopulationMode: ZeroPopulationMode;
  withinReplicateOp: WithinReplicateOp;
  columnCalculations?: ValueColumnCalculations;
  weightColumn?: string | null;
  acrossReplicateWeighting?: AcrossReplicateWeighting;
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
  /**
   * Canonical join-key order for per-subject occupancy bitsets. Display order
   * is assembled separately from site coordinates.
   */
  siteOccupancyKeys?: string[];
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
  /** Optional direct row pointer to sample rows containing this candidate value. */
  samplePointer?: SourceRowPointer;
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
  | "EXCLUSION_TYPE_MISMATCH"
  | "WEIGHT_COLUMN_NON_POSITIVE"
  | "WEIGHT_COLUMN_NON_NUMERIC";

/** Structured diagnostic notice surfaced in the admin Preview tab and persisted in `diagnostics.json`. */
export interface AuthoringDiagnosticWarning {
  /** Machine-readable warning identifier (see `KnownAuthoringWarningCode`). */
  code: KnownAuthoringWarningCode | string;
  severity: "error" | "warning" | "info";
  /** Plain-language explanation written in monitoring/science terminology (avoiding internal storage jargon). */
  message: string;
  details?: Record<string, unknown>;
  /** Reusable pointers to sample rows in `source.parquet` illustrating this warning. */
  samplePointers?: SourceRowPointer[];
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
    "columnCalculations" in value.coverage &&
    value.coverage.columnCalculations !== undefined &&
    !isValueColumnCalculations(value.coverage.columnCalculations)
  ) {
    return false;
  }
  if (
    "acrossReplicateWeighting" in value.coverage &&
    value.coverage.acrossReplicateWeighting !== undefined &&
    !isAcrossReplicateWeighting(value.coverage.acrossReplicateWeighting)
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

function isExcludedSourceRowRef(value: unknown): value is ExcludedSourceRowRef {
  if (!isPlainRecord(value)) return false;
  if (
    typeof value.parquetRow !== "number" ||
    !Number.isSafeInteger(value.parquetRow) ||
    value.parquetRow < 0
  ) {
    return false;
  }
  if (value.sourceRow !== undefined) {
    if (
      typeof value.sourceRow !== "number" ||
      !Number.isSafeInteger(value.sourceRow) ||
      value.sourceRow < 1
    ) {
      return false;
    }
  }
  return true;
}

export function isExcludedSourceRowsPage(
  value: unknown
): value is ExcludedSourceRowsPage {
  if (!isPlainRecord(value)) return false;
  if (!Array.isArray(value.rows) || !value.rows.every(isExcludedSourceRowRef)) {
    return false;
  }
  if (
    !isFiniteNumber(value.total) ||
    value.total < 0 ||
    !isFiniteNumber(value.offset) ||
    value.offset < 0 ||
    !isFiniteNumber(value.limit) ||
    value.limit < 1
  ) {
    return false;
  }
  if (typeof value.hasMore !== "boolean") return false;
  if (
    !Array.isArray(value.highlightColumns) ||
    value.highlightColumns.some((column) => typeof column !== "string")
  ) {
    return false;
  }
  return true;
}

export function isReplicateSpotChecksPage(
  value: unknown
): value is ReplicateSpotChecksPage {
  if (!isPlainRecord(value)) return false;
  if (!Array.isArray(value.items)) return false;
  if (
    !isFiniteNumber(value.totalGroups) ||
    value.totalGroups < 0 ||
    !isFiniteNumber(value.totalReplicates) ||
    value.totalReplicates < 0 ||
    !isFiniteNumber(value.allReplicatesCount) ||
    value.allReplicatesCount < 0 ||
    !isFiniteNumber(value.offset) ||
    value.offset < 0 ||
    !isFiniteNumber(value.limit) ||
    value.limit < 1
  ) {
    return false;
  }
  if (
    typeof value.groupedBySubject !== "boolean" ||
    typeof value.hasMore !== "boolean"
  ) {
    return false;
  }
  if (
    value.totalJoinKeys !== undefined &&
    (!isFiniteNumber(value.totalJoinKeys) || value.totalJoinKeys < 0)
  ) {
    return false;
  }
  if (
    value.joinKeys !== undefined &&
    (!Array.isArray(value.joinKeys) ||
      !value.joinKeys.every((entry) => isMultiRowJoinKeySummary(entry)))
  ) {
    return false;
  }
  return true;
}
