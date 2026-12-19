import { useTranslation } from "react-i18next";
import { GeostatsAttribute } from "@seasketch/geostats-types";
import { formatCount, formatShare } from "../previewInsights";
import { ColumnNullStats } from "../sections/columnRoleMetadata";

export const HIGH_NULL_SHARE_WARNING_THRESHOLD = 0.2;

/**
 * Compact monospace type chip (`num`, `text`, `bool`, `null`) shared across
 * Column Roles and Available Filters tables.
 */
export function ColumnTypeChip({ type }: { type: GeostatsAttribute["type"] }) {
  const { t } = useTranslation("admin:data");
  let label: string;
  switch (type) {
    case "number":
      label = t("num");
      break;
    case "boolean":
      label = t("bool");
      break;
    case "null":
      label = t("null");
      break;
    default:
      label = t("text");
      break;
  }
  return (
    <span className="inline-flex shrink-0 items-center rounded bg-gray-100 px-1.5 py-0.5 font-mono text-xs text-gray-500">
      {label}
    </span>
  );
}

/**
 * Compact null-share badge (`X% nulls`) with an amber warning treatment when
 * more than 20% of rows are blank/null.
 */
export function ColumnNullBadge({
  nullStats,
}: {
  nullStats: ColumnNullStats | null;
}) {
  const { t } = useTranslation("admin:data");
  if (!nullStats || !nullStats.hasNulls) return null;

  const pct = formatShare(nullStats.nullShare);
  const isWarning = nullStats.nullShare > HIGH_NULL_SHARE_WARNING_THRESHOLD;
  return (
    <span
      title={t("{{nulls}} of {{total}} rows are blank/null", {
        nulls: formatCount(nullStats.nullCount),
        total: formatCount(nullStats.totalCount),
      })}
      className={
        isWarning
          ? "inline-flex shrink-0 items-center rounded bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800 ring-1 ring-inset ring-amber-200"
          : "inline-flex shrink-0 items-center rounded bg-gray-100 px-2 py-0.5 text-xs text-gray-600"
      }
    >
      {t("{{pct}} nulls", { pct })}
    </span>
  );
}
