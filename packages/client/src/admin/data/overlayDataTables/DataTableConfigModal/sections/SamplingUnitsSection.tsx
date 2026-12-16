import { Trans, useTranslation } from "react-i18next";
import {
  AuthoringCoverageSummary,
  ZeroPopulationMode,
} from "@seasketch/data-tables";
import Badge from "../../../../../components/Badge";
import { DataTablesColumnStats } from "@seasketch/geostats-types";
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
import ColumnToggle from "../components/ColumnToggle";
import ConfigSection from "../components/ConfigSection";
import OptionCard from "../components/OptionCard";
import SettingsEffect from "../components/SettingsEffect";
import {
  emptyStateClassName,
  helpTextClassName,
  inputClassName,
  labelClassName,
  secondaryButtonClassName,
} from "../components/fieldStyles";
import useColumnHints from "../components/useColumnHints";
import { formatCount, formatShare, PreviewStatus } from "../previewInsights";
import SamplingUnitChecks from "./SamplingUnitChecks";
import SamplingUnitExamples from "./SamplingUnitExamples";

export default function SamplingUnitsSection({
  draft,
  onChange,
  joinColumn,
  columnStats,
  preview,
  previewStatus,
  onAddUnitIdentifier,
  onAddObservationDetailColumn,
}: {
  draft: DataTableV2Draft;
  onChange: (patch: Partial<DataTableV2Draft>) => void;
  joinColumn: string;
  columnStats?: DataTablesColumnStats;
  preview: AuthoringCoverageSummary | null;
  previewStatus: PreviewStatus;
  onAddUnitIdentifier: (column: string) => void;
  onAddObservationDetailColumn: (column: string) => void;
}) {
  const { t } = useTranslation("admin:data");
  const columnHint = useColumnHints(columnStats);

  const unit = shortSingularUnitLabel(
    draft.replicateLabel,
    draft.replicateLabelCustom
  );
  const units = shortPluralUnitLabel(
    draft.replicateLabel,
    draft.replicateLabelCustom
  );
  const unitsCap = capitalizeUnit(units);

  const unitNamePresets: Array<{ id: string; label: string }> = [
    { id: "replicate", label: t("Survey") },
    { id: "transect", label: t("Transect") },
    { id: "quadrat", label: t("Quadrat") },
    { id: "station", label: t("Station") },
    { id: "camera", label: t("Camera") },
    { id: "sample", label: t("Sample") },
    { id: "custom", label: t("Something else") },
  ];

  // Site and observation date are always part of what identifies a unit, and a
  // column cannot be both an identifier and a measurement, species, or
  // observation detail.
  const dateColumns = temporalSourceFilterColumns(draft.temporal);
  const identifierCandidates = (columnStats?.columns ?? [])
    .map((c) => c.attribute)
    .filter(
      (c) =>
        c !== joinColumn &&
        c !== draft.subjectColumn &&
        !isInternalWhenColumn(c) &&
        (!dateColumns.includes(c) ||
          draft.additionalReplicateIdentifiers.includes(c)) &&
        !draft.visualizationColumns.includes(c) &&
        !draft.observationDetailColumns.includes(c)
    );

  const detailCandidates = (columnStats?.columns ?? [])
    .map((c) => c.attribute)
    .filter(
      (c) =>
        c !== joinColumn &&
        c !== draft.subjectColumn &&
        !isInternalWhenColumn(c) &&
        (draft.observationDetailColumns.includes(c) ||
          (!dateColumns.includes(c) &&
            !draft.visualizationColumns.includes(c) &&
            !draft.additionalReplicateIdentifiers.includes(c)))
    );

  const toggleDetail = (column: string) => {
    if (draft.observationDetailColumns.includes(column)) {
      onChange({
        observationDetailColumns: draft.observationDetailColumns.filter(
          (c) => c !== column
        ),
      });
      return;
    }
    onAddObservationDetailColumn(column);
  };

  const toggleIdentifier = (column: string) => {
    const selected = draft.additionalReplicateIdentifiers.includes(column);
    onChange({
      additionalReplicateIdentifiers: selected
        ? draft.additionalReplicateIdentifiers.filter((c) => c !== column)
        : [...draft.additionalReplicateIdentifiers, column],
    });
  };

  const hasDates = dateColumns.length > 0;
  const hasSpecies = Boolean(draft.subjectColumn);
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
  const siteCount = preview?.siteMatrix.sites.length ?? 0;
  const rowsPerUnit = replicates?.observationsPerReplicateQuantiles;

  const suggestedBadge = (mode: ZeroPopulationMode) =>
    suggestedMode === mode ? (
      <Badge variant="warning">{t("Fits this file better")}</Badge>
    ) : undefined;

  return (
    <div className="divide-y divide-gray-200">
      <ConfigSection
        title={t("What one sampling unit is called")}
        description={t(
          "The smallest unit of survey effort in this file, such as one transect, quadrat, or camera drop. Map users see this name in legends, for example “mean count per transect”."
        )}
      >
        <div className="flex flex-wrap gap-2">
          {unitNamePresets.map((preset) => (
            <ColumnToggle
              key={preset.id}
              monospace={false}
              label={preset.label}
              selected={draft.replicateLabel === preset.id}
              onClick={() => onChange({ replicateLabel: preset.id })}
            />
          ))}
        </div>
        {draft.replicateLabel === "custom" && (
          <div className="max-w-sm space-y-1">
            <label htmlFor="sampling-unit-name" className={labelClassName}>
              {t("Name for one sampling unit")}
            </label>
            <input
              id="sampling-unit-name"
              type="text"
              maxLength={40}
              value={draft.replicateLabelCustom}
              onChange={(e) =>
                onChange({ replicateLabelCustom: e.target.value })
              }
              placeholder={t("haul")}
              className={inputClassName}
            />
            <p className={helpTextClassName}>
              {t("Singular and lowercase, such as haul, tow, dive, or plot.")}
            </p>
          </div>
        )}
      </ConfigSection>

      <ConfigSection
        title={t("Columns that identify one {{unit}}", { unit })}
        description={
          hasDates ? (
            <Trans ns="admin:data">
              Rows with the same site (
              <span className="font-mono text-gray-700">{{ joinColumn }}</span>)
              and observation date belong to the same {{ unit }} unless a column
              selected here tells them apart. Select the columns that
              distinguish one {{ unit }} from another on the same visit, such
              as transect number, depth zone, or diver.
            </Trans>
          ) : (
            <Trans ns="admin:data">
              Rows with the same site (
              <span className="font-mono text-gray-700">{{ joinColumn }}</span>)
              belong to the same {{ unit }} unless a column selected here
              tells them apart. This table has no observation dates, so also
              select any column that separates one visit from another.
            </Trans>
          )
        }
      >
        {identifierCandidates.length === 0 ? (
          <div className={emptyStateClassName}>
            {t("No other columns are available to identify a {{unit}}.", {
              unit,
            })}
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {identifierCandidates.map((column) => (
              <ColumnToggle
                key={column}
                label={column}
                hint={columnHint(column)}
                selected={draft.additionalReplicateIdentifiers.includes(column)}
                onClick={() => toggleIdentifier(column)}
              />
            ))}
          </div>
        )}

        <SettingsEffect status={previewStatus} hasResult={Boolean(preview)}>
          {replicates && (
            <>
              <p>
                {siteCount === 1
                  ? t("The file contains {{n}} {{units}} at 1 site.", {
                      n: formatCount(replicates.totalReplicates),
                      units,
                    })
                  : t(
                      "The file contains {{n}} {{units}} at {{sites}} sites.",
                      {
                        n: formatCount(replicates.totalReplicates),
                        units,
                        sites: formatCount(siteCount),
                      }
                    )}{" "}
                {rowsPerUnit &&
                  replicates.totalReplicates > 0 &&
                  t(
                    "Half of them have {{median}} or fewer rows with a value above zero, and the largest has {{max}}.",
                    {
                      median: formatCount(rowsPerUnit.p50),
                      max: formatCount(rowsPerUnit.max),
                    }
                  )}
              </p>
              {replicates.withinEventVaryingSurveyColumns.length === 0 ? (
                <p className="text-gray-500">
                  {t(
                    "No column that describes the survey changes value within a {{unit}}, so these columns identify each {{unit}} cleanly.",
                    { unit }
                  )}
                </p>
              ) : (
                <SamplingUnitChecks
                  columns={replicates.withinEventVaryingSurveyColumns}
                  unit={unit}
                  units={units}
                  columnHint={columnHint}
                  onIdentifiesUnit={onAddUnitIdentifier}
                  onDescribesObservation={
                    hasSpecies ? onAddObservationDetailColumn : undefined
                  }
                />
              )}
            </>
          )}
        </SettingsEffect>
      </ConfigSection>

      {hasSpecies && (
        <ConfigSection
          title={t("Columns that describe individual observations")}
          description={t(
            "Columns about a single animal or record rather than the whole {{unit}}, such as length, sex, size class, or disease status.",
            { unit }
          )}
        >
          {detailCandidates.length === 0 ? (
            <div className={emptyStateClassName}>
              {t("No other columns are available.")}
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {detailCandidates.map((column) => (
                <ColumnToggle
                  key={column}
                  label={column}
                  hint={columnHint(column)}
                  selected={draft.observationDetailColumns.includes(column)}
                  onClick={() => toggleDetail(column)}
                />
              ))}
            </div>
          )}
          <p className={`${helpTextClassName} max-w-3xl`}>
            {t(
              "This changes what filtering does. When a map user filters on a column selected here, {{units}} with no matching rows still count as 0. Filtering on any other column removes the {{units}} that do not match, so they no longer count toward the average.",
              { units }
            )}
          </p>
        </ConfigSection>
      )}

      {hasSpecies && (
        <ConfigSection
          title={t("When a species has no row for a {{unit}}", { unit })}
          description={t(
            "This decides which {{units}} go into each species’ average, so it affects every number map users see.",
            { units }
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
                "The file has a row for a species on every {{unit}} where it was looked for, with a 0 when none were seen.",
                { unit }
              )}
              consequence={t(
                "Only {{units}} with a row for the species count toward its average. If the file actually leaves zeros out, averages come out too high.",
                { units }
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
                "The file only lists what was seen. Every species in the file is taken to have been looked for on every {{unit}}.",
                { unit }
              )}
              consequence={t(
                "A missing row counts as 0. If some species were only recorded in certain regions, years, or programs, their averages come out too low everywhere else.",
                { unit }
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
                    "The file has {{species}} species. {{positive}} rows record a value above zero, {{zeros}} record a zero, and {{blanks}} are blank.",
                    {
                      species: formatCount(coverage.distinctSubjects),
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
                          "Every species is treated as looked for on every {{unit}}.",
                          { unit }
                        )
                      : t(
                          "A typical species is treated as looked for on {{median}} of {{units}}. Across species this ranges from {{min}} to {{max}}.",
                          {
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
                          "Zeros appear to be written out in this file, so a missing row probably means the species was not looked for. “It was not looked for” usually fits files like this."
                        )
                      : t(
                          "This file has no rows that record a zero, so it probably lists only what was seen. “It was looked for and not seen” usually fits files like this."
                        )}
                  </Callout>
                )}
                {allSpeciesOnEveryUnit && (
                  <Callout level="warning">
                    {t(
                      "All {{species}} species have a row on every {{unit}}. If different regions, years, or programs used different species lists, zeros may have been filled in for species that were never looked for there, which pulls their averages down.",
                      {
                        species: formatCount(coverage.distinctSubjects),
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
            ? t("When a {{unit}} has several rows for the same species", {
                unit,
              })
            : t("When a {{unit}} has several rows", { unit })
        }
        description={t(
          "Choose how those rows become one number for the {{unit}}. That number is what gets averaged across {{units}} at each site.",
          { unit, units }
        )}
      >
        <div
          role="radiogroup"
          className="grid grid-cols-1 gap-3 sm:grid-cols-2"
        >
          <OptionCard
            title={t("Add the rows together")}
            description={t(
              "For counts, biomass, or cover recorded in parts, such as fish tallied separately by size class or sex."
            )}
            consequence={
              hasSpecies
                ? t(
                    "A {{unit}} where a species was looked for and not seen counts as 0 for that species, which lowers its site average.",
                    { unit }
                  )
                : t(
                    "A {{unit}} recorded with a zero counts as 0, which lowers the site average.",
                    { unit }
                  )
            }
            selected={draft.withinReplicateOp === "sum"}
            onSelect={() => onChange({ withinReplicateOp: "sum" })}
          />
          <OptionCard
            title={t("Average the rows")}
            description={t(
              "For measurements of individuals, such as fish length, shell size, or a concentration measured in sub-samples."
            )}
            consequence={
              hasSpecies
                ? t(
                    "{{unitsCap}} where a species was not seen are left out of its site average instead of counting as 0.",
                    { unitsCap }
                  )
                : t(
                    "{{unitsCap}} without a measurement are left out of the site average instead of counting as 0.",
                    { unitsCap }
                  )
            }
            selected={draft.withinReplicateOp === "mean"}
            onSelect={() => onChange({ withinReplicateOp: "mean" })}
          />
        </div>

        {replicates && replicates.spotChecks.length > 0 && (
          <div className="space-y-2">
            <p className={helpTextClassName}>
              <Trans ns="admin:data">
                The {{ units }} with the most rows in this file, with every
                row of{" "}
                <span className="font-mono text-gray-700">
                  {{ valueColumn: replicates.spotChecks[0].valueColumn }}
                </span>{" "}
                combined each way. If these have far more rows than one{" "}
                {{ unit }} should, a column that identifies {{ units }} is
                probably missing above.
              </Trans>
            </p>
            <SamplingUnitExamples
              examples={replicates.spotChecks}
              unit={unit}
              selectedOp={draft.withinReplicateOp}
            />
          </div>
        )}
      </ConfigSection>
    </div>
  );
}
