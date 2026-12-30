import {
  DataTableV2Config,
  ExclusionRule,
  getFilterableMeasurementColumns,
  isExclusionRule,
  isSentinelRule,
  parseExclusionRules,
  parseSentinelRules,
  parseValueColumnCalculations,
  resolveValueColumnCalculation,
  SentinelRule,
  translateV1ToV2Config,
  ValueColumnCalculations,
  WithinReplicateOp,
  ZeroPopulationMode,
} from "@seasketch/data-tables";
import {
  DataTablesColumnStats,
  isTemporalInfo,
  nativePrecisionFromSourceColumns,
  TemporalInfo,
} from "@seasketch/geostats-types";
import {
  configFromForm,
  DataTableTemporalFormState,
} from "../dataTableTemporalForm";
import {
  OverlayDataTableDetailsFragment,
  OverlayDataTableWithinReplicateOp,
  OverlayDataTableZeroPopulationMode,
  SaveOverlayDataTableV2ConfigInput,
} from "../../../../generated/graphql";
import {
  parseExcludedValues,
  parseFilterColumnLabels,
  parseWithinReplicateOperations,
} from "../../../../dataLayers/dataTableQueryApi";

export interface DataTableV2Draft {
  name: string;
  description: string;
  visualizationColumns: string[];
  subjectColumn: string | null;
  observationDetailColumns: string[];
  additionalReplicateIdentifiers: string[];
  replicateLabel: string;
  replicateLabelCustom: string;
  withinReplicateOp: WithinReplicateOp;
  columnCalculations: ValueColumnCalculations;
  zeroPopulationMode: ZeroPopulationMode;
  sentinelRules: SentinelRule[];
  exclusionRules: ExclusionRule[];
  nodataValues: (string | number)[];
  temporal: TemporalInfo | null;
  hiddenFilterColumns: string[];
  requiredFilterColumns: string[];
  filterColumnLabels: Record<string, string>;
  organism: unknown;
}

function normalizeWithinOp(value: unknown): WithinReplicateOp {
  if (typeof value === "string") {
    const lower = value.toLowerCase();
    if (lower === "mean") return "mean";
    if (lower === "sum") return "sum";
  }
  return "sum";
}

function normalizeZeroPopulationMode(value: unknown): ZeroPopulationMode {
  if (typeof value === "string") {
    const lower = value.toLowerCase();
    if (lower === "filtered_subjects_only") return "filtered_subjects_only";
    if (lower === "any_missing_subjects") return "any_missing_subjects";
  }
  return "any_missing_subjects";
}

function cleanColumnCalculations(
  visualizationColumns: string[],
  raw: ValueColumnCalculations | undefined,
  fallbackOp: WithinReplicateOp,
  excluded: {
    subjectColumn: string | null;
    joinColumn?: string | null;
  }
): ValueColumnCalculations {
  const out: ValueColumnCalculations = {};
  for (const col of visualizationColumns) {
    const existing = raw?.[col];
    const withinReplicateOp: WithinReplicateOp = existing
      ? normalizeWithinOp(existing.withinReplicateOp)
      : fallbackOp;
    const rawWeight =
      typeof existing?.weightColumn === "string"
        ? existing.weightColumn.trim()
        : "";
    const validWeight =
      withinReplicateOp === "mean" &&
      rawWeight &&
      rawWeight !== col &&
      rawWeight !== excluded.subjectColumn &&
      (!excluded.joinColumn || rawWeight !== excluded.joinColumn)
        ? rawWeight
        : null;
    const allowAsFilter =
      withinReplicateOp === "mean" && existing?.allowAsFilter === true;
    out[col] = {
      withinReplicateOp,
      ...(validWeight
        ? {
            weightColumn: validWeight,
            acrossReplicateWeighting:
              existing?.acrossReplicateWeighting === "equal"
                ? "equal"
                : "weighted",
          }
        : {}),
      ...(allowAsFilter ? { allowAsFilter: true } : {}),
    };
  }
  return out;
}

function cleanStringArray(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of values) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function cleanNodataValues(values: unknown): (string | number)[] {
  if (!Array.isArray(values)) return [];
  const out: (string | number)[] = [];
  for (const item of values) {
    if (typeof item === "string" && item.length > 0) {
      out.push(item);
    } else if (typeof item === "number" && Number.isFinite(item)) {
      out.push(item);
    }
  }
  return out;
}

/**
 * Initialize a `DataTableV2Draft` from an active `OverlayDataTableDetailsFragment`:
 * - `derivedProductVersion === 2`: loads the live v2 columns directly.
 * - `derivedProductVersion === 1`: translates the live v1 columns fresh via
 *   `translateV1ToV2Config` (so PI edits made on v1 are always preserved).
 * - `derivedProductVersion === 0`: seeds sensible defaults from the uploaded
 *   table and its initial column stats.
 */
export function initDraftFromTable(
  table: OverlayDataTableDetailsFragment,
  columnStats?: DataTablesColumnStats
): DataTableV2Draft {
  const version = table.derivedProductVersion ?? 0;

  if (version === 1) {
    const translated = translateV1ToV2Config({
      joinColumn: table.joinColumn,
      overlayJoinColumn: table.overlayJoinColumn,
      visualizationColumns: cleanStringArray(table.visualizationColumns),
      subjectColumn: table.subjectColumn ?? null,
      observationDetailColumns: cleanStringArray(
        table.observationDetailColumns
      ),
      additionalReplicateIdentifiers: cleanStringArray(
        table.additionalReplicateIdentifiers
      ),
      replicateLabel: table.replicateLabel || "replicate",
      replicateLabelCustom: table.replicateLabelCustom ?? null,
      coverageMode: table.coverageMode ?? "all_surveyed",
      withinReplicateOperations: parseWithinReplicateOperations(
        table.withinReplicateOperations
      ),
      effortMarkerValues: cleanStringArray(table.effortMarkerValues),
      excludedValues: parseExcludedValues(table.excludedValues),
      nodataValues: cleanNodataValues(table.nodataValues),
      temporal: table.temporal ?? null,
      hiddenFilterColumns: cleanStringArray(table.hiddenFilterColumns),
      requiredFilterColumns: cleanStringArray(table.requiredFilterColumns),
      filterColumnLabels: parseFilterColumnLabels(table.filterColumnLabels),
    });

    return {
      name: table.name,
      description: table.description || "",
      visualizationColumns: translated.visualizationColumns,
      subjectColumn: translated.subjectColumn,
      observationDetailColumns: translated.observationDetailColumns,
      additionalReplicateIdentifiers: translated.additionalReplicateIdentifiers,
      replicateLabel: translated.replicateLabel || "replicate",
      replicateLabelCustom: translated.replicateLabelCustom || "",
      withinReplicateOp: translated.withinReplicateOp,
      columnCalculations: cleanColumnCalculations(
        translated.visualizationColumns,
        translated.columnCalculations,
        translated.withinReplicateOp,
        {
          subjectColumn: translated.subjectColumn,
          joinColumn: table.joinColumn,
        }
      ),
      zeroPopulationMode: translated.zeroPopulationMode,
      sentinelRules: translated.sentinelRules,
      exclusionRules: translated.exclusionRules,
      nodataValues: translated.nodataValues,
      temporal: translated.temporal,
      hiddenFilterColumns: translated.hiddenFilterColumns ?? [],
      requiredFilterColumns: translated.requiredFilterColumns ?? [],
      filterColumnLabels: translated.filterColumnLabels ?? {},
      organism: table.organism ?? null,
    };
  }

  let visCols = cleanStringArray(table.visualizationColumns);
  if (version === 0 && visCols.length === 0 && Array.isArray(columnStats?.columns)) {
    const numeric = columnStats.columns
      .filter(
        (col) =>
          col.type === "number" &&
          col.attribute !== table.joinColumn &&
          !col.attribute.startsWith("_when_")
      )
      .map((col) => col.attribute);
    if (numeric.length > 0) {
      visCols = [numeric[0]];
    }
  }

  const subjectCol =
    typeof table.subjectColumn === "string" && table.subjectColumn.trim()
      ? table.subjectColumn.trim()
      : null;
  const fallbackWithinOp = normalizeWithinOp(table.withinReplicateOp);
  const parsedCalcs = parseValueColumnCalculations(table.columnCalculations);
  const cleanedCalcs = cleanColumnCalculations(
    visCols,
    parsedCalcs,
    fallbackWithinOp,
    {
      subjectColumn: subjectCol,
      joinColumn: table.joinColumn,
    }
  );
  const primaryOp =
    (visCols[0] ? cleanedCalcs[visCols[0]]?.withinReplicateOp : undefined) ??
    fallbackWithinOp;

  return {
    name: table.name,
    description: table.description || "",
    visualizationColumns: visCols,
    subjectColumn: subjectCol,
    observationDetailColumns: cleanStringArray(table.observationDetailColumns),
    additionalReplicateIdentifiers: cleanStringArray(
      table.additionalReplicateIdentifiers
    ),
    replicateLabel: table.replicateLabel || "replicate",
    replicateLabelCustom: table.replicateLabelCustom || "",
    withinReplicateOp: primaryOp,
    columnCalculations: cleanedCalcs,
    zeroPopulationMode: normalizeZeroPopulationMode(table.zeroPopulationMode),
    sentinelRules: parseSentinelRules(table.sentinelRules),
    exclusionRules: parseExclusionRules(table.exclusionRules),
    nodataValues: cleanNodataValues(table.nodataValues),
    temporal: isTemporalInfo(table.temporal) ? table.temporal : null,
    hiddenFilterColumns: cleanStringArray(table.hiddenFilterColumns),
    requiredFilterColumns: cleanStringArray(table.requiredFilterColumns),
    filterColumnLabels: parseFilterColumnLabels(table.filterColumnLabels),
    organism: table.organism ?? null,
  };
}

/**
 * Extract a `DataTableV2Draft` from a failed `compile_v2` job's
 * `processingOptions.pendingConfig` payload so admins can recover unsaved work
 * with one click if they dismissed the modal before the job failed.
 */
export function extractPendingDraftFromJob(
  processingOptions: unknown,
  fallbackDraft: DataTableV2Draft
): DataTableV2Draft | null {
  if (!processingOptions || typeof processingOptions !== "object") {
    return null;
  }
  const opts = processingOptions as Record<string, unknown>;
  if (opts.kind !== "compile_v2") {
    return null;
  }
  const pending = opts.pendingConfig;
  if (!pending || typeof pending !== "object") {
    return null;
  }
  const p = pending as Record<string, unknown>;
  const visCols = Array.isArray(p.visualizationColumns)
    ? cleanStringArray(p.visualizationColumns)
    : fallbackDraft.visualizationColumns;
  const subjectCol =
    typeof p.subjectColumn === "string" && p.subjectColumn.trim()
      ? p.subjectColumn.trim()
      : p.subjectColumn === null
        ? null
        : fallbackDraft.subjectColumn;
  const fallbackWithinOp =
    p.withinReplicateOp !== undefined
      ? normalizeWithinOp(p.withinReplicateOp)
      : fallbackDraft.withinReplicateOp;
  const parsedPendingCalcs =
    p.columnCalculations !== undefined
      ? parseValueColumnCalculations(p.columnCalculations)
      : fallbackDraft.columnCalculations;
  const cleanedPendingCalcs = cleanColumnCalculations(
    visCols,
    parsedPendingCalcs,
    fallbackWithinOp,
    { subjectColumn: subjectCol }
  );
  const primaryOp =
    (visCols[0] ? cleanedPendingCalcs[visCols[0]]?.withinReplicateOp : undefined) ??
    fallbackWithinOp;
  return {
    name:
      typeof p.name === "string" && p.name.trim()
        ? p.name.trim()
        : fallbackDraft.name,
    description:
      typeof p.description === "string"
        ? p.description
        : p.description === null
          ? ""
          : fallbackDraft.description,
    visualizationColumns: visCols,
    subjectColumn: subjectCol,
    observationDetailColumns: Array.isArray(p.observationDetailColumns)
      ? cleanStringArray(p.observationDetailColumns)
      : fallbackDraft.observationDetailColumns,
    additionalReplicateIdentifiers: Array.isArray(
      p.additionalReplicateIdentifiers
    )
      ? cleanStringArray(p.additionalReplicateIdentifiers)
      : fallbackDraft.additionalReplicateIdentifiers,
    replicateLabel:
      typeof p.replicateLabel === "string" && p.replicateLabel.trim()
        ? p.replicateLabel.trim()
        : fallbackDraft.replicateLabel,
    replicateLabelCustom:
      typeof p.replicateLabelCustom === "string"
        ? p.replicateLabelCustom
        : p.replicateLabelCustom === null
          ? ""
          : fallbackDraft.replicateLabelCustom,
    withinReplicateOp: primaryOp,
    columnCalculations: cleanedPendingCalcs,
    zeroPopulationMode:
      p.zeroPopulationMode !== undefined
        ? normalizeZeroPopulationMode(p.zeroPopulationMode)
        : fallbackDraft.zeroPopulationMode,
    sentinelRules:
      p.sentinelRules !== undefined
        ? parseSentinelRules(p.sentinelRules)
        : fallbackDraft.sentinelRules,
    exclusionRules:
      p.exclusionRules !== undefined
        ? parseExclusionRules(p.exclusionRules)
        : fallbackDraft.exclusionRules,
    nodataValues:
      p.nodataValues !== undefined
        ? cleanNodataValues(p.nodataValues)
        : fallbackDraft.nodataValues,
    temporal:
      p.temporal !== undefined
        ? isTemporalInfo(p.temporal)
          ? p.temporal
          : null
        : fallbackDraft.temporal,
    hiddenFilterColumns: Array.isArray(p.hiddenFilterColumns)
      ? cleanStringArray(p.hiddenFilterColumns)
      : fallbackDraft.hiddenFilterColumns,
    requiredFilterColumns: Array.isArray(p.requiredFilterColumns)
      ? cleanStringArray(p.requiredFilterColumns)
      : fallbackDraft.requiredFilterColumns,
    filterColumnLabels:
      p.filterColumnLabels !== undefined
        ? parseFilterColumnLabels(p.filterColumnLabels)
        : fallbackDraft.filterColumnLabels,
    organism: p.organism !== undefined ? p.organism : fallbackDraft.organism,
  };
}

/**
 * Build the draft's `temporal` setting from the date-column form. Returns
 * `null` while the form is incomplete (a mode is chosen but its columns are
 * not), which the pipeline treats the same as a table without dates.
 *
 * `coverage` is a placeholder for tables that had no dates before; the
 * compile step recomputes it from the parsed survey dates.
 */
export function temporalFromForm(
  form: DataTableTemporalFormState,
  existing: TemporalInfo | null
): TemporalInfo | null {
  if (form.mode === "none") return null;
  const cfg = configFromForm(form);
  if (!cfg) return null;
  const native = nativePrecisionFromSourceColumns(cfg.sourceColumns);
  return {
    version: 1,
    granularity: "row",
    coverage: existing?.coverage ?? {
      kind: "interval",
      start: "1970",
      end: "2026",
      precision: native,
    },
    nativeResolution: native,
    defaultViewResolution: cfg.defaultViewResolution ?? native,
    supportedViewResolutions: cfg.supportedViewResolutions,
    mapping: {
      type: "row",
      startColumn: "_when_start",
      endColumn: "_when_end",
      sourceColumns: cfg.sourceColumns,
    },
    authoredBy: "admin",
  };
}

/**
 * Rules that are still being filled in: a "rows to leave out" rule with a
 * condition that has no value yet, or a placeholder-code rule with no codes.
 * The server rejects a config that contains one.
 */
export function unfinishedRules(
  draft: Pick<DataTableV2Draft, "exclusionRules" | "sentinelRules">
): { exclusionRuleIds: string[]; sentinelRuleIds: string[] } {
  // Typed as plain boolean checks: used as type guards, a failed check would
  // narrow an already-typed rule to `never`.
  const exclusionRuleIsFinished: (rule: unknown) => boolean = isExclusionRule;
  const sentinelRuleIsFinished: (rule: unknown) => boolean = isSentinelRule;
  return {
    exclusionRuleIds: draft.exclusionRules
      .filter((rule) => !exclusionRuleIsFinished(rule))
      .map((rule) => rule.id),
    sentinelRuleIds: draft.sentinelRules
      .filter((rule) => !sentinelRuleIsFinished(rule))
      .map((rule) => rule.id),
  };
}

/**
 * Config sent to the live preview. Leaves out settings that only change how
 * the table is presented (unit name, filter labels and visibility, rule
 * labels), so editing them does not re-run an analysis that takes several
 * seconds on large tables. Unfinished rules are left out too, so the preview
 * keeps working while a rule is being typed.
 */
export function draftToPreviewConfig(
  draft: DataTableV2Draft,
  table: Pick<OverlayDataTableDetailsFragment, "joinColumn" | "overlayJoinColumn">
): DataTableV2Config {
  const cleanedCalcs = cleanColumnCalculations(
    draft.visualizationColumns,
    draft.columnCalculations,
    draft.withinReplicateOp,
    {
      joinColumn: table.joinColumn,
      subjectColumn: draft.subjectColumn,
    }
  );
  const primaryCol = draft.visualizationColumns[0];
  const primaryResolved = resolveValueColumnCalculation(
    {
      columnCalculations: cleanedCalcs,
      withinReplicateOp: draft.withinReplicateOp,
    },
    primaryCol
  );
  const visSet = new Set(draft.visualizationColumns);
  const observationDetailColumns = draft.observationDetailColumns.filter(
    (col) => !visSet.has(col)
  );
  const additionalReplicateIdentifiers =
    draft.additionalReplicateIdentifiers.filter((col) => !visSet.has(col));
  const previewCalcs: ValueColumnCalculations = {};
  for (const [col, calc] of Object.entries(cleanedCalcs)) {
    const { allowAsFilter: _ignore, ...rest } = calc;
    previewCalcs[col] = rest;
  }
  return {
    joinColumn: table.joinColumn,
    overlayJoinColumn: table.overlayJoinColumn,
    visualizationColumns: draft.visualizationColumns,
    subjectColumn: draft.subjectColumn,
    observationDetailColumns,
    additionalReplicateIdentifiers,
    withinReplicateOp: primaryResolved.withinReplicateOp,
    columnCalculations: previewCalcs,
    zeroPopulationMode: draft.zeroPopulationMode,
    sentinelRules: draft.sentinelRules
      .filter(isSentinelRule)
      .map(({ label, ...rule }) => rule),
    exclusionRules: draft.exclusionRules
      .filter(isExclusionRule)
      .map(({ label, ...rule }) => rule),
    nodataValues: draft.nodataValues,
    temporal: draft.temporal,
  };
}

/** Convert current draft into `SaveOverlayDataTableV2ConfigInput`. */
export function draftToSaveInput(
  draft: DataTableV2Draft,
  tableId: number
): SaveOverlayDataTableV2ConfigInput {
  const cleanedLabels: Record<string, string> = {};
  for (const [col, label] of Object.entries(draft.filterColumnLabels)) {
    const trimmed = label.trim();
    if (trimmed && trimmed !== col) {
      cleanedLabels[col] = trimmed;
    }
  }
  const cleanedCalcs = cleanColumnCalculations(
    draft.visualizationColumns,
    draft.columnCalculations,
    draft.withinReplicateOp,
    {
      subjectColumn: draft.subjectColumn,
    }
  );
  const primaryCol = draft.visualizationColumns[0];
  const primaryResolved = resolveValueColumnCalculation(
    {
      columnCalculations: cleanedCalcs,
      withinReplicateOp: draft.withinReplicateOp,
    },
    primaryCol
  );
  const visSet = new Set(draft.visualizationColumns);
  const filterableVizSet = new Set(
    getFilterableMeasurementColumns({
      visualizationColumns: draft.visualizationColumns,
      columnCalculations: cleanedCalcs,
      withinReplicateOp: draft.withinReplicateOp,
    })
  );
  const observationDetailColumns = draft.observationDetailColumns.filter(
    (col) => !visSet.has(col)
  );
  const additionalReplicateIdentifiers =
    draft.additionalReplicateIdentifiers.filter((col) => !visSet.has(col));
  const hiddenFilterColumns = draft.hiddenFilterColumns.filter(
    (col) => !visSet.has(col) || filterableVizSet.has(col)
  );
  const hiddenSet = new Set(hiddenFilterColumns);
  const requiredFilterColumns = draft.requiredFilterColumns.filter(
    (col) => (!visSet.has(col) || filterableVizSet.has(col)) && !hiddenSet.has(col)
  );
  return {
    tableId,
    name: draft.name.trim(),
    description: draft.description.trim() || null,
    visualizationColumns: draft.visualizationColumns,
    subjectColumn: draft.subjectColumn || null,
    observationDetailColumns,
    additionalReplicateIdentifiers,
    replicateLabel: draft.replicateLabel || "replicate",
    replicateLabelCustom:
      draft.replicateLabel === "custom" && draft.replicateLabelCustom.trim()
        ? draft.replicateLabelCustom.trim()
        : null,
    withinReplicateOp:
      primaryResolved.withinReplicateOp === "mean"
        ? OverlayDataTableWithinReplicateOp.Mean
        : OverlayDataTableWithinReplicateOp.Sum,
    columnCalculations: cleanedCalcs,
    zeroPopulationMode:
      draft.zeroPopulationMode === "filtered_subjects_only"
        ? OverlayDataTableZeroPopulationMode.FilteredSubjectsOnly
        : OverlayDataTableZeroPopulationMode.AnyMissingSubjects,
    sentinelRules: draft.sentinelRules,
    exclusionRules: draft.exclusionRules,
    nodataValues: draft.nodataValues,
    temporal: draft.temporal,
    hiddenFilterColumns,
    requiredFilterColumns,
    filterColumnLabels: cleanedLabels,
    organism: draft.organism ?? null,
  };
}

function normalizeTemporalForComparison(temporal: TemporalInfo | null) {
  if (!temporal) return null;
  const sourceColumns =
    temporal.mapping && temporal.mapping.type === "row"
      ? temporal.mapping.sourceColumns
      : undefined;
  return {
    nativeResolution: temporal.nativeResolution,
    defaultViewResolution: temporal.defaultViewResolution,
    supportedViewResolutions: temporal.supportedViewResolutions,
    sourceColumns,
  };
}

/**
 * Stable serialized representation of a draft for unsaved-change detection.
 * Normalizes fields through `draftToSaveInput`, sorts `filterColumnLabels`
 * keys, and ignores server-computed temporal metadata (`coverage`,
 * `authoredBy`) so reverting an edit cleanly returns to the saved state.
 */
export function draftComparisonKey(draft: DataTableV2Draft): string {
  const input = draftToSaveInput(draft, 0);
  const rawLabels =
    input.filterColumnLabels && typeof input.filterColumnLabels === "object"
      ? (input.filterColumnLabels as Record<string, string>)
      : {};
  const sortedLabels: Record<string, string> = {};
  for (const key of Object.keys(rawLabels).sort()) {
    sortedLabels[key] = rawLabels[key];
  }
  const rawCalcs =
    input.columnCalculations && typeof input.columnCalculations === "object"
      ? (input.columnCalculations as Record<string, unknown>)
      : {};
  const sortedCalcs: Record<string, unknown> = {};
  for (const key of Object.keys(rawCalcs).sort()) {
    sortedCalcs[key] = rawCalcs[key];
  }
  return JSON.stringify({
    ...input,
    columnCalculations: sortedCalcs,
    filterColumnLabels: sortedLabels,
    temporal: normalizeTemporalForComparison(draft.temporal),
  });
}

export function hasDraftChanges(
  current: DataTableV2Draft,
  baseline: DataTableV2Draft,
  options?: {
    currentTemporalMode?: DataTableTemporalFormState["mode"];
    baselineTemporalMode?: DataTableTemporalFormState["mode"];
    taxonomyDirty?: boolean;
  }
): boolean {
  if (options?.taxonomyDirty) return true;
  if (draftComparisonKey(current) !== draftComparisonKey(baseline)) {
    return true;
  }
  // Catch a half-finished date selection (e.g. choosing "Separate year, month,
  // and day columns" before selecting a column) where `draft.temporal` is
  // still null on both sides.
  if (
    current.temporal === null &&
    baseline.temporal === null &&
    options?.currentTemporalMode &&
    options?.baselineTemporalMode &&
    options.currentTemporalMode !== options.baselineTemporalMode
  ) {
    return true;
  }
  return false;
}

/** Scientist-friendly singular unit name (e.g. "transect", "quadrat", "haul", "survey"). */
export function singularUnitLabel(
  replicateLabel: string,
  replicateLabelCustom?: string | null
): string {
  if (replicateLabel === "custom" && replicateLabelCustom?.trim()) {
    return replicateLabelCustom.trim();
  }
  if (replicateLabel === "replicate" || !replicateLabel) {
    return "survey";
  }
  return replicateLabel;
}

/**
 * Strip a trailing parenthetical description (e.g. "transect (60m² bottom area)" -> "transect")
 * for compact pills, buttons, and chart headers.
 */
export function shortSingularUnitLabel(
  replicateLabel: string,
  replicateLabelCustom?: string | null
): string {
  const full = singularUnitLabel(replicateLabel, replicateLabelCustom);
  const parenIdx = full.indexOf("(");
  if (parenIdx > 1) {
    return full.slice(0, parenIdx).trim();
  }
  return full;
}

function pluralizeWord(word: string): string {
  const trimmed = word.trim();
  if (!trimmed) return trimmed;
  if (/s$/i.test(trimmed)) return trimmed;
  if (/y$/i.test(trimmed) && !/[aeiou]y$/i.test(trimmed)) {
    // eslint-disable-next-line i18next/no-literal-string
    return `${trimmed.slice(0, -1)}ies`;
  }
  // eslint-disable-next-line i18next/no-literal-string
  return `${trimmed}s`;
}

/** Scientist-friendly plural unit name (e.g. "transects", "transects (60m² bottom area)"). */
export function pluralUnitLabel(
  replicateLabel: string,
  replicateLabelCustom?: string | null
): string {
  const singular = singularUnitLabel(replicateLabel, replicateLabelCustom);
  const parenIdx = singular.indexOf("(");
  if (parenIdx > 1) {
    const head = singular.slice(0, parenIdx).trim();
    const tail = singular.slice(parenIdx).trim();
    return `${pluralizeWord(head)} ${tail}`;
  }
  return pluralizeWord(singular);
}

/** Compact plural unit name without parenthetical notes (e.g. "transects"). */
export function shortPluralUnitLabel(
  replicateLabel: string,
  replicateLabelCustom?: string | null
): string {
  return pluralizeWord(
    shortSingularUnitLabel(replicateLabel, replicateLabelCustom)
  );
}

export function capitalizeUnit(unit: string): string {
  if (!unit) return unit;
  return unit.charAt(0).toUpperCase() + unit.slice(1);
}
