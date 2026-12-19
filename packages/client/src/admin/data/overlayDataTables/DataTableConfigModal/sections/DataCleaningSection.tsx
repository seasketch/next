import { useEffect, useMemo, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import {
  AuthoringCoverageSummary,
  ExclusionRule,
  isExclusionRule,
  SentinelEffect,
  SentinelRule,
} from "@seasketch/data-tables";
import { DataTablesColumnStats } from "@seasketch/geostats-types";
import { PlusIcon, TableIcon, TrashIcon } from "@radix-ui/react-icons";
import Badge from "../../../../../components/Badge";
import { isInternalWhenColumn } from "../../../../../dataLayers/dataTableQueryApi";
import {
  DataTableV2Draft,
  shortPluralUnitLabel,
  shortSingularUnitLabel,
} from "../draftState";
import Callout from "../components/Callout";
import ConfigSection from "../components/ConfigSection";
import SettingsEffect from "../components/SettingsEffect";
import TokenInput from "../components/TokenInput";
import {
  emptyStateClassName,
  helpTextClassName,
  iconButtonClassName,
  inputClassName,
  labelClassName,
  linkButtonClassName,
  tableCellClassName,
  tableClassName,
  tableHeadClassName,
  tableHeaderCellClassName,
  tableWrapperClassName,
} from "../components/fieldStyles";
import {
  formatCount,
  formatMeasurement,
  formatShare,
  PreviewStatus,
} from "../previewInsights";
import ExclusionConditionRow from "./ExclusionConditionRow";
import ExcludedRowsModal from "./ExcludedRowsModal";
import NonSpeciesCodes from "./NonSpeciesCodes";

/** Same compact row-viewer button used on the calculation settings examples. */
const inspectButtonClassName =
  "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-gray-200 bg-white px-2 py-1 text-xs font-medium text-gray-700 shadow-sm transition-colors hover:border-gray-300 hover:bg-gray-50 hover:text-gray-900";

/** Keep whole-number and decimal codes numeric so `-999` matches numeric cells. */
function parseMissingValueCode(raw: string): string | number {
  const asNumber = Number(raw);
  return raw !== "" && !Number.isNaN(asNumber) && String(asNumber) === raw
    ? asNumber
    : raw;
}

export default function DataCleaningSection({
  draft,
  onChange,
  joinColumn,
  columnStats,
  preview,
  previewStatus,
  tableId,
  sourceRowsUrl,
  accessToken,
  onInspectingChange,
}: {
  draft: DataTableV2Draft;
  onChange: (patch: Partial<DataTableV2Draft>) => void;
  joinColumn: string;
  columnStats?: DataTablesColumnStats;
  preview: AuthoringCoverageSummary | null;
  previewStatus: PreviewStatus;
  tableId?: number;
  sourceRowsUrl?: string | null;
  accessToken?: string | null;
  /** Tells the parent modal that a row inspector is open, so it stays put. */
  onInspectingChange?: (open: boolean) => void;
}) {
  const { t } = useTranslation("admin:data");
  const [inspectOpen, setInspectOpen] = useState(false);

  useEffect(() => {
    onInspectingChange?.(inspectOpen);
    return () => onInspectingChange?.(false);
  }, [inspectOpen, onInspectingChange]);

  const unit = shortSingularUnitLabel(
    draft.replicateLabel,
    draft.replicateLabelCustom
  );
  const units = shortPluralUnitLabel(
    draft.replicateLabel,
    draft.replicateLabelCustom
  );

  const allColumns = (columnStats?.columns ?? [])
    .map((c) => c.attribute)
    .filter((c) => !isInternalWhenColumn(c));
  const codeColumns = allColumns.filter((c) => c !== joinColumn);

  const addCodeRule = (
    column?: string,
    values?: string[],
    effect: SentinelEffect = "zero"
  ) => {
    const targetColumn = column || draft.subjectColumn || codeColumns[0] || "";
    if (values && values.length > 0) {
      const existingIdx = draft.sentinelRules.findIndex(
        (r) => r.column === targetColumn && r.effect === effect
      );
      if (existingIdx >= 0) {
        const existing = draft.sentinelRules[existingIdx];
        const merged = Array.from(new Set([...existing.values, ...values]));
        const copy = [...draft.sentinelRules];
        copy[existingIdx] = { ...existing, values: merged };
        onChange({ sentinelRules: copy });
        return;
      }
    }
    const next: SentinelRule = {
      // eslint-disable-next-line i18next/no-literal-string
      id: `sentinel-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      label: "",
      column: targetColumn,
      values: values ?? [],
      effect,
    };
    onChange({ sentinelRules: [...draft.sentinelRules, next] });
  };

  const rowsLeftOutByRule = new Map(
    (preview?.funnel.exclusions.perRule ?? []).map((r) => [
      r.ruleId,
      r.droppedRows,
    ])
  );

  const addRule = () => {
    const next: ExclusionRule = {
      // eslint-disable-next-line i18next/no-literal-string
      id: `rule-${Date.now()}`,
      label: "",
      conditions: [{ column: allColumns[0] || "", op: "in", values: [] }],
    };
    onChange({ exclusionRules: [...draft.exclusionRules, next] });
  };

  const updateRule = (idx: number, next: ExclusionRule) => {
    const copy = [...draft.exclusionRules];
    copy[idx] = next;
    onChange({ exclusionRules: copy });
  };

  const sourceRows = preview?.funnel.sourceRows ?? 0;
  const totalLeftOut = preview?.funnel.exclusions.totalDroppedRows ?? 0;
  const canInspectRows = typeof tableId === "number" && Boolean(sourceRowsUrl);
  const appliedRules = draft.exclusionRules.filter(isExclusionRule);
  const priorityColumns = useMemo(() => {
    const columns: string[] = [];
    if (draft.subjectColumn) columns.push(draft.subjectColumn);
    for (const column of draft.visualizationColumns) {
      if (!columns.includes(column)) columns.push(column);
    }
    return columns;
  }, [draft.subjectColumn, draft.visualizationColumns]);
  const missingValueImpact = preview?.funnel.nodata.perColumn ?? [];
  const idColumnsHit = missingValueImpact.filter(
    (c) => c.isJoinOrReplicateColumn
  );

  return (
    <div>
      <ConfigSection
        title={t("Null value codes")}
        description={
          <Trans ns="admin:data">
            Empty cells,{" "}
            <code className="rounded bg-gray-100 px-1 py-0.5 font-mono text-xs text-gray-700">
              N/A
            </code>
            ,{" "}
            <code className="rounded bg-gray-100 px-1 py-0.5 font-mono text-xs text-gray-700">
              #N/A
            </code>
            ,{" "}
            <code className="rounded bg-gray-100 px-1 py-0.5 font-mono text-xs text-gray-700">
              NULL
            </code>
            , and{" "}
            <code className="rounded bg-gray-100 px-1 py-0.5 font-mono text-xs text-gray-700">
              null
            </code>
            are all converted to null automatically.{" "}
            <code className="rounded bg-gray-100 px-1 py-0.5 font-mono text-xs text-gray-700">
              NA
            </code>{" "}
            and{" "}
            <code className="rounded bg-gray-100 px-1 py-0.5 font-mono text-xs text-gray-700">
              NM
            </code>{" "}
            are also converted to null unless recognized as a real code in a
            text column. Add any additional placeholder codes below.
          </Trans>
        }
      >
        <div className="max-w-xl">
          <TokenInput
            id="missing-value-codes"
            ariaLabel={t("Additional null value codes")}
            values={draft.nodataValues.map(String)}
            onChange={(values) =>
              onChange({ nodataValues: values.map(parseMissingValueCode) })
            }
            placeholder={t("Example: -88")}
          />
        </div>

        {draft.nodataValues.length > 0 && (
          <SettingsEffect status={previewStatus} hasResult={Boolean(preview)}>
            {preview &&
              (missingValueImpact.length === 0 ? (
                <p>{t("These codes do not appear anywhere in the file.")}</p>
              ) : (
                <>
                  <p>
                    {t(
                      "{{cells}} cells are treated as blank. The table shows how that changes each column.",
                      {
                        cells: formatCount(
                          preview.funnel.nodata.totalCellsConverted
                        ),
                      }
                    )}
                  </p>
                  {idColumnsHit.length > 0 && (
                    <Callout level="warning">
                      {t(
                        "A code also matches values in {{columns}}, which identifies sites or {{units}}. Rows with that value lose their site or {{unit}}. Check that the code is not also a real ID.",
                        {
                          columns: idColumnsHit.map((c) => c.column).join(", "),
                          units,
                          unit,
                        }
                      )}
                    </Callout>
                  )}
                  <div className={`${tableWrapperClassName} bg-white`}>
                    <table className={tableClassName}>
                      <thead className={tableHeadClassName}>
                        <tr>
                          <th className={tableHeaderCellClassName}>
                            {t("Column")}
                          </th>
                          <th
                            className={`${tableHeaderCellClassName} text-right`}
                          >
                            {t("Cells treated as blank")}
                          </th>
                          <th
                            className={`${tableHeaderCellClassName} text-right`}
                          >
                            {t("Lowest value, before and after")}
                          </th>
                          <th
                            className={`${tableHeaderCellClassName} text-right`}
                          >
                            {t("Average, before and after")}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {missingValueImpact.map((c) => (
                          <tr key={c.column}>
                            <td
                              className={`${tableCellClassName} font-mono text-gray-900`}
                            >
                              {c.column}
                            </td>
                            <td
                              className={`${tableCellClassName} text-right tabular-nums`}
                            >
                              {formatCount(c.matchedCells)}
                            </td>
                            <td
                              className={`${tableCellClassName} text-right tabular-nums`}
                            >
                              {/* eslint-disable-next-line i18next/no-literal-string */}
                              {formatMeasurement(c.beforeMin)} →{" "}
                              {formatMeasurement(c.afterMin)}
                            </td>
                            <td
                              className={`${tableCellClassName} text-right tabular-nums`}
                            >
                              {/* eslint-disable-next-line i18next/no-literal-string */}
                              {formatMeasurement(c.beforeMean)} →{" "}
                              {formatMeasurement(c.afterMean)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ))}
          </SettingsEffect>
        )}
      </ConfigSection>

      {draft.subjectColumn && (
        <ConfigSection
          title={t("Sentinel codes for no observations")}
          description={
            <Trans ns="admin:data">
              Some datasets use values like{" "}
              <code className="rounded bg-gray-100 px-1 py-0.5 font-mono text-xs text-gray-700">
                NO_ORG
              </code>{" "}
              or{" "}
              <code className="rounded bg-gray-100 px-1 py-0.5 font-mono text-xs text-gray-700">
                NONE
              </code>{" "}
              to record that a {{ unit }} was surveyed and nothing was seen, or
              that a survey was not completed. List those codes so they are
              treated appropriately.
            </Trans>
          }
        >
          <NonSpeciesCodes
            rules={draft.sentinelRules}
            onChange={(sentinelRules) => onChange({ sentinelRules })}
            columns={codeColumns}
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

      <ConfigSection
        title={t("Rows to filter out")}
        description={t(
          "Rows that match any rule here are removed before anything is calculated. Use this for quality-control blanks, trial observations, or a method you do not want on the map."
        )}
      >
        {draft.exclusionRules.length === 0 ? (
          <div
            className={`${emptyStateClassName} flex flex-wrap items-center justify-center gap-x-2 gap-y-1`}
          >
            <span>{t("No rules. Every row in the file is used.")}</span>
            <button
              type="button"
              onClick={addRule}
              className={linkButtonClassName}
            >
              {t("Add a rule")}
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            <ul className="space-y-3">
              {draft.exclusionRules.map((rule, ruleIdx) => {
                const finished = isExclusionRule(rule);
                const leftOut = finished
                  ? rowsLeftOutByRule.get(rule.id)
                  : undefined;
                // eslint-disable-next-line i18next/no-literal-string
                const nameId = `exclusion-rule-${rule.id}-name`;
                return (
                  <li
                    key={rule.id}
                    className="space-y-4 rounded-md border border-gray-200 bg-white p-4"
                  >
                    <div className="flex items-end gap-3">
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <label htmlFor={nameId} className={labelClassName}>
                          {t("Rule name")}
                        </label>
                        <input
                          id={nameId}
                          type="text"
                          value={rule.label || ""}
                          onChange={(e) =>
                            updateRule(ruleIdx, {
                              ...rule,
                              label: e.target.value,
                            })
                          }
                          placeholder={t("Optional, for your own reference")}
                          className={`${inputClassName} max-w-md`}
                        />
                      </div>
                      {!finished && (
                        <div className="flex h-[38px] items-center">
                          <Badge variant="warning">
                            {t("Not finished, so not applied yet")}
                          </Badge>
                        </div>
                      )}
                      {leftOut !== undefined && (
                        <div className="flex h-[38px] items-center">
                          <Badge variant={leftOut > 0 ? "primary" : "warning"}>
                            {leftOut === 0
                              ? t("Matches no rows")
                              : leftOut === 1
                              ? t("Leaves out 1 row")
                              : t("Leaves out {{rows}} rows", {
                                  rows: formatCount(leftOut),
                                })}
                          </Badge>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          onChange({
                            exclusionRules: draft.exclusionRules.filter(
                              (_, i) => i !== ruleIdx
                            ),
                          })
                        }
                        className={iconButtonClassName}
                        aria-label={t("Remove rule")}
                        title={t("Remove rule")}
                      >
                        <TrashIcon className="h-4 w-4" />
                      </button>
                    </div>

                    <div className="space-y-3">
                      {rule.conditions.map((condition, conditionIdx) => (
                        <ExclusionConditionRow
                          key={conditionIdx}
                          condition={condition}
                          columns={allColumns}
                          showAnd={conditionIdx > 0}
                          canRemove={rule.conditions.length > 1}
                          onChange={(next) => {
                            const conditions = [...rule.conditions];
                            conditions[conditionIdx] = next;
                            updateRule(ruleIdx, { ...rule, conditions });
                          }}
                          onRemove={() =>
                            updateRule(ruleIdx, {
                              ...rule,
                              conditions: rule.conditions.filter(
                                (_, i) => i !== conditionIdx
                              ),
                            })
                          }
                        />
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                      <button
                        type="button"
                        onClick={() =>
                          updateRule(ruleIdx, {
                            ...rule,
                            conditions: [
                              ...rule.conditions,
                              {
                                column: allColumns[0] || "",
                                op: "in",
                                values: [],
                              },
                            ],
                          })
                        }
                        className={linkButtonClassName}
                      >
                        {t("Add another condition")}
                      </button>
                      {rule.conditions.length > 1 && (
                        <span className={helpTextClassName}>
                          {t(
                            "A row is left out only when it meets every condition."
                          )}
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
            <div>
              <button
                type="button"
                onClick={addRule}
                className={`inline-flex items-center gap-1 ${linkButtonClassName}`}
              >
                <PlusIcon className="h-3.5 w-3.5" />
                <span>{t("Add another rule")}</span>
              </button>
            </div>
          </div>
        )}

        {draft.exclusionRules.some((rule) => isExclusionRule(rule)) && (
          <SettingsEffect
            status={previewStatus}
            hasResult={Boolean(preview)}
            aside={
              canInspectRows && totalLeftOut > 0 ? (
                <button
                  type="button"
                  onClick={() => setInspectOpen(true)}
                  className={inspectButtonClassName}
                >
                  <TableIcon className="h-3.5 w-3.5 text-gray-500" />
                  <span>{t("Inspect rows")}</span>
                </button>
              ) : undefined
            }
          >
            {preview &&
              (totalLeftOut === 0 ? (
                <p>{t("These rules do not match any rows in the file.")}</p>
              ) : (
                <p>
                  {t(
                    "These rules leave out {{leftOut}} of the {{total}} rows in the file ({{share}}).",
                    {
                      leftOut: formatCount(totalLeftOut),
                      total: formatCount(sourceRows),
                      share: formatShare(
                        sourceRows > 0 ? totalLeftOut / sourceRows : 0
                      ),
                    }
                  )}
                </p>
              ))}
            {preview && sourceRows > 0 && totalLeftOut >= sourceRows && (
              <Callout level="error">
                {t(
                  "Every row is left out, so the table would be empty. Loosen or remove a rule."
                )}
              </Callout>
            )}
          </SettingsEffect>
        )}
      </ConfigSection>
      {inspectOpen && canInspectRows && sourceRowsUrl && tableId != null && (
        <ExcludedRowsModal
          title={t("Rows left out")}
          tableId={tableId}
          rules={appliedRules}
          sourceRowsUrl={sourceRowsUrl}
          accessToken={accessToken}
          priorityColumns={priorityColumns}
          onRequestClose={() => setInspectOpen(false)}
        />
      )}
    </div>
  );
}
