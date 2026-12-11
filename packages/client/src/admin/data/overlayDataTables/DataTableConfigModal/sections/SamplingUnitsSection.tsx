import { useTranslation } from "react-i18next";
import { DataTablesColumnStats } from "@seasketch/geostats-types";
import { isInternalWhenColumn } from "../../../../../dataLayers/dataTableQueryApi";
import {
  capitalizeUnit,
  DataTableV2Draft,
  pluralUnitLabel,
  singularUnitLabel,
} from "../draftState";

const REPLICATE_LABEL_PRESETS = [
  { id: "replicate", label: "Survey / Replicate" },
  { id: "transect", label: "Transect" },
  { id: "quadrat", label: "Quadrat" },
  { id: "station", label: "Station" },
  { id: "camera", label: "Camera" },
  { id: "sample", label: "Sample" },
  { id: "custom", label: "Custom…" },
];

export default function SamplingUnitsSection({
  draft,
  onChange,
  joinColumn,
  columnStats,
}: {
  draft: DataTableV2Draft;
  onChange: (patch: Partial<DataTableV2Draft>) => void;
  joinColumn: string;
  columnStats?: DataTablesColumnStats;
}) {
  const { t } = useTranslation("admin:data");

  const unitSingular = singularUnitLabel(
    draft.replicateLabel,
    draft.replicateLabelCustom
  );
  const unitPlural = pluralUnitLabel(
    draft.replicateLabel,
    draft.replicateLabelCustom
  );

  const candidateColumns = (columnStats?.columns ?? [])
    .map((c) => c.attribute)
    .filter(
      (c) =>
        c !== joinColumn &&
        c !== draft.subjectColumn &&
        !isInternalWhenColumn(c) &&
        !draft.visualizationColumns.includes(c) &&
        !draft.observationDetailColumns.includes(c)
    );

  const toggleRepId = (col: string) => {
    const exists = draft.additionalReplicateIdentifiers.includes(col);
    const next = exists
      ? draft.additionalReplicateIdentifiers.filter((c) => c !== col)
      : [...draft.additionalReplicateIdentifiers, col];
    onChange({ additionalReplicateIdentifiers: next });
  };

  return (
    <div className="space-y-5">
      {/* Sampling unit label */}
      <div className="space-y-2">
        <div>
          <div className="text-xs font-semibold text-gray-800">
            {t("What is a single sampling unit in this dataset?")}
          </div>
          <p className="text-xs text-gray-500">
            {t(
              "Used across map legends, tooltips, and diagnostics (for example, 'mean of count per transect')."
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {REPLICATE_LABEL_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => onChange({ replicateLabel: preset.id })}
              className={`rounded-md border px-2.5 py-1 text-xs transition-colors ${
                draft.replicateLabel === preset.id
                  ? "border-primary-500 bg-primary-50 text-primary-900 font-medium"
                  : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
              }`}
            >
              {t(preset.label)}
            </button>
          ))}
        </div>
        {draft.replicateLabel === "custom" && (
          <input
            type="text"
            maxLength={40}
            value={draft.replicateLabelCustom}
            onChange={(e) =>
              onChange({ replicateLabelCustom: e.target.value })
            }
            placeholder={t("e.g. haul, tow, dive, plot")}
            className="w-60 rounded-md border-gray-300 text-xs py-1.5 px-2.5"
          />
        )}
      </div>

      {/* Additional sampling unit identifiers */}
      <div className="space-y-2 pt-3 border-t border-gray-200">
        <div>
          <div className="text-xs font-semibold text-gray-800">
            {t("Additional columns identifying each {{unit}}", {
              unit: unitSingular,
            })}
          </div>
          <p className="text-xs text-gray-500">
            {t(
              "Each {{unit}} is already grouped by site ({{joinColumn}}) and survey date. Select any extra columns needed to distinguish separate {{units}} conducted at the same site on the same day (for example transect number, zone, or haul).",
              { unit: unitSingular, units: unitPlural, joinColumn }
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {candidateColumns.map((col) => {
            const active = draft.additionalReplicateIdentifiers.includes(col);
            return (
              <button
                key={col}
                type="button"
                onClick={() => toggleRepId(col)}
                className={`rounded-md border px-2 py-1 text-xs font-mono transition-colors ${
                  active
                    ? "border-primary-500 bg-primary-50 text-primary-900 font-medium"
                    : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
                }`}
              >
                {col}
              </button>
            );
          })}
          {candidateColumns.length === 0 && (
            <span className="text-xs text-gray-400">
              {t("No additional identifier columns available.")}
            </span>
          )}
        </div>
      </div>

      {/* Combining multiple rows within a [unit] */}
      <div className="space-y-2 pt-3 border-t border-gray-200">
        <div>
          <div className="text-xs font-semibold text-gray-800">
            {t("Combining multiple rows within a {{unit}}", {
              unit: unitSingular,
            })}
          </div>
          <p className="text-xs text-gray-500">
            {t(
              "When more than one row matches inside a single {{unit}}, choose how those rows are combined before averaging across {{units}} at each site.",
              { unit: unitSingular, units: unitPlural }
            )}
          </p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => onChange({ withinReplicateOp: "sum" })}
            className={`rounded-lg border p-3 text-left transition-colors ${
              draft.withinReplicateOp === "sum"
                ? "border-primary-500 bg-primary-50/70 ring-1 ring-primary-500"
                : "border-gray-200 bg-white hover:bg-gray-50"
            }`}
          >
            <div className="text-xs font-semibold text-gray-900">
              {t("Add values together")}
            </div>
            <p className="mt-1 text-[11px] text-gray-600 leading-relaxed">
              {t(
                "Use for counts, biomass, or percent cover split across rows (for example, fish recorded separately by size class or sex within a {{unit}}). Surveyed {{units}} with no sightings count as 0.",
                { unit: unitSingular, units: unitPlural }
              )}
            </p>
          </button>

          <button
            type="button"
            onClick={() => onChange({ withinReplicateOp: "mean" })}
            className={`rounded-lg border p-3 text-left transition-colors ${
              draft.withinReplicateOp === "mean"
                ? "border-primary-500 bg-primary-50/70 ring-1 ring-primary-500"
                : "border-gray-200 bg-white hover:bg-gray-50"
            }`}
          >
            <div className="text-xs font-semibold text-gray-900">
              {t("Average values")}
            </div>
            <p className="mt-1 text-[11px] text-gray-600 leading-relaxed">
              {t(
                "Use for individual measurements such as fish lengths, shell sizes, or sub-sample concentrations. {{unitsCap}} with zero sightings are excluded from the average rather than averaged as 0.",
                { unitsCap: capitalizeUnit(unitPlural) }
              )}
            </p>
          </button>
        </div>
      </div>
    </div>
  );
}
