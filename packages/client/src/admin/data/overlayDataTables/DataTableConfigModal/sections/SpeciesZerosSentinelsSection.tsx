import { useTranslation } from "react-i18next";
import {
  AuthoringCoverageSummary,
  SentinelEffect,
  SentinelRule,
} from "@seasketch/data-tables";
import { DataTablesColumnStats } from "@seasketch/geostats-types";
import {
  ExclamationIcon,
  PlusIcon,
  TrashIcon,
} from "@heroicons/react/outline";
import { isInternalWhenColumn } from "../../../../../dataLayers/dataTableQueryApi";
import { DataTableV2Draft, singularUnitLabel } from "../draftState";

export default function SpeciesZerosSentinelsSection({
  draft,
  onChange,
  joinColumn,
  columnStats,
  preview,
}: {
  draft: DataTableV2Draft;
  onChange: (patch: Partial<DataTableV2Draft>) => void;
  joinColumn: string;
  columnStats?: DataTablesColumnStats;
  preview: AuthoringCoverageSummary | null;
}) {
  const { t } = useTranslation("admin:data");

  const unitSingular = singularUnitLabel(
    draft.replicateLabel,
    draft.replicateLabelCustom
  );

  const allColumns = (columnStats?.columns ?? [])
    .map((c) => c.attribute)
    .filter((c) => !isInternalWhenColumn(c) && c !== joinColumn);
  const subjectCandidates = allColumns.filter(
    (c) =>
      !draft.visualizationColumns.includes(c) &&
      !draft.additionalReplicateIdentifiers.includes(c)
  );
  const detailCandidates = allColumns.filter(
    (c) =>
      c !== draft.subjectColumn &&
      !draft.visualizationColumns.includes(c) &&
      !draft.additionalReplicateIdentifiers.includes(c)
  );

  const toggleDetail = (col: string) => {
    const exists = draft.observationDetailColumns.includes(col);
    const next = exists
      ? draft.observationDetailColumns.filter((c) => c !== col)
      : [...draft.observationDetailColumns, col];
    onChange({ observationDetailColumns: next });
  };

  const addSentinelRule = (
    column?: string,
    values?: string[],
    effect: SentinelEffect = "zero"
  ) => {
    const col = column || draft.subjectColumn || allColumns[0] || "";
    const next: SentinelRule = {
      // eslint-disable-next-line i18next/no-literal-string
      id: `sentinel-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      label: "",
      column: col,
      values: values ?? [],
      effect,
    };
    onChange({ sentinelRules: [...draft.sentinelRules, next] });
  };

  const updateSentinel = (idx: number, nextRule: SentinelRule) => {
    const copy = [...draft.sentinelRules];
    copy[idx] = nextRule;
    onChange({ sentinelRules: copy });
  };

  const removeSentinel = (idx: number) => {
    onChange({
      sentinelRules: draft.sentinelRules.filter((_, i) => i !== idx),
    });
  };

  const hitsByRuleId = new Map(
    (preview?.sentinels.applied ?? []).map((hit) => [hit.ruleId, hit])
  );
  const candidates = preview?.sentinels.candidates ?? [];
  const suggestedMode = preview?.coverage.modeMismatchSuggested ?? null;

  return (
    <div className="space-y-6">
      {/* Species / Subject column */}
      <div className="space-y-2">
        <div>
          <label className="block text-xs font-semibold text-gray-800">
            {t("Species or subject column (optional)")}
          </label>
          <p className="text-xs text-gray-500">
            {t(
              "Choose the column identifying what was counted or measured (for example species code, taxon name, or analyte). Leave blank for summary tables that have one row per survey."
            )}
          </p>
        </div>
        <select
          value={draft.subjectColumn || ""}
          onChange={(e) => {
            const nextSubject = e.target.value || null;
            onChange({
              subjectColumn: nextSubject,
              observationDetailColumns: nextSubject
                ? draft.observationDetailColumns.filter(
                    (c) => c !== nextSubject
                  )
                : [],
            });
          }}
          className="w-full sm:w-72 rounded-md border-gray-300 text-xs"
        >
          <option value="">{t("None (summary table)")}</option>
          {subjectCandidates.map((col) => (
            <option key={col} value={col}>
              {col}
            </option>
          ))}
        </select>
      </div>

      {/* Per-observation detail columns */}
      {draft.subjectColumn && (
        <div className="space-y-2 pt-3 border-t border-gray-200">
          <div>
            <div className="text-xs font-semibold text-gray-800">
              {t("Per-observation detail columns")}
            </div>
            <p className="text-xs text-gray-500">
              {t(
                "Columns describing individual sightings within a {{unit}} (such as fish length, sex, size bin, or disease status). Filtering on these keeps empty-survey zeros intact.",
                { unit: unitSingular }
              )}
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {detailCandidates.map((col) => {
              const active = draft.observationDetailColumns.includes(col);
              return (
                <button
                  key={col}
                  type="button"
                  onClick={() => toggleDetail(col)}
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
          </div>
        </div>
      )}

      {/* How missing species are treated */}
      {draft.subjectColumn && (
        <div className="space-y-2.5 pt-3 border-t border-gray-200">
          <div>
            <div className="text-xs font-semibold text-gray-800">
              {t("How missing species are treated")}
            </div>
            <p className="text-xs text-gray-500">
              {t(
                "Tell SeaSketch whether this file already lists 0 rows for species that were looked for, or only lists species that were actually seen."
              )}
            </p>
          </div>

          {suggestedMode && suggestedMode !== draft.zeroPopulationMode && (
            <div className="flex items-start justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
              <div className="flex items-start gap-2">
                <ExclamationIcon className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
                <span>
                  {suggestedMode === "filtered_subjects_only"
                    ? t(
                        "This file already contains many explicit zero rows ({{zeros}}). 'Explicit zeros in file' usually matches this data better so omitted species are not mistakenly counted as 0.",
                        {
                          zeros: (
                            preview?.coverage.explicitZeroRowCount ?? 0
                          ).toLocaleString(),
                        }
                      )
                    : t(
                        "This file has very few explicit zero rows. 'Absence means zero' usually matches sparse sighting tables where surveyors only record species they see."
                      )}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onChange({ zeroPopulationMode: suggestedMode })}
                className="shrink-0 rounded border border-amber-300 bg-white px-2 py-0.5 text-[11px] font-medium text-amber-900 hover:bg-amber-100"
              >
                {t("Switch")}
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() =>
                onChange({ zeroPopulationMode: "filtered_subjects_only" })
              }
              className={`rounded-lg border p-3 text-left transition-colors ${
                draft.zeroPopulationMode === "filtered_subjects_only"
                  ? "border-primary-500 bg-primary-50/70 ring-1 ring-primary-500"
                  : "border-gray-200 bg-white hover:bg-gray-50"
              }`}
            >
              <div className="text-xs font-semibold text-gray-900">
                {t("Explicit zeros in file")}
              </div>
              <p className="mt-1 text-[11px] text-gray-600 leading-relaxed">
                {t(
                  "A species is only counted as 0 on a {{unit}} if it appears in the table for that {{unit}} (for example, as a 0 row). If a species is omitted or left blank on a {{unit}}, it is treated as not looked for (excluded from the average).",
                  { unit: unitSingular }
                )}
              </p>
            </button>

            <button
              type="button"
              onClick={() =>
                onChange({ zeroPopulationMode: "any_missing_subjects" })
              }
              className={`rounded-lg border p-3 text-left transition-colors ${
                draft.zeroPopulationMode === "any_missing_subjects"
                  ? "border-primary-500 bg-primary-50/70 ring-1 ring-primary-500"
                  : "border-gray-200 bg-white hover:bg-gray-50"
              }`}
            >
              <div className="text-xs font-semibold text-gray-900">
                {t("Absence means zero")}
              </div>
              <p className="mt-1 text-[11px] text-gray-600 leading-relaxed">
                {t(
                  "Every species in the table is assumed to have been looked for on every {{unit}}. If a species isn't listed on a {{unit}}, it counts as 0.",
                  { unit: unitSingular }
                )}
              </p>
            </button>
          </div>
        </div>
      )}

      {/* Empty & invalid survey codes */}
      <div className="space-y-3 pt-3 border-t border-gray-200">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-gray-800">
              {t("Empty & invalid survey codes")}
            </div>
            <p className="text-xs text-gray-500">
              {t(
                "Identify placeholder codes such as NO_ORG, NOSP, or Not recorded that mark either a completed survey where nothing was seen (counts as 0) or an aborted/invalid survey (excluded from effort)."
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={() => addSentinelRule()}
            className="inline-flex items-center gap-1 rounded-md border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 shrink-0"
          >
            <PlusIcon className="h-3.5 w-3.5" />
            <span>{t("Add code rule")}</span>
          </button>
        </div>

        {/* Auto-flagged candidates from preview */}
        {candidates.length > 0 && (
          <div className="rounded-md border border-amber-200 bg-amber-50/70 p-2.5 space-y-2 text-xs">
            <div className="font-medium text-amber-950">
              {t("Possible empty or invalid survey codes found in your data")}
            </div>
            <div className="space-y-1.5">
              {candidates.slice(0, 8).map((cand) => (
                <div
                  key={`${cand.column}:${cand.value}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-amber-200 bg-white px-2.5 py-1.5"
                >
                  <div className="min-w-0">
                    <span className="font-mono font-semibold text-gray-900">
                      {cand.value}
                    </span>
                    <span className="ml-1.5 text-gray-500">
                      {t("({{col}} · {{rows}} rows)", {
                        col: cand.column,
                        rows: cand.rowCount.toLocaleString(),
                      })}
                    </span>
                    {cand.sampleNotes.length > 0 && (
                      <div className="text-[11px] text-gray-500 truncate mt-0.5">
                        {t("Notes:")} {cand.sampleNotes.slice(0, 2).join(" · ")}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        addSentinelRule(cand.column, [cand.value], "zero")
                      }
                      className="rounded border border-blue-200 bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-800 hover:bg-blue-100"
                    >
                      {t("Empty survey (counts as 0)")}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        addSentinelRule(cand.column, [cand.value], "null")
                      }
                      className="rounded border border-gray-200 bg-white px-2 py-0.5 text-[11px] font-medium text-gray-700 hover:bg-gray-100"
                    >
                      {t("Invalid / exclude")}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Configured sentinel rules */}
        {draft.sentinelRules.length === 0 ? (
          <div className="rounded-md border border-dashed border-gray-300 px-3 py-4 text-center text-xs text-gray-400">
            {t("No empty or invalid survey codes configured.")}
          </div>
        ) : (
          <div className="space-y-2">
            {draft.sentinelRules.map((rule, idx) => {
              const hit = hitsByRuleId.get(rule.id);
              return (
                <div
                  key={rule.id}
                  className="rounded-md border border-gray-200 bg-gray-50/70 p-2.5 space-y-2 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={rule.column}
                      onChange={(e) =>
                        updateSentinel(idx, { ...rule, column: e.target.value })
                      }
                      className="rounded border-gray-300 bg-white py-1 px-1.5 text-xs font-mono"
                    >
                      {allColumns.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={rule.values.join(", ")}
                      onChange={(e) =>
                        updateSentinel(idx, {
                          ...rule,
                          values: e.target.value
                            .split(",")
                            .map((s) => s.trim())
                            .filter(Boolean),
                        })
                      }
                      placeholder={t("Codes (e.g. NO_ORG, NOSP)")}
                      className="flex-1 min-w-[140px] rounded border-gray-300 bg-white py-1 px-2 text-xs font-mono"
                    />
                    <select
                      value={rule.effect}
                      onChange={(e) =>
                        updateSentinel(idx, {
                          ...rule,
                          effect: e.target.value as SentinelEffect,
                        })
                      }
                      className="rounded border-gray-300 bg-white py-1 px-2 text-xs"
                    >
                      <option value="zero">
                        {t("Empty survey (looked, saw nothing — counts as 0)")}
                      </option>
                      <option value="null">
                        {t("Aborted or invalid survey (exclude from effort)")}
                      </option>
                    </select>
                    <button
                      type="button"
                      onClick={() => removeSentinel(idx)}
                      className="p-1 text-gray-400 hover:text-red-600"
                      title={t("Remove rule")}
                    >
                      <TrashIcon className="h-4 w-4" />
                    </button>
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-gray-500">
                    <label className="inline-flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={Boolean(rule.caseInsensitive)}
                        onChange={(e) =>
                          updateSentinel(idx, {
                            ...rule,
                            caseInsensitive: e.target.checked,
                          })
                        }
                        className="rounded border-gray-300 text-primary-600"
                      />
                      <span>{t("Ignore case")}</span>
                    </label>
                    {hit && (
                      <span className="font-mono text-gray-600">
                        {t("{{rows}} rows · {{events}} {{unit}}s", {
                          rows: hit.matchedRows.toLocaleString(),
                          events: hit.affectedEvents.toLocaleString(),
                          unit: unitSingular,
                        })}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
