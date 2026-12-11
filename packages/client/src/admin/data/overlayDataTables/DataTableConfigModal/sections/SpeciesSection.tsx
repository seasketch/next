import { useTranslation } from "react-i18next";
import {
  AuthoringCoverageSummary,
  SentinelEffect,
  SentinelRule,
  ZeroPopulationMode,
} from "@seasketch/data-tables";
import { DataTablesColumnStats } from "@seasketch/geostats-types";
import { PlusIcon } from "@radix-ui/react-icons";
import Badge from "../../../../../components/Badge";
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
  labelClassName,
  secondaryButtonClassName,
  selectClassName,
} from "../components/fieldStyles";
import useColumnHints from "../components/useColumnHints";
import { formatCount, formatShare, PreviewStatus } from "../previewInsights";
import NonSpeciesCodes from "./NonSpeciesCodes";
import TaxonomyLookup from "./TaxonomyLookup";

export default function SpeciesSection({
  draft,
  onChange,
  joinColumn,
  columnStats,
  preview,
  previewStatus,
  tableId,
  tableOfContentsItemId,
  taxonSourceRemote,
  onTaxonUpdated,
}: {
  draft: DataTableV2Draft;
  onChange: (patch: Partial<DataTableV2Draft>) => void;
  joinColumn: string;
  columnStats?: DataTablesColumnStats;
  preview: AuthoringCoverageSummary | null;
  previewStatus: PreviewStatus;
  tableId: number;
  tableOfContentsItemId: number;
  taxonSourceRemote?: string | null;
  onTaxonUpdated?: () => void;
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

  const dateColumns = temporalSourceFilterColumns(draft.temporal);
  const allColumns = (columnStats?.columns ?? [])
    .map((c) => c.attribute)
    .filter((c) => !isInternalWhenColumn(c) && c !== joinColumn);
  const unassigned = (c: string) =>
    !draft.visualizationColumns.includes(c) &&
    !draft.additionalReplicateIdentifiers.includes(c) &&
    !dateColumns.includes(c);
  const speciesCandidates = allColumns.filter(
    (c) => unassigned(c) || c === draft.subjectColumn
  );
  const detailCandidates = allColumns.filter(
    (c) =>
      c !== draft.subjectColumn &&
      (unassigned(c) || draft.observationDetailColumns.includes(c))
  );

  const toggleDetail = (column: string) => {
    const selected = draft.observationDetailColumns.includes(column);
    onChange({
      observationDetailColumns: selected
        ? draft.observationDetailColumns.filter((c) => c !== column)
        : [...draft.observationDetailColumns, column],
    });
  };

  const addCodeRule = (
    column?: string,
    values?: string[],
    effect: SentinelEffect = "zero"
  ) => {
    const next: SentinelRule = {
      // eslint-disable-next-line i18next/no-literal-string
      id: `sentinel-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      label: "",
      column: column || draft.subjectColumn || allColumns[0] || "",
      values: values ?? [],
      effect,
    };
    onChange({ sentinelRules: [...draft.sentinelRules, next] });
  };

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

  const suggestedBadge = (mode: ZeroPopulationMode) =>
    suggestedMode === mode ? (
      <Badge variant="warning">{t("Fits this file better")}</Badge>
    ) : undefined;

  return (
    <div className="divide-y divide-gray-200">
      <ConfigSection
        title={t("What was counted")}
        description={t(
          "The column that says what each row counted or measured. It is usually a species code or name, but it can be any category, such as substrate type or debris class. This tab calls them species."
        )}
      >
        <div className="max-w-sm space-y-1">
          <label htmlFor="species-column" className={labelClassName}>
            {t("Species or category column")}
          </label>
          <select
            id="species-column"
            value={draft.subjectColumn || ""}
            onChange={(e) => {
              const next = e.target.value || null;
              onChange({
                subjectColumn: next,
                observationDetailColumns: next
                  ? draft.observationDetailColumns.filter((c) => c !== next)
                  : [],
              });
            }}
            className={`${selectClassName} ${
              draft.subjectColumn ? "font-mono" : ""
            }`}
          >
            <option value="">{t("None")}</option>
            {speciesCandidates.map((column) => (
              <option key={column} value={column}>
                {column}
              </option>
            ))}
          </select>
        </div>
        {!draft.subjectColumn && (
          <p className={helpTextClassName}>
            {t(
              "With no species column, each row is taken as a measurement of its whole {{unit}}, and map users cannot choose what to display by species.",
              { unit }
            )}
          </p>
        )}
      </ConfigSection>

      {draft.subjectColumn && (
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

      {draft.subjectColumn && (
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

      {draft.subjectColumn && (
        <ConfigSection
          title={t("Codes that are not species")}
          description={t(
            "Some files use a placeholder, such as NO_ORG or NONE, to record that a {{unit}} was surveyed and nothing was seen, or that a survey was not completed. List those codes so they are not treated as species.",
            { unit }
          )}
          action={
            <button
              type="button"
              onClick={() => addCodeRule()}
              className={secondaryButtonClassName}
            >
              <PlusIcon className="h-4 w-4" />
              <span>{t("Add codes")}</span>
            </button>
          }
        >
          <NonSpeciesCodes
            rules={draft.sentinelRules}
            onChange={(sentinelRules) => onChange({ sentinelRules })}
            columns={allColumns}
            unit={unit}
            preview={preview}
            onAddRule={addCodeRule}
          />
          {preview && preview.funnel.allNullExcludedEvents > 0 && (
            <p className={helpTextClassName}>
              {t(
                "{{n}} {{units}} are also left out because every row in them is blank.",
                {
                  n: formatCount(preview.funnel.allNullExcludedEvents),
                  units,
                }
              )}
            </p>
          )}
        </ConfigSection>
      )}

      {draft.subjectColumn && (
        <ConfigSection
          title={t("Species names and groups")}
          description={t(
            "Upload a lookup table (CSV) that gives each code its scientific name, common name, and group. Map users can then search by name or pick a whole group. {{unitsCap}} and counts are not affected.",
            { unitsCap }
          )}
        >
          <TaxonomyLookup
            tableId={tableId}
            tableOfContentsItemId={tableOfContentsItemId}
            taxonSourceRemote={taxonSourceRemote}
            draft={draft}
            onChange={onChange}
            onTaxonUpdated={onTaxonUpdated}
            preview={preview}
          />
        </ConfigSection>
      )}
    </div>
  );
}
