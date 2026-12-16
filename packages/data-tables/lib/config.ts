/**
 * Data Tables v2 configuration and rule contracts + defensive `unknown` type guards.
 *
 * NOTE: Do not use `import type` syntax in this package — `packages/client`
 * parses imported modules with an older Babel pipeline during GraphQL codegen.
 */
import { TemporalInfo, isTemporalInfo } from "@seasketch/geostats-types";

/**
 * Active derived-product schema version stored on `overlay_data_tables.derived_product_version`:
 * - `0` (`UNCONFIGURED`): newly uploaded draft table not yet compiled; hidden from non-admin map users.
 * - `1` (`LEGACY_V1`): legacy single-file `data.parquet` table served by v1 query endpoints.
 * - `2` (`SPLIT_V2`): compiled star-schema v2 table (`events.parquet`, `observations.parquet`, `surveyed.bin`, `diagnostics.json`).
 */
export const DERIVED_PRODUCT_VERSION = {
  UNCONFIGURED: 0,
  LEGACY_V1: 1,
  SPLIT_V2: 2,
} as const;

export type DerivedProductVersion = 0 | 1 | 2;

export function isDerivedProductVersion(
  value: unknown
): value is DerivedProductVersion {
  return value === 0 || value === 1 || value === 2;
}

/**
 * How multiple matching observation rows within a single replicate are combined:
 * - `"sum"` (default): counts, densities, percent cover. Surveyed replicate with 0 observed rows -> `0`.
 * - `"mean"`: lengths, body sizes, temperatures. Surveyed replicate with 0 observed rows -> `noValue` (excluded from across-replicate mean).
 */
export type WithinReplicateOp = "sum" | "mean";

export const WITHIN_REPLICATE_OPS: readonly WithinReplicateOp[] = [
  "sum",
  "mean",
];

export function isWithinReplicateOp(
  value: unknown
): value is WithinReplicateOp {
  return value === "sum" || value === "mean";
}

/**
 * How missing `(event, subject)` pairs are interpreted during v2 compilation:
 * - `"any_missing_subjects"`: sparse / presence-only table; every valid event with
 *   at least one non-null measurement or zero-sentinel counts all subjects (absent = `0`).
 * - `"filtered_subjects_only"`: zero-populated table; explicit non-null rows (`>0`, `<0`, `=0`)
 *   mark `(event, subject)` surveyed, while both explicit `NULL` rows and absent rows
 *   leave `(event, subject)` unsurveyed (no-data).
 */
export type ZeroPopulationMode =
  | "any_missing_subjects"
  | "filtered_subjects_only";

export const ZERO_POPULATION_MODES: readonly ZeroPopulationMode[] = [
  "any_missing_subjects",
  "filtered_subjects_only",
];

export function isZeroPopulationMode(
  value: unknown
): value is ZeroPopulationMode {
  return (
    value === "any_missing_subjects" || value === "filtered_subjects_only"
  );
}

/** Comparison operator supported by a single `ExclusionCondition`. */
export type ExclusionOp =
  | "in"
  | "notIn"
  | "lt"
  | "lte"
  | "gt"
  | "gte"
  | "between"
  | "isNull"
  | "notNull";

export const EXCLUSION_OPS: readonly ExclusionOp[] = [
  "in",
  "notIn",
  "lt",
  "lte",
  "gt",
  "gte",
  "between",
  "isNull",
  "notNull",
];

export function isExclusionOp(value: unknown): value is ExclusionOp {
  return (
    typeof value === "string" &&
    (EXCLUSION_OPS as readonly string[]).includes(value)
  );
}

/**
 * Single column predicate inside an `ExclusionRule`.
 * - `"in"` / `"notIn"` use `values`.
 * - `"lt"` / `"lte"` / `"gt"` / `"gte"` use `value`.
 * - `"between"` uses inclusive `[min, max]`.
 * - `"isNull"` / `"notNull"` take no operand.
 */
export interface ExclusionCondition {
  column: string;
  op: ExclusionOp;
  /** Target set for `"in"` and `"notIn"` operators. */
  values?: (string | number)[];
  /** Threshold value for `"lt"`, `"lte"`, `"gt"`, and `"gte"` operators. */
  value?: string | number;
  /** Inclusive lower bound for `"between"`. */
  min?: number;
  /** Inclusive upper bound for `"between"`. */
  max?: number;
  /** Applies to string comparisons (`"in"`, `"notIn"`, string bounds). */
  caseInsensitive?: boolean;
}

/**
 * Row-exclusion rule evaluated on raw `source.parquet` before replicate
 * aggregation, event registration, or `surveyed.bin` construction.
 */
export interface ExclusionRule {
  id: string;
  label?: string;
  /** All conditions within a rule are ANDed; multiple rules are ORed. */
  conditions: ExclusionCondition[];
}

/**
 * How a matched sentinel row affects event registration and `surveyed.bin`:
 * - `"zero"`: marks the replicate event as surveyed with nothing seen (`_any_subject = 1`).
 * - `"null"`: marks the event as aborted / unsurveyed and excludes it from `events.parquet`.
 */
export type SentinelEffect = "zero" | "null";

export const SENTINEL_EFFECTS: readonly SentinelEffect[] = ["zero", "null"];

export function isSentinelEffect(value: unknown): value is SentinelEffect {
  return value === "zero" || value === "null";
}

/**
 * Classifies special non-observation rows (e.g. `NO_ORG`, `NOT_SURVEYED`,
 * `ABORTED`) so they are not treated as real subjects or dropped as errors.
 */
export interface SentinelRule {
  id: string;
  label?: string;
  /** Subject column or a detail/notes column whose matching values mark a sentinel row. */
  column: string;
  /** Exact cell strings matched against `column`. */
  values: string[];
  /**
   * - `"zero"`: surveyed and nothing seen (registers event + `_any_subject = 1`;
   *   omitted from `observations.parquet` and subjects).
   * - `"null"`: aborted / unsurveyed event (excluded from `events.parquet` and logged
   *   in `diagnostics.json`).
   */
  effect: SentinelEffect;
  /**
   * Accepted on rules saved before matching was always exact. Ignored:
   * a different capitalization that is always zero is flagged on its own.
   */
  caseInsensitive?: boolean;
}

/**
 * Full authoring and compilation configuration for a Data Tables v2 table.
 * Passed to `previewOverlayDataTableCoverage` (unsaved draft config) and
 * persisted via `saveOverlayDataTableV2Config` to drive `compileV2`.
 */
export interface DataTableV2Config {
  /** Column in the observation table that joins to overlay features (e.g. `site_id`). */
  joinColumn: string;
  /** Matching feature property on the parent overlay layer. */
  overlayJoinColumn: string;
  /** Numeric measurement columns users can visualize/aggregate on the map. */
  visualizationColumns: string[];
  /** Categorical subject/taxon column (e.g. `species_code`), or `null` if the table has no subjects. */
  subjectColumn: string | null;
  /**
   * Columns that vary per observation row within an event (e.g. `size_class`, `sex`, `life_stage`),
   * stored in `observations.parquet` and filtered via `v.<col>` rather than `q.<col>`.
   */
  observationDetailColumns: string[];
  /**
   * Columns (beyond `joinColumn` and date/time) that uniquely identify a single replicate
   * sampling event (e.g. `transect`, `zone`, `quadrat`).
   */
  additionalReplicateIdentifiers: string[];
  /** Singular unit preset shown in the legend/UI (e.g. `"transect"`, `"quadrat"`, `"custom"`). */
  replicateLabel?: string;
  /** Free-text replicate unit label when `replicateLabel === "custom"` (max 40 chars). */
  replicateLabelCustom?: string | null;
  /** How multiple rows inside one replicate are reduced before averaging across replicates. */
  withinReplicateOp: WithinReplicateOp;
  /** How missing `(event, subject)` pairs are treated when building `surveyed.bin`. */
  zeroPopulationMode: ZeroPopulationMode;
  /** Rules classifying effort-marker (`"zero"`) and aborted-event (`"null"`) rows. */
  sentinelRules: SentinelRule[];
  /** Compound row filters dropped prior to compilation. */
  exclusionRules: ExclusionRule[];
  /** Raw placeholder values (e.g. `-999`, `-88`, `"NA"`) coerced to `NULL` before aggregation. */
  nodataValues: (string | number)[];
  /** Temporal column mapping (single timestamp or split year/month/day), or `null` if non-temporal. */
  temporal: TemporalInfo | null;
  /** Survey/observation columns hidden from the end-user filter picker (must not overlap `requiredFilterColumns`). */
  hiddenFilterColumns?: string[];
  /** Filter columns pinned as required controls in the map UI (users can change values, not remove them). */
  requiredFilterColumns?: string[];
  /** Optional display-name overrides (`{ [columnName]: label }`) for end-user filter chips. */
  filterColumnLabels?: Record<string, string>;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumberOrString(value: unknown): value is string | number {
  return (
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

export function isExclusionCondition(
  value: unknown
): value is ExclusionCondition {
  if (!isPlainRecord(value)) return false;
  if (typeof value.column !== "string" || value.column.length === 0) {
    return false;
  }
  if (!isExclusionOp(value.op)) return false;

  if (
    "caseInsensitive" in value &&
    value.caseInsensitive !== undefined &&
    typeof value.caseInsensitive !== "boolean"
  ) {
    return false;
  }

  switch (value.op) {
    case "in":
    case "notIn":
      if (
        !Array.isArray(value.values) ||
        value.values.length === 0 ||
        !value.values.every(isFiniteNumberOrString)
      ) {
        return false;
      }
      return true;
    case "lt":
    case "lte":
    case "gt":
    case "gte":
      return isFiniteNumberOrString(value.value);
    case "between":
      return (
        typeof value.min === "number" &&
        Number.isFinite(value.min) &&
        typeof value.max === "number" &&
        Number.isFinite(value.max) &&
        value.min <= value.max
      );
    case "isNull":
    case "notNull":
      return true;
    default:
      return false;
  }
}

export function isExclusionRule(value: unknown): value is ExclusionRule {
  if (!isPlainRecord(value)) return false;
  if (typeof value.id !== "string" || value.id.length === 0) return false;
  if (
    "label" in value &&
    value.label !== undefined &&
    typeof value.label !== "string"
  ) {
    return false;
  }
  if (
    !Array.isArray(value.conditions) ||
    value.conditions.length === 0 ||
    !value.conditions.every(isExclusionCondition)
  ) {
    return false;
  }
  return true;
}

export function parseExclusionRules(value: unknown): ExclusionRule[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isExclusionRule);
}

export function isSentinelRule(value: unknown): value is SentinelRule {
  if (!isPlainRecord(value)) return false;
  if (typeof value.id !== "string" || value.id.length === 0) return false;
  if (
    "label" in value &&
    value.label !== undefined &&
    typeof value.label !== "string"
  ) {
    return false;
  }
  if (typeof value.column !== "string" || value.column.length === 0) {
    return false;
  }
  if (
    !Array.isArray(value.values) ||
    value.values.length === 0 ||
    !value.values.every((v) => typeof v === "string" && v.length > 0)
  ) {
    return false;
  }
  if (!isSentinelEffect(value.effect)) return false;
  if (
    "caseInsensitive" in value &&
    value.caseInsensitive !== undefined &&
    typeof value.caseInsensitive !== "boolean"
  ) {
    return false;
  }
  return true;
}

export function parseSentinelRules(value: unknown): SentinelRule[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isSentinelRule);
}

export function isDataTableV2Config(
  value: unknown
): value is DataTableV2Config {
  if (!isPlainRecord(value)) return false;
  if (typeof value.joinColumn !== "string" || value.joinColumn.length === 0) {
    return false;
  }
  if (
    typeof value.overlayJoinColumn !== "string" ||
    value.overlayJoinColumn.length === 0
  ) {
    return false;
  }
  if (!isStringArray(value.visualizationColumns)) return false;
  if (
    value.subjectColumn !== null &&
    (typeof value.subjectColumn !== "string" ||
      value.subjectColumn.length === 0)
  ) {
    return false;
  }
  if (!isStringArray(value.observationDetailColumns)) return false;
  if (!isStringArray(value.additionalReplicateIdentifiers)) return false;
  if (!isWithinReplicateOp(value.withinReplicateOp)) return false;
  if (!isZeroPopulationMode(value.zeroPopulationMode)) return false;
  if (
    !Array.isArray(value.sentinelRules) ||
    !value.sentinelRules.every(isSentinelRule)
  ) {
    return false;
  }
  if (
    !Array.isArray(value.exclusionRules) ||
    !value.exclusionRules.every(isExclusionRule)
  ) {
    return false;
  }
  if (
    !Array.isArray(value.nodataValues) ||
    !value.nodataValues.every(isFiniteNumberOrString)
  ) {
    return false;
  }
  if (value.temporal !== null && !isTemporalInfo(value.temporal)) {
    return false;
  }
  if (
    "replicateLabel" in value &&
    value.replicateLabel !== undefined &&
    typeof value.replicateLabel !== "string"
  ) {
    return false;
  }
  if (
    "replicateLabelCustom" in value &&
    value.replicateLabelCustom !== undefined &&
    value.replicateLabelCustom !== null &&
    typeof value.replicateLabelCustom !== "string"
  ) {
    return false;
  }
  if (
    "hiddenFilterColumns" in value &&
    value.hiddenFilterColumns !== undefined &&
    !isStringArray(value.hiddenFilterColumns)
  ) {
    return false;
  }
  if (
    "requiredFilterColumns" in value &&
    value.requiredFilterColumns !== undefined &&
    !isStringArray(value.requiredFilterColumns)
  ) {
    return false;
  }
  if (
    "filterColumnLabels" in value &&
    value.filterColumnLabels !== undefined
  ) {
    if (!isPlainRecord(value.filterColumnLabels)) return false;
    for (const v of Object.values(value.filterColumnLabels)) {
      if (typeof v !== "string") return false;
    }
  }
  return true;
}
