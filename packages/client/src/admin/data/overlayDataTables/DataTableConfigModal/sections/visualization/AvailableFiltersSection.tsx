import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import * as Tooltip from "@radix-ui/react-tooltip";
import { LockClosedIcon } from "@radix-ui/react-icons";
import { SOURCE_ROW_COLUMN } from "@seasketch/data-tables";
import {
  DataTablesColumnStats,
  GeostatsAttribute,
} from "@seasketch/geostats-types";
import {
  isInternalWhenColumn,
  temporalSourceFilterColumns,
} from "../../../../../../dataLayers/dataTableQueryApi";
import { DataTableV2Draft } from "../../draftState";
import ColumnHintTooltip from "../../components/ColumnHintTooltip";
import { ColumnTypeChip } from "../../components/ColumnMetadataBadges";
import ConfigSection from "../../components/ConfigSection";
import {
  checkboxClassName,
  emptyStateClassName,
  inputClassName,
  tableCellClassName,
  tableClassName,
  tableHeadClassName,
  tableHeaderCellClassName,
  tableWrapperClassName,
} from "../../components/fieldStyles";
import useColumnHints from "../../components/useColumnHints";
import { ConfigTab } from "../../previewInsights";

export interface AvailableFiltersSectionProps {
  draft: DataTableV2Draft;
  onChange: (patch: Partial<DataTableV2Draft>) => void;
  joinColumn: string;
  columnStats?: DataTablesColumnStats;
  onGoToTab?: (tab: ConfigTab) => void;
}

type LockedFilterReason = "join_key" | "date_time" | "value";

const LOCKED_REASON_ORDER: Record<LockedFilterReason, number> = {
  join_key: 0,
  date_time: 1,
  value: 2,
};

interface FilterColumnEntry {
  column: string;
  attribute: GeostatsAttribute;
  lockedReason: LockedFilterReason | null;
}

/** Columns offered as filters on proportional symbol maps. */
export default function AvailableFiltersSection({
  draft,
  onChange,
  joinColumn,
  columnStats,
  onGoToTab,
}: AvailableFiltersSectionProps) {
  const { t } = useTranslation("admin:data");
  const columnHint = useColumnHints(columnStats);

  const orderedEntries = useMemo<FilterColumnEntry[]>(() => {
    const columns = Array.isArray(columnStats?.columns)
      ? columnStats!.columns
      : [];
    const temporalCols = new Set(temporalSourceFilterColumns(draft.temporal));
    const valueCols = new Set(draft.visualizationColumns);

    const locked: Array<{ entry: FilterColumnEntry; index: number }> = [];
    const editable: FilterColumnEntry[] = [];

    columns.forEach((attribute, index) => {
      const column = attribute.attribute;
      if (
        !column ||
        column === SOURCE_ROW_COLUMN ||
        isInternalWhenColumn(column)
      ) {
        return;
      }

      let lockedReason: LockedFilterReason | null = null;
      if (joinColumn && column === joinColumn) {
        lockedReason = "join_key";
      } else if (temporalCols.has(column)) {
        lockedReason = "date_time";
      } else if (valueCols.has(column)) {
        lockedReason = "value";
      }

      const entry: FilterColumnEntry = { column, attribute, lockedReason };
      if (lockedReason) {
        locked.push({ entry, index });
      } else {
        editable.push(entry);
      }
    });

    locked.sort((a, b) => {
      const rankDiff =
        LOCKED_REASON_ORDER[a.entry.lockedReason!] -
        LOCKED_REASON_ORDER[b.entry.lockedReason!];
      return rankDiff !== 0 ? rankDiff : a.index - b.index;
    });

    return [...locked.map((item) => item.entry), ...editable];
  }, [columnStats, draft.temporal, draft.visualizationColumns, joinColumn]);

  const firstEditableIndex = orderedEntries.findIndex(
    (entry) => entry.lockedReason === null
  );

  const toggleShown = (column: string) => {
    const hidden = draft.hiddenFilterColumns.includes(column);
    onChange({
      hiddenFilterColumns: hidden
        ? draft.hiddenFilterColumns.filter((c) => c !== column)
        : [...draft.hiddenFilterColumns, column],
      // A required filter cannot also be hidden.
      requiredFilterColumns: hidden
        ? draft.requiredFilterColumns
        : draft.requiredFilterColumns.filter((c) => c !== column),
    });
  };

  const toggleRequired = (column: string) => {
    const required = draft.requiredFilterColumns.includes(column);
    onChange({
      requiredFilterColumns: required
        ? draft.requiredFilterColumns.filter((c) => c !== column)
        : [...draft.requiredFilterColumns, column],
      hiddenFilterColumns: required
        ? draft.hiddenFilterColumns
        : draft.hiddenFilterColumns.filter((c) => c !== column),
    });
  };

  return (
    <ConfigSection
      title={t("Available filters")}
      description={t(
        "From the legend, users can use the available filters to limit the rows included in calculations. Specify which columns should be made available as filters, and any which should be a required input before showing any results."
      )}
    >
      {orderedEntries.length === 0 ? (
        <div className={emptyStateClassName}>
          {t("This table has no columns that can be used as filters.")}
        </div>
      ) : (
        <Tooltip.Provider delayDuration={150} skipDelayDuration={300}>
          <div className={tableWrapperClassName}>
            <table className={tableClassName}>
              <thead className={tableHeadClassName}>
                <tr>
                  <th className={tableHeaderCellClassName}>{t("Column")}</th>
                  <th className={tableHeaderCellClassName}>
                    {t("Label shown to users")}
                  </th>
                  <th className={`${tableHeaderCellClassName} text-center`}>
                    {t("Include in filters")}
                  </th>
                  <th className={`${tableHeaderCellClassName} text-center`}>
                    {t("Required")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 bg-white">
                {orderedEntries.map(
                  ({ column, attribute: attr, lockedReason }, index) => {
                    const locked = lockedReason !== null;
                    const isFirstEditable =
                      !locked && index === firstEditableIndex && index > 0;
                    const hidden =
                      locked || draft.hiddenFilterColumns.includes(column);
                    const required =
                      !locked && draft.requiredFilterColumns.includes(column);
                    const hint = columnHint(column);

                    return (
                      <tr
                        key={column}
                        className={
                          locked
                            ? "bg-gray-100/75"
                            : isFirstEditable
                            ? "border-t-2 border-gray-200 bg-white hover:bg-gray-50/40"
                            : "bg-white hover:bg-gray-50/40"
                        }
                      >
                        <td className={tableCellClassName}>
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`break-all font-mono ${
                                locked
                                  ? "text-gray-500"
                                  : hidden
                                  ? "text-gray-700"
                                  : "text-gray-900"
                              }`}
                            >
                              {column}
                            </span>
                            <ColumnTypeChip type={attr.type} />
                          </div>
                          {hint && (
                            <div className="mt-0.5">
                              <ColumnHintTooltip
                                hint={hint}
                                attribute={attr}
                                columnStats={columnStats}
                              />
                            </div>
                          )}
                        </td>
                        <td className={`${tableCellClassName} w-64`}>
                          {locked ? (
                            <div className="space-y-1">
                              <input
                                type="text"
                                aria-label={t(
                                  "Label shown to users for {{column}}",
                                  {
                                    column,
                                  }
                                )}
                                value=""
                                placeholder={column}
                                disabled
                                className={`${inputClassName} cursor-not-allowed disabled:border-gray-200 disabled:bg-gray-100`}
                              />
                              <div className="flex items-center gap-1.5 text-xs text-gray-500">
                                <LockClosedIcon className="h-3 w-3 shrink-0 text-gray-400" />
                                {lockedReason === "join_key" ? (
                                  <span>{t("Site join column")}</span>
                                ) : lockedReason === "date_time" ? (
                                  onGoToTab ? (
                                    <span>
                                      {t("Temporal column · Set in")}{" "}
                                      <button
                                        type="button"
                                        onClick={() => onGoToTab("dates")}
                                        className="font-medium text-primary-600 hover:text-primary-700 hover:underline focus:outline-none focus:underline"
                                      >
                                        {t("Temporal")}
                                      </button>
                                    </span>
                                  ) : (
                                    <span>{t("Temporal column")}</span>
                                  )
                                ) : onGoToTab ? (
                                  <span>
                                    {t("Value column · Set in")}{" "}
                                    <button
                                      type="button"
                                      onClick={() => onGoToTab("basics")}
                                      className="font-medium text-primary-600 hover:text-primary-700 hover:underline focus:outline-none focus:underline"
                                    >
                                      {t("Basics")}
                                    </button>
                                  </span>
                                ) : (
                                  <span>{t("Value column")}</span>
                                )}
                              </div>
                            </div>
                          ) : (
                            <input
                              type="text"
                              aria-label={t(
                                "Label shown to users for {{column}}",
                                {
                                  column,
                                }
                              )}
                              value={draft.filterColumnLabels[column] ?? ""}
                              placeholder={column}
                              disabled={hidden}
                              onChange={(e) =>
                                onChange({
                                  filterColumnLabels: {
                                    ...draft.filterColumnLabels,
                                    [column]: e.target.value,
                                  },
                                })
                              }
                              className={inputClassName}
                            />
                          )}
                        </td>
                        <td className={`${tableCellClassName} text-center`}>
                          <input
                            type="checkbox"
                            aria-label={t("Include {{column}} in filters", {
                              column,
                            })}
                            checked={!hidden}
                            disabled={locked}
                            onChange={
                              locked ? undefined : () => toggleShown(column)
                            }
                            className={`${checkboxClassName} ${
                              locked
                                ? "cursor-not-allowed disabled:opacity-30"
                                : "cursor-pointer border-gray-400"
                            }`}
                          />
                        </td>
                        <td className={`${tableCellClassName} text-center`}>
                          <input
                            type="checkbox"
                            aria-label={t("Require a filter on {{column}}", {
                              column,
                            })}
                            checked={required}
                            disabled={hidden}
                            onChange={
                              locked ? undefined : () => toggleRequired(column)
                            }
                            className={`${checkboxClassName} ${
                              locked
                                ? "cursor-not-allowed disabled:opacity-30"
                                : hidden
                                ? "cursor-not-allowed"
                                : "cursor-pointer border-gray-400"
                            }`}
                          />
                        </td>
                      </tr>
                    );
                  }
                )}
              </tbody>
            </table>
          </div>
        </Tooltip.Provider>
      )}
    </ConfigSection>
  );
}
