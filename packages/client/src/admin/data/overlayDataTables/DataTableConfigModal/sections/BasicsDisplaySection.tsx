import { useTranslation } from "react-i18next";
import { DataTablesColumnStats } from "@seasketch/geostats-types";
import { DownloadIcon } from "@heroicons/react/outline";
import {
  isAlwaysHiddenFilterColumn,
  isInternalWhenColumn,
} from "../../../../../dataLayers/dataTableQueryApi";
import { numericColumnNames } from "../../../../../dataLayers/useDataTableColumnStats";
import { DataTableV2Draft } from "../draftState";

export default function BasicsDisplaySection({
  draft,
  onChange,
  joinColumn,
  columnStats,
  originalCsvHref,
  sourceCsvFilename,
}: {
  draft: DataTableV2Draft;
  onChange: (patch: Partial<DataTableV2Draft>) => void;
  joinColumn: string;
  columnStats?: DataTablesColumnStats;
  originalCsvHref?: string | null;
  sourceCsvFilename?: string | null;
}) {
  const { t } = useTranslation("admin:data");

  const allColumns = (columnStats?.columns ?? [])
    .map((c) => c.attribute)
    .filter((c) => !isInternalWhenColumn(c));
  const numericCandidates = numericColumnNames(columnStats).filter(
    (c) => c !== joinColumn && !isInternalWhenColumn(c)
  );
  const filterableColumns = allColumns.filter(
    (c) =>
      c !== joinColumn &&
      !isAlwaysHiddenFilterColumn(c) &&
      !draft.visualizationColumns.includes(c)
  );

  const toggleVisCol = (col: string) => {
    const exists = draft.visualizationColumns.includes(col);
    const next = exists
      ? draft.visualizationColumns.filter((c) => c !== col)
      : [...draft.visualizationColumns, col];
    onChange({ visualizationColumns: next });
  };

  const toggleHidden = (col: string) => {
    const hidden = draft.hiddenFilterColumns.includes(col);
    const nextHidden = hidden
      ? draft.hiddenFilterColumns.filter((c) => c !== col)
      : [...draft.hiddenFilterColumns, col];
    const nextRequired = hidden
      ? draft.requiredFilterColumns
      : draft.requiredFilterColumns.filter((c) => c !== col);
    onChange({
      hiddenFilterColumns: nextHidden,
      requiredFilterColumns: nextRequired,
    });
  };

  const toggleRequired = (col: string) => {
    const req = draft.requiredFilterColumns.includes(col);
    const nextRequired = req
      ? draft.requiredFilterColumns.filter((c) => c !== col)
      : [...draft.requiredFilterColumns, col];
    const nextHidden = req
      ? draft.hiddenFilterColumns
      : draft.hiddenFilterColumns.filter((c) => c !== col);
    onChange({
      requiredFilterColumns: nextRequired,
      hiddenFilterColumns: nextHidden,
    });
  };

  return (
    <div className="space-y-5">
      {/* Name & Description */}
      <div className="grid grid-cols-1 gap-3">
        <div>
          <label className="block text-xs font-semibold text-gray-800 mb-1">
            {t("Table name")}
          </label>
          <input
            type="text"
            value={draft.name}
            onChange={(e) => onChange({ name: e.target.value })}
            className="w-full rounded-md border-gray-300 text-sm shadow-sm focus:border-primary-500 focus:ring-primary-500"
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-gray-800 mb-1">
            {t("Description (optional)")}
          </label>
          <textarea
            rows={2}
            maxLength={200}
            value={draft.description}
            onChange={(e) => onChange({ description: e.target.value })}
            placeholder={t(
              "Short summary shown to map users in the legend and table picker…"
            )}
            className="w-full rounded-md border-gray-300 text-sm shadow-sm focus:border-primary-500 focus:ring-primary-500"
          />
        </div>
      </div>

      {/* Original CSV download */}
      {sourceCsvFilename && originalCsvHref && (
        <div className="flex items-center justify-between rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-xs">
          <div>
            <div className="font-medium text-gray-800">
              {t("Original uploaded file")}
            </div>
            <div className="font-mono text-[11px] text-gray-500">
              {sourceCsvFilename}
            </div>
          </div>
          <a
            href={originalCsvHref}
            download={sourceCsvFilename}
            className="inline-flex items-center gap-1.5 rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
          >
            <DownloadIcon className="h-3.5 w-3.5" />
            <span>{t("Download original CSV")}</span>
          </a>
        </div>
      )}

      {/* Measurement columns */}
      <div className="space-y-2">
        <div>
          <div className="text-xs font-semibold text-gray-800">
            {t("Measurement columns")}
          </div>
          <p className="text-xs text-gray-500">
            {t(
              "Choose which numeric columns map users can visualize (for example count, biomass, percent cover, or size)."
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {numericCandidates.map((col) => {
            const checked = draft.visualizationColumns.includes(col);
            return (
              <button
                key={col}
                type="button"
                onClick={() => toggleVisCol(col)}
                className={`rounded-md border px-2.5 py-1 text-xs font-mono transition-colors ${
                  checked
                    ? "border-primary-500 bg-primary-50 text-primary-900 font-medium"
                    : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
                }`}
              >
                {col}
              </button>
            );
          })}
          {numericCandidates.length === 0 && (
            <span className="text-xs text-gray-400">
              {t("No numeric columns detected.")}
            </span>
          )}
        </div>
      </div>

      {/* Filter visibility, labels & required filters */}
      <div className="space-y-2">
        <div>
          <div className="text-xs font-semibold text-gray-800">
            {t("Map filters & display labels")}
          </div>
          <p className="text-xs text-gray-500">
            {t(
              "Control which columns appear as map filters, rename technical column names for end users, or require a selection before displaying values."
            )}
          </p>
        </div>
        {filterableColumns.length > 0 ? (
          <div className="max-h-64 overflow-y-auto rounded-md border border-gray-200">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-gray-50 border-b border-gray-200 text-[11px] text-gray-600">
                <tr>
                  <th className="py-1.5 px-2.5">{t("Column")}</th>
                  <th className="py-1.5 px-2">{t("Display label")}</th>
                  <th className="py-1.5 px-2 text-center">{t("Visible")}</th>
                  <th className="py-1.5 px-2 text-center">{t("Required")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {filterableColumns.map((col) => {
                  const hidden = draft.hiddenFilterColumns.includes(col);
                  const required = draft.requiredFilterColumns.includes(col);
                  return (
                    <tr key={col} className="hover:bg-gray-50">
                      <td className="py-1.5 px-2.5 font-mono text-gray-800">
                        {col}
                      </td>
                      <td className="py-1 px-2">
                        <input
                          type="text"
                          value={draft.filterColumnLabels[col] ?? ""}
                          placeholder={col}
                          onChange={(e) =>
                            onChange({
                              filterColumnLabels: {
                                ...draft.filterColumnLabels,
                                [col]: e.target.value,
                              },
                            })
                          }
                          className="w-full rounded border-gray-200 py-0.5 px-1.5 text-xs"
                        />
                      </td>
                      <td className="py-1.5 px-2 text-center">
                        <input
                          type="checkbox"
                          checked={!hidden}
                          onChange={() => toggleHidden(col)}
                          className="rounded border-gray-300 text-primary-600"
                        />
                      </td>
                      <td className="py-1.5 px-2 text-center">
                        <input
                          type="checkbox"
                          checked={required}
                          disabled={hidden}
                          onChange={() => toggleRequired(col)}
                          className="rounded border-gray-300 text-primary-600 disabled:opacity-40"
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="text-xs text-gray-400">
            {t("No filter columns available.")}
          </div>
        )}
      </div>
    </div>
  );
}
