import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AuthoringCoverageSummary,
  isAuthoringCoverageSummary,
  TimelineResolution,
} from "@seasketch/data-tables";
import { DataTablesColumnStats } from "@seasketch/geostats-types";
import {
  CheckCircleIcon,
  ExclamationCircleIcon,
  RefreshIcon,
} from "@heroicons/react/outline";
import {
  JobDetailsFragment,
  OverlayDataTableDetailsFragment,
  ProjectBackgroundJobState,
  usePreviewOverlayDataTableCoverageQuery,
  useSaveOverlayDataTableV2ConfigMutation,
} from "../../../../generated/graphql";
import Modal from "../../../../components/Modal";
import Spinner from "../../../../components/Spinner";
import { withHostedDownloadAuth } from "../../../../dataLayers/tilesAuth";
import { isInternalWhenColumn } from "../../../../dataLayers/dataTableQueryApi";
import { useTrackOverlayDataTableJob } from "../useDataTableReprocessJob";
import {
  DataTableV2Draft,
  draftToAuthoringConfig,
  draftToSaveInput,
  extractPendingDraftFromJob,
  initDraftFromTable,
  shortPluralUnitLabel,
  shortSingularUnitLabel,
} from "./draftState";
import DataTablePreviewTab from "./preview/DataTablePreviewTab";
import BasicsDisplaySection from "./sections/BasicsDisplaySection";
import TimeSection from "./sections/TimeSection";
import DataCleaningSection from "./sections/DataCleaningSection";
import SamplingUnitsSection from "./sections/SamplingUnitsSection";
import SpeciesZerosSentinelsSection from "./sections/SpeciesZerosSentinelsSection";
import TaxonomySection from "./sections/TaxonomySection";

type ConfigTab =
  | "preview"
  | "basics"
  | "time"
  | "cleaning"
  | "sampling"
  | "species"
  | "taxonomy";

export type DataTableConfigModalJob = JobDetailsFragment;

export default function DataTableConfigModal({
  table,
  tableOfContentsItemId,
  columnStats,
  accessToken,
  activeJob,
  lastFailedCompileJob,
  onClose,
  onSaved,
}: {
  table: OverlayDataTableDetailsFragment;
  tableOfContentsItemId: number;
  columnStats?: DataTablesColumnStats;
  accessToken?: string | null;
  activeJob?: DataTableConfigModalJob | null;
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
  const [activeTab, setActiveTab] = useState<ConfigTab>("preview");
  const [preferredResolution, setPreferredResolution] = useState<
    TimelineResolution | undefined
  >(undefined);
  const [dimensionColumn, setDimensionColumn] = useState<string | null>(null);
  const [dismissedRestoreBanner, setDismissedRestoreBanner] = useState(false);
  const [dismissedV1Banner, setDismissedV1Banner] = useState(false);
  const tabBodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (tabBodyRef.current) {
      tabBodyRef.current.scrollTop = 0;
    }
  }, [activeTab]);

  // Track a compile job started from this modal session
  const [submittedJobId, setSubmittedJobId] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedSuccess, setSavedSuccess] = useState(false);

  const trackJob = useTrackOverlayDataTableJob();
  const [saveV2Config, { loading: submittingSave }] =
    useSaveOverlayDataTableV2ConfigMutation();

  const patchDraft = useCallback((patch: Partial<DataTableV2Draft>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    setSavedSuccess(false);
  }, []);

  // Debounce draft config sent to previewOverlayDataTableCoverage (~450ms)
  const authoringConfig = useMemo(
    () => draftToAuthoringConfig(draft, table),
    [draft, table]
  );
  const [debouncedConfig, setDebouncedConfig] = useState(authoringConfig);
  const debounceTimer = useRef<number | null>(null);

  useEffect(() => {
    if (debounceTimer.current) {
      window.clearTimeout(debounceTimer.current);
    }
    debounceTimer.current = window.setTimeout(() => {
      setDebouncedConfig(authoringConfig);
    }, 450);
    return () => {
      if (debounceTimer.current) {
        window.clearTimeout(debounceTimer.current);
      }
    };
  }, [authoringConfig]);

  const previewQuery = usePreviewOverlayDataTableCoverageQuery({
    variables: {
      tableId: table.id,
      config: debouncedConfig,
      preferredResolution: preferredResolution ?? null,
      maxTimelineColumns: 120,
      siteMatrixDimensionColumn: dimensionColumn ?? null,
    },
    fetchPolicy: "network-only",
    notifyOnNetworkStatusChange: true,
  });

  // Preserve last valid preview while refreshing so visuals don't flash empty
  const [lastValidPreview, setLastValidPreview] =
    useState<AuthoringCoverageSummary | null>(null);

  useEffect(() => {
    const raw = previewQuery.data?.previewOverlayDataTableCoverage;
    if (isAuthoringCoverageSummary(raw)) {
      setLastValidPreview(raw);
    }
  }, [previewQuery.data]);

  const recoverableDraft = useMemo(() => {
    if (dismissedRestoreBanner || !lastFailedCompileJob?.overlayDataTableUpload) {
      return null;
    }
    return extractPendingDraftFromJob(
      lastFailedCompileJob.overlayDataTableUpload.processingOptions,
      initialDraft
    );
  }, [dismissedRestoreBanner, lastFailedCompileJob, initialDraft]);

  // Watch active / submitted compile job transitions
  const watchedJob = useMemo(() => {
    if (activeJob) return activeJob;
    return null;
  }, [activeJob]);

  const isCompiling =
    submittingSave ||
    watchedJob?.state === ProjectBackgroundJobState.Queued ||
    watchedJob?.state === ProjectBackgroundJobState.Running;

  const sawCompilingRef = useRef(false);
  useEffect(() => {
    if (
      watchedJob?.state === ProjectBackgroundJobState.Queued ||
      watchedJob?.state === ProjectBackgroundJobState.Running
    ) {
      sawCompilingRef.current = true;
      return;
    }
    if (!submittedJobId && !sawCompilingRef.current) return;

    if (watchedJob?.state === ProjectBackgroundJobState.Complete) {
      sawCompilingRef.current = false;
      setSubmittedJobId(null);
      setSaveError(null);
      setSavedSuccess(true);
      onSaved?.();
    } else if (watchedJob?.state === ProjectBackgroundJobState.Failed) {
      sawCompilingRef.current = false;
      setSubmittedJobId(null);
      setSaveError(
        watchedJob.errorMessage ||
          t("Compilation failed. Your unsaved settings are preserved below.")
      );
    } else if (sawCompilingRef.current && !watchedJob) {
      // Job finished and rolled off the active list
      sawCompilingRef.current = false;
      setSubmittedJobId(null);
      setSavedSuccess(true);
      onSaved?.();
    }
  }, [watchedJob, submittedJobId, onSaved, t]);

  const handleSave = async () => {
    setSaveError(null);
    setSavedSuccess(false);
    if (!draft.name.trim()) {
      setSaveError(t("Please enter a table name before saving."));
      setActiveTab("basics");
      return;
    }
    if (draft.visualizationColumns.length === 0) {
      setSaveError(
        t("Select at least one measurement column in Basics & Display.")
      );
      setActiveTab("basics");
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

  // One-click draft actions from Preview tab
  const handleMarkAsEmptySurveyCode = useCallback(
    (code: string) => {
      const col = draft.subjectColumn;
      if (!col) return;
      const existingIdx = draft.sentinelRules.findIndex(
        (r) => r.column === col && r.effect === "zero"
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
              label: t("Empty-survey codes"),
              column: col,
              values: [code],
              effect: "zero",
            },
          ],
        });
      }
    },
    [draft.subjectColumn, draft.sentinelRules, patchDraft, t]
  );

  const handleExcludeSubjectCode = useCallback(
    (code: string) => {
      const col = draft.subjectColumn;
      if (!col) return;
      patchDraft({
        exclusionRules: [
          ...draft.exclusionRules,
          {
            // eslint-disable-next-line i18next/no-literal-string
            id: `exclude-${code}-${Date.now()}`,
            label: t("Exclude {{code}}", { code }),
            conditions: [{ column: col, op: "in", values: [code] }],
          },
        ],
      });
    },
    [draft.subjectColumn, draft.exclusionRules, patchDraft, t]
  );

  const handleAddReplicateIdentifier = useCallback(
    (col: string) => {
      if (draft.additionalReplicateIdentifiers.includes(col)) return;
      patchDraft({
        additionalReplicateIdentifiers: [
          ...draft.additionalReplicateIdentifiers,
          col,
        ],
        observationDetailColumns: draft.observationDetailColumns.filter(
          (c) => c !== col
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
    (col: string) => {
      if (draft.observationDetailColumns.includes(col)) return;
      patchDraft({
        observationDetailColumns: [...draft.observationDetailColumns, col],
        additionalReplicateIdentifiers:
          draft.additionalReplicateIdentifiers.filter((c) => c !== col),
      });
    },
    [
      draft.observationDetailColumns,
      draft.additionalReplicateIdentifiers,
      patchDraft,
    ]
  );

  const unitSingular = shortSingularUnitLabel(
    draft.replicateLabel,
    draft.replicateLabelCustom
  );
  const unitPlural = shortPluralUnitLabel(
    draft.replicateLabel,
    draft.replicateLabelCustom
  );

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

  const blockingErrorCount = (lastValidPreview?.warnings ?? []).filter(
    (w) => w.severity === "error"
  ).length;
  const warningCount = (lastValidPreview?.warnings ?? []).filter(
    (w) => w.severity === "warning"
  ).length;

  const tabs: Array<{ id: ConfigTab; label: string; badge?: number }> = [
    {
      id: "preview",
      label: t("Preview"),
      badge: blockingErrorCount + warningCount || undefined,
    },
    { id: "basics", label: t("Basics & Display") },
    { id: "time", label: t("Time") },
    { id: "cleaning", label: t("Data Cleaning") },
    { id: "sampling", label: t("Sampling Units") },
    { id: "species", label: t("Species, Zeros & Codes") },
    { id: "taxonomy", label: t("Taxonomy") },
  ];

  const version = table.derivedProductVersion ?? 0;

  return (
    <Modal
      tipyTop
      scrollable
      panelClassName="!max-w-6xl w-[94vw] h-[88vh] flex flex-col"
      bodyClassName="flex-1 min-h-0 flex flex-col px-6 py-4 overflow-hidden"
      onRequestClose={onClose}
      title={
        <div className="flex flex-wrap items-center gap-2">
          <span>{draft.name || table.name}</span>
          {version === 0 && (
            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-900">
              {t("Needs configuration — hidden from map users")}
            </span>
          )}
          {version === 1 && (
            <span className="rounded-full bg-blue-100 px-2.5 py-0.5 text-xs font-medium text-blue-900">
              {t("Upgrading from v1")}
            </span>
          )}
          {version >= 2 && (
            <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-medium text-emerald-900">
              {t("v2 · rev {{rev}}", {
                rev: table.derivedProductRevision ?? 1,
              })}
            </span>
          )}
        </div>
      }
      footer={[
        {
          label: isCompiling ? t("Dismiss (runs in background)") : t("Close"),
          onClick: onClose,
        },
        {
          label: isCompiling
            ? t("Compiling…")
            : saveError
              ? t("Retry Save")
              : version === 1
                ? t("Save & Upgrade to v2")
                : t("Save & Compile"),
          variant: "primary",
          disabled: isCompiling,
          loading: isCompiling,
          onClick: handleSave,
        },
      ]}
    >
      <div className="flex flex-col flex-1 min-h-0 w-full min-w-0 space-y-3">
        {/* Version 1 upgrade info banner */}
        {version === 1 && !savedSuccess && !dismissedV1Banner && (
          <div className="flex items-center justify-between gap-2 rounded-md border border-blue-200 bg-blue-50 px-3 py-1.5 text-[11px] text-blue-950">
            <span>
              {t(
                "Current v1 settings are loaded below. Refine rules and inspect Preview freely — the live v1 table stays untouched until Save & compilation finishes."
              )}
            </span>
            <button
              type="button"
              onClick={() => setDismissedV1Banner(true)}
              className="shrink-0 text-blue-700 hover:text-blue-900 font-medium"
            >
              {t("Dismiss")}
            </button>
          </div>
        )}

        {/* Recover last failed draft banner */}
        {recoverableDraft && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
            <div>
              <span className="font-semibold mr-1">
                {t("Last save did not complete.")}
              </span>
              <span>
                {lastFailedCompileJob?.errorMessage ||
                  t("You can restore your previous unsaved settings.")}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setDraft(recoverableDraft);
                  setDismissedRestoreBanner(true);
                }}
                className="rounded border border-amber-400 bg-white px-2.5 py-1 text-xs font-medium text-amber-950 hover:bg-amber-100"
              >
                {t("Restore last failed draft")}
              </button>
              <button
                type="button"
                onClick={() => setDismissedRestoreBanner(true)}
                className="text-amber-800 hover:underline"
              >
                {t("Dismiss")}
              </button>
            </div>
          </div>
        )}

        {/* Inline compile progress banner */}
        {isCompiling && (
          <div className="flex items-center justify-between gap-3 rounded-md border border-blue-200 bg-blue-50 px-3 py-2.5 text-xs text-blue-950">
            <div className="flex items-center gap-2.5">
              <Spinner mini />
              <div>
                <div className="font-semibold">
                  {t("Compiling data table…")}
                </div>
                <div className="text-blue-800">
                  {watchedJob?.progressMessage ||
                    t(
                      "Building map artifacts in the background. You may safely close this modal and keep working."
                    )}
                </div>
              </div>
            </div>
            {typeof watchedJob?.progress === "number" && (
              <span className="font-mono font-semibold tabular-nums">
                {Math.round(watchedJob.progress * 100)}%
              </span>
            )}
          </div>
        )}

        {/* Save success banner */}
        {savedSuccess && !isCompiling && (
          <div className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-950">
            <CheckCircleIcon className="h-4 w-4 text-emerald-600 shrink-0" />
            <span>
              {t("Saved & ready. Map layers now use the compiled v2 table.")}
            </span>
          </div>
        )}

        {/* Save error banner (draft preserved) */}
        {saveError && !isCompiling && (
          <div className="flex items-start justify-between gap-2 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-950">
            <div className="flex items-start gap-2">
              <ExclamationCircleIcon className="h-4 w-4 text-red-600 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">{t("Save failed")}</div>
                <div>{saveError}</div>
              </div>
            </div>
            <button
              type="button"
              onClick={handleSave}
              className="inline-flex items-center gap-1 rounded border border-red-300 bg-white px-2 py-1 text-xs font-medium text-red-800 hover:bg-red-100 shrink-0"
            >
              <RefreshIcon className="h-3.5 w-3.5" />
              <span>{t("Retry Save")}</span>
            </button>
          </div>
        )}

        {/* Tab strip */}
        <div className="flex flex-wrap gap-1 border-b border-gray-200 pb-2">
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  active
                    ? "bg-primary-50 text-primary-900 ring-1 ring-primary-300"
                    : "text-gray-600 hover:bg-gray-100 hover:text-gray-900"
                }`}
              >
                <span>{tab.label}</span>
                {tab.badge !== undefined && tab.badge > 0 && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                      blockingErrorCount > 0
                        ? "bg-red-100 text-red-800"
                        : "bg-amber-100 text-amber-900"
                    }`}
                  >
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Tab body */}
        <div
          ref={tabBodyRef}
          className="flex-1 min-h-0 overflow-y-auto pr-1 pb-2"
        >
          {activeTab === "preview" && (
            <DataTablePreviewTab
              summary={lastValidPreview}
              loading={previewQuery.loading}
              error={previewQuery.error?.message ?? null}
              unitSingular={unitSingular}
              unitPlural={unitPlural}
              hasSubjectColumn={Boolean(draft.subjectColumn)}
              preferredResolution={preferredResolution}
              onChangeResolution={setPreferredResolution}
              dimensionColumn={dimensionColumn}
              dimensionColumnOptions={dimensionColumnOptions}
              onChangeDimensionColumn={setDimensionColumn}
              onRefresh={() => {
                setDebouncedConfig(authoringConfig);
                void previewQuery.refetch();
              }}
              onMarkAsEmptySurveyCode={handleMarkAsEmptySurveyCode}
              onExcludeSubjectCode={handleExcludeSubjectCode}
              onAddReplicateIdentifier={handleAddReplicateIdentifier}
              onAddObservationDetailColumn={handleAddObservationDetailColumn}
            />
          )}

          {activeTab === "basics" && (
            <BasicsDisplaySection
              draft={draft}
              onChange={patchDraft}
              joinColumn={table.joinColumn}
              columnStats={columnStats}
              originalCsvHref={originalCsvHref}
              sourceCsvFilename={table.sourceCsvFilename}
            />
          )}

          {activeTab === "time" && (
            <TimeSection
              draft={draft}
              onChange={patchDraft}
              columnStats={columnStats}
            />
          )}

          {activeTab === "cleaning" && (
            <DataCleaningSection
              draft={draft}
              onChange={patchDraft}
              columnStats={columnStats}
              preview={lastValidPreview}
            />
          )}

          {activeTab === "sampling" && (
            <SamplingUnitsSection
              draft={draft}
              onChange={patchDraft}
              joinColumn={table.joinColumn}
              columnStats={columnStats}
            />
          )}

          {activeTab === "species" && (
            <SpeciesZerosSentinelsSection
              draft={draft}
              onChange={patchDraft}
              joinColumn={table.joinColumn}
              columnStats={columnStats}
              preview={lastValidPreview}
            />
          )}

          {activeTab === "taxonomy" && (
            <TaxonomySection
              tableId={table.id}
              tableOfContentsItemId={tableOfContentsItemId}
              taxonSourceRemote={table.taxonSourceRemote}
              draft={draft}
              onChange={patchDraft}
              onTaxonUpdated={() => {
                void previewQuery.refetch();
              }}
            />
          )}
        </div>
      </div>
    </Modal>
  );
}
