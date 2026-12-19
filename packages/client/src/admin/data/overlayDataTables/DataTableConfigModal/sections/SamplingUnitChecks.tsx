import { useTranslation } from "react-i18next";
import { WithinEventVaryingColumnDetail } from "@seasketch/data-tables";
import { TableIcon } from "@radix-ui/react-icons";
import { formatCount, formatShare } from "../previewInsights";

/** Same compact row-viewer button used on the multi-row examples and filter summary. */
const inspectButtonClassName =
  "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-gray-200 bg-white px-2 py-1 text-xs font-medium text-gray-700 shadow-sm transition-colors hover:border-gray-300 hover:bg-gray-50 hover:text-gray-900";

/**
 * Replicate-details columns that take more than one value inside a single
 * sampling unit, with prevalence stats and sample-row inspection. Rendered
 * inside the expanded drawer of the Column Roles `SettingsEffect` card.
 */
export default function SamplingUnitChecks({
  columns,
  details,
  unit,
  units,
  hasSpecies,
  columnHint,
  onInspectRows,
}: {
  columns: string[];
  details?: WithinEventVaryingColumnDetail[];
  unit: string;
  units: string;
  hasSpecies: boolean;
  columnHint: (column: string) => string | undefined;
  onInspectRows?: (detail: WithinEventVaryingColumnDetail) => void;
}) {
  const { t } = useTranslation("admin:data");
  if (columns.length === 0) return null;

  const detailByColumn = new Map<string, WithinEventVaryingColumnDetail>();
  for (const d of details ?? []) {
    detailByColumn.set(d.column, d);
  }

  const varianceKindLabel = (
    kind: WithinEventVaryingColumnDetail["varianceKind"]
  ): string => {
    switch (kind) {
      case "null_and_value":
        return t("blank vs value");
      case "both":
        return t("differing values and blanks");
      default:
        return t("differing values");
    }
  };

  return (
    <div>
      <p className="border-b border-gray-200 bg-gray-50/50 px-4 py-2.5 text-xs text-gray-600">
        {hasSpecies
          ? t(
              "These columns take more than one value inside at least one {{unit}}. That is often expected for notes or per-row measurements, or you can assign a different role above if a column identifies separate {{units}} or describes individual observations.",
              { unit, units }
            )
          : t(
              "These columns take more than one value inside at least one {{unit}}. That is often expected for notes or per-row measurements, or you can assign Replicate Primary Key above if a column separates {{units}}.",
              { unit, units }
            )}
      </p>
      <ul className="divide-y divide-gray-100 bg-white text-gray-900">
        {columns.map((column) => {
          const hint = columnHint(column);
          const detail = detailByColumn.get(column);
          const canInspect = Boolean(
            onInspectRows && detail && detail.samplePointers.length > 0
          );
          const share =
            detail && detail.totalReplicateCount > 0
              ? detail.varyingReplicateCount / detail.totalReplicateCount
              : null;
          return (
            <li
              key={column}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="text-sm">
                  <span className="break-all font-mono font-medium text-gray-900">
                    {column}
                  </span>
                  {hint && (
                    <span className="ml-2 text-xs text-gray-500">{hint}</span>
                  )}
                </div>
                {detail && detail.totalReplicateCount > 0 && (
                  <div className="text-xs text-gray-500">
                    {detail.varyingReplicateCount === 1
                      ? t(
                          "Varies in 1 of {{total}} {{units}} ({{pct}}) · {{kind}}",
                          {
                            total: formatCount(detail.totalReplicateCount),
                            units,
                            pct: formatShare(share),
                            kind: varianceKindLabel(detail.varianceKind),
                          }
                        )
                      : t(
                          "Varies in {{count}} of {{total}} {{units}} ({{pct}}) · {{kind}}",
                          {
                            count: formatCount(detail.varyingReplicateCount),
                            total: formatCount(detail.totalReplicateCount),
                            units,
                            pct: formatShare(share),
                            kind: varianceKindLabel(detail.varianceKind),
                          }
                        )}
                  </div>
                )}
              </div>
              {canInspect && detail && onInspectRows && (
                <button
                  type="button"
                  onClick={() => onInspectRows(detail)}
                  className={inspectButtonClassName}
                >
                  <TableIcon className="h-3.5 w-3.5 text-gray-500" />
                  <span>{t("Show sample rows")}</span>
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
