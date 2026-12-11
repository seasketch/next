import { Trans, useTranslation } from "react-i18next";
import { AuthoringCoverageSummary } from "@seasketch/data-tables";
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
import ColumnToggle from "../components/ColumnToggle";
import ConfigSection from "../components/ConfigSection";
import OptionCard from "../components/OptionCard";
import SettingsEffect from "../components/SettingsEffect";
import {
  emptyStateClassName,
  helpTextClassName,
  inputClassName,
  labelClassName,
} from "../components/fieldStyles";
import useColumnHints from "../components/useColumnHints";
import { formatCount, PreviewStatus } from "../previewInsights";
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

  // Site and survey date are always part of what identifies a unit, and a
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
  const replicates = preview?.replicates;
  const siteCount = preview?.siteMatrix.sites.length ?? 0;
  const rowsPerUnit = replicates?.observationsPerReplicateQuantiles;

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
              and survey date belong to the same {{ unit }} unless a column
              selected here tells them apart. Select the columns that
              distinguish one {{ unit }} from another on the same visit, such
              as transect number, depth zone, or diver.
            </Trans>
          ) : (
            <Trans ns="admin:data">
              Rows with the same site (
              <span className="font-mono text-gray-700">{{ joinColumn }}</span>)
              belong to the same {{ unit }} unless a column selected here
              tells them apart. This table has no survey dates, so also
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
