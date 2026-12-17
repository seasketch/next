import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  EnterFullScreenIcon,
} from "@radix-ui/react-icons";
import { OrganismRoles, rolesForColumn } from "@seasketch/geostats-types";
import SourceRowsModal from "../../../../../dataLayers/SourceRowsModal";
import SourceRowsTable, {
  LocalSourceRowsData,
} from "../../../../../dataLayers/SourceRowsTable";
import { TaxonTableMatchDiagnostics } from "../../dataTableOrganismForm";
import { formatCount } from "../previewInsights";

interface TaxonConflictInspectorProps {
  matchDiagnostics: TaxonTableMatchDiagnostics;
  classHeaders: string[];
  classRows: Array<Record<string, string>>;
  roles: OrganismRoles;
  onOpenColumnRoles?: () => void;
}

/**
 * Interactive inspector rendered inside the Taxonomic Table duplicate-conflicts
 * warning disclosure. Breaks conflicts down by assigned column, lets admins
 * filter to codes used in the current Data Table, and embeds `SourceRowsTable`
 * directly over the in-memory CSV so duplicate rows can be compared in context.
 */
export default function TaxonConflictInspector({
  matchDiagnostics,
  classHeaders,
  classRows,
  roles,
  onOpenColumnRoles,
}: TaxonConflictInspectorProps) {
  const { t } = useTranslation("admin:data");

  const [selectedColumn, setSelectedColumn] = useState<string | null>(null);
  const [usedOnly, setUsedOnly] = useState(false);
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const [fullViewOpen, setFullViewOpen] = useState(false);

  const totalConflicts = matchDiagnostics.conflictingDuplicates.length;
  const usedConflicts = matchDiagnostics.usedConflictingDuplicateCount;
  const showUsedToggle = usedConflicts > 0 && usedConflicts < totalConflicts;
  const effectiveUsedOnly = showUsedToggle && usedOnly;

  const scopeFilteredDuplicates = useMemo(() => {
    if (!effectiveUsedOnly) return matchDiagnostics.conflictingDuplicates;
    return matchDiagnostics.conflictingDuplicates.filter(
      (item) => item.usedInDataTable
    );
  }, [matchDiagnostics.conflictingDuplicates, effectiveUsedOnly]);

  const columnChips = useMemo(() => {
    return matchDiagnostics.conflictingColumnsSummary
      .map((item) => ({
        column: item.column,
        count: effectiveUsedOnly ? item.usedCodeCount : item.codeCount,
      }))
      .filter((item) => item.count > 0);
  }, [matchDiagnostics.conflictingColumnsSummary, effectiveUsedOnly]);

  const activeColumn = useMemo(() => {
    if (!selectedColumn) return null;
    return columnChips.some((c) => c.column === selectedColumn)
      ? selectedColumn
      : null;
  }, [selectedColumn, columnChips]);

  const filteredDuplicates = useMemo(() => {
    if (!activeColumn) return scopeFilteredDuplicates;
    return scopeFilteredDuplicates.filter((item) =>
      item.conflictingColumns.includes(activeColumn)
    );
  }, [scopeFilteredDuplicates, activeColumn]);

  const activeIndex = useMemo(() => {
    if (filteredDuplicates.length === 0) return -1;
    if (selectedCode) {
      const found = filteredDuplicates.findIndex(
        (item) => item.code === selectedCode
      );
      if (found >= 0) return found;
    }
    return 0;
  }, [filteredDuplicates, selectedCode]);

  const activeConflict =
    activeIndex >= 0 ? filteredDuplicates[activeIndex] : null;

  const localData: LocalSourceRowsData = useMemo(
    () => ({
      columns:
        classHeaders.length > 0
          ? classHeaders
          : classRows[0]
            ? Object.keys(classRows[0])
            : [],
      rows: classRows,
      headerLineCount: 1,
    }),
    [classHeaders, classRows]
  );

  const highlightColumns = useMemo(() => {
    if (!activeConflict) return [matchDiagnostics.joinColumn];
    const diffCols = activeColumn
      ? [
          activeColumn,
          ...activeConflict.conflictingColumns.filter(
            (c) => c !== activeColumn
          ),
        ]
      : activeConflict.conflictingColumns;
    return [matchDiagnostics.joinColumn, ...diffCols];
  }, [activeConflict, activeColumn, matchDiagnostics.joinColumn]);

  const priorityColumns = useMemo(() => {
    return localData.columns.filter(
      (col) =>
        col !== matchDiagnostics.joinColumn &&
        rolesForColumn(roles, col).length > 0
    );
  }, [localData.columns, matchDiagnostics.joinColumn, roles]);

  const handleSelectOffset = (delta: number) => {
    if (filteredDuplicates.length === 0) return;
    const nextIdx =
      (activeIndex + delta + filteredDuplicates.length) %
      filteredDuplicates.length;
    setSelectedCode(filteredDuplicates[nextIdx].code);
  };

  const fullViewPointers = useMemo(() => {
    if (!activeConflict) return [];
    return [
      {
        label: activeConflict.code,
        summary: activeConflict.conflictingColumns.join(", "),
        parquetRows: [],
        sourceRows: activeConflict.csvLines,
        highlightColumns,
        totalMatchingRows: activeConflict.rowCount,
      },
    ];
  }, [activeConflict, highlightColumns]);

  return (
    <div className="mt-2 space-y-2.5 text-amber-900">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 pl-5">
        <p className="text-xs leading-relaxed text-amber-800">
          {t(
            "Only the first matching row for each code is used during classification. Conflicts are checked across assigned column roles—unassign a column to ignore differences in it."
          )}
          {onOpenColumnRoles && (
            <>
              {" "}
              <button
                type="button"
                onClick={onOpenColumnRoles}
                className="font-medium text-amber-950 underline decoration-amber-400 underline-offset-2 hover:decoration-amber-700"
              >
                {t("Review column roles")}
              </button>
            </>
          )}
        </p>
      </div>

      {/* Conflicting column breakdown & used-in-table scope filter */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 pl-5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs font-medium text-amber-900/90">
            {t("Conflicting columns")}
          </span>
          <button
            type="button"
            onClick={() => setSelectedColumn(null)}
            className={`rounded-full border px-2 py-0.5 text-xs transition-colors ${
              activeColumn === null
                ? "border-amber-700 bg-amber-900 text-white"
                : "border-amber-300/90 bg-white text-amber-900 hover:bg-amber-100/70"
            }`}
          >
            {t("All ({{n}})", {
              n: formatCount(scopeFilteredDuplicates.length),
            })}
          </button>
          {columnChips.map((chip) => {
            const selected = activeColumn === chip.column;
            return (
              <button
                key={chip.column}
                type="button"
                onClick={() =>
                  setSelectedColumn((prev) =>
                    prev === chip.column ? null : chip.column
                  )
                }
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition-colors ${
                  selected
                    ? "border-blue-600 bg-blue-600 text-white"
                    : "border-amber-300/90 bg-white text-amber-950 hover:border-blue-300 hover:bg-blue-50/70"
                }`}
              >
                <span className="font-mono">{chip.column}</span>
                <span
                  className={`tabular-nums ${
                    selected ? "text-blue-100" : "text-amber-700"
                  }`}
                >
                  {formatCount(chip.count)}
                </span>
              </button>
            );
          })}
        </div>

        {showUsedToggle && (
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-amber-900 select-none hover:text-amber-950">
            <input
              type="checkbox"
              checked={effectiveUsedOnly}
              onChange={(e) => setUsedOnly(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-amber-400 text-primary-600 focus:ring-primary-500"
            />
            <span>
              {t("Only codes used in this table ({{n}})", {
                n: formatCount(usedConflicts),
              })}
            </span>
          </label>
        )}
      </div>

      {/* Embedded reusable SourceRowsTable with integrated code selector toolbar */}
      {activeConflict && (
        <SourceRowsTable
          localData={localData}
          sourceRows={activeConflict.csvLines}
          highlightColumns={highlightColumns}
          priorityColumns={priorityColumns}
          expandStep={15}
          showToolbar={true}
          toolbarLeft={
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => handleSelectOffset(-1)}
                  disabled={filteredDuplicates.length <= 1}
                  aria-label={t("Previous conflicting code")}
                  title={t("Previous conflicting code")}
                  className="inline-flex h-6 w-6 items-center justify-center rounded border border-gray-200 bg-white text-gray-600 hover:bg-gray-100 hover:text-gray-900 disabled:opacity-40"
                >
                  <ChevronLeftIcon className="h-3.5 w-3.5" />
                </button>
                <select
                  aria-label={t("Conflicting code")}
                  value={activeConflict.code}
                  onChange={(e) => setSelectedCode(e.target.value)}
                  className="h-6 max-w-[14rem] rounded border border-gray-200 bg-white py-0 pl-2 pr-6 font-mono text-xs font-medium text-gray-900 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
                >
                  {filteredDuplicates.map((item) => (
                    <option key={item.code} value={item.code}>
                      {item.usedInDataTable
                        ? t("{{code}} ({{rows}} rows · used)", {
                            code: item.code,
                            rows: formatCount(item.rowCount),
                          })
                        : t("{{code}} ({{rows}} rows)", {
                            code: item.code,
                            rows: formatCount(item.rowCount),
                          })}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => handleSelectOffset(1)}
                  disabled={filteredDuplicates.length <= 1}
                  aria-label={t("Next conflicting code")}
                  title={t("Next conflicting code")}
                  className="inline-flex h-6 w-6 items-center justify-center rounded border border-gray-200 bg-white text-gray-600 hover:bg-gray-100 hover:text-gray-900 disabled:opacity-40"
                >
                  <ChevronRightIcon className="h-3.5 w-3.5" />
                </button>
                <span className="pl-0.5 text-xs tabular-nums text-gray-500">
                  {t("{{current}} of {{total}}", {
                    current: formatCount(activeIndex + 1),
                    total: formatCount(filteredDuplicates.length),
                  })}
                </span>
              </div>

              {activeConflict.usedInDataTable ? (
                <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-800">
                  {t("Used in this table")}
                </span>
              ) : (
                <span className="inline-flex items-center rounded-full border border-gray-200 bg-gray-100 px-2 py-0.5 text-xs text-gray-600">
                  {t("Not in this table")}
                </span>
              )}
            </div>
          }
          toolbarRight={
            <button
              type="button"
              onClick={() => setFullViewOpen(true)}
              className="inline-flex shrink-0 items-center gap-1 rounded border border-gray-200 bg-white px-2 py-0.5 text-xs font-medium text-gray-700 hover:bg-gray-100 hover:text-gray-900"
            >
              <EnterFullScreenIcon className="h-3 w-3" />
              <span>{t("Full view")}</span>
            </button>
          }
          className="max-h-72 text-gray-900"
        />
      )}

      {fullViewOpen && activeConflict && (
        <SourceRowsModal
          title={t("Conflicting Taxonomic Table rows for {{code}}", {
            code: activeConflict.code,
          })}
          description={t(
            "All rows sharing code {{code}} in the Taxonomic Table. Conflicting columns are highlighted in blue; only the first matching row is used during classification.",
            { code: activeConflict.code }
          )}
          localData={localData}
          pointers={fullViewPointers}
          priorityColumns={priorityColumns}
          onRequestClose={() => setFullViewOpen(false)}
        />
      )}
    </div>
  );
}
