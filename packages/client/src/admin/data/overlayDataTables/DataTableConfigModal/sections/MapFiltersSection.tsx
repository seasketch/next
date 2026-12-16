import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import * as Tooltip from "@radix-ui/react-tooltip";
import {
  DataTablesColumnStats,
  GeostatsAttribute,
} from "@seasketch/geostats-types";
import { isAlwaysHiddenFilterColumn } from "../../../../../dataLayers/dataTableQueryApi";
import { DataTableV2Draft } from "../draftState";
import ColumnHintTooltip from "../components/ColumnHintTooltip";
import ConfigSection from "../components/ConfigSection";
import {
  checkboxClassName,
  emptyStateClassName,
  inputClassName,
  tableCellClassName,
  tableClassName,
  tableHeadClassName,
  tableHeaderCellClassName,
  tableWrapperClassName,
} from "../components/fieldStyles";
import useColumnHints from "../components/useColumnHints";

export default function MapFiltersSection({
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
  const columnHint = useColumnHints(columnStats);

  const attrByName = useMemo(() => {
    const map = new Map<string, GeostatsAttribute>();
    if (Array.isArray(columnStats?.columns)) {
      for (const column of columnStats.columns) {
        map.set(column.attribute, column);
      }
    }
    return map;
  }, [columnStats]);

  const filterColumns = (columnStats?.columns ?? [])
    .map((column) => column.attribute)
    .filter(
      (column) =>
        !isAlwaysHiddenFilterColumn(column, draft.temporal, joinColumn) &&
        !draft.visualizationColumns.includes(column)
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
    <div className="divide-y divide-gray-200">
      <ConfigSection
        title={t("Filters offered in thematic maps")}
        description={t(
          "Users may filter rows used in calculations by the columns below. Specify which columns should be availabled as filters, and any which should be required."
        )}
      >
        {filterColumns.length === 0 ? (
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
                      {t("Name shown to map users")}
                    </th>
                    <th className={`${tableHeaderCellClassName} text-center`}>
                      {t("Offer as a filter")}
                    </th>
                    <th className={`${tableHeaderCellClassName} text-center`}>
                      {t("Required")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 bg-white">
                  {filterColumns.map((column) => {
                    const hidden = draft.hiddenFilterColumns.includes(column);
                    const required =
                      draft.requiredFilterColumns.includes(column);
                    const hint = columnHint(column);
                    return (
                      <tr key={column} className={hidden ? "bg-gray-50" : ""}>
                        <td className={tableCellClassName}>
                          <div
                            className={`break-all font-mono ${
                              hidden ? "text-gray-500" : "text-gray-900"
                            }`}
                          >
                            {column}
                          </div>
                          {hint && (
                            <ColumnHintTooltip
                              hint={hint}
                              attribute={attrByName.get(column)}
                            />
                          )}
                        </td>
                        <td className={`${tableCellClassName} w-64`}>
                          <input
                            type="text"
                            aria-label={t(
                              "Name shown to map users for {{column}}",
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
                        </td>
                        <td className={`${tableCellClassName} text-center`}>
                          <input
                            type="checkbox"
                            aria-label={t("Offer {{column}} as a filter", {
                              column,
                            })}
                            checked={!hidden}
                            onChange={() => toggleShown(column)}
                            className={checkboxClassName}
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
                            onChange={() => toggleRequired(column)}
                            className={checkboxClassName}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Tooltip.Provider>
        )}
      </ConfigSection>
    </div>
  );
}
