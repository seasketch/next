import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircleIcon,
  ExclamationCircleIcon,
} from "@heroicons/react/outline";
import { useTranslation } from "react-i18next";
import {
  AuthoringCoverageSummary,
  isAuthoringCoverageSummary,
  ReplicateSpotCheck,
  SourceRowPointer,
  TimelineResolution,
  WithinEventVaryingColumnDetail,
} from "@seasketch/data-tables";
import {
  DataTableOrganismConfig,
  DataTablesColumnStats,
  GeostatsLayer,
  isOrganismInfo,
} from "@seasketch/geostats-types";
import {
  JobDetailsFragment,
  OverlayDataTableDetailsFragment,
  ProjectBackgroundJobState,
  useCancelUploadMutation,
  useClassifyOverlayDataTableTaxaMutation,
  useClearOverlayDataTableTaxonSourceMutation,
  usePreviewOverlayDataTableCoverageQuery,
  useSaveOverlayDataTableV2ConfigMutation,
  useSubmitOverlayDataTableUploadMutation,
  useUploadOverlayDataTableTaxonSourceMutation,
} from "../../../../generated/graphql";
import useCurrentProjectMetadata from "../../../../useCurrentProjectMetadata";
import Badge from "../../../../components/Badge";
import Modal from "../../../../components/Modal";
import Spinner from "../../../../components/Spinner";
import { withHostedDownloadAuth } from "../../../../dataLayers/tilesAuth";
import {
  isInternalWhenColumn,
  temporalSourceFilterColumns,
} from "../../../../dataLayers/dataTableQueryApi";
import SourceRowsModal from "../../../../dataLayers/SourceRowsModal";
import {
  formatOrganismLookupProgress,
  formStateFromOrganism,
  observationAttributes,
  organismJobProgressMessage,
  rolesForSourceAndJoinTables,
  suggestValueKindForColumn,
} from "../dataTableOrganismForm";
import {
  DataTableTemporalFormState,
  formStateFromTemporal,
} from "../dataTableTemporalForm";
import ProjectBackgroundJobManager from "../../../uploads/ProjectBackgroundJobManager";
import { DataTableUploadProcessingOptions } from "../types";
import { useTrackOverlayDataTableJob } from "../useDataTableReprocessJob";
import Callout from "./components/Callout";
import ConfigTabStrip, {
  ConfigTabDefinition,
} from "./components/ConfigTabStrip";
import { secondaryButtonClassName } from "./components/fieldStyles";
import {
  DataTableV2Draft,
  draftToPreviewConfig,
  draftToSaveInput,
  extractPendingDraftFromJob,
  hasDraftChanges,
  initDraftFromTable,
  shortPluralUnitLabel,
  shortSingularUnitLabel,
  temporalFromForm,
  unfinishedRules,
} from "./draftState";
import {
  ConfigTab,
  countIssues,
  distinctWarnings,
  formatCount,
  formatMeasurement,
  PreviewStatus,
  worstIssueByTab,
} from "./previewInsights";
import DataTableReviewTab from "./review/DataTableReviewTab";
import { ReplaceTableFileRequest } from "../DataTableCsvAnalysis";
import BasicsSection from "./sections/BasicsSection";
import DataCleaningSection from "./sections/DataCleaningSection";
import VisualizationOptionsSection from "./sections/visualization/VisualizationOptionsSection";
import SamplingUnitsSection from "./sections/SamplingUnitsSection";
import {
  extractSecondarySubjectColumns,
  isV2ColumnStatsMeta,
} from "./sections/columnRoleMetadata";
import SpeciesSection from "./sections/SpeciesSection";
import SurveyDatesSection from "./sections/SurveyDatesSection";
import {
  buildInitialTaxonDraftState,
  TaxonTableDraftState,
} from "./sections/TaxonomyLookup";

export type DataTableConfigModalJob = JobDetailsFragment;

function jobProcessingKind(
  job: DataTableConfigModalJob | null | undefined
): string | null {
  const opts = job?.overlayDataTableUpload?.processingOptions;
  if (!opts || typeof opts !== "object") return null;
  const kind = (opts as Record<string, unknown>).kind;
  return typeof kind === "string" ? kind : null;
}

function isTaxonomyJob(
  job: DataTableConfigModalJob | null | undefined
): boolean {
  const kind = jobProcessingKind(job);
  return kind === "classify_taxa" || kind === "taxon_source";
}

/** Configure first, review last. */
const TAB_ORDER: ConfigTab[] = [
  "basics",
  "cleaning",
  "dates",
  "species",
  "sampling",
  "visualization",
  "review",
];

/** Pause after the last change before recomputing the preview. */
const PREVIEW_DEBOUNCE_MS = 700;

function formatRebuildProgressLabel(
  job: DataTableConfigModalJob | null | undefined,
  phaseOverride: string | null | undefined,
  t: (key: string, vars?: Record<string, string | number>) => string
) {
  if (
    phaseOverride &&
    (!job || job.state === ProjectBackgroundJobState.Queued)
  ) {
    return phaseOverride;
  }
  if (!job) {
    return phaseOverride || t("Rebuilding table…");
  }
  if (job.progressMessage === "uploading") {
    return job.overlayDataTableUpload?.replaceOverlayDataTableId
      ? t("Uploading new version…")
      : t("Uploading Taxonomic Table CSV…");
  }
  const mapped = organismJobProgressMessage(job.progressMessage);
  if (mapped?.kind === "lookup") {
    return formatOrganismLookupProgress(
      mapped.phase,
      mapped.done,
      mapped.total,
      t
    );
  }
  if (mapped?.kind === "key") {
    switch (mapped.key) {
      case "reading-table":
        return t("Reading table…");
      case "reading-class":
        return t("Reading Taxonomic Table CSV…");
      case "normalizing-class":
        return t("Normalizing Taxonomic Table CSV…");
      case "uploading-class":
        return t("Saving Taxonomic Table…");
      case "compiling-table":
        return t("Preparing table…");
      case "worms-snapshot":
        return t("Loading WoRMS snapshot…");
      case "resolving":
        return t("Looking up taxa…");
      case "writing":
        return t("Writing taxonomy catalog…");
      default:
        break;
    }
  }
  return job.progressMessage || t("Rebuilding table…");
}

export default function DataTableConfigModal({
  table,
  tableOfContentsItemId,
  geostatsLayer,
  columnStats,
  accessToken,
  activeJob,
  latestJob,
  tableJobs,
  lastFailedCompileJob,
  uploadOverlayDataTable,
  onClose,
  onSaved,
}: {
  table: OverlayDataTableDetailsFragment;
  tableOfContentsItemId: number;
  geostatsLayer?: GeostatsLayer;
  columnStats?: DataTablesColumnStats;
  accessToken?: string | null;
  activeJob?: DataTableConfigModalJob | null;
  latestJob?: DataTableConfigModalJob | null;
  tableJobs?: DataTableConfigModalJob[] | null;
  lastFailedCompileJob?: DataTableConfigModalJob | null;
  uploadOverlayDataTable?: ProjectBackgroundJobManager["uploadOverlayDataTable"];
  onClose: () => void;
  onSaved?: () => void;
}) {
  const { t } = useTranslation("admin:data");

  const initialDraft = useMemo(
    () => initDraftFromTable(table, columnStats),
    [table, columnStats]
  );
  const [draft, setDraft] = useState<DataTableV2Draft>(initialDraft);
  // The date-column form lives here, outside the draft, so a half-finished
  // choice (a layout picked but no column yet) survives switching tabs.
  const [temporalForm, setTemporalForm] = useState<DataTableTemporalFormState>(
    () => formStateFromTemporal(initialDraft.temporal)
  );
  const [savedBaseline, setSavedBaseline] = useState<DataTableV2Draft>(
    () => initialDraft
  );
  const [savedTemporalMode, setSavedTemporalMode] = useState<
    DataTableTemporalFormState["mode"]
  >(() => formStateFromTemporal(initialDraft.temporal).mode);
  const [taxonomyDirty, setTaxonomyDirty] = useState(false);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const [inspectSourceRows, setInspectSourceRows] = useState<{
    title: string;
    description?: string;
    pointers: SourceRowPointer[];
    initialPointerIndex?: number;
  } | null>(null);
  const [inspectingExcludedRows, setInspectingExcludedRows] = useState(false);
  const lastSubmittedBaselineRef = useRef<{
    draft: DataTableV2Draft;
    temporalMode: DataTableTemporalFormState["mode"];
  } | null>(null);

  const commitSubmittedBaseline = useCallback(() => {
    const submitted = lastSubmittedBaselineRef.current;
    if (!submitted) return;
    lastSubmittedBaselineRef.current = null;
    setSavedBaseline(submitted.draft);
    setSavedTemporalMode(submitted.temporalMode);
  }, []);
  const [activeTab, setActiveTab] = useState<ConfigTab>("basics");
  const [preferredResolution, setPreferredResolution] = useState<
    TimelineResolution | undefined
  >(undefined);
  const [dimensionColumn, setDimensionColumn] = useState<string | null>(null);
  const [dismissedRestoreBanner, setDismissedRestoreBanner] = useState(false);
  const [dismissedUpgradeBanner, setDismissedUpgradeBanner] = useState(false);
  const tabBodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (tabBodyRef.current) {
      tabBodyRef.current.scrollTop = 0;
    }
  }, [activeTab]);

  const observationColumns = useMemo(
    () => observationAttributes(columnStats).map((attr) => attr.attribute),
    [columnStats]
  );
  // Lifted here so switching tabs preserves staged Taxonomic Table CSV and
  // column assignments.
  const [taxonState, setTaxonState] = useState<TaxonTableDraftState>(() =>
    buildInitialTaxonDraftState(
      initialDraft.organism ?? table.organism,
      initialDraft.subjectColumn || "",
      observationColumns
    )
  );
  const prevSubjectForTaxonRef = useRef(draft.subjectColumn || "");
  useEffect(() => {
    const subjectColumn = draft.subjectColumn || "";
    if (prevSubjectForTaxonRef.current === subjectColumn) return;
    prevSubjectForTaxonRef.current = subjectColumn;
    if (!subjectColumn) return;
    const valueKind = suggestValueKindForColumn(subjectColumn);
    setTaxonState((prev) => ({
      ...prev,
      form: {
        ...prev.form,
        column: subjectColumn,
        valueKind,
        roles: rolesForSourceAndJoinTables(
          observationColumns,
          prev.classHeaders,
          subjectColumn,
          valueKind,
          prev.form.roles
        ),
      },
    }));
  }, [draft.subjectColumn, observationColumns]);

  const seededTaxonRolesRef = useRef(
    Object.keys(taxonState.form.roles).length > 0
  );
  useEffect(() => {
    const subjectColumn = draft.subjectColumn || "";
    if (
      seededTaxonRolesRef.current ||
      observationColumns.length === 0 ||
      !subjectColumn
    ) {
      return;
    }
    seededTaxonRolesRef.current = true;
    setTaxonState((prev) => ({
      ...prev,
      form: {
        ...prev.form,
        roles: rolesForSourceAndJoinTables(
          observationColumns,
          prev.classHeaders,
          subjectColumn,
          prev.form.valueKind,
          prev.form.roles
        ),
      },
    }));
  }, [observationColumns, draft.subjectColumn]);

  const [submittedJobId, setSubmittedJobId] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedSuccess, setSavedSuccess] = useState(false);

  const [classifyStage, setClassifyStage] = useState<
    "idle" | "uploading_csv" | "running"
  >("idle");
  const [classifyJobId, setClassifyJobId] = useState<string | null>(null);
  const [classifyError, setClassifyError] = useState<string | null>(null);
  const [classifyRefreshing, setClassifyRefreshing] = useState(false);
  const [classifyCompletedEpoch, setClassifyCompletedEpoch] = useState(0);
  const classifyBaselineRef = useRef<{
    taxonRev: number;
    previewUrl: string | null;
    organism: unknown;
  } | null>(null);
  const syncOrganismFromTableRef = useRef(false);

  const [replaceStage, setReplaceStage] = useState<
    "idle" | "uploading" | "starting_compile"
  >("idle");
  const [replaceUploadJobId, setReplaceUploadJobId] = useState<string | null>(
    null
  );
  const pendingReplaceRef = useRef<{
    previousTableId: number;
    autoCompile: boolean;
    draftSnapshot: DataTableV2Draft;
  } | null>(null);

  // After standalone classification completes and the parent refetches the
  // table row, align draft.organism, savedBaseline.organism, and taxonState
  // immediately in place without reopening the modal.
  useEffect(() => {
    if (!syncOrganismFromTableRef.current) return;
    const baseline = classifyBaselineRef.current;
    const currentRev = table.taxonProductRevision ?? 0;
    const currentPreviewUrl = table.organismPreviewUrl ?? null;
    const tableUpdated =
      !baseline ||
      currentRev !== baseline.taxonRev ||
      currentPreviewUrl !== baseline.previewUrl ||
      table.organism !== baseline.organism;
    if (!tableUpdated) return;

    syncOrganismFromTableRef.current = false;
    classifyBaselineRef.current = null;
    setClassifyRefreshing(false);
    setDraft((prev) => ({ ...prev, organism: table.organism ?? null }));
    setSavedBaseline((prev) => ({ ...prev, organism: table.organism ?? null }));
    const subjectColumn = draft.subjectColumn || "";
    setTaxonState((prev) => ({
      ...prev,
      stagedFile: null,
      removedExistingCsv: false,
      columnsOpen: false,
      loadedSavedCsvUrl: null,
      classHeaders: table.taxonSourceCsvUrl ? prev.classHeaders : [],
      classRows: table.taxonSourceCsvUrl ? prev.classRows : [],
      form:
        isOrganismInfo(table.organism) &&
        table.organism.column === subjectColumn
          ? formStateFromOrganism(table.organism)
          : prev.form,
    }));
    setTaxonomyDirty(false);
    setClassifyCompletedEpoch((n) => n + 1);
  }, [
    table.organism,
    table.taxonProductRevision,
    table.organismPreviewUrl,
    table.taxonSourceCsvUrl,
    draft.subjectColumn,
  ]);

  const { data: projectMeta } = useCurrentProjectMetadata();
  const projectId = projectMeta?.project?.id;
  const trackJob = useTrackOverlayDataTableJob();
  const [saveV2Config, { loading: submittingSave }] =
    useSaveOverlayDataTableV2ConfigMutation();
  const [uploadTaxonSource] = useUploadOverlayDataTableTaxonSourceMutation();
  const [classifyTaxaMutation] = useClassifyOverlayDataTableTaxaMutation();
  const [submitUpload] = useSubmitOverlayDataTableUploadMutation();
  const [clearTaxonSource] = useClearOverlayDataTableTaxonSourceMutation();
  const [cancelUpload] = useCancelUploadMutation();

  // Any edit retires the last save's outcome, good or bad.
  const patchDraft = useCallback((patch: Partial<DataTableV2Draft>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    setSavedSuccess(false);
    setSaveError(null);
  }, []);

  const handleTemporalFormChange = useCallback(
    (next: DataTableTemporalFormState) => {
      setTemporalForm(next);
      setDraft((prev) => ({
        ...prev,
        temporal: temporalFromForm(next, prev.temporal),
      }));
      setSavedSuccess(false);
      setSaveError(null);
    },
    []
  );

  // ---------------------------------------------------------------------
  // Live preview. It is requested for every change to a setting that
  // affects the numbers, whichever tab is open, so the Review tab and the
  // "With these settings" panels on the other tabs stay current.
  //
  // When the draft matches the active compiled v2 revision (and no custom
  // timeline resolution or dimension split is selected), we load the
  // precomputed `v2/{rev}/diagnostics.json` artifact directly instead of
  // re-running the full DuckDB pipeline on open.
  // ---------------------------------------------------------------------
  const initialPreviewKey = useMemo(
    () => JSON.stringify(draftToPreviewConfig(initialDraft, table)),
    [initialDraft, table]
  );
  const previewConfig = useMemo(
    () => draftToPreviewConfig(draft, table),
    [draft, table]
  );
  const previewKey = useMemo(
    () => JSON.stringify(previewConfig),
    [previewConfig]
  );
  const [requested, setRequested] = useState({
    key: previewKey,
    config: previewConfig,
  });
  const latestPreviewConfig = useRef(previewConfig);
  latestPreviewConfig.current = previewConfig;

  useEffect(() => {
    if (requested.key === previewKey) return;
    const timer = window.setTimeout(() => {
      setRequested((prev) =>
        prev.key === previewKey
          ? prev
          : { key: previewKey, config: latestPreviewConfig.current }
      );
    }, PREVIEW_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [previewKey, requested.key]);

  const [diagnosticsFailed, setDiagnosticsFailed] = useState(false);
  const [forceLivePreview, setForceLivePreview] = useState(false);
  const [diagnosticsLoading, setDiagnosticsLoading] = useState(false);
  const [compiledDiagnostics, setCompiledDiagnostics] = useState<{
    url: string;
    summary: AuthoringCoverageSummary;
  } | null>(null);

  useEffect(() => {
    setDiagnosticsFailed(false);
    setForceLivePreview(false);
  }, [table.diagnosticsUrl]);

  const needsNativeHistogram = Boolean(
    activeTab === "dates" &&
      draft.temporal &&
      compiledDiagnostics &&
      compiledDiagnostics.url === table.diagnosticsUrl &&
      !compiledDiagnostics.summary.timeline.nativeHistogram
  );

  const needsSpotCheckPointers = Boolean(
    activeTab === "sampling" &&
      table.sourceRowsUrl &&
      compiledDiagnostics &&
      compiledDiagnostics.url === table.diagnosticsUrl &&
      compiledDiagnostics.summary.replicates.spotChecks.length > 0 &&
      (compiledDiagnostics.summary.replicates.multiRowReplicateCount ===
        undefined ||
        compiledDiagnostics.summary.replicates.multiRowJoinKeyCount ===
          undefined ||
        !compiledDiagnostics.summary.replicates.spotChecks.some(
          (s) => s.samplePointer && s.samplePointer.parquetRows.length > 0
        ))
  );

  const canUseCompiledDiagnostics = Boolean(
    table.derivedProductVersion === 2 &&
      table.diagnosticsUrl &&
      !diagnosticsFailed &&
      !forceLivePreview &&
      !needsNativeHistogram &&
      !needsSpotCheckPointers &&
      requested.key === initialPreviewKey &&
      !preferredResolution &&
      !dimensionColumn
  );

  // Keep showing the last result while a newer one is computed.
  const [preview, setPreview] = useState<AuthoringCoverageSummary | null>(null);

  useEffect(() => {
    if (!canUseCompiledDiagnostics || !table.diagnosticsUrl) {
      setDiagnosticsLoading(false);
      return;
    }
    if (
      compiledDiagnostics &&
      compiledDiagnostics.url === table.diagnosticsUrl
    ) {
      setPreview(compiledDiagnostics.summary);
      setDiagnosticsLoading(false);
      return;
    }
    const controller = new AbortController();
    const url =
      withHostedDownloadAuth(table.diagnosticsUrl, accessToken) ||
      table.diagnosticsUrl;
    setDiagnosticsLoading(true);
    fetch(url, {
      signal: controller.signal,
      // eslint-disable-next-line i18next/no-literal-string
      headers: { accept: "application/json" },
    })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((raw: unknown) => {
        if (controller.signal.aborted) return;
        if (isAuthoringCoverageSummary(raw)) {
          setCompiledDiagnostics({ url: table.diagnosticsUrl!, summary: raw });
          setPreview(raw);
          setDiagnosticsLoading(false);
        } else {
          setDiagnosticsFailed(true);
          setDiagnosticsLoading(false);
        }
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setDiagnosticsFailed(true);
        setDiagnosticsLoading(false);
      });
    return () => controller.abort();
  }, [
    canUseCompiledDiagnostics,
    table.diagnosticsUrl,
    accessToken,
    compiledDiagnostics,
  ]);

  const previewQuery = usePreviewOverlayDataTableCoverageQuery({
    variables: {
      tableId: table.id,
      config: requested.config,
      preferredResolution: preferredResolution ?? null,
      maxTimelineColumns: 120,
      siteMatrixDimensionColumn: dimensionColumn ?? null,
    },
    skip: canUseCompiledDiagnostics,
    fetchPolicy: "cache-first",
    notifyOnNetworkStatusChange: true,
  });

  useEffect(() => {
    if (canUseCompiledDiagnostics) return;
    const raw = previewQuery.data?.previewOverlayDataTableCoverage;
    if (isAuthoringCoverageSummary(raw)) {
      setPreview(raw);
    }
  }, [canUseCompiledDiagnostics, previewQuery.data]);

  const refreshLivePreview = useCallback(() => {
    setForceLivePreview(true);
    if (!canUseCompiledDiagnostics) {
      void previewQuery.refetch();
    }
  }, [canUseCompiledDiagnostics, previewQuery]);

  const previewPending =
    (canUseCompiledDiagnostics ? diagnosticsLoading : previewQuery.loading) ||
    requested.key !== previewKey;
  const previewErrorMessage = canUseCompiledDiagnostics
    ? null
    : previewQuery.error?.message ?? null;
  const previewStatus: PreviewStatus = useMemo(
    () => ({ pending: previewPending, error: previewErrorMessage }),
    [previewPending, previewErrorMessage]
  );

  const recoverableDraft = useMemo(() => {
    if (
      dismissedRestoreBanner ||
      !lastFailedCompileJob?.overlayDataTableUpload
    ) {
      return null;
    }
    return extractPendingDraftFromJob(
      lastFailedCompileJob.overlayDataTableUpload.processingOptions,
      initialDraft
    );
  }, [dismissedRestoreBanner, lastFailedCompileJob, initialDraft]);

  // ---------------------------------------------------------------------
  // Saving (compile_v2) and standalone taxonomic classification run
  // independent background jobs. Taxonomy classification updates the
  // draft table's taxonomy product in place without locking the modal.
  // ---------------------------------------------------------------------
  const watchedJob = activeJob ?? null;
  const watchedRebuildJob =
    watchedJob && !isTaxonomyJob(watchedJob) ? watchedJob : null;
  const watchedTaxonJob =
    watchedJob && isTaxonomyJob(watchedJob) ? watchedJob : null;

  const trackedTaxonJob = useMemo(() => {
    if (!classifyJobId) return null;
    const match = tableJobs?.find((j) => j.id === classifyJobId);
    if (match) return match;
    return latestJob?.id === classifyJobId ? latestJob : null;
  }, [classifyJobId, tableJobs, latestJob]);

  const trackedReplaceJob = useMemo(() => {
    if (!replaceUploadJobId) return null;
    const match = tableJobs?.find((j) => j.id === replaceUploadJobId);
    if (match) return match;
    return latestJob?.id === replaceUploadJobId ? latestJob : null;
  }, [replaceUploadJobId, tableJobs, latestJob]);

  const classifyJob = trackedTaxonJob ?? watchedTaxonJob ?? null;

  const classifyBusy =
    classifyStage !== "idle" ||
    Boolean(classifyJobId) ||
    watchedTaxonJob?.state === ProjectBackgroundJobState.Queued ||
    watchedTaxonJob?.state === ProjectBackgroundJobState.Running;

  const isRebuilding =
    submittingSave ||
    replaceStage !== "idle" ||
    Boolean(replaceUploadJobId) ||
    watchedRebuildJob?.state === ProjectBackgroundJobState.Queued ||
    watchedRebuildJob?.state === ProjectBackgroundJobState.Running;

  const rebuildPhaseLabel = useMemo(() => {
    if (replaceStage === "uploading") {
      return t("Uploading new version…");
    }
    if (replaceStage === "starting_compile") {
      return t("Rebuilding table with new file…");
    }
    return null;
  }, [replaceStage, t]);

  const classifyPhaseLabel = useMemo(() => {
    if (classifyStage === "uploading_csv") {
      return t("Uploading Taxonomic Table CSV…");
    }
    if (classifyStage === "running") {
      return t("Starting taxonomic classification…");
    }
    return null;
  }, [classifyStage, t]);

  // Standalone taxonomic classification completion / failure.
  useEffect(() => {
    if (!classifyJobId || !trackedTaxonJob) return;
    if (trackedTaxonJob.state === ProjectBackgroundJobState.Complete) {
      syncOrganismFromTableRef.current = true;
      setClassifyJobId(null);
      setClassifyStage("idle");
      setClassifyError(null);
      setClassifyRefreshing(true);
      onSaved?.();
    } else if (trackedTaxonJob.state === ProjectBackgroundJobState.Failed) {
      classifyBaselineRef.current = null;
      syncOrganismFromTableRef.current = false;
      setClassifyJobId(null);
      setClassifyStage("idle");
      setClassifyRefreshing(false);
      setClassifyError(
        trackedTaxonJob.errorMessage || t("Taxonomic classification failed.")
      );
    }
  }, [classifyJobId, trackedTaxonJob, onSaved, t]);

  // Safety timeout: if onSaved() refetch finished without changing
  // taxonProductRevision (e.g. identical metadata), clear classifyRefreshing
  // and still reload organism-preview.json.
  useEffect(() => {
    if (!classifyRefreshing) return;
    const timer = window.setTimeout(() => {
      if (!syncOrganismFromTableRef.current) return;
      syncOrganismFromTableRef.current = false;
      classifyBaselineRef.current = null;
      setClassifyRefreshing(false);
      setClassifyCompletedEpoch((n) => n + 1);
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [classifyRefreshing]);

  // Track an externally started taxonomy job (e.g. modal closed & reopened
  // while classification was running).
  const sawExternalTaxonRef = useRef(false);
  useEffect(() => {
    if (classifyJobId || classifyStage !== "idle") return;
    if (
      watchedTaxonJob?.state === ProjectBackgroundJobState.Queued ||
      watchedTaxonJob?.state === ProjectBackgroundJobState.Running
    ) {
      sawExternalTaxonRef.current = true;
      return;
    }
    if (!sawExternalTaxonRef.current) return;
    sawExternalTaxonRef.current = false;
    syncOrganismFromTableRef.current = true;
    setClassifyRefreshing(true);
    onSaved?.();
  }, [classifyJobId, classifyStage, watchedTaxonJob, onSaved]);

  // Track replacement CSV upload job completion/failure.
  useEffect(() => {
    if (!replaceUploadJobId || !trackedReplaceJob) return;
    if (trackedReplaceJob.state === ProjectBackgroundJobState.Complete) {
      onSaved?.();
    } else if (trackedReplaceJob.state === ProjectBackgroundJobState.Failed) {
      pendingReplaceRef.current = null;
      setReplaceUploadJobId(null);
      setReplaceStage("idle");
      setSaveError(
        trackedReplaceJob.errorMessage ||
          t("The replacement file could not be processed.")
      );
    }
  }, [replaceUploadJobId, trackedReplaceJob, onSaved, t]);

  // Once the parent refetches and hands us the newly created replacement row,
  // either auto-compile v2 (for previously live tables) or refresh the draft
  // on the new v0 row.
  useEffect(() => {
    const pending = pendingReplaceRef.current;
    if (!pending || table.id === pending.previousTableId) return;
    pendingReplaceRef.current = null;
    setReplaceUploadJobId(null);

    if (pending.autoCompile) {
      setReplaceStage("starting_compile");
      lastSubmittedBaselineRef.current = {
        draft: pending.draftSnapshot,
        temporalMode: formStateFromTemporal(pending.draftSnapshot.temporal)
          .mode,
      };
      void (async () => {
        try {
          const res = await saveV2Config({
            variables: {
              input: draftToSaveInput(pending.draftSnapshot, table.id),
            },
          });
          const compileJob =
            res.data?.saveOverlayDataTableV2Config?.projectBackgroundJob;
          if (compileJob) {
            setSubmittedJobId(compileJob.id);
            trackJob(tableOfContentsItemId, compileJob);
            setReplaceStage("idle");
          } else {
            commitSubmittedBaseline();
            setReplaceStage("idle");
            setSavedSuccess(true);
            onSaved?.();
            refreshLivePreview();
          }
        } catch (err) {
          lastSubmittedBaselineRef.current = null;
          setReplaceStage("idle");
          setSaveError((err as Error).message || String(err));
        }
      })();
    } else {
      setReplaceStage("idle");
      const nextDraft = initDraftFromTable(table, columnStats);
      const nextTemporalForm = formStateFromTemporal(nextDraft.temporal);
      setDraft(nextDraft);
      setTemporalForm(nextTemporalForm);
      setSavedBaseline(nextDraft);
      setSavedTemporalMode(nextTemporalForm.mode);
      refreshLivePreview();
    }
  }, [
    table,
    columnStats,
    saveV2Config,
    tableOfContentsItemId,
    trackJob,
    commitSubmittedBaseline,
    onSaved,
    refreshLivePreview,
  ]);

  const sawRebuildRef = useRef(false);
  useEffect(() => {
    if (replaceStage !== "idle" || replaceUploadJobId) {
      return;
    }
    if (
      watchedRebuildJob?.state === ProjectBackgroundJobState.Queued ||
      watchedRebuildJob?.state === ProjectBackgroundJobState.Running
    ) {
      sawRebuildRef.current = true;
      return;
    }
    if (!submittedJobId && !sawRebuildRef.current) return;

    if (watchedRebuildJob?.state === ProjectBackgroundJobState.Complete) {
      sawRebuildRef.current = false;
      commitSubmittedBaseline();
      setSubmittedJobId(null);
      setSaveError(null);
      setSavedSuccess(true);
      onSaved?.();
    } else if (watchedRebuildJob?.state === ProjectBackgroundJobState.Failed) {
      sawRebuildRef.current = false;
      lastSubmittedBaselineRef.current = null;
      setSubmittedJobId(null);
      setSaveError(
        watchedRebuildJob.errorMessage ||
          t("The table could not be rebuilt. Your settings are still here.")
      );
    } else if (sawRebuildRef.current && !watchedRebuildJob) {
      // The job finished and dropped off the list of active jobs.
      sawRebuildRef.current = false;
      commitSubmittedBaseline();
      setSubmittedJobId(null);
      setSavedSuccess(true);
      onSaved?.();
    }
  }, [
    watchedRebuildJob,
    submittedJobId,
    replaceStage,
    replaceUploadJobId,
    commitSubmittedBaseline,
    onSaved,
    t,
  ]);

  const validateDraftForSave = useCallback(
    (
      targetDraft: DataTableV2Draft
    ): { message: string; tab: ConfigTab } | null => {
      if (!targetDraft.name.trim()) {
        return {
          message: t("Give the table a name before saving."),
          tab: "basics",
        };
      }
      if (targetDraft.visualizationColumns.length === 0) {
        return {
          message: t("Select at least one value column before saving."),
          tab: "sampling",
        };
      }
      const unfinished = unfinishedRules(targetDraft);
      if (unfinished.exclusionRuleIds.length > 0) {
        return {
          message: t(
            "A rule under “Rows to leave out” is not finished. Complete or remove it before saving."
          ),
          tab: "cleaning",
        };
      }
      if (unfinished.sentinelRuleIds.length > 0) {
        return {
          message: t(
            "A rule under “Sentinel codes for no observations” has no codes. Add a code or remove the rule before saving."
          ),
          tab: "cleaning",
        };
      }
      return null;
    },
    [t]
  );

  const handleSave = async () => {
    setSaveError(null);
    setSavedSuccess(false);
    const invalid = validateDraftForSave(draft);
    if (invalid) {
      setSaveError(invalid.message);
      setActiveTab(invalid.tab);
      return;
    }
    try {
      lastSubmittedBaselineRef.current = {
        draft,
        temporalMode: temporalForm.mode,
      };
      const res = await saveV2Config({
        variables: {
          input: draftToSaveInput(draft, table.id),
        },
      });
      const job = res.data?.saveOverlayDataTableV2Config?.projectBackgroundJob;
      if (job) {
        setSubmittedJobId(job.id);
        trackJob(tableOfContentsItemId, job);
      } else {
        commitSubmittedBaseline();
        setSavedSuccess(true);
        onSaved?.();
      }
    } catch (err) {
      lastSubmittedBaselineRef.current = null;
      setSaveError((err as Error).message || String(err));
    }
  };

  const handleClassifyTaxa = useCallback(
    async ({
      organismConfig,
      classFile,
      keepExistingTaxonSource,
    }: {
      organismConfig: DataTableOrganismConfig;
      classFile: File | null;
      keepExistingTaxonSource: boolean;
    }) => {
      setClassifyError(null);
      setClassifyRefreshing(false);
      classifyBaselineRef.current = {
        taxonRev: table.taxonProductRevision ?? 0,
        previewUrl: table.organismPreviewUrl ?? null,
        organism: table.organism,
      };

      if (classFile) {
        setClassifyStage("uploading_csv");
        let createdJobId: string | null = null;
        try {
          const contentType = classFile.type || "text/csv";
          const uploadRes = await uploadTaxonSource({
            variables: {
              input: {
                tableId: table.id,
                filename: classFile.name,
                contentType,
                organismConfig,
              },
            },
          });
          const upload =
            uploadRes.data?.uploadOverlayDataTableTaxonSource
              ?.overlayDataTableUpload;
          const job =
            uploadRes.data?.uploadOverlayDataTableTaxonSource
              ?.projectBackgroundJob;
          createdJobId = job?.id ?? null;
          if (!upload?.presignedUploadUrl || !job?.id) {
            throw new Error(
              t("Could not get an upload URL for the Taxonomic Table CSV.")
            );
          }
          const putResponse = await fetch(upload.presignedUploadUrl, {
            method: "PUT",
            headers: { "Content-Type": upload.contentType || contentType },
            body: classFile,
          });
          if (!putResponse.ok) {
            throw new Error(
              t("Upload failed ({{status}}).", { status: putResponse.status })
            );
          }
          setClassifyJobId(job.id);
          setClassifyStage("running");
          trackJob(tableOfContentsItemId, job);
          await submitUpload({ variables: { jobId: job.id } });
        } catch (err) {
          if (createdJobId && projectId) {
            void cancelUpload({
              variables: { projectId, jobId: createdJobId },
            }).catch(() => {});
          }
          classifyBaselineRef.current = null;
          setClassifyJobId(null);
          setClassifyStage("idle");
          setClassifyError((err as Error).message || String(err));
        }
        return;
      }

      setClassifyStage("running");
      try {
        const res = await classifyTaxaMutation({
          variables: {
            input: {
              tableId: table.id,
              organismConfig,
              keepExistingTaxonSource,
            },
          },
        });
        const job =
          res.data?.classifyOverlayDataTableTaxa?.projectBackgroundJob;
        if (job) {
          setClassifyJobId(job.id);
          trackJob(tableOfContentsItemId, job);
        } else {
          syncOrganismFromTableRef.current = true;
          setClassifyStage("idle");
          setClassifyRefreshing(true);
          onSaved?.();
        }
      } catch (err) {
        classifyBaselineRef.current = null;
        setClassifyStage("idle");
        setClassifyError((err as Error).message || String(err));
      }
    },
    [
      table.id,
      table.taxonProductRevision,
      table.organismPreviewUrl,
      table.organism,
      uploadTaxonSource,
      classifyTaxaMutation,
      submitUpload,
      cancelUpload,
      projectId,
      tableOfContentsItemId,
      trackJob,
      onSaved,
      t,
    ]
  );

  const handleReplaceFile = useCallback(
    async ({
      file,
      delimiter,
      joinColumn,
      overlayJoinColumn,
    }: ReplaceTableFileRequest) => {
      if (!uploadOverlayDataTable) return;
      setSaveError(null);
      setClassifyError(null);
      setSavedSuccess(false);
      const tableName = draft.name.trim() || table.name;
      const autoCompile = (table.derivedProductVersion ?? 0) >= 1;
      const processingOptions: DataTableUploadProcessingOptions = {
        delimiter,
        hasHeaderRow: true,
        joinColumn,
        overlayJoinColumn,
        name: tableName,
        initialDerivedProductVersion: "0",
      };
      const { jobId } = await uploadOverlayDataTable({
        tableOfContentsItemId,
        file,
        processingOptions,
        replaceOverlayDataTableId: table.id,
      });
      pendingReplaceRef.current = {
        previousTableId: table.id,
        autoCompile,
        draftSnapshot: { ...draft, name: tableName },
      };
      setReplaceUploadJobId(jobId);
      setReplaceStage("uploading");
      onSaved?.();
    },
    [
      uploadOverlayDataTable,
      draft,
      table.name,
      table.id,
      table.derivedProductVersion,
      tableOfContentsItemId,
      onSaved,
    ]
  );

  const [cancellingJob, setCancellingJob] = useState(false);
  const [cancellingClassify, setCancellingClassify] = useState(false);

  const activeProgressJob = trackedReplaceJob ?? watchedRebuildJob;
  const activeCancelJobId =
    (activeProgressJob &&
    (activeProgressJob.state === ProjectBackgroundJobState.Queued ||
      activeProgressJob.state === ProjectBackgroundJobState.Running)
      ? activeProgressJob.id
      : null) ||
    replaceUploadJobId ||
    submittedJobId;

  const classifyCancelJobId =
    (classifyJob &&
    (classifyJob.state === ProjectBackgroundJobState.Queued ||
      classifyJob.state === ProjectBackgroundJobState.Running)
      ? classifyJob.id
      : null) || classifyJobId;

  const handleCancelActiveJob = useCallback(async () => {
    if (!projectId || !activeCancelJobId || cancellingJob) return;
    setCancellingJob(true);
    try {
      await cancelUpload({
        variables: { projectId, jobId: activeCancelJobId },
      });
      pendingReplaceRef.current = null;
      lastSubmittedBaselineRef.current = null;
      sawRebuildRef.current = false;
      setSubmittedJobId(null);
      setReplaceUploadJobId(null);
      setReplaceStage("idle");
      onSaved?.();
    } finally {
      setCancellingJob(false);
    }
  }, [projectId, activeCancelJobId, cancellingJob, cancelUpload, onSaved]);

  const handleCancelClassify = useCallback(async () => {
    if (!projectId || !classifyCancelJobId || cancellingClassify) return;
    setCancellingClassify(true);
    try {
      await cancelUpload({
        variables: { projectId, jobId: classifyCancelJobId },
      });
      classifyBaselineRef.current = null;
      syncOrganismFromTableRef.current = false;
      setClassifyJobId(null);
      setClassifyStage("idle");
      setClassifyRefreshing(false);
      onSaved?.();
    } finally {
      setCancellingClassify(false);
    }
  }, [
    projectId,
    classifyCancelJobId,
    cancellingClassify,
    cancelUpload,
    onSaved,
  ]);

  const handleClearTaxonomy = useCallback(async () => {
    setClassifyError(null);
    await clearTaxonSource({ variables: { tableId: table.id } });
    setDraft((prev) => ({ ...prev, organism: null }));
    setSavedBaseline((prev) => ({ ...prev, organism: null }));
    setTaxonomyDirty(false);
    onSaved?.();
  }, [clearTaxonSource, table.id, onSaved]);

  // ---------------------------------------------------------------------
  // One-click fixes offered next to preview findings.
  // ---------------------------------------------------------------------
  const handleMarkAsNothingSeenCode = useCallback(
    (code: string) => {
      const column = draft.subjectColumn;
      if (!column) return;
      const existingIdx = draft.sentinelRules.findIndex(
        (r) => r.column === column && r.effect === "zero"
      );
      if (existingIdx >= 0) {
        const existing = draft.sentinelRules[existingIdx];
        if (existing.values.includes(code)) return;
        const copy = [...draft.sentinelRules];
        copy[existingIdx] = {
          ...existing,
          values: [...existing.values, code],
        };
        patchDraft({ sentinelRules: copy });
      } else {
        patchDraft({
          sentinelRules: [
            ...draft.sentinelRules,
            {
              // eslint-disable-next-line i18next/no-literal-string
              id: `sentinel-${Date.now()}`,
              label: "",
              column,
              values: [code],
              effect: "zero",
            },
          ],
        });
      }
    },
    [draft.subjectColumn, draft.sentinelRules, patchDraft]
  );

  const handleLeaveOutSpecies = useCallback(
    (code: string) => {
      const column = draft.subjectColumn;
      if (!column) return;
      patchDraft({
        exclusionRules: [
          ...draft.exclusionRules,
          {
            // eslint-disable-next-line i18next/no-literal-string
            id: `exclude-${code}-${Date.now()}`,
            label: t("Leave out {{code}}", { code }),
            conditions: [{ column, op: "in", values: [code] }],
          },
        ],
      });
    },
    [draft.subjectColumn, draft.exclusionRules, patchDraft, t]
  );

  const handleAddUnitIdentifier = useCallback(
    (column: string) => {
      const nextViz = draft.visualizationColumns.filter((c) => c !== column);
      const nextCalcs = { ...draft.columnCalculations };
      delete nextCalcs[column];
      const nextPrimaryOp =
        (nextViz[0] ? nextCalcs[nextViz[0]]?.withinReplicateOp : undefined) ??
        draft.withinReplicateOp;
      patchDraft({
        additionalReplicateIdentifiers: draft.additionalReplicateIdentifiers.includes(
          column
        )
          ? draft.additionalReplicateIdentifiers
          : [...draft.additionalReplicateIdentifiers, column],
        observationDetailColumns: draft.observationDetailColumns.filter(
          (c) => c !== column
        ),
        visualizationColumns: nextViz,
        columnCalculations: nextCalcs,
        withinReplicateOp: nextPrimaryOp,
      });
    },
    [
      draft.additionalReplicateIdentifiers,
      draft.observationDetailColumns,
      draft.visualizationColumns,
      draft.columnCalculations,
      draft.withinReplicateOp,
      patchDraft,
    ]
  );

  const handleAddObservationDetailColumn = useCallback(
    (column: string) => {
      const nextViz = draft.visualizationColumns.filter((c) => c !== column);
      const nextCalcs = { ...draft.columnCalculations };
      delete nextCalcs[column];
      const nextPrimaryOp =
        (nextViz[0] ? nextCalcs[nextViz[0]]?.withinReplicateOp : undefined) ??
        draft.withinReplicateOp;
      patchDraft({
        observationDetailColumns: draft.observationDetailColumns.includes(column)
          ? draft.observationDetailColumns
          : [...draft.observationDetailColumns, column],
        additionalReplicateIdentifiers:
          draft.additionalReplicateIdentifiers.filter((c) => c !== column),
        visualizationColumns: nextViz,
        columnCalculations: nextCalcs,
        withinReplicateOp: nextPrimaryOp,
      });
    },
    [
      draft.observationDetailColumns,
      draft.additionalReplicateIdentifiers,
      draft.visualizationColumns,
      draft.columnCalculations,
      draft.withinReplicateOp,
      patchDraft,
    ]
  );

  const unit = shortSingularUnitLabel(
    draft.replicateLabel,
    draft.replicateLabelCustom
  );
  const units = shortPluralUnitLabel(
    draft.replicateLabel,
    draft.replicateLabelCustom
  );

  // The site matrix can split events, not individual observation rows.
  const dimensionColumnOptions = useMemo(() => {
    if (!Array.isArray(columnStats?.columns)) return [];
    const meta = "v2" in columnStats ? columnStats.v2 : undefined;
    const events = isV2ColumnStatsMeta(meta)
      ? new Set(meta.eventColumns)
      : null;
    const excluded = new Set([
      table.joinColumn,
      draft.subjectColumn,
      ...draft.visualizationColumns,
      ...draft.observationDetailColumns,
      ...temporalSourceFilterColumns(draft.temporal),
    ]);
    // Put the filters map users will encounter first. Hidden fields (e.g.
    // sampling method) can still explain a change in coverage.
    const required = new Set(draft.requiredFilterColumns);
    const hidden = new Set(draft.hiddenFilterColumns);
    const rank = (name: string) =>
      required.has(name) ? 0 : hidden.has(name) ? 2 : 1;
    return columnStats.columns
      .filter(
        (col) =>
          (!events || events.has(col.attribute)) &&
          !excluded.has(col.attribute) &&
          !isInternalWhenColumn(col.attribute) &&
          typeof col.countDistinct === "number" &&
          col.countDistinct > 1 &&
          col.countDistinct <= 25
      )
      .map((col) => col.attribute)
      .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  }, [
    columnStats,
    table.joinColumn,
    draft.requiredFilterColumns,
    draft.hiddenFilterColumns,
    draft.subjectColumn,
    draft.visualizationColumns,
    draft.temporal,
    draft.observationDetailColumns,
  ]);

  const originalCsvHref = useMemo(() => {
    if (!table.originalCsvUrl) return null;
    return (
      withHostedDownloadAuth(table.originalCsvUrl, accessToken) ||
      table.originalCsvUrl
    );
  }, [table.originalCsvUrl, accessToken]);

  const tabLabels: Record<ConfigTab, string> = {
    basics: t("Basics"),
    cleaning: t("Data cleaning"),
    dates: t("Temporal"),
    sampling: t("Calculation Settings"),
    species: t("Subjects and Taxa"),
    visualization: t("Visualization options"),
    review: t("Review"),
  };

  const previewWarnings = preview ? distinctWarnings(preview) : [];
  const issueCounts = countIssues(previewWarnings);
  const issuesToShow = issueCounts.errors + issueCounts.warnings;
  const issueByTab = worstIssueByTab(previewWarnings);

  const tabs: ConfigTabDefinition[] = TAB_ORDER.map((id) => {
    if (id === "review") {
      return {
        id,
        label: tabLabels[id],
        adornment: previewPending ? (
          <Spinner mini />
        ) : previewErrorMessage ? (
          <Badge variant="error">{t("Failed")}</Badge>
        ) : issuesToShow > 0 ? (
          <Badge variant={issueCounts.errors > 0 ? "error" : "warning"}>
            {issuesToShow}
          </Badge>
        ) : undefined,
      };
    }
    return {
      id,
      label: tabLabels[id],
      issue: issueByTab[id],
      issueTitle: t("The review found something to check on this tab"),
    };
  });

  const version = table.derivedProductVersion ?? 0;
  const footerError = saveError;
  const draftDirty = useMemo(
    () =>
      hasDraftChanges(draft, savedBaseline, {
        currentTemporalMode: temporalForm.mode,
        baselineTemporalMode: savedTemporalMode,
      }),
    [draft, savedBaseline, temporalForm.mode, savedTemporalMode]
  );
  const hasUnsavedChanges =
    !isRebuilding && (draftDirty || (taxonomyDirty && !classifyBusy));

  const handleRequestClose = useCallback(() => {
    if (confirmingDiscard || inspectSourceRows || inspectingExcludedRows)
      return;
    if (hasUnsavedChanges) {
      setConfirmingDiscard(true);
      return;
    }
    onClose();
  }, [
    confirmingDiscard,
    inspectSourceRows,
    inspectingExcludedRows,
    hasUnsavedChanges,
    onClose,
  ]);

  const handleInspectVaryingColumn = useCallback(
    (detail: WithinEventVaryingColumnDetail) => {
      if (!table.sourceRowsUrl || detail.samplePointers.length === 0) return;
      const pct =
        detail.totalReplicateCount > 0
          ? `${(
              (detail.varyingReplicateCount / detail.totalReplicateCount) *
              100
            ).toFixed(
              detail.varyingReplicateCount / detail.totalReplicateCount < 0.01
                ? 2
                : 1
            )}%`
          : "";
      setInspectSourceRows({
        title: t("Sample rows where {{column}} varies within a {{unit}}", {
          column: detail.column,
          unit,
        }),
        description:
          detail.totalReplicateCount > 0
            ? t(
                "Varies in {{n}} of {{total}} {{units}} ({{pct}}). Highlighted columns show the current {{unit}} identifiers alongside {{column}}.",
                {
                  n: detail.varyingReplicateCount.toLocaleString(),
                  total: detail.totalReplicateCount.toLocaleString(),
                  units,
                  pct,
                  unit,
                  column: detail.column,
                }
              )
            : undefined,
        pointers: detail.samplePointers,
      });
    },
    [table.sourceRowsUrl, t, unit, units]
  );

  const handleInspectSpotCheck = useCallback(
    (
      examples: ReplicateSpotCheck[],
      activeIndex: number,
      groupedBySubject: boolean
    ) => {
      if (!table.sourceRowsUrl) return;
      const pointers: SourceRowPointer[] = [];
      let mappedInitialIndex = 0;
      examples.forEach((ex, idx) => {
        if (!ex.samplePointer || ex.samplePointer.parquetRows.length === 0) {
          return;
        }
        if (idx === activeIndex) {
          mappedInitialIndex = pointers.length;
        }
        pointers.push({
          ...ex.samplePointer,
          summary: t("{{rows}} rows · sum {{sum}} · avg {{avg}}", {
            rows: formatCount(ex.observationCount),
            sum: formatMeasurement(ex.withinSum),
            avg: formatMeasurement(ex.withinMean),
          }),
        });
      });
      if (pointers.length === 0) return;
      const valueColumn =
        examples[activeIndex]?.valueColumn ?? examples[0]?.valueColumn;
      setInspectSourceRows({
        title: groupedBySubject
          ? t("Rows combined for one subject in a {{unit}}", { unit })
          : t("Rows combined in one {{unit}}", { unit }),
        description: valueColumn
          ? t(
              "Raw rows from the source file for this {{unit}}. {{valueColumn}} is pinned first; highlighted columns show the current {{unit}} identifiers.",
              { unit, valueColumn }
            )
          : undefined,
        pointers,
        initialPointerIndex: mappedInitialIndex,
      });
    },
    [table.sourceRowsUrl, t, unit]
  );

  const handleInspectWarningRows = useCallback(
    (opts: {
      title: string;
      description?: string;
      pointers: SourceRowPointer[];
    }) => {
      if (!table.sourceRowsUrl || opts.pointers.length === 0) return;
      setInspectSourceRows(opts);
    },
    [table.sourceRowsUrl]
  );

  const showTopBannerGroup = Boolean(
    !isRebuilding &&
      (recoverableDraft ||
        (version === 1 && !savedSuccess && !dismissedUpgradeBanner) ||
        (version === 0 && !savedSuccess))
  );
  const rebuildProgressLabel = formatRebuildProgressLabel(
    activeProgressJob,
    rebuildPhaseLabel,
    t
  );
  const progressValue =
    activeProgressJob?.progress != null
      ? Number(activeProgressJob.progress)
      : NaN;
  const progressPercent = Number.isFinite(progressValue)
    ? Math.max(0, Math.min(100, Math.round(progressValue * 100)))
    : null;

  const classifyProgressLabel = formatRebuildProgressLabel(
    classifyJob,
    classifyPhaseLabel,
    t
  );
  const classifyProgressRaw =
    classifyJob?.progress != null ? Number(classifyJob.progress) : NaN;
  const classifyProgressPercent = Number.isFinite(classifyProgressRaw)
    ? Math.max(0, Math.min(100, Math.round(classifyProgressRaw * 100)))
    : null;

  const footerContent = isRebuilding ? (
    <div
      className="flex min-w-0 flex-1 items-center gap-3 sm:pl-3"
      role="status"
      aria-live="polite"
    >
      <Spinner mini className="shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2 text-xs font-medium text-gray-800">
          <span className="truncate">{rebuildProgressLabel}</span>
          {progressPercent !== null ? (
            <span className="shrink-0 tabular-nums text-gray-500">
              {progressPercent}%
            </span>
          ) : null}
        </div>
        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-gray-200">
          <div
            className="h-full rounded-full bg-primary-600 transition-[width] duration-500"
            style={{
              width: `${Math.max(4, progressPercent ?? 0)}%`,
            }}
          />
        </div>
      </div>
      {projectId && activeCancelJobId ? (
        <button
          type="button"
          className={secondaryButtonClassName}
          disabled={cancellingJob}
          onClick={() => void handleCancelActiveJob()}
        >
          {t("Cancel")}
        </button>
      ) : null}
    </div>
  ) : footerError ? (
    <div
      className="flex min-w-0 flex-1 items-center gap-2 text-sm text-red-700 sm:pl-3"
      role="alert"
    >
      <ExclamationCircleIcon
        className="h-4 w-4 shrink-0 text-red-600"
        aria-hidden
      />
      <span className="truncate" title={footerError}>
        {footerError}
      </span>
    </div>
  ) : savedSuccess ? (
    <div
      className="flex min-w-0 flex-1 items-center gap-2 text-sm text-emerald-700 sm:pl-3"
      role="status"
    >
      <CheckCircleIcon
        className="h-4 w-4 shrink-0 text-emerald-600"
        aria-hidden
      />
      <span className="truncate">
        {t("Saved. Map users now see the table with these settings.")}
      </span>
    </div>
  ) : hasUnsavedChanges ? (
    <div
      className="flex min-w-0 flex-1 items-center gap-2 text-sm text-amber-700 sm:pl-3"
      role="status"
    >
      <span
        className="h-2 w-2 shrink-0 rounded-full bg-amber-500"
        aria-hidden
      />
      <span className="truncate">
        {taxonomyDirty && !draftDirty
          ? t("Unsaved taxonomic enrichment changes")
          : t("Unsaved changes — review only until saved")}
      </span>
    </div>
  ) : null;

  return (
    <Modal
      tipyTop
      scrollable
      disableBackdropClick={
        confirmingDiscard ||
        Boolean(inspectSourceRows) ||
        inspectingExcludedRows
      }
      panelClassName="!max-w-5xl w-[94vw] h-[88vh] flex flex-col"
      bodyClassName="flex-1 min-h-0 flex flex-col overflow-hidden"
      footerClassName="[@media(max-height:820px)]:!py-2"
      onRequestClose={handleRequestClose}
      title={
        <div className="[@media(max-height:820px)]:-mt-3">
          <div className="flex flex-wrap items-center gap-3">
            <span>{draft.name || table.name}</span>
            {version === 0 && (
              <Badge variant="warning">
                {t("Not visible to map users yet")}
              </Badge>
            )}
            {version >= 2 && (
              <Badge variant="secondary">
                {t("Revision {{revision}}", {
                  revision: table.derivedProductRevision ?? 1,
                })}
              </Badge>
            )}
          </div>
          <div className="-mb-4 mt-2 [@media(max-height:820px)]:mt-0">
            <ConfigTabStrip
              tabs={tabs}
              activeTab={activeTab}
              onChange={setActiveTab}
            />
          </div>
        </div>
      }
      footer={
        isRebuilding
          ? [
              {
                label: t("Close (keeps running)"),
                onClick: onClose,
              },
            ]
          : [
              {
                label: t("Close"),
                onClick: handleRequestClose,
              },
              {
                label: saveError
                  ? t("Try saving again")
                  : version === 1
                  ? t("Save and upgrade")
                  : t("Save"),
                variant: "primary",
                onClick: handleSave,
              },
            ]
      }
      footerContent={footerContent}
    >
      {showTopBannerGroup && (
        <div className="shrink-0 space-y-3 px-6 pt-4">
          {version === 0 && !savedSuccess && (
            <Callout level="info">
              {t(
                "Map users cannot see this table until it is saved. Work through the tabs, check the Review, then save."
              )}
            </Callout>
          )}

          {version === 1 && !savedSuccess && !dismissedUpgradeBanner && (
            <Callout
              level="info"
              action={
                <button
                  type="button"
                  onClick={() => setDismissedUpgradeBanner(true)}
                  className={secondaryButtonClassName}
                >
                  {t("Dismiss")}
                </button>
              }
            >
              {t(
                "These settings were carried over from the table as map users see it now. Nothing changes for them until you save and the rebuild finishes."
              )}
            </Callout>
          )}

          {recoverableDraft && (
            <Callout
              level="warning"
              title={t("Your last save did not finish")}
              action={
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setDraft(recoverableDraft);
                      setTemporalForm(
                        formStateFromTemporal(recoverableDraft.temporal)
                      );
                      setDismissedRestoreBanner(true);
                    }}
                    className={secondaryButtonClassName}
                  >
                    {t("Restore those settings")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDismissedRestoreBanner(true)}
                    className={secondaryButtonClassName}
                  >
                    {t("Dismiss")}
                  </button>
                </>
              }
            >
              {lastFailedCompileJob?.errorMessage ||
                t("The settings you tried to save can be restored.")}
            </Callout>
          )}
        </div>
      )}

      <div
        ref={tabBodyRef}
        role="tabpanel"
        className={`min-h-0 flex-1 overflow-y-auto px-6 ${
          activeTab === "review" ? "py-3 md:overflow-hidden" : "py-6"
        }`}
      >
        <fieldset
          disabled={isRebuilding}
          aria-disabled={isRebuilding}
          className={`m-0 min-w-0 border-0 p-0 ${
            activeTab === "review" ? "md:h-full" : ""
          } ${isRebuilding ? "opacity-60" : ""}`}
        >
          {activeTab === "basics" && (
            <BasicsSection
              draft={draft}
              onChange={patchDraft}
              tableId={table.id}
              tableVersion={table.version}
              tableOfContentsItemId={tableOfContentsItemId}
              joinColumn={table.joinColumn}
              overlayJoinColumn={table.overlayJoinColumn}
              geostatsLayer={geostatsLayer}
              columnStats={columnStats}
              originalCsvHref={originalCsvHref}
              sourceCsvFilename={table.sourceCsvFilename}
              canReplaceFile={Boolean(uploadOverlayDataTable)}
              onReplaceFile={handleReplaceFile}
            />
          )}

          {activeTab === "cleaning" && (
            <DataCleaningSection
              draft={draft}
              onChange={patchDraft}
              joinColumn={table.joinColumn}
              columnStats={columnStats}
              preview={preview}
              previewStatus={previewStatus}
              tableId={table.id}
              sourceRowsUrl={table.sourceRowsUrl}
              accessToken={accessToken}
              onInspectingChange={setInspectingExcludedRows}
            />
          )}

          {activeTab === "dates" && (
            <SurveyDatesSection
              form={temporalForm}
              onFormChange={handleTemporalFormChange}
              columnStats={columnStats}
              preview={preview}
              previewStatus={previewStatus}
              units={units}
            />
          )}

          {activeTab === "sampling" && (
            <SamplingUnitsSection
              draft={draft}
              onChange={patchDraft}
              joinColumn={table.joinColumn}
              columnStats={columnStats}
              secondarySubjectColumns={extractSecondarySubjectColumns(
                taxonState.form.roles,
                draft.subjectColumn
              )}
              preview={preview}
              previewStatus={previewStatus}
              tableId={table.id}
              previewConfig={requested.config}
              previewKey={requested.key}
              subjectValueKind={taxonState.form.valueKind}
              onAddUnitIdentifier={handleAddUnitIdentifier}
              onAddObservationDetailColumn={handleAddObservationDetailColumn}
              onInspectVaryingColumn={
                table.sourceRowsUrl ? handleInspectVaryingColumn : undefined
              }
              onInspectSpotCheck={
                table.sourceRowsUrl ? handleInspectSpotCheck : undefined
              }
              onGoToTab={setActiveTab}
            />
          )}

          {activeTab === "species" && (
            <SpeciesSection
              draft={draft}
              onChange={patchDraft}
              joinColumn={table.joinColumn}
              columnStats={columnStats}
              preview={preview}
              table={table}
              accessToken={accessToken}
              taxonState={taxonState}
              setTaxonState={setTaxonState}
              classifyBusy={classifyBusy}
              classifyRefreshing={classifyRefreshing}
              classifyProgressLabel={classifyProgressLabel}
              classifyProgressPercent={classifyProgressPercent}
              classifyError={classifyError}
              canCancelClassify={Boolean(projectId && classifyCancelJobId)}
              cancellingClassify={cancellingClassify}
              classifyCompletedEpoch={classifyCompletedEpoch}
              onClassifyTaxa={handleClassifyTaxa}
              onCancelClassify={handleCancelClassify}
              onClearTaxonomy={handleClearTaxonomy}
              onTaxonomyDirtyChange={setTaxonomyDirty}
            />
          )}

          {activeTab === "visualization" && (
            <VisualizationOptionsSection
              draft={draft}
              onChange={patchDraft}
              joinColumn={table.joinColumn}
              columnStats={columnStats}
              onGoToTab={setActiveTab}
            />
          )}

          {activeTab === "review" && (
            <DataTableReviewTab
              summary={preview}
              status={previewStatus}
              draft={draft}
              catalogUrl={withHostedDownloadAuth(
                table.organismPreviewUrl,
                accessToken
              )}
              catalogRevision={table.taxonProductRevision}
              joinColumn={table.joinColumn}
              tabLabels={tabLabels}
              preferredResolution={preferredResolution}
              onChangeResolution={setPreferredResolution}
              dimensionColumn={dimensionColumn}
              dimensionColumnOptions={dimensionColumnOptions}
              onChangeDimensionColumn={setDimensionColumn}
              onRetry={() => {
                refreshLivePreview();
              }}
              onGoToTab={setActiveTab}
              onMarkAsNothingSeenCode={handleMarkAsNothingSeenCode}
              onLeaveOutSpecies={handleLeaveOutSpecies}
              onInspectRows={
                table.sourceRowsUrl ? handleInspectWarningRows : undefined
              }
            />
          )}
        </fieldset>
      </div>
      {confirmingDiscard && (
        <Modal
          tipyTop
          icon="alert"
          autoWidth
          title={t("Discard unsaved changes?")}
          onRequestClose={() => setConfirmingDiscard(false)}
          footer={[
            {
              label: t("Keep editing"),
              onClick: () => setConfirmingDiscard(false),
              autoFocus: true,
            },
            {
              label: t("Discard changes"),
              variant: "danger",
              onClick: () => {
                setConfirmingDiscard(false);
                onClose();
              },
            },
          ]}
        >
          <p className="text-sm text-gray-600">
            {taxonomyDirty && !draftDirty
              ? t(
                  "Your taxonomic enrichment changes have not been classified yet. If you close now, those changes will be lost."
                )
              : taxonomyDirty && draftDirty
              ? t(
                  "Your settings and taxonomic enrichment changes have not been saved yet. If you close now, all unsaved changes will be lost."
                )
              : t(
                  "Your changes have not been saved yet. If you close now, they will be lost."
                )}
          </p>
        </Modal>
      )}
      {inspectSourceRows && table.sourceRowsUrl && (
        <SourceRowsModal
          title={inspectSourceRows.title}
          description={inspectSourceRows.description}
          sourceRowsUrl={table.sourceRowsUrl}
          accessToken={accessToken}
          pointers={inspectSourceRows.pointers}
          initialPointerIndex={inspectSourceRows.initialPointerIndex}
          priorityColumns={[
            ...(draft.subjectColumn ? [draft.subjectColumn] : []),
            ...draft.visualizationColumns,
          ]}
          onRequestClose={() => setInspectSourceRows(null)}
        />
      )}
    </Modal>
  );
}
