import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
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
import Callout from "../components/Callout";
import ConfigSection from "../components/ConfigSection";
import OptionCard from "../components/OptionCard";
import SettingsEffect from "../components/SettingsEffect";
import {
  linkButtonClassName,
  secondaryButtonClassName,
} from "../components/fieldStyles";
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

  const unit = shortSingularUnitLabel(
    draft.replicateLabel,
    draft.replicateLabelCustom
  );
  const unitCap = capitalizeUnit(unit);
  const units = shortPluralUnitLabel(
    draft.replicateLabel,
    draft.replicateLabelCustom
  );
  const unitsCap = capitalizeUnit(units);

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

        <SettingsEffect status={previewStatus} hasResult={Boolean(preview)}>
          {replicates && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <p>
                  {funnel
                    ? siteCount === 1
                      ? t(
                          "These settings produce {{n}} {{units}} at 1 site, compiled from {{retained}} source rows ({{observations}} non-zero observation rows).",
                          {
                            n: formatCount(replicates.totalReplicates),
                            units,
                            retained: formatCount(funnel.retainedRows),
                            observations: formatCount(funnel.observations),
                          }
                        )
                      : t(
                          "These settings produce {{n}} {{units}} across {{sites}} sites, compiled from {{retained}} source rows ({{observations}} non-zero observation rows).",
                          {
                            n: formatCount(replicates.totalReplicates),
                            units,
                            sites: formatCount(siteCount),
                            retained: formatCount(funnel.retainedRows),
                            observations: formatCount(funnel.observations),
                          }
                        )
                    : siteCount === 1
                    ? t("These settings produce {{n}} {{units}} at 1 site.", {
                        n: formatCount(replicates.totalReplicates),
                        units,
                      })
                    : t(
                        "These settings produce {{n}} {{units}} across {{sites}} sites.",
                        {
                          n: formatCount(replicates.totalReplicates),
                          units,
                          sites: formatCount(siteCount),
                        }
                      )}
                </p>
              </div>

              {replicates.withinEventVaryingSurveyColumns.length === 0 ? (
                <p className="border-t border-gray-200 pt-2.5 text-sm text-gray-500">
                  {t(
                    "Every {{unitCap}} Details column has a single consistent value within each {{unit}}.",
                    { unitCap, unit }
                  )}
                </p>
              ) : (
                <SamplingUnitChecks
                  columns={replicates.withinEventVaryingSurveyColumns}
                  details={replicates.withinEventVaryingDetails}
                  unit={unit}
                  unitCap={unitCap}
                  units={units}
                  hasSpecies={hasSpecies}
                  columnHint={columnHint}
                  onInspectRows={onInspectVaryingColumn}
                />
              )}
            </div>
          )}
        </SettingsEffect>
      </ConfigSection>

      {hasSpecies && (
        <ConfigSection
          title={t("When a {{subject}} has no row for a {{unit}}", {
            subject: subjectNoun,
            unit,
          })}
          description={t(
            "This decides which {{units}} go into each {{subject}}'s average, so it affects every number map users see.",
            { units, subject: subjectNoun }
          )}
        >
          <div
            role="radiogroup"
            className="grid grid-cols-1 gap-3 sm:grid-cols-2"
          >
            <OptionCard
              title={t("It was not looked for")}
              badge={suggestedBadge("filtered_subjects_only")}
              description={t(
                "The file has a row for a {{subject}} on every {{unit}} where it was looked for, with a 0 when none were seen.",
                { unit, subject: subjectNoun }
              )}
              consequence={t(
                "Only {{units}} with a row for the {{subject}} count toward its average. If the file actually leaves zeros out, averages come out too high.",
                { units, subject: subjectNoun }
              )}
              selected={draft.zeroPopulationMode === "filtered_subjects_only"}
              onSelect={() =>
                onChange({ zeroPopulationMode: "filtered_subjects_only" })
              }
            />
            <OptionCard
              title={t("It was looked for and not seen")}
              badge={suggestedBadge("any_missing_subjects")}
              description={t(
                "The file only lists what was seen. Every {{subject}} in the file is taken to have been looked for on every {{unit}}.",
                { unit, subject: subjectNoun }
              )}
              consequence={t(
                "A missing row counts as 0. If some {{subjects}} were only recorded in certain regions, years, or programs, their averages come out too low everywhere else.",
                { subjects: subjectsNoun }
              )}
              selected={draft.zeroPopulationMode === "any_missing_subjects"}
              onSelect={() =>
                onChange({ zeroPopulationMode: "any_missing_subjects" })
              }
            />
          </div>

          <SettingsEffect status={previewStatus} hasResult={Boolean(preview)}>
            {coverage && (
              <>
                <p>
                  {t(
                    "The file has {{count}} {{subjects}}. {{positive}} rows record a value above zero, {{zeros}} record a zero, and {{blanks}} are blank.",
                    {
                      count: formatCount(coverage.distinctSubjects),
                      subjects: subjectsNoun,
                      positive: formatCount(coverage.positiveRowCount),
                      zeros: formatCount(coverage.explicitZeroRowCount),
                      blanks: formatCount(coverage.explicitNullRowCount),
                    }
                  )}
                </p>
                {shareQuantiles && (
                  <p>
                    {shareQuantiles.min >= 1
                      ? t(
                          "Every {{subject}} is treated as looked for on every {{unit}}.",
                          { unit, subject: subjectNoun }
                        )
                      : t(
                          "A typical {{subject}} is treated as looked for on {{median}} of {{units}}. Across {{subjects}} this ranges from {{min}} to {{max}}.",
                          {
                            subject: subjectNoun,
                            subjects: subjectsNoun,
                            median: formatShare(shareQuantiles.p50),
                            min: formatShare(shareQuantiles.min),
                            max: formatShare(shareQuantiles.max),
                            units,
                          }
                        )}
                  </p>
                )}
                {coverage.negativeRowCount > 0 && (
                  <p>
                    {t(
                      "{{rows}} rows record a value below zero. Check whether these are missing-value codes that belong on the Data cleaning tab.",
                      { rows: formatCount(coverage.negativeRowCount) }
                    )}
                  </p>
                )}
                {suggestedMode && (
                  <Callout
                    level="warning"
                    action={
                      <button
                        type="button"
                        onClick={() =>
                          onChange({ zeroPopulationMode: suggestedMode })
                        }
                        className={secondaryButtonClassName}
                      >
                        {t("Switch")}
                      </button>
                    }
                  >
                    {suggestedMode === "filtered_subjects_only"
                      ? t(
                          "Zeros appear to be written out in this file, so a missing row probably means the {{subject}} was not looked for. “It was not looked for” usually fits files like this.",
                          { subject: subjectNoun }
                        )
                      : t(
                          "This file has no rows that record a zero, so it probably lists only what was seen. “It was looked for and not seen” usually fits files like this."
                        )}
                  </Callout>
                )}
                {allSpeciesOnEveryUnit && (
                  <Callout level="warning">
                    {t(
                      "All {{count}} {{subjects}} have a row on every {{unit}}. If different regions, years, or programs used different lists, zeros may have been filled in for {{subjects}} that were never looked for there, which pulls their averages down.",
                      {
                        count: formatCount(coverage.distinctSubjects),
                        subjects: subjectsNoun,
                        unit,
                      }
                    )}
                  </Callout>
                )}
              </>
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
            groupedBySubject={Boolean(replicates.spotChecksGroupedBySubject)}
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
