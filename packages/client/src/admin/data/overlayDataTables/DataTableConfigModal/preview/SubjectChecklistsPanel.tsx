import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AuthoringCoverageSummary,
  AuthoringSubjectCoverageEntry,
} from "@seasketch/data-tables";

type QuickFilter = "all" | "neverObserved" | "wideSurveyLocalSeen";
type SortField = "subject" | "surveyedEvents" | "observedEvents" | "rangeGap";

export default function SubjectChecklistsPanel({
  summary,
  unitPlural,
  onMarkAsEmptySurveyCode,
  onExcludeSubjectCode,
}: {
  summary: AuthoringCoverageSummary;
  unitPlural: string;
  onMarkAsEmptySurveyCode?: (code: string) => void;
  onExcludeSubjectCode?: (code: string) => void;
}) {
  const { t } = useTranslation("admin:data");
  const [filter, setFilter] = useState<QuickFilter>("all");
  const [search, setSearch] = useState("");
  const [sortField, setSortField] = useState<SortField>("observedEvents");
  const [sortAsc, setSortAsc] = useState(true);

  const { coverage, siteMatrix } = summary;
  const subjects = useMemo(
    () => coverage.subjectSummaries ?? [],
    [coverage.subjectSummaries]
  );

  // Overall study geographic span along primary axis (for Geographic Range Bars)
  const studySpan = useMemo(() => {
    let min = Infinity;
    let max = -Infinity;
    for (const s of siteMatrix.sites) {
      if (!s.matchedInOverlay) continue;
      const coord =
        siteMatrix.orientation === "north-south" ? s.lat : s.lon;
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
    () => subjects.filter((s) => s.observedEvents === 0).length,
    [subjects]
  );

  const isWideSurveyLocalSeen = (entry: AuthoringSubjectCoverageEntry) => {
    if (entry.observedEvents === 0) return false;
    if (entry.surveyedSpan && entry.observedSpan) {
      const survWidth = Math.max(
        0.001,
        entry.surveyedSpan.max - entry.surveyedSpan.min
      );
      const obsWidth = Math.max(
        0,
        entry.observedSpan.max - entry.observedSpan.min
      );
      if (survWidth > obsWidth * 1.5 && survWidth - obsWidth > 1.0) {
        return true;
      }
    }
    return (
      entry.surveyedSites >= 10 &&
      entry.observedSites > 0 &&
      entry.surveyedSites >= entry.observedSites * 2.5
    );
  };

  const wideLocalCount = useMemo(
    () => subjects.filter(isWideSurveyLocalSeen).length,
    [subjects]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return subjects
      .filter((s) => {
        if (filter === "neverObserved" && s.observedEvents > 0) return false;
        if (filter === "wideSurveyLocalSeen" && !isWideSurveyLocalSeen(s)) {
          return false;
        }
        if (q && !s.subject.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => {
        let cmp = 0;
        if (sortField === "subject") {
          cmp = a.subject.localeCompare(b.subject);
        } else if (sortField === "surveyedEvents") {
          cmp = a.surveyedEvents - b.surveyedEvents;
        } else if (sortField === "observedEvents") {
          cmp = a.observedEvents - b.observedEvents;
        } else {
          const gapA = a.surveyedSites - a.observedSites;
          const gapB = b.surveyedSites - b.observedSites;
          cmp = gapA - gapB;
        }
        return sortAsc ? cmp : -cmp;
      });
  }, [subjects, filter, search, sortField, sortAsc]);

  const toggleSort = (field: SortField) => {
    if (sortField === field) {
      setSortAsc((prev) => !prev);
    } else {
      setSortField(field);
      setSortAsc(field === "subject");
    }
  };

  if (coverage.distinctSubjects === 0) {
    return null;
  }

  const eventsDifferFromReplicates =
    summary.funnel.events > 0 &&
    summary.funnel.replicates > 0 &&
    summary.funnel.events !== summary.funnel.replicates;

  return (
    <div className="rounded-lg border border-gray-200 bg-white p-3 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-xs font-semibold text-gray-900">
            {t("Species & Subject Checklists")}
          </h4>
          <p className="text-[11px] text-gray-500">
            {t(
              "Compare where each species is counted as looked-for versus where it was actually seen. Helps catch statewide zero-fills or leftover empty-survey codes."
            )}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          {eventsDifferFromReplicates && (
            <span
              className="rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-medium text-blue-800"
              title={t(
                "Checklist coverage is counted per distinct survey record ({{events}}), which can exceed grouped {{unit}} ({{replicates}}) when additional columns vary within a sampling unit.",
                {
                  events: summary.funnel.events.toLocaleString(),
                  replicates: summary.funnel.replicates.toLocaleString(),
                  unit: unitPlural,
                }
              )}
            >
              {t("{{events}} survey records", {
                events: summary.funnel.events.toLocaleString(),
              })}
            </span>
          )}
          <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-[11px] font-medium text-gray-700">
            {t("{{count}} distinct species/subjects", {
              count: coverage.distinctSubjects,
            })}
          </span>
        </div>
      </div>

      {/* Quick-filter pills + search */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <FilterPill
            active={filter === "all"}
            onClick={() => setFilter("all")}
            label={t("All ({{count}})", { count: subjects.length })}
          />
          <FilterPill
            active={filter === "neverObserved"}
            onClick={() => setFilter("neverObserved")}
            label={t("Never observed ({{count}})", {
              count: neverObservedCount,
            })}
            highlight={neverObservedCount > 0}
          />
          <FilterPill
            active={filter === "wideSurveyLocalSeen"}
            onClick={() => setFilter("wideSurveyLocalSeen")}
            label={t("Surveyed widely, seen locally ({{count}})", {
              count: wideLocalCount,
            })}
            highlight={wideLocalCount > 0}
          />
        </div>
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t("Filter species or code…")}
          className="rounded-md border-gray-300 text-xs py-1 px-2 w-48"
        />
      </div>

      {/* Sortable checklist table */}
      <div className="max-h-72 overflow-y-auto border border-gray-200 rounded-md">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-gray-50 border-b border-gray-200 text-[11px] text-gray-600">
            <tr>
              <th className="py-1.5 px-2.5">
                <button
                  type="button"
                  onClick={() => toggleSort("subject")}
                  className="font-semibold hover:text-gray-900"
                >
                  {t("Species / Subject")}
                </button>
              </th>
              <th className="py-1.5 px-2">
                <button
                  type="button"
                  onClick={() => toggleSort("surveyedEvents")}
                  className="font-semibold hover:text-gray-900"
                >
                  {t("Looked for in")}
                </button>
              </th>
              <th className="py-1.5 px-2">
                <button
                  type="button"
                  onClick={() => toggleSort("observedEvents")}
                  className="font-semibold hover:text-gray-900"
                >
                  {t("Seen in")}
                </button>
              </th>
              {studySpan && (
                <th className="py-1.5 px-2.5 w-44">
                  <button
                    type="button"
                    onClick={() => toggleSort("rangeGap")}
                    className="font-semibold hover:text-gray-900"
                  >
                    {siteMatrix.orientation === "north-south"
                      ? t("Geographic range (N → S)")
                      : t("Geographic range (W → E)")}
                  </button>
                </th>
              )}
              {(onMarkAsEmptySurveyCode || onExcludeSubjectCode) && (
                <th className="py-1.5 px-2 text-right">{t("Actions")}</th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {filtered.slice(0, 150).map((entry) => {
              const isNever = entry.observedEvents === 0;
              return (
                <tr
                  key={entry.subject}
                  className={isNever ? "bg-amber-50/40" : "hover:bg-gray-50"}
                >
                  <td className="py-1.5 px-2.5 font-mono font-medium text-gray-900">
                    {entry.subject}
                  </td>
                  <td className="py-1.5 px-2 tabular-nums text-gray-700">
                    {entry.surveyedEvents.toLocaleString()}{" "}
                    <span className="text-gray-400">
                      {entry.surveyedSites === 1
                        ? t("({{pct}}% · 1 site)", {
                            pct: Math.round(entry.surveyedEventShare * 100),
                          })
                        : t("({{pct}}% · {{sites}} sites)", {
                            pct: Math.round(entry.surveyedEventShare * 100),
                            sites: entry.surveyedSites,
                          })}
                    </span>
                  </td>
                  <td className="py-1.5 px-2 tabular-nums">
                    {isNever ? (
                      <span className="inline-flex rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-900">
                        {t("Never observed")}
                      </span>
                    ) : (
                      <span className="text-gray-800">
                        {entry.observedEvents.toLocaleString()}{" "}
                        <span className="text-gray-400">
                          {entry.observedSites === 1
                            ? t("(1 site)")
                            : t("({{sites}} sites)", {
                                sites: entry.observedSites,
                              })}
                        </span>
                      </span>
                    )}
                  </td>
                  {studySpan && (
                    <td className="py-1.5 px-2.5">
                      <GeographicRangeBar
                        studySpan={studySpan}
                        surveyedSpan={entry.surveyedSpan}
                        observedSpan={entry.observedSpan}
                        orientation={siteMatrix.orientation}
                      />
                    </td>
                  )}
                  {(onMarkAsEmptySurveyCode || onExcludeSubjectCode) && (
                    <td className="py-1.5 px-2 text-right whitespace-nowrap space-x-1">
                      {isNever && onMarkAsEmptySurveyCode && (
                        <button
                          type="button"
                          onClick={() => onMarkAsEmptySurveyCode(entry.subject)}
                          className="rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-800 hover:bg-blue-100"
                        >
                          {t("Empty-survey code")}
                        </button>
                      )}
                      {onExcludeSubjectCode && (
                        <button
                          type="button"
                          onClick={() => onExcludeSubjectCode(entry.subject)}
                          className="rounded border border-gray-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-gray-700 hover:bg-gray-100"
                        >
                          {t("Exclude")}
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
            {filtered.length === 0 && (
              <tr>
                <td
                  colSpan={5}
                  className="py-4 text-center text-xs text-gray-400"
                >
                  {t("No species or subjects match this filter.")}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {coverage.subjectSummariesTruncated && (
        <div className="text-[11px] text-gray-400">
          {t("Showing top {{shown}} of {{total}} distinct species/subjects.", {
            shown: subjects.length,
            total: coverage.distinctSubjects,
          })}
        </div>
      )}
    </div>
  );
}

function FilterPill({
  active,
  onClick,
  label,
  highlight,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  highlight?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium border transition-colors ${
        active
          ? "border-blue-600 bg-blue-600 text-white"
          : highlight
            ? "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
            : "border-gray-200 bg-gray-50 text-gray-700 hover:bg-gray-100"
      }`}
    >
      {label}
    </button>
  );
}

function GeographicRangeBar({
  studySpan,
  surveyedSpan,
  observedSpan,
  orientation,
}: {
  studySpan: { min: number; max: number; span: number };
  surveyedSpan?: { min: number; max: number } | null;
  observedSpan?: { min: number; max: number } | null;
  orientation: "north-south" | "west-east";
}) {
  const { t } = useTranslation("admin:data");
  const toPct = (span: { min: number; max: number }) => {
    if (orientation === "north-south") {
      // North (max lat) on left (0%), South (min lat) on right (100%)
      const left = ((studySpan.max - span.max) / studySpan.span) * 100;
      const right = ((studySpan.max - span.min) / studySpan.span) * 100;
      return {
        left: Math.max(0, Math.min(100, left)),
        width: Math.max(2, Math.min(100, right - left)),
      };
    }
    const left = ((span.min - studySpan.min) / studySpan.span) * 100;
    const right = ((span.max - studySpan.min) / studySpan.span) * 100;
    return {
      left: Math.max(0, Math.min(100, left)),
      width: Math.max(2, Math.min(100, right - left)),
    };
  };

  const surv = surveyedSpan ? toPct(surveyedSpan) : null;
  const obs = observedSpan ? toPct(observedSpan) : null;

  return (
    <div
      className="relative h-3 w-full rounded bg-gray-100 overflow-hidden"
      title={t("Light bar: looked-for range · Dark bar: actually observed range")}
    >
      {surv && (
        <div
          style={{ left: `${surv.left}%`, width: `${surv.width}%` }}
          className="absolute top-0.5 bottom-0.5 rounded-sm bg-blue-200"
        />
      )}
      {obs && (
        <div
          style={{ left: `${obs.left}%`, width: `${obs.width}%` }}
          className="absolute top-0.5 bottom-0.5 rounded-sm bg-blue-600"
        />
      )}
    </div>
  );
}
