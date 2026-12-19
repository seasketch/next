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
  ReplicateSpotCheck,
  SOURCE_ROW_COLUMN,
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
import ConfigSection from "../components/ConfigSection";
import OptionCard from "../components/OptionCard";
import SettingsEffect from "../components/SettingsEffect";
import { linkButtonClassName } from "../components/fieldStyles";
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
  const [showUnusedAggregationChoice, setShowUnusedAggregationChoice] =
    useState(false);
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
    if (role === "replicate_key") {
      onAddUnitIdentifier(column);
      return;
    }
    if (role === "observation_detail") {
      onAddObservationDetailColumn(column);
      return;
    }
    onChange({
      additionalReplicateIdentifiers:
        draft.additionalReplicateIdentifiers.filter((c) => c !== column),
      observationDetailColumns: draft.observationDetailColumns.filter(
        (c) => c !== column
      ),
    });
  };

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
  // Adding one row and averaging it are the same number, so the choice only
  // matters when a subject is repeated on a transect, or — with no subject
  // column — when a transect has more than one row.
  const aggregationChoiceIsUnused = hasSpecies
    ? replicates?.spotChecksGroupedBySubject === true &&
      replicates.spotChecks.length === 0
    : replicates != null &&
      replicates.totalReplicates > 0 &&
      replicates.observationsPerReplicateQuantiles.max <= 1;
  const aggregationChoiceCollapsed =
    aggregationChoiceIsUnused && !showUnusedAggregationChoice;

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
          "All {{count}} {{subjects}} appear on every {{unit}} — check for statewide zero-filling",
          {
            count: formatCount(coverage.distinctSubjects),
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
              <div className="grid grid-cols-1 gap-y-1 py-3.5 sm:grid-cols-[13rem_minmax(0,1fr)] sm:items-start sm:gap-x-6">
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
                <div className="grid grid-cols-1 gap-y-1 py-3.5 sm:grid-cols-[13rem_minmax(0,1fr)] sm:items-start sm:gap-x-6">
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
              <div className="grid grid-cols-1 gap-y-1 py-3.5 sm:grid-cols-[13rem_minmax(0,1fr)] sm:items-start sm:gap-x-6">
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
          additionalReplicateIdentifiers={draft.additionalReplicateIdentifiers}
          observationDetailColumns={draft.observationDetailColumns}
          unit={unit}
          unitCap={unitCap}
          onSetRole={handleSetColumnRole}
          onGoToTab={onGoToTab}
        />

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
      </ConfigSection>

      {hasSpecies && (
        <ConfigSection
          title={t("Zero-population setting")}
          description={t(
            "When a {{subject}} has no row for a {{unit}}, these settings decide whether to assume the {{subject}} was not looked for at all (null value), or if it just not observed (0 value).",
            { units, subject: subjectNoun, unit }
          )}
        >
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
              // consequence={t(
              //   "Only {{units}} with a row for the {{subject}} count toward its average. If the file actually leaves zeros out, averages come out too high.",
              //   { units, subject: subjectNoun }
              // )}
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
                          "Missing rows will be filled as 0 across all {{replicates}} {{units}} for all {{count}} {{subjects}} ({{pairs}} explicit blank pairs stay null).",
                          {
                            replicates: formatCount(preview.funnel.replicates),
                            units,
                            count: formatCount(coverage.distinctSubjects),
                            subjects: subjectsNoun,
                            pairs: formatCount(
                              preview.funnel.nullUnsurveyedPairs
                            ),
                          }
                        )
                      : preview && preview.funnel.replicates > 0
                      ? t(
                          "Missing rows will be filled as 0 across all {{replicates}} {{units}} for all {{count}} {{subjects}}.",
                          {
                            replicates: formatCount(preview.funnel.replicates),
                            units,
                            count: formatCount(coverage.distinctSubjects),
                            subjects: subjectsNoun,
                          }
                        )
                      : t(
                          "Missing rows will be filled as 0 across every {{unit}} for all {{count}} {{subjects}}.",
                          {
                            unit,
                            count: formatCount(coverage.distinctSubjects),
                            subjects: subjectsNoun,
                          }
                        )
                    : shareQuantiles
                    ? shareQuantiles.min >= 1
                      ? t(
                          "All {{count}} {{subjects}} have recorded rows on every {{unit}}.",
                          {
                            count: formatCount(coverage.distinctSubjects),
                            subjects: subjectsNoun,
                            unit,
                          }
                        )
                      : Math.round(shareQuantiles.min * 100) ===
                        Math.round(shareQuantiles.max * 100)
                      ? t(
                          "All {{count}} {{subjects}} have recorded rows on {{share}} of {{units}}.",
                          {
                            count: formatCount(coverage.distinctSubjects),
                            subjects: subjectsNoun,
                            share: formatShare(shareQuantiles.p50),
                            units,
                          }
                        )
                      : t(
                          "Across {{count}} {{subjects}}, a typical {{subject}} is recorded as surveyed on {{median}} of {{units}} (range {{min}} to {{max}}).",
                          {
                            count: formatCount(coverage.distinctSubjects),
                            subjects: subjectsNoun,
                            subject: subjectNoun,
                            median: formatShare(shareQuantiles.p50),
                            min: formatShare(shareQuantiles.min),
                            max: formatShare(shareQuantiles.max),
                            units,
                          }
                        )
                    : t("{{count}} {{subjects}} in this file.", {
                        count: formatCount(coverage.distinctSubjects),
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

      <ConfigSection
        title={
          hasSpecies
            ? t("When a {{unit}} has several rows for the same {{subject}}", {
                unit,
                subject: subjectNoun,
              })
            : t("When a {{unit}} has several rows for the same subject", {
                unit,
              })
        }
        description={
          aggregationChoiceCollapsed
            ? hasSpecies
              ? t(
                  "Every {{subject}} has at most one row on each {{unit}}, so adding the rows and averaging them give the same number.",
                  { unit, subject: subjectNoun }
                )
              : t(
                  "Every {{unit}} has at most one row, so adding the rows and averaging them give the same number.",
                  { unit }
                )
            : t(
                "Not relevant for all datasets. If a subject is counted or measured more than once within a {{unit}}, you will need to specify how to aggregate those observations within the {{unit}}. For example, if a fish was counted within seperate size classes, you should choose to sum those counts.",
                { unit, units }
              )
        }
      >
        {aggregationChoiceCollapsed ? (
          <button
            type="button"
            className={linkButtonClassName}
            onClick={() => setShowUnusedAggregationChoice(true)}
          >
            {t("Choose how to combine them anyway")}
          </button>
        ) : (
          <>
            <div
              role="radiogroup"
              className="grid grid-cols-1 gap-3 sm:grid-cols-2"
            >
              <OptionCard
                title={t("Add the rows together")}
                description={t(
                  "For counts, biomass, or cover recorded in parts, such as fish tallied separately by size class or sex."
                )}
                // consequence={
                //   hasSpecies
                //     ? t(
                //         "A {{unit}} where a species was looked for and not seen counts as 0 for that species, which lowers its site average.",
                //         { unit }
                //       )
                //     : t(
                //         "A {{unit}} recorded with a zero counts as 0, which lowers the site average.",
                //         { unit }
                //       )
                // }
                selected={draft.withinReplicateOp === "sum"}
                onSelect={() => onChange({ withinReplicateOp: "sum" })}
              />
              <OptionCard
                title={t("Average the rows")}
                description={t(
                  "For measurements of individuals, such as fish length, shell size, or a concentration measured in sub-samples."
                )}
                // consequence={
                //   hasSpecies
                //     ? t(
                //         "{{unitsCap}} where a species was not seen are left out of its site average instead of counting as 0.",
                //         { unitsCap }
                //       )
                //     : t(
                //         "{{unitsCap}} without a measurement are left out of the site average instead of counting as 0.",
                //         { unitsCap }
                //       )
                // }
                selected={draft.withinReplicateOp === "mean"}
                onSelect={() => onChange({ withinReplicateOp: "mean" })}
              />
            </div>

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
                groupedBySubject={Boolean(
                  replicates.spotChecksGroupedBySubject
                )}
                unit={unit}
                units={units}
                subjectNoun={subjectNoun}
                selectedOp={draft.withinReplicateOp}
                subjectColumn={
                  replicates.spotChecksGroupedBySubject
                    ? draft.subjectColumn
                    : undefined
                }
                onInspectExample={onInspectSpotCheck}
              />
            )}
          </>
        )}
      </ConfigSection>
    </div>
  );
}
