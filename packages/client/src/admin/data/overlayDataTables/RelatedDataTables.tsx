import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useApolloClient } from "@apollo/client";
import { useTranslation } from "react-i18next";
import { createPortal } from "react-dom";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { AnimatePresence, motion } from "framer-motion";
import { CheckIcon, CogIcon, PlusIcon } from "@heroicons/react/outline";
import {
  FullAdminOverlayFragment,
  OverlayDataTableDetailsFragment,
  ProjectBackgroundJobState,
  ProjectBackgroundJobType,
  useGetLayerItemQuery,
  useCreateOverlayDataTableReprocessMutation,
  useUpdateOverlayDataTableDetailsMutation,
  useSetOverlayDataTableVisualizationSettingsMutation,
  useSoftDeleteOverlayDataTableMutation,
} from "../../../generated/graphql";
import { DataTablesColumnStats, GeostatsLayer } from "@seasketch/geostats-types";
import { droppedJoinInfoFromColumnStats } from "./droppedJoinInfo";
import { ProjectBackgroundJobContext } from "../../uploads/ProjectBackgroundJobContext";
import ProjectBackgroundJobManager from "../../uploads/ProjectBackgroundJobManager";
import { useRegisterDropTarget } from "../../uploads/DataAdminDropTargetContext";
import { DROP_TARGET_PRIORITY } from "../../uploads/dropTargets";
import LocalFileDropzone from "../../uploads/LocalFileDropzone";
import {
  DATA_TABLE_FILE_ACCEPT,
  pickDataTableDrop,
} from "../../uploads/uploadFileTypes";
import { dataTableChangeLogRefetchQueries } from "../../changelogs/dataTableChangeLogRefetch";
import DataTableUploadJobProgress from "./DataTableUploadJobProgress";
import DataTableUploadModal from "./DataTableUploadModal";
import DataTableTemporalEditor from "./DataTableTemporalEditor";
import DataTableNodataEditor from "./DataTableNodataEditor";
import DataTableOrganismEditor from "./DataTableOrganismEditor";
import DataTableConfigModal from "./DataTableConfigModal/DataTableConfigModal";
import { organismInfoOrNull } from "./dataTableOrganismForm";
import { useTrackOverlayDataTableJob } from "./useDataTableReprocessJob";
import {
  allowedDataTableVisualizationColumns,
  DATA_TABLE_AGGREGATIONS,
  DataTableAggregation,
  isAlwaysHiddenFilterColumn,
  isInternalWhenColumn,
  parseAcrossReplicateOperations,
  parseExcludedValues,
  parseFilterColumnLabels,
  parseWithinReplicateOperations,
  temporalSourceFilterColumns,
  WithinReplicateOp,
} from "../../../dataLayers/dataTableQueryApi";
import DataTableSubjectSettings, {
  CoverageModeChoice,
  isTimeLikeColumnName,
} from "./DataTableSubjectSettings";
import DataTableCalculationMode, {
  CalculationModeChoice,
  replicateLegendUnit,
} from "./DataTableCalculationMode";
import { replicateIdentifierChoices } from "./replicateIdentifierChoices";
import { emptyReplicateWithin } from "./emptyReplicateWithin";
import {
  columnStatsUrlForTable,
  numericColumnNames,
  useDataTableColumnStats,
} from "../../../dataLayers/useDataTableColumnStats";
import useCurrentProjectMetadata from "../../../useCurrentProjectMetadata";
import useDialog from "../../../components/useDialog";
import Modal from "../../../components/Modal";
import { withHostedDownloadAuth } from "../../../dataLayers/tilesAuth";
import {
  parquetDownloadFilename,
  withDownloadParam,
} from "./dataTableDownload";
import { useOriginalCsvAction } from "./useOriginalCsvAction";

type RelatedDataTablesProps = {
  item: FullAdminOverlayFragment;
};

type DataTableJob = NonNullable<
  FullAdminOverlayFragment["projectBackgroundJobs"]
>[number];

function stringColumns(values?: (string | null)[] | null): string[] {
  return (values || []).filter((value): value is string => Boolean(value));
}

function normalizedFilterLabels(labels: Record<string, string>) {
  const next: Record<string, string> = {};
  for (const [column, label] of Object.entries(labels)) {
    const trimmed = label.trim();
    if (trimmed && trimmed !== column) {
      next[column] = trimmed;
    }
  }
  return next;
}

function hostedDownloadHref(
  fileUrl: string,
  filename: string,
  accessToken?: string | null
): string {
  const withDownload = withDownloadParam(fileUrl, filename);
  return withHostedDownloadAuth(withDownload, accessToken) || withDownload;
}

function DataTableDroppedSitesNotice({
  columnStats,
}: {
  columnStats?: DataTablesColumnStats;
}) {
  const { t } = useTranslation("admin:data");
  const { droppedJoinValues, droppedRowCount } =
    droppedJoinInfoFromColumnStats(columnStats);
  if (droppedJoinValues.length === 0) {
    return null;
  }

  const rowCount = droppedRowCount ?? 0;

  return (
    <div className="mt-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-md px-2 py-1.5">
      <p>
        {rowCount > 0
          ? t(
              "{{rowCount}} rows were removed because these join values are not in this layer.",
              {
                rowCount: rowCount.toLocaleString(),
              }
            )
          : t("These join values are not in this layer and were removed.")}
      </p>
      <ul className="mt-1 max-h-28 list-disc overflow-y-auto pl-4">
        {droppedJoinValues.map((value) => (
          <li key={value}>{value}</li>
        ))}
      </ul>
    </div>
  );
}

function temporalReplaceWarningFromColumnStats(
  columnStats?: DataTablesColumnStats
): string | undefined {
  if (!columnStats || typeof columnStats !== "object") {
    return undefined;
  }
  if (!("temporalReplaceWarning" in columnStats)) {
    return undefined;
  }
  const warning = columnStats.temporalReplaceWarning;
  return typeof warning === "string" && warning.length > 0
    ? warning
    : undefined;
}

function DataTableTemporalReplaceNotice({
  columnStats,
}: {
  columnStats?: DataTablesColumnStats;
}) {
  const { t } = useTranslation("admin:data");
  const detail = temporalReplaceWarningFromColumnStats(columnStats);
  if (!detail) {
    return null;
  }
  return (
    <p className="mt-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-md px-2 py-1.5">
      {t(
        "Time settings could not be applied to this replacement file. {{detail}}",
        { detail }
      )}
    </p>
  );
}

function isActiveDataTableJob(job: DataTableJob) {
  return (
    job.type === ProjectBackgroundJobType.DataTableUpload &&
    (job.state === ProjectBackgroundJobState.Queued ||
      job.state === ProjectBackgroundJobState.Running ||
      job.state === ProjectBackgroundJobState.Failed)
  );
}

function jobMatchesTable(tableId: number, job: DataTableJob) {
  return (
    job.overlayDataTableUpload?.replaceOverlayDataTableId === tableId ||
    job.overlayDataTableUpload?.reprocessOfOverlayDataTableId === tableId
  );
}

function sortJobsNewestFirst(jobs: DataTableJob[]) {
  return [...jobs].sort((a, b) => {
    const aTime = a.createdAt ? Date.parse(a.createdAt) : 0;
    const bTime = b.createdAt ? Date.parse(b.createdAt) : 0;
    return bTime - aTime;
  });
}

function getJobsForTable(tableId: number, jobs: DataTableJob[]) {
  return sortJobsNewestFirst(
    jobs.filter((job) => jobMatchesTable(tableId, job))
  );
}

function getJobForTable(tableId: number, jobs: DataTableJob[]) {
  const matches = getJobsForTable(tableId, jobs);
  return (
    matches.find(
      (job) =>
        job.state === ProjectBackgroundJobState.Queued ||
        job.state === ProjectBackgroundJobState.Running
    ) ||
    matches.find((job) => job.state === ProjectBackgroundJobState.Failed) ||
    matches.find((job) => job.state === ProjectBackgroundJobState.Complete)
  );
}

function filterRoleLabel(
  t: (key: string) => string,
  column: string,
  table: Pick<OverlayDataTableDetailsFragment, "joinColumn">,
  dataColumns: string[],
  subjectColumn: string,
  detailColumns: string[]
): string {
  if (column === table.joinColumn) return t("Join column");
  if (column.startsWith("_when_") || column === "survey_year") return t("Date");
  if (dataColumns.includes(column)) return t("Map value");
  if (subjectColumn && column === subjectColumn) return t("Chooses the subject");
  if (detailColumns.includes(column)) return t("Narrows observations");
  return t("Chooses replicates");
}

export function DataTableFiltersTable({
  table,
  filterableColumns,
  dataColumns,
  selectedRequiredFilters,
  selectedHiddenFilters,
  filterLabels,
  onToggleRequired,
  onToggleHidden,
  onFilterLabelChange,
}: {
  table: Pick<
    OverlayDataTableDetailsFragment,
    "joinColumn" | "subjectColumn" | "observationDetailColumns"
  >;
  filterableColumns: string[];
  dataColumns: string[];
  selectedRequiredFilters: string[];
  selectedHiddenFilters: string[];
  filterLabels: Record<string, string>;
  onToggleRequired: (column: string) => void;
  onToggleHidden: (column: string) => void;
  onFilterLabelChange: (column: string, label: string) => void;
}) {
  const { t } = useTranslation("admin:data");
  return (
    <div className="overflow-hidden rounded-md border border-gray-200">
      <table className="w-full table-fixed text-left text-sm">
        <thead className="bg-gray-50 text-xs font-medium text-gray-500">
          <tr>
            <th className="w-[29%] px-3 py-2">{t("Column")}</th>
            <th className="w-[19%] px-2.5 py-2">{t("What filtering does")}</th>
            <th className="w-[12%] px-1.5 py-2 text-center">
              {t("Required")}
            </th>
            <th className="w-[11%] px-1.5 py-2 text-center">{t("Hidden")}</th>
            <th className="px-3 py-2">{t("Label")}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100 bg-white">
          {filterableColumns.map((column: string) => {
            const isDataColumn = dataColumns.includes(column);
            const isRequired =
              !isDataColumn && selectedRequiredFilters.includes(column);
            const isHidden =
              isDataColumn || selectedHiddenFilters.includes(column);
            return (
              <tr
                key={column}
                className={isHidden ? "bg-gray-50 text-gray-500" : ""}
              >
                <td className="px-3 py-2">
                  {/* eslint-disable-next-line i18next/no-literal-string */}
                  <span className="block whitespace-normal break-words font-mono text-xs leading-snug text-gray-800">
                    {column}
                  </span>
                  {isDataColumn ? (
                    <span className="block text-[11px] text-gray-400">
                      {t("Used as a map value")}
                    </span>
                  ) : null}
                </td>
                <td className="px-2.5 py-2 text-xs text-gray-600 break-words">
                  {filterRoleLabel(
                    t,
                    column,
                    table,
                    dataColumns,
                    table.subjectColumn || "",
                    (table.observationDetailColumns || []).filter(
                      Boolean
                    ) as string[]
                  )}
                </td>
                <td className="px-1.5 py-2 text-center">
                  {isDataColumn ? (
                    <span className="text-xs text-gray-400">{t("n/a")}</span>
                  ) : (
                    <input
                      type="checkbox"
                      className="h-4 w-4 rounded border-gray-300 text-primary-600 focus:ring-primary-500"
                      checked={isRequired}
                      disabled={isHidden}
                      aria-label={t("Require {{column}}", { column })}
                      onChange={() => onToggleRequired(column)}
                    />
                  )}
                </td>
                <td className="px-1.5 py-2 text-center">
                  <input
                    type="checkbox"
                    className="h-4 w-4 rounded border-gray-300 text-primary-600 focus:ring-primary-500 disabled:opacity-60"
                    checked={isHidden}
                    disabled={isDataColumn || isRequired}
                    aria-label={t("Hide {{column}}", { column })}
                    onChange={() => onToggleHidden(column)}
                  />
                </td>
                <td className="px-3 py-2">
                  <input
                    type="text"
                    value={filterLabels[column] || ""}
                    placeholder={column}
                    onChange={(event) =>
                      onFilterLabelChange(column, event.target.value)
                    }
                    className="w-full rounded-md border border-gray-300 px-2 py-1 text-xs shadow-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Map visualization limits (`visualization_columns` / `visualization_ops`).
 * Empty lists mean end users may choose freely.
 */
function MapDisplaySettings({
  table,
  selectedColumns,
  selectedOps,
  selectedRequiredFilters,
  selectedHiddenFilters,
  filterLabels,
  calculationMode,
  identifiers,
  replicateLabel,
  replicateLabelCustom,
  withinByColumn,
  acrossByColumn,
  onColumnsChange,
  onOpsChange,
  onRequiredFiltersChange,
  onHiddenFiltersChange,
  onFilterLabelsChange,
  onCalculationModeChange,
  onIdentifiersChange,
  onReplicateLabelChange,
  onReplicateLabelCustomChange,
  onWithinChange,
  onAcrossChange,
}: {
  table: OverlayDataTableDetailsFragment;
  selectedColumns: string[];
  selectedOps: string[];
  selectedRequiredFilters: string[];
  selectedHiddenFilters: string[];
  filterLabels: Record<string, string>;
  onColumnsChange: (columns: string[]) => void;
  onOpsChange: (ops: string[]) => void;
  onRequiredFiltersChange: (columns: string[]) => void;
  onHiddenFiltersChange: (columns: string[]) => void;
  onFilterLabelsChange: (labels: Record<string, string>) => void;
  calculationMode: CalculationModeChoice;
  identifiers: string[];
  replicateLabel: string;
  replicateLabelCustom: string;
  withinByColumn: { [column: string]: WithinReplicateOp };
  acrossByColumn: { [column: string]: DataTableAggregation[] };
  onCalculationModeChange: (mode: CalculationModeChoice) => void;
  onIdentifiersChange: (columns: string[]) => void;
  onReplicateLabelChange: (label: string) => void;
  onReplicateLabelCustomChange: (label: string) => void;
  onWithinChange: (column: string, op: WithinReplicateOp) => void;
  onAcrossChange: (column: string, ops: DataTableAggregation[]) => void;
}) {
  const { t } = useTranslation("admin:data");
  const { data: projectMeta } = useCurrentProjectMetadata();
  const mapAccessToken = projectMeta?.project?.mapAccessToken;
  const { columnStats, loading } = useDataTableColumnStats(
    columnStatsUrlForTable(table),
    mapAccessToken
  );
  const numericColumns = numericColumnNames(columnStats);
  const dataColumns = useMemo(
    () =>
      allowedDataTableVisualizationColumns(
        { visualizationColumns: selectedColumns },
        numericColumns
      ),
    [numericColumns, selectedColumns]
  );
  const filterableColumns = useMemo(
    () =>
      (columnStats?.columns || [])
        .map((column) => column.attribute)
        .filter(
          (column) =>
            column &&
            !isAlwaysHiddenFilterColumn(
              column,
              table.temporal,
              table.joinColumn
            )
        )
        .sort((a, b) =>
          a.localeCompare(b, undefined, { sensitivity: "base" })
        ),
    [columnStats?.columns, table.joinColumn, table.temporal]
  );

  const toggleColumn = (column: string) => {
    if (selectedColumns.includes(column)) {
      onColumnsChange(selectedColumns.filter((c) => c !== column));
      return;
    }
    onColumnsChange([...selectedColumns, column]);
    if (selectedRequiredFilters.includes(column)) {
      onRequiredFiltersChange(
        selectedRequiredFilters.filter((c) => c !== column)
      );
    }
  };

  const toggleOp = (op: string) => {
    onOpsChange(
      selectedOps.includes(op)
        ? selectedOps.filter((o) => o !== op)
        : [...selectedOps, op]
    );
  };

  const toggleRequiredFilter = (column: string) => {
    if (dataColumns.includes(column)) {
      return;
    }
    if (selectedRequiredFilters.includes(column)) {
      onRequiredFiltersChange(
        selectedRequiredFilters.filter((c) => c !== column)
      );
      return;
    }
    onRequiredFiltersChange([...selectedRequiredFilters, column]);
    if (selectedHiddenFilters.includes(column)) {
      onHiddenFiltersChange(
        selectedHiddenFilters.filter((c) => c !== column)
      );
    }
  };

  const toggleHiddenFilter = (column: string) => {
    if (dataColumns.includes(column)) {
      return;
    }
    if (selectedHiddenFilters.includes(column)) {
      onHiddenFiltersChange(selectedHiddenFilters.filter((c) => c !== column));
      return;
    }
    onHiddenFiltersChange([...selectedHiddenFilters, column]);
    if (selectedRequiredFilters.includes(column)) {
      onRequiredFiltersChange(
        selectedRequiredFilters.filter((c) => c !== column)
      );
    }
  };

  const setFilterLabel = (column: string, label: string) => {
    onFilterLabelsChange({
      ...filterLabels,
      [column]: label,
    });
  };

  return (
    <div className="space-y-5">
      <div className="space-y-3">
        <div className="space-y-1">
          <p className="text-sm font-medium text-gray-900">
            {t("Value columns")}
          </p>
          <p className="text-xs text-gray-500">
            {t(
              "Which numeric columns can be shown on the map, such as count or pct_cov."
            )}
          </p>
        </div>
        {loading ? (
          <p className="text-sm text-gray-400 italic">
            {t("Loading column metadata...")}
          </p>
        ) : numericColumns.length === 0 ? (
          <p className="text-sm text-gray-400 italic">
            {t("No numeric columns found.")}
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            <button
              type="button"
              className={`flex min-h-[40px] items-center gap-2 rounded-md border px-3 py-2 text-left text-sm transition ${
                selectedColumns.length === 0
                  ? "border-primary-500 bg-primary-50 text-primary-800"
                  : "border-gray-200 bg-white text-gray-700 hover:border-gray-300 hover:bg-gray-50"
              }`}
              onClick={() => onColumnsChange([])}
            >
              <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                {selectedColumns.length === 0 ? (
                  <CheckIcon className="h-4 w-4" />
                ) : null}
              </span>
              {t("Any numeric column")}
            </button>
            {numericColumns.map((column: string) => (
              <button
                type="button"
                key={column}
                className={`flex min-h-[40px] items-center gap-2 rounded-md border px-3 py-2 text-left text-sm transition ${
                  selectedColumns.includes(column)
                    ? "border-primary-500 bg-primary-50 text-primary-800"
                    : "border-gray-200 bg-white text-gray-700 hover:border-gray-300 hover:bg-gray-50"
                }`}
                onClick={() => toggleColumn(column)}
              >
                <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                  {selectedColumns.includes(column) ? (
                    <CheckIcon className="h-4 w-4" />
                  ) : null}
                </span>
                {/* eslint-disable-next-line i18next/no-literal-string */}
                <span className="truncate">{column}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <DataTableCalculationMode
        mode={calculationMode}
        onModeChange={onCalculationModeChange}
        joinColumn={table.joinColumn}
        identifierChoices={replicateIdentifierChoices({
          columns: filterableColumns,
          joinColumn: table.joinColumn,
          valueColumns: selectedColumns,
          identifiers,
        })}
        identifiers={identifiers}
        onIdentifiersChange={onIdentifiersChange}
        label={replicateLabel}
        customLabel={replicateLabelCustom}
        onLabelChange={onReplicateLabelChange}
        onCustomLabelChange={onReplicateLabelCustomChange}
        dataColumns={dataColumns}
        withinByColumn={withinByColumn}
        acrossByColumn={acrossByColumn}
        onWithinChange={onWithinChange}
        onAcrossChange={onAcrossChange}
        simplePreviewOp={selectedOps[0] || "mean"}
        columnLabels={filterLabels}
      />
      {calculationMode === "simple" ? (
      <div className="space-y-3">
        <div className="space-y-1">
          <p className="text-sm font-medium text-gray-900">
            {t("Calculations")}
          </p>
          <p className="text-xs text-gray-500">
            {t("Choose how users can summarize values for each feature.")}
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
          <button
            type="button"
            className={`flex min-h-[40px] items-center gap-2 rounded-md border px-3 py-2 text-left text-sm transition ${
              selectedOps.length === 0
                ? "border-primary-500 bg-primary-50 text-primary-800"
                : "border-gray-200 bg-white text-gray-700 hover:border-gray-300 hover:bg-gray-50"
            }`}
            onClick={() => onOpsChange([])}
          >
            <span className="flex h-4 w-4 shrink-0 items-center justify-center">
              {selectedOps.length === 0 ? (
                <CheckIcon className="h-4 w-4" />
              ) : null}
            </span>
            {t("All calculations")}
          </button>
          {DATA_TABLE_AGGREGATIONS.map((op) => (
            <button
              type="button"
              key={op}
              className={`flex min-h-[40px] items-center gap-2 rounded-md border px-3 py-2 text-left text-sm transition ${
                selectedOps.includes(op)
                  ? "border-primary-500 bg-primary-50 text-primary-800"
                  : "border-gray-200 bg-white text-gray-700 hover:border-gray-300 hover:bg-gray-50"
              }`}
              onClick={() => toggleOp(op)}
            >
              <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                {selectedOps.includes(op) ? (
                  <CheckIcon className="h-4 w-4" />
                ) : null}
              </span>
              {/* eslint-disable-next-line i18next/no-literal-string */}
              {op}
            </button>
          ))}
        </div>
      </div>
      ) : null}
      <div className="space-y-3">
        <div className="space-y-1">
          <p className="text-sm font-medium text-gray-900">{t("Filters")}</p>
          <p className="text-xs text-gray-500">
            {t(
              "Which columns map users can filter on. Filters that choose replicates remove sites with no matching replicate; those sites show no data. Filters on subjects and details keep every replicate and change what is counted inside it."
            )}
          </p>
        </div>
        {loading ? (
          <p className="text-sm text-gray-400 italic">
            {t("Loading column metadata...")}
          </p>
        ) : filterableColumns.length === 0 ? (
          <p className="text-sm text-gray-400 italic">
            {t("No filterable columns found.")}
          </p>
        ) : (
          <DataTableFiltersTable
            table={table}
            filterableColumns={filterableColumns}
            dataColumns={dataColumns}
            selectedRequiredFilters={selectedRequiredFilters}
            selectedHiddenFilters={selectedHiddenFilters}
            filterLabels={filterLabels}
            onToggleRequired={toggleRequiredFilter}
            onToggleHidden={toggleHiddenFilter}
            onFilterLabelChange={setFilterLabel}
          />
        )}
      </div>
    </div>
  );
}

const DATA_TABLE_DESCRIPTION_MAX = 200;

function DataTableSettingsModal({
  table,
  onClose,
  onUpdateDetails,
  onSetVisualizationSettings,
}: {
  table: OverlayDataTableDetailsFragment;
  onClose: () => void;
  onUpdateDetails: (
    id: number,
    name: string,
    description: string | null
  ) => void | Promise<void>;
  onSetVisualizationSettings: (
    id: number,
    visualizationColumns: string[],
    visualizationOps: string[],
    requiredFilterColumns: string[],
    hiddenFilterColumns: string[],
    filterColumnLabels: Record<string, string>,
    calculationMode: CalculationModeChoice,
    additionalReplicateIdentifiers: string[],
    replicateLabel: string,
    replicateLabelCustom: string | null,
    withinReplicateOperations: { [column: string]: WithinReplicateOp },
    acrossReplicateOperations: { [column: string]: DataTableAggregation[] },
    subjectColumn: string | null,
    observationDetailColumns: string[],
    coverageMode: CoverageModeChoice,
    effortMarkerValues: string[],
    excludedValues: { [column: string]: string[] }
  ) => void | Promise<void>;
}) {
  const { t } = useTranslation("admin:data");
  const { data: projectMeta } = useCurrentProjectMetadata();
  const { columnStats } = useDataTableColumnStats(
    columnStatsUrlForTable(table),
    projectMeta?.project?.mapAccessToken
  );
  const statsColumns = (columnStats?.columns || [])
    .map((column) => column.attribute)
    .filter((name): name is string => Boolean(name));
  const statsColumnTypes = useMemo(() => {
    const types: { [column: string]: string } = {};
    for (const column of columnStats?.columns || []) {
      if (column.attribute && column.type) {
        types[column.attribute] = column.type;
      }
    }
    return types;
  }, [columnStats]);
  const [draftName, setDraftName] = useState(table.name);
  const [draftDescription, setDraftDescription] = useState(
    table.description || ""
  );
  const [nameError, setNameError] = useState<string | undefined>();
  const [draftColumns, setDraftColumns] = useState<string[]>(
    (table.visualizationColumns || []).filter(Boolean) as string[]
  );
  const [draftOps, setDraftOps] = useState<string[]>(
    (table.visualizationOps || []).filter(Boolean) as string[]
  );
  const [draftRequiredFilters, setDraftRequiredFilters] = useState<string[]>(
    (table.requiredFilterColumns || []).filter(Boolean) as string[]
  );
  const [draftHiddenFilters, setDraftHiddenFilters] = useState<string[]>(
    (table.hiddenFilterColumns || []).filter(Boolean) as string[]
  );
  const [draftFilterLabels, setDraftFilterLabels] = useState<
    Record<string, string>
  >(() => parseFilterColumnLabels(table.filterColumnLabels));
  const [draftMode, setDraftMode] = useState<CalculationModeChoice>(
    table.calculationMode === "replicates" ? "replicates" : "simple"
  );
  const [draftIdentifiers, setDraftIdentifiers] = useState<string[]>(
    (table.additionalReplicateIdentifiers || []).filter(Boolean) as string[]
  );
  const [draftReplicateLabel, setDraftReplicateLabel] = useState(
    table.calculationMode !== "replicates" &&
      table.replicateLabel === "custom" &&
      !table.replicateLabelCustom?.trim()
      ? "replicate"
      : table.replicateLabel || "replicate"
  );
  const [draftReplicateLabelCustom, setDraftReplicateLabelCustom] = useState(
    table.replicateLabelCustom || ""
  );
  const [draftWithin, setDraftWithin] = useState(() =>
    parseWithinReplicateOperations(table.withinReplicateOperations)
  );
  const [draftAcross, setDraftAcross] = useState(() =>
    parseAcrossReplicateOperations(table.acrossReplicateOperations)
  );
  const [draftSubject, setDraftSubject] = useState(table.subjectColumn || "");
  const [draftDetails, setDraftDetails] = useState<string[]>(
    (table.observationDetailColumns || []).filter(Boolean) as string[]
  );
  const [draftCoverage, setDraftCoverage] = useState<CoverageModeChoice>(
    table.coverageMode === "rows_only" || table.coverageMode === "coverage_file"
      ? table.coverageMode
      : "all_surveyed"
  );
  const [draftMarkers, setDraftMarkers] = useState<string[]>(
    (table.effortMarkerValues || []).filter(Boolean) as string[]
  );
  const [draftExcluded, setDraftExcluded] = useState(() =>
    parseExcludedValues(table.excludedValues)
  );
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraftName(table.name);
    setDraftDescription(table.description || "");
    setNameError(undefined);
    setDraftColumns(
      (table.visualizationColumns || []).filter(Boolean) as string[]
    );
    setDraftOps((table.visualizationOps || []).filter(Boolean) as string[]);
    setDraftRequiredFilters(
      (table.requiredFilterColumns || []).filter(Boolean) as string[]
    );
    setDraftHiddenFilters(
      (table.hiddenFilterColumns || []).filter(Boolean) as string[]
    );
    setDraftFilterLabels(parseFilterColumnLabels(table.filterColumnLabels));
    setDraftMode(table.calculationMode === "replicates" ? "replicates" : "simple");
    setDraftIdentifiers(
      (table.additionalReplicateIdentifiers || []).filter(Boolean) as string[]
    );
    setDraftReplicateLabel(
      table.calculationMode !== "replicates" &&
        table.replicateLabel === "custom" &&
        !table.replicateLabelCustom?.trim()
        ? "replicate"
        : table.replicateLabel || "replicate"
    );
    setDraftReplicateLabelCustom(table.replicateLabelCustom || "");
    setDraftWithin(parseWithinReplicateOperations(table.withinReplicateOperations));
    setDraftAcross(parseAcrossReplicateOperations(table.acrossReplicateOperations));
    setDraftSubject(table.subjectColumn || "");
    setDraftDetails(
      (table.observationDetailColumns || []).filter(Boolean) as string[]
    );
    setDraftCoverage(
      table.coverageMode === "rows_only" || table.coverageMode === "coverage_file"
        ? table.coverageMode
        : "all_surveyed"
    );
    setDraftMarkers((table.effortMarkerValues || []).filter(Boolean) as string[]);
    setDraftExcluded(parseExcludedValues(table.excludedValues));
  }, [
    table.name,
    table.description,
    table.visualizationColumns,
    table.visualizationOps,
    table.requiredFilterColumns,
    table.hiddenFilterColumns,
    table.filterColumnLabels,
    table.calculationMode,
    table.additionalReplicateIdentifiers,
    table.replicateLabel,
    table.replicateLabelCustom,
    table.withinReplicateOperations,
    table.acrossReplicateOperations,
    table.subjectColumn,
    table.observationDetailColumns,
    table.coverageMode,
    table.effortMarkerValues,
    table.excludedValues,
  ]);

  const blockedDetailColumns = useMemo(() => {
    const names = [
      table.joinColumn,
      table.overlayJoinColumn,
      draftSubject,
      ...draftIdentifiers,
      ...temporalSourceFilterColumns(table.temporal),
    ].filter((column): column is string => Boolean(column));
    return new Set(names);
  }, [
    draftIdentifiers,
    draftSubject,
    table.joinColumn,
    table.overlayJoinColumn,
    table.temporal,
  ]);

  useEffect(() => {
    setDraftDetails((current) => {
      const next = current.filter(
        (column) =>
          !blockedDetailColumns.has(column) &&
          !isInternalWhenColumn(column) &&
          !isTimeLikeColumnName(column) &&
          !draftColumns.includes(column)
      );
      return next.length === current.length ? current : next;
    });
  }, [blockedDetailColumns, draftColumns]);

  const originalColumns = stringColumns(table.visualizationColumns);
  const originalOps = stringColumns(table.visualizationOps);
  const originalRequiredFilters = stringColumns(table.requiredFilterColumns);
  const originalHiddenFilters = stringColumns(table.hiddenFilterColumns);
  const originalFilterLabels = parseFilterColumnLabels(
    table.filterColumnLabels
  );
  const nameDirty = draftName.trim() !== table.name;
  const nextDescription = draftDescription.trim() || null;
  const descriptionDirty = nextDescription !== (table.description || null);
  const savedFilterLabels = normalizedFilterLabels(draftFilterLabels);
  const requiredForSave = draftRequiredFilters.filter(
    (column) => !draftColumns.includes(column)
  );
  const labelsDirty =
    JSON.stringify(savedFilterLabels) !== JSON.stringify(originalFilterLabels);
  const originalMode: CalculationModeChoice =
    table.calculationMode === "replicates" ? "replicates" : "simple";
  const originalReplicateLabel =
    originalMode !== "replicates" &&
    table.replicateLabel === "custom" &&
    !table.replicateLabelCustom?.trim()
      ? "replicate"
      : table.replicateLabel || "replicate";
  const originalReplicateLabelCustom =
    originalReplicateLabel === "custom"
      ? table.replicateLabelCustom?.trim() || null
      : null;
  const normalizedReplicateLabel =
    draftMode !== "replicates" &&
    draftReplicateLabel === "custom" &&
    !draftReplicateLabelCustom.trim()
      ? "replicate"
      : draftReplicateLabel || "replicate";
  const normalizedReplicateLabelCustom =
    normalizedReplicateLabel === "custom"
      ? draftReplicateLabelCustom.trim() || null
      : null;
  const displayDirty =
    JSON.stringify(draftColumns) !== JSON.stringify(originalColumns) ||
    JSON.stringify(draftOps) !== JSON.stringify(originalOps) ||
    JSON.stringify(requiredForSave) !==
      JSON.stringify(originalRequiredFilters) ||
    JSON.stringify(draftHiddenFilters) !==
      JSON.stringify(originalHiddenFilters) ||
    labelsDirty ||
    draftMode !== originalMode ||
    JSON.stringify(draftIdentifiers) !==
      JSON.stringify(
        (table.additionalReplicateIdentifiers || []).filter(Boolean)
      ) ||
    normalizedReplicateLabel !== originalReplicateLabel ||
    normalizedReplicateLabelCustom !== originalReplicateLabelCustom ||
    JSON.stringify(draftWithin) !==
      JSON.stringify(parseWithinReplicateOperations(table.withinReplicateOperations)) ||
    JSON.stringify(draftAcross) !==
      JSON.stringify(parseAcrossReplicateOperations(table.acrossReplicateOperations)) ||
    draftSubject !== (table.subjectColumn || "") ||
    JSON.stringify(draftDetails) !==
      JSON.stringify((table.observationDetailColumns || []).filter(Boolean)) ||
    draftCoverage !==
      (table.coverageMode === "rows_only" || table.coverageMode === "coverage_file"
        ? table.coverageMode
        : "all_surveyed") ||
    JSON.stringify(draftMarkers) !==
      JSON.stringify((table.effortMarkerValues || []).filter(Boolean)) ||
    JSON.stringify(draftExcluded) !==
      JSON.stringify(parseExcludedValues(table.excludedValues));
  const dirty = nameDirty || descriptionDirty || displayDirty;

  const saveChanges = async () => {
    const next = draftName.trim();
    if (!next) {
      setNameError(t("Name is required"));
      return;
    }
    setNameError(undefined);
    setSaving(true);
    try {
      if (nameDirty || descriptionDirty) {
        await onUpdateDetails(table.id, next, nextDescription);
      }
      if (displayDirty) {
        await onSetVisualizationSettings(
          table.id,
          draftColumns,
          draftOps,
          requiredForSave,
          draftHiddenFilters,
          savedFilterLabels,
          draftMode,
          draftIdentifiers,
          normalizedReplicateLabel,
          normalizedReplicateLabelCustom,
          draftWithin,
          draftAcross,
          draftSubject || null,
          draftDetails,
          draftCoverage,
          draftMarkers,
          draftExcluded
        );
      }
      onClose();
    } catch (e) {
      setNameError((e as Error).message || t("Could not rename table"));
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <Modal
      open
      onRequestClose={onClose}
      title={t("Display settings")}
      scrollable
      autoWidth
      tipyTop
      panelClassName="sm:max-w-2xl"
      footerClassName="items-center !py-3"
      footer={[
        {
          label: t("Cancel"),
          onClick: onClose,
          disabled: saving,
        },
        {
          label: t("Save changes"),
          variant: "primary",
          onClick: () => void saveChanges(),
          disabled: !dirty || saving,
          loading: saving,
        },
      ]}
    >
      <div className="space-y-6">
        <section className="space-y-2">
          <label
            htmlFor="data-table-name"
            className="block text-sm font-medium text-gray-900"
          >
            {t("Table name")}
          </label>
          <input
            id="data-table-name"
            name="data-table-name"
            value={draftName}
            onChange={(event) => {
              setDraftName(event.target.value);
              setNameError(undefined);
            }}
            className={`block w-full rounded-md border px-3 py-2 text-sm shadow-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 ${
              nameError ? "border-red-400" : "border-gray-300"
            }`}
          />
          {nameError ? (
            <p className="text-xs text-red-600">{nameError}</p>
          ) : null}
          <label
            htmlFor="data-table-description"
            className="block text-sm font-medium text-gray-900 pt-2"
          >
            {t("Description")}
          </label>
          <textarea
            id="data-table-description"
            name="data-table-description"
            rows={3}
            maxLength={DATA_TABLE_DESCRIPTION_MAX}
            value={draftDescription}
            onChange={(event) => setDraftDescription(event.target.value)}
            className="block w-full rounded-md border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
          />
          <p className="text-xs text-gray-500">
            {t(
              "Shown under the table name in the Data Tables menu. Keep it to about two short lines."
            )}{" "}
            {/* eslint-disable-next-line i18next/no-literal-string */}
            {`(${draftDescription.length}/${DATA_TABLE_DESCRIPTION_MAX})`}
          </p>
        </section>

        <section className="space-y-4">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-gray-900">
              {t("Map display options")}
            </h3>
            <p className="text-sm text-gray-500">
              {t(
                "Control the choices available when someone displays this table on the map."
              )}
            </p>
          </div>
          <MapDisplaySettings
            table={table}
            selectedColumns={draftColumns}
            selectedOps={draftOps}
            selectedRequiredFilters={draftRequiredFilters}
            selectedHiddenFilters={draftHiddenFilters}
            filterLabels={draftFilterLabels}
            onColumnsChange={setDraftColumns}
            onOpsChange={setDraftOps}
            onRequiredFiltersChange={setDraftRequiredFilters}
            onHiddenFiltersChange={setDraftHiddenFilters}
            onFilterLabelsChange={setDraftFilterLabels}
            calculationMode={draftMode}
            identifiers={draftIdentifiers}
            replicateLabel={draftReplicateLabel}
            replicateLabelCustom={draftReplicateLabelCustom}
            withinByColumn={draftWithin}
            acrossByColumn={draftAcross}
            onCalculationModeChange={setDraftMode}
            onIdentifiersChange={setDraftIdentifiers}
            onReplicateLabelChange={setDraftReplicateLabel}
            onReplicateLabelCustomChange={setDraftReplicateLabelCustom}
            onWithinChange={(column, op) =>
              setDraftWithin((current) => ({ ...current, [column]: op }))
            }
            onAcrossChange={(column, ops) =>
              setDraftAcross((current) => ({ ...current, [column]: ops }))
            }
          />
          {draftMode === "replicates" ? (
            <DataTableSubjectSettings
              columns={
                statsColumns.length > 0
                  ? statsColumns
                  : [draftSubject, ...draftDetails, ...draftIdentifiers].filter(
                      (column): column is string => Boolean(column)
                    )
              }
              subjectColumn={draftSubject}
              onSubjectColumn={setDraftSubject}
              subjectLockedReason={
                table.coverageRemote
                  ? t(
                      "This column is used by the coverage file. Clear those before changing it."
                    )
                  : draftMarkers.length > 0
                    ? t(
                        "This column is used by “nothing seen” rows. Clear those before changing it."
                      )
                  : Object.keys(draftExcluded).includes(draftSubject) &&
                      draftSubject
                    ? t(
                        "This column is used by rows to ignore. Clear those before changing it."
                      )
                    : null
              }
              hasOrganism={Boolean(table.organism)}
              onOpenOrganisms={onClose}
              detailColumns={draftDetails}
              onDetailColumns={setDraftDetails}
              coverageMode={draftCoverage}
              onCoverageMode={setDraftCoverage}
              effortMarkers={draftMarkers}
              onEffortMarkers={setDraftMarkers}
              excluded={draftExcluded}
              onExcluded={setDraftExcluded}
              replicateWord={replicateLegendUnit(
                t,
                draftReplicateLabel,
                draftReplicateLabelCustom
              )}
              within={emptyReplicateWithin({
                valueColumns: draftColumns,
                withinByColumn: draftWithin,
              })}
              joinColumn={table.joinColumn}
              unavailableColumns={[
                table.joinColumn,
                table.overlayJoinColumn || "",
                ...draftIdentifiers,
                ...temporalSourceFilterColumns(table.temporal),
              ].filter((column): column is string => Boolean(column))}
              valueColumns={draftColumns}
              columnTypes={statsColumnTypes}
            />
          ) : null}
          {draftMode === "replicates" &&
          (JSON.stringify(draftIdentifiers) !==
            JSON.stringify(
              (table.additionalReplicateIdentifiers || []).filter(Boolean)
            ) ||
            draftSubject !== (table.subjectColumn || "")) ? (
            <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              {t(
                "After saving, choose “Optimize for faster queries” from this table's menu. It rewrites the stored file around the new replicate and subject columns so species and time-range maps read less of it."
              )}
            </p>
          ) : null}
        </section>
      </div>
    </Modal>,
    document.body
  );
}

function DataTableRow({
  table,
  tableOfContentsItemId,
  job,
  onDismissJob,
  onUpdateDetails,
  onDelete,
  onReplace,
  onRefresh,
  onSetVisualizationSettings,
  onOpenV2Config,
}: {
  table: OverlayDataTableDetailsFragment;
  tableOfContentsItemId: number;
  job?: DataTableJob;
  onDismissJob: (jobId: string) => void;
  onUpdateDetails: (
    id: number,
    name: string,
    description: string | null
  ) => void | Promise<void>;
  onDelete: (id: number) => void;
  onReplace: (id: number) => void;
  onRefresh: () => void;
  onSetVisualizationSettings: (
    id: number,
    visualizationColumns: string[],
    visualizationOps: string[],
    requiredFilterColumns: string[],
    hiddenFilterColumns: string[],
    filterColumnLabels: Record<string, string>,
    calculationMode: CalculationModeChoice,
    additionalReplicateIdentifiers: string[],
    replicateLabel: string,
    replicateLabelCustom: string | null,
    withinReplicateOperations: { [column: string]: WithinReplicateOp },
    acrossReplicateOperations: { [column: string]: DataTableAggregation[] },
    subjectColumn: string | null,
    observationDetailColumns: string[],
    coverageMode: CoverageModeChoice,
    effortMarkerValues: string[],
    excludedValues: { [column: string]: string[] }
  ) => void | Promise<void>;
  onOpenV2Config: () => void;
}) {
  const { t } = useTranslation("admin:data");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [temporalOpen, setTemporalOpen] = useState(false);
  const [nodataOpen, setNodataOpen] = useState(false);
  const [organismOpen, setOrganismOpen] = useState(false);
  const sameJoinColumn = table.joinColumn === table.overlayJoinColumn;
  const { data: projectMeta, loading: projectLoading } =
    useCurrentProjectMetadata();
  const dataTablesV2Admin = Boolean(
    projectMeta?.project?.featureFlags?.dataTablesV2Admin
  );
  const derivedVersion = table.derivedProductVersion ?? 0;
  const isV2Table = derivedVersion >= 2;
  const isUnconfiguredV0 = derivedVersion === 0;
  const parquetFilename = parquetDownloadFilename(table.name, table.version);
  const accessToken = projectMeta?.project?.mapAccessToken;
  const parquetHref = table.parquetUrl
    ? hostedDownloadHref(table.parquetUrl, parquetFilename, accessToken)
    : null;
  const csvFilename = table.sourceCsvFilename || "";
  const csvAction = useOriginalCsvAction(
    table.parquetUrl,
    table.sourceCsvFilename,
    accessToken,
    !projectLoading
  );
  const originalCsvHref =
    table.originalCsvUrl && csvFilename
      ? withHostedDownloadAuth(table.originalCsvUrl, accessToken) ||
        table.originalCsvUrl
      : csvAction.href;
  const { columnStats } = useDataTableColumnStats(
    columnStatsUrlForTable(table),
    projectMeta?.project?.mapAccessToken
  );
  const organism = organismInfoOrNull(table.organism);
  const activeJob = job && isActiveDataTableJob(job) ? job : undefined;
  const { confirm } = useDialog();
  const trackOverlayJob = useTrackOverlayDataTableJob();
  const [createReprocess] = useCreateOverlayDataTableReprocessMutation();
  const startReindex = async () => {
    const ok = await confirm(t("Optimize this table for faster queries?"), {
      description: t(
        "SeaSketch rewrites the stored table so rows that share a subject, survey time, and replicate sit together, and adds lookups for the join and subject columns. Map queries that filter by species or time then read a fraction of the file. Nothing about the data or its settings changes. This takes a minute or two and the table stays available while it runs."
      ),
      primaryButtonText: t("Optimize"),
    });
    if (!ok) return;
    try {
      const result = await createReprocess({
        variables: { tableId: table.id, clusterOnly: true },
      });
      trackOverlayJob(
        tableOfContentsItemId,
        result.data?.createOverlayDataTableReprocess?.projectBackgroundJob
      );
      onRefresh();
    } catch (e) {
      console.error(e);
    }
  };

  return (
    <li className="rounded-lg border border-gray-200 bg-white p-3 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="truncate font-medium text-gray-900" title={table.name}>
              {table.name}
            </div>
            {dataTablesV2Admin && isUnconfiguredV0 && (
              <span className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-900">
                {t("Needs configuration — hidden from map users")}
              </span>
            )}
            {dataTablesV2Admin && isV2Table && (
              <span className="inline-flex items-center rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-900">
                {t("v2")}
              </span>
            )}
          </div>
          <span className="text-gray-400 text-xs font-normal">
            {t("v{{version}}", { version: table.version })}
          </span>
        </div>
        {!activeJob && (
          <div className="flex items-center gap-1 shrink-0">
            {dataTablesV2Admin && (isUnconfiguredV0 || isV2Table) && (
              <button
                type="button"
                onClick={onOpenV2Config}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium ${
                  isUnconfiguredV0
                    ? "bg-primary-600 text-white hover:bg-primary-700"
                    : "border border-gray-200 bg-white text-gray-700 hover:bg-gray-50"
                }`}
              >
                {t("Configure")}
              </button>
            )}
          <DropdownMenu.Root modal={false}>
            <DropdownMenu.Trigger asChild>
              <button
                type="button"
                className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-gray-600 hover:bg-gray-100 hover:text-gray-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
                aria-label={t("Settings")}
              >
                <CogIcon className="h-4 w-4" aria-hidden />
                {t("Settings")}
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                align="end"
                sideOffset={4}
                onCloseAutoFocus={(event) => event.preventDefault()}
                className="z-50 min-w-[12rem] rounded-md border border-black/5 bg-white p-1 text-sm shadow-lg"
              >
                {dataTablesV2Admin && (
                  <>
                    <DropdownMenu.Item
                      className="flex cursor-pointer select-none items-center rounded px-2 py-1.5 font-medium text-primary-700 outline-none data-[highlighted]:bg-primary-50"
                      onSelect={onOpenV2Config}
                    >
                      {derivedVersion === 1
                        ? t("Configure / Upgrade (v2)")
                        : t("Configure & Preview (v2)")}
                    </DropdownMenu.Item>
                    {!isV2Table && !isUnconfiguredV0 && (
                      <DropdownMenu.Separator className="my-1 h-px bg-gray-200" />
                    )}
                  </>
                )}
                {(!dataTablesV2Admin || (!isV2Table && !isUnconfiguredV0)) && (
                  <>
                    <DropdownMenu.Item
                      className="flex cursor-pointer select-none items-center rounded px-2 py-1.5 text-gray-700 outline-none data-[highlighted]:bg-gray-100"
                      onSelect={() => setSettingsOpen(true)}
                    >
                      {t("Display settings")}
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      className="flex cursor-pointer select-none items-center rounded px-2 py-1.5 text-gray-700 outline-none data-[highlighted]:bg-gray-100"
                      onSelect={() => setTemporalOpen(true)}
                    >
                      {t("Time settings")}
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      className="flex cursor-pointer select-none items-center rounded px-2 py-1.5 text-gray-700 outline-none data-[highlighted]:bg-gray-100"
                      onSelect={() => setNodataOpen(true)}
                    >
                      {t("No-data values")}
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      className="flex cursor-pointer select-none items-center rounded px-2 py-1.5 text-gray-700 outline-none data-[highlighted]:bg-gray-100"
                      onSelect={() => setOrganismOpen(true)}
                    >
                      {t("Subjects and organisms")}
                    </DropdownMenu.Item>
                  </>
                )}
                <DropdownMenu.Separator className="my-1 h-px bg-gray-200" />
                {table.parquetUrl || table.originalCsvUrl ? (
                  originalCsvHref ? (
                    <DropdownMenu.Item asChild>
                      <a
                        href={originalCsvHref}
                        download={csvFilename}
                        target="_blank"
                        rel="noreferrer"
                        className="flex cursor-pointer select-none items-center rounded px-2 py-1.5 text-gray-700 outline-none data-[highlighted]:bg-gray-100"
                      >
                        {t("Download CSV")}
                      </a>
                    </DropdownMenu.Item>
                  ) : (
                    <DropdownMenu.Item
                      aria-disabled="true"
                      className="flex cursor-pointer select-none items-center rounded px-2 py-1.5 text-gray-400 outline-none data-[highlighted]:bg-gray-50"
                      onSelect={() => csvAction.onUnavailable()}
                    >
                      {t("Download CSV")}
                    </DropdownMenu.Item>
                  )
                ) : null}
                {parquetHref && !isV2Table ? (
                  <DropdownMenu.Item asChild>
                    <a
                      href={parquetHref}
                      download={parquetFilename}
                      target="_blank"
                      rel="noreferrer"
                      className="flex cursor-pointer select-none items-center rounded px-2 py-1.5 text-gray-700 outline-none data-[highlighted]:bg-gray-100"
                    >
                      {t("Download parquet")}
                    </a>
                  </DropdownMenu.Item>
                ) : null}
                {!dataTablesV2Admin && (
                  <DropdownMenu.Item
                    className="flex cursor-pointer select-none items-center rounded px-2 py-1.5 text-gray-700 outline-none data-[highlighted]:bg-gray-100"
                    onSelect={() => onReplace(table.id)}
                  >
                    {t("Upload new version")}
                  </DropdownMenu.Item>
                )}
                {!isV2Table && !isUnconfiguredV0 && (
                  <DropdownMenu.Item
                    className="flex cursor-pointer select-none items-center rounded px-2 py-1.5 text-gray-700 outline-none data-[highlighted]:bg-gray-100"
                    onSelect={() => void startReindex()}
                  >
                    {t("Optimize for faster queries")}
                  </DropdownMenu.Item>
                )}
                <DropdownMenu.Item
                  className="flex cursor-pointer select-none items-center rounded px-2 py-1.5 text-red-600 outline-none data-[highlighted]:bg-red-50"
                  onSelect={() => onDelete(table.id)}
                >
                  {t("Delete table")}
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          </div>
        )}
      </div>
      {activeJob ? (
        <div className="mt-2">
          <DataTableUploadJobProgress
            job={activeJob}
            onDismiss={
              activeJob.state === ProjectBackgroundJobState.Failed
                ? () => onDismissJob(activeJob.id)
                : undefined
            }
          />
        </div>
      ) : (
        <p className="mt-2 text-xs text-gray-500">
          {t("{{rowCount}} rows · joined by", {
            rowCount: table.rowCount.toLocaleString(),
          })}{" "}
          {/* eslint-disable-next-line i18next/no-literal-string -- column identifiers */}
          <code className="text-gray-600 font-mono text-[11px]">
            {table.joinColumn}
          </code>
          {!sameJoinColumn && (
            <>
              {/* eslint-disable-next-line i18next/no-literal-string */}
              <span className="text-gray-400"> → </span>
              {/* eslint-disable-next-line i18next/no-literal-string -- column identifiers */}
              <code className="text-gray-600 font-mono text-[11px]">
                {table.overlayJoinColumn}
              </code>
            </>
          )}
        </p>
      )}
      {!activeJob && organism ? (
        <p className="mt-1 text-xs text-gray-500">
          {organism.classifiedCount != null && organism.valueCount != null
            ? t("Organisms: {{classified}}/{{total}} classified via {{column}}", {
                classified: organism.classifiedCount,
                total: organism.valueCount,
                column: organism.column,
              })
            : t("Organisms: {{column}}", {
                column: organism.column,
              })}
        </p>
      ) : null}
      {!activeJob ? (
        <>
          <DataTableDroppedSitesNotice columnStats={columnStats} />
          <DataTableTemporalReplaceNotice columnStats={columnStats} />
        </>
      ) : null}
      {settingsOpen ? (
        <DataTableSettingsModal
          table={table}
          onClose={() => setSettingsOpen(false)}
          onUpdateDetails={onUpdateDetails}
          onSetVisualizationSettings={onSetVisualizationSettings}
        />
      ) : null}
      {temporalOpen ? (
        <DataTableTemporalEditor
          table={table}
          tableOfContentsItemId={tableOfContentsItemId}
          job={job}
          open={temporalOpen}
          onClose={() => setTemporalOpen(false)}
          onJobStarted={onRefresh}
        />
      ) : null}
      {nodataOpen ? (
        <DataTableNodataEditor
          table={table}
          tableOfContentsItemId={tableOfContentsItemId}
          job={job}
          open={nodataOpen}
          onClose={() => setNodataOpen(false)}
          onJobStarted={onRefresh}
        />
      ) : null}
      {organismOpen ? (
        <DataTableOrganismEditor
          table={table}
          tableOfContentsItemId={tableOfContentsItemId}
          job={job}
          open={organismOpen}
          onClose={() => setOrganismOpen(false)}
          onJobStarted={onRefresh}
        />
      ) : null}
    </li>
  );
}

function tableStableKey(table: OverlayDataTableDetailsFragment) {
  return table.stableId || String(table.id);
}

function OpenDataTableConfigModal({
  table,
  tableOfContentsItemId,
  geostatsLayer,
  accessToken,
  job,
  tableJobs,
  uploadOverlayDataTable,
  onClose,
  onSaved,
}: {
  table: OverlayDataTableDetailsFragment;
  tableOfContentsItemId: number;
  geostatsLayer?: GeostatsLayer;
  accessToken?: string | null;
  job?: DataTableJob;
  tableJobs?: DataTableJob[];
  uploadOverlayDataTable?: ProjectBackgroundJobManager["uploadOverlayDataTable"];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { columnStats } = useDataTableColumnStats(
    columnStatsUrlForTable(table),
    accessToken
  );
  const activeJob = job && isActiveDataTableJob(job) ? job : undefined;
  const failedCompileJob =
    job &&
    job.state === ProjectBackgroundJobState.Failed &&
    (job.overlayDataTableUpload?.processingOptions as { kind?: string } | null)
      ?.kind === "compile_v2"
      ? job
      : undefined;

  return (
    <DataTableConfigModal
      key={tableStableKey(table)}
      table={table}
      tableOfContentsItemId={tableOfContentsItemId}
      geostatsLayer={geostatsLayer}
      columnStats={columnStats}
      accessToken={accessToken}
      activeJob={activeJob}
      latestJob={job}
      tableJobs={tableJobs}
      lastFailedCompileJob={failedCompileJob}
      uploadOverlayDataTable={uploadOverlayDataTable}
      onClose={onClose}
      onSaved={onSaved}
    />
  );
}

function DropToAddDataTableRow({ fileName }: { fileName?: string }) {
  const { t } = useTranslation("admin:data");
  const title = fileName
    ? fileName.replace(/\.[^.]+$/, "")
    : t("New data table");
  return (
    <motion.li
      initial={{ opacity: 0, y: -10, height: 0 }}
      animate={{ opacity: 1, y: 0, height: "auto" }}
      exit={{ opacity: 0, y: -8, height: 0 }}
      transition={{ duration: 0.2, ease: "easeOut" }}
      className="overflow-hidden"
    >
      <div className="rounded-lg border-2 border-dashed border-primary-400 bg-primary-50 p-3 shadow-sm">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary-100 text-primary-700">
            <PlusIcon className="h-5 w-5" aria-hidden />
          </span>
          <div className="min-w-0">
            <div className="truncate font-medium text-primary-900">{title}</div>
            <p className="mt-0.5 text-xs text-primary-700">
              {t("Drop to add a new data table to this layer")}
            </p>
          </div>
        </div>
      </div>
    </motion.li>
  );
}

function PendingDataTableUploadRow({
  job,
  onDismissJob,
}: {
  job: DataTableJob;
  onDismissJob: (jobId: string) => void;
}) {
  const filename =
    job.overlayDataTableUpload?.filename ||
    job.title
      ?.replace(/^Replacement data table /, "")
      .replace(/^Data table /, "");

  return (
    <li className="rounded-lg border border-dashed border-primary-200 bg-primary-50/40 p-3 shadow-sm space-y-1.5">
      <p className="text-sm font-medium text-gray-900 truncate">{filename}</p>
      <DataTableUploadJobProgress
        job={job}
        onDismiss={
          job.state === ProjectBackgroundJobState.Failed
            ? () => onDismissJob(job.id)
            : undefined
        }
      />
    </li>
  );
}

export default function RelatedDataTables({ item }: RelatedDataTablesProps) {
  const { t } = useTranslation("admin:data");
  const { data: projectMeta } = useCurrentProjectMetadata();
  const dataTablesV2Admin = Boolean(
    projectMeta?.project?.featureFlags?.dataTablesV2Admin
  );
  const [uploadOpen, setUploadOpen] = useState(false);
  const [replaceId, setReplaceId] = useState<number | undefined>();
  const [configModalTableKey, setConfigModalTableKey] = useState<string | null>(
    null
  );
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [dropError, setDropError] = useState<string | null>(null);
  const [isTableDropActive, setIsTableDropActive] = useState(false);
  const [draggedTableFileName, setDraggedTableFileName] = useState<
    string | undefined
  >();
  const { manager } = useContext(ProjectBackgroundJobContext);

  useRegisterDropTarget({
    id: "tables-tab",
    priority: DROP_TARGET_PRIORITY.editorTab,
    intent: { kind: "createDataTable", tableOfContentsItemId: item.id },
    enabled: !uploadOpen && !configModalTableKey,
  });
  const client = useApolloClient();
  const { confirmDelete } = useDialog();

  const { data, refetch } = useGetLayerItemQuery({
    variables: { id: item.id },
    fetchPolicy: "cache-and-network",
  });

  const layerItem = data?.tableOfContentsItem ?? item;
  const tables = layerItem.overlayDataTables || [];
  const openConfigTable = useMemo(
    () =>
      configModalTableKey
        ? tables.find((t) => tableStableKey(t) === configModalTableKey) ?? null
        : null,
    [configModalTableKey, tables]
  );
  const layer = layerItem.dataLayer;
  const source = layer?.dataSource;
  const geostatsLayer: GeostatsLayer | undefined = useMemo(() => {
    const layers = (source?.geostats?.layers || []) as GeostatsLayer[];
    if (!layer) {
      return undefined;
    }
    return (
      layers.find((entry) =>
        layer.sourceLayer ? entry.layer === layer.sourceLayer : true
      ) || layers[0]
    );
  }, [layer, source?.geostats?.layers]);
  const overlayJoinColumn = layerItem.dataTableJoinColumn || "";

  const changeLogRefetchQueries = useMemo(
    () => [...dataTableChangeLogRefetchQueries(layerItem.id)],
    [layerItem.id],
  );

  const refetchTablesAndHistory = useCallback(async () => {
    await refetch();
    await client.refetchQueries({
      include: changeLogRefetchQueries as Parameters<
        typeof client.refetchQueries
      >[0]["include"],
    });
  }, [refetch, client, changeLogRefetchQueries]);

  const [updateTableDetails] = useUpdateOverlayDataTableDetailsMutation({
    refetchQueries: changeLogRefetchQueries,
  });
  const [deleteTable] = useSoftDeleteOverlayDataTableMutation({
    refetchQueries: changeLogRefetchQueries,
  });
  const [setVisualizationSettingsMutation] =
    useSetOverlayDataTableVisualizationSettingsMutation({
      refetchQueries: changeLogRefetchQueries,
    });

  const onSetVisualizationSettings = useCallback(
    async (
      id: number,
      visualizationColumns: string[],
      visualizationOps: string[],
      requiredFilterColumns: string[],
      hiddenFilterColumns: string[],
      filterColumnLabels: Record<string, string>,
      calculationMode: CalculationModeChoice,
      additionalReplicateIdentifiers: string[],
      replicateLabel: string,
      replicateLabelCustom: string | null,
      withinReplicateOperations: { [column: string]: WithinReplicateOp },
      acrossReplicateOperations: { [column: string]: DataTableAggregation[] },
      subjectColumn: string | null,
      observationDetailColumns: string[],
      coverageMode: CoverageModeChoice,
      effortMarkerValues: string[],
      excludedValues: { [column: string]: string[] }
    ) => {
      await setVisualizationSettingsMutation({
        variables: {
          id,
          visualizationColumns,
          visualizationOps,
          requiredFilterColumns,
          hiddenFilterColumns,
          filterColumnLabels,
          calculationMode,
          additionalReplicateIdentifiers,
          replicateLabel,
          replicateLabelCustom,
          withinReplicateOperations,
          acrossReplicateOperations,
          subjectColumn,
          observationDetailColumns,
          coverageMode,
          effortMarkerValues,
          excludedValues,
        },
      });
    },
    [setVisualizationSettingsMutation]
  );

  const dataTableJobs = useMemo(
    () =>
      (layerItem.projectBackgroundJobs || []).filter(
        (job) => job.type === ProjectBackgroundJobType.DataTableUpload
      ),
    [layerItem.projectBackgroundJobs]
  );

  const activeDataTableJobs = useMemo(
    () => dataTableJobs.filter(isActiveDataTableJob),
    [dataTableJobs]
  );

  const pendingNewUploadJobs = useMemo(
    () =>
      activeDataTableJobs.filter(
        (job) =>
          !job.overlayDataTableUpload?.replaceOverlayDataTableId &&
          !job.overlayDataTableUpload?.reprocessOfOverlayDataTableId
      ),
    [activeDataTableJobs]
  );

  const onUploadStarted = useCallback(() => {
    void refetchTablesAndHistory();
  }, [refetchTablesAndHistory]);

  const onDismissJob = useCallback(
    async (jobId: string) => {
      if (manager) {
        await manager.dismissFailedUpload(jobId);
        await refetchTablesAndHistory();
      }
    },
    [manager, refetchTablesAndHistory],
  );

  const hasActiveUploads = activeDataTableJobs.some(
    (job) => job.state !== ProjectBackgroundJobState.Failed,
  );

  const trackedJobStatesRef = useRef<Map<string, ProjectBackgroundJobState>>(
    new Map(),
  );

  useEffect(() => {
    let shouldRefetch = false;
    for (const job of dataTableJobs) {
      const previousState = trackedJobStatesRef.current.get(job.id);
      if (
        previousState &&
        previousState !== ProjectBackgroundJobState.Complete &&
        previousState !== ProjectBackgroundJobState.Failed &&
        (job.state === ProjectBackgroundJobState.Complete ||
          job.state === ProjectBackgroundJobState.Failed)
      ) {
        shouldRefetch = true;
      }
      trackedJobStatesRef.current.set(job.id, job.state);
    }
    if (shouldRefetch) {
      void refetchTablesAndHistory();
    }
  }, [dataTableJobs, refetchTablesAndHistory]);

  useEffect(() => {
    if (!hasActiveUploads) {
      return;
    }
    const intervalId = window.setInterval(() => {
      void refetchTablesAndHistory();
    }, 3000);
    return () => window.clearInterval(intervalId);
  }, [hasActiveUploads, refetchTablesAndHistory]);

  const openUploadModal = useCallback(() => {
    setReplaceId(undefined);
    setPendingFile(null);
    setDropError(null);
    setUploadOpen(true);
  }, []);

  const onDroppedTableFiles = useCallback(
    (files: File[]) => {
      const picked = pickDataTableDrop(files);
      if (!picked.ok) {
        setDropError(
          picked.reason === "multiple"
            ? t("Drop a single CSV, TSV, or TXT file.")
            : t("Data tables accept .csv, .tsv, or .txt files with a header row.")
        );
        return;
      }
      setDropError(null);
      setReplaceId(undefined);
      setPendingFile(picked.file);
      setUploadOpen(true);
    },
    [t]
  );

  const onTableDropStateChange = useCallback(
    (state: { isDragActive: boolean; draggedFileNames: string[] }) => {
      setIsTableDropActive((prev) =>
        prev === state.isDragActive ? prev : state.isDragActive
      );
      setDraggedTableFileName((prev) => {
        const next = state.draggedFileNames[0];
        return prev === next ? prev : next;
      });
    },
    []
  );

  return (
    <>
    <LocalFileDropzone
      accept={DATA_TABLE_FILE_ACCEPT}
      disabled={uploadOpen || Boolean(openConfigTable)}
      onFiles={onDroppedTableFiles}
      onDragStateChange={onTableDropStateChange}
      label={t("Drop a CSV to add a data table")}
      className="mt-6"
      dragClassName=""
    >
      <div className="flex items-start justify-between gap-4 mb-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-gray-900">
            {t("Related Data Tables")}
          </h3>
          <p className="mt-1 text-sm text-gray-500 max-w-prose">
            {t(
              "Upload CSV tables linked to this layer by a join column—for example species counts per site or survey results per polygon."
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={openUploadModal}
          className="shrink-0 whitespace-nowrap inline-flex items-center rounded-md border border-transparent bg-primary-600 px-3 py-1.5 text-sm font-medium text-white shadow-sm hover:bg-primary-500 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:ring-offset-2"
        >
          {t("Upload Table")}
        </button>
      </div>
      {tables.length === 0 &&
      pendingNewUploadJobs.length === 0 &&
      !isTableDropActive ? (
        <div className="rounded-lg border border-dashed border-gray-300 bg-gray-50 px-4 py-6 text-center">
          <p className="text-sm text-gray-600">
            {t("No data tables associated with this layer.")}{" "}
            {t("Drag and drop a CSV here, or upload a table.")}
          </p>
          <button
            type="button"
            className="mt-2 text-sm font-medium text-primary-600 hover:text-primary-500"
            onClick={openUploadModal}
          >
            {t("Upload your first table")}
          </button>
        </div>
      ) : (
        <ul className="space-y-2">
          <AnimatePresence>
            {isTableDropActive ? (
              <DropToAddDataTableRow
                key="drop-to-add-data-table"
                fileName={draggedTableFileName}
              />
            ) : null}
          </AnimatePresence>
          {pendingNewUploadJobs.map((job) => (
            <PendingDataTableUploadRow
              key={job.id}
              job={job}
              onDismissJob={onDismissJob}
            />
          ))}
          {tables.map((table) => (
            <DataTableRow
              key={table.id}
              table={table}
              tableOfContentsItemId={layerItem.id}
              job={getJobForTable(table.id, dataTableJobs)}
              onDismissJob={onDismissJob}
              onUpdateDetails={(id, name, description) =>
                updateTableDetails({
                  variables: { id, name, description },
                }).then(() => refetchTablesAndHistory())
              }
              onDelete={(id) =>
                confirmDelete({
                  message: t("Delete data table?"),
                  description: t(
                    "\"{{name}}\" will no longer be available for display or analysis. Previous uploads remain in the change history.",
                    { name: table.name },
                  ),
                  onDelete: async () => {
                    await deleteTable({ variables: { id } });
                    await refetchTablesAndHistory();
                  },
                })
              }
              onSetVisualizationSettings={onSetVisualizationSettings}
              onRefresh={() => {
                void refetchTablesAndHistory();
              }}
              onReplace={(id) => {
                setReplaceId(id);
                setPendingFile(null);
                setDropError(null);
                setUploadOpen(true);
              }}
              onOpenV2Config={() =>
                setConfigModalTableKey(tableStableKey(table))
              }
            />
          ))}
        </ul>
      )}
      {dropError ? (
        <p className="mt-3 text-sm text-red-700" role="alert">
          {dropError}
        </p>
      ) : null}
    </LocalFileDropzone>
      <DataTableUploadModal
        open={uploadOpen}
        onClose={() => {
          setUploadOpen(false);
          setPendingFile(null);
        }}
        tableOfContentsItemId={layerItem.id}
        geostatsLayer={geostatsLayer}
        canonicalOverlayJoinColumn={overlayJoinColumn}
        replaceTableId={replaceId}
        initialFile={pendingFile}
        initialDerivedProductVersion={dataTablesV2Admin ? "0" : undefined}
        onUploadStarted={onUploadStarted}
        uploadOverlayDataTable={manager?.uploadOverlayDataTable.bind(manager)}
      />
      {openConfigTable ? (
        <OpenDataTableConfigModal
          table={openConfigTable}
          tableOfContentsItemId={layerItem.id}
          geostatsLayer={geostatsLayer}
          accessToken={projectMeta?.project?.mapAccessToken}
          job={getJobForTable(openConfigTable.id, dataTableJobs)}
          tableJobs={getJobsForTable(openConfigTable.id, dataTableJobs)}
          uploadOverlayDataTable={manager?.uploadOverlayDataTable.bind(manager)}
          onClose={() => setConfigModalTableKey(null)}
          onSaved={() => {
            void refetchTablesAndHistory();
          }}
        />
      ) : null}
    </>
  );
}
