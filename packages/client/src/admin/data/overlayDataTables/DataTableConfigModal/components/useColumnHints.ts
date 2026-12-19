import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { DataTablesColumnStats } from "@seasketch/geostats-types";
import { formatColumnRange } from "../previewInsights";

/**
 * Short description of what a column holds (value range for numbers, number
 * of distinct values otherwise) so admins can recognize columns by content
 * as well as by name.
 */
export default function useColumnHints(
  columnStats?: DataTablesColumnStats
): (column: string) => string | undefined {
  const { t } = useTranslation("admin:data");

  const byName = useMemo(() => {
    const map = new Map<string, DataTablesColumnStats["columns"][number]>();
    if (Array.isArray(columnStats?.columns)) {
      for (const column of columnStats.columns) {
        map.set(column.attribute, column);
      }
    }
    return map;
  }, [columnStats]);

  return useCallback(
    (column: string) => {
      const attr = byName.get(column);
      if (!attr) return undefined;
      if (attr.type === "null" || attr.count === 0) {
        return t("All null");
      }
      if (
        attr.type === "number" &&
        typeof attr.min === "number" &&
        typeof attr.max === "number"
      ) {
        return t("{{min}} to {{max}}", formatColumnRange(attr.min, attr.max));
      }
      if (typeof attr.countDistinct === "number" && attr.countDistinct > 0) {
        return attr.countDistinct === 1
          ? t("1 value")
          : t("{{n}} values", {
              n: attr.countDistinct.toLocaleString(),
            });
      }
      return undefined;
    },
    [byName, t]
  );
}
