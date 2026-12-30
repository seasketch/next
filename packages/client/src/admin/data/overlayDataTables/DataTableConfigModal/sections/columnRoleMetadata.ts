import {
  resolveValueColumnCalculation,
  ValueColumnCalculations,
  WithinReplicateOp,
} from "@seasketch/data-tables";
import {
  DataTablesColumnStats,
  GeostatsAttribute,
  OrganismColumnRole,
  OrganismRoles,
  rolesForColumn,
} from "@seasketch/geostats-types";
import { ConfigTab } from "../previewInsights";

export type ColumnRoleKind =
  | "join_key"
  | "date_time"
  | "subject_id"
  | "secondary_subject_id"
  | "value_quantity"
  | "value_measurement"
  | "replicate_key"
  | "observation_detail"
  | "survey_attribute";

export interface ColumnRoleAssignment {
  role: ColumnRoleKind;
  locked: boolean;
  managedInTab?: ConfigTab;
}

export interface V2ColumnStatsMeta {
  eventColumns: string[];
  observationColumns: string[];
  eventCount: number;
  observationCount: number;
}

export interface ColumnNullStats {
  nullCount: number;
  totalCount: number;
  nullShare: number;
  hasNulls: boolean;
}

export interface CategoricalSamples {
  samples: string[];
  remainingCount: number;
  totalDistinct: number;
  isLowCardinality: boolean;
}

export const LOW_CARDINALITY_THRESHOLD = 15;

/**
 * Taxonomic identity roles that qualify a non-primary column as a Secondary
 * Subject ID. Excludes `"description"` because join-table columns like `notes`
 * can collide with observation-level free-text columns.
 */
const SECONDARY_SUBJECT_ROLES = new Set<OrganismColumnRole>([
  "code",
  "scientificName",
  "commonName",
  "genus",
  "species",
  "wormsAphiaId",
]);

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

/**
 * Defensive runtime type guard for the optional `v2` metadata block attached
 * to compiled v2 `column-stats.json` artifacts.
 */
export function isV2ColumnStatsMeta(value: unknown): value is V2ColumnStatsMeta {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return (
    isStringArray(obj.eventColumns) &&
    isStringArray(obj.observationColumns) &&
    typeof obj.eventCount === "number" &&
    Number.isFinite(obj.eventCount) &&
    obj.eventCount >= 0 &&
    typeof obj.observationCount === "number" &&
    Number.isFinite(obj.observationCount) &&
    obj.observationCount >= 0
  );
}

/**
 * Returns the row count denominator for `columnName` in `columnStats`:
 * - For compiled v2 stats, event columns are counted over `v2.eventCount` and
 *   observation columns over `v2.observationCount`.
 * - For v1 / raw source stats, every column is counted over `rowCount`.
 */
export function columnRowDenominator(
  columnName: string,
  columnStats?: DataTablesColumnStats
): number | null {
  if (!columnStats || typeof columnStats !== "object") return null;
  const maybeV2 = "v2" in columnStats ? (columnStats as { v2?: unknown }).v2 : undefined;
  if (isV2ColumnStatsMeta(maybeV2)) {
    if (maybeV2.eventColumns.includes(columnName)) {
      return maybeV2.eventCount;
    }
    if (maybeV2.observationColumns.includes(columnName)) {
      return maybeV2.observationCount;
    }
  }
  if (
    typeof columnStats.rowCount === "number" &&
    Number.isFinite(columnStats.rowCount) &&
    columnStats.rowCount >= 0
  ) {
    return columnStats.rowCount;
  }
  return null;
}

/**
 * Computes null count and share for a column attribute against its true row
 * denominator.
 */
export function computeColumnNullStats(
  attr?: GeostatsAttribute,
  columnStats?: DataTablesColumnStats
): ColumnNullStats | null {
  if (!attr || typeof attr.count !== "number" || !Number.isFinite(attr.count)) {
    return null;
  }
  const totalCount = columnRowDenominator(attr.attribute, columnStats);
  if (totalCount === null || totalCount <= 0) return null;
  const nonNullCount = Math.max(0, Math.min(totalCount, attr.count));
  const nullCount = Math.max(0, totalCount - nonNullCount);
  const nullShare = nullCount / totalCount;
  return {
    nullCount,
    totalCount,
    nullShare,
    hasNulls: nullCount > 0,
  };
}

/**
 * Returns top distinct sample values sorted by frequency descending, along
 * with cardinality classification for deciding inline pill vs compact preview.
 */
export function sampleCategoricalValues(
  attr?: GeostatsAttribute,
  maxLowCardSamples = 5,
  maxHighCardSamples = 3
): CategoricalSamples | null {
  if (!attr) return null;
  const rawValues = attr.values;
  if (!rawValues || typeof rawValues !== "object" || Array.isArray(rawValues)) {
    return null;
  }
  const entries = Object.entries(rawValues);
  if (entries.length === 0) return null;
  const totalDistinct =
    typeof attr.countDistinct === "number" &&
    Number.isFinite(attr.countDistinct) &&
    attr.countDistinct > 0
      ? attr.countDistinct
      : entries.length;
  const isLowCardinality = totalDistinct <= LOW_CARDINALITY_THRESHOLD;
  const limit = isLowCardinality ? maxLowCardSamples : maxHighCardSamples;
  const samples = entries
    .sort((a, b) => Number(b[1]) - Number(a[1]) || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([value]) => value);
  return {
    samples,
    remainingCount: Math.max(0, totalDistinct - samples.length),
    totalDistinct,
    isLowCardinality,
  };
}

/**
 * Extracts non-primary columns assigned taxonomic identity roles in
 * `OrganismRoles` so Calculation Settings can show them as locked
 * "Secondary Subject ID" columns.
 */
export function extractSecondarySubjectColumns(
  roles: OrganismRoles | undefined,
  primarySubjectColumn: string | null
): string[] {
  if (!roles || !primarySubjectColumn) return [];
  const result: string[] = [];
  for (const column of Object.keys(roles)) {
    if (column === primarySubjectColumn) continue;
    const assigned = rolesForColumn(roles, column);
    if (assigned.some((role) => SECONDARY_SUBJECT_ROLES.has(role))) {
      result.push(column);
    }
  }
  return result;
}

export interface ColumnRoleContext {
  joinColumn: string;
  dateColumns: string[];
  subjectColumn: string | null;
  secondarySubjectColumns: string[];
  valueColumns: string[];
  columnCalculations?: ValueColumnCalculations;
  fallbackWithinReplicateOp?: WithinReplicateOp;
  additionalReplicateIdentifiers: string[];
  observationDetailColumns: string[];
}

export interface ResolvedColumnEntry {
  attribute: GeostatsAttribute;
  assignment: ColumnRoleAssignment;
}

const LOCKED_ROLE_ORDER: Record<ColumnRoleKind, number> = {
  join_key: 0,
  date_time: 1,
  subject_id: 2,
  secondary_subject_id: 3,
  value_quantity: 4,
  value_measurement: 5,
  replicate_key: 6,
  observation_detail: 7,
  survey_attribute: 8,
};

/**
 * Determines the unified display role and lock state for any column in the
 * Calculation Settings column roles table.
 */
export function resolveColumnRole(
  column: string,
  params: ColumnRoleContext
): ColumnRoleAssignment {
  if (column === params.joinColumn) {
    return { role: "join_key", locked: true };
  }
  if (params.dateColumns.includes(column)) {
    return { role: "date_time", locked: true, managedInTab: "dates" };
  }
  if (params.subjectColumn && column === params.subjectColumn) {
    return { role: "subject_id", locked: true, managedInTab: "species" };
  }
  if (
    params.subjectColumn &&
    params.secondarySubjectColumns.includes(column) &&
    !params.additionalReplicateIdentifiers.includes(column) &&
    !params.observationDetailColumns.includes(column)
  ) {
    return {
      role: "secondary_subject_id",
      locked: true,
      managedInTab: "species",
    };
  }
  if (params.valueColumns.includes(column)) {
    const resolved = resolveValueColumnCalculation(
      {
        columnCalculations: params.columnCalculations,
        withinReplicateOp: params.fallbackWithinReplicateOp,
      },
      column
    );
    return {
      role:
        resolved.withinReplicateOp === "mean"
          ? "value_measurement"
          : "value_quantity",
      locked: false,
    };
  }
  if (params.additionalReplicateIdentifiers.includes(column)) {
    return { role: "replicate_key", locked: false };
  }
  if (
    params.subjectColumn &&
    params.observationDetailColumns.includes(column)
  ) {
    return { role: "observation_detail", locked: false };
  }
  return { role: "survey_attribute", locked: false };
}

/**
 * Resolves and orders columns for the Column Roles table so that disabled
 * (locked) roles appear first in canonical order, followed by editable columns
 * in their original CSV column order.
 */
export function orderColumnsForRoleTable(
  columns: GeostatsAttribute[],
  params: ColumnRoleContext
): ResolvedColumnEntry[] {
  const locked: Array<{ entry: ResolvedColumnEntry; index: number }> = [];
  const editable: ResolvedColumnEntry[] = [];

  columns.forEach((attribute, index) => {
    const assignment = resolveColumnRole(attribute.attribute, params);
    const entry = { attribute, assignment };
    if (assignment.locked) {
      locked.push({ entry, index });
    } else {
      editable.push(entry);
    }
  });

  locked.sort((a, b) => {
    const rankDiff =
      LOCKED_ROLE_ORDER[a.entry.assignment.role] -
      LOCKED_ROLE_ORDER[b.entry.assignment.role];
    return rankDiff !== 0 ? rankDiff : a.index - b.index;
  });

  return [...locked.map((item) => item.entry), ...editable];
}
