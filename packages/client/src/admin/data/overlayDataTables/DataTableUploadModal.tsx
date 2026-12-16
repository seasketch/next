import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Trans, useTranslation } from "react-i18next";
import {
  DocumentTextIcon,
  RefreshIcon,
  TableIcon,
  UploadIcon,
} from "@heroicons/react/outline";
import { GeostatsLayer } from "@seasketch/geostats-types";
import Modal from "../../../components/Modal";
import Spinner from "../../../components/Spinner";
import Warning from "../../../components/Warning";
import {
  JoinColumnCandidate,
  MAX_UNMATCHED_JOIN_RECORD_FRACTION,
  unmatchedJoinFractionBlocksUpload,
} from "./detectJoinColumn";
import {
  analyzeDataTableCsvFile,
  DataTableCsvJoinColumnPicker,
  DataTableCsvPreview,
  DataTableCsvPreviewTable,
  formatCsvFileSize,
  JoinMismatchNotice,
} from "./DataTableCsvAnalysis";
import { DataTableUploadProcessingOptions } from "./types";
import ProjectBackgroundJobManager from "../../uploads/ProjectBackgroundJobManager";
import { useRegisterDropTarget } from "../../uploads/DataAdminDropTargetContext";
import { DROP_TARGET_PRIORITY } from "../../uploads/dropTargets";
import LocalFileDropzone from "../../uploads/LocalFileDropzone";
import {
  DATA_TABLE_FILE_ACCEPT,
  pickDataTableDrop,
} from "../../uploads/uploadFileTypes";

function defaultName(filename: string) {
  return filename.replace(/\.[^.]+$/, "");
}

export default function DataTableUploadModal({
  open,
  onClose,
  tableOfContentsItemId,
  geostatsLayer,
  canonicalOverlayJoinColumn,
  replaceTableId,
  initialFile,
  initialDerivedProductVersion,
  onUploadStarted,
  uploadOverlayDataTable,
}: {
  open: boolean;
  onClose: () => void;
  tableOfContentsItemId: number;
  geostatsLayer: GeostatsLayer | undefined;
  canonicalOverlayJoinColumn: string;
  replaceTableId?: number;
  initialFile?: File | null;
  initialDerivedProductVersion?: "0";
  onUploadStarted: () => void;
  uploadOverlayDataTable?: ProjectBackgroundJobManager["uploadOverlayDataTable"];
}) {
  const { t } = useTranslation("admin:data");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<DataTableCsvPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [joinColumn, setJoinColumn] = useState("");
  const [overlayJoinColumn, setOverlayJoinColumn] = useState("");
  const [candidates, setCandidates] = useState<JoinColumnCandidate[]>([]);
  const [analyzing, setAnalyzing] = useState(false);
  const [startingUpload, setStartingUpload] = useState(false);
  // Delimiter detected by Papa.parse during analysis; passed to the server so
  // TSV/tab-delimited files are processed with the same delimiter used for
  // the preview.
  const [detectedDelimiter, setDetectedDelimiter] = useState(",");
  // Incremented per analyzeFile call so a slow parse of a previously chosen
  // file can't clobber results from a newer selection.
  const analysisGeneration = useRef(0);

  const resetForm = useCallback(() => {
    analysisGeneration.current++;
    setFile(null);
    setPreview(null);
    setError(null);
    setJoinColumn("");
    setOverlayJoinColumn("");
    setCandidates([]);
    setAnalyzing(false);
    setStartingUpload(false);
    setDetectedDelimiter(",");
  }, []);

  useRegisterDropTarget({
    id: "table-upload-modal",
    priority: DROP_TARGET_PRIORITY.modal,
    intent: replaceTableId
      ? {
          kind: "replaceDataTable",
          tableOfContentsItemId,
          replaceTableId,
        }
      : { kind: "createDataTable", tableOfContentsItemId },
    enabled: open,
  });

  useEffect(() => {
    if (!open) {
      resetForm();
    }
  }, [open, resetForm]);

  const analyzeFile = useCallback(
    async (selected: File) => {
      const generation = ++analysisGeneration.current;
      const isCurrent = () => analysisGeneration.current === generation;
      setAnalyzing(true);
      setError(null);
      setPreview(null);
      setJoinColumn("");
      setOverlayJoinColumn("");
      setCandidates([]);
      try {
        const result = await analyzeDataTableCsvFile({
          file: selected,
          geostatsLayer,
          canonicalOverlayJoinColumn,
        });
        if (!isCurrent()) {
          return;
        }
        if (!result.ok) {
          if (result.preview) {
            setPreview(result.preview);
          }
          if (result.delimiter) {
            setDetectedDelimiter(result.delimiter);
          }
          if (result.candidates) {
            setCandidates(result.candidates);
          }
          setError(
            result.reason === "no_join_column"
              ? t("Could not detect a join column matching the overlay layer")
              : t("Could not parse CSV file")
          );
          return;
        }
        setDetectedDelimiter(result.delimiter);
        setPreview(result.preview);
        setCandidates(result.candidates);
        setJoinColumn(result.joinColumn);
        setOverlayJoinColumn(result.overlayJoinColumn);
      } finally {
        if (isCurrent()) {
          setAnalyzing(false);
        }
      }
    },
    [geostatsLayer, canonicalOverlayJoinColumn, t]
  );

  const onFileSelected = useCallback(
    (selected: File | null) => {
      setFile(selected);
      if (selected) {
        analyzeFile(selected);
      } else {
        setPreview(null);
        setCandidates([]);
        setJoinColumn("");
        setOverlayJoinColumn("");
        setError(null);
      }
    },
    [analyzeFile],
  );

  useEffect(() => {
    if (open && initialFile) {
      onFileSelected(initialFile);
    }
  }, [open, initialFile, onFileSelected]);

  const onDroppedFiles = useCallback(
    (files: File[]) => {
      const picked = pickDataTableDrop(files);
      if (!picked.ok) {
        setError(
          picked.reason === "multiple"
            ? t("Drop a single CSV, TSV, or TXT file.")
            : t(
                "Data tables accept .csv, .tsv, or .txt files with a header row."
              )
        );
        return;
      }
      onFileSelected(picked.file);
    },
    [onFileSelected, t]
  );

  const onInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const selected = e.target.files?.[0] ?? null;
      onFileSelected(selected);
      e.target.value = "";
    },
    [onFileSelected],
  );

  const openFilePicker = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const unmatchedThresholdPercent = Math.round(
    MAX_UNMATCHED_JOIN_RECORD_FRACTION * 100,
  );
  const selectedCandidate =
    candidates.find((candidate) => candidate.csvColumn === joinColumn) ?? null;
  const joinBlocked = selectedCandidate
    ? unmatchedJoinFractionBlocksUpload(selectedCandidate)
    : false;
  const showJoinMismatch =
    !analyzing &&
    selectedCandidate !== null &&
    (selectedCandidate.unmatchedValues.length > 0 ||
      selectedCandidate.unmatchedValuesTruncated);

  const onSubmit = async () => {
    if (
      !file ||
      !joinColumn ||
      !overlayJoinColumn ||
      !uploadOverlayDataTable ||
      joinBlocked
    ) {
      return;
    }
    setStartingUpload(true);
    setError(null);
    try {
      const processingOptions: DataTableUploadProcessingOptions = {
        delimiter: detectedDelimiter,
        hasHeaderRow: true,
        joinColumn,
        overlayJoinColumn,
        name: defaultName(file.name),
        ...(!replaceTableId && initialDerivedProductVersion === "0"
          ? { initialDerivedProductVersion: "0" }
          : {}),
      };
      await uploadOverlayDataTable({
        tableOfContentsItemId,
        file,
        processingOptions,
        replaceOverlayDataTableId: replaceTableId,
      });
      onUploadStarted();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStartingUpload(false);
    }
  };

  const title = replaceTableId
    ? t("Replace Data Table")
    : t("Upload Data Table");

  return createPortal(
    <Modal
      open={open}
      onRequestClose={onClose}
      title={title}
      scrollable
      autoWidth
      tipyTop
      panelClassName="sm:max-w-xl"
      footer={[
        {
          label: t("Cancel"),
          onClick: onClose,
          disabled: startingUpload,
        },
        {
          label: startingUpload ? t("Starting…") : t("Upload"),
          variant: "primary",
          onClick: onSubmit,
          disabled:
            startingUpload ||
            analyzing ||
            !file ||
            !joinColumn ||
            joinBlocked ||
            !uploadOverlayDataTable,
          loading: startingUpload,
        },
      ]}
    >
      <div className="space-y-5 px-1 pb-2">
        {replaceTableId ? (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <Trans ns="admin:data">
              Upload a new CSV to replace the existing table. The previous
              version will be kept in history and can be rolled back.
            </Trans>
          </div>
        ) : null}

        <div className="rounded-lg border border-gray-200 bg-gray-50 px-4 py-3">
          <div className="flex items-start gap-3">
            <TableIcon className="h-5 w-5 flex-shrink-0 text-primary-600 mt-0.5" />
            <div className="text-sm text-gray-700 space-y-2">
              <p>
                <Trans ns="admin:data">
                  Attach a CSV of observations or measurements to this
                  layer. Rows are matched to features by a join column, then stored as an optimized table.
                </Trans>
              </p>
              <ul className="list-disc pl-5 space-y-1 text-gray-600">
                <li>
                  <Trans ns="admin:data">
                    CSV, TSV, or tab-delimited text with a header row
                  </Trans>
                </li>
                <li>
                  <Trans ns="admin:data">
                    One column must match an attribute on this layer. Unmatched
                    values are allowed when they are under{" "}
                    {{ unmatchedThresholdPercent }}% of rows.
                  </Trans>
                </li>
                <li>
                  <Trans ns="admin:data">
                    Processing converts the file to a fast columnar format
                  </Trans>
                </li>
              </ul>
            </div>
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept={DATA_TABLE_FILE_ACCEPT}
          className="hidden"
          onChange={onInputChange}
          disabled={startingUpload || analyzing}
        />

        <LocalFileDropzone
          accept={DATA_TABLE_FILE_ACCEPT}
          disabled={startingUpload || analyzing}
          onFiles={onDroppedFiles}
          label={
            replaceTableId
              ? t("Drop a CSV to replace this table")
              : t("Drop a CSV to upload a data table")
          }
          className="rounded-xl"
        >
          {!file ? (
          <div className="rounded-xl border border-dashed border-gray-300 bg-white px-6 py-8 text-center">
            <UploadIcon className="mx-auto h-10 w-10 text-gray-400" />
            <p className="mt-3 text-sm font-medium text-gray-900">
              {t("Choose a CSV file")}
            </p>
            <p className="mt-1 text-sm text-gray-500">
              {t(".csv, .tsv, or .txt with a header row")}
            </p>
            <p className="mt-1 text-sm text-gray-500">
              {t("Drag and drop a file here, or browse on your computer.")}
            </p>
            <button
              type="button"
              className="mt-4 inline-flex items-center rounded-md bg-primary-600 px-4 py-2 text-sm font-medium text-white hover:bg-primary-500 disabled:opacity-60"
              onClick={openFilePicker}
              disabled={startingUpload || analyzing}
            >
              {t("Browse…")}
            </button>
          </div>
        ) : (
          <div className="rounded-xl border border-gray-200 bg-white overflow-hidden">
            <div className="flex items-center gap-3 px-4 py-3 border-b border-gray-100 bg-gray-50">
              <DocumentTextIcon className="h-8 w-8 flex-shrink-0 text-primary-600" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-gray-900 truncate">
                  {file.name}
                </p>
                <p className="text-xs text-gray-500">
                  {formatCsvFileSize(file.size, t)}
                </p>
              </div>
              {analyzing ? (
                <Spinner mini />
              ) : (
                <button
                  type="button"
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-gray-600 hover:bg-gray-200"
                  onClick={openFilePicker}
                  disabled={startingUpload}
                >
                  <RefreshIcon className="h-4 w-4" />
                  {t("Change file")}
                </button>
              )}
            </div>

            {joinColumn && !analyzing ? (
              <div className="px-4 py-3 border-b border-gray-100">
                <DataTableCsvJoinColumnPicker
                  joinColumn={joinColumn}
                  candidates={candidates}
                  overlayJoinColumn={overlayJoinColumn}
                  disabled={startingUpload}
                  onSelect={(csvColumn) => {
                    setJoinColumn(csvColumn);
                    setOverlayJoinColumn(canonicalOverlayJoinColumn);
                  }}
                />
              </div>
            ) : null}

            {preview && !analyzing ? (
              <div className="px-4 py-3">
                <span className="text-sm font-medium text-gray-700">
                  {t("Preview")}
                </span>
                <div className="mt-2">
                  <DataTableCsvPreviewTable preview={preview} />
                </div>
              </div>
            ) : null}
          </div>
        )}
        </LocalFileDropzone>

        {showJoinMismatch && selectedCandidate ? (
          <JoinMismatchNotice candidate={selectedCandidate} />
        ) : null}

        {error ? <Warning>{error}</Warning> : null}
      </div>
    </Modal>,
    document.body,
  );
}
