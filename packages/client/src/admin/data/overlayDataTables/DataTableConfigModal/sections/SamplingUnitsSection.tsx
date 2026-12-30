import { useEffect, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import {
  CheckCircledIcon,
  ChevronDownIcon,
  ChevronUpIcon,
} from "@radix-ui/react-icons";
import {
  AuthoringCoverageSummary,
  DataTableV2Config,
  hasAnyMeanValueColumn,
  hasAnySumValueColumn,
  ReplicateSpotCheck,
  SOURCE_ROW_COLUMN,
  ValueColumnCalculation,
  WithinEventVaryingColumnDetail,
  ZeroPopulationMode,
} from "@seasketch/data-tables";
import Badge from "../../../../../components/Badge";
import {
  DataTablesColumnStats,
  isOrganismValueKind,
  OrganismValueKind,
} from "@seasketch/geostats-types";
import {
  isInternalWhenColumn,
  temporalSourceFilterColumns,
} from "../../../../../dataLayers/dataTableQueryApi";
import {
  capitalizeUnit,
  DataTableV2Draft,
  shortPluralUnitLabel,
  shortSingularUnitLabel,
} from "../draftState";
import Callout from "../components/Callout";
import ConfigSection from "../components/ConfigSection";
import OptionCard from "../components/OptionCard";
import SettingsEffect from "../components/SettingsEffect";
import useColumnHints from "../components/useColumnHints";
import {
  ConfigTab,
  formatCount,
  formatShare,
  PreviewStatus,
} from "../previewInsights";
import ColumnRolesTable, { EditableColumnRole } from "./ColumnRolesTable";
import MultiRowExamplesExplorer from "./MultiRowExamplesExplorer";
import SamplingUnitChecks from "./SamplingUnitChecks";
import ZeroPopulationDetails from "./ZeroPopulationDetails";

export default function SamplingUnitsSection({
  draft,
  onChange,
  joinColumn,
  columnStats,
  secondarySubjectColumns,
  preview,
  previewStatus,
  tableId,
  previewConfig,
  previewKey,
  subjectValueKind,
  onAddUnitIdentifier,
  onAddObservationDetailColumn,
  onInspectVaryingColumn,
  onInspectSpotCheck,
  onGoToTab,
}: {
  draft: DataTableV2Draft;
  onChange: (patch: Partial<DataTableV2Draft>) => void;
  joinColumn: string;
  columnStats?: DataTablesColumnStats;
  secondarySubjectColumns?: string[];
  preview: AuthoringCoverageSummary | null;
  previewStatus: PreviewStatus;
  tableId?: number;
  previewConfig?: DataTableV2Config;
  previewKey?: string;
  /** How the subject column is interpreted on Subjects and Taxa. */
  subjectValueKind?: OrganismValueKind | null;
  onAddUnitIdentifier: (column: string) => void;
  onAddObservationDetailColumn: (column: string) => void;
  onInspectVaryingColumn?: (detail: WithinEventVaryingColumnDetail) => void;
  onInspectSpotCheck?: (
    examples: ReplicateSpotCheck[],
    activeIndex: number,
    groupedBySubject: boolean
  ) => void;
  onGoToTab?: (tab: ConfigTab) => void;
}) {
  const { t } = useTranslation("admin:data");
  const columnHint = useColumnHints(columnStats);
  const [varyingDetailsOpen, setVaryingDetailsOpen] = useState(false);
  const [zeroPopDetailsOpen, setZeroPopDetailsOpen] = useState(false);

  const unit = shortSingularUnitLabel(
    draft.replicateLabel,
    draft.replicateLabelCustom
  );
  const unitCap = capitalizeUnit(unit);
  const units = shortPluralUnitLabel(
    draft.replicateLabel,
    draft.replicateLabelCustom
  );

  const dateColumns = temporalSourceFilterColumns(draft.temporal).filter(
    (c) => !isInternalWhenColumn(c)
  );
  const visibleColumns = (columnStats?.columns ?? []).filter(
    (c) =>
      !isInternalWhenColumn(c.attribute) && c.attribute !== SOURCE_ROW_COLUMN
  );

  const handleSetColumnRole = (column: string, role: EditableColumnRole) => {
    if (role === "value_quantity" || role === "value_measurement") {
      const nextViz = draft.visualizationColumns.includes(column)
        ? draft.visualizationColumns
        : [...draft.visualizationColumns, column];
      const existing = draft.columnCalculations[column];
      const nextEntry: ValueColumnCalculation =
        role === "value_quantity"
          ? { withinReplicateOp: "sum" }
          : existing?.withinReplicateOp === "mean"
            ? existing
            : { withinReplicateOp: "mean" };
      const nextCalcs = {
        ...draft.columnCalculations,
        [column]: nextEntry,
      };
      const primaryOp =
        (nextViz[0] ? nextCalcs[nextViz[0]]?.withinReplicateOp : undefined) ??
        draft.withinReplicateOp;
      const keepAsFilter =
        nextEntry.withinReplicateOp === "mean" &&
        Boolean(nextEntry.allowAsFilter) &&
        nextViz.length > 1;
      onChange({
        visualizationColumns: nextViz,
        columnCalculations: nextCalcs,
        withinReplicateOp: primaryOp,
        additionalReplicateIdentifiers:
          draft.additionalReplicateIdentifiers.filter((c) => c !== column),
        observationDetailColumns: draft.observationDetailColumns.filter(
          (c) => c !== column
        ),
        ...(keepAsFilter
          ? {}
          : {
              hiddenFilterColumns: draft.hiddenFilterColumns.filter(
                (c) => c !== column
              ),
              requiredFilterColumns: draft.requiredFilterColumns.filter(
                (c) => c !== column
              ),
            }),
      });
      return;
    }
    if (role === "replicate_key") {
      onAddUnitIdentifier(column);
      return;
    }
    if (role === "observation_detail") {
      onAddObservationDetailColumn(column);
      return;
    }
    const nextViz = draft.visualizationColumns.filter((c) => c !== column);
    const nextCalcs = { ...draft.columnCalculations };
    delete nextCalcs[column];
    const primaryOp =
      (nextViz[0] ? nextCalcs[nextViz[0]]?.withinReplicateOp : undefined) ??
      draft.withinReplicateOp;
    onChange({
      visualizationColumns: nextViz,
      columnCalculations: nextCalcs,
      withinReplicateOp: primaryOp,
      additionalReplicateIdentifiers:
        draft.additionalReplicateIdentifiers.filter((c) => c !== column),
      observationDetailColumns: draft.observationDetailColumns.filter(
        (c) => c !== column
      ),
    });
  };

  const handleUpdateColumnCalculation = (
    column: string,
    calculation: ValueColumnCalculation
  ) => {
    const nextCalcs = {
      ...draft.columnCalculations,
      [column]: calculation,
    };
    const primaryCol = draft.visualizationColumns[0];
    const canFilter =
      calculation.withinReplicateOp === "mean" &&
      Boolean(calculation.allowAsFilter);
    onChange({
      columnCalculations: nextCalcs,
      withinReplicateOp:
        primaryCol === column
          ? calculation.withinReplicateOp
          : (primaryCol
              ? nextCalcs[primaryCol]?.withinReplicateOp
              : undefined) ?? draft.withinReplicateOp,
      ...(canFilter
        ? {}
        : {
            hiddenFilterColumns: draft.hiddenFilterColumns.filter(
              (c) => c !== column
            ),
            requiredFilterColumns: draft.requiredFilterColumns.filter(
              (c) => c !== column
            ),
          }),
    });
  };

  const hasSumValueColumn = hasAnySumValueColumn(draft);
  const hasMeanValueColumn = hasAnyMeanValueColumn(draft);
  const allMeanValueColumns =
    draft.visualizationColumns.length > 0 &&
    !hasSumValueColumn &&
    hasMeanValueColumn;
  const mixedValueColumns = hasSumValueColumn && hasMeanValueColumn;

  const hasDates = dateColumns.length > 0;
  const hasSpecies = Boolean(draft.subjectColumn);
  const taxonSubject =
    hasSpecies &&
    isOrganismValueKind(subjectValueKind) &&
    subjectValueKind !== "mixed";
  const subjectNoun = taxonSubject ? t("species") : t("subject");
  const subjectsNoun = taxonSubject ? t("species") : t("subjects");
  const coverage = preview?.coverage;
  const suggestedMode =
    coverage?.modeMismatchSuggested &&
    coverage.modeMismatchSuggested !== draft.zeroPopulationMode
      ? coverage.modeMismatchSuggested
      : null;
  const shareQuantiles = coverage?.subjectCoverageQuantiles;
  const allSpeciesOnEveryUnit =
    draft.zeroPopulationMode === "filtered_subjects_only" &&
    coverage !== undefined &&
    coverage.distinctSubjects >= 5 &&
    coverage.universalSubjectCount === coverage.distinctSubjects;
  const replicates = preview?.replicates;
  const funnel = preview?.funnel;
  const siteCount = preview?.siteMatrix.sites.length ?? 0;
  const varyingColumns = replicates?.withinEventVaryingSurveyColumns ?? [];
  const hasVaryingColumns = varyingColumns.length > 0;

  useEffect(() => {
    if (!hasVaryingColumns) {
      setVaryingDetailsOpen(false);
    }
  }, [hasVaryingColumns]);

  const totalCoverageRows = coverage
    ? coverage.positiveRowCount +
      coverage.explicitZeroRowCount +
      coverage.explicitNullRowCount +
      coverage.negativeRowCount
    : 0;
  const zeroRowShare =
    coverage && totalCoverageRows > 0
      ? formatShare(coverage.explicitZeroRowCount / totalCoverageRows)
      : formatShare(0);
  const zeroPopFlags: string[] = [];
  if (coverage) {
    if (suggestedMode === "filtered_subjects_only") {
      zeroPopFlags.push(
        t(
          "File already has {{zeros}} explicit zeros ({{share}} of rows) — missing rows likely mean not surveyed",
          {
            zeros: formatCount(coverage.explicitZeroRowCount),
            share: zeroRowShare,
          }
        )
      );
    } else if (suggestedMode === "any_missing_subjects") {
      zeroPopFlags.push(
        t(
          "File has no explicit zero rows — missing rows may mean looked for and not seen"
        )
      );
    }
    if (allSpeciesOnEveryUnit) {
      zeroPopFlags.push(
        t(
          "All {{n}} {{subjects}} appear on every {{unit}} — check for statewide zero-filling",
          {
            n: formatCount(coverage.distinctSubjects),
            subjects: subjectsNoun,
            unit,
          }
        )
      );
    }
    if (coverage.negativeRowCount > 0) {
      zeroPopFlags.push(
        t(
          "{{rows}} rows have values below zero — check for null codes on Data cleaning",
          { rows: formatCount(coverage.negativeRowCount) }
        )
      );
    }
    const neverObservedCount = coverage.neverObservedSubjectCount ?? 0;
    if (neverObservedCount > 0) {
      zeroPopFlags.push(
        neverObservedCount === 1
          ? t(
              "1 {{subject}} appears in the file but is never recorded above zero",
              { subject: subjectNoun }
            )
          : t(
              "{{n}} {{subjects}} appear in the file but are never recorded above zero",
              { n: formatCount(neverObservedCount), subjects: subjectsNoun }
            )
      );
    }
  }
  const hasZeroPopAttention = zeroPopFlags.length > 0;

  const suggestedBadge = (mode: ZeroPopulationMode) =>
    suggestedMode === mode ? (
      <Badge variant="warning">{t("Fits this file better")}</Badge>
    ) : undefined;

  return (
    <div className="divide-y divide-gray-200">
      <ConfigSection
        title={t("Column Roles")}
        description={
          <div className="space-y-4">
            <p>
              {t(
                "For SeaSketch to accurately calculate stats for display on the map or other visualizations, it needs to understand the structure of the data and roles for different columns. Assign columns into the following roles as appropriate."
              )}
            </p>
            <dl className="divide-y divide-gray-200 border-y border-gray-200">
              <div className="grid grid-cols-1 gap-y-1 py-3.5 sm:grid-cols-[15rem_minmax(0,1fr)] sm:items-start sm:gap-x-6">
                <dt className="text-sm font-medium leading-5 text-gray-900">
                  {t("Visualized Column: Quantity", { nsSeparator: false })}
                </dt>
                <dd className="text-gray-600">
                  {t(
                    "Additive numeric metrics represented on thematic maps and charts, such as count, percent cover, or biomass. Multiple rows within a {{unit}} are summed before averaging across {{units}}.",
                    { unit, units }
                  )}
                </dd>
              </div>
              <div className="grid grid-cols-1 gap-y-1 py-3.5 sm:grid-cols-[15rem_minmax(0,1fr)] sm:items-start sm:gap-x-6">
                <dt className="text-sm font-medium leading-5 text-gray-900">
                  {t("Visualized Column: Measurement", { nsSeparator: false })}
                </dt>
                <dd className="text-gray-600">
                  {t(
                    "Intensive measurements represented on maps and charts, such as length, body size, or temperature. Rows within a {{unit}} are averaged, optionally weighted by a count or abundance column.",
                    { unit }
                  )}
                </dd>
              </div>
              <div className="grid grid-cols-1 gap-y-1 py-3.5 sm:grid-cols-[15rem_minmax(0,1fr)] sm:items-start sm:gap-x-6">
                <dt className="text-sm font-medium leading-5 text-gray-900">
                  {t("Replicate Primary Key")}
                </dt>
                <dd className="text-gray-600">
                  {hasDates ? (
                    <Trans ns="admin:data">
                      Together with{" "}
                      <span className="font-mono text-gray-700">
                        {{ joinColumn }}
                      </span>{" "}
                      and observation date, uniquely identifies a single{" "}
                      {{ unit }}. This critical information ensures that rows
                      are aggregated appropriately.
                    </Trans>
                  ) : (
                    <Trans ns="admin:data">
                      Together with{" "}
                      <span className="font-mono text-gray-700">
                        {{ joinColumn }}
                      </span>
                      , uniquely identifies a single {{ unit }} (including any
                      column that separates visits, since this table has no
                      observation dates). This critical information ensures that
                      rows are aggregated appropriately.
                    </Trans>
                  )}
                </dd>
              </div>
              {hasSpecies && (
                <div className="grid grid-cols-1 gap-y-1 py-3.5 sm:grid-cols-[15rem_minmax(0,1fr)] sm:items-start sm:gap-x-6">
                  <dt className="text-sm font-medium leading-5 text-gray-900">
                    {t("Subject Observation Details")}
                  </dt>
                  <dd className="text-gray-600">
                    <Trans ns="admin:data">
                      Describes the qualities of a subject being observed. For
                      example, the size, sex, or condition of an organism.
                      Accurately assigning this role ensures that when filtering
                      observations to a column such as <em>size</em>, a zero can
                      be shown for size bins that were not present, rather than
                      a null indicating no survey effort.
                    </Trans>
                  </dd>
                </div>
              )}
              <div className="grid grid-cols-1 gap-y-1 py-3.5 sm:grid-cols-[15rem_minmax(0,1fr)] sm:items-start sm:gap-x-6">
                <dt className="text-sm font-medium leading-5 text-gray-900">
                  {t("{{unitCap}} Details", { unitCap })}
                </dt>
                <dd className="text-gray-600">
                  {t(
                    "The default role. If a filter on this column is applied and there are no matches, it counts as a null. For example, if filtering on an “Observer” column, and no rows were present at a given site and time period for that observer, a null (no-data) symbol would be placed on the map. Even if there were observations made by other observers."
                  )}
                </dd>
              </div>
            </dl>
          </div>
        }
      >
        <ColumnRolesTable
          columns={visibleColumns}
          columnStats={columnStats}
          joinColumn={joinColumn}
          dateColumns={dateColumns}
          subjectColumn={draft.subjectColumn}
          secondarySubjectColumns={secondarySubjectColumns ?? []}
          valueColumns={draft.visualizationColumns}
          columnCalculations={draft.columnCalculations}
          fallbackWithinReplicateOp={draft.withinReplicateOp}
          additionalReplicateIdentifiers={draft.additionalReplicateIdentifiers}
          observationDetailColumns={draft.observationDetailColumns}
          unit={unit}
          unitCap={unitCap}
          onSetRole={handleSetColumnRole}
          onUpdateColumnCalculation={handleUpdateColumnCalculation}
          onGoToTab={onGoToTab}
        />

        {draft.visualizationColumns.length === 0 && (
          <Callout level="warning">
            {t("Assign at least one Visualized Column before saving.")}
          </Callout>
        )}

        <SettingsEffect
          status={previewStatus}
          hasResult={Boolean(preview)}
          onToggle={
            hasVaryingColumns
              ? () => setVaryingDetailsOpen((open) => !open)
              : undefined
          }
          aside={
            hasVaryingColumns ? (
              <button
                type="button"
                aria-expanded={varyingDetailsOpen}
                onClick={(e) => {
                  e.stopPropagation();
                  setVaryingDetailsOpen((open) => !open);
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 shadow-sm transition-colors hover:bg-gray-50 hover:text-gray-900"
              >
                <span>
                  {varyingDetailsOpen ? t("Hide") : t("Review details")}
                </span>
                {varyingDetailsOpen ? (
                  <ChevronUpIcon className="h-3.5 w-3.5 text-gray-500" />
                ) : (
                  <ChevronDownIcon className="h-3.5 w-3.5 text-gray-500" />
                )}
              </button>
            ) : undefined
          }
          drawer={
            replicates && hasVaryingColumns && varyingDetailsOpen ? (
              <SamplingUnitChecks
                columns={varyingColumns}
                details={replicates.withinEventVaryingDetails}
                unit={unit}
                units={units}
                hasSpecies={hasSpecies}
                columnHint={columnHint}
                onInspectRows={onInspectVaryingColumn}
              />
            ) : undefined
          }
        >
          {replicates && (
            <div className="space-y-1.5">
              <p>
                {funnel
                  ? siteCount === 1
                    ? t(
                        "{{n}} {{units}} at 1 site, compiled from {{retained}} source rows ({{observations}} non-zero observation rows).",
                        {
                          n: formatCount(replicates.totalReplicates),
                          units,
                          retained: formatCount(funnel.retainedRows),
                          observations: formatCount(funnel.observations),
                        }
                      )
                    : t(
                        "{{n}} {{units}} across {{sites}} sites, compiled from {{retained}} source rows ({{observations}} non-zero observation rows).",
                        {
                          n: formatCount(replicates.totalReplicates),
                          units,
                          sites: formatCount(siteCount),
                          retained: formatCount(funnel.retainedRows),
                          observations: formatCount(funnel.observations),
                        }
                      )
                  : siteCount === 1
                  ? t("{{n}} {{units}} at 1 site.", {
                      n: formatCount(replicates.totalReplicates),
                      units,
                    })
                  : t("{{n}} {{units}} across {{sites}} sites.", {
                      n: formatCount(replicates.totalReplicates),
                      units,
                      sites: formatCount(siteCount),
                    })}
              </p>

              {hasVaryingColumns ? (
                <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
                  <span
                    className="h-2 w-2 shrink-0 rounded-full bg-amber-500"
                    aria-hidden="true"
                  />
                  <span className="font-medium text-amber-800">
                    {varyingColumns.length === 1
                      ? t(
                          "1 {{unitCap}} Details column varies within a {{unit}}",
                          { unitCap, unit }
                        )
                      : t(
                          "{{n}} {{unitCap}} Details columns vary within a {{unit}}",
                          { n: varyingColumns.length, unitCap, unit }
                        )}
                  </span>
                  {/* eslint-disable-next-line i18next/no-literal-string */}
                  <span aria-hidden="true" className="text-gray-400">
                    ·
                  </span>
                  <span className="font-mono text-gray-500">
                    {varyingColumns.slice(0, 5).join(", ")}
                    {varyingColumns.length > 5
                      ? ` ${t("+{{n}} more", {
                          n: varyingColumns.length - 5,
                        })}`
                      : ""}
                  </span>
                </div>
              ) : (
                <div className="flex items-center gap-1.5 text-xs text-gray-500">
                  <CheckCircledIcon
                    className="h-3.5 w-3.5 shrink-0 text-emerald-600"
                    aria-hidden="true"
                  />
                  <span>
                    {t(
                      "Every {{unitCap}} Details column has a single consistent value within each {{unit}}.",
                      { unitCap, unit }
                    )}
                  </span>
                </div>
              )}
            </div>
          )}
        </SettingsEffect>

        {replicates && replicates.spotChecks.length > 0 && (
          <MultiRowExamplesExplorer
            tableId={tableId}
            previewConfig={previewConfig}
            previewKey={previewKey}
            joinColumn={joinColumn}
            previewExamples={replicates.spotChecks}
            totalReplicates={replicates.totalReplicates}
            multiRowReplicateCount={replicates.multiRowReplicateCount}
            multiRowGroupCount={replicates.multiRowGroupCount}
            multiRowJoinKeyCount={replicates.multiRowJoinKeyCount}
            multiRowJoinKeys={replicates.multiRowJoinKeys}
            groupedBySubject={Boolean(replicates.spotChecksGroupedBySubject)}
            unit={unit}
            units={units}
            subjectNoun={subjectNoun}
            selectedOp={draft.withinReplicateOp}
            visualizationColumns={draft.visualizationColumns}
            columnCalculations={draft.columnCalculations}
            subjectColumn={
              replicates.spotChecksGroupedBySubject
                ? draft.subjectColumn
                : undefined
            }
            onInspectExample={onInspectSpotCheck}
          />
        )}
      </ConfigSection>

      {hasSpecies && (
        <ConfigSection
          title={t("Zero-population setting")}
          description={
            mixedValueColumns
              ? t(
                  "When a {{subject}} has no row for a {{unit}}, these settings decide whether to assume the {{subject}} was not looked for at all (null value), or if it was just not observed (0 value). Applies to Quantity columns only — Measurement columns always exclude missing rows.",
                  { units, subject: subjectNoun, unit }
                )
              : t(
                  "When a {{subject}} has no row for a {{unit}}, these settings decide whether to assume the {{subject}} was not looked for at all (null value), or if it just not observed (0 value).",
                  { units, subject: subjectNoun, unit }
                )
          }
        >
          {allMeanValueColumns ? (
            <Callout level="info">
              {t(
                "All selected Visualized Columns are Measurements (averaged within each {{unit}}), so {{units}} without a measurement for a {{subject}} are always excluded from the average rather than counted as 0.",
                { unit, units, subject: subjectNoun }
              )}
            </Callout>
          ) : (
            <div
              role="radiogroup"
              className="grid grid-cols-1 gap-3 sm:grid-cols-2"
            >
              <OptionCard
                title={t("Source data is already zero-populated")}
                badge={suggestedBadge("filtered_subjects_only")}
                description={t(
                  "The system will assume that if a row is not present for a given {{subject}} on a {{unit}}, it was not looked for at all. Missing observations will count as null (no data).",
                  { unit, subject: subjectNoun }
                )}
                selected={draft.zeroPopulationMode === "filtered_subjects_only"}
                onSelect={() =>
                  onChange({ zeroPopulationMode: "filtered_subjects_only" })
                }
              />
              <OptionCard
                title={t("Dynamically zero-populate missing {{subjects}}", {
                  subjects: subjectsNoun,
                })}
                badge={suggestedBadge("any_missing_subjects")}
                description={t(
                  "The file only lists what was seen. Every {{subject}} in the file is assumed to have been looked for on every {{unit}}. Missing observations will count as 0.",
                  { unit, subject: subjectNoun }
                )}
                selected={draft.zeroPopulationMode === "any_missing_subjects"}
                onSelect={() =>
                  onChange({ zeroPopulationMode: "any_missing_subjects" })
                }
              />
            </div>
          )}

          <SettingsEffect
            status={previewStatus}
            hasResult={Boolean(preview)}
            onToggle={
              coverage
                ? () => setZeroPopDetailsOpen((open) => !open)
                : undefined
            }
            aside={
              coverage ? (
                <button
                  type="button"
                  aria-expanded={zeroPopDetailsOpen}
                  onClick={(e) => {
                    e.stopPropagation();
                    setZeroPopDetailsOpen((open) => !open);
                  }}
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 shadow-sm transition-colors hover:bg-gray-50 hover:text-gray-900"
                >
                  <span>
                    {zeroPopDetailsOpen
                      ? t("Hide")
                      : hasZeroPopAttention
                      ? t("Review details")
                      : t("Show details")}
                  </span>
                  {zeroPopDetailsOpen ? (
                    <ChevronUpIcon className="h-3.5 w-3.5 text-gray-500" />
                  ) : (
                    <ChevronDownIcon className="h-3.5 w-3.5 text-gray-500" />
                  )}
                </button>
              ) : undefined
            }
            drawer={
              preview && coverage && zeroPopDetailsOpen ? (
                <ZeroPopulationDetails
                  summary={preview}
                  selectedMode={draft.zeroPopulationMode}
                  suggestedMode={suggestedMode}
                  allSubjectsOnEveryUnit={allSpeciesOnEveryUnit}
                  unit={unit}
                  units={units}
                  subjectNoun={subjectNoun}
                  subjectsNoun={subjectsNoun}
                  onGoToTab={onGoToTab}
                />
              ) : undefined
            }
          >
            {coverage && (
              <div className="space-y-1.5">
                <p>
                  {draft.zeroPopulationMode === "any_missing_subjects"
                    ? preview && preview.funnel.nullUnsurveyedPairs > 0
                      ? t(
                          "Missing rows will be filled as 0 across all {{replicates}} {{units}} for all {{n}} {{subjects}} ({{pairs}} explicit blank pairs stay null).",
                          {
                            replicates: formatCount(preview.funnel.replicates),
                            units,
                            n: formatCount(coverage.distinctSubjects),
                            subjects: subjectsNoun,
                            pairs: formatCount(
                              preview.funnel.nullUnsurveyedPairs
                            ),
                          }
                        )
                      : preview && preview.funnel.replicates > 0
                      ? t(
                          "Missing rows will be filled as 0 across all {{replicates}} {{units}} for all {{n}} {{subjects}}.",
                          {
                            replicates: formatCount(preview.funnel.replicates),
                            units,
                            n: formatCount(coverage.distinctSubjects),
                            subjects: subjectsNoun,
                          }
                        )
                      : t(
                          "Missing rows will be filled as 0 across every {{unit}} for all {{n}} {{subjects}}.",
                          {
                            unit,
                            n: formatCount(coverage.distinctSubjects),
                            subjects: subjectsNoun,
                          }
                        )
                    : shareQuantiles
                    ? shareQuantiles.min >= 1
                      ? t(
                          "All {{n}} {{subjects}} have recorded rows on every {{unit}}.",
                          {
                            n: formatCount(coverage.distinctSubjects),
                            subjects: subjectsNoun,
                            unit,
                          }
                        )
                      : Math.round(shareQuantiles.min * 100) ===
                        Math.round(shareQuantiles.max * 100)
                      ? t(
                          "All {{n}} {{subjects}} have recorded rows on {{share}} of {{units}}.",
                          {
                            n: formatCount(coverage.distinctSubjects),
                            subjects: subjectsNoun,
                            share: formatShare(shareQuantiles.p50),
                            units,
                          }
                        )
                      : t(
                          "Across {{n}} {{subjects}}, a typical {{subject}} is recorded as surveyed on {{median}} of {{units}} (range {{min}} to {{max}}).",
                          {
                            n: formatCount(coverage.distinctSubjects),
                            subjects: subjectsNoun,
                            subject: subjectNoun,
                            median: formatShare(shareQuantiles.p50),
                            min: formatShare(shareQuantiles.min),
                            max: formatShare(shareQuantiles.max),
                            units,
                          }
                        )
                    : t("{{n}} {{subjects}} in this file.", {
                        n: formatCount(coverage.distinctSubjects),
                        subjects: subjectsNoun,
                      })}
                </p>

                {hasZeroPopAttention ? (
                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
                    <span
                      className="h-2 w-2 shrink-0 rounded-full bg-amber-500"
                      aria-hidden="true"
                    />
                    <span className="font-medium text-amber-800">
                      {zeroPopFlags[0]}
                    </span>
                    {zeroPopFlags.length > 1 && (
                      <>
                        {/* eslint-disable-next-line i18next/no-literal-string */}
                        <span aria-hidden="true" className="text-gray-400">
                          ·
                        </span>
                        <span className="text-gray-500">
                          {t("+{{n}} more", { n: zeroPopFlags.length - 1 })}
                        </span>
                      </>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-gray-500">
                    <CheckCircledIcon
                      className="h-3.5 w-3.5 shrink-0 text-emerald-600"
                      aria-hidden="true"
                    />
                    <span>
                      {coverage.explicitZeroRowCount > 0
                        ? t(
                            "{{zeros}} explicit zeros ({{zeroShare}}) · {{positive}} above zero · {{blanks}} blank",
                            {
                              zeros: formatCount(coverage.explicitZeroRowCount),
                              zeroShare: zeroRowShare,
                              positive: formatCount(coverage.positiveRowCount),
                              blanks: formatCount(
                                coverage.explicitNullRowCount
                              ),
                            }
                          )
                        : t(
                            "No explicit zeros · {{positive}} above zero · {{blanks}} blank",
                            {
                              positive: formatCount(coverage.positiveRowCount),
                              blanks: formatCount(
                                coverage.explicitNullRowCount
                              ),
                            }
                          )}
                    </span>
                  </div>
                )}
              </div>
            )}
          </SettingsEffect>
        </ConfigSection>
      )}
    </div>
  );
}
