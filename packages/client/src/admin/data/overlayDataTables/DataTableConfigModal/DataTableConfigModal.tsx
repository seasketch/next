import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AuthoringCoverageSummary,
  isAuthoringCoverageSummary,
  TimelineResolution,
} from "@seasketch/data-tables";
import { DataTablesColumnStats } from "@seasketch/geostats-types";
import { ArrowRightIcon } from "@radix-ui/react-icons";
import {
  JobDetailsFragment,
  OverlayDataTableDetailsFragment,
  ProjectBackgroundJobState,
  usePreviewOverlayDataTableCoverageQuery,
  useSaveOverlayDataTableV2ConfigMutation,
} from "../../../../generated/graphql";
import Badge from "../../../../components/Badge";
import Modal from "../../../../components/Modal";
import Spinner from "../../../../components/Spinner";
import { withHostedDownloadAuth } from "../../../../dataLayers/tilesAuth";
import { isInternalWhenColumn } from "../../../../dataLayers/dataTableQueryApi";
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
  "dates",
  "sampling",
  "species",
  "cleaning",
  "filters",
  "preview",
];

/** Pause after the last change before recomputing the preview. */
const PREVIEW_DEBOUNCE_MS = 700;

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

  const trackJob = useTrackOverlayDataTableJob();
  const [saveV2Config, { loading: submittingSave }] =
    useSaveOverlayDataTableV2ConfigMutation();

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
  // ---------------------------------------------------------------------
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
    const timer = window.setTimeout(() => {
      setRequested({ key: previewKey, config: latestPreviewConfig.current });
    }, PREVIEW_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [previewKey]);

  const previewQuery = usePreviewOverlayDataTableCoverageQuery({
    variables: {
      tableId: table.id,
      config: requested.config,
      preferredResolution: preferredResolution ?? null,
      maxTimelineColumns: 120,
      siteMatrixDimensionColumn: dimensionColumn ?? null,
    },
    fetchPolicy: "network-only",
    notifyOnNetworkStatusChange: true,
  });

  // Keep showing the last result while a newer one is computed.
  const [preview, setPreview] = useState<AuthoringCoverageSummary | null>(
    null
  );
  useEffect(() => {
    const raw = previewQuery.data?.previewOverlayDataTableCoverage;
    if (isAuthoringCoverageSummary(raw)) {
      setPreview(raw);
    }
  }, [previewQuery.data]);

  const previewPending = previewQuery.loading || requested.key !== previewKey;
  const previewErrorMessage = previewQuery.error?.message ?? null;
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
  // Saving starts a background job that rebuilds the table.
  // ---------------------------------------------------------------------
  const watchedJob = activeJob ?? null;
  const isRebuilding =
    submittingSave ||
    watchedJob?.state === ProjectBackgroundJobState.Queued ||
    watchedJob?.state === ProjectBackgroundJobState.Running;

  const sawRebuildRef = useRef(false);
  useEffect(() => {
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
      onSaved?.();
    }
  }, [watchedJob, submittedJobId, onSaved, t]);

  const handleSave = async () => {
    setSaveError(null);
    setSavedSuccess(false);
    if (!draft.name.trim()) {
      setSaveError(t("Give the table a name before saving."));
      setActiveTab("basics");
      return;
    }
    if (draft.visualizationColumns.length === 0) {
      setSaveError(t("Select at least one measurement before saving."));
      setActiveTab("basics");
      return;
    }
    const unfinished = unfinishedRules(draft);
    if (unfinished.exclusionRuleIds.length > 0) {
      setSaveError(
        t(
          "A rule under “Rows to leave out” is not finished. Complete or remove it before saving."
        )
      );
      setActiveTab("cleaning");
      return;
    }
    if (unfinished.sentinelRuleIds.length > 0) {
      setSaveError(
        t(
          "A rule under “Codes that are not species” has no codes. Add a code or remove the rule before saving."
        )
      );
      setActiveTab("species");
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
    dates: t("Survey dates"),
    sampling: t("Sampling units"),
    species: t("Species and zeros"),
    cleaning: t("Data cleaning"),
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

  const nextTab = TAB_ORDER[TAB_ORDER.indexOf(activeTab) + 1];
  const version = table.derivedProductVersion ?? 0;
  const hasDates = Boolean(draft.temporal);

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
      footer={[
        {
          label: isRebuilding ? t("Close (keeps running)") : t("Close"),
          onClick: onClose,
        },
        {
          label: isRebuilding
            ? t("Rebuilding table…")
            : saveError
              ? t("Try saving again")
              : version === 1
                ? t("Save and upgrade")
                : t("Save"),
          variant: "primary",
          disabled: isRebuilding,
          loading: isRebuilding,
          onClick: handleSave,
        },
      ]}
    >
      {(recoverableDraft ||
        isRebuilding ||
        saveError ||
        savedSuccess ||
        (version === 1 && !dismissedUpgradeBanner) ||
        version === 0) && (
        <div className="shrink-0 space-y-3 px-6 pt-4">
          {version === 0 && !savedSuccess && !isRebuilding && (
            <Callout level="info">
              {t(
                "Map users cannot see this table until it is saved. Work through the tabs, check the Preview, then save."
              )}
            </Callout>
          )}

          {version === 1 &&
            !savedSuccess &&
            !isRebuilding &&
            !dismissedUpgradeBanner && (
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

          {isRebuilding && (
            <Callout
              level="info"
              icon={<Spinner mini />}
              title={
                typeof watchedJob?.progress === "number"
                  ? t("Rebuilding the table… {{percent}}%", {
                      percent: Math.round(watchedJob.progress * 100),
                    })
                  : t("Rebuilding the table…")
              }
            >
              {watchedJob?.progressMessage ||
                t(
                  "This runs in the background. You can close this window and keep working; map users see the new version when it finishes."
                )}
            </Callout>
          )}

          {savedSuccess && !isRebuilding && (
            <Callout level="success">
              {t("Saved. Map users now see the table with these settings.")}
            </Callout>
          )}

          {saveError && !isRebuilding && (
            <Callout
              level="error"
              title={t("The table was not saved")}
              action={
                <button
                  type="button"
                  onClick={handleSave}
                  className={secondaryButtonClassName}
                >
                  {t("Try saving again")}
                </button>
              }
            >
              {saveError}
            </Callout>
          )}
        </div>
      )}

      <div
        ref={tabBodyRef}
        role="tabpanel"
        className="min-h-0 flex-1 overflow-y-auto px-6 py-6"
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

        {activeTab === "dates" && (
          <SurveyDatesSection
            form={temporalForm}
            onFormChange={handleTemporalFormChange}
            columnStats={columnStats}
            preview={preview}
            previewStatus={previewStatus}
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
            previewStatus={previewStatus}
            tableId={table.id}
            tableOfContentsItemId={tableOfContentsItemId}
            taxonSourceRemote={table.taxonSourceRemote}
            onTaxonUpdated={() => {
              void previewQuery.refetch();
            }}
          />
        )}

        {activeTab === "cleaning" && (
          <DataCleaningSection
            draft={draft}
            onChange={patchDraft}
            columnStats={columnStats}
            preview={preview}
            previewStatus={previewStatus}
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
              void previewQuery.refetch();
            }}
            onGoToTab={setActiveTab}
            onMarkAsNothingSeenCode={handleMarkAsNothingSeenCode}
            onLeaveOutSpecies={handleLeaveOutSpecies}
          />
        )}

        {nextTab && (
          <div className="mt-8 flex justify-end border-t border-gray-200 pt-4">
            <button
              type="button"
              onClick={() => setActiveTab(nextTab)}
              className={secondaryButtonClassName}
            >
              <span>
                {t("Continue to {{tab}}", { tab: tabLabels[nextTab] })}
              </span>
              <ArrowRightIcon className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
