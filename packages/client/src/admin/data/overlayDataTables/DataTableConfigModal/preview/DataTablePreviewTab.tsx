import { useTranslation } from "react-i18next";
import {
  AuthoringCoverageSummary,
  TimelineResolution,
} from "@seasketch/data-tables";
import { RefreshIcon } from "@heroicons/react/outline";
import Spinner from "../../../../../components/Spinner";
import DataTableDropFunnel from "./DataTableDropFunnel";
import SiteTimeMatrixAndTimeline from "./SiteTimeMatrixAndTimeline";
import SubjectChecklistsPanel from "./SubjectChecklistsPanel";
import SecondaryDiagnosticsDrawer from "./SecondaryDiagnosticsDrawer";

export default function DataTablePreviewTab({
  summary,
  loading,
  error,
  unitSingular,
  unitPlural,
  hasSubjectColumn,
  preferredResolution,
  onChangeResolution,
  dimensionColumn,
  dimensionColumnOptions,
  onChangeDimensionColumn,
  onRefresh,
  onMarkAsEmptySurveyCode,
  onExcludeSubjectCode,
  onAddReplicateIdentifier,
  onAddObservationDetailColumn,
}: {
  summary: AuthoringCoverageSummary | null;
  loading: boolean;
  error?: string | null;
  unitSingular: string;
  unitPlural: string;
  hasSubjectColumn: boolean;
  preferredResolution: TimelineResolution | undefined;
  onChangeResolution: (res: TimelineResolution) => void;
  dimensionColumn: string | null;
  dimensionColumnOptions: string[];
  onChangeDimensionColumn: (col: string | null) => void;
  onRefresh: () => void;
  onMarkAsEmptySurveyCode?: (code: string) => void;
  onExcludeSubjectCode?: (code: string) => void;
  onAddReplicateIdentifier?: (column: string) => void;
  onAddObservationDetailColumn?: (column: string) => void;
}) {
  const { t } = useTranslation("admin:data");

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 text-xs text-gray-500">
        <div>
          {t(
            "Live preview computed directly from your uploaded source table using your current unsaved settings."
          )}
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-md border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          <RefreshIcon
            className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
          />
          <span>{loading ? t("Updating preview…") : t("Refresh preview")}</span>
        </button>
      </div>

      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900">
          <div className="font-medium">{t("Preview could not be loaded")}</div>
          <div className="mt-0.5">{error}</div>
        </div>
      )}

      {!summary && loading && (
        <div className="flex flex-col items-center justify-center rounded-lg border border-gray-200 bg-gray-50 py-14 text-sm text-gray-500 gap-2">
          <Spinner />
          <span>{t("Analyzing uploaded table…")}</span>
        </div>
      )}

      {summary && (
        <div
          className={`space-y-4 transition-opacity ${
            loading ? "opacity-65" : "opacity-100"
          }`}
        >
          <DataTableDropFunnel summary={summary} unitPlural={unitPlural} />

          <SiteTimeMatrixAndTimeline
            summary={summary}
            unitPlural={unitPlural}
            hasSubjectColumn={hasSubjectColumn}
            preferredResolution={preferredResolution}
            onChangeResolution={onChangeResolution}
            dimensionColumn={dimensionColumn}
            dimensionColumnOptions={dimensionColumnOptions}
            onChangeDimensionColumn={onChangeDimensionColumn}
          />

          {hasSubjectColumn && (
            <SubjectChecklistsPanel
              summary={summary}
              unitPlural={unitPlural}
              onMarkAsEmptySurveyCode={onMarkAsEmptySurveyCode}
              onExcludeSubjectCode={onExcludeSubjectCode}
            />
          )}

          <SecondaryDiagnosticsDrawer
            summary={summary}
            unitSingular={unitSingular}
            unitPlural={unitPlural}
            onAddReplicateIdentifier={onAddReplicateIdentifier}
            onAddObservationDetailColumn={onAddObservationDetailColumn}
          />
        </div>
      )}
    </div>
  );
}
