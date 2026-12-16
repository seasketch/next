import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AuthoringCoverageSummary,
  AuthoringSubjectCoverageEntry,
} from "@seasketch/data-tables";
import {
  inputClassName,
  linkButtonClassName,
  tableCellClassName,
  tableClassName,
  tableHeadClassName,
  tableHeaderCellClassName,
  tableWrapperClassName,
} from "../components/fieldStyles";
import { formatCount, formatShare } from "../previewInsights";
import GeographicRangeBar from "./GeographicRangeBar";

type QuickFilter = "all" | "neverRecorded" | "lookedForWidely";
type SortField = "species" | "lookedFor" | "recorded" | "rangeGap";

/** Rows shown before the admin asks for the full list. */
const INITIAL_ROWS = 12;

/** Looked for across a much wider area, or many more sites, than it was ever recorded in. */
function isLookedForWidely(entry: AuthoringSubjectCoverageEntry): boolean {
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

/**
 * Every species in the table: where it is treated as looked for, and where
 * it was recorded above zero. Helps spot placeholder codes and zeros filled
 * in outside the area where a species was looked for.
 */
export default function SpeciesChecklistPanel({
  summary,
  unit,
  units,
  onMarkAsNothingSeenCode,
  onLeaveOutSpecies,
}: {
  summary: AuthoringCoverageSummary;
  unit: string;
  units: string;
  onMarkAsNothingSeenCode?: (code: string) => void;
  onLeaveOutSpecies?: (code: string) => void;
}) {
  const { t } = useTranslation("admin:data");
  const [filter, setFilter] = useState<QuickFilter>("all");
  const [search, setSearch] = useState("");
  const [sortField, setSortField] = useState<SortField>("recorded");
  const [sortAscending, setSortAscending] = useState(true);
  const [showAll, setShowAll] = useState(false);

  const { coverage, siteMatrix, funnel } = summary;
  const species = useMemo(
    () => coverage.subjectSummaries ?? [],
    [coverage.subjectSummaries]
  );

  // Extent of the study area along its long axis, for the range bars.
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

  const neverRecordedCount = useMemo(
    () => species.filter((s) => s.observedEvents === 0).length,
    [species]
  );
  const lookedForWidelyCount = useMemo(
    () => species.filter(isLookedForWidely).length,
    [species]
  );

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return species
      .filter((s) => {
        if (filter === "neverRecorded" && s.observedEvents > 0) return false;
        if (filter === "lookedForWidely" && !isLookedForWidely(s)) {
          return false;
        }
        if (query && !s.subject.toLowerCase().includes(query)) return false;
        return true;
      })
      .sort((a, b) => {
        let cmp = 0;
        if (sortField === "species") {
          cmp = a.subject.localeCompare(b.subject);
        } else if (sortField === "lookedFor") {
          cmp = a.surveyedEvents - b.surveyedEvents;
        } else if (sortField === "recorded") {
          cmp = a.observedEvents - b.observedEvents;
        } else {
          cmp =
            a.surveyedSites -
            a.observedSites -
            (b.surveyedSites - b.observedSites);
        }
        return sortAscending ? cmp : -cmp;
      });
  }, [species, filter, search, sortField, sortAscending]);

  if (coverage.distinctSubjects === 0) {
    return null;
  }

  const toggleSort = (field: SortField) => {
    if (sortField === field) {
      setSortAscending((prev) => !prev);
    } else {
      setSortField(field);
      setSortAscending(field === "species");
    }
  };

  const sortButton = (field: SortField, label: string) => (
    <button
      type="button"
      onClick={() => toggleSort(field)}
      className="inline-flex items-center gap-1 font-medium hover:text-gray-900"
    >
      <span>{label}</span>
      {sortField === field && (
        <span aria-hidden="true">{sortAscending ? "↑" : "↓"}</span>
      )}
    </button>
  );

  const filterButton = (id: QuickFilter, label: string) => (
    <button
      key={id}
      type="button"
      aria-pressed={filter === id}
      onClick={() => {
        setFilter(id);
        setShowAll(false);
      }}
      className={`rounded-md border px-3 py-2 text-sm font-medium transition ${
        filter === id
          ? "border-primary-500 bg-primary-50 text-primary-800"
          : "border-gray-200 bg-white text-gray-700 hover:border-gray-300 hover:bg-gray-50"
      }`}
    >
      {label}
    </button>
  );

  const visible = showAll ? filtered : filtered.slice(0, INITIAL_ROWS);
  const hasActions = Boolean(onMarkAsNothingSeenCode || onLeaveOutSpecies);
  const columnCount = 3 + (studySpan ? 1 : 0) + (hasActions ? 1 : 0);
  const surveysDifferFromUnits =
    funnel.events > 0 &&
    funnel.replicates > 0 &&
    funnel.events !== funnel.replicates;

  const sitesLabel = (sites: number) =>
    sites === 1
      ? t("1 site")
      : t("{{sites}} sites", { sites: formatCount(sites) });

  return (
    <div className="space-y-3">
      <div className="max-w-3xl">
        <h4 className="text-sm font-semibold text-gray-900">
          {t("Species in this table")}
        </h4>
        <p className="mt-1 text-sm text-gray-500">
          {t(
            "Where each species is treated as looked for, next to where it was recorded above zero. Species never recorded may be placeholder codes. Species looked for far beyond where they were recorded may have had zeros filled in where nobody looked."
          )}
        </p>
        {surveysDifferFromUnits && (
          <p className="mt-1 text-sm text-gray-500">
            {t(
              "Percentages here are of the {{events}} observation records in the file rather than its {{replicates}} {{units}}, because some columns change value within a {{unit}}. See the Sampling Units and Calculation Settings tab.",
              {
                events: formatCount(funnel.events),
                replicates: formatCount(funnel.replicates),
                units,
                unit,
              }
            )}
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {filterButton(
            "all",
            t("All ({{n}})", { n: formatCount(species.length) })
          )}
          {filterButton(
            "neverRecorded",
            t("Never recorded ({{n}})", {
              n: formatCount(neverRecordedCount),
            })
          )}
          {filterButton(
            "lookedForWidely",
            t("Looked for far beyond where recorded ({{n}})", {
              n: formatCount(lookedForWidelyCount),
            })
          )}
        </div>
        <input
          type="search"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setShowAll(false);
          }}
          aria-label={t("Find a species")}
          placeholder={t("Find a species…")}
          className={`${inputClassName} !w-56`}
        />
      </div>

      <div className={tableWrapperClassName}>
        <table className={tableClassName}>
          <thead className={tableHeadClassName}>
            <tr>
              <th className={tableHeaderCellClassName}>
                {sortButton("species", t("Species"))}
              </th>
              <th className={tableHeaderCellClassName}>
                {sortButton("lookedFor", t("Treated as looked for"))}
              </th>
              <th className={tableHeaderCellClassName}>
                {sortButton("recorded", t("Recorded above zero"))}
              </th>
              {studySpan && (
                <th className={`${tableHeaderCellClassName} w-48`}>
                  {sortButton(
                    "rangeGap",
                    siteMatrix.orientation === "north-south"
                      ? t("Range, north to south")
                      : t("Range, west to east")
                  )}
                </th>
              )}
              {hasActions && (
                <th className={`${tableHeaderCellClassName} text-right`}>
                  {t("If this is not a species")}
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 bg-white">
            {visible.map((entry) => {
              const neverRecorded = entry.observedEvents === 0;
              const recordedShare =
                entry.surveyedEvents > 0
                  ? entry.observedEvents / entry.surveyedEvents
                  : 0;
              return (
                <tr key={entry.subject}>
                  <td
                    className={`${tableCellClassName} break-words font-mono text-gray-900`}
                  >
                    {entry.subject}
                  </td>
                  <td className={`${tableCellClassName} whitespace-nowrap`}>
                    <div className="text-gray-900">
                      {surveysDifferFromUnits
                        ? t("{{share}} of observation records", {
                            share: formatShare(entry.surveyedEventShare),
                          })
                        : t("{{share}} of {{units}}", {
                            share: formatShare(entry.surveyedEventShare),
                            units,
                          })}
                    </div>
                    <div className="text-gray-500">
                      {sitesLabel(entry.surveyedSites)}
                    </div>
                  </td>
                  <td className={`${tableCellClassName} whitespace-nowrap`}>
                    {neverRecorded ? (
                      <span className="font-medium text-amber-700">
                        {t("Never")}
                      </span>
                    ) : (
                      <>
                        <div className="text-gray-900">
                          {t("{{share}} of those", {
                            share: formatShare(recordedShare),
                          })}
                        </div>
                        <div className="text-gray-500">
                          {sitesLabel(entry.observedSites)}
                        </div>
                      </>
                    )}
                  </td>
                  {studySpan && (
                    <td className={tableCellClassName}>
                      <GeographicRangeBar
                        studySpan={studySpan}
                        surveyedSpan={entry.surveyedSpan}
                        observedSpan={entry.observedSpan}
                        orientation={siteMatrix.orientation}
                        label={t(
                          "The light bar shows where {{species}} is treated as looked for. The dark bar shows where it was recorded above zero.",
                          { species: entry.subject }
                        )}
                      />
                    </td>
                  )}
                  {hasActions && (
                    <td
                      className={`${tableCellClassName} whitespace-nowrap text-right`}
                    >
                      <span className="inline-flex items-center gap-4">
                        {neverRecorded && onMarkAsNothingSeenCode && (
                          <button
                            type="button"
                            onClick={() =>
                              onMarkAsNothingSeenCode(entry.subject)
                            }
                            className={linkButtonClassName}
                          >
                            {t("Means nothing was seen")}
                          </button>
                        )}
                        {onLeaveOutSpecies && (
                          <button
                            type="button"
                            onClick={() => onLeaveOutSpecies(entry.subject)}
                            className={linkButtonClassName}
                          >
                            {t("Leave its rows out")}
                          </button>
                        )}
                      </span>
                    </td>
                  )}
                </tr>
              );
            })}
            {filtered.length === 0 && (
              <tr>
                <td
                  colSpan={columnCount}
                  className="px-3 py-6 text-center text-sm text-gray-500"
                >
                  {t("No species match.")}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-gray-500">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {studySpan && (
            <>
              <span className="inline-flex items-center gap-2">
                <span className="inline-block h-3 w-6 rounded-sm bg-blue-200" />
                {t("Treated as looked for")}
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="inline-block h-3 w-6 rounded-sm bg-blue-600" />
                {t("Recorded above zero")}
              </span>
            </>
          )}
          {coverage.subjectSummariesTruncated && (
            <span>
              {t(
                "Only {{shown}} of {{total}} species are listed, those most likely to need attention first.",
                {
                  shown: formatCount(species.length),
                  total: formatCount(coverage.distinctSubjects),
                }
              )}
            </span>
          )}
        </div>
        {filtered.length > INITIAL_ROWS && (
          <button
            type="button"
            onClick={() => setShowAll((prev) => !prev)}
            className={linkButtonClassName}
          >
            {showAll
              ? t("Show fewer")
              : t("Show all {{n}}", {
                  n: formatCount(filtered.length),
                })}
          </button>
        )}
      </div>
    </div>
  );
}
