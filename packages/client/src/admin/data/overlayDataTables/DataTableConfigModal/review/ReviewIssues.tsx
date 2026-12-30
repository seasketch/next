import { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  AuthoringCoverageSummary,
  AuthoringDiagnosticWarning,
  SourceRowPointer,
} from "@seasketch/data-tables";
import {
  CheckCircledIcon,
  CrossCircledIcon,
  ExclamationTriangleIcon,
  InfoCircledIcon,
  TableIcon,
} from "@radix-ui/react-icons";
import { secondaryButtonClassName } from "../components/fieldStyles";
import {
  distinctWarnings,
  ConfigTab,
  formatCount,
  stringArrayDetail,
  tabForWarningCode,
} from "../previewInsights";

const MAX_EXAMPLES = 6;

function exampleList(values: string[]): string {
  const shown = values.slice(0, MAX_EXAMPLES).join(", ");
  // eslint-disable-next-line i18next/no-literal-string
  return values.length > MAX_EXAMPLES ? `${shown}, …` : shown;
}

/**
 * Things the review flagged, written for the people who collected the data,
 * each with a button that opens the tab where it can be resolved.
 */
export default function ReviewIssues({
  summary,
  unit,
  units,
  tabLabels,
  onGoToTab,
  onOpenSubjects,
  onInspectRows,
}: {
  summary: AuthoringCoverageSummary;
  unit: string;
  units: string;
  tabLabels: Record<ConfigTab, string>;
  onGoToTab: (tab: ConfigTab) => void;
  onOpenSubjects?: () => void;
  onInspectRows?: (opts: {
    title: string;
    description?: string;
    pointers: SourceRowPointer[];
  }) => void;
}) {
  const { t } = useTranslation("admin:data");
  const { funnel, coverage, replicates, sentinels } = summary;

  const describe = (
    warning: AuthoringDiagnosticWarning
  ): { title: string; body: ReactNode } => {
    switch (warning.code) {
      case "UNMATCHED_JOIN_KEYS": {
        const examples = funnel.unknownJoinFeatures.samples.map((s) => s.key);
        return {
          title:
            funnel.unknownJoinFeatures.distinctCount === 1
              ? t("1 site in the file is not on the map layer")
              : t("{{n}} sites in the file are not on the map layer", {
                  n: formatCount(funnel.unknownJoinFeatures.distinctCount),
                }),
          body: (
            <>
              <p>
                {t(
                  "Their {{rows}} rows cannot be shown on the map. Look for spelling differences between site names in the file and on the layer.",
                  { rows: formatCount(funnel.unknownJoinFeatures.rowCount) }
                )}
              </p>
              {examples.length > 0 && (
                <p className="mt-1">
                  {t("The most common are")}{" "}
                  <span className="font-mono">{exampleList(examples)}</span>
                </p>
              )}
            </>
          ),
        };
      }
      case "UNKNOWN_SUBJECTS": {
        const examples = funnel.unknownSubjects.samples.map((s) => s.key);
        return {
          title:
            funnel.unknownSubjects.distinctCount === 1
              ? t("1 code in this file is not in the lookup table")
              : t("{{n}} codes in this file are not in the lookup table", {
                  n: formatCount(funnel.unknownSubjects.distinctCount),
                }),
          body: (
            <>
              <p>
                {t(
                  "They account for {{rows}} rows. Map users will not be able to find these by name or group.",
                  { rows: formatCount(funnel.unknownSubjects.rowCount) }
                )}
              </p>
              {examples.length > 0 && (
                <p className="mt-1">
                  {t("The most common are")}{" "}
                  <span className="font-mono">{exampleList(examples)}</span>
                </p>
              )}
            </>
          ),
        };
      }
      case "UNPARSEABLE_DATES":
        return {
          title:
            funnel.unparseableDates.rowCount === 1
              ? t("1 row has a date that could not be read")
              : t("{{rows}} rows have dates that could not be read", {
                  rows: formatCount(funnel.unparseableDates.rowCount),
                }),
          body: (
            <>
              <p>
                {t(
                  "These rows cannot be placed in time, so map users will not see them when they use the time slider."
                )}
              </p>
              {funnel.unparseableDates.samples.length > 0 && (
                <p className="mt-1">
                  {t("Examples from the file include")}{" "}
                  <span className="font-mono">
                    {exampleList(funnel.unparseableDates.samples)}
                  </span>
                </p>
              )}
            </>
          ),
        };
      case "NODATA_MATCHED_KEY_COLUMN": {
        const columns = funnel.nodata.perColumn
          .filter((c) => c.isJoinOrReplicateColumn)
          .map((c) => c.column);
        return {
          title: t("A missing-value code matches site or {{unit}} IDs", {
            unit,
          }),
          body: (
            <p>
              {t(
                "It matches values in {{columns}}. Rows with that value lose their site or {{unit}}. Check that the code is not also a real ID.",
                { columns: columns.join(", "), unit }
              )}
            </p>
          ),
        };
      }
      case "ZERO_POPULATION_MODE_MISMATCH": {
        const calcEntries = coverage.columnCalculations
          ? Object.values(coverage.columnCalculations)
          : [];
        const allMean =
          calcEntries.length > 0
            ? calcEntries.every((c) => c.withinReplicateOp === "mean")
            : coverage.withinReplicateOp === "mean";
        if (
          allMean &&
          coverage.modeMismatchSuggested === "filtered_subjects_only"
        ) {
          return {
            title: t(
              "Missing rows are included in the checklist, but the file also records zeros"
            ),
            body: t(
              "Check whether missing rows indicate that a subject was not measured. They do not contribute a measurement to the mean."
            ),
          };
        }
        return {
          title:
            coverage.modeMismatchSuggested === "filtered_subjects_only"
              ? t(
                  "The file includes zeros, and missing rows also count as zero"
                )
              : t("No zeros are recorded, and missing rows are excluded"),
          body: (
            <p>
              {coverage.modeMismatchSuggested === "filtered_subjects_only"
                ? t(
                    "The file already records zeros in {{zeros}} rows. If a missing row means the subject was not measured, counting it as zero can lower the average.",
                    { zeros: formatCount(coverage.explicitZeroRowCount) }
                  )
                : t(
                    "If the file omits zeros, excluding those {{units}} can raise the average. Keep this setting if a missing row means the subject was not measured.",
                    { units }
                  )}
            </p>
          ),
        };
      }
      case "UNIFORM_SUBJECT_CHECKLIST":
        return {
          title: t("Every event has the same list of {{n}} subjects", {
            n: formatCount(coverage.distinctSubjects),
          }),
          body: (
            <p>
              {t(
                "If the list changed between regions, years or programs, check for zeros filled in where no measurement was made. Those zeros lower the average."
              )}
            </p>
          ),
        };
      case "SUBJECTS_NEVER_OBSERVED": {
        const count = coverage.neverObservedSubjectCount ?? 0;
        const examples = (coverage.subjectSummaries ?? [])
          .filter((s) => s.surveyedEvents > 0 && s.observedEvents === 0)
          .map((s) => s.subject);
        return {
          title:
            count === 1
              ? t("1 subject has no nonzero values")
              : t("{{n}} subjects have no nonzero values", {
                  n: formatCount(count),
                }),
          body: (
            <>
              <p>
                {t(
                  "Check whether these are real subjects, placeholder codes or entries left over from filling in zeros."
                )}
              </p>
              {examples.length > 0 && (
                <p className="mt-1">
                  {t("For example,")}{" "}
                  <span className="font-mono">{exampleList(examples)}</span>
                </p>
              )}
            </>
          ),
        };
      }
      case "WITHIN_EVENT_VARYING_COLUMNS": {
        const columns = replicates.withinEventVaryingSurveyColumns;
        return {
          title:
            columns.length === 1
              ? t("1 column changes value within a single {{unit}}", { unit })
              : t("{{n}} columns change value within a single {{unit}}", {
                  n: columns.length,
                  unit,
                }),
          body: (
            <>
              <p>
                {t(
                  "If any of them tells separate {{units}} apart, {{units}} are being merged and sites appear to have fewer {{units}} than were surveyed.",
                  { units }
                )}
              </p>
              <p className="mt-1 font-mono">{exampleList(columns)}</p>
            </>
          ),
        };
      }
      case "UNCONFIGURED_SENTINEL_CANDIDATES": {
        const values = sentinels.candidates.map((c) => c.value);
        return {
          title:
            values.length === 1
              ? t("1 subject may be a placeholder code")
              : t("{{n}} subjects may be placeholder codes", {
                  n: values.length,
                }),
          body: (
            <>
              <p>
                {t(
                  "Check whether these codes mean “nothing seen” or identify actual subjects. Keep real subjects selectable, even if all their values are zero."
                )}
              </p>
              <p className="mt-1 font-mono">{exampleList(values)}</p>
            </>
          ),
        };
      }
      case "WEIGHT_COLUMN_NON_NUMERIC": {
        const col =
          typeof warning.details?.column === "string"
            ? warning.details.column
            : "";
        return {
          title: t('Weight column "{{column}}" is not numeric', {
            column: col,
          }),
          body: (
            <p>
              {t(
                "Choose a numeric count or effort column (or clear the weight column) so averages can be computed."
              )}
            </p>
          ),
        };
      }
      case "WEIGHT_COLUMN_NON_POSITIVE": {
        const col =
          typeof warning.details?.column === "string"
            ? warning.details.column
            : "";
        const count =
          typeof warning.details?.nonPositiveRowCount === "number"
            ? warning.details.nonPositiveRowCount
            : 0;
        return {
          title:
            count === 1
              ? t('1 row has a blank or zero value in "{{column}}"', {
                  column: col,
                })
              : t('{{n}} rows have blank or non-positive values in "{{column}}"', {
                  n: formatCount(count),
                  column: col,
                }),
          body: (
            <p>
              {t(
                "Rows whose weight is blank, zero, or negative are left out of weighted averages. Inspect the sample rows to confirm whether these rows should be excluded or use a different weight column."
              )}
            </p>
          ),
        };
      }
      default: {
        const columns = stringArrayDetail(warning.details, "columns");
        return {
          title: warning.message,
          body: columns.length ? (
            <p className="font-mono">{exampleList(columns)}</p>
          ) : null,
        };
      }
    }
  };

  const warnings = distinctWarnings(summary);

  if (warnings.length === 0) {
    return (
      <div className="flex items-center gap-2 text-sm text-gray-600">
        <CheckCircledIcon className="text-emerald-600" />
        {t("No warnings for these settings.")}
      </div>
    );
  }

  const rank = { error: 0, warning: 1, info: 2 };
  const ordered = [...warnings].sort(
    (a, b) => (rank[a.severity] ?? 2) - (rank[b.severity] ?? 2)
  );

  return (
    <div className="space-y-2">
      <h4 className="text-sm font-semibold text-gray-900">
        {t("Things to check")}
      </h4>
      <div className="divide-y divide-gray-100 rounded-lg border border-gray-200 text-sm">
        {ordered.map((warning, idx) => {
          const { title, body } = describe(warning);
          const tab = tabForWarningCode(warning.code);
          const error = warning.severity === "error";
          const info = warning.severity === "info";
          const showSubjects =
            onOpenSubjects &&
            [
              "UNCONFIGURED_SENTINEL_CANDIDATES",
              "SUBJECTS_NEVER_OBSERVED",
              "UNIFORM_SUBJECT_CHECKLIST",
              "ZERO_POPULATION_MODE_MISMATCH",
            ].includes(warning.code);
          const samplePointers = warning.samplePointers ?? [];
          const hasSamples = Boolean(
            onInspectRows && samplePointers.length > 0
          );
          if (!body && !hasSamples && !tab && !showSubjects) {
            return (
              <p
                key={`${warning.code}-${idx}`}
                className={`break-words px-4 py-2.5 ${
                  error
                    ? "text-red-800"
                    : info
                    ? "text-gray-700"
                    : "text-amber-800"
                }`}
              >
                {title}
              </p>
            );
          }
          return (
            <details key={`${warning.code}-${idx}`} open={error}>
              <summary className="cursor-pointer rounded-md px-4 py-2.5 text-gray-500 hover:bg-gray-50">
                {error ? (
                  <CrossCircledIcon
                    aria-label={t("Error")}
                    className="mx-2 inline text-red-600"
                  />
                ) : info ? (
                  <InfoCircledIcon
                    aria-label={t("Note")}
                    className="mx-2 inline text-gray-500"
                  />
                ) : (
                  <ExclamationTriangleIcon
                    aria-label={t("Warning")}
                    className="mx-2 inline text-amber-600"
                  />
                )}
                <span
                  className={
                    error ? "font-medium text-red-800" : "text-gray-900"
                  }
                >
                  {title}
                </span>
              </summary>
              <div className="space-y-3 break-words pb-4 pl-14 pr-4 text-gray-600">
                {body}
                <div className="flex flex-wrap gap-2">
                  {hasSamples && onInspectRows && (
                    <button
                      type="button"
                      onClick={() =>
                        onInspectRows({
                          title,
                          pointers: samplePointers,
                        })
                      }
                      className={secondaryButtonClassName}
                    >
                      <TableIcon className="h-3.5 w-3.5" />
                      <span>{t("Show sample rows")}</span>
                    </button>
                  )}
                  {showSubjects && (
                    <button
                      type="button"
                      onClick={onOpenSubjects}
                      className={secondaryButtonClassName}
                    >
                      {t("Compare subjects")}
                    </button>
                  )}
                  {tab && (
                    <button
                      type="button"
                      onClick={() => onGoToTab(tab)}
                      className={secondaryButtonClassName}
                    >
                      {t("Open {{tab}}", { tab: tabLabels[tab] })}
                    </button>
                  )}
                </div>
              </div>
            </details>
          );
        })}
      </div>
    </div>
  );
}
