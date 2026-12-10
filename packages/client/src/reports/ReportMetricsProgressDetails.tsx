import { Trans, useTranslation } from "react-i18next";
import { useCallback, useContext, useEffect, useMemo, useState } from "react";
import * as React from "react";
import {
  CompatibleSpatialMetricDetailsFragment,
  DataSourceTypes,
  DraftReportDependenciesDocument,
  Geography,
  ReportDependenciesDocument,
  ReportOverlaySourcesDocument,
  SpatialMetricState,
  useRecalculateSpatialMetricsMutation,
  useProjectReportingLayersQuery,
  useReportMetricProgressFieldsLazyQuery,
} from "../generated/graphql";
import { subjectIsFragment } from "overlay-engine";
import { listUnresolvedMetricDependencies } from "./utils/widgetMetricDependencies";
import ReportTaskLineItem from "./components/ReportTaskLineItem";
import CircularProgressIndicator from "./components/CircularProgressIndicator";
import * as Tooltip from "@radix-ui/react-tooltip";
import {
  ChevronDownIcon,
  ClockIcon,
  ExternalLinkIcon,
  LockClosedIcon,
  QuestionMarkCircledIcon,
} from "@radix-ui/react-icons";
import {
  CheckCircleIcon,
  PauseIcon,
  XCircleIcon,
} from "@heroicons/react/solid";
import { ReportCardConfiguration } from "./cards/cards";
import { DraftReportContext } from "./DraftReportContext";
import { useCardDependenciesContext } from "./context/CardDependenciesContext";
import { useBaseReportContext } from "./context/BaseReportContext";
import { useSubjectReportContext } from "./context/SubjectReportContext";
import { useGlobalErrorHandler } from "../components/GlobalErrorHandler";
import { evictSubjectReportCachesForSketchId } from "./utils/evictReportDependenciesCache";
import { useAuth0 } from "@auth0/auth0-react";
import getSlug from "../getSlug";
import ProfilePhoto from "../admin/users/ProfilePhoto";
import type {
  AuthorProfileFragment,
  CompatibleSpatialMetricProgressFieldsFragment,
} from "../generated/graphql";
import { layerAdminUrl } from "../admin/data/layerAdminDeepLink";
import FolderIcon from "../components/FolderIcon";

const METRIC_GROUP_COLLAPSE_THRESHOLD = 5;

type SpatialMetricStateSummary = {
  complete: number;
  error: number;
  queued: number;
  processing: number;
  dependencyNotReady: number;
  /** 0–100 when any processing metric reports progress; null if none */
  avgProcessingProgressPercent: number | null;
};

type GroupTriage =
  | { kind: "all_complete" }
  | { kind: "progress_with_errors"; progressFraction: number | null }
  | { kind: "error_only" }
  | { kind: "progress_only"; progressFraction: number | null }
  | { kind: "waiting_dependencies" }
  | { kind: "queued" }
  | { kind: "unknown" };

function triageMetricGroup(
  summary: SpatialMetricStateSummary,
  totalCount: number
): GroupTriage {
  if (totalCount === 0) {
    return { kind: "unknown" };
  }
  if (summary.complete === totalCount) {
    return { kind: "all_complete" };
  }
  const hasProcessing = summary.processing > 0;
  const hasError = summary.error > 0;
  const pf =
    summary.avgProcessingProgressPercent != null
      ? summary.avgProcessingProgressPercent / 100
      : null;

  if (hasProcessing && hasError) {
    return { kind: "progress_with_errors", progressFraction: pf };
  }
  if (hasError && !hasProcessing) {
    return { kind: "error_only" };
  }
  if (hasProcessing && !hasError) {
    return { kind: "progress_only", progressFraction: pf };
  }
  if (summary.dependencyNotReady > 0) {
    return { kind: "waiting_dependencies" };
  }
  if (summary.queued > 0) {
    return { kind: "queued" };
  }
  return { kind: "unknown" };
}

function summarizeSpatialMetricStates(
  metrics: CompatibleSpatialMetricDetailsFragment[]
): SpatialMetricStateSummary {
  let complete = 0;
  let error = 0;
  let queued = 0;
  let processing = 0;
  let dependencyNotReady = 0;
  let progressSum = 0;
  let progressCount = 0;
  for (const m of metrics) {
    switch (m.state) {
      case SpatialMetricState.Complete:
        complete++;
        break;
      case SpatialMetricState.Error:
        error++;
        break;
      case SpatialMetricState.Queued:
        queued++;
        break;
      case SpatialMetricState.Processing:
        processing++;
        if (m.progress != null && typeof m.progress === "number") {
          progressSum += m.progress;
          progressCount++;
        }
        break;
      case SpatialMetricState.DependencyNotReady:
        dependencyNotReady++;
        break;
      default:
        break;
    }
  }
  return {
    complete,
    error,
    queued,
    processing,
    dependencyNotReady,
    avgProcessingProgressPercent:
      progressCount > 0 ? progressSum / progressCount : null,
  };
}

function GroupTriageSummary({
  summary,
  totalCount,
}: {
  summary: SpatialMetricStateSummary;
  totalCount: number;
}) {
  const { t } = useTranslation("sketching");

  const triage = useMemo(
    () => triageMetricGroup(summary, totalCount),
    [summary, totalCount]
  );

  const tooltipLines = useMemo(() => {
    const parts: string[] = [];
    if (summary.complete > 0) {
      parts.push(
        t("summaryMetricsComplete", {
          count: summary.complete,
          defaultValue: "{{count}} complete",
        })
      );
    }
    if (summary.processing > 0) {
      parts.push(
        t("summaryMetricsProcessing", {
          count: summary.processing,
          defaultValue: "{{count}} processing",
        })
      );
    }
    if (summary.queued > 0) {
      parts.push(
        t("summaryMetricsQueued", {
          count: summary.queued,
          defaultValue: "{{count}} queued",
        })
      );
    }
    if (summary.error > 0) {
      parts.push(
        t("summaryMetricsFailed", {
          count: summary.error,
          defaultValue: "{{count}} failed",
        })
      );
    }
    if (summary.dependencyNotReady > 0) {
      parts.push(
        t("summaryMetricsWaitingOnDependencies", {
          count: summary.dependencyNotReady,
          defaultValue: "{{count}} waiting on dependencies",
        })
      );
    }
    return parts.length > 0 ? parts.join(" · ") : null;
  }, [summary, t]);

  const statusPhrase = useMemo(() => {
    switch (triage.kind) {
      case "all_complete":
        return t("metricGroupStatusAllComplete", {
          defaultValue: "All metrics complete",
        });
      case "progress_with_errors":
        return t("metricGroupStatusProgressWithErrors", {
          defaultValue: "Processing with some failures",
        });
      case "error_only":
        return t("metricGroupStatusHasErrors", {
          defaultValue: "One or more metrics failed",
        });
      case "progress_only":
        return t("metricGroupStatusInProgress", {
          defaultValue: "Metrics in progress",
        });
      case "waiting_dependencies":
        return t("metricGroupStatusWaitingDependencies", {
          defaultValue: "Waiting on dependencies",
        });
      case "queued":
        return t("metricGroupStatusQueued", {
          defaultValue: "Queued",
        });
      default:
        return t("metricGroupStatusMixed", {
          defaultValue: "Mixed states",
        });
    }
  }, [triage.kind, t]);

  const ariaLabel = `${t("metricCountLabel", {
    count: totalCount,
    defaultValue: "{{count}} metrics",
  })}. ${statusPhrase}`;

  const indicator = (() => {
    switch (triage.kind) {
      case "all_complete":
        return (
          <CheckCircleIcon
            className="h-5 w-5 flex-shrink-0 text-green-700"
            aria-hidden
          />
        );
      case "error_only":
        return (
          <XCircleIcon
            className="h-5 w-5 flex-shrink-0 text-red-700"
            aria-hidden
          />
        );
      case "progress_only":
        return (
          <CircularProgressIndicator
            progress={triage.progressFraction}
            size={20}
            strokeWidth={2.5}
            trackColor="rgba(15, 23, 42, 0.08)"
            progressColor="rgba(37, 99, 235, 0.55)"
            pulseColor="rgba(37, 99, 235, 0.18)"
            className="h-5 w-5 flex-shrink-0"
          />
        );
      case "progress_with_errors":
        return (
          <CircularProgressIndicator
            progress={triage.progressFraction}
            size={20}
            strokeWidth={2.5}
            trackColor="rgba(254, 202, 202, 0.85)"
            progressColor="rgba(185, 28, 28, 0.9)"
            pulseColor="rgba(220, 38, 38, 0.35)"
            className="h-5 w-5 flex-shrink-0"
          />
        );
      case "waiting_dependencies":
        return (
          <ClockIcon
            className="h-5 w-5 flex-shrink-0 text-green-700"
            aria-hidden
          />
        );
      case "queued":
        return (
          <PauseIcon
            className="h-5 w-5 flex-shrink-0 text-slate-400"
            aria-hidden
          />
        );
      default:
        return (
          <span
            className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full bg-slate-200 text-[10px] font-semibold text-slate-600"
            aria-hidden
          >
            ?
          </span>
        );
    }
  })();

  return (
    <Tooltip.Root delayDuration={200}>
      <Tooltip.Trigger asChild>
        <span
          className="inline-flex items-center gap-2 text-gray-600"
          aria-label={ariaLabel}
        >
          <span className="text-xs font-medium text-slate-600 tabular-nums whitespace-nowrap">
            {t("metricCountLabel", {
              count: totalCount,
              defaultValue: "{{count}} metrics",
            })}
          </span>
          <span className="inline-flex items-center">{indicator}</span>
        </span>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          className="bg-gray-900 text-white text-xs rounded px-2 py-1.5 z-50 max-w-sm"
          sideOffset={4}
          side="top"
        >
          <div className="font-medium">{statusPhrase}</div>
          {tooltipLines && (
            <div className="mt-1 text-gray-300">{tooltipLines}</div>
          )}
          <Tooltip.Arrow className="fill-gray-900" />
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

function CollapsibleMetricTaskGroup({
  group,
  renderItems,
}: {
  group: {
    key: string;
    overlayName: string;
    operationLabel: string;
    isRestricted?: boolean;
    metrics: CompatibleSpatialMetricDetailsFragment[];
  };
  renderItems: () => React.ReactNode;
}) {
  const { t } = useTranslation("sketching");
  const listId = useMemo(() => {
    // eslint-disable-next-line i18next/no-literal-string -- DOM id prefix
    const prefix = "metric-task-list-";
    return `${prefix}${encodeURIComponent(group.key).replace(/%/g, "")}`;
  }, [group.key]);
  const needsCollapse = group.metrics.length > METRIC_GROUP_COLLAPSE_THRESHOLD;
  const [expanded, setExpanded] = useState(() => !needsCollapse);

  useEffect(() => {
    if (!needsCollapse) {
      setExpanded(true);
    }
  }, [needsCollapse]);

  const summary = useMemo(
    () => summarizeSpatialMetricStates(group.metrics),
    [group.metrics]
  );

  const headerBadges = (
    <div className="min-w-0 inline-flex flex-wrap items-center gap-1.5">
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-xs font-medium">
        {group.isRestricted && (
          <LockClosedIcon
            className="h-3 w-3 flex-shrink-0 text-slate-500"
            aria-hidden
          />
        )}
        {group.overlayName}
      </span>
      <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-blue-50 text-blue-500 text-xs font-medium">
        {group.operationLabel}
      </span>
    </div>
  );

  const collapseLabel = expanded
    ? t("Collapse metric list")
    : t("Expand metric list");

  const isCollapsedLargeGroup = needsCollapse && !expanded;

  return (
    <div
      className={`rounded-md border border-gray-100 bg-gray-50/50 ${
        isCollapsedLargeGroup ? "px-2 py-1" : "p-2 py-1"
      }`}
    >
      {needsCollapse ? (
        <button
          type="button"
          className={`flex w-full items-center rounded-md border border-transparent px-0.5 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:ring-offset-1 ${
            isCollapsedLargeGroup ? "gap-1.5 py-0.5" : "gap-1.5 py-0.5"
          }`}
          aria-expanded={expanded}
          aria-controls={listId}
          aria-label={collapseLabel}
          onClick={() => setExpanded((e) => !e)}
        >
          <ChevronDownIcon
            className={`h-4 w-4 flex-shrink-0 text-slate-500 transition-transform ${
              expanded ? "rotate-180" : ""
            }`}
            aria-hidden
          />
          <div className="min-w-0 flex-1">{headerBadges}</div>
          <span
            className="inline-flex flex-shrink-0 items-center"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <GroupTriageSummary
              summary={summary}
              totalCount={group.metrics.length}
            />
          </span>
        </button>
      ) : (
        <div className="mb-1 flex items-center justify-between gap-2">
          {headerBadges}
        </div>
      )}
      {(!needsCollapse || expanded) && (
        <ul className="mt-1 space-y-1 pl-2 pr-1" id={listId}>
          {renderItems()}
        </ul>
      )}
    </div>
  );
}

export default function ReportMetricsProgressDetails({
  config,
  isAdmin,
}: {
  config: ReportCardConfiguration<any>;
  isAdmin?: boolean;
}) {
  const { t } = useTranslation("sketching");
  const { isAuthenticated, getAccessTokenSilently } = useAuth0();
  const context = useCardDependenciesContext();
  const draftReportContext = useContext(DraftReportContext);
  const baseReportContext = useBaseReportContext();
  const subjectReportContext = useSubjectReportContext();
  const onError = useGlobalErrorHandler();

  const sketchNameById = useMemo(() => {
    const m = new Map<number, string>();
    const data = subjectReportContext.data;
    if (!data) return m;
    if (data.sketch?.id != null && data.sketch.name) {
      m.set(data.sketch.id, data.sketch.name);
    }
    for (const ch of data.childSketches ?? []) {
      m.set(ch.id, ch.name);
    }
    for (const sb of data.siblingSketches ?? []) {
      if (!m.has(sb.id)) {
        m.set(sb.id, sb.name);
      }
    }
    return m;
  }, [subjectReportContext.data]);

  const [fetchProgressFields, { data: progressFieldsData }] =
    useReportMetricProgressFieldsLazyQuery();

  const [progressFieldsByMetricId, setProgressFieldsByMetricId] = useState<
    Map<
      string,
      {
        updatedAt?: CompatibleSpatialMetricDetailsFragment["updatedAt"];
        sourceProcessingJobDependency?: CompatibleSpatialMetricDetailsFragment["sourceProcessingJobDependency"];
      }
    >
  >(new Map());

  useEffect(() => {
    const sketchId = subjectReportContext.data?.sketch?.id;
    const reportId = baseReportContext.report.id;
    if (sketchId == null || !reportId) return;
    void fetchProgressFields({
      variables: { reportId, sketchId },
    });
  }, [
    fetchProgressFields,
    subjectReportContext.data?.sketch?.id,
    baseReportContext.report.id,
  ]);

  useEffect(() => {
    const rows = progressFieldsData?.report?.dependencies?.metrics;
    if (!rows?.length) return;
    const next = new Map(
      rows.map((m: CompatibleSpatialMetricProgressFieldsFragment) => [
        String(m.id),
        {
          updatedAt: m.updatedAt ?? undefined,
          sourceProcessingJobDependency:
            m.sourceProcessingJobDependency ?? undefined,
        },
      ])
    );
    setProgressFieldsByMetricId((prev) => {
      if (prev.size !== next.size) {
        return next;
      }
      for (const [id, v] of next) {
        const p = prev.get(id);
        if (
          !p ||
          p.updatedAt !== v.updatedAt ||
          p.sourceProcessingJobDependency !== v.sourceProcessingJobDependency
        ) {
          return next;
        }
      }
      return prev;
    });
  }, [progressFieldsData?.report?.dependencies?.metrics]);

  const [recalculate, recalculateState] = useRecalculateSpatialMetricsMutation({
    onError,
    update(cache) {
      const sketchId = subjectReportContext.data?.sketch?.id;
      if (sketchId != null) {
        evictSubjectReportCachesForSketchId(cache, sketchId, {
          reportId: baseReportContext.report.id,
        });
      }
    },
  });
  const allMetrics = useMemo(() => {
    const seenIds = new Set<number>();
    const all = [] as CompatibleSpatialMetricDetailsFragment[];
    for (const metric of [
      ...draftReportContext.draftMetrics,
      ...context.metrics,
    ]) {
      if (metric.id && seenIds.has(metric.id)) continue;
      if (metric.id) seenIds.add(metric.id);
      const extra = metric.id
        ? progressFieldsByMetricId.get(String(metric.id))
        : undefined;
      all.push(
        extra
          ? ({
              ...metric,
              ...extra,
            } as CompatibleSpatialMetricDetailsFragment)
          : metric
      );
    }
    return all;
  }, [
    draftReportContext.draftMetrics,
    context.metrics,
    progressFieldsByMetricId,
  ]);

  const fragmentMetricsWillNeverExist =
    !subjectReportContext.loading &&
    subjectReportContext.data?.isCollection === true &&
    (subjectReportContext.data.relatedFragments?.length ?? 0) === 0;

  const unresolvedDependencies = useMemo(() => {
    if (
      context.loading ||
      context.dependenciesAwaitingRefresh ||
      subjectReportContext.loading
    ) {
      return [];
    }
    const overlaySourceUrls: { [stableId: string]: string } = {};
    for (const source of [
      ...context.sources,
      ...draftReportContext.draftOverlaySources,
    ]) {
      if (source.stableId && source.sourceUrl) {
        overlaySourceUrls[source.stableId] = source.sourceUrl;
      }
    }
    return listUnresolvedMetricDependencies({
      body: config?.body,
      metricDependencyHashes: allMetrics.map((metric) => metric.dependencyHash),
      overlaySourceUrls,
      resolutionFailuresByHash: context.dependencyResolutionFailuresByHash,
      skipFragmentSubjects: fragmentMetricsWillNeverExist,
    });
  }, [
    allMetrics,
    config?.body,
    context.dependenciesAwaitingRefresh,
    context.dependencyResolutionFailuresByHash,
    context.loading,
    context.sources,
    draftReportContext.draftOverlaySources,
    fragmentMetricsWillNeverExist,
    subjectReportContext.loading,
  ]);

  const handleReprocessSource = useCallback(
    async (jobKey: string, repairInvalid: boolean) => {
      const metricIds = allMetrics
        .filter((m) => m.sourceProcessingJobDependency === jobKey)
        .map((m) => m.id);
      if (metricIds.length === 0) return;
      await recalculate({
        variables: {
          metricIds,
          preprocessSources: true,
          repairInvalid,
        },
        refetchQueries: [
          ReportDependenciesDocument,
          ReportOverlaySourcesDocument,
          DraftReportDependenciesDocument,
        ],
        awaitRefetchQueries: true,
      });
    },
    [allMetrics, recalculate]
  );

  const state = useMemo(() => {
    const failedMetrics = [] as number[];
    const metrics = allMetrics; // already deduped above
    const overlaySourcesRaw = [
      ...draftReportContext.draftOverlaySources,
      ...context.sources,
    ];
    const overlaySources = overlaySourcesRaw.filter((s, i, arr) =>
      s.stableId ? arr.findIndex((x) => x.stableId === s.stableId) === i : true
    );

    return {
      geographyMetrics: metrics.filter((m) => !subjectIsFragment(m.subject)),
      fragmentMetrics: metrics.filter((m) => subjectIsFragment(m.subject)),
      relatedOverlaySources: Array.from(overlaySources),
      failedMetrics,
    };
  }, [allMetrics, draftReportContext.draftOverlaySources, context.sources]);

  const hasRestrictedSources = useMemo(
    () =>
      !isAdmin &&
      state.relatedOverlaySources.some((layer) =>
        Boolean(layer.accessRestricted)
      ),
    [isAdmin, state.relatedOverlaySources]
  );

  const groupedGeographyMetrics = useMemo(
    () =>
      groupMetricsBySourceAndOperation(
        state.geographyMetrics,
        state.relatedOverlaySources,
        t,
        { isAdmin }
      ),
    [state.geographyMetrics, state.relatedOverlaySources, t, isAdmin]
  );

  const groupedFragmentMetrics = useMemo(
    () =>
      groupMetricsBySourceAndOperation(
        state.fragmentMetrics,
        state.relatedOverlaySources,
        t,
        { isAdmin }
      ),
    [state.fragmentMetrics, state.relatedOverlaySources, t, isAdmin]
  );

  const uniqueFragmentHashes = useMemo(
    () =>
      new Set(
        state.fragmentMetrics.map((m) => (m.subject as { hash: string }).hash)
      ).size,
    [state.fragmentMetrics]
  );

  const geographyDurationSummary = useMemo(() => {
    const settled =
      state.geographyMetrics.length > 0 &&
      state.geographyMetrics.every(
        (m) =>
          m.state === SpatialMetricState.Complete ||
          m.state === SpatialMetricState.Error
      );
    if (!settled) return null;
    const total = state.geographyMetrics.reduce(
      (sum, m) => sum + (m.durationSeconds ?? 0),
      0
    );
    return total > 0 ? { totalSeconds: total } : null;
  }, [state.geographyMetrics]);

  const fragmentDurationSummary = useMemo(() => {
    const settled =
      state.fragmentMetrics.length > 0 &&
      state.fragmentMetrics.every(
        (m) =>
          m.state === SpatialMetricState.Complete ||
          m.state === SpatialMetricState.Error
      );
    if (!settled) return null;
    const total = state.fragmentMetrics.reduce(
      (sum, m) => sum + (m.durationSeconds ?? 0),
      0
    );
    return total > 0 ? { totalSeconds: total } : null;
  }, [state.fragmentMetrics]);

  const { data: reportingLayersData } = useProjectReportingLayersQuery({
    variables: { slug: getSlug() },
  });

  const overlayAttributionByTocId = useMemo(() => {
    const items =
      reportingLayersData?.projectBySlug?.draftTableOfContentsItems ?? [];
    const map = new Map<
      number,
      {
        profile: AuthorProfileFragment | null;
        createdAt: string | null;
        sourceTypeLabel: string;
        geometryTypeLabel: string | null;
        version: number | null;
        attribution: string | null;
        folderTitle: string | null;
        isHostedUpload: boolean;
      }
    >();
    for (const item of items) {
      const ds = item.dataLayer?.dataSource;
      if (!ds || !item.id) continue;
      map.set(item.id, {
        profile: ds.authorProfile ?? null,
        createdAt: ds.createdAt ?? null,
        sourceTypeLabel: sourceTypeLabel(ds.type, t),
        geometryTypeLabel: geometryTypeLabel(
          {
            vectorGeometryType: ds.vectorGeometryType,
            isSingleBandRaster: ds.isSingleBandRaster,
          },
          t
        ),
        version: item.dataLayer?.version ?? null,
        attribution: ds.attribution ?? null,
        folderTitle: item.containedBy?.[0]?.title ?? null,
        isHostedUpload: isHostedUploadSource(ds.type),
      });
    }
    return map;
  }, [reportingLayersData?.projectBySlug?.draftTableOfContentsItems, t]);

  return (
    <Tooltip.Provider>
      <div className="space-y-2 bg-white">
        {hasRestrictedSources && (
          <div className="flex items-start gap-2.5 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
            <LockClosedIcon
              className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-slate-500"
              aria-hidden
            />
            <span>
              {t(
                "Some data layers used in this card have restricted access. Source URLs and detailed calculation values are hidden."
              )}
            </span>
          </div>
        )}
        {unresolvedDependencies.length > 0 && (
          <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
            <div className="font-semibold">
              {t("Calculations missing from this list")}
            </div>
            <p className="mt-1 text-amber-900">
              {t(
                "Every metric below can be finished while a widget is still waiting. These were requested by the card and have no calculation row."
              )}
            </p>
            <ul className="mt-2 space-y-1">
              {unresolvedDependencies.map((dependency) => (
                <li key={dependency.dependencyHash}>
                  <span className="font-medium">
                    {[
                      dependency.type,
                      dependency.subjectType,
                      dependency.stableId,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  {dependency.message ? (
                    <span className="block text-amber-900">
                      {dependency.message}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        )}
        {state.relatedOverlaySources.length > 0 && (
          <div>
            <h3 className="text-sm font-medium">
              {t("Optimized Overlay Layers")}
            </h3>
            <p className="text-sm text-gray-500">
              <Trans ns="sketching">
                SeaSketch creates optimized layers for fast processing. These
                only need to be generated once, or whenever a source layer is
                updated.
              </Trans>
            </p>
            <ul className="space-y-2 py-2">
              {state.relatedOverlaySources.map((layer) => {
                const jobState = layer.sourceProcessingJob?.state;
                const jobIsRunning =
                  jobState === SpatialMetricState.Queued ||
                  jobState === SpatialMetricState.Processing;
                // Do not treat stale `output` as complete while a job is queued/processing
                // (reprocessing keeps previous output until the new run finishes).
                const isComplete =
                  !jobIsRunning &&
                  (jobState === SpatialMetricState.Complete ||
                    Boolean(layer.output));
                const tocId = layer.tableOfContentsItemId;
                const isRestrictedLayer =
                  !isAdmin && Boolean(layer.accessRestricted);
                const attribution =
                  !isRestrictedLayer && tocId != null
                    ? overlayAttributionByTocId.get(tocId)
                    : undefined;
                const layerTitle =
                  layer.tableOfContentsItem?.title || t("Untitled");
                return (
                  <li
                    key={"rtli-layer-" + tocId}
                    className="rounded-md border border-gray-100 bg-gray-50/50 px-2 py-1.5 flex items-center gap-2 min-w-0"
                  >
                    <span className="flex-1 flex items-center space-x-2 min-w-0">
                      {attribution?.profile && (
                        <span className="flex-shrink-0 w-5 h-5 rounded-full overflow-hidden">
                          <ProfilePhoto
                            fullname={
                              attribution.profile.fullname ?? undefined
                            }
                            email={attribution.profile.email ?? undefined}
                            canonicalEmail={attribution.profile.email ?? ""}
                            picture={attribution.profile.picture ?? undefined}
                          />
                        </span>
                      )}
                      <span className="text-sm font-medium min-w-0 truncate">
                        {layerTitle}
                      </span>
                      {isRestrictedLayer ? (
                        <Tooltip.Root delayDuration={200}>
                          <Tooltip.Trigger asChild>
                            <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 flex-shrink-0 cursor-help">
                              <LockClosedIcon
                                className="h-3 w-3 text-slate-500 flex-shrink-0"
                                aria-hidden
                              />
                              {t("Restricted")}
                            </span>
                          </Tooltip.Trigger>
                          <Tooltip.Portal>
                            <Tooltip.Content
                              className="z-[80] max-w-xs rounded-lg bg-gray-900 px-3 py-2 text-xs text-gray-200 shadow-lg"
                              sideOffset={6}
                              side="top"
                            >
                              {t(
                                "Access to this layer is restricted. Source URLs and detailed layer metadata are hidden."
                              )}
                              <Tooltip.Arrow className="fill-gray-900" />
                            </Tooltip.Content>
                          </Tooltip.Portal>
                        </Tooltip.Root>
                      ) : (
                        <OverlaySourceInfoTooltip
                          title={layerTitle}
                          sourceTypeLabel={
                            attribution?.sourceTypeLabel ??
                            (layer.rasterBandCount != null
                              ? t("Raster")
                              : layer.vectorGeometryType
                              ? t("Vector")
                              : undefined)
                          }
                          geometryTypeLabel={
                            attribution?.geometryTypeLabel ??
                            geometryTypeLabel(
                              {
                                vectorGeometryType: layer.vectorGeometryType,
                                rasterBandCount: layer.rasterBandCount,
                              },
                              t
                            )
                          }
                          version={attribution?.version}
                          createdAt={attribution?.createdAt}
                          isHostedUpload={attribution?.isHostedUpload ?? true}
                          profile={attribution?.profile}
                          attribution={attribution?.attribution}
                          folderTitle={attribution?.folderTitle}
                          epsg={layer.output?.epsg}
                          adminHref={
                            isAdmin && tocId != null
                              ? layerAdminUrl(getSlug(), tocId)
                              : undefined
                          }
                        />
                      )}
                    </span>
                    <span className="flex-shrink-0 ml-auto flex items-center">
                      <ReportTaskLineItem
                        onlyStatus
                        title=""
                        restricted={isRestrictedLayer}
                        state={
                          isComplete
                            ? SpatialMetricState.Complete
                            : layer.sourceProcessingJob?.state ||
                              SpatialMetricState.Queued
                        }
                        progress={
                          isComplete
                            ? 100
                            : layer.sourceProcessingJob?.progressPercentage
                        }
                        startedAt={layer.sourceProcessingJob?.startedAt}
                        progressPercent={
                          isComplete
                            ? 100
                            : layer.sourceProcessingJob?.progressPercentage
                        }
                        completedAt={
                          jobIsRunning ? undefined : layer.output?.createdAt
                        }
                        durationSeconds={
                          jobIsRunning
                            ? undefined
                            : layer.sourceProcessingJob?.durationSeconds
                        }
                        errorMessage={
                          isRestrictedLayer
                            ? undefined
                            : layer.sourceProcessingJob?.errorMessage
                        }
                        outputSize={
                          isRestrictedLayer || jobIsRunning
                            ? undefined
                            : layer.output?.size
                        }
                        outputUrl={
                          isRestrictedLayer || jobIsRunning
                            ? undefined
                            : layer.output?.url
                        }
                        outputType={
                          isRestrictedLayer || jobIsRunning
                            ? undefined
                            : layer.output?.url &&
                              layer.output?.url.endsWith(".fgb")
                            ? "FlatGeobuf"
                            : layer.output?.url &&
                              layer.output?.url.endsWith(".tif")
                            ? "GeoTIFF"
                            : undefined
                        }
                        isAdmin={isAdmin}
                        estimatedCompletionTime={layer.sourceProcessingJob?.eta}
                        numInvalidFeatures={
                          isRestrictedLayer || jobIsRunning
                            ? undefined
                            : layer.output?.numInvalidFeatures
                        }
                        numFeatures={
                          isRestrictedLayer || jobIsRunning
                            ? undefined
                            : layer.output?.numFeatures
                        }
                        numRepairedFeatures={
                          isRestrictedLayer || jobIsRunning
                            ? undefined
                            : layer.output?.numRepairedFeatures
                        }
                        wasRepaired={
                          isRestrictedLayer || jobIsRunning
                            ? undefined
                            : layer.output?.wasRepaired
                        }
                        containsOverlappingFeatures={
                          isRestrictedLayer
                            ? undefined
                            : layer.containsOverlappingFeatures
                        }
                        onReprocessSource={
                          isAdmin && layer.sourceProcessingJob?.jobKey
                            ? (repairInvalid) =>
                                handleReprocessSource(
                                  layer.sourceProcessingJob!.jobKey,
                                  repairInvalid
                                )
                            : undefined
                        }
                        reprocessLoading={recalculateState.loading}
                      />
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {state.geographyMetrics.length > 0 && (
          <div>
            <h3 className="text-sm font-medium">{t("Geography Metrics")}</h3>
            <p className="text-sm text-gray-500">
              <Trans ns="sketching">
                These metrics are calculated in order to provide useful stats
                such as percent coverage. Like optimized layers, they are only
                recalculated if a source layer is updated.
              </Trans>
            </p>
            {geographyDurationSummary && (
              <p className="text-xs text-gray-500 mt-1">
                {t("Total compute duration")}:{" "}
                {geographyDurationSummary.totalSeconds.toFixed(1)}{" "}
                {t("seconds")}
              </p>
            )}
            <div className="space-y-3 py-2">
              {groupedGeographyMetrics.map((group) => (
                <CollapsibleMetricTaskGroup
                  key={group.key}
                  group={group}
                  renderItems={() =>
                    group.metrics.map((metric) => (
                      <ReportTaskLineItem
                        key={"rtli-" + metric.id}
                        restricted={group.isRestricted}
                        title={nameForGeography(
                          metric.subject as unknown as {
                            type: "geography";
                            id: number;
                          },
                          baseReportContext.geographies
                        )}
                        state={metric.state}
                        progress={metric.progress || null}
                        startedAt={metric.startedAt}
                        progressPercent={metric.progress || null}
                        completedAt={metric.updatedAt}
                        durationSeconds={metric.durationSeconds}
                        errorMessage={
                          group.isRestricted ? undefined : metric.errorMessage
                        }
                        estimatedCompletionTime={metric.eta}
                        isAdmin={isAdmin}
                        value={group.isRestricted ? undefined : metric.value}
                        metricType={metric.type}
                        parameters={
                          group.isRestricted ? undefined : metric.parameters
                        }
                        sourcesReady={state.relatedOverlaySources.every(
                          (layer) =>
                            layer.output ||
                            layer.sourceProcessingJob?.state ===
                              SpatialMetricState.Complete
                        )}
                      />
                    ))
                  }
                />
              ))}
            </div>
          </div>
        )}
        {state.fragmentMetrics.length > 0 && (
          <div>
            <h3 className="text-sm font-medium">{t("Sketch Metrics")}</h3>
            <p className="text-sm text-gray-500">
              <Trans ns="sketching">
                Results are calculated when a sketch is created or updated.
                Polygons may be split in order to account for antimeridian
                crossings or overlap with other sketches in a collection.
              </Trans>
              {isAuthenticated && (
                <>
                  {" "}
                  <div
                    role="button"
                    className="underline bg-transparent border-0 p-0 cursor-pointer font-inherit text-inherit"
                    onClick={async () => {
                      try {
                        const token = await getAccessTokenSilently();
                        const hashes = state.fragmentMetrics
                          .map((m) => (m.subject as { hash: string }).hash)
                          .join(",");
                        const url =
                          process.env.REACT_APP_GRAPHQL_ENDPOINT!.replace(
                            "/graphql",
                            `/fragments/geojson?hashes=${encodeURIComponent(
                              hashes
                            )}&token=${token}`
                          );
                        window.open(url, "_blank");
                      } catch (err) {
                        console.error("Failed to get access token", err);
                      }
                    }}
                  >
                    {t("Download fragments as GeoJSON")}
                  </div>
                </>
              )}
            </p>
            <p className="text-xs text-gray-500 mt-1">
              {uniqueFragmentHashes} {t("unique fragments")} {t("and")}{" "}
              {groupedFragmentMetrics.length} {t("operation groups")}
            </p>
            {fragmentDurationSummary && (
              <p className="text-xs text-gray-500 mt-1">
                {t("Total compute duration")}:{" "}
                {fragmentDurationSummary.totalSeconds.toFixed(1)} {t("seconds")}
              </p>
            )}
            <div className="space-y-3 py-2">
              {groupedFragmentMetrics.map((group) => (
                <CollapsibleMetricTaskGroup
                  key={group.key}
                  group={group}
                  renderItems={() =>
                    group.metrics.map((metric) => (
                      <ReportTaskLineItem
                        key={"rmtli-" + metric.id}
                        restricted={group.isRestricted}
                        metricType={metric.type}
                        parameters={
                          group.isRestricted ? undefined : metric.parameters
                        }
                        title={fragmentMetricLineTitle(metric, {
                          sketchNameById,
                          t,
                        })}
                        state={metric.state}
                        progress={metric.progress || null}
                        startedAt={metric.startedAt}
                        progressPercent={metric.progress || null}
                        completedAt={metric.updatedAt}
                        durationSeconds={metric.durationSeconds}
                        errorMessage={
                          group.isRestricted ? undefined : metric.errorMessage
                        }
                        estimatedCompletionTime={metric.eta}
                        isAdmin={isAdmin}
                        value={group.isRestricted ? undefined : metric.value}
                        sourcesReady={state.relatedOverlaySources.every(
                          (layer) =>
                            layer.output ||
                            layer.sourceProcessingJob?.state ===
                              SpatialMetricState.Complete
                        )}
                      />
                    ))
                  }
                />
              ))}
            </div>
          </div>
        )}
      </div>
    </Tooltip.Provider>
  );
}

function fragmentMetricLineTitle(
  metric: CompatibleSpatialMetricDetailsFragment,
  options: {
    sketchNameById: Map<number, string>;
    t: (key: string, options?: Record<string, unknown>) => string;
  }
): React.ReactNode {
  const { sketchNameById, t } = options;
  if (!subjectIsFragment(metric.subject)) {
    // eslint-disable-next-line i18next/no-literal-string
    return <span className="text-sm text-slate-500">—</span>;
  }
  const hash = metric.subject.hash;
  const sketchIds = metric.subject.sketches ?? [];
  const middleDot = String.fromCharCode(0x00b7);
  const resolvedLabels = sketchIds.map(
    (id) =>
      sketchNameById.get(id) ??
      // eslint-disable-next-line i18next/no-literal-string
      `#${id}`
  );
  const namesLine = resolvedLabels.join(` ${middleDot} `);

  const hasSketchAssociation = sketchIds.length > 0;
  const primaryLabel = hasSketchAssociation
    ? namesLine
    : t("fragmentMetricNoSketchIds", {
        defaultValue: "Fragment {{fragmentHint}}",
        fragmentHint: hash,
      });

  const titleAttr = hasSketchAssociation
    ? `${namesLine} ${middleDot} ${hash}`
    : hash;

  return (
    <div className="flex w-full min-w-0 flex-wrap items-start gap-x-3 gap-y-1">
      <span
        className="min-w-0 flex-1 truncate text-sm font-medium text-slate-800"
        title={titleAttr}
      >
        {primaryLabel}
      </span>
      <span
        className="min-w-0 max-w-full shrink font-mono text-[11px] leading-snug text-slate-400 select-text break-all sm:max-w-[min(100%,28rem)] sm:text-right"
        title={hash}
      >
        {hash}
      </span>
    </div>
  );
}

function nameForGeography(
  subject: {
    type: "geography";
    id: number;
  },
  geographies: Pick<Geography, "id" | "name">[]
) {
  if (subjectIsFragment(subject)) {
    return subject.hash;
  }
  return geographies.find((g) => g.id === subject.id)?.name;
}

function geometryTypeLabel(
  args: {
    vectorGeometryType?: string | null;
    rasterBandCount?: number | null;
    isSingleBandRaster?: boolean | null;
  },
  t: (key: string) => string
): string | null {
  if (args.rasterBandCount === 1 || args.isSingleBandRaster === true) {
    return t("Single-band raster");
  }
  if (args.rasterBandCount != null && args.rasterBandCount > 1) {
    return t("Multi-band raster");
  }
  const geometry = args.vectorGeometryType;
  if (geometry === "Polygon" || geometry === "MultiPolygon") {
    return t("Polygon");
  }
  if (geometry === "LineString" || geometry === "MultiLineString") {
    return t("Line");
  }
  if (geometry === "Point" || geometry === "MultiPoint") {
    return t("Point");
  }
  return null;
}

function formatOverlaySourceType(
  typeLabel?: string,
  geomLabel?: string | null
): string | undefined {
  if (typeLabel && geomLabel) {
    const detail = geomLabel.replace(/\s+raster$/i, "");
    return `${typeLabel} (${detail})`;
  }
  return typeLabel || geomLabel || undefined;
}

function OverlaySourceInfoTooltip({
  title,
  sourceTypeLabel: typeLabel,
  geometryTypeLabel: geomLabel,
  version,
  createdAt,
  isHostedUpload,
  profile,
  attribution,
  folderTitle,
  epsg,
  adminHref,
}: {
  title: string;
  sourceTypeLabel?: string;
  geometryTypeLabel?: string | null;
  version?: number | null;
  createdAt?: string | null;
  isHostedUpload?: boolean;
  profile?: AuthorProfileFragment | null;
  attribution?: string | null;
  folderTitle?: string | null;
  epsg?: number | null;
  adminHref?: string;
}) {
  const { t } = useTranslation("sketching");
  const viewMoreLabel = t("View more layer details");
  const createdDate = createdAt ? new Date(createdAt) : null;
  const authorName = profile?.fullname || profile?.email || null;
  const combinedType = formatOverlaySourceType(typeLabel, geomLabel);
  const formattedDate = createdDate
    ? createdDate.toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      })
    : null;
  const originLabel =
    formattedDate == null
      ? null
      : isHostedUpload
      ? t("Uploaded {{date}}", { date: formattedDate })
      : t("Created {{date}}", { date: formattedDate });
  const hasDetails =
    Boolean(combinedType) ||
    (version != null && version > 0) ||
    Boolean(originLabel) ||
    Boolean(authorName) ||
    Boolean(attribution) ||
    Boolean(folderTitle) ||
    epsg != null ||
    Boolean(adminHref);

  if (!hasDetails) {
    return null;
  }

  return (
    <Tooltip.Root delayDuration={200} disableHoverableContent={false}>
      <Tooltip.Trigger asChild>
        <span
          className="flex-shrink-0 text-slate-400 hover:text-slate-600 rounded-full p-0.5 cursor-help"
          aria-label={t("Layer details")}
        >
          <QuestionMarkCircledIcon className="h-3.5 w-3.5" aria-hidden />
        </span>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          className="z-[80] w-64 overflow-hidden rounded-lg border border-gray-200 bg-white p-0 text-left text-gray-900 shadow-lg"
          sideOffset={6}
          side="top"
        >
          <div className="px-3 py-2.5">
            {folderTitle && (
              <div
                className="mb-1.5 flex items-center gap-1.5 text-xs text-gray-500"
                title={folderTitle}
              >
                <FolderIcon className="h-3.5 w-3.5 flex-shrink-0 text-slate-400" />
                <span className="min-w-0 truncate">{folderTitle}</span>
              </div>
            )}
            <div className="text-sm font-semibold text-gray-900 leading-snug">
              {title}
            </div>
            {(originLabel || (version != null && version > 0)) && (
              <div className="mt-1 flex items-center gap-1.5 text-xs text-gray-500">
                {originLabel && <span>{originLabel}</span>}
                {version != null && version > 0 && (
                  <span className="font-medium text-blue-600 bg-blue-50 border border-blue-200 px-1 rounded">
                    {
                      // eslint-disable-next-line i18next/no-literal-string
                      `v${version}`
                    }
                  </span>
                )}
              </div>
            )}
            {(authorName ||
              attribution ||
              combinedType ||
              epsg != null) && (
              <dl className="mt-2.5 grid grid-cols-[3.25rem_1fr] gap-x-2 gap-y-1.5 text-xs">
                {(authorName || profile) && (
                  <>
                    <dt className="pt-0.5 text-gray-400">{t("Author")}</dt>
                    <dd className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        {profile && (
                          <span className="h-4 w-4 flex-shrink-0 overflow-hidden rounded-full">
                            <ProfilePhoto
                              fullname={profile.fullname ?? undefined}
                              email={profile.email ?? undefined}
                              canonicalEmail={profile.email ?? ""}
                              picture={profile.picture ?? undefined}
                            />
                          </span>
                        )}
                        <span className="truncate text-gray-800">
                          {authorName || t("Unknown")}
                        </span>
                      </div>
                      {attribution && (
                        <div className="mt-0.5 truncate italic text-gray-500">
                          {attribution}
                        </div>
                      )}
                    </dd>
                  </>
                )}
                {!profile && attribution && (
                  <>
                    <dt className="text-gray-400">{t("Author")}</dt>
                    <dd className="min-w-0 truncate italic text-gray-500">
                      {attribution}
                    </dd>
                  </>
                )}
                {combinedType && (
                  <>
                    <dt className="text-gray-400">{t("Type")}</dt>
                    <dd className="min-w-0 text-gray-800">{combinedType}</dd>
                  </>
                )}
                {epsg != null && (
                  <>
                    <dt className="text-gray-400">{t("EPSG")}</dt>
                    <dd className="min-w-0 text-gray-800">{epsg}</dd>
                  </>
                )}
              </dl>
            )}
          </div>
          {adminHref && (
            <a
              href={adminHref}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1 border-t border-gray-100 px-3 py-2 text-xs font-medium text-blue-600 hover:bg-gray-50 hover:text-blue-800"
            >
              {viewMoreLabel}
              <ExternalLinkIcon className="h-3 w-3 shrink-0" aria-hidden />
            </a>
          )}
          <Tooltip.Arrow className="fill-white" />
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

function isHostedUploadSource(type: DataSourceTypes): boolean {
  return (
    type === DataSourceTypes.SeasketchVector ||
    type === DataSourceTypes.SeasketchRaster ||
    type === DataSourceTypes.SeasketchMvt
  );
}

function sourceTypeLabel(
  type: DataSourceTypes,
  t: (key: string) => string
): string {
  const rasterTypes = [
    DataSourceTypes.Raster,
    DataSourceTypes.RasterDem,
    DataSourceTypes.SeasketchRaster,
    DataSourceTypes.ArcgisRasterTiles,
    DataSourceTypes.Image,
    DataSourceTypes.ArcgisDynamicMapserver,
    DataSourceTypes.ArcgisDynamicMapserverRasterSublayer,
  ];
  if (rasterTypes.includes(type)) return t("Raster");
  return t("Vector");
}

function urlMatchesRestrictedSet(
  url: string,
  restrictedUrls: Set<string>
): boolean {
  if (restrictedUrls.has(url)) {
    return true;
  }
  for (const restrictedUrl of restrictedUrls) {
    if (restrictedUrl.includes(url) || url.includes(restrictedUrl)) {
      return true;
    }
  }
  return false;
}

function groupMetricsBySourceAndOperation(
  metrics: CompatibleSpatialMetricDetailsFragment[],
  overlaySources: Array<{
    tableOfContentsItem?: { title?: string | null } | null;
    output?: { url?: string | null } | null;
    sourceUrl?: string | null;
    sourceProcessingJob?: { jobKey: string } | null;
    accessRestricted?: boolean | null;
  }>,
  t: (key: string) => string,
  options?: { isAdmin?: boolean }
) {
  const isAdmin = Boolean(options?.isAdmin);
  const sourceNameByUrl = new Map<string, string>();
  const sourceNameByJobKey = new Map<string, string>();
  const restrictedUrls = new Set<string>();
  const restrictedJobKeys = new Set<string>();
  for (const source of overlaySources) {
    const name = source.tableOfContentsItem?.title || t("Untitled overlay");
    if (source.output?.url) {
      sourceNameByUrl.set(source.output.url, name);
      if (!isAdmin && source.accessRestricted) {
        restrictedUrls.add(source.output.url);
      }
    }
    if (source.sourceUrl) {
      sourceNameByUrl.set(source.sourceUrl, name);
      if (!isAdmin && source.accessRestricted) {
        restrictedUrls.add(source.sourceUrl);
      }
    }
    if (source.sourceProcessingJob?.jobKey) {
      sourceNameByJobKey.set(source.sourceProcessingJob.jobKey, name);
      if (!isAdmin && source.accessRestricted) {
        restrictedJobKeys.add(source.sourceProcessingJob.jobKey);
      }
    }
  }

  const groups = new Map<
    string,
    {
      key: string;
      overlayName: string;
      operationLabel: string;
      isRestricted: boolean;
      metrics: CompatibleSpatialMetricDetailsFragment[];
    }
  >();

  for (const metric of metrics) {
    const operationLabel = metricTypeLabel(metric.type, t);
    const metricIsRestricted =
      !isAdmin &&
      metric.type !== "total_area" &&
      ((metric.sourceUrl != null &&
        urlMatchesRestrictedSet(metric.sourceUrl, restrictedUrls)) ||
        (metric.sourceProcessingJobDependency != null &&
          restrictedJobKeys.has(metric.sourceProcessingJobDependency)));
    const overlayName = sourceLabelForMetric(
      metric,
      sourceNameByUrl,
      sourceNameByJobKey,
      t,
      { isAdmin, isRestricted: metricIsRestricted }
    );
    const key = `${overlayName}::${operationLabel}`;
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        overlayName,
        operationLabel,
        isRestricted: metricIsRestricted,
        metrics: [],
      });
    } else if (metricIsRestricted) {
      groups.get(key)!.isRestricted = true;
    }
    groups.get(key)!.metrics.push(metric);
  }

  return Array.from(groups.values()).sort((a, b) => {
    const overlayCmp = a.overlayName.localeCompare(b.overlayName);
    if (overlayCmp !== 0) return overlayCmp;
    return a.operationLabel.localeCompare(b.operationLabel);
  });
}

function sourceLabelForMetric(
  metric: CompatibleSpatialMetricDetailsFragment,
  sourceNameByUrl: Map<string, string>,
  sourceNameByJobKey: Map<string, string>,
  t: (key: string) => string,
  options?: { isAdmin?: boolean; isRestricted?: boolean }
) {
  if (metric.type === "total_area") {
    return t("Sketch geometry");
  }
  if (!metric.sourceUrl) {
    // Still waiting on its layer to be preprocessed.
    const waitingOn = metric.sourceProcessingJobDependency
      ? sourceNameByJobKey.get(metric.sourceProcessingJobDependency)
      : undefined;
    return waitingOn || t("Unknown source");
  }
  const direct = sourceNameByUrl.get(metric.sourceUrl);
  if (direct) return direct;

  for (const [url, name] of sourceNameByUrl.entries()) {
    if (url.includes(metric.sourceUrl) || metric.sourceUrl.includes(url)) {
      return name;
    }
  }

  if (!options?.isAdmin || options?.isRestricted) {
    return options?.isRestricted ? t("Restricted layer") : t("Overlay layer");
  }

  try {
    const parsed = new URL(metric.sourceUrl);
    const segments = parsed.pathname.split("/").filter(Boolean);
    const lastSegment = segments[segments.length - 1];
    return decodeURIComponent(lastSegment || metric.sourceUrl);
  } catch {
    return metric.sourceUrl;
  }
}

function metricTypeLabel(type: string, t: (key: string) => string) {
  switch (type) {
    case "overlay_area":
      return t("Overlay area");
    case "count":
      return t("Count");
    case "presence":
      return t("Presence");
    case "presence_table":
      return t("Presence table");
    case "column_values":
      return t("Column values");
    case "raster_stats":
      return t("Raster statistics");
    case "raster_overlay_area":
      return t("Raster area captured");
    case "distance_to_shore":
      return t("Distance to shore");
    case "distance_to_features_over_water":
      return t("Distance to point");
    case "total_area":
      return t("Total area");
    default:
      return type;
  }
}
