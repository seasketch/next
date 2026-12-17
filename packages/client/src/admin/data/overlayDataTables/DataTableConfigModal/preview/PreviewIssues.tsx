import { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  AuthoringCoverageSummary,
  AuthoringDiagnosticWarning,
  SourceRowPointer,
} from "@seasketch/data-tables";
import { TableIcon } from "@radix-ui/react-icons";
import Callout, { CalloutLevel } from "../components/Callout";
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
 * Things the preview flagged, written for the people who collected the data,
 * each with a button that opens the tab where it can be resolved.
 */
export default function PreviewIssues({
  summary,
  unit,
  units,
  tabLabels,
  onGoToTab,
  onInspectRows,
}: {
  summary: AuthoringCoverageSummary;
  unit: string;
  units: string;
  tabLabels: Record<ConfigTab, string>;
  onGoToTab: (tab: ConfigTab) => void;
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
  ): { title?: string; body: ReactNode } => {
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
      case "ZERO_POPULATION_MODE_MISMATCH":
        return {
          title: t(
            "The choice for species with no row may not fit this file"
          ),
          body: (
            <p>
              {coverage.modeMismatchSuggested === "filtered_subjects_only"
                ? t(
                    "Zeros appear to be written out in this file ({{zeros}} rows record a zero), but a missing row is currently counted as 0. Species that were only looked for in some places or years would come out too low.",
                    { zeros: formatCount(coverage.explicitZeroRowCount) }
                  )
                : t(
                    "This file has no rows that record a zero, but a missing row is currently treated as not looked for. Averages would then include only {{units}} where a species was seen, and come out too high.",
                    { units }
                  )}
            </p>
          ),
        };
      case "UNIFORM_SUBJECT_CHECKLIST":
        return {
          title: t("Every species has a row on every {{unit}}", { unit }),
          body: (
            <p>
              {t(
                "If different regions, years, or programs used different species lists, zeros may have been filled in for species that were never looked for there, which pulls their averages down."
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
              ? t("1 species is never recorded above zero")
              : t("{{n}} species are never recorded above zero", {
                  n: formatCount(count),
                }),
          body: (
            <>
              <p>
                {t(
                  "Some may be placeholder codes rather than species, or left over from filling in zeros. They are listed first in the species table below."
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
              ? t("1 value in this file may be a placeholder rather than a species")
              : t(
                  "{{n}} values in this file may be placeholders rather than species",
                  { n: values.length }
                ),
          body: (
            <>
              <p>
                {t(
                  "They never, or almost never, have a value above zero. If one is a placeholder, say what it means. If it is a species that was simply never recorded, leave it as it is and map users can still select it."
                )}
              </p>
              <p className="mt-1 font-mono">{exampleList(values)}</p>
            </>
          ),
        };
      }
      default: {
        const columns = stringArrayDetail(warning.details, "columns");
        return {
          body: (
            <>
              <p>{warning.message}</p>
              {columns.length > 0 && (
                <p className="mt-1 font-mono">{exampleList(columns)}</p>
              )}
            </>
          ),
        };
      }
    }
  };

  const warnings = distinctWarnings(summary);

  if (warnings.length === 0) {
    return (
      <Callout level="success">
        {t("Nothing in the file conflicts with these settings.")}
      </Callout>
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
      <div className="space-y-2">
        {ordered.map((warning, idx) => {
          const { title, body } = describe(warning);
          const tab = tabForWarningCode(warning.code);
          const level: CalloutLevel =
            warning.severity === "error"
              ? "error"
              : warning.severity === "warning"
                ? "warning"
                : "info";
          const samplePointers = warning.samplePointers ?? [];
          const hasSamples = Boolean(onInspectRows && samplePointers.length > 0);
          return (
            <Callout
              key={`${warning.code}-${idx}`}
              level={level}
              title={title}
              action={
                hasSamples || tab ? (
                  <>
                    {hasSamples && onInspectRows && (
                      <button
                        type="button"
                        onClick={() =>
                          onInspectRows({
                            title: title || t("Sample source rows"),
                            description: warning.message,
                            pointers: samplePointers,
                          })
                        }
                        className={secondaryButtonClassName}
                      >
                        <TableIcon className="h-3.5 w-3.5" />
                        <span>{t("Show sample rows")}</span>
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
                  </>
                ) : undefined
              }
            >
              {body}
            </Callout>
          );
        })}
      </div>
    </div>
  );
}
