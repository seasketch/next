import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import * as Tabs from "@radix-ui/react-tabs";
import { isOrganismInfo } from "@seasketch/geostats-types";
import {
  AuthoringCoverageSummary,
  SourceRowPointer,
  TimelineResolution,
} from "@seasketch/data-tables";
import {
  DashboardIcon,
  ListBulletIcon,
  GlobeIcon,
} from "@radix-ui/react-icons";
import Spinner from "../../../../../components/Spinner";
import Callout from "../components/Callout";
import { secondaryButtonClassName } from "../components/fieldStyles";
import { ConfigTab, PreviewStatus } from "../previewInsights";
import {
  DataTableV2Draft,
  shortSingularUnitLabel,
  shortPluralUnitLabel,
} from "../draftState";
import ReviewIssues from "./ReviewIssues";
import ReviewSummary from "./ReviewSummary";
import SiteTimeMatrixAndTimeline from "./SiteTimeMatrixAndTimeline";
import SpeciesChecklistPanel from "./SpeciesChecklistPanel";
import useReviewCatalog from "./useReviewCatalog";

/**
 * Last step of the workflow: what the table will contain with the settings
 * chosen on the other tabs. Recomputed whenever a setting changes.
 */
export default function DataTableReviewTab({
  summary,
  status,
  draft,
  catalogUrl,
  catalogRevision,
  joinColumn,
  tabLabels,
  preferredResolution,
  onChangeResolution,
  dimensionColumn,
  dimensionColumnOptions,
  onChangeDimensionColumn,
  onRetry,
  onGoToTab,
  onMarkAsNothingSeenCode,
  onLeaveOutSpecies,
  onInspectRows,
}: {
  summary: AuthoringCoverageSummary | null;
  status: PreviewStatus;
  draft: DataTableV2Draft;
  catalogUrl?: string | null;
  catalogRevision?: number | null;
  joinColumn: string;
  tabLabels: Record<ConfigTab, string>;
  preferredResolution: TimelineResolution | undefined;
  onChangeResolution: (res: TimelineResolution) => void;
  dimensionColumn: string | null;
  dimensionColumnOptions: string[];
  onChangeDimensionColumn: (col: string | null) => void;
  onRetry: () => void;
  onGoToTab: (tab: ConfigTab) => void;
  onMarkAsNothingSeenCode?: (code: string) => void;
  onLeaveOutSpecies?: (code: string) => void;
  onInspectRows?: (opts: {
    title: string;
    description?: string;
    pointers: SourceRowPointer[];
  }) => void;
}) {
  const { t } = useTranslation("admin:data");
  const [view, setView] = useState("overview");
  const nav = useRef<HTMLDivElement>(null);
  const { subjectColumn, organism, replicateLabel, replicateLabelCustom } =
    draft;
  const taxonomic =
    isOrganismInfo(organism) &&
    organism.column === subjectColumn &&
    organism.valueKind !== "mixed";
  const { catalog, loading, failed } = useReviewCatalog(
    view === "subjects",
    taxonomic ? subjectColumn : null,
    catalogUrl,
    catalogRevision
  );
  const subjectNoun = taxonomic ? t("taxon") : t("subject");
  const subjectsNoun = taxonomic ? t("taxa") : t("subjects");
  const subjectsTitle = taxonomic ? t("Taxa") : t("Subjects");
  // Some custom labels include a separate note about comparability.
  const [label, ...note] = (replicateLabelCustom || "").split(/\.\s+/);
  const unit = shortSingularUnitLabel(replicateLabel, label);
  const units = shortPluralUnitLabel(replicateLabel, label);
  const stale = Boolean(status.pending || status.error);
  const views = [
    { id: "overview", label: t("Overview"), Icon: DashboardIcon },
    { id: "sites", label: t("Where & when"), Icon: GlobeIcon },
    ...(subjectColumn
      ? [{ id: "subjects", label: subjectsTitle, Icon: ListBulletIcon }]
      : []),
  ];
  function changeView(next: string) {
    setView(next);
    const trigger = nav.current?.querySelector<HTMLButtonElement>(
      `[data-view="${next}"]`
    );
    trigger?.focus({ preventScroll: true });
    nav.current?.scrollIntoView({ block: "nearest" });
  }

  return (
    <div className="flex flex-col gap-3 md:h-full" aria-busy={status.pending}>
      {status.error && !status.pending && (
        <Callout
          level="error"
          title={t("The review could not be updated")}
          action={
            <button
              type="button"
              onClick={onRetry}
              className={secondaryButtonClassName}
            >
              {t("Try again")}
            </button>
          }
        >
          <p>{status.error}</p>
          {summary && (
            <p className="mt-1">
              {t("The results below are from before your last change.")}
            </p>
          )}
        </Callout>
      )}

      {!summary && status.pending && (
        <div
          role="status"
          className="flex flex-col items-center justify-center gap-3 rounded-md border border-gray-200 bg-gray-50 px-4 py-16 text-center"
        >
          <Spinner large />
          <div className="text-sm font-medium text-gray-900">
            {t("Analyzing the uploaded file…")}
          </div>
        </div>
      )}

      {summary && (
        <Tabs.Root
          value={view}
          onValueChange={changeView}
          className="flex min-h-0 flex-1 flex-col gap-3"
        >
          <div
            className="flex shrink-0 flex-wrap items-center justify-between gap-2"
            ref={nav}
          >
            <Tabs.List
              aria-label={t("Review")}
              className="inline-flex flex-wrap rounded-lg bg-gray-100 p-1"
            >
              {views.map(({ id, label, Icon }) => (
                <Tabs.Trigger
                  key={id}
                  value={id}
                  data-view={id}
                  className={`flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium ${
                    view === id
                      ? "bg-white text-gray-900 shadow-sm"
                      : "text-gray-600 hover:text-gray-900"
                  }`}
                >
                  <Icon aria-hidden="true" />
                  {label}
                </Tabs.Trigger>
              ))}
            </Tabs.List>
            {status.pending && (
              <span
                role="status"
                className="flex items-center gap-2 text-sm text-gray-600"
              >
                <Spinner mini />
                {t("Updating review… Showing previous results.")}
              </span>
            )}
          </div>
          <div
            className={`min-h-0 flex-1 ${status.pending ? "opacity-60" : ""}`}
          >
            <Tabs.Content
              value="overview"
              className="md:h-full md:overflow-y-auto"
            >
              <ReviewSummary
                summary={summary}
                draft={draft}
                joinColumn={joinColumn}
                unit={unit}
                units={units}
                unitNote={[
                  label.startsWith(unit) && label.slice(unit.length).trim(),
                  note.join(". "),
                ]
                  .filter(Boolean)
                  .join(" ")}
                subjectsTitle={
                  taxonomic && organism.valueKind === "code"
                    ? t("Taxon codes")
                    : subjectsTitle
                }
                onChangeView={changeView}
                onInspectRows={stale ? undefined : onInspectRows}
              >
                <ReviewIssues
                  summary={summary}
                  unit={unit}
                  units={units}
                  tabLabels={tabLabels}
                  onGoToTab={onGoToTab}
                  onOpenSubjects={
                    subjectColumn ? () => changeView("subjects") : undefined
                  }
                  onInspectRows={stale ? undefined : onInspectRows}
                />
              </ReviewSummary>
            </Tabs.Content>
            <Tabs.Content value="sites" className="md:h-full">
              <SiteTimeMatrixAndTimeline
                summary={summary}
                pending={status.pending}
                unitPlural={units}
                hasSubjectColumn={Boolean(subjectColumn)}
                subjectsNoun={subjectsNoun}
                preferredResolution={preferredResolution}
                onChangeResolution={onChangeResolution}
                dimensionColumn={dimensionColumn}
                dimensionColumnOptions={dimensionColumnOptions}
                onChangeDimensionColumn={onChangeDimensionColumn}
                onOpenSurveyDates={() => onGoToTab("dates")}
              />
            </Tabs.Content>
            {subjectColumn && (
              <Tabs.Content
                value="subjects"
                className="flex-col md:h-full data-[state=active]:flex"
              >
                {(loading || failed) && (
                  <p role="status" className="mb-2 text-xs text-gray-500">
                    {failed
                      ? t(
                          "Taxon names could not be loaded. Showing the original values."
                        )
                      : t("Loading taxon names…")}
                  </p>
                )}
                <SpeciesChecklistPanel
                  summary={summary}
                  catalog={catalog}
                  unit={unit}
                  units={units}
                  subjectNoun={subjectNoun}
                  subjectsNoun={subjectsNoun}
                  subjectColumn={subjectColumn}
                  onMarkAsNothingSeenCode={
                    stale ? undefined : onMarkAsNothingSeenCode
                  }
                  onLeaveOutSpecies={stale ? undefined : onLeaveOutSpecies}
                />
              </Tabs.Content>
            )}
          </div>
        </Tabs.Root>
      )}
    </div>
  );
}
