import { useEffect, useState } from "react";
import { OrganismCatalogRow } from "@seasketch/geostats-types";
import { isOrganismPreviewPayload } from "../../dataTableOrganismForm";

/** Read the last classification on demand and keep it across Review facets. */
export default function useReviewCatalog(
  active: boolean,
  column: string | null | undefined,
  url?: string | null,
  revision?: number | null
) {
  const [result, setResult] = useState<{
    url: string;
    revision?: number | null;
    column: string;
    rows: Map<string, OrganismCatalogRow> | null;
  }>();
  const current =
    result &&
    result.url === url &&
    result.revision === revision &&
    result.column === column
      ? result
      : undefined;

  useEffect(() => {
    if (!active || !url || !column || current) return;
    const controller = new AbortController();
    const load = async () => {
      const response = await fetch(url, {
        signal: controller.signal,
        cache: "no-store",
      });
      if (!response.ok) return null;
      const data: unknown = await response.json();
      if (!isOrganismPreviewPayload(data) || data.column !== column)
        return null;
      return new Map(data.rows.map((row) => [row.value, row]));
    };
    load()
      .catch(() => null)
      .then((rows) => {
        if (!controller.signal.aborted)
          setResult({ url, revision, column, rows });
      });
    return () => controller.abort();
  }, [active, column, url, revision, current]);

  return {
    catalog: current?.rows ?? undefined,
    loading: Boolean(active && url && column && !current),
    failed: current?.rows === null,
  };
}
