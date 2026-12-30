import { isTemporalInfo, TemporalInfo } from "@seasketch/geostats-types";
import {
  DataTableV2Config,
  ExclusionRule,
  SentinelRule,
  ValueColumnCalculations,
  WithinReplicateOp,
  ZeroPopulationMode,
} from "./config.js";

/**
 * Subset of legacy v1 `overlay_data_tables` columns needed to translate a
 * `derived_product_version = 1` row into a fresh `DataTableV2Config` draft.
 *
 * Translation always happens fresh from the live v1 row (both when opening a
 * v1 table in the Phase 6b unified modal and during Phase 7 migration), never
 * from a stale one-time backfill.
 */
export interface LegacyV1OverlayDataTableRow {
  joinColumn: string;
  overlayJoinColumn: string;
  visualizationColumns?: string[] | null;
  subjectColumn?: string | null;
  observationDetailColumns?: string[] | null;
  additionalReplicateIdentifiers?: string[] | null;
  replicateLabel?: string | null;
  replicateLabelCustom?: string | null;
  coverageMode?: string | null;
  withinReplicateOperations?: Record<string, string> | null;
  effortMarkerValues?: string[] | null;
  excludedValues?: Record<string, unknown> | null;
  nodataValues?: unknown[] | null;
  temporal?: unknown;
  hiddenFilterColumns?: string[] | null;
  requiredFilterColumns?: string[] | null;
  filterColumnLabels?: Record<string, string> | null;
}

/**
 * Derive table-level v2 `withinReplicateOp` from v1 per-column
 * `within_replicate_operations`. Uses the primary visualization column's op if
 * specified; otherwise falls back to `"mean"` only if every configured op is
 * `"mean"`, defaulting to `"sum"`.
 */
export function translateV1WithinReplicateOp(
  withinReplicateOperations: Record<string, string> | null | undefined,
  visualizationColumns?: string[] | null
): WithinReplicateOp {
  if (!withinReplicateOperations || typeof withinReplicateOperations !== "object") {
    return "sum";
  }
  const visCols = Array.isArray(visualizationColumns)
    ? visualizationColumns
    : [];
  for (const col of visCols) {
    const op = withinReplicateOperations[col];
    if (op === "mean") return "mean";
    if (op === "sum") return "sum";
  }
  const values = Object.values(withinReplicateOperations).filter(
    (v) => v === "sum" || v === "mean"
  );
  if (values.length > 0 && values.every((v) => v === "mean")) {
    return "mean";
  }
  return "sum";
}

/**
 * Translate v1 `coverage_mode` (`rows_only` | `all_surveyed` | `coverage_file`)
 * into v2 `zeroPopulationMode`.
 */
export function translateV1ZeroPopulationMode(
  coverageMode: string | null | undefined
): ZeroPopulationMode {
  if (coverageMode === "rows_only") {
    return "filtered_subjects_only";
  }
  return "any_missing_subjects";
}

/**
 * Translate v1 `effort_marker_values` on `subject_column` into a v2
 * `SentinelRule` (`effect: "zero"`).
 */
export function translateV1SentinelRules(
  subjectColumn: string | null | undefined,
  effortMarkerValues: string[] | null | undefined
): SentinelRule[] {
  const col = typeof subjectColumn === "string" ? subjectColumn.trim() : "";
  if (!col || !Array.isArray(effortMarkerValues)) {
    return [];
  }
  const values = Array.from(
    new Set(
      effortMarkerValues
        .filter((v): v is string => typeof v === "string" && v.length > 0)
    )
  );
  if (values.length === 0) {
    return [];
  }
  return [
    {
      id: "v1-effort-markers",
      label: "Empty-survey codes",
      column: col,
      values,
      effect: "zero",
    },
  ];
}

/**
 * Translate v1 `excluded_values` (`{ [column]: string[] }`) into structured v2
 * `ExclusionRule[]` (one rule per column with an `in` condition).
 */
export function translateV1ExclusionRules(
  excludedValues: Record<string, unknown> | null | undefined
): ExclusionRule[] {
  if (!excludedValues || typeof excludedValues !== "object") {
    return [];
  }
  const rules: ExclusionRule[] = [];
  for (const [column, rawValues] of Object.entries(excludedValues)) {
    if (!column.trim() || !Array.isArray(rawValues)) continue;
    const values = Array.from(
      new Set(
        rawValues
          .filter((v) => v !== null && v !== undefined && String(v).length > 0)
          .map((v) => String(v))
      )
    );
    if (values.length === 0) continue;
    rules.push({
      id: `v1-exclude-${column}`,
      label: `Exclude ${column}`,
      conditions: [
        {
          column,
          op: "in",
          values,
        },
      ],
    });
  }
  return rules;
}

/**
 * Translate a live v1 `overlay_data_tables` row into a complete
 * `DataTableV2Config`.
 */
export function translateV1ToV2Config(
  row: LegacyV1OverlayDataTableRow
): DataTableV2Config {
  const visualizationColumns = Array.isArray(row.visualizationColumns)
    ? row.visualizationColumns.filter((c) => typeof c === "string" && c.length > 0)
    : [];
  const subjectColumn =
    typeof row.subjectColumn === "string" && row.subjectColumn.trim().length > 0
      ? row.subjectColumn.trim()
      : null;
  const observationDetailColumns = Array.isArray(row.observationDetailColumns)
    ? row.observationDetailColumns.filter(
        (c) => typeof c === "string" && c.length > 0
      )
    : [];
  const additionalReplicateIdentifiers = Array.isArray(
    row.additionalReplicateIdentifiers
  )
    ? row.additionalReplicateIdentifiers.filter(
        (c) => typeof c === "string" && c.length > 0
      )
    : [];

  const columnCalculations: ValueColumnCalculations = {};
  const rawOps =
    row.withinReplicateOperations &&
    typeof row.withinReplicateOperations === "object"
      ? row.withinReplicateOperations
      : {};
  for (const col of visualizationColumns) {
    const op = rawOps[col] === "mean" ? "mean" : "sum";
    columnCalculations[col] = { withinReplicateOp: op };
  }

  return {
    joinColumn: row.joinColumn,
    overlayJoinColumn: row.overlayJoinColumn,
    visualizationColumns,
    subjectColumn,
    observationDetailColumns,
    additionalReplicateIdentifiers,
    replicateLabel:
      typeof row.replicateLabel === "string" && row.replicateLabel.trim()
        ? row.replicateLabel.trim()
        : "replicate",
    replicateLabelCustom:
      typeof row.replicateLabelCustom === "string" &&
      row.replicateLabelCustom.trim()
        ? row.replicateLabelCustom.trim()
        : null,
    columnCalculations,
    withinReplicateOp: translateV1WithinReplicateOp(
      row.withinReplicateOperations,
      visualizationColumns
    ),
    zeroPopulationMode: translateV1ZeroPopulationMode(row.coverageMode),
    sentinelRules: translateV1SentinelRules(
      subjectColumn,
      row.effortMarkerValues
    ),
    exclusionRules: translateV1ExclusionRules(row.excludedValues),
    nodataValues: Array.isArray(row.nodataValues)
      ? row.nodataValues.filter(
          (v): v is string | number =>
            typeof v === "string" || (typeof v === "number" && Number.isFinite(v))
        )
      : [],
    temporal: isTemporalInfo(row.temporal)
      ? (row.temporal as TemporalInfo)
      : null,
    hiddenFilterColumns: Array.isArray(row.hiddenFilterColumns)
      ? [...row.hiddenFilterColumns]
      : [],
    requiredFilterColumns: Array.isArray(row.requiredFilterColumns)
      ? [...row.requiredFilterColumns]
      : [],
    filterColumnLabels:
      row.filterColumnLabels && typeof row.filterColumnLabels === "object"
        ? { ...row.filterColumnLabels }
        : {},
  };
}
