import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  MagnifyingGlassIcon,
} from "@radix-ui/react-icons";
import {
  AuthoringCoverageSummary,
  AuthoringSubjectCoverageEntry,
  ZeroPopulationMode,
} from "@seasketch/data-tables";
import {
  linkButtonClassName,
  tableCellClassName,
  tableClassName,
  tableHeadClassName,
  tableHeaderCellClassName,
} from "../components/fieldStyles";
import { ConfigTab, formatCount, formatShare } from "../previewInsights";
import GeographicRangeBar from "../review/GeographicRangeBar";

type FilterMode = "all" | "neverObserved" | "wideGap";
type SortField = "anomaly" | "subject" | "surveyed" | "observed" | "rangeGap";

const PAGE_SIZE = 8;

const pagerButtonClassName =
  "inline-flex items-center gap-1 rounded border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 shadow-sm hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-40";

const assumedSwatchStyle = {
  backgroundImage:
    "repeating-linear-gradient(-45deg, transparent, transparent 3px, rgba(148, 163, 184, 0.35) 3px, rgba(148, 163, 184, 0.35) 5px)",
};

function isSurveyedWiderThanObserved(
  entry: AuthoringSubjectCoverageEntry
): boolean {
  if (entry.observedEvents === 0) return false;
  if (entry.surveyedSpan && entry.observedSpan) {
    const surveyedWidth = Math.max(
      0.001,
      entry.surveyedSpan.max - entry.surveyedSpan.min
    );
    const observedWidth = Math.max(
      0,
      entry.observedSpan.max - entry.observedSpan.min
    );
    if (
      surveyedWidth > observedWidth * 1.5 &&
      surveyedWidth - observedWidth > 1.0
    ) {
      return true;
    }
  }
  return (
    entry.surveyedSites >= 10 &&
    entry.observedSites > 0 &&
    entry.surveyedSites >= entry.observedSites * 2.5
  );
}

function spanGapWidth(entry: AuthoringSubjectCoverageEntry): number {
  if (!entry.surveyedSpan) return entry.surveyedSites - entry.observedSites;
  const surv = Math.max(0, entry.surveyedSpan.max - entry.surveyedSpan.min);
  const obs = entry.observedSpan
    ? Math.max(0, entry.observedSpan.max - entry.observedSpan.min)
    : 0;
  return surv - obs;
}

/**
 * Expanded detail drawer for the Zero-population setting implication card.
 *
 * Adapts its framing to `selectedMode`:
 * - Under `filtered_subjects_only`, shows empirical recorded coverage (explicit
 *   zeros + positive rows) vs. positive observations and unlisted (null) gaps.
 * - Under `any_missing_subjects`, distinguishes what was actually observed (>0)
 *   from what is dynamically assumed/filled as 0 across the study area so
 *   synthesized zeros are never mistaken for real survey effort.
 */
export default function ZeroPopulationDetails({
  summary,
  selectedMode,
  suggestedMode,
  allSubjectsOnEveryUnit,
  unit,
  units,
  subjectNoun,
  subjectsNoun,
  onGoToTab,
}: {
  summary: AuthoringCoverageSummary;
  selectedMode: ZeroPopulationMode;
  suggestedMode: ZeroPopulationMode | null;
  allSubjectsOnEveryUnit: boolean;
  unit: string;
  units: string;
  subjectNoun: string;
  subjectsNoun: string;
  onGoToTab?: (tab: ConfigTab) => void;
}) {
  const { t } = useTranslation("admin:data");
  const { coverage, funnel, siteMatrix } = summary;
  const isDynamic = selectedMode === "any_missing_subjects";
  const summaries = useMemo(
    () => coverage.subjectSummaries ?? [],
    [coverage.subjectSummaries]
  );

  const [filter, setFilter] = useState<FilterMode>("all");
  const [search, setSearch] = useState("");
  const [sortField, setSortField] = useState<SortField>("anomaly");
  const [sortAsc, setSortAsc] = useState(false);
  const [page, setPage] = useState(0);

  useEffect(() => {
    setPage(0);
  }, [filter, search, sortField, sortAsc, selectedMode]);

  const totalClassifiedRows =
    coverage.positiveRowCount +
    coverage.explicitZeroRowCount +
    coverage.explicitNullRowCount +
    coverage.negativeRowCount;

  const pct = (n: number) =>
    totalClassifiedRows > 0 ? (n / totalClassifiedRows) * 100 : 0;

  const shareOfRows = (n: number) =>
    formatShare(totalClassifiedRows > 0 ? n / totalClassifiedRows : 0);

  const studySpan = useMemo(() => {
    let min = Infinity;
    let max = -Infinity;
    for (const site of siteMatrix.sites) {
      if (!site.matchedInOverlay) continue;
      const coord =
        siteMatrix.orientation === "north-south" ? site.lat : site.lon;
      if (typeof coord === "number" && Number.isFinite(coord)) {
        if (coord < min) min = coord;
        if (coord > max) max = coord;
      }
    }
    if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
      return null;
    }
    return { min, max, span: max - min };
  }, [siteMatrix]);

  const neverObservedCount = useMemo(
    () => summaries.filter((s) => s.observedEvents === 0).length,
    [summaries]
  );
  const wideGapCount = useMemo(
    () => summaries.filter(isSurveyedWiderThanObserved).length,
    [summaries]
  );

  useEffect(() => {
    if (filter === "neverObserved" && neverObservedCount === 0) {
      setFilter("all");
    } else if (filter === "wideGap" && wideGapCount === 0) {
      setFilter("all");
    }
  }, [filter, neverObservedCount, wideGapCount]);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    const list = summaries.filter((entry) => {
      if (filter === "neverObserved" && entry.observedEvents > 0) return false;
      if (filter === "wideGap" && !isSurveyedWiderThanObserved(entry)) {
        return false;
      }
      if (query && !entry.subject.toLowerCase().includes(query)) return false;
      return true;
    });

    if (sortField === "anomaly") {
      return list;
    }

    return [...list].sort((a, b) => {
      let cmp = 0;
      if (sortField === "subject") {
        cmp = a.subject.localeCompare(b.subject);
      } else if (sortField === "surveyed") {
        cmp = isDynamic
          ? Math.max(0, a.surveyedEvents - a.observedEvents) -
            Math.max(0, b.surveyedEvents - b.observedEvents)
          : a.surveyedEventShare - b.surveyedEventShare;
      } else if (sortField === "observed") {
        cmp = a.observedEvents - b.observedEvents;
      } else {
        cmp = spanGapWidth(a) - spanGapWidth(b);
      }
      return sortAsc ? cmp : -cmp;
    });
  }, [summaries, filter, search, sortField, sortAsc, isDynamic]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pageItems = filtered.slice(
    safePage * PAGE_SIZE,
    (safePage + 1) * PAGE_SIZE
  );

  const toggleSort = (field: Exclude<SortField, "anomaly">) => {
    if (sortField === field) {
      setSortAsc((prev) => !prev);
    } else {
      setSortField(field);
      setSortAsc(field === "subject");
    }
  };

  const sortHeader = (field: Exclude<SortField, "anomaly">, label: string) => {
    const active = sortField === field;
    return (
      <button
        type="button"
        onClick={() => toggleSort(field)}
        className="inline-flex items-center gap-1 font-medium text-gray-500 hover:text-gray-900"
      >
        <span>{label}</span>
        {active && (
          <span aria-hidden="true" className="text-gray-400">
            {/* eslint-disable-next-line i18next/no-literal-string */}
            {sortAsc ? "▲" : "▼"}
          </span>
        )}
      </button>
    );
  };

  const notes: Array<{ key: string; text: string; goToCleaning?: boolean }> =
    [];
  if (suggestedMode === "filtered_subjects_only") {
    notes.push({
      key: "mismatch-explicit",
      text: t(
        "Zeros appear to be written out in this file ({{zeros}} rows, {{share}}), so a missing row likely means the {{subject}} was not surveyed.",
        {
          zeros: formatCount(coverage.explicitZeroRowCount),
          share: shareOfRows(coverage.explicitZeroRowCount),
          subject: subjectNoun,
        }
      ),
    });
  } else if (suggestedMode === "any_missing_subjects") {
    notes.push({
      key: "mismatch-sparse",
      text: t(
        "This file has no explicit zero rows, so it likely lists only positive observations."
      ),
    });
  }
  if (allSubjectsOnEveryUnit) {
    notes.push({
      key: "universal",
      text: t(
        "All {{n}} {{subjects}} have a row on every {{unit}}. If different regions, years, or programs used different checklists, zeros may have been filled in outside where a {{subject}} was actually surveyed.",
        {
          n: formatCount(coverage.distinctSubjects),
          subjects: subjectsNoun,
          subject: subjectNoun,
          unit,
        }
      ),
    });
  }
  if (coverage.negativeRowCount > 0) {
    notes.push({
      key: "negative",
      text: t(
        "{{rows}} rows record a value below zero. Check whether these are null codes that belong on Data cleaning.",
        { rows: formatCount(coverage.negativeRowCount) }
      ),
      goToCleaning: Boolean(onGoToTab),
    });
  }
  if ((coverage.neverObservedSubjectCount ?? 0) > 0) {
    const count = coverage.neverObservedSubjectCount ?? 0;
    notes.push({
      key: "never-observed",
      text:
        count === 1
          ? t(
              "1 {{subject}} appears in the file but is never recorded above zero. Check whether it is a sentinel code or an empty checklist entry.",
              { subject: subjectNoun }
            )
          : t(
              "{{n}} {{subjects}} appear in the file but are never recorded above zero. Check whether any are sentinel codes or empty checklist entries.",
              { n: formatCount(count), subjects: subjectsNoun }
            ),
    });
  }

  const sitesLabel = (n: number) =>
    n === 1 ? t("1 site") : t("{{n}} sites", { n: formatCount(n) });

  const surveysDifferFromUnits =
    funnel.events > 0 &&
    funnel.replicates > 0 &&
    funnel.events !== funnel.replicates;

  const quantiles = coverage.subjectCoverageQuantiles;

  const dynamicZeroColumnLabel =
    coverage.explicitZeroRowCount > 0
      ? t("Counted as 0")
      : t("Filled as 0");

  return (
    <div>
      {/* Value distribution & setting impact */}
      <div className="space-y-3 border-b border-gray-200 bg-gray-50/50 px-4 py-3">
        {totalClassifiedRows > 0 && (
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
              <span className="font-medium text-gray-700">
                {t("Source row values")}
              </span>
              {!isDynamic && quantiles && (
                <span className="tabular-nums text-gray-500">
                  {t(
                    "Per-{{subject}} recorded median {{p50}} (IQR {{p25}} to {{p75}})",
                    {
                      subject: subjectNoun,
                      p50: formatShare(quantiles.p50),
                      p25: formatShare(quantiles.p25),
                      p75: formatShare(quantiles.p75),
                    }
                  )}
                </span>
              )}
            </div>

            <div
              className="flex h-2 w-full overflow-hidden rounded-full bg-gray-200"
              role="img"
              aria-label={t(
                "{{positive}} above zero, {{zeros}} explicit zeros, {{blanks}} blank",
                {
                  positive: shareOfRows(coverage.positiveRowCount),
                  zeros: shareOfRows(coverage.explicitZeroRowCount),
                  blanks: shareOfRows(coverage.explicitNullRowCount),
                }
              )}
            >
              {coverage.positiveRowCount > 0 && (
                <div
                  className="bg-blue-600"
                  style={{
                    width: `${Math.max(1, pct(coverage.positiveRowCount))}%`,
                  }}
                />
              )}
              {coverage.explicitZeroRowCount > 0 && (
                <div
                  className="bg-blue-200"
                  style={{
                    width: `${Math.max(1, pct(coverage.explicitZeroRowCount))}%`,
                  }}
                />
              )}
              {coverage.explicitNullRowCount > 0 && (
                <div
                  className="bg-gray-300"
                  style={{
                    width: `${Math.max(1, pct(coverage.explicitNullRowCount))}%`,
                  }}
                />
              )}
              {coverage.negativeRowCount > 0 && (
                <div
                  className="bg-amber-400"
                  style={{
                    width: `${Math.max(1, pct(coverage.negativeRowCount))}%`,
                  }}
                />
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-600">
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="h-2 w-2 rounded-full bg-blue-600"
                  aria-hidden="true"
                />
                <span>{t("Above zero")}</span>
                <span className="font-medium tabular-nums text-gray-900">
                  {formatCount(coverage.positiveRowCount)}
                </span>
                <span className="tabular-nums text-gray-400">
                  ({shareOfRows(coverage.positiveRowCount)})
                </span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="h-2 w-2 rounded-full bg-blue-200"
                  aria-hidden="true"
                />
                <span>{t("Explicit zeros")}</span>
                <span className="font-medium tabular-nums text-gray-900">
                  {formatCount(coverage.explicitZeroRowCount)}
                </span>
                <span className="tabular-nums text-gray-400">
                  ({shareOfRows(coverage.explicitZeroRowCount)})
                </span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="h-2 w-2 rounded-full bg-gray-300"
                  aria-hidden="true"
                />
                <span>{t("Blank")}</span>
                <span className="font-medium tabular-nums text-gray-900">
                  {formatCount(coverage.explicitNullRowCount)}
                </span>
                <span className="tabular-nums text-gray-400">
                  ({shareOfRows(coverage.explicitNullRowCount)})
                </span>
              </span>
              {coverage.negativeRowCount > 0 && (
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className="h-2 w-2 rounded-full bg-amber-400"
                    aria-hidden="true"
                  />
                  <span>{t("Below zero")}</span>
                  <span className="font-medium tabular-nums text-gray-900">
                    {formatCount(coverage.negativeRowCount)}
                  </span>
                  <span className="tabular-nums text-gray-400">
                    ({shareOfRows(coverage.negativeRowCount)})
                  </span>
                </span>
              )}
            </div>
          </div>
        )}

        <p className="text-xs text-gray-600">
          {!isDynamic
            ? t(
                "Only {{units}} with a non-blank row for a {{subject}} count in its average. Missing rows and blanks are treated as not surveyed (null).",
                { units, subject: subjectNoun }
              )
            : funnel.nullUnsurveyedPairs > 0
            ? t(
                "Every {{subject}} is assumed to be 0 wherever it has no row, across all {{units}}. Explicit blank rows ({{pairs}} {{unit}}–{{subject}} pairs) stay excluded as null.",
                {
                  units,
                  unit,
                  subject: subjectNoun,
                  pairs: formatCount(funnel.nullUnsurveyedPairs),
                }
              )
            : t(
                "Every {{subject}} is assumed to be 0 wherever it has no row, across all {{units}}.",
                { units, subject: subjectNoun }
              )}
        </p>

        {notes.length > 0 && (
          <ul className="space-y-1.5">
            {notes.map((note) => (
              <li
                key={note.key}
                className="flex items-start gap-2 rounded border border-amber-200 bg-amber-50/80 px-2.5 py-1.5 text-xs text-amber-900"
              >
                <span
                  className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500"
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1">
                  {note.text}
                  {note.goToCleaning && onGoToTab && (
                    <>
                      {" "}
                      <button
                        type="button"
                        onClick={() => onGoToTab("cleaning")}
                        className={linkButtonClassName}
                      >
                        {t("Open Data cleaning")}
                      </button>
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Per-subject coverage table */}
      {summaries.length > 0 && (
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 bg-white px-4 py-2">
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              {neverObservedCount > 0 || wideGapCount > 0 ? (
                <>
                  <button
                    type="button"
                    onClick={() => setFilter("all")}
                    className={`rounded-full px-2.5 py-0.5 font-medium transition-colors ${
                      filter === "all"
                        ? "bg-gray-900 text-white"
                        : "bg-gray-100 text-gray-700 hover:bg-gray-200"
                    }`}
                  >
                    {t("All ({{n}})", { n: formatCount(summaries.length) })}
                  </button>
                  {neverObservedCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setFilter("neverObserved")}
                      className={`rounded-full px-2.5 py-0.5 font-medium transition-colors ${
                        filter === "neverObserved"
                          ? "bg-amber-700 text-white"
                          : "bg-amber-50 text-amber-800 hover:bg-amber-100"
                      }`}
                    >
                      {t("Never observed ({{n}})", {
                        n: formatCount(neverObservedCount),
                      })}
                    </button>
                  )}
                  {wideGapCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setFilter("wideGap")}
                      className={`rounded-full px-2.5 py-0.5 font-medium transition-colors ${
                        filter === "wideGap"
                          ? "bg-primary-700 text-white"
                          : "bg-blue-50 text-blue-800 hover:bg-blue-100"
                      }`}
                    >
                      {isDynamic
                        ? t("Zero-filled beyond observed range ({{n}})", {
                            n: formatCount(wideGapCount),
                          })
                        : t("Surveyed wider than observed ({{n}})", {
                            n: formatCount(wideGapCount),
                          })}
                    </button>
                  )}
                </>
              ) : (
                <span className="font-medium text-gray-700">
                  {t("Coverage by {{subject}}", { subject: subjectNoun })}
                </span>
              )}
            </div>

            {summaries.length > PAGE_SIZE && (
              <div className="relative">
                <MagnifyingGlassIcon
                  className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t("Filter {{subjects}}…", {
                    subjects: subjectsNoun,
                  })}
                  className="w-44 rounded border border-gray-300 bg-white py-1 pl-7 pr-2 text-xs text-gray-900 placeholder-gray-400 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
                />
              </div>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className={tableClassName}>
              <thead className={tableHeadClassName}>
                <tr>
                  <th className={`${tableHeaderCellClassName} pl-4`}>
                    {sortHeader(
                      "subject",
                      subjectNoun.charAt(0).toUpperCase() + subjectNoun.slice(1)
                    )}
                  </th>
                  {isDynamic ? (
                    <>
                      <th className={tableHeaderCellClassName}>
                        {sortHeader("observed", t("Observed (>0)"))}
                      </th>
                      <th className={tableHeaderCellClassName}>
                        {sortHeader("surveyed", dynamicZeroColumnLabel)}
                      </th>
                    </>
                  ) : (
                    <>
                      <th className={tableHeaderCellClassName}>
                        {sortHeader(
                          "surveyed",
                          surveysDifferFromUnits
                            ? t("Surveyed (records)")
                            : t("Surveyed ({{units}})", { units })
                        )}
                      </th>
                      <th className={tableHeaderCellClassName}>
                        {sortHeader("observed", t("Observed (>0)"))}
                      </th>
                    </>
                  )}
                  {studySpan && (
                    <th
                      className={`${tableHeaderCellClassName} w-44 whitespace-nowrap pr-4`}
                    >
                      {sortHeader(
                        "rangeGap",
                        siteMatrix.orientation === "north-south"
                          ? t("Range (N → S)")
                          : t("Range (W → E)")
                      )}
                    </th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 bg-white text-xs">
                {pageItems.map((entry) => {
                  const neverObserved = entry.observedEvents === 0;
                  const detectionShare =
                    entry.surveyedEvents > 0
                      ? entry.observedEvents / entry.surveyedEvents
                      : 0;
                  const countedAsZero = Math.max(
                    0,
                    entry.surveyedEvents - entry.observedEvents
                  );
                  const zeroShare =
                    entry.surveyedEvents > 0
                      ? countedAsZero / entry.surveyedEvents
                      : 0;
                  const excludedBlanks = Math.max(
                    0,
                    funnel.events - entry.surveyedEvents
                  );
                  const otherSites = Math.max(
                    0,
                    entry.surveyedSites - entry.observedSites
                  );

                  const observedCell = (
                    <td className={`${tableCellClassName} whitespace-nowrap`}>
                      {neverObserved ? (
                        <span className="font-medium text-amber-700">
                          {t("Never")}
                        </span>
                      ) : (
                        <>
                          <span className="font-medium tabular-nums text-gray-900">
                            {formatShare(detectionShare)}
                          </span>{" "}
                          <span className="tabular-nums text-gray-500">
                            ({formatCount(entry.observedEvents)})
                          </span>
                          <div className="text-[11px] text-gray-400">
                            {sitesLabel(entry.observedSites)}
                          </div>
                        </>
                      )}
                    </td>
                  );

                  return (
                    <tr key={entry.subject} className="hover:bg-gray-50/70">
                      <td
                        className={`${tableCellClassName} pl-4 font-mono font-medium text-gray-900`}
                      >
                        {entry.subject}
                      </td>
                      {isDynamic ? (
                        <>
                          {observedCell}
                          <td
                            className={`${tableCellClassName} whitespace-nowrap`}
                          >
                            <span className="font-medium tabular-nums text-gray-900">
                              {formatShare(zeroShare)}
                            </span>{" "}
                            <span className="tabular-nums text-gray-500">
                              ({formatCount(countedAsZero)})
                            </span>
                            <div className="text-[11px] text-gray-400">
                              {excludedBlanks > 0
                                ? t("{{n}} blank excluded", {
                                    n: formatCount(excludedBlanks),
                                  })
                                : entry.observedSites === 0
                                ? t("all {{n}} sites assumed", {
                                    n: formatCount(entry.surveyedSites),
                                  })
                                : otherSites > 0
                                ? otherSites === 1
                                  ? t("+1 other site assumed")
                                  : t("+{{n}} other sites assumed", {
                                      n: formatCount(otherSites),
                                    })
                                : t("within observed sites")}
                            </div>
                          </td>
                        </>
                      ) : (
                        <>
                          <td
                            className={`${tableCellClassName} whitespace-nowrap`}
                          >
                            <span className="font-medium tabular-nums text-gray-900">
                              {formatShare(entry.surveyedEventShare)}
                            </span>{" "}
                            <span className="tabular-nums text-gray-500">
                              ({formatCount(entry.surveyedEvents)})
                            </span>
                            <div className="text-[11px] text-gray-400">
                              {sitesLabel(entry.surveyedSites)}
                            </div>
                          </td>
                          {observedCell}
                        </>
                      )}
                      {studySpan && (
                        <td className={`${tableCellClassName} pr-4`}>
                          <GeographicRangeBar
                            studySpan={studySpan}
                            sites={siteMatrix.sites}
                            occupancyKeys={coverage.siteOccupancyKeys}
                            surveyedOccupancy={entry.surveyedOccupancy}
                            observedOccupancy={entry.observedOccupancy}
                            surveyedSpan={entry.surveyedSpan}
                            observedSpan={entry.observedSpan}
                            orientation={siteMatrix.orientation}
                            assumed={isDynamic}
                            label={
                              isDynamic
                                ? t(
                                    "Hatched bar: where {{subject}} is assumed 0 across all sites. Dark bar: where it was observed above zero.",
                                    { subject: entry.subject }
                                  )
                                : t(
                                    "Light bar: where {{subject}} has recorded rows (including 0). Dark bar: where it was observed above zero.",
                                    { subject: entry.subject }
                                  )
                            }
                          />
                        </td>
                      )}
                    </tr>
                  );
                })}
                {pageItems.length === 0 && (
                  <tr>
                    <td
                      colSpan={studySpan ? 4 : 3}
                      className="px-4 py-5 text-center text-xs text-gray-500"
                    >
                      {t("No matching {{subjects}}.", {
                        subjects: subjectsNoun,
                      })}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {(studySpan ||
            totalPages > 1 ||
            coverage.subjectSummariesTruncated) && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-200 bg-gray-50/50 px-4 py-2 text-xs text-gray-600">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {studySpan &&
                  (isDynamic ? (
                    <>
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          style={assumedSwatchStyle}
                          className="inline-block h-2.5 w-4 rounded-sm border border-dashed border-gray-300 bg-gray-50"
                          aria-hidden="true"
                        />
                        <span>{t("Assumed 0 (all sites)")}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          className="inline-block h-2.5 w-4 rounded-sm bg-blue-600"
                          aria-hidden="true"
                        />
                        <span>{t("Observed (>0)")}</span>
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          className="inline-block h-2.5 w-4 rounded-sm bg-blue-200"
                          aria-hidden="true"
                        />
                        <span>{t("Surveyed (incl. 0)")}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          className="inline-block h-2.5 w-4 rounded-sm bg-blue-600"
                          aria-hidden="true"
                        />
                        <span>{t("Observed (>0)")}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          className="inline-block h-2.5 w-4 rounded-sm border border-gray-200 bg-gray-100"
                          aria-hidden="true"
                        />
                        <span>{t("Not listed (null)")}</span>
                      </span>
                    </>
                  ))}
                {coverage.subjectSummariesTruncated && (
                  <span className="text-gray-500">
                    {t("Showing top {{shown}} of {{total}}", {
                      shown: formatCount(summaries.length),
                      total: formatCount(coverage.distinctSubjects),
                    })}
                  </span>
                )}
              </div>

              {totalPages > 1 && (
                <div className="flex items-center gap-2">
                  <span className="tabular-nums text-gray-500">
                    {t("Page {{page}} of {{totalPages}}", {
                      page: formatCount(safePage + 1),
                      totalPages: formatCount(totalPages),
                    })}
                  </span>
                  <div className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      disabled={safePage === 0}
                      onClick={() => setPage((p) => Math.max(0, p - 1))}
                      className={pagerButtonClassName}
                    >
                      <ChevronLeftIcon className="h-3.5 w-3.5" />
                      <span>{t("Previous")}</span>
                    </button>
                    <button
                      type="button"
                      disabled={safePage >= totalPages - 1}
                      onClick={() =>
                        setPage((p) => Math.min(totalPages - 1, p + 1))
                      }
                      className={pagerButtonClassName}
                    >
                      <span>{t("Next")}</span>
                      <ChevronRightIcon className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
