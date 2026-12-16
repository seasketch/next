import { useCallback, useEffect, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import {
  DataTablesColumnStats,
  GeostatsLayer,
} from "@seasketch/geostats-types";
import {
  DownloadIcon,
  FileTextIcon,
  UpdateIcon,
  UploadIcon,
} from "@radix-ui/react-icons";
import Spinner from "../../../../../components/Spinner";
import {
  isInternalWhenColumn,
  temporalSourceFilterColumns,
} from "../../../../../dataLayers/dataTableQueryApi";
import { numericColumnNames } from "../../../../../dataLayers/useDataTableColumnStats";
import { useRegisterDropTarget } from "../../../../uploads/DataAdminDropTargetContext";
import { DROP_TARGET_PRIORITY } from "../../../../uploads/dropTargets";
import LocalFileDropzone from "../../../../uploads/LocalFileDropzone";
import {
  DATA_TABLE_FILE_ACCEPT,
  pickDataTableDrop,
} from "../../../../uploads/uploadFileTypes";
import {
  analyzeDataTableCsvFile,
  DataTableCsvJoinColumnPicker,
  DataTableCsvPreview,
  DataTableCsvPreviewTable,
  formatCsvFileSize,
  JoinMismatchNotice,
  ReplaceTableFileRequest,
} from "../../DataTableCsvAnalysis";
import {
  JoinColumnCandidate,
  unmatchedJoinFractionBlocksUpload,
} from "../../detectJoinColumn";
import { DataTableV2Draft } from "../draftState";
import Callout from "../components/Callout";
import ColumnToggle from "../components/ColumnToggle";
import ConfigSection from "../components/ConfigSection";
import {
  emptyStateClassName,
  helpTextClassName,
  inputClassName,
  labelClassName,
  primaryButtonClassName,
  secondaryButtonClassName,
} from "../components/fieldStyles";
import useColumnHints from "../components/useColumnHints";

const DESCRIPTION_MAX_LENGTH = 200;

export default function BasicsSection({
  draft,
  onChange,
  tableId,
  tableVersion,
  tableOfContentsItemId,
  joinColumn,
  overlayJoinColumn,
  geostatsLayer,
  columnStats,
  originalCsvHref,
  sourceCsvFilename,
  canReplaceFile,
  onReplaceFile,
}: {
  draft: DataTableV2Draft;
  onChange: (patch: Partial<DataTableV2Draft>) => void;
  tableId: number;
  tableVersion: number;
  tableOfContentsItemId: number;
  joinColumn: string;
  overlayJoinColumn: string;
  geostatsLayer?: GeostatsLayer;
  columnStats?: DataTablesColumnStats;
  originalCsvHref?: string | null;
  sourceCsvFilename?: string | null;
  canReplaceFile?: boolean;
  onReplaceFile?: (request: ReplaceTableFileRequest) => Promise<void>;
}) {
  const { t } = useTranslation("admin:data");
  const columnHint = useColumnHints(columnStats);

  // Inline replacement workflow state
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [stagedFile, setStagedFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<DataTableCsvPreview | null>(null);
  const [stagedJoinColumn, setStagedJoinColumn] = useState("");
  const [stagedOverlayJoinColumn, setStagedOverlayJoinColumn] = useState("");
  const [candidates, setCandidates] = useState<JoinColumnCandidate[]>([]);
  const [detectedDelimiter, setDetectedDelimiter] = useState(",");
  const [analyzing, setAnalyzing] = useState(false);
  const [startingUpload, setStartingUpload] = useState(false);
  const [replaceError, setReplaceError] = useState<string | null>(null);
  const analysisGeneration = useRef(0);

  const resetReplaceState = useCallback(() => {
    analysisGeneration.current++;
    setStagedFile(null);
    setPreview(null);
    setStagedJoinColumn("");
    setStagedOverlayJoinColumn("");
    setCandidates([]);
    setDetectedDelimiter(",");
    setAnalyzing(false);
    setStartingUpload(false);
    setReplaceError(null);
  }, []);

  // Reset staged replacement whenever the underlying table row changes
  // (e.g. after a replacement finishes).
  useEffect(() => {
    resetReplaceState();
    setReplaceOpen(false);
  }, [tableId, resetReplaceState]);

  useRegisterDropTarget({
    id: "table-config-replace-file",
    priority: DROP_TARGET_PRIORITY.modal,
    intent: {
      kind: "replaceDataTable",
      tableOfContentsItemId,
      replaceTableId: tableId,
    },
    enabled: Boolean(canReplaceFile && onReplaceFile),
  });

  const analyzeFile = useCallback(
    async (selected: File) => {
      const generation = ++analysisGeneration.current;
      const isCurrent = () => analysisGeneration.current === generation;
      setAnalyzing(true);
      setReplaceError(null);
      setPreview(null);
      setStagedJoinColumn("");
      setStagedOverlayJoinColumn("");
      setCandidates([]);
      try {
        const result = await analyzeDataTableCsvFile({
          file: selected,
          geostatsLayer,
          canonicalOverlayJoinColumn: overlayJoinColumn,
          preferredJoinColumn: joinColumn,
        });
        if (!isCurrent()) return;
        if (!result.ok) {
          if (result.preview) setPreview(result.preview);
          if (result.delimiter) setDetectedDelimiter(result.delimiter);
          if (result.candidates) setCandidates(result.candidates);
          setReplaceError(
            result.reason === "no_join_column"
              ? t("Could not detect a join column matching the overlay layer")
              : t("Could not parse CSV file")
          );
          return;
        }
        setDetectedDelimiter(result.delimiter);
        setPreview(result.preview);
        setCandidates(result.candidates);
        setStagedJoinColumn(result.joinColumn);
        setStagedOverlayJoinColumn(result.overlayJoinColumn);
      } finally {
        if (isCurrent()) {
          setAnalyzing(false);
        }
      }
    },
    [geostatsLayer, overlayJoinColumn, joinColumn, t]
  );

  const handleFileSelected = useCallback(
    (selected: File | null) => {
      setStagedFile(selected);
      if (selected) {
        setReplaceOpen(true);
        void analyzeFile(selected);
      } else {
        resetReplaceState();
      }
    },
    [analyzeFile, resetReplaceState]
  );

  const handleDroppedFiles = useCallback(
    (files: File[]) => {
      const picked = pickDataTableDrop(files);
      if (!picked.ok) {
        setReplaceOpen(true);
        setReplaceError(
          picked.reason === "multiple"
            ? t("Drop a single CSV, TSV, or TXT file.")
            : t(
                "Data tables accept .csv, .tsv, or .txt files with a header row."
              )
        );
        return;
      }
      handleFileSelected(picked.file);
    },
    [handleFileSelected, t]
  );

  const handleInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const selected = e.target.files?.[0] ?? null;
      if (selected) {
        handleFileSelected(selected);
      }
      e.target.value = "";
    },
    [handleFileSelected]
  );

  const openFilePicker = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const selectedCandidate =
    candidates.find((c) => c.csvColumn === stagedJoinColumn) ?? null;
  const joinBlocked = selectedCandidate
    ? unmatchedJoinFractionBlocksUpload(selectedCandidate)
    : false;
  const showJoinMismatch =
    !analyzing &&
    selectedCandidate !== null &&
    (selectedCandidate.unmatchedValues.length > 0 ||
      selectedCandidate.unmatchedValuesTruncated);

  const handleConfirmReplace = async () => {
    if (
      !stagedFile ||
      !stagedJoinColumn ||
      !stagedOverlayJoinColumn ||
      !onReplaceFile ||
      joinBlocked ||
      analyzing ||
      startingUpload
    ) {
      return;
    }
    setStartingUpload(true);
    setReplaceError(null);
    try {
      await onReplaceFile({
        file: stagedFile,
        delimiter: detectedDelimiter,
        joinColumn: stagedJoinColumn,
        overlayJoinColumn: stagedOverlayJoinColumn,
      });
      resetReplaceState();
      setReplaceOpen(false);
    } catch (e) {
      setReplaceError((e as Error).message || String(e));
    } finally {
      setStartingUpload(false);
    }
  };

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
  const replaceEnabled = Boolean(canReplaceFile && onReplaceFile);

  const unitNamePresets: Array<{ id: string; label: string }> = [
    { id: "replicate", label: t("Survey") },
    { id: "transect", label: t("Transect") },
    { id: "quadrat", label: t("Quadrat") },
    { id: "station", label: t("Station") },
    { id: "camera", label: t("Camera") },
    { id: "sample", label: t("Sample") },
    { id: "custom", label: t("Something else") },
  ];

  return (
    <div>
      <ConfigSection title={t("Name and description")}>
        <div className="max-w-2xl space-y-4">
          <div className="space-y-1.5">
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
          <div className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <label
                htmlFor="data-table-description"
                className={labelClassName}
              >
                {t("Description")}
              </label>
              <span className="text-xs tabular-nums text-gray-400">
                {t("{{used}} / {{max}}", {
                  used: draft.description.length,
                  max: DESCRIPTION_MAX_LENGTH,
                })}
              </span>
            </div>
            <textarea
              id="data-table-description"
              rows={2}
              maxLength={DESCRIPTION_MAX_LENGTH}
              value={draft.description}
              onChange={(e) => onChange({ description: e.target.value })}
              className={inputClassName}
            />
          </div>
        </div>
      </ConfigSection>

      <ConfigSection
        title={t("Value Columns")}
        description={t(
          "Choose which column(s) to be represented in thematic maps and charts, such as count, percent cover, or size."
        )}
      >
        {measurementCandidates.length === 0 ? (
          <div className={emptyStateClassName}>
            {t("This file has no numeric columns that could be value columns.")}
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
          (defaultMeasurement ? null : (
            <Callout level="warning">
              {t("Select at least one value column before saving.")}
            </Callout>
          ))}
      </ConfigSection>

      <ConfigSection
        title={t("What one sampling unit is called")}
        description={t(
          "The smallest unit of survey effort in this file, such as one transect, quadrat, or camera drop. Map users see this name in legends, for example “mean count per transect”."
        )}
      >
        <div className="flex flex-wrap gap-2">
          {unitNamePresets.map((preset) => (
            <ColumnToggle
              key={preset.id}
              monospace={false}
              label={preset.label}
              selected={draft.replicateLabel === preset.id}
              onClick={() => onChange({ replicateLabel: preset.id })}
            />
          ))}
        </div>
        {draft.replicateLabel === "custom" && (
          <div className="max-w-sm space-y-1">
            <label htmlFor="sampling-unit-name" className={labelClassName}>
              {t("Name for one sampling unit")}
            </label>
            <input
              id="sampling-unit-name"
              type="text"
              maxLength={40}
              value={draft.replicateLabelCustom}
              onChange={(e) =>
                onChange({ replicateLabelCustom: e.target.value })
              }
              placeholder={t("haul")}
              className={inputClassName}
            />
            <p className={helpTextClassName}>
              {t("Singular and lowercase, such as haul, tow, dive, or plot.")}
            </p>
          </div>
        )}
      </ConfigSection>

      <ConfigSection title={t("Uploaded file")}>
        <input
          ref={fileInputRef}
          type="file"
          accept={DATA_TABLE_FILE_ACCEPT}
          className="hidden"
          onChange={handleInputChange}
          disabled={!replaceEnabled || startingUpload || analyzing}
        />

        <LocalFileDropzone
          accept={DATA_TABLE_FILE_ACCEPT}
          disabled={!replaceEnabled || startingUpload || analyzing}
          onFiles={handleDroppedFiles}
          label={t("Drop a CSV to upload a new version")}
          className="rounded-md"
        >
          <div className="overflow-hidden rounded-md border border-gray-200 bg-white shadow-sm">
            <div className="flex flex-col gap-3 bg-gray-50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 flex-1 space-y-1 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="break-all font-medium text-gray-900">
                    {sourceCsvFilename || t("Original file name not recorded")}
                  </span>
                  <span className="inline-flex items-center rounded bg-gray-200/80 px-1.5 py-0.5 text-xs font-medium text-gray-600">
                    {t("v{{version}}", { version: tableVersion })}
                  </span>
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
              <div className="flex shrink-0 flex-wrap items-center gap-2">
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
                {replaceEnabled && !replaceOpen && (
                  <button
                    type="button"
                    onClick={() => setReplaceOpen(true)}
                    className={secondaryButtonClassName}
                  >
                    <UploadIcon className="h-4 w-4" />
                    <span>{t("Upload new version")}</span>
                  </button>
                )}
              </div>
            </div>

            {replaceEnabled && replaceOpen && (
              <div className="space-y-3 border-t border-gray-200 bg-white px-4 py-4">
                <p className="text-sm text-gray-600">
                  {t(
                    "Upload a new CSV, TSV, or tab-delimited file to replace the current data. Your settings are carried over, and the previous version stays in history so it can be rolled back."
                  )}
                </p>

                {!stagedFile ? (
                  <div className="rounded-md border border-dashed border-gray-300 bg-gray-50/50 px-4 py-5 text-center">
                    <UploadIcon className="mx-auto h-6 w-6 text-gray-400" />
                    <p className="mt-2 text-sm text-gray-600">
                      {t(
                        "Drag and drop a .csv, .tsv, or .txt file with a header row here, or browse on your computer."
                      )}
                    </p>
                    <div className="mt-3 flex items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={openFilePicker}
                        className={secondaryButtonClassName}
                      >
                        {t("Choose file…")}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          resetReplaceState();
                          setReplaceOpen(false);
                        }}
                        className="rounded-md px-3 py-2 text-sm font-medium text-gray-600 hover:bg-gray-100 hover:text-gray-900"
                      >
                        {t("Cancel")}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="overflow-hidden rounded-md border border-gray-200 bg-white">
                      <div className="flex items-center gap-3 border-b border-gray-100 bg-gray-50 px-3.5 py-2.5">
                        <FileTextIcon className="h-5 w-5 shrink-0 text-primary-600" />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-gray-900">
                            {stagedFile.name}
                          </p>
                          <p className="text-xs text-gray-500">
                            {formatCsvFileSize(stagedFile.size, t)}
                          </p>
                        </div>
                        {analyzing ? (
                          <span className="inline-flex items-center gap-2 text-xs text-gray-500">
                            <Spinner mini />
                            <span>{t("Checking columns…")}</span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={openFilePicker}
                            disabled={startingUpload}
                            className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium text-gray-600 hover:bg-gray-200/70 hover:text-gray-900 disabled:opacity-50"
                          >
                            <UpdateIcon className="h-3.5 w-3.5" />
                            <span>{t("Change file")}</span>
                          </button>
                        )}
                      </div>

                      {stagedJoinColumn && !analyzing ? (
                        <div className="border-b border-gray-100 px-3.5 py-3">
                          <div className="max-w-sm">
                            <DataTableCsvJoinColumnPicker
                              joinColumn={stagedJoinColumn}
                              candidates={candidates}
                              overlayJoinColumn={stagedOverlayJoinColumn}
                              disabled={startingUpload}
                              onSelect={(csvColumn) => {
                                setStagedJoinColumn(csvColumn);
                                setStagedOverlayJoinColumn(overlayJoinColumn);
                              }}
                            />
                          </div>
                        </div>
                      ) : null}

                      {preview && !analyzing ? (
                        <div className="px-3.5 py-3">
                          <span className="text-xs font-medium text-gray-600">
                            {t("Preview")}
                          </span>
                          <div className="mt-1.5">
                            <DataTableCsvPreviewTable preview={preview} />
                          </div>
                        </div>
                      ) : null}
                    </div>

                    {showJoinMismatch && selectedCandidate ? (
                      <JoinMismatchNotice candidate={selectedCandidate} />
                    ) : null}

                    {replaceError ? (
                      <Callout level="error">{replaceError}</Callout>
                    ) : null}

                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        disabled={startingUpload}
                        onClick={() => {
                          resetReplaceState();
                          setReplaceOpen(false);
                        }}
                        className={secondaryButtonClassName}
                      >
                        {t("Cancel")}
                      </button>
                      <button
                        type="button"
                        disabled={
                          startingUpload ||
                          analyzing ||
                          !stagedJoinColumn ||
                          joinBlocked
                        }
                        onClick={() => void handleConfirmReplace()}
                        className={primaryButtonClassName}
                      >
                        {startingUpload ? (
                          <>
                            <Spinner mini color="white" />
                            <span>{t("Starting…")}</span>
                          </>
                        ) : (
                          <>
                            <UploadIcon className="h-4 w-4" />
                            <span>{t("Upload new version")}</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                )}

                {!stagedFile && replaceError ? (
                  <Callout level="error">{replaceError}</Callout>
                ) : null}
              </div>
            )}
          </div>
        </LocalFileDropzone>
      </ConfigSection>
    </div>
  );
}
