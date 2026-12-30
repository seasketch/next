import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import * as Tooltip from "@radix-ui/react-tooltip";
import { LockClosedIcon, RulerHorizontalIcon } from "@radix-ui/react-icons";
import {
  resolveValueColumnCalculation,
  SOURCE_ROW_COLUMN,
  ValueColumnCalculation,
} from "@seasketch/data-tables";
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

type LockedFilterReason =
  | "join_key"
  | "date_time"
  | "value"
  | "sole_measurement";

const LOCKED_REASON_ORDER: Record<LockedFilterReason, number> = {
  join_key: 0,
  date_time: 1,
  value: 2,
  sole_measurement: 3,
};

interface FilterColumnEntry {
  column: string;
  attribute: GeostatsAttribute;
  lockedReason: LockedFilterReason | null;
  /**
   * True for a visualized Measurement column when at least one other
   * visualized column exists, so it can be toggled on as a filter here.
   */
  isVisualizedMeasurement: boolean;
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
    const hasMultipleVizCols = draft.visualizationColumns.length > 1;

    const locked: Array<{ entry: FilterColumnEntry; index: number }> = [];
    const visualizedMeasurements: FilterColumnEntry[] = [];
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
      let isVisualizedMeasurement = false;

      if (joinColumn && column === joinColumn) {
        lockedReason = "join_key";
      } else if (temporalCols.has(column)) {
        lockedReason = "date_time";
      } else if (valueCols.has(column)) {
        const resolved = resolveValueColumnCalculation(
          {
            columnCalculations: draft.columnCalculations,
            withinReplicateOp: draft.withinReplicateOp,
          },
          column
        );
        if (resolved.withinReplicateOp === "mean") {
          if (hasMultipleVizCols) {
            isVisualizedMeasurement = true;
          } else {
            lockedReason = "sole_measurement";
          }
        } else {
          lockedReason = "value";
        }
      }

      const entry: FilterColumnEntry = {
        column,
        attribute,
        lockedReason,
        isVisualizedMeasurement,
      };
      if (lockedReason) {
        locked.push({ entry, index });
      } else if (isVisualizedMeasurement) {
        visualizedMeasurements.push(entry);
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

    return [
      ...locked.map((item) => item.entry),
      ...visualizedMeasurements,
      ...editable,
    ];
  }, [
    columnStats,
    draft.columnCalculations,
    draft.temporal,
    draft.visualizationColumns,
    draft.withinReplicateOp,
    joinColumn,
  ]);

  const firstStandardEditableIndex = orderedEntries.findIndex(
    (entry) => entry.lockedReason === null && !entry.isVisualizedMeasurement
  );

  const buildUpdatedMeasurementCalc = (
    column: string,
    allowAsFilter: boolean
  ): Record<string, ValueColumnCalculation> => {
    const resolved = resolveValueColumnCalculation(
      {
        columnCalculations: draft.columnCalculations,
        withinReplicateOp: draft.withinReplicateOp,
      },
      column
    );
    return {
      ...draft.columnCalculations,
      [column]: {
        withinReplicateOp: "mean",
        ...(resolved.weightColumn
          ? {
              weightColumn: resolved.weightColumn,
              acrossReplicateWeighting: resolved.acrossReplicateWeighting,
            }
          : {}),
        ...(allowAsFilter ? { allowAsFilter: true } : {}),
      },
    };
  };

  const isMeasurementIncluded = (column: string): boolean => {
    const resolved = resolveValueColumnCalculation(
      {
        columnCalculations: draft.columnCalculations,
        withinReplicateOp: draft.withinReplicateOp,
      },
      column
    );
    return (
      resolved.withinReplicateOp === "mean" &&
      resolved.allowAsFilter &&
      !draft.hiddenFilterColumns.includes(column)
    );
  };

  const toggleShown = (column: string, isVisualizedMeasurement: boolean) => {
    if (isVisualizedMeasurement) {
      const currentlyIncluded = isMeasurementIncluded(column);
      const nextIncluded = !currentlyIncluded;
      onChange({
        columnCalculations: buildUpdatedMeasurementCalc(column, nextIncluded),
        hiddenFilterColumns: draft.hiddenFilterColumns.filter(
          (c) => c !== column
        ),
        requiredFilterColumns: nextIncluded
          ? draft.requiredFilterColumns
          : draft.requiredFilterColumns.filter((c) => c !== column),
      });
      return;
    }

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

  const toggleRequired = (column: string, isVisualizedMeasurement: boolean) => {
    const required = draft.requiredFilterColumns.includes(column);
    if (isVisualizedMeasurement) {
      onChange({
        ...(!required
          ? { columnCalculations: buildUpdatedMeasurementCalc(column, true) }
          : {}),
        requiredFilterColumns: required
          ? draft.requiredFilterColumns.filter((c) => c !== column)
          : [...draft.requiredFilterColumns, column],
        hiddenFilterColumns: draft.hiddenFilterColumns.filter(
          (c) => c !== column
        ),
      });
      return;
    }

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
                  (
                    {
                      column,
                      attribute: attr,
                      lockedReason,
                      isVisualizedMeasurement,
                    },
                    index
                  ) => {
                    const locked = lockedReason !== null;
                    const isFirstStandard =
                      !locked &&
                      !isVisualizedMeasurement &&
                      index === firstStandardEditableIndex &&
                      index > 0;
                    const included = locked
                      ? false
                      : isVisualizedMeasurement
                        ? isMeasurementIncluded(column)
                        : !draft.hiddenFilterColumns.includes(column);
                    const hidden = !included;
                    const required =
                      included && draft.requiredFilterColumns.includes(column);
                    const hint = columnHint(column);

                    return (
                      <tr
                        key={column}
                        className={
                          locked
                            ? "bg-gray-100/75"
                            : isVisualizedMeasurement
                              ? "bg-gray-50/80 hover:bg-gray-100/60"
                              : isFirstStandard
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
                              <div className="flex items-start gap-1.5 text-xs text-gray-500">
                                <LockClosedIcon className="mt-0.5 h-3 w-3 shrink-0 text-gray-400" />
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
                                ) : lockedReason === "sole_measurement" ? (
                                  onGoToTab ? (
                                    <span>
                                      {t(
                                        "Visualized measurement · Add another visualized column in"
                                      )}{" "}
                                      <button
                                        type="button"
                                        onClick={() => onGoToTab("sampling")}
                                        className="font-medium text-primary-600 hover:text-primary-700 hover:underline focus:outline-none focus:underline"
                                      >
                                        {t("Calculation Settings")}
                                      </button>{" "}
                                      {t("to enable filtering")}
                                    </span>
                                  ) : (
                                    <span>
                                      {t(
                                        "Visualized measurement · Requires another visualized column to filter"
                                      )}
                                    </span>
                                  )
                                ) : onGoToTab ? (
                                  <span>
                                    {t("Visualized column · Set in")}{" "}
                                    <button
                                      type="button"
                                      onClick={() => onGoToTab("sampling")}
                                      className="font-medium text-primary-600 hover:text-primary-700 hover:underline focus:outline-none focus:underline"
                                    >
                                      {t("Calculation Settings")}
                                    </button>
                                  </span>
                                ) : (
                                  <span>{t("Visualized column")}</span>
                                )}
                              </div>
                            </div>
                          ) : isVisualizedMeasurement ? (
                            <div className="space-y-1">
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
                              <div className="flex items-start gap-1.5 text-xs text-gray-500">
                                <RulerHorizontalIcon className="mt-0.5 h-3 w-3 shrink-0 text-primary-600" />
                                <span>
                                  {t(
                                    "Visualized measurement · Filter applies when visualizing another column"
                                  )}
                                </span>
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
                            checked={included}
                            disabled={locked}
                            onChange={
                              locked
                                ? undefined
                                : () =>
                                    toggleShown(column, isVisualizedMeasurement)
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
                              locked
                                ? undefined
                                : () =>
                                    toggleRequired(
                                      column,
                                      isVisualizedMeasurement
                                    )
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
