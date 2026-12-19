import { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  AuthoringCoverageSummary,
  SourceRowPointer,
} from "@seasketch/data-tables";
import { capitalizeUnit, DataTableV2Draft } from "../draftState";
import {
  formatCount,
  formatPeriodLabel,
  formatShare,
  summarizeCodeHits,
} from "../previewInsights";
import ReviewStat from "./ReviewStat";
import ReviewCalculation from "./ReviewCalculation";
import { reviewCoverage } from "./reviewCoverage";

export default function ReviewSummary({
  summary,
  draft,
  joinColumn,
  unit,
  units,
  unitNote,
  subjectsTitle,
  onChangeView,
  onInspectRows,
  children,
}: {
  summary: AuthoringCoverageSummary;
  draft: DataTableV2Draft;
  joinColumn: string;
  unit: string;
  units: string;
  unitNote: string;
  subjectsTitle: string;
  onChangeView: (view: string) => void;
  onInspectRows?: (opts: {
    title: string;
    pointers: SourceRowPointer[];
  }) => void;
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation("admin:data");
  const { funnel, coverage, timeline } = summary;
  const {
    hasLayer,
    totalSites,
    activeSites,
    period,
    annualSites,
    years,
    repeated,
    consistent,
    datedSites,
  } = reviewCoverage(summary);
  const peak = Math.max(1, ...annualSites.map((bin) => bin.sites));
  const gaps = annualSites.filter((bin) => !bin.sites);
  const openSites = () => onChangeView("sites");
  const never = coverage.neverObservedSubjectCount;
  const first =
    period &&
    formatPeriodLabel(period.first, timeline.resolution, i18n.language);
  const last =
    period &&
    formatPeriodLabel(period.last, timeline.resolution, i18n.language);
  const yearBins = timeline.resolution === "year";
  const measures = draft.visualizationColumns;
  const excluded = funnel.sourceRows - funnel.retainedRows;
  const other = excluded - funnel.exclusions.totalDroppedRows;
  const hits = summarizeCodeHits(summary.sentinels.applied);
  const counts: [string, number][] = [
    [t("Rows in the file"), funnel.sourceRows],
    [t("Excluded by rules"), funnel.exclusions.totalDroppedRows],
    [t("Removed with empty or incomplete surveys"), other],
    [t("Rows kept"), funnel.retainedRows],
  ];
  const values: [string, number][] = [
    [t("Positive value"), coverage.positiveRowCount],
    [t("Negative value"), coverage.negativeRowCount],
    [t("Recorded zero, no nonzero value"), coverage.explicitZeroRowCount],
    [t("All values blank"), coverage.explicitNullRowCount],
  ];

  return (
    <div className="space-y-5">
      <div className="overflow-hidden rounded-lg border border-gray-200">
        <div className="grid grid-cols-2 gap-px bg-gray-200 md:grid-cols-4">
          <ReviewStat
            label={capitalizeUnit(units)}
            value={formatCount(funnel.replicates)}
            detail={t("From {{n}} retained rows", {
              n: formatCount(funnel.retainedRows),
            })}
          />
          <ReviewStat
            label={
              hasLayer ? t("Mapped sites with data") : t("Sites with data")
            }
            value={formatCount(activeSites)}
            detail={
              hasLayer
                ? t("Of {{n}} sites on the layer", {
                    n: formatCount(totalSites),
                  })
                : t("Distinct site identifiers")
            }
            onClick={openSites}
          />
          <ReviewStat
            label={t("Date range")}
            value={
              !period
                ? "—"
                : first === last
                ? first
                : t("{{first}} – {{last}}", { first, last })
            }
            detail={
              !period
                ? draft.temporal
                  ? t("No dated records")
                  : t("No date column selected")
                : yearBins
                ? t("{{active}} of {{total}} years with records", {
                    active: formatCount(period.periodsWithSurveys),
                    total: formatCount(period.periodsInRange),
                  })
                : t("{{active}} of {{total}} periods with records", {
                    active: formatCount(period.periodsWithSurveys),
                    total: formatCount(period.periodsInRange),
                  })
            }
            onClick={openSites}
          />
          {draft.subjectColumn ? (
            <ReviewStat
              label={subjectsTitle}
              value={formatCount(coverage.distinctSubjects)}
              detail={
                never
                  ? t("{{n}} without a nonzero value", {
                      n: formatCount(never),
                    })
                  : t("Distinct values in {{column}}", {
                      column: draft.subjectColumn,
                    })
              }
              onClick={() => onChangeView("subjects")}
            />
          ) : (
            <ReviewStat
              label={t("Value columns")}
              value={formatCount(measures.length)}
              detail={t("No subject grouping")}
            />
          )}
        </div>
        {years > 1 && (
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-700">
            <button
              type="button"
              className="w-56 max-w-full text-xs text-gray-600 hover:text-blue-700"
              onClick={openSites}
            >
              <span className="mb-1 flex justify-between gap-2">
                <span>{t("Sites by year")}</span>
                <span>{t("Peak of {{n}}", { n: formatCount(peak) })}</span>
              </span>
              <span className="flex h-8 items-end gap-px">
                {annualSites.map(({ year, sites }) => (
                  <span
                    key={year}
                    title={t("{{year}} · {{n}} sites", {
                      year,
                      n: formatCount(sites),
                    })}
                    className={`min-w-0 flex-1 rounded-t-sm ${
                      sites ? "bg-teal-600 hover:bg-teal-800" : "bg-gray-300"
                    }`}
                    style={{ height: `${Math.max(5, (sites / peak) * 100)}%` }}
                  />
                ))}
              </span>
            </button>
            <div className="min-w-0 flex-1 basis-64">
              <p className="font-medium text-gray-900">
                {t("{{n}} of {{total}} sites have records in multiple years", {
                  n: formatCount(repeated),
                  total: formatCount(datedSites),
                })}
              </p>
              <p className="text-gray-600">
                {years > 2 &&
                  (consistent === 0
                    ? t("No site has records in all {{years}} sampled years.", {
                        years,
                      })
                    : consistent === 1
                    ? t(
                        "One site has records in all {{years}} sampled years.",
                        { years }
                      )
                    : t(
                        "{{n}} sites have records in all {{years}} sampled years.",
                        { years, n: formatCount(consistent) }
                      ))}{" "}
                {gaps.length > 0 &&
                  (gaps.length <= 4
                    ? t("No site records in {{list}}.", {
                        list: gaps.map((g) => g.year).join(", "),
                      })
                    : t("{{n}} years have no site records.", {
                        n: gaps.length,
                      }))}
              </p>
            </div>
          </div>
        )}
      </div>
      {children}
      <ReviewCalculation
        {...{
          summary,
          draft,
          joinColumn,
          unit,
          units,
          unitNote,
          onInspectRows,
        }}
      />
      <details className="rounded-lg border border-gray-200 text-sm text-gray-700">
        <summary className="cursor-pointer rounded-lg px-4 py-3 font-medium text-gray-900 hover:bg-gray-50">
          {t("Source rows")}
          <span className="ml-3 font-normal text-gray-600">
            {t("{{kept}} of {{total}} kept ({{share}})", {
              kept: formatCount(funnel.retainedRows),
              total: formatCount(funnel.sourceRows),
              share: formatShare(funnel.retainedRows / funnel.sourceRows),
            })}
          </span>
        </summary>
        <div className="grid gap-6 border-t border-gray-100 p-4 md:grid-cols-2">
          <div className="space-y-2">
            {counts.map(([label, count]) => (
              <div key={label} className="flex justify-between gap-2">
                <span>{label}</span>
                <span className="tabular-nums">{formatCount(count)}</span>
              </div>
            ))}
            {funnel.exclusions.perRule.map(({ ruleId, droppedRows }, index) => (
              <div
                key={ruleId}
                className="flex justify-between gap-2 text-xs text-gray-500"
              >
                <span className="break-words">
                  {draft.exclusionRules.find((r) => r.id === ruleId)?.label ||
                    t("Rule {{n}}", { n: index + 1 })}
                </span>
                {formatCount(droppedRows)}
              </div>
            ))}
          </div>
          <div className="space-y-2">
            <h4 className="font-medium">{t("Values in retained rows")}</h4>
            {values.map(([label, count]) => (
              <div key={label} className="flex justify-between gap-2">
                <span>{label}</span>
                <span className="tabular-nums">{formatCount(count)}</span>
              </div>
            ))}
            {measures.length > 1 && (
              <p className="text-xs text-gray-500">
                {t("A row can contain both positive and negative values.")}
              </p>
            )}
          </div>
        </div>
        {(hits.nothingSeenRows > 0 ||
          hits.notCompletedRows > 0 ||
          funnel.nodata.totalCellsConverted > 0) && (
          <div className="space-y-1 px-4 pb-4 text-xs text-gray-600">
            {hits.nothingSeenRows > 0 && (
              <p>
                {t("“Nothing seen” code matches · {{n}}", {
                  n: formatCount(hits.nothingSeenRows),
                })}
              </p>
            )}
            {hits.notCompletedRows > 0 && (
              <p>
                {t("“Not completed” code matches · {{n}}", {
                  n: formatCount(hits.notCompletedRows),
                })}
              </p>
            )}
            {funnel.nodata.totalCellsConverted > 0 && (
              <p>
                {t("Cells treated as blank by missing-value rules · {{n}}", {
                  n: formatCount(funnel.nodata.totalCellsConverted),
                })}
              </p>
            )}
          </div>
        )}
      </details>
    </div>
  );
}
