import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { RulerHorizontalIcon } from "@radix-ui/react-icons";
import { resolveValueColumnCalculation } from "@seasketch/data-tables";
import { DataTablesColumnStats } from "@seasketch/geostats-types";
import { DataTableV2Draft } from "../../draftState";
import ConfigSection from "../../components/ConfigSection";
import { emptyStateClassName } from "../../components/fieldStyles";
import { ConfigTab } from "../../previewInsights";
import { FiveTallyIcon } from "../ColumnRolesTable";

export interface DefaultValueColumnSectionProps {
  draft: DataTableV2Draft;
  onChange: (patch: Partial<DataTableV2Draft>) => void;
  columnStats?: DataTablesColumnStats;
  onGoToTab?: (tab: ConfigTab) => void;
}

/**
 * Lets admins pick which configured Value Column is selected by default when a
 * user enables this data table on a proportional symbol map.
 */
export default function DefaultValueColumnSection({
  draft,
  onChange,
  columnStats,
  onGoToTab,
}: DefaultValueColumnSectionProps) {
  const { t } = useTranslation("admin:data");

  // Keep radio rows in original CSV column order so picking a new default
  // never causes rows to jump around.
  const orderedValueColumns = useMemo(() => {
    const selected = new Set(draft.visualizationColumns);
    const ordered: string[] = [];
    for (const col of columnStats?.columns ?? []) {
      if (selected.has(col.attribute)) {
        ordered.push(col.attribute);
        selected.delete(col.attribute);
      }
    }
    for (const col of draft.visualizationColumns) {
      if (selected.has(col)) {
        ordered.push(col);
      }
    }
    return ordered;
  }, [columnStats, draft.visualizationColumns]);

  const defaultColumn = draft.visualizationColumns[0] ?? null;

  const handleSelectDefault = (column: string) => {
    if (defaultColumn === column) return;
    const nextViz = [
      column,
      ...draft.visualizationColumns.filter((c) => c !== column),
    ];
    const primaryOp =
      draft.columnCalculations[column]?.withinReplicateOp ??
      draft.withinReplicateOp;
    onChange({
      visualizationColumns: nextViz,
      withinReplicateOp: primaryOp,
    });
  };

  return (
    <ConfigSection
      title={t("Default value column")}
      description={t(
        "Choose which value column is shown on the map by default when a user activates this table. Users can switch between configured value columns from the legend."
      )}
    >
      {orderedValueColumns.length === 0 ? (
        <div className={emptyStateClassName}>
          {onGoToTab ? (
            <span>
              {t("No value columns configured yet.")}{" "}
              <button
                type="button"
                onClick={() => onGoToTab("sampling")}
                className="font-medium text-primary-600 hover:text-primary-700 hover:underline focus:outline-none focus:underline"
              >
                {t("Configure in Calculation Settings")}
              </button>
            </span>
          ) : (
            t("No value columns configured yet.")
          )}
        </div>
      ) : (
        <div
          role="radiogroup"
          aria-label={t("Default value column on map")}
          className="divide-y divide-gray-200 overflow-hidden rounded-md border border-gray-200 bg-white"
        >
          {orderedValueColumns.map((column) => {
            const isSelected = defaultColumn === column;
            const customLabel = draft.filterColumnLabels[column]?.trim();
            const resolved = resolveValueColumnCalculation(draft, column);
            const isMeasurement = resolved.withinReplicateOp === "mean";
            const metricSummary = isMeasurement
              ? resolved.weightColumn
                ? t("Measurement · weighted by {{weight}}", {
                    weight: resolved.weightColumn,
                  })
                : t("Measurement · averaged")
              : t("Quantity · summed");

            return (
              <label
                key={column}
                className={`flex cursor-pointer items-center gap-3 px-3.5 py-2.5 text-sm transition-colors ${
                  isSelected
                    ? "bg-primary-50/40"
                    : "bg-white hover:bg-gray-50/70"
                }`}
              >
                <input
                  type="radio"
                  name="default-value-column"
                  value={column}
                  checked={isSelected}
                  onChange={() => handleSelectDefault(column)}
                  className="h-4 w-4 shrink-0 border-gray-300 text-primary-600 focus:ring-primary-500"
                />
                {isMeasurement ? (
                  <RulerHorizontalIcon
                    className="h-4 w-4 shrink-0 text-primary-600"
                    aria-hidden="true"
                  />
                ) : (
                  <FiveTallyIcon className="h-4 w-4 shrink-0 text-primary-600" />
                )}
                <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  {customLabel && customLabel !== column ? (
                    <>
                      <span className="font-medium text-gray-900">
                        {customLabel}
                      </span>
                      <span className="font-mono text-xs text-gray-500">
                        {column}
                      </span>
                    </>
                  ) : (
                    <span className="font-mono font-medium text-gray-900">
                      {column}
                    </span>
                  )}
                </div>
                <span className="shrink-0 text-xs text-gray-500">
                  {metricSummary}
                </span>
              </label>
            );
          })}
        </div>
      )}
    </ConfigSection>
  );
}
