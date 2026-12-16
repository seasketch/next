import { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AuthoringCoverageSummary } from "@seasketch/data-tables";
import { capitalizeUnit } from "../draftState";
import {
  tableCellClassName,
  tableClassName,
  tableWrapperClassName,
} from "../components/fieldStyles";
import {
  countSitesOnMap,
  formatCount,
  formatPeriodLabel,
  formatShare,
  summarizeCodeHits,
  summarizeSurveyPeriod,
} from "../previewInsights";
import PreviewStat from "./PreviewStat";

/**
 * Headline numbers for the table as configured, followed by an account of
 * what happens to every row in the uploaded file.
 */
export default function PreviewSummary({
  summary,
  units,
  hasSpeciesColumn,
  hasDates,
  ruleNames,
}: {
  summary: AuthoringCoverageSummary;
  units: string;
  hasSpeciesColumn: boolean;
  hasDates: boolean;
  /** Admin-entered names for row-exclusion rules, by rule id. */
  ruleNames: Record<string, string>;
}) {
  const { t, i18n } = useTranslation("admin:data");
  const { funnel, coverage, siteMatrix, timeline } = summary;

  const sitesOnMap = countSitesOnMap(siteMatrix.sites);
  const sitesNotOnMap = siteMatrix.sites.length - sitesOnMap;
  const period = summarizeSurveyPeriod(timeline.periods);
  const codeHits = summarizeCodeHits(summary.sentinels.applied);
  const neverRecorded = coverage.neverObservedSubjectCount ?? 0;

  const periodValue = !period
    ? "—"
    : period.first.key === period.last.key
      ? formatPeriodLabel(period.first, timeline.resolution, i18n.language)
      : t("{{first}} – {{last}}", {
          first: formatPeriodLabel(
            period.first,
            timeline.resolution,
            i18n.language
          ),
          last: formatPeriodLabel(
            period.last,
            timeline.resolution,
            i18n.language
          ),
        });

  const shareOfFile = (rows: number) =>
    formatShare(funnel.sourceRows > 0 ? rows / funnel.sourceRows : 0);

  const accountingRows: Array<{
    key: string;
    label: ReactNode;
    rows: number;
    emphasis?: boolean;
    indent?: boolean;
    tone?: "warning";
  }> = [
    {
      key: "source",
      label: t("Rows in the uploaded file"),
      rows: funnel.sourceRows,
    },
  ];
  if (funnel.exclusions.totalDroppedRows > 0) {
    accountingRows.push({
      key: "excluded",
      label: t("Left out by your rules"),
      rows: funnel.exclusions.totalDroppedRows,
    });
    if (funnel.exclusions.perRule.length > 1) {
      funnel.exclusions.perRule.forEach((rule, idx) => {
        accountingRows.push({
          // eslint-disable-next-line i18next/no-literal-string
          key: `rule-${rule.ruleId}`,
          label:
            ruleNames[rule.ruleId]?.trim() ||
            t("Rule {{number}}", { number: idx + 1 }),
          rows: rule.droppedRows,
          indent: true,
        });
      });
    }
  }
  if (codeHits.notCompletedRows > 0) {
    accountingRows.push({
      key: "notCompleted",
      label: t("Left out as surveys that were not completed"),
      rows: codeHits.notCompletedRows,
    });
  }
  accountingRows.push({
    key: "used",
    label: t("Rows used"),
    rows: funnel.retainedRows,
    emphasis: true,
  });
  accountingRows.push({
    key: "nonZero",
    label: t("With a non-zero value"),
    rows: funnel.observations,
    indent: true,
  });
  if (funnel.foldedZeroRows > 0) {
    accountingRows.push({
      key: "zero",
      label: t("Recording a zero"),
      rows: funnel.foldedZeroRows,
      indent: true,
    });
  }
  if (codeHits.nothingSeenRows > 0) {
    accountingRows.push({
      key: "nothingSeen",
      label: t("Recording that nothing was seen"),
      rows: codeHits.nothingSeenRows,
      indent: true,
    });
  }
  if (coverage.explicitNullRowCount > 0) {
    accountingRows.push({
      key: "blank",
      label: t("With a blank value"),
      rows: coverage.explicitNullRowCount,
      indent: true,
    });
  }
  if (funnel.unknownJoinFeatures.rowCount > 0) {
    accountingRows.push({
      key: "notOnMap",
      label: t("At sites that are not on the map layer (not shown)"),
      rows: funnel.unknownJoinFeatures.rowCount,
      indent: true,
      tone: "warning",
    });
  }
  if (funnel.unparseableDates.rowCount > 0) {
    accountingRows.push({
      key: "unreadableDates",
      label: t("With a date that could not be read"),
      rows: funnel.unparseableDates.rowCount,
      indent: true,
      tone: "warning",
    });
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <PreviewStat
          label={capitalizeUnit(units)}
          value={formatCount(funnel.replicates)}
          detail={t("The samples behind each site average")}
        />
        <PreviewStat
          label={t("Sites on the map")}
          value={formatCount(sitesOnMap)}
          tone={sitesNotOnMap > 0 ? "warning" : undefined}
          detail={
            sitesNotOnMap === 0
              ? t("Every site in the file is on the map layer")
              : sitesNotOnMap === 1
                ? t("1 more site is not on the map layer")
                : t("{{n}} more sites are not on the map layer", {
                    n: formatCount(sitesNotOnMap),
                  })
          }
        />
        {hasSpeciesColumn ? (
          <PreviewStat
            label={t("Species")}
            value={formatCount(coverage.distinctSubjects)}
            tone={neverRecorded > 0 ? "warning" : undefined}
            detail={
              neverRecorded === 0
                ? t("All recorded above zero at least once")
                : neverRecorded === 1
                  ? t("1 is never recorded above zero")
                  : t("{{n}} are never recorded above zero", {
                      n: formatCount(neverRecorded),
                    })
            }
          />
        ) : (
          <PreviewStat
            label={t("Rows used")}
            value={formatCount(funnel.retainedRows)}
            detail={t("Of {{rows}} in the file", {
              rows: formatCount(funnel.sourceRows),
            })}
          />
        )}
        <PreviewStat
          label={t("Observation period")}
          value={periodValue}
          detail={
            !hasDates
              ? t("No observation dates are set")
              : period
                ? timeline.resolution === "year" && period.periodsInRange > 1
                  ? t("{{withSurveys}} of {{inRange}} years have observations", {
                      withSurveys: formatCount(period.periodsWithSurveys),
                      inRange: formatCount(period.periodsInRange),
                    })
                  : undefined
                : t("No dates could be read")
          }
        />
      </div>

      <div className="space-y-2">
        <h4 className="text-sm font-semibold text-gray-900">
          {t("What happens to the rows in the file")}
        </h4>
        <div className={tableWrapperClassName}>
          <table className={tableClassName}>
            <tbody className="divide-y divide-gray-100 bg-white">
              {accountingRows.map((row) => (
                <tr key={row.key} className={row.emphasis ? "bg-gray-50" : ""}>
                  <td
                    className={`${tableCellClassName} ${
                      row.indent ? "pl-8 text-gray-600" : "text-gray-900"
                    } ${row.emphasis ? "font-semibold" : ""} ${
                      row.tone === "warning" ? "!text-amber-700" : ""
                    }`}
                  >
                    {row.label}
                  </td>
                  <td
                    className={`${tableCellClassName} w-40 text-right tabular-nums ${
                      row.emphasis
                        ? "font-semibold text-gray-900"
                        : "text-gray-700"
                    }`}
                  >
                    {formatCount(row.rows)}
                  </td>
                  <td
                    className={`${tableCellClassName} w-24 text-right tabular-nums text-gray-500`}
                  >
                    {shareOfFile(row.rows)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {funnel.nodata.totalCellsConverted > 0 && (
          <p className="text-sm text-gray-500">
            {t(
              "{{cells}} cells that held a missing-value code are treated as blank.",
              { cells: formatCount(funnel.nodata.totalCellsConverted) }
            )}
          </p>
        )}
      </div>
    </div>
  );
}
