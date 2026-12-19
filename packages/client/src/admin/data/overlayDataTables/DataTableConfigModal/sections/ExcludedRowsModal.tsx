import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeftIcon, ChevronRightIcon } from "@radix-ui/react-icons";
import {
  ExclusionRule,
  isExcludedSourceRowsPage,
} from "@seasketch/data-tables";
import Modal from "../../../../../components/Modal";
import Spinner from "../../../../../components/Spinner";
import { useOverlayDataTableExcludedRowsQuery } from "../../../../../generated/graphql";
import SourceRowsTable from "../../../../../dataLayers/SourceRowsTable";

/**
 * One page has to fit in a single `/source-rows` request (max 500 ordinals).
 * 200 keeps the table usable while still covering a contiguous block of
 * filtered rows without another round trip.
 */
const PAGE_SIZE = 200;

const pagerButtonClassName =
  "inline-flex items-center gap-0.5 rounded border border-gray-300 bg-white px-2 py-0.5 font-medium text-gray-700 shadow-sm hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-40";

/**
 * Shows every raw row matched by the given exclusion rules, in file order.
 *
 * Which rows match is resolved by `overlayDataTableExcludedRows` when this
 * opens. The reusable row viewer then loads those rows and the gaps around
 * them from `/source-rows`. Ordinals are not taken from diagnostics.
 */
export default function ExcludedRowsModal({
  title,
  tableId,
  rules,
  sourceRowsUrl,
  accessToken,
  priorityColumns,
  onRequestClose,
}: {
  title: string;
  tableId: number;
  rules: ExclusionRule[];
  sourceRowsUrl: string;
  accessToken?: string | null;
  priorityColumns?: string[];
  onRequestClose: () => void;
}) {
  const { t } = useTranslation("admin:data");
  const [offset, setOffset] = useState(0);
  const [knownTotal, setKnownTotal] = useState(0);

  const rulesKey = useMemo(() => JSON.stringify(rules), [rules]);
  useEffect(() => {
    setOffset(0);
    setKnownTotal(0);
  }, [rulesKey]);

  const highlightColumns = useMemo(() => {
    const columns: string[] = [];
    const seen = new Set<string>();
    for (const rule of rules) {
      for (const condition of rule.conditions) {
        if (!condition.column || seen.has(condition.column)) continue;
        seen.add(condition.column);
        columns.push(condition.column);
      }
    }
    return columns;
  }, [rules]);

  const { data, loading, error } = useOverlayDataTableExcludedRowsQuery({
    variables: {
      tableId,
      rules,
      offset,
      limit: PAGE_SIZE,
    },
    fetchPolicy: "cache-first",
  });

  const page = useMemo(() => {
    const raw = data?.overlayDataTableExcludedRows;
    if (!isExcludedSourceRowsPage(raw)) return null;
    if (raw.offset !== offset) return null;
    return raw;
  }, [data, offset]);

  useEffect(() => {
    if (page) setKnownTotal(page.total);
  }, [page]);

  const parquetRows = useMemo(
    () => page?.rows.map((row) => row.parquetRow) ?? [],
    [page]
  );

  const total = page?.total ?? knownTotal;
  const shown = page?.rows.length ?? 0;
  const rangeStart = offset + 1;
  const rangeEnd = page
    ? offset + shown
    : Math.min(offset + PAGE_SIZE, total);
  const hasPrev = offset > 0;
  const hasNext = page ? page.hasMore : offset + PAGE_SIZE < total;
  const waiting = !page && !error;
  const showPager = total > PAGE_SIZE;

  return (
    <Modal
      tipyTop
      scrollable
      panelClassName="!max-w-6xl !w-[95vw] h-[88vh] flex flex-col"
      bodyClassName="flex-1 min-h-0 flex flex-col overflow-hidden"
      onRequestClose={onRequestClose}
      title={title}
      footer={[
        {
          label: t("Close"),
          onClick: onRequestClose,
        },
      ]}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden px-6 py-4">
        {showPager ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-gray-200 bg-gray-50 px-3 py-1.5 text-xs">
            <div className="flex items-center gap-2">
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  disabled={!hasPrev || loading}
                  onClick={() =>
                    setOffset((current) => Math.max(0, current - PAGE_SIZE))
                  }
                  className={pagerButtonClassName}
                >
                  <ChevronLeftIcon className="h-3.5 w-3.5" />
                  <span>{t("Previous")}</span>
                </button>
                <button
                  type="button"
                  disabled={!hasNext || loading}
                  onClick={() => setOffset((current) => current + PAGE_SIZE)}
                  className={pagerButtonClassName}
                >
                  <span>{t("Next")}</span>
                  <ChevronRightIcon className="h-3.5 w-3.5" />
                </button>
              </div>
              <span className="inline-flex items-center gap-1.5 font-medium tabular-nums text-gray-700">
                {loading && <Spinner mini />}
                <span>
                  {t("Rows {{start}}–{{end}} of {{total}}", {
                    start: rangeStart.toLocaleString(),
                    end: rangeEnd.toLocaleString(),
                    total: total.toLocaleString(),
                  })}
                </span>
              </span>
            </div>
          </div>
        ) : null}

        {error ? (
          <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            {t("Could not list left-out rows ({{error}})", {
              error: error.message,
            })}
          </div>
        ) : waiting ? (
          <div className="flex flex-1 items-center justify-center gap-2 rounded-md border border-gray-200 bg-white py-12 text-sm text-gray-500">
            <Spinner />
            <span>{t("Finding left-out rows…")}</span>
          </div>
        ) : page && shown === 0 ? (
          <div className="flex flex-1 items-center justify-center rounded-md border border-gray-200 bg-gray-50 px-4 py-6 text-center text-sm text-gray-500">
            {t("These rules do not match any rows in the file.")}
          </div>
        ) : (
          <SourceRowsTable
            key={`${rulesKey}:${offset}`}
            sourceRowsUrl={sourceRowsUrl}
            accessToken={accessToken}
            parquetRows={parquetRows}
            highlightColumns={
              page && page.highlightColumns.length > 0
                ? page.highlightColumns
                : highlightColumns
            }
            priorityColumns={priorityColumns}
            totalMatchingRows={total}
          />
        )}
      </div>
    </Modal>
  );
}
