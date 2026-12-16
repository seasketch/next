import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircleIcon,
  ExclamationCircleIcon,
} from "@heroicons/react/outline";
import { useTranslation } from "react-i18next";
import {
  AuthoringCoverageSummary,
  isAuthoringCoverageSummary,
  TimelineResolution,
} from "@seasketch/data-tables";
import {
  DataTableOrganismConfig,
  DataTablesColumnStats,
} from "@seasketch/geostats-types";
import {
  JobDetailsFragment,
  OverlayDataTableDetailsFragment,
  ProjectBackgroundJobState,
  useCancelUploadMutation,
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
import { isInternalWhenColumn } from "../../../../dataLayers/dataTableQueryApi";
import {
  formatOrganismLookupProgress,
  organismJobProgressMessage,
} from "../dataTableOrganismForm";
import {
  DataTableTemporalFormState,
  formStateFromTemporal,
} from "../dataTableTemporalForm";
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
  PreviewStatus,
  worstIssueByTab,
} from "./previewInsights";
import DataTablePreviewTab from "./preview/DataTablePreviewTab";
import BasicsSection from "./sections/BasicsSection";
import DataCleaningSection from "./sections/DataCleaningSection";
import MapFiltersSection from "./sections/MapFiltersSection";
import SamplingUnitsSection from "./sections/SamplingUnitsSection";
import SpeciesSection from "./sections/SpeciesSection";
import SurveyDatesSection from "./sections/SurveyDatesSection";

export type DataTableConfigModalJob = JobDetailsFragment;

/** Configure first, preview last. */
const TAB_ORDER: ConfigTab[] = [
  "basics",
  "cleaning",
  "dates",
  "species",
  "sampling",
  "filters",
  "preview",
];

/** Pause after the last change before recomputing the preview. */
const PREVIEW_DEBOUNCE_MS = 700;

function formatRebuildProgressLabel(
  job: DataTableConfigModalJob | null | undefined,
  phaseOverride: string | null | undefined,
  t: (key: string, vars?: Record<string, string | number>) => string
) {
  if (phaseOverride && (!job || job.state === ProjectBackgroundJobState.Queued)) {
    return phaseOverride;
  }
  if (!job) {
    return phaseOverride || t("Rebuilding table…");
  }
  if (job.progressMessage === "uploading") {
    return t("Uploading lookup CSV…");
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
        return t("Reading lookup CSV…");
      case "normalizing-class":
        return t("Normalizing lookup CSV…");
      case "uploading-class":
        return t("Saving lookup table…");
      case "compiling-table":
        return t("Preparing table…");
      case "worms-snapshot":
        return t("Loading WoRMS snapshot…");
      case "resolving":
        return t("Looking up taxa…");
      case "writing":
        return t("Writing catalog…");
      default:
        break;
    }
  }
  return job.progressMessage || t("Rebuilding table…");
}

export default function DataTableConfigModal({
  table,
  tableOfContentsItemId,
  columnStats,
  accessToken,
  activeJob,
  latestJob,
  tableJobs,
  lastFailedCompileJob,
  onClose,
  onSaved,
}: {
  table: OverlayDataTableDetailsFragment;
  tableOfContentsItemId: number;
  columnStats?: DataTablesColumnStats;
  accessToken?: string | null;
  activeJob?: DataTableConfigModalJob | null;
  latestJob?: DataTableConfigModalJob | null;
  tableJobs?: DataTableConfigModalJob[] | null;
  lastFailedCompileJob?: DataTableConfigModalJob | null;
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

  const [submittedJobId, setSubmittedJobId] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedSuccess, setSavedSuccess] = useState(false);

  const [classifyStage, setClassifyStage] = useState<
    "idle" | "uploading_csv" | "normalizing_csv" | "starting_compile" | "compiling"
  >("idle");
  const [classifyTaxonJobId, setClassifyTaxonJobId] = useState<string | null>(
    null
  );
  const [classifyCompileJobId, setClassifyCompileJobId] = useState<
    string | null
  >(null);
  const [classifyError, setClassifyError] = useState<string | null>(null);
  const [classifyCompletedEpoch, setClassifyCompletedEpoch] = useState(0);
  const pendingCompileRef = useRef<{
    draftSnapshot: DataTableV2Draft;
  } | null>(null);
  const syncOrganismFromTableRef = useRef(false);

  // After classification completes and the parent refetches the table row,
  // align draft.organism with the server's normalized organism metadata so
  // subsequent saves don't overwrite it with pre-normalization CSV column names.
  useEffect(() => {
    if (!syncOrganismFromTableRef.current) return;
    if (table.organism) {
      setDraft((prev) => ({ ...prev, organism: table.organism }));
      syncOrganismFromTableRef.current = false;
    }
  }, [table.organism, table.derivedProductRevision]);

  const { data: projectMeta } = useCurrentProjectMetadata();
  const projectId = projectMeta?.project?.id;
  const trackJob = useTrackOverlayDataTableJob();
  const [saveV2Config, { loading: submittingSave }] =
    useSaveOverlayDataTableV2ConfigMutation();
  const [uploadTaxonSource] = useUploadOverlayDataTableTaxonSourceMutation();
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
  // affects the numbers, whichever tab is open, so the Preview tab and the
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

  const canUseCompiledDiagnostics = Boolean(
    table.derivedProductVersion === 2 &&
      table.diagnosticsUrl &&
      !diagnosticsFailed &&
      !forceLivePreview &&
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
    if (compiledDiagnostics && compiledDiagnostics.url === table.diagnosticsUrl) {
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
    : (previewQuery.error?.message ?? null);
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
  // Saving and taxonomic classification run background jobs.
  // ---------------------------------------------------------------------
  const watchedJob = activeJob ?? null;
  const trackedTaxonJob = useMemo(() => {
    if (!classifyTaxonJobId) return null;
    const match = tableJobs?.find((j) => j.id === classifyTaxonJobId);
    if (match) return match;
    return latestJob?.id === classifyTaxonJobId ? latestJob : null;
  }, [classifyTaxonJobId, tableJobs, latestJob]);
  const trackedCompileJob = useMemo(() => {
    if (!classifyCompileJobId) return null;
    const match = tableJobs?.find((j) => j.id === classifyCompileJobId);
    if (match) return match;
    return latestJob?.id === classifyCompileJobId ? latestJob : null;
  }, [classifyCompileJobId, tableJobs, latestJob]);
  const classifyJob =
    trackedTaxonJob ?? trackedCompileJob ?? activeJob ?? null;

  const classifyBusy =
    classifyStage !== "idle" ||
    Boolean(classifyTaxonJobId) ||
    Boolean(classifyCompileJobId) ||
    activeJob?.state === ProjectBackgroundJobState.Queued ||
    activeJob?.state === ProjectBackgroundJobState.Running;

  const isRebuilding =
    submittingSave ||
    classifyStage !== "idle" ||
    watchedJob?.state === ProjectBackgroundJobState.Queued ||
    watchedJob?.state === ProjectBackgroundJobState.Running;

  const classifyPhaseLabel = useMemo(() => {
    switch (classifyStage) {
      case "uploading_csv":
        return t("Uploading lookup CSV…");
      case "normalizing_csv":
        return t("Normalizing lookup CSV…");
      case "starting_compile":
        return t("Starting taxonomic classification…");
      default:
        return null;
    }
  }, [classifyStage, t]);

  // Step 1 -> Step 2 transition when a lookup CSV upload job finishes.
  useEffect(() => {
    if (!classifyTaxonJobId || !trackedTaxonJob) return;
    if (trackedTaxonJob.state === ProjectBackgroundJobState.Complete) {
      const pending = pendingCompileRef.current;
      pendingCompileRef.current = null;
      setClassifyTaxonJobId(null);
      if (!pending) {
        setClassifyStage("idle");
        return;
      }
      setClassifyStage("starting_compile");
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
            setClassifyCompileJobId(compileJob.id);
            setClassifyStage("compiling");
            trackJob(tableOfContentsItemId, compileJob);
          } else {
            syncOrganismFromTableRef.current = true;
            setClassifyStage("idle");
            setClassifyCompletedEpoch((n) => n + 1);
            onSaved?.();
            refreshLivePreview();
          }
        } catch (err) {
          setClassifyStage("idle");
          setClassifyError((err as Error).message || String(err));
        }
      })();
    } else if (trackedTaxonJob.state === ProjectBackgroundJobState.Failed) {
      pendingCompileRef.current = null;
      setClassifyTaxonJobId(null);
      setClassifyStage("idle");
      setClassifyError(
        trackedTaxonJob.errorMessage || t("Lookup CSV could not be processed.")
      );
    }
  }, [
    classifyTaxonJobId,
    trackedTaxonJob,
    saveV2Config,
    table.id,
    tableOfContentsItemId,
    trackJob,
    onSaved,
    refreshLivePreview,
    t,
  ]);

  // Step 2 completion when the classification compile job finishes.
  useEffect(() => {
    if (!classifyCompileJobId || !trackedCompileJob) return;
    if (trackedCompileJob.state === ProjectBackgroundJobState.Complete) {
      syncOrganismFromTableRef.current = true;
      setClassifyCompileJobId(null);
      setClassifyStage("idle");
      setClassifyError(null);
      setClassifyCompletedEpoch((n) => n + 1);
      onSaved?.();
      refreshLivePreview();
    } else if (trackedCompileJob.state === ProjectBackgroundJobState.Failed) {
      setClassifyCompileJobId(null);
      setClassifyStage("idle");
      setClassifyError(
        trackedCompileJob.errorMessage || t("Taxonomic classification failed.")
      );
    }
  }, [classifyCompileJobId, trackedCompileJob, onSaved, refreshLivePreview, t]);

  const sawRebuildRef = useRef(false);
  useEffect(() => {
    if (
      classifyStage !== "idle" ||
      classifyTaxonJobId ||
      classifyCompileJobId
    ) {
      return;
    }
    if (
      watchedJob?.state === ProjectBackgroundJobState.Queued ||
      watchedJob?.state === ProjectBackgroundJobState.Running
    ) {
      sawRebuildRef.current = true;
      return;
    }
    if (!submittedJobId && !sawRebuildRef.current) return;

    if (watchedJob?.state === ProjectBackgroundJobState.Complete) {
      sawRebuildRef.current = false;
      setSubmittedJobId(null);
      setSaveError(null);
      setSavedSuccess(true);
      setClassifyCompletedEpoch((n) => n + 1);
      onSaved?.();
    } else if (watchedJob?.state === ProjectBackgroundJobState.Failed) {
      sawRebuildRef.current = false;
      setSubmittedJobId(null);
      setSaveError(
        watchedJob.errorMessage ||
          t("The table could not be rebuilt. Your settings are still here.")
      );
    } else if (sawRebuildRef.current && !watchedJob) {
      // The job finished and dropped off the list of active jobs.
      sawRebuildRef.current = false;
      setSubmittedJobId(null);
      setSavedSuccess(true);
      setClassifyCompletedEpoch((n) => n + 1);
      onSaved?.();
    }
  }, [
    watchedJob,
    submittedJobId,
    classifyStage,
    classifyTaxonJobId,
    classifyCompileJobId,
    onSaved,
    t,
  ]);

  const validateDraftForSave = useCallback(
    (targetDraft: DataTableV2Draft): { message: string; tab: ConfigTab } | null => {
      if (!targetDraft.name.trim()) {
        return {
          message: t("Give the table a name before saving."),
          tab: "basics",
        };
      }
      if (targetDraft.visualizationColumns.length === 0) {
        return {
          message: t("Select at least one value column before saving."),
          tab: "basics",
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
      const res = await saveV2Config({
        variables: {
          input: draftToSaveInput(draft, table.id),
        },
      });
      const job = res.data?.saveOverlayDataTableV2Config?.projectBackgroundJob;
      if (job) {
        setSubmittedJobId(job.id);
        trackJob(tableOfContentsItemId, job);
      }
    } catch (err) {
      setSaveError((err as Error).message || String(err));
    }
  };

  const handleClassifyTaxa = useCallback(
    async ({
      organismConfig,
      classFile,
    }: {
      organismConfig: DataTableOrganismConfig;
      classFile: File | null;
    }) => {
      setClassifyError(null);
      setSaveError(null);
      setSavedSuccess(false);
      const nextDraft: DataTableV2Draft = {
        ...draft,
        organism: organismConfig,
      };
      const invalid = validateDraftForSave(nextDraft);
      if (invalid) {
        setClassifyError(invalid.message);
        return;
      }
      setDraft(nextDraft);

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
              t("Could not get an upload URL for the lookup CSV.")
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
          pendingCompileRef.current = { draftSnapshot: nextDraft };
          setClassifyTaxonJobId(job.id);
          setClassifyStage("normalizing_csv");
          trackJob(tableOfContentsItemId, job);
          await submitUpload({ variables: { jobId: job.id } });
        } catch (err) {
          if (createdJobId && projectId) {
            void cancelUpload({
              variables: { projectId, jobId: createdJobId },
            }).catch(() => {});
          }
          pendingCompileRef.current = null;
          setClassifyTaxonJobId(null);
          setClassifyStage("idle");
          setClassifyError((err as Error).message || String(err));
        }
        return;
      }

      setClassifyStage("starting_compile");
      try {
        const res = await saveV2Config({
          variables: {
            input: draftToSaveInput(nextDraft, table.id),
          },
        });
        const compileJob =
          res.data?.saveOverlayDataTableV2Config?.projectBackgroundJob;
        if (compileJob) {
          setClassifyCompileJobId(compileJob.id);
          setClassifyStage("compiling");
          trackJob(tableOfContentsItemId, compileJob);
        } else {
          syncOrganismFromTableRef.current = true;
          setClassifyStage("idle");
          setClassifyCompletedEpoch((n) => n + 1);
          onSaved?.();
          refreshLivePreview();
        }
      } catch (err) {
        setClassifyStage("idle");
        setClassifyError((err as Error).message || String(err));
      }
    },
    [
      draft,
      validateDraftForSave,
      uploadTaxonSource,
      submitUpload,
      cancelUpload,
      projectId,
      saveV2Config,
      table.id,
      tableOfContentsItemId,
      trackJob,
      onSaved,
      refreshLivePreview,
      t,
    ]
  );

  const [cancellingJob, setCancellingJob] = useState(false);

  const activeProgressJob = classifyJob ?? watchedJob;
  const activeCancelJobId =
    (activeProgressJob &&
    (activeProgressJob.state === ProjectBackgroundJobState.Queued ||
      activeProgressJob.state === ProjectBackgroundJobState.Running)
      ? activeProgressJob.id
      : null) ||
    submittedJobId ||
    classifyTaxonJobId ||
    classifyCompileJobId;

  const handleCancelActiveJob = useCallback(async () => {
    if (!projectId || !activeCancelJobId || cancellingJob) return;
    setCancellingJob(true);
    try {
      await cancelUpload({
        variables: { projectId, jobId: activeCancelJobId },
      });
      pendingCompileRef.current = null;
      sawRebuildRef.current = false;
      setSubmittedJobId(null);
      setClassifyTaxonJobId(null);
      setClassifyCompileJobId(null);
      setClassifyStage("idle");
      onSaved?.();
    } finally {
      setCancellingJob(false);
    }
  }, [projectId, activeCancelJobId, cancellingJob, cancelUpload, onSaved]);

  const handleClearTaxonomy = useCallback(async () => {
    setClassifyError(null);
    await clearTaxonSource({ variables: { tableId: table.id } });
    patchDraft({ organism: null });
    onSaved?.();
    refreshLivePreview();
  }, [clearTaxonSource, table.id, patchDraft, onSaved, refreshLivePreview]);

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
      if (draft.additionalReplicateIdentifiers.includes(column)) return;
      patchDraft({
        additionalReplicateIdentifiers: [
          ...draft.additionalReplicateIdentifiers,
          column,
        ],
        observationDetailColumns: draft.observationDetailColumns.filter(
          (c) => c !== column
        ),
      });
    },
    [
      draft.additionalReplicateIdentifiers,
      draft.observationDetailColumns,
      patchDraft,
    ]
  );

  const handleAddObservationDetailColumn = useCallback(
    (column: string) => {
      if (draft.observationDetailColumns.includes(column)) return;
      patchDraft({
        observationDetailColumns: [...draft.observationDetailColumns, column],
        additionalReplicateIdentifiers:
          draft.additionalReplicateIdentifiers.filter((c) => c !== column),
      });
    },
    [
      draft.observationDetailColumns,
      draft.additionalReplicateIdentifiers,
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

  // Low-cardinality text columns that can color the coverage chart.
  const dimensionColumnOptions = useMemo(() => {
    if (!Array.isArray(columnStats?.columns)) return [];
    return columnStats.columns
      .filter(
        (col) =>
          col.type === "string" &&
          col.attribute !== table.joinColumn &&
          col.attribute !== draft.subjectColumn &&
          !isInternalWhenColumn(col.attribute) &&
          !draft.observationDetailColumns.includes(col.attribute) &&
          typeof col.countDistinct === "number" &&
          col.countDistinct > 1 &&
          col.countDistinct <= 25
      )
      .map((col) => col.attribute);
  }, [
    columnStats,
    table.joinColumn,
    draft.subjectColumn,
    draft.observationDetailColumns,
  ]);

  const originalCsvHref = useMemo(() => {
    if (!table.originalCsvUrl) return null;
    return (
      withHostedDownloadAuth(table.originalCsvUrl, accessToken) ||
      table.originalCsvUrl
    );
  }, [table.originalCsvUrl, accessToken]);

  const ruleNames = useMemo(() => {
    const names: Record<string, string> = {};
    for (const rule of draft.exclusionRules) {
      if (rule.label) names[rule.id] = rule.label;
    }
    return names;
  }, [draft.exclusionRules]);

  const tabLabels: Record<ConfigTab, string> = {
    basics: t("Basics"),
    cleaning: t("Data cleaning"),
    dates: t("Date and Time"),
    sampling: t("Calculation Settings"),
    species: t("Subjects and Taxa"),
    filters: t("Map filters"),
    preview: t("Preview"),
  };

  const previewWarnings = preview ? distinctWarnings(preview) : [];
  const issueCounts = countIssues(previewWarnings);
  const issuesToShow = issueCounts.errors + issueCounts.warnings;
  const issueByTab = worstIssueByTab(previewWarnings);

  const tabs: ConfigTabDefinition[] = TAB_ORDER.map((id) => {
    if (id === "preview") {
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
      issueTitle: t("The preview found something to check on this tab"),
    };
  });

  const version = table.derivedProductVersion ?? 0;
  const hasDates = Boolean(draft.temporal);
  const footerError = saveError || classifyError;
  const showTopBannerGroup = Boolean(
    !isRebuilding &&
      (recoverableDraft ||
        (version === 1 && !savedSuccess && !dismissedUpgradeBanner) ||
        (version === 0 && !savedSuccess))
  );
  const rebuildProgressLabel = formatRebuildProgressLabel(
    activeProgressJob,
    classifyPhaseLabel,
    t
  );
  const progressValue =
    activeProgressJob?.progress != null
      ? Number(activeProgressJob.progress)
      : NaN;
  const progressPercent = Number.isFinite(progressValue)
    ? Math.max(0, Math.min(100, Math.round(progressValue * 100)))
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
      <ExclamationCircleIcon className="h-4 w-4 shrink-0 text-red-600" aria-hidden />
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
  ) : null;

  return (
    <Modal
      tipyTop
      scrollable
      panelClassName="!max-w-5xl w-[94vw] h-[88vh] flex flex-col"
      bodyClassName="flex-1 min-h-0 flex flex-col overflow-hidden"
      onRequestClose={onClose}
      title={
        <div>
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
          <div className="-mb-4 mt-2">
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
                onClick: onClose,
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
                "Map users cannot see this table until it is saved. Work through the tabs, check the Preview, then save."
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
        className="min-h-0 flex-1 overflow-y-auto px-6 py-6"
      >
        <fieldset
          disabled={isRebuilding}
          aria-disabled={isRebuilding}
          className={`m-0 min-w-0 border-0 p-0 ${
            isRebuilding ? "opacity-60" : ""
          }`}
        >
        {activeTab === "basics" && (
          <BasicsSection
            draft={draft}
            onChange={patchDraft}
            joinColumn={table.joinColumn}
            overlayJoinColumn={table.overlayJoinColumn}
            columnStats={columnStats}
            originalCsvHref={originalCsvHref}
            sourceCsvFilename={table.sourceCsvFilename}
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
            preview={preview}
            previewStatus={previewStatus}
            onAddUnitIdentifier={handleAddUnitIdentifier}
            onAddObservationDetailColumn={handleAddObservationDetailColumn}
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
            classifyBusy={classifyBusy}
            classifyCompletedEpoch={classifyCompletedEpoch}
            onClassifyTaxa={handleClassifyTaxa}
            onClearTaxonomy={handleClearTaxonomy}
          />
        )}

        {activeTab === "filters" && (
          <MapFiltersSection
            draft={draft}
            onChange={patchDraft}
            joinColumn={table.joinColumn}
            columnStats={columnStats}
          />
        )}

        {activeTab === "preview" && (
          <DataTablePreviewTab
            summary={preview}
            status={previewStatus}
            unit={unit}
            units={units}
            hasSpeciesColumn={Boolean(draft.subjectColumn)}
            hasDates={hasDates}
            ruleNames={ruleNames}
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
          />
        )}
        </fieldset>
      </div>
    </Modal>
  );
}
