import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AuthoringCoverageSummary,
  TIMELINE_RESOLUTIONS,
  TimelineResolution,
} from "@seasketch/data-tables";
import { capitalizeUnit } from "../draftState";
import {
  inputClassName,
  linkButtonClassName,
  selectClassName,
} from "../components/fieldStyles";
import { datedPeriods, formatCount, formatShare } from "../previewInsights";
import { MatrixMetric, matrixCategories, matrixCoverage } from "./siteMatrix";
import SiteMatrixGrid from "./siteMatrixGrid";
import GroupComparison, { groupLabel } from "./GroupComparison";

const fieldClass = "block min-w-0 space-y-1 text-xs font-medium text-gray-700";
const selectStyle = selectClassName + " !py-1.5 font-normal";

export default function SiteTimeMatrixAndTimeline({
  summary,
  unitPlural,
  hasSubjectColumn,
  subjectsNoun,
  preferredResolution,
  onChangeResolution,
  dimensionColumn,
  dimensionColumnOptions,
  onChangeDimensionColumn,
  onOpenSurveyDates,
  pending,
}: {
  summary: AuthoringCoverageSummary;
  unitPlural: string;
  hasSubjectColumn: boolean;
  subjectsNoun?: string;
  preferredResolution: TimelineResolution | undefined;
  onChangeResolution: (res: TimelineResolution) => void;
  dimensionColumn: string | null;
  dimensionColumnOptions: string[];
  onChangeDimensionColumn: (col: string | null) => void;
  onOpenSurveyDates: () => void;
  pending: boolean;
}) {
  const { t } = useTranslation("admin:data");
  const [query, setQuery] = useState("");
  const [selectedMetric, setSelectedMetric] = useState<MatrixMetric>(2);
  // Category indices are assigned by the query and can change on refresh.
  const [selection, setSelection] = useState<{
    column: string;
    value: string;
  }>();
  const { siteMatrix: matrix, timeline, coverage } = summary;
  const { resolution, periods } = timeline;
  const dated = datedPeriods(periods).length > 0;
  const subjects = subjectsNoun || t<string>("subjects");
  const assumed = coverage.zeroPopulationMode === "any_missing_subjects";
  // Dynamic zero filling puts the full checklist in every populated cell.
  // It is not a measure of local sampling or diversity.
  const hasChecklist = hasSubjectColumn && !assumed;
  const metric = selectedMetric === 5 && !hasChecklist ? 2 : selectedMetric;
  const metricLabels = {
    2: capitalizeUnit(unitPlural),
    4: t("Observation rows"),
    5: hasChecklist
      ? t("{{subjects}} with values", { subjects: capitalizeUnit(subjects) })
      : undefined,
  };
  const resolutionLabels: Record<TimelineResolution, string> = {
    day: t("Day"),
    week: t("Week"),
    month: t("Month"),
    quarter: t("Quarter"),
    year: t("Year"),
  };
  const periodLabels: Record<TimelineResolution, string> = {
    day: t("Days with records"),
    week: t("Weeks with records"),
    month: t("Months with records"),
    quarter: t("Quarters with records"),
    year: t("Years with records"),
  };
  const categories = useMemo(
    () => matrixCategories(matrix, dimensionColumn),
    [matrix, dimensionColumn]
  );
  const category = categories?.find(
    (item) =>
      selection &&
      selection.column === dimensionColumn &&
      selection.value === item.value
  );
  const categoryIndex = category?.index;
  const available = Boolean(categories && (!dimensionColumn || category));
  const view = useMemo(
    () =>
      available
        ? matrixCoverage(matrix, periods.length, categoryIndex, metric, query)
        : null,
    [matrix, periods.length, categoryIndex, metric, query, available]
  );
  const positioned = matrix.sites.some(
    (site) => Number.isFinite(site.lat) && Number.isFinite(site.lon)
  );
  const siteOrder = !positioned
    ? t("Site")
    : matrix.orientation === "north-south"
    ? t("Sites · North to south")
    : t("Sites · West to east");
  const comparing = Boolean(dimensionColumn && !category);
  const labels = periods.map((period) =>
    period.startIso ? period.key : t("All records")
  );

  return (
    <div className="flex min-w-0 flex-col gap-2 md:h-full">
      <div className="grid shrink-0 grid-cols-2 items-end gap-3 md:flex">
        {dated && (
          <label className={fieldClass}>
            <span>{t("Time period")}</span>
            <select
              value={preferredResolution ?? resolution}
              onChange={(e) =>
                onChangeResolution(e.target.value as TimelineResolution)
              }
              className={selectStyle}
            >
              {TIMELINE_RESOLUTIONS.map((res) => (
                <option key={res} value={res}>
                  {resolutionLabels[res]}
                </option>
              ))}
            </select>
          </label>
        )}
        {(dimensionColumnOptions.length > 0 || dimensionColumn) && (
          <label className={`${fieldClass} md:max-w-xs md:flex-1`}>
            <span>{t("Compare groups by")}</span>
            <select
              value={dimensionColumn ?? ""}
              onChange={(e) => {
                setSelection(undefined);
                setQuery("");
                onChangeDimensionColumn(e.target.value || null);
              }}
              className={selectStyle}
            >
              <option value="">{t("All sites")}</option>
              {dimensionColumn &&
                !dimensionColumnOptions.includes(dimensionColumn) && (
                  <option disabled value={dimensionColumn}>
                    {dimensionColumn}
                  </option>
                )}
              {dimensionColumnOptions.map((col) => (
                <option key={col} value={col}>
                  {col}
                </option>
              ))}
            </select>
          </label>
        )}
        {!comparing && (
          <>
            <label className={`${fieldClass} md:flex-1`}>
              <span>{t("Timeline color")}</span>
              <select
                value={metric}
                onChange={(e) =>
                  setSelectedMetric(Number(e.target.value) as MatrixMetric)
                }
                className={selectStyle}
              >
                {([2, 4, 5] as const).map(
                  (id) =>
                    metricLabels[id] && (
                      <option key={id} value={id}>
                        {metricLabels[id]}
                      </option>
                    )
                )}
              </select>
            </label>
            <label className={`${fieldClass} md:flex-1`}>
              <span>{t("Find sites")}</span>
              <input
                type="search"
                placeholder={t("Name or ID")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className={`${inputClassName} !py-1.5 font-normal`}
              />
            </label>
          </>
        )}
      </div>

      {category && (
        <div className="flex flex-wrap items-baseline gap-3 text-sm">
          <button
            type="button"
            className={linkButtonClassName}
            onClick={() => {
              setSelection(undefined);
              setQuery("");
            }}
          >
            {t("← All groups")}
          </button>
          <strong className="break-words text-gray-900">
            {groupLabel(category.value, t("Missing"), t("Blank"))}
          </strong>
        </div>
      )}
      {!dated ? (
        <div className="flex flex-wrap items-center gap-2 text-sm text-gray-600">
          {t("No dates available. Records are grouped by site.")}
          <button
            type="button"
            className={linkButtonClassName}
            onClick={onOpenSurveyDates}
          >
            {t("Review dates")}
          </button>
        </div>
      ) : preferredResolution && preferredResolution !== resolution ? (
        <p className="text-xs text-gray-600">
          {t(
            "Showing {{resolution}}. Long date ranges may use wider periods.",
            { resolution: resolutionLabels[resolution] }
          )}
        </p>
      ) : null}

      {dimensionColumn && categories?.length && !category ? (
        <GroupComparison
          column={dimensionColumn}
          groups={categories}
          periodLabel={periodLabels[resolution]}
          labels={dated ? labels : []}
          units={capitalizeUnit(unitPlural)}
          onSelect={(group) =>
            setSelection({ column: dimensionColumn, value: group.value })
          }
        />
      ) : !view ? (
        <p
          role="status"
          className="rounded-md bg-gray-50 p-4 text-sm text-gray-600"
        >
          {pending
            ? t("Updating coverage…")
            : dimensionColumn
            ? t(
                "There is no breakdown for {{column}} with these settings. Choose “All sites” to see all records.",
                { column: dimensionColumn }
              )
            : t("The review could not load totals for all sites.")}
        </p>
      ) : !periods.length || !view.rows.length ? (
        <p className="rounded-md border border-dashed border-gray-300 p-4 text-center text-sm text-gray-500">
          {query.trim()
            ? t("No sites match your search.")
            : t("No site records to display.")}
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs tabular-nums text-gray-600">
            <span>
              <b className="text-gray-900">
                {formatCount(view.activeSites)}
                {!category && ` / ${formatCount(view.rows.length)}`}
              </b>{" "}
              {t("sites with records")}
            </span>
            {periods.length > 1 && (
              <>
                <span>
                  <b className="text-gray-900">
                    {formatCount(view.activePeriods)} /{" "}
                    {formatCount(periods.length)}
                  </b>{" "}
                  {periodLabels[resolution].toLocaleLowerCase()}
                </span>
                <span>
                  <b className="text-gray-900">
                    {formatShare(
                      view.occupied / (view.rows.length * periods.length)
                    )}
                  </b>{" "}
                  {t("of site–period pairs have records")}
                </span>
                {view.activePeriods > 1 && (
                  <span>
                    <b className="text-gray-900">
                      {formatCount(view.commonSites)}
                    </b>{" "}
                    {t("sites in every period with records")}
                  </span>
                )}
              </>
            )}
          </div>
          <SiteMatrixGrid
            key={resolution}
            coverage={view}
            labels={labels}
            metric={metric}
            metricLabels={metricLabels}
            siteOrder={siteOrder}
            periodLabel={
              dated && periods.length > 1 ? periodLabels[resolution] : ""
            }
          />
          <div className="space-y-1 text-xs text-gray-500">
            <p>
              {t(
                "Hover over a cell or tap it for details. A gap means no records, not a measured zero."
              )}
              {view.rows.some(({ site }) => !site.matchedInOverlay) && (
                <span className="ml-1 text-amber-700">
                  {t("Amber site names have no match on the map layer.")}
                </span>
              )}
            </p>
            {metric === 4 && (
              <p>
                {t(
                  "Observation rows can include zeros. Rows folded into the checklist are not counted."
                )}
              </p>
            )}
            {metric === 5 && (
              <p>
                {t(
                  "Counts include distinct {{subjects}} with a recorded value, including zero. They are not detection counts.",
                  { subjects }
                )}
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
