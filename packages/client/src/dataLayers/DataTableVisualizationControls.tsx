import { useContext, useEffect, useMemo } from "react";
import { CaretDownIcon, CheckIcon } from "@radix-ui/react-icons";
import * as Select from "@radix-ui/react-select";
import { useTranslation } from "react-i18next";
import { MapManagerContext, MapOverlayContext } from "./MapContextManager";
import {
  acrossOpsForColumn,
  allowedDataTableVisualizationColumns,
  DATA_TABLE_AGGREGATIONS,
  DataTableAggregation,
  DataTableFilter,
  DataTableVisualizationMetadata,
  dataTableFilterLabel,
  excludedVisualizationFilterColumns,
  hiddenDataTableFilterColumns,
  isDataTableV2Metadata,
  omitFiltersForColumns,
  parseAcrossReplicateOperations,
  parseFilterColumnLabels,
  effectiveDataTableVisualizationColumn,
  requiredDataTableFilterColumns,
  resolveDataTableUnitLabel,
  resolveDataTableVisualizationSettings,
  resolveV2ColumnCalculation,
} from "./dataTableQueryApi";
import { ensureRequiredDataTableFilters } from "./DataTableFilterControls";
import {
  DataTableColumnStatsState,
  columnStatsUrlForTable,
  numericColumnNames,
} from "./useDataTableColumnStats";
import clsx from "clsx";

export function DataTableVisualizationLabel({
  op,
  column,
  columnLabels,
  unitLabel,
  className,
}: {
  op: DataTableAggregation;
  column?: string;
  columnLabels?: Record<string, string>;
  unitLabel?: string | null;
  className?: string;
}) {
  const { t } = useTranslation("homepage");
  const baseLabel =
    op === "count" && !column
      ? t("Count")
      : column
        ? t("{{op}} of {{column}}", {
            op,
            column: dataTableFilterLabel(column, columnLabels),
          })
        : op;
  return (
    <span className={className}>
      {unitLabel
        ? t("{{label}} per {{unit}}", { label: baseLabel, unit: unitLabel })
        : baseLabel}
    </span>
  );
}

/**
 * Compact non-native select styled like the filter value chips.
 * Options can later grow a `description` field without changing the trigger.
 */
function InlineSelect({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: string;
  options: { value: string; label: string; description?: string }[];
  onChange: (value: string) => void;
  ariaLabel: string;
}) {
  const selected = options.find((option) => option.value === value);
  return (
    <Select.Root value={value} onValueChange={onChange}>
      <Select.Trigger
        aria-label={ariaLabel}
        className={clsx(
          "inline-flex max-w-full min-w-0 items-center gap-1 rounded-md border border-gray-300 bg-white px-1.5 py-0.5",
          "text-xs font-medium text-gray-700",
          "hover:bg-gray-50",
          "focus:outline-none focus:ring-0 focus:border-gray-300",
          "focus-visible:ring-1 focus-visible:ring-primary-500 focus-visible:border-primary-500",
          "data-[state=open]:bg-gray-50"
        )}
      >
        <Select.Value asChild>
          <span className="truncate">{selected?.label || value}</span>
        </Select.Value>
        <Select.Icon className="flex-none text-gray-400">
          <CaretDownIcon className="w-3 h-3" />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content
          position="popper"
          sideOffset={4}
          align="start"
          className="z-[110] max-h-56 min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-md border border-black/10 bg-white shadow-lg data-[state=open]:data-[side=bottom]:animate-slideUpAndFade data-[state=open]:data-[side=top]:animate-slideDownAndFade"
        >
          <Select.Viewport className="p-1">
            {options.map((option) => (
              <Select.Item
                key={option.value}
                value={option.value}
                className={clsx(
                  "relative flex cursor-pointer select-none items-start gap-2 rounded px-2 py-1.5 pr-7 text-xs outline-none",
                  "text-gray-800 data-[highlighted]:bg-gray-50 data-[state=checked]:bg-primary-50/60"
                )}
              >
                <div className="min-w-0 flex-1">
                  <Select.ItemText>
                    <span className="block truncate font-medium">
                      {option.label}
                    </span>
                  </Select.ItemText>
                  {option.description && (
                    <span className="mt-0.5 block text-[10px] leading-snug text-gray-500">
                      {option.description}
                    </span>
                  )}
                </div>
                <Select.ItemIndicator className="absolute right-2 top-1.5 text-primary-600">
                  <CheckIcon className="w-3.5 h-3.5" />
                </Select.ItemIndicator>
              </Select.Item>
            ))}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
}

/**
 * Inline column/op controls for an activated data table visualization.
 * Renders as a compact subheading, e.g. "▼ mean of ▼ count".
 */
export default function DataTableVisualizationControls({
  layerId,
  metadata,
  columnStatsState,
  metadataLoading,
  omittedFilterColumns,
}: {
  layerId: string;
  metadata: DataTableVisualizationMetadata;
  columnStatsState?: DataTableColumnStatsState;
  metadataLoading?: boolean;
  omittedFilterColumns?: string[];
}) {
  const { t } = useTranslation("homepage");
  const { manager } = useContext(MapManagerContext);
  const { layerStatesByTocStaticId } = useContext(MapOverlayContext);
  const dataTable = layerStatesByTocStaticId[layerId]?.dataTable;

  const allowedColumns = useMemo(
    () => (metadata.visualizationColumns || []).filter(Boolean) as string[],
    [metadata.visualizationColumns]
  );
  const allowedOps = useMemo(
    () =>
      (metadata.visualizationOps || []).filter(
        Boolean
      ) as DataTableAggregation[],
    [metadata.visualizationOps]
  );
  const columnStats = columnStatsState?.columnStats;
  const error = columnStatsState?.error;
  const columnLabels = useMemo(
    () => parseFilterColumnLabels(metadata.filterColumnLabels),
    [metadata.filterColumnLabels]
  );
  // Prefer GraphQL columnStatsUrl; fall back to rewriting queryUrl
  // (/query → /column-stats.json) when the API host env is missing.
  const resolvedColumnStatsUrl = columnStatsUrlForTable(metadata);
  const loading = Boolean(
    metadataLoading ||
      columnStatsState?.loading ||
      (resolvedColumnStatsUrl && !columnStatsState)
  );

  // Empty admin visualizationColumns ⇒ all numeric columns are valid choices.
  const columnChoices: string[] = useMemo(
    () => allowedDataTableVisualizationColumns(metadata, numericColumnNames(columnStats)),
    [columnStats, metadata]
  );
  const isV2 = isDataTableV2Metadata(metadata);
  const replicateMode = metadata.calculationMode === "replicates";

  const userChoice = useMemo(
    () => ({
      column: dataTable?.column,
      op: dataTable?.op,
      filters: dataTable?.filters,
    }),
    [dataTable?.column, dataTable?.filters, dataTable?.op]
  );
  const resolved = resolveDataTableVisualizationSettings(metadata, userChoice);
  // Use the query column, not a raw stored pick. A first-numeric default
  // (e.g. Latitude) can linger after admin limits the table to Amount.
  const effectiveColumn = effectiveDataTableVisualizationColumn(
    resolved,
    columnChoices
  );
  const v2WithinOp = isV2
    ? resolveV2ColumnCalculation(metadata, effectiveColumn).withinReplicateOp
    : null;
  const opChoices = isV2
    ? (["mean"] as DataTableAggregation[])
    : replicateMode
      ? acrossOpsForColumn(
          parseAcrossReplicateOperations(metadata.acrossReplicateOperations),
          effectiveColumn
        )
      : allowedOps.length > 0
        ? allowedOps
        : DATA_TABLE_AGGREGATIONS;
  const unitLabel = resolveDataTableUnitLabel(t, metadata);
  const showColumn = resolved.op !== "count" || Boolean(effectiveColumn);
  const tableStableId = dataTable?.stableId;

  const reconcileFiltersForColumn = (
    currentFilters: DataTableFilter[] | undefined,
    nextColumn: string | undefined
  ): DataTableFilter[] | undefined => {
    const excludedForNext = [
      ...excludedVisualizationFilterColumns(
        metadata,
        numericColumnNames(columnStats),
        nextColumn
      ),
      ...hiddenDataTableFilterColumns(metadata),
      ...(omittedFilterColumns || []),
    ];
    const stripped = omitFiltersForColumns(currentFilters, excludedForNext);
    const requiredCols = requiredDataTableFilterColumns(metadata);
    if (columnStats?.columns?.length && requiredCols.length > 0) {
      return ensureRequiredDataTableFilters(
        stripped,
        requiredCols,
        columnStats.columns,
        excludedForNext
      );
    }
    return stripped;
  };

  // Persist a default column/op once column-stats (or admin constraints)
  // make one available, so the map query can start without a separate
  // settings step. Call the manager directly — don't route through a
  // render-scoped helper omitted from the dependency list.
  useEffect(() => {
    if (loading || error || !effectiveColumn || !tableStableId || !manager) {
      return;
    }
    const latest = manager.getLayerDataTable?.(layerId);
    if (!latest?.stableId || latest.stableId !== tableStableId) {
      return;
    }
    const latestColumn = latest.column;
    const latestOp = latest.op;
    if (latestColumn === effectiveColumn && latestOp === resolved.op) {
      return;
    }
    const excludedForEffective = [
      ...excludedVisualizationFilterColumns(
        metadata,
        numericColumnNames(columnStats),
        effectiveColumn
      ),
      ...hiddenDataTableFilterColumns(metadata),
      ...(omittedFilterColumns || []),
    ];
    const stripped = omitFiltersForColumns(latest.filters, excludedForEffective);
    const requiredCols = requiredDataTableFilterColumns(metadata);
    const nextFilters =
      columnStats?.columns?.length && requiredCols.length > 0
        ? ensureRequiredDataTableFilters(
            stripped,
            requiredCols,
            columnStats.columns,
            excludedForEffective
          )
        : stripped;
    manager.setLayerDataTable(layerId, {
      stableId: latest.stableId,
      column: effectiveColumn,
      op: resolved.op,
      filters: nextFilters,
    });
  }, [
    manager,
    layerId,
    tableStableId,
    effectiveColumn,
    resolved.op,
    metadata,
    columnStats,
    omittedFilterColumns,
    userChoice.column,
    userChoice.op,
    userChoice.filters,
    loading,
    error,
  ]);

  const showColumnSelect = columnChoices.length > 1;
  const showOpSelect = opChoices.length > 1;
  const opOptions = opChoices.map((op) => ({ value: op, label: op }));
  const columnOptions = columnChoices.map((column) => ({
    value: column,
    label: dataTableFilterLabel(column, columnLabels),
  }));

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-gray-500">
        <span>{t("Showing")}</span>
        {showOpSelect ? (
          <InlineSelect
            ariaLabel={t("Calculation")}
            value={resolved.op}
            options={opOptions}
            onChange={(value) => {
              if (!tableStableId) return;
              const latest = manager?.getLayerDataTable?.(layerId);
              if (!latest?.stableId || latest.stableId !== tableStableId) {
                return;
              }
              manager?.setLayerDataTable(layerId, {
                stableId: latest.stableId,
                column: latest.column,
                op: value as DataTableAggregation,
                filters: latest.filters,
              });
            }}
          />
        ) : (
          <span className="font-medium text-gray-700">{resolved.op}</span>
        )}
        {showColumn && (
          <>
            <span className="text-gray-400">{t("of")}</span>
            {showColumnSelect ? (
              <InlineSelect
                ariaLabel={t("Value column")}
                value={effectiveColumn || ""}
                options={columnOptions}
                onChange={(value) => {
                  if (!tableStableId) return;
                  const latest = manager?.getLayerDataTable?.(layerId);
                  if (!latest?.stableId || latest.stableId !== tableStableId) {
                    return;
                  }
                  manager?.setLayerDataTable(layerId, {
                    stableId: latest.stableId,
                    column: value,
                    op: latest.op,
                    filters: reconcileFiltersForColumn(latest.filters, value),
                  });
                }}
              />
            ) : (
              <span className="font-medium text-gray-700">
                {effectiveColumn
                  ? dataTableFilterLabel(effectiveColumn, columnLabels)
                  : effectiveColumn}
              </span>
            )}
          </>
        )}
        {unitLabel ? (
          <span
            className="inline-flex items-center gap-x-1.5"
            title={
              v2WithinOp
                ? v2WithinOp === "mean"
                  ? t(
                      "Values are averaged within each {{unit}}, then averaged across {{unit}}s.",
                      { unit: unitLabel }
                    )
                  : t(
                      "Values are summed within each {{unit}}, then averaged across {{unit}}s.",
                      { unit: unitLabel }
                    )
                : undefined
            }
          >
            <span className="text-gray-400">{t("per")}</span>
            <span className="font-medium text-gray-700">{unitLabel}</span>
          </span>
        ) : null}
      </div>
      {allowedColumns.length === 0 && loading && (
        <p className="text-xs text-gray-400 italic">
          {t("Loading column metadata...")}
        </p>
      )}
      {allowedColumns.length === 0 && !loading && error && (
        <p className="text-xs text-red-500">
          {t("Unable to load column metadata.")}
        </p>
      )}
      {allowedColumns.length === 0 &&
        !loading &&
        !error &&
        !resolvedColumnStatsUrl && (
          <p className="text-xs text-gray-400 italic">
            {t("Column metadata is not available for this table.")}
          </p>
        )}
      {allowedColumns.length === 0 &&
        !loading &&
        !error &&
        resolvedColumnStatsUrl &&
        columnChoices.length === 0 && (
          <p className="text-xs text-gray-400 italic">
            {t("No numeric columns available to visualize.")}
          </p>
        )}
    </div>
  );
}
