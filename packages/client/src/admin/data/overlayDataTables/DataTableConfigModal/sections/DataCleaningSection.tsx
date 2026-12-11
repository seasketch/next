import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AuthoringCoverageSummary,
  EXCLUSION_OPS,
  ExclusionCondition,
  ExclusionOp,
  ExclusionRule,
} from "@seasketch/data-tables";
import { DataTablesColumnStats } from "@seasketch/geostats-types";
import { PlusIcon, TrashIcon, XIcon } from "@heroicons/react/outline";
import { isInternalWhenColumn } from "../../../../../dataLayers/dataTableQueryApi";
import { DataTableV2Draft } from "../draftState";

export default function DataCleaningSection({
  draft,
  onChange,
  columnStats,
  preview,
}: {
  draft: DataTableV2Draft;
  onChange: (patch: Partial<DataTableV2Draft>) => void;
  columnStats?: DataTablesColumnStats;
  preview: AuthoringCoverageSummary | null;
}) {
  const { t } = useTranslation("admin:data");
  const [newNodata, setNewNodata] = useState("");

  const allColumns = (columnStats?.columns ?? [])
    .map((c) => c.attribute)
    .filter((c) => !isInternalWhenColumn(c));

  const opLabels: Record<ExclusionOp, string> = {
    in: t("is one of"),
    notIn: t("is not one of"),
    lt: t("is less than"),
    lte: t("is at most"),
    gt: t("is greater than"),
    gte: t("is at least"),
    between: t("is between"),
    isNull: t("is blank"),
    notNull: t("is not blank"),
  };

  const ruleHitsById = new Map(
    (preview?.funnel.exclusions.perRule ?? []).map((r) => [
      r.ruleId,
      r.droppedRows,
    ])
  );

  const addExclusionRule = () => {
    const firstCol = allColumns[0] || "";
    const next: ExclusionRule = {
      // eslint-disable-next-line i18next/no-literal-string
      id: `rule-${Date.now()}`,
      label: "",
      conditions: [
        {
          column: firstCol,
          op: "in",
          values: [],
        },
      ],
    };
    onChange({ exclusionRules: [...draft.exclusionRules, next] });
  };

  const updateRule = (idx: number, nextRule: ExclusionRule) => {
    const copy = [...draft.exclusionRules];
    copy[idx] = nextRule;
    onChange({ exclusionRules: copy });
  };

  const removeRule = (idx: number) => {
    onChange({
      exclusionRules: draft.exclusionRules.filter((_, i) => i !== idx),
    });
  };

  const addNodataToken = () => {
    const trimmed = newNodata.trim();
    if (!trimmed) return;
    const asNum = Number(trimmed);
    const token: string | number =
      trimmed !== "" && !Number.isNaN(asNum) && String(asNum) === trimmed
        ? asNum
        : trimmed;
    if (draft.nodataValues.some((v) => String(v) === String(token))) {
      setNewNodata("");
      return;
    }
    onChange({ nodataValues: [...draft.nodataValues, token] });
    setNewNodata("");
  };

  const removeNodataToken = (idx: number) => {
    onChange({
      nodataValues: draft.nodataValues.filter((_, i) => i !== idx),
    });
  };

  return (
    <div className="space-y-6">
      {/* Rows to exclude */}
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-gray-800">
              {t("Rows to exclude")}
            </div>
            <p className="text-xs text-gray-500">
              {t(
                "Drop rows matching any rule below before surveys are summarized (for example QA blanks, off-protocol methods, or non-target seasons)."
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={addExclusionRule}
            className="inline-flex items-center gap-1 rounded-md border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 shrink-0"
          >
            <PlusIcon className="h-3.5 w-3.5" />
            <span>{t("Add rule")}</span>
          </button>
        </div>

        {draft.exclusionRules.length === 0 ? (
          <div className="rounded-md border border-dashed border-gray-300 px-3 py-4 text-center text-xs text-gray-400">
            {t("No row-exclusion rules configured.")}
          </div>
        ) : (
          <div className="space-y-2.5">
            {draft.exclusionRules.map((rule, rIdx) => {
              const dropped = ruleHitsById.get(rule.id);
              return (
                <div
                  key={rule.id}
                  className="rounded-md border border-gray-200 bg-gray-50/70 p-2.5 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <input
                      type="text"
                      value={rule.label || ""}
                      onChange={(e) =>
                        updateRule(rIdx, { ...rule, label: e.target.value })
                      }
                      placeholder={t("Rule label (optional)")}
                      className="flex-1 rounded border-gray-200 bg-white py-1 px-2 text-xs"
                    />
                    {dropped !== undefined && (
                      <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-medium text-blue-900 tabular-nums">
                        {t("{{rows}} rows dropped", {
                          rows: dropped.toLocaleString(),
                        })}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => removeRule(rIdx)}
                      className="p-1 text-gray-400 hover:text-red-600"
                      title={t("Remove rule")}
                    >
                      <TrashIcon className="h-4 w-4" />
                    </button>
                  </div>

                  {/* Compound AND conditions */}
                  <div className="space-y-1.5">
                    {rule.conditions.map((cond, cIdx) => (
                      <ConditionRow
                        key={cIdx}
                        condition={cond}
                        columns={allColumns}
                        opLabels={opLabels}
                        showAndPrefix={cIdx > 0}
                        canRemove={rule.conditions.length > 1}
                        onChange={(nextCond) => {
                          const nextConds = [...rule.conditions];
                          nextConds[cIdx] = nextCond;
                          updateRule(rIdx, { ...rule, conditions: nextConds });
                        }}
                        onRemove={() => {
                          updateRule(rIdx, {
                            ...rule,
                            conditions: rule.conditions.filter(
                              (_, i) => i !== cIdx
                            ),
                          });
                        }}
                      />
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      updateRule(rIdx, {
                        ...rule,
                        conditions: [
                          ...rule.conditions,
                          { column: allColumns[0] || "", op: "in", values: [] },
                        ],
                      })
                    }
                    className="text-[11px] font-medium text-primary-700 hover:underline"
                  >
                    + {t("Add AND condition")}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Missing-value / No-data codes */}
      <div className="space-y-3 pt-4 border-t border-gray-200">
        <div>
          <div className="text-xs font-semibold text-gray-800">
            {t("Missing-value / No-data codes")}
          </div>
          <p className="text-xs text-gray-500">
            {t(
              "Values such as -88, -999, 9999, or NA that represent missing measurements. Matching cells are treated as blank so they do not skew averages."
            )}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <input
            type="text"
            value={newNodata}
            onChange={(e) => setNewNodata(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addNodataToken();
              }
            }}
            placeholder={t("e.g. -88, -999, NA")}
            className="w-48 rounded-md border-gray-300 text-xs py-1.5 px-2.5"
          />
          <button
            type="button"
            onClick={addNodataToken}
            className="rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
          >
            {t("Add code")}
          </button>
        </div>

        {draft.nodataValues.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {draft.nodataValues.map((val, i) => (
              <span
                key={`${String(val)}-${i}`}
                className="inline-flex items-center gap-1 rounded-full border border-gray-300 bg-gray-100 px-2.5 py-0.5 text-xs font-mono text-gray-800"
              >
                <span>{String(val)}</span>
                <button
                  type="button"
                  onClick={() => removeNodataToken(i)}
                  className="text-gray-500 hover:text-red-600 ml-0.5"
                  aria-label={t("Remove")}
                >
                  <XIcon className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}

        {/* Inline per-column impact table from preview */}
        {preview && preview.funnel.nodata.perColumn.length > 0 && (
          <div className="rounded-md border border-gray-200 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-gray-50 border-b border-gray-200 text-[11px] text-gray-600">
                <tr>
                  <th className="py-1.5 px-2.5">{t("Column")}</th>
                  <th className="py-1.5 px-2">{t("Cells converted")}</th>
                  <th className="py-1.5 px-2">{t("Min (before → after)")}</th>
                  <th className="py-1.5 px-2">{t("Mean (before → after)")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {preview.funnel.nodata.perColumn.map((c) => (
                  <tr
                    key={c.column}
                    className={c.isJoinOrReplicateColumn ? "bg-amber-50" : ""}
                  >
                    <td className="py-1.5 px-2.5 font-mono">
                      {c.column}
                      {c.isJoinOrReplicateColumn && (
                        <span className="ml-1.5 rounded bg-amber-200 px-1 py-0.5 text-[10px] font-sans text-amber-950">
                          {t("Matches site or unit ID!")}
                        </span>
                      )}
                    </td>
                    <td className="py-1.5 px-2 font-mono tabular-nums">
                      {c.matchedCells.toLocaleString()}
                    </td>
                    <td className="py-1.5 px-2 font-mono tabular-nums">
                      {/* eslint-disable-next-line i18next/no-literal-string */}
                      {fmtNum(c.beforeMin)} → {fmtNum(c.afterMin)}
                    </td>
                    <td className="py-1.5 px-2 font-mono tabular-nums">
                      {/* eslint-disable-next-line i18next/no-literal-string */}
                      {fmtNum(c.beforeMean)} → {fmtNum(c.afterMean)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function ConditionRow({
  condition,
  columns,
  opLabels,
  showAndPrefix,
  canRemove,
  onChange,
  onRemove,
}: {
  condition: ExclusionCondition;
  columns: string[];
  opLabels: Record<ExclusionOp, string>;
  showAndPrefix: boolean;
  canRemove: boolean;
  onChange: (next: ExclusionCondition) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation("admin:data");
  const isSetOp = condition.op === "in" || condition.op === "notIn";
  const isRangeOp =
    condition.op === "lt" ||
    condition.op === "lte" ||
    condition.op === "gt" ||
    condition.op === "gte";
  const isBetween = condition.op === "between";

  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs">
      {showAndPrefix && (
        <span className="text-[10px] font-semibold uppercase text-gray-500 px-1">
          {t("AND")}
        </span>
      )}
      <select
        value={condition.column}
        onChange={(e) => onChange({ ...condition, column: e.target.value })}
        className="rounded border-gray-300 bg-white py-1 px-1.5 text-xs font-mono"
      >
        {columns.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </select>
      <select
        value={condition.op}
        onChange={(e) => {
          const op = e.target.value as ExclusionOp;
          const next: ExclusionCondition = { column: condition.column, op };
          if (op === "in" || op === "notIn") {
            next.values = condition.values ?? [];
            next.caseInsensitive = condition.caseInsensitive;
          } else if (op === "between") {
            next.min = condition.min ?? 0;
            next.max = condition.max ?? 0;
          } else if (op !== "isNull" && op !== "notNull") {
            next.value = condition.value ?? 0;
          }
          onChange(next);
        }}
        className="rounded border-gray-300 bg-white py-1 px-1.5 text-xs"
      >
        {EXCLUSION_OPS.map((op) => (
          <option key={op} value={op}>
            {opLabels[op]}
          </option>
        ))}
      </select>

      {isSetOp && (
        <>
          <input
            type="text"
            value={(condition.values ?? []).join(", ")}
            onChange={(e) =>
              onChange({
                ...condition,
                values: e.target.value
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean),
              })
            }
            placeholder={t("Comma-separated values (e.g. pa, PA)")}
            className="flex-1 min-w-[160px] rounded border-gray-300 bg-white py-1 px-2 text-xs font-mono"
          />
          <label className="inline-flex items-center gap-1 text-[11px] text-gray-600">
            <input
              type="checkbox"
              checked={Boolean(condition.caseInsensitive)}
              onChange={(e) =>
                onChange({ ...condition, caseInsensitive: e.target.checked })
              }
              className="rounded border-gray-300 text-primary-600"
            />
            <span>{t("Ignore case")}</span>
          </label>
        </>
      )}

      {isRangeOp && (
        <input
          type="number"
          value={condition.value ?? ""}
          onChange={(e) =>
            onChange({
              ...condition,
              value: e.target.value === "" ? undefined : Number(e.target.value),
            })
          }
          className="w-28 rounded border-gray-300 bg-white py-1 px-2 text-xs font-mono"
        />
      )}

      {isBetween && (
        <div className="inline-flex items-center gap-1">
          <input
            type="number"
            value={condition.min ?? ""}
            onChange={(e) =>
              onChange({
                ...condition,
                min: e.target.value === "" ? undefined : Number(e.target.value),
              })
            }
            className="w-24 rounded border-gray-300 bg-white py-1 px-2 text-xs font-mono"
          />
          <span className="text-gray-500">{t("to")}</span>
          <input
            type="number"
            value={condition.max ?? ""}
            onChange={(e) =>
              onChange({
                ...condition,
                max: e.target.value === "" ? undefined : Number(e.target.value),
              })
            }
            className="w-24 rounded border-gray-300 bg-white py-1 px-2 text-xs font-mono"
          />
        </div>
      )}

      {canRemove && (
        <button
          type="button"
          onClick={onRemove}
          className="p-0.5 text-gray-400 hover:text-red-600"
          title={t("Remove condition")}
        >
          <XIcon className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

function fmtNum(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  if (Math.abs(v) >= 100) return v.toFixed(1);
  if (Math.abs(v) >= 1) return v.toFixed(2);
  return v.toPrecision(3);
}
