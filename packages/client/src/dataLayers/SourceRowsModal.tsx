import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeftIcon, ChevronRightIcon } from "@radix-ui/react-icons";
import { SourceRowPointer } from "@seasketch/data-tables";
import Modal from "../components/Modal";
import SourceRowsTable, {
  LocalSourceRowsData,
  SourceRowsTableMeta,
} from "./SourceRowsTable";

/**
 * Reusable inspector modal for raw rows from `source.parquet` (or an in-memory
 * CSV table via `localData`) addressed by `SourceRowPointer`s. Delegates row
 * loading, GitHub-diff-style gap indicators, and partial context expansion
 * directly to `SourceRowsTable`.
 */
export default function SourceRowsModal({
  title,
  description,
  sourceRowsUrl,
  accessToken,
  localData,
  pointers,
  initialPointerIndex = 0,
  priorityColumns,
  onRequestClose,
}: {
  title: string;
  description?: string;
  sourceRowsUrl?: string;
  accessToken?: string | null;
  localData?: LocalSourceRowsData;
  pointers: SourceRowPointer[];
  initialPointerIndex?: number;
  priorityColumns?: string[];
  onRequestClose: () => void;
}) {
  const { t } = useTranslation("admin:data");
  const [activeIdx, setActiveIdx] = useState(() =>
    Math.min(Math.max(0, initialPointerIndex), Math.max(0, pointers.length - 1))
  );
  const [meta, setMeta] = useState<SourceRowsTableMeta | null>(null);

  const safeActiveIdx = Math.min(activeIdx, Math.max(0, pointers.length - 1));
  const activePointer = pointers[safeActiveIdx] ?? null;

  const toolbarLeft = useMemo(() => {
    if (!activePointer) return null;
    if (!activePointer.label && !activePointer.summary) return null;
    return (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        {activePointer.label && (
          <span className="break-all font-mono font-medium text-gray-900">
            {activePointer.label}
          </span>
        )}
        {activePointer.summary && pointers.length <= 1 && (
          <span className="rounded bg-amber-100/80 px-1.5 py-0.5 font-mono text-[11px] font-medium text-amber-900">
            {activePointer.summary}
          </span>
        )}
      </div>
    );
  }, [activePointer, pointers.length]);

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
      footerContent={
        meta ? (
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500 sm:pl-3">
            <span>
              {t("{{total}} rows in source file", {
                total: meta.totalRows.toLocaleString(),
              })}
            </span>
            {meta.rowGroups && meta.rowGroups.total > 0 && (
              <span>
                {t("Read {{scanned}} of {{total}} row groups", {
                  scanned: meta.rowGroups.scanned,
                  total: meta.rowGroups.total,
                })}
              </span>
            )}
            {typeof meta.timing?.totalMs === "number" && (
              <span className="tabular-nums">
                {t("{{ms}} ms", { ms: Math.round(meta.timing.totalMs) })}
              </span>
            )}
          </div>
        ) : undefined
      }
    >
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden px-6 py-4">
        {description && <p className="text-sm text-gray-600">{description}</p>}

        {pointers.length > 1 && pointers.length <= 6 && (
          <div className="flex flex-wrap items-center gap-2">
            {pointers.map((ptr, idx) => {
              const selected = idx === safeActiveIdx;
              return (
                <button
                  key={`${ptr.label ?? idx}-${idx}`}
                  type="button"
                  onClick={() => setActiveIdx(idx)}
                  className={`rounded-md border px-2.5 py-1 text-left text-xs transition-colors ${
                    selected
                      ? "border-primary-500 bg-primary-50 text-primary-900 ring-1 ring-primary-500"
                      : "border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
                  }`}
                >
                  <span className="font-medium">
                    {t("Example {{n}}", { n: idx + 1 })}
                  </span>
                  {ptr.summary && (
                    <span className="ml-1.5 font-mono text-gray-500">
                      {ptr.summary}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {pointers.length > 6 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-gray-200 bg-gray-50 px-3 py-1.5 text-xs">
            <div className="flex items-center gap-2">
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  disabled={safeActiveIdx === 0}
                  onClick={() => setActiveIdx((i) => Math.max(0, i - 1))}
                  className="inline-flex items-center gap-0.5 rounded border border-gray-300 bg-white px-2 py-0.5 font-medium text-gray-700 shadow-sm hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronLeftIcon className="h-3.5 w-3.5" />
                  <span>{t("Previous")}</span>
                </button>
                <button
                  type="button"
                  disabled={safeActiveIdx >= pointers.length - 1}
                  onClick={() =>
                    setActiveIdx((i) => Math.min(pointers.length - 1, i + 1))
                  }
                  className="inline-flex items-center gap-0.5 rounded border border-gray-300 bg-white px-2 py-0.5 font-medium text-gray-700 shadow-sm hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <span>{t("Next")}</span>
                  <ChevronRightIcon className="h-3.5 w-3.5" />
                </button>
              </div>
              <span className="font-medium tabular-nums text-gray-700">
                {t("Example {{current}} of {{total}}", {
                  current: safeActiveIdx + 1,
                  total: pointers.length,
                })}
              </span>
            </div>
            {activePointer?.summary && (
              <span className="font-mono text-gray-600">
                {activePointer.summary}
              </span>
            )}
          </div>
        )}

        <SourceRowsTable
          sourceRowsUrl={sourceRowsUrl}
          accessToken={accessToken}
          localData={localData}
          parquetRows={activePointer?.parquetRows}
          sourceRows={
            activePointer && activePointer.parquetRows.length === 0
              ? activePointer.sourceRows
              : undefined
          }
          highlightColumns={activePointer?.highlightColumns}
          priorityColumns={priorityColumns}
          totalMatchingRows={activePointer?.totalMatchingRows}
          toolbarLeft={toolbarLeft}
          onMetadataChange={setMeta}
        />
      </div>
    </Modal>
  );
}
