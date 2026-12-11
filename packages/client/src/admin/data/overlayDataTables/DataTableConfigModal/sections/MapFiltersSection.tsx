import { useTranslation } from "react-i18next";
import { DataTablesColumnStats } from "@seasketch/geostats-types";
import { isAlwaysHiddenFilterColumn } from "../../../../../dataLayers/dataTableQueryApi";
import {
  DataTableV2Draft,
  shortPluralUnitLabel,
  shortSingularUnitLabel,
} from "../draftState";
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

  const unit = shortSingularUnitLabel(
    draft.replicateLabel,
    draft.replicateLabelCustom
  );
  const units = shortPluralUnitLabel(
    draft.replicateLabel,
    draft.replicateLabelCustom
  );

  const filterColumns = (columnStats?.columns ?? [])
    .map((column) => column.attribute)
    .filter(
      (column) =>
        !isAlwaysHiddenFilterColumn(column, draft.temporal, joinColumn) &&
        !draft.visualizationColumns.includes(column)
    );

  const effectOfFiltering = (column: string) => {
    if (draft.subjectColumn && column === draft.subjectColumn) {
      return t("Chooses the species");
    }
    if (draft.observationDetailColumns.includes(column)) {
      return t("Narrows what is counted in each {{unit}}", { unit });
    }
    return t("Chooses which {{units}} are used", { units });
  };

  const toggleShown = (column: string) => {
    const hidden = draft.hiddenFilterColumns.includes(column);
    onChange({
      hiddenFilterColumns: hidden
        ? draft.hiddenFilterColumns.filter((c) => c !== column)
        : [...draft.hiddenFilterColumns, column],
      // A filter that is always applied cannot also be hidden.
      requiredFilterColumns: hidden
        ? draft.requiredFilterColumns
        : draft.requiredFilterColumns.filter((c) => c !== column),
    });
  };

  const toggleAlwaysApplied = (column: string) => {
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
        title={t("Filters offered to map users")}
        description={t(
          "Map users can narrow the data by the columns below. Choose which columns to offer and what to call them."
        )}
      >
        <dl className="max-w-3xl space-y-2 text-sm text-gray-500">
          <div>
            <dt className="inline font-medium text-gray-700">
              {t("Offer as a filter.")}
            </dt>{" "}
            <dd className="inline">
              {t(
                "Turn this off for columns map users should not see, such as internal IDs or notes."
              )}
            </dd>
          </div>
          <div>
            <dt className="inline font-medium text-gray-700">
              {t("Always applied.")}
            </dt>{" "}
            <dd className="inline">
              {t(
                "The filter is on from the start and map users can change its value but cannot remove it. Text columns start on their first value. Use this when values must never be combined, such as survey methods that are not comparable."
              )}
            </dd>
          </div>
        </dl>

        {filterColumns.length === 0 ? (
          <div className={emptyStateClassName}>
            {t("This table has no columns that can be used as filters.")}
          </div>
        ) : (
          <div className={tableWrapperClassName}>
            <table className={tableClassName}>
              <thead className={tableHeadClassName}>
                <tr>
                  <th className={tableHeaderCellClassName}>{t("Column")}</th>
                  <th className={tableHeaderCellClassName}>
                    {t("What filtering does")}
                  </th>
                  <th className={tableHeaderCellClassName}>
                    {t("Name shown to map users")}
                  </th>
                  <th className={`${tableHeaderCellClassName} text-center`}>
                    {t("Offer as a filter")}
                  </th>
                  <th className={`${tableHeaderCellClassName} text-center`}>
                    {t("Always applied")}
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
                          <div className="text-xs text-gray-500">{hint}</div>
                        )}
                      </td>
                      <td className={`${tableCellClassName} text-gray-600`}>
                        {effectOfFiltering(column)}
                      </td>
                      <td className={`${tableCellClassName} w-64`}>
                        <input
                          type="text"
                          aria-label={t("Name shown to map users for {{column}}", {
                            column,
                          })}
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
                          aria-label={t("Always apply a filter on {{column}}", {
                            column,
                          })}
                          checked={required}
                          disabled={hidden}
                          onChange={() => toggleAlwaysApplied(column)}
                          className={checkboxClassName}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </ConfigSection>
    </div>
  );
}
