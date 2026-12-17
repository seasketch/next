import { useTranslation } from "react-i18next";
import {
  AuthoringCoverageSummary,
  SourceRowPointer,
  TimelineResolution,
} from "@seasketch/data-tables";
import { CheckIcon } from "@radix-ui/react-icons";
import Spinner from "../../../../../components/Spinner";
import Callout from "../components/Callout";
import { secondaryButtonClassName } from "../components/fieldStyles";
import { ConfigTab, PreviewStatus } from "../previewInsights";
import PreviewIssues from "./PreviewIssues";
import PreviewSummary from "./PreviewSummary";
import SiteTimeMatrixAndTimeline from "./SiteTimeMatrixAndTimeline";
import SpeciesChecklistPanel from "./SpeciesChecklistPanel";

/**
 * Last step of the workflow: what the table will contain with the settings
 * chosen on the other tabs. Recomputed whenever a setting changes.
 */
export default function DataTablePreviewTab({
  summary,
  status,
  unit,
  units,
  hasSpeciesColumn,
  hasDates,
  ruleNames,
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
  unit: string;
  units: string;
  hasSpeciesColumn: boolean;
  hasDates: boolean;
  ruleNames: Record<string, string>;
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

  return (
    <div className="space-y-6" aria-busy={status.pending}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <p className="min-w-0 flex-1 text-sm text-gray-500">
          {t(
            "What the table will contain when you save, worked out from the uploaded file and the settings on the other tabs. It updates whenever you change a setting."
          )}
        </p>
        {summary && (
          <div
            role="status"
            className="flex shrink-0 items-center gap-2 text-sm text-gray-500"
          >
            {status.pending ? (
              <>
                <Spinner />
                <span>{t("Updating preview…")}</span>
              </>
            ) : status.error ? null : (
              <>
                <CheckIcon className="h-4 w-4 text-emerald-600" />
                <span>{t("Up to date")}</span>
              </>
            )}
          </div>
        )}
      </div>

      {status.error && !status.pending && (
        <Callout
          level="error"
          title={t("The preview could not be updated")}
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
          <div className="text-sm text-gray-500">
            {t("Large files can take up to a minute.")}
          </div>
        </div>
      )}

      {summary && (
        <div
          className={`space-y-8 transition-opacity ${
            status.pending ? "opacity-60" : "opacity-100"
          }`}
        >
          <PreviewIssues
            summary={summary}
            unit={unit}
            units={units}
            tabLabels={tabLabels}
            onGoToTab={onGoToTab}
            onInspectRows={onInspectRows}
          />

          <PreviewSummary
            summary={summary}
            units={units}
            hasSpeciesColumn={hasSpeciesColumn}
            hasDates={hasDates}
            ruleNames={ruleNames}
          />

          <SiteTimeMatrixAndTimeline
            summary={summary}
            unitPlural={units}
            hasSubjectColumn={hasSpeciesColumn}
            preferredResolution={preferredResolution}
            onChangeResolution={onChangeResolution}
            dimensionColumn={dimensionColumn}
            dimensionColumnOptions={dimensionColumnOptions}
            onChangeDimensionColumn={onChangeDimensionColumn}
            onOpenSurveyDates={() => onGoToTab("dates")}
          />

          {hasSpeciesColumn && (
            <SpeciesChecklistPanel
              summary={summary}
              unit={unit}
              units={units}
              onMarkAsNothingSeenCode={onMarkAsNothingSeenCode}
              onLeaveOutSpecies={onLeaveOutSpecies}
            />
          )}
        </div>
      )}
    </div>
  );
}
