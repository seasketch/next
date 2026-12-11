import { Trans, useTranslation } from "react-i18next";
import { DataTablesColumnStats } from "@seasketch/geostats-types";
import { DownloadIcon } from "@radix-ui/react-icons";
import {
  isInternalWhenColumn,
  temporalSourceFilterColumns,
} from "../../../../../dataLayers/dataTableQueryApi";
import { numericColumnNames } from "../../../../../dataLayers/useDataTableColumnStats";
import { DataTableV2Draft } from "../draftState";
import Callout from "../components/Callout";
import ColumnToggle from "../components/ColumnToggle";
import ConfigSection from "../components/ConfigSection";
import {
  emptyStateClassName,
  helpTextClassName,
  inputClassName,
  labelClassName,
  secondaryButtonClassName,
} from "../components/fieldStyles";
import useColumnHints from "../components/useColumnHints";

const DESCRIPTION_MAX_LENGTH = 200;

export default function BasicsSection({
  draft,
  onChange,
  joinColumn,
  overlayJoinColumn,
  columnStats,
  originalCsvHref,
  sourceCsvFilename,
}: {
  draft: DataTableV2Draft;
  onChange: (patch: Partial<DataTableV2Draft>) => void;
  joinColumn: string;
  overlayJoinColumn: string;
  columnStats?: DataTablesColumnStats;
  originalCsvHref?: string | null;
  sourceCsvFilename?: string | null;
}) {
  const { t } = useTranslation("admin:data");
  const columnHint = useColumnHints(columnStats);

  // Numeric columns already used as dates or to identify a sampling unit are
  // not measurements. Keep any that are already selected so they can be
  // turned off.
  const usedElsewhere = new Set<string>([
    joinColumn,
    ...temporalSourceFilterColumns(draft.temporal),
    ...draft.additionalReplicateIdentifiers,
  ]);
  const measurementCandidates = numericColumnNames(columnStats).filter(
    (column) =>
      !isInternalWhenColumn(column) &&
      (!usedElsewhere.has(column) ||
        draft.visualizationColumns.includes(column))
  );

  const toggleMeasurement = (column: string) => {
    const selected = draft.visualizationColumns.includes(column);
    onChange({
      visualizationColumns: selected
        ? draft.visualizationColumns.filter((c) => c !== column)
        : [...draft.visualizationColumns, column],
    });
  };

  const defaultMeasurement = draft.visualizationColumns[0];
  const rowCount = columnStats?.rowCount;

  return (
    <div className="divide-y divide-gray-200">
      <ConfigSection title={t("Name and description")}>
        <div className="max-w-3xl space-y-4">
          <div className="space-y-1">
            <label htmlFor="data-table-name" className={labelClassName}>
              {t("Table name")}
            </label>
            <input
              id="data-table-name"
              type="text"
              value={draft.name}
              onChange={(e) => onChange({ name: e.target.value })}
              className={inputClassName}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="data-table-description" className={labelClassName}>
              {t("Description")}
            </label>
            <textarea
              id="data-table-description"
              rows={2}
              maxLength={DESCRIPTION_MAX_LENGTH}
              value={draft.description}
              onChange={(e) => onChange({ description: e.target.value })}
              className={inputClassName}
            />
            <p className={helpTextClassName}>
              {t(
                "Optional. Shown to map users under the table name. {{used}} of {{max}} characters.",
                {
                  used: draft.description.length,
                  max: DESCRIPTION_MAX_LENGTH,
                }
              )}
            </p>
          </div>
        </div>
      </ConfigSection>

      <ConfigSection
        title={t("Measurements")}
        description={t(
          "The numeric columns map users can display, such as count, biomass, or percent cover. Each one is summarized per sampling unit and then averaged at each site."
        )}
      >
        {measurementCandidates.length === 0 ? (
          <div className={emptyStateClassName}>
            {t("This file has no numeric columns that could be measurements.")}
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {measurementCandidates.map((column) => (
              <ColumnToggle
                key={column}
                label={column}
                hint={columnHint(column)}
                selected={draft.visualizationColumns.includes(column)}
                onClick={() => toggleMeasurement(column)}
              />
            ))}
          </div>
        )}
        {measurementCandidates.length > 0 &&
          (defaultMeasurement ? (
            <p className={helpTextClassName}>
              <Trans ns="admin:data">
                Map users see{" "}
                <span className="font-mono text-gray-700">
                  {{ defaultMeasurement }}
                </span>{" "}
                first, because it was selected first.
              </Trans>
            </p>
          ) : (
            <Callout level="warning">
              {t("Select at least one measurement before saving.")}
            </Callout>
          ))}
      </ConfigSection>

      <ConfigSection title={t("Uploaded file")}>
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-md border border-gray-200 bg-gray-50 px-4 py-3">
          <div className="min-w-0 space-y-1 text-sm">
            <div className="break-all font-medium text-gray-900">
              {sourceCsvFilename || t("Original file name not recorded")}
            </div>
            <div className="text-gray-500">
              {typeof rowCount === "number" && (
                <span>
                  {t("{{rows}} rows.", { rows: rowCount.toLocaleString() })}{" "}
                </span>
              )}
              <Trans ns="admin:data">
                Rows are placed on the map by matching{" "}
                <span className="font-mono text-gray-700">
                  {{ joinColumn }}
                </span>{" "}
                to{" "}
                <span className="font-mono text-gray-700">
                  {{ overlayJoinColumn }}
                </span>{" "}
                on the map layer.
              </Trans>
            </div>
          </div>
          {sourceCsvFilename && originalCsvHref && (
            <a
              href={originalCsvHref}
              download={sourceCsvFilename}
              className={secondaryButtonClassName}
            >
              <DownloadIcon className="h-4 w-4" />
              <span>{t("Download original file")}</span>
            </a>
          )}
        </div>
      </ConfigSection>
    </div>
  );
}
