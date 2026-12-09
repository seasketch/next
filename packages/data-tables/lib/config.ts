/**
 * Data Tables v2 configuration and rule contracts + defensive `unknown` type guards.
 *
 * NOTE: Do not use `import type` syntax in this package — `packages/client`
 * parses imported modules with an older Babel pipeline during GraphQL codegen.
 */
import { TemporalInfo, isTemporalInfo } from "@seasketch/geostats-types";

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

export interface ExclusionCondition {
  column: string;
  op: ExclusionOp;
  values?: (string | number)[];
  value?: string | number;
  min?: number;
  max?: number;
  caseInsensitive?: boolean;
}

export interface ExclusionRule {
  id: string;
  label?: string;
  /** All conditions within a rule are ANDed; multiple rules are ORed. */
  conditions: ExclusionCondition[];
}

export type SentinelEffect = "zero" | "null";

export const SENTINEL_EFFECTS: readonly SentinelEffect[] = ["zero", "null"];

export function isSentinelEffect(value: unknown): value is SentinelEffect {
  return value === "zero" || value === "null";
}

export interface SentinelRule {
  id: string;
  label?: string;
  /** Subject column or a detail/notes column whose matching values mark a sentinel row. */
  column: string;
  values: string[];
  /**
   * - `"zero"`: surveyed and nothing seen (registers event + `_any_subject = 1`;
   *   omitted from `observations.parquet` and subjects).
   * - `"null"`: aborted / unsurveyed event (excluded from `events.parquet` and logged
   *   in `diagnostics.json`).
   */
  effect: SentinelEffect;
  caseInsensitive?: boolean;
}

export interface DataTableV2Config {
  joinColumn: string;
  overlayJoinColumn: string;
  visualizationColumns: string[];
  subjectColumn: string | null;
  observationDetailColumns: string[];
  additionalReplicateIdentifiers: string[];
  replicateLabel?: string;
  replicateLabelCustom?: string | null;
  withinReplicateOp: WithinReplicateOp;
  zeroPopulationMode: ZeroPopulationMode;
  sentinelRules: SentinelRule[];
  exclusionRules: ExclusionRule[];
  nodataValues: (string | number)[];
  temporal: TemporalInfo | null;
  hiddenFilterColumns?: string[];
  requiredFilterColumns?: string[];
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
