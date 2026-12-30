import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CaretSortIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  MagnifyingGlassIcon,
} from "@radix-ui/react-icons";
import { AuthoringCoverageSummary } from "@seasketch/data-tables";
import { OrganismCatalogRow } from "@seasketch/geostats-types";
import INaturalistThumbnail from "../../../../../components/INaturalistThumbnail/INaturalistThumbnail";
import { OrganismPreviewRow } from "../../OrganismPreviewList";
import {
  emptyStateClassName,
  tableHeadClassName,
} from "../components/fieldStyles";
import { formatCount, formatShare } from "../previewInsights";
import GeographicRangeBar from "./GeographicRangeBar";
import {
  compareSubjects,
  subjectCoverage,
  SubjectRow,
  SubjectSort,
  subjectStudySpan,
} from "./subjectCoverage";

const filters = {
  all: () => true,
  empty: (row: SubjectRow) => !row.eligible,
  none: (row: SubjectRow) => row.eligible > 0 && !row.recorded,
  sparse: (row: SubjectRow) => row.share !== null && row.share <= 0.1,
  singleSite: (row: SubjectRow) => row.sites === 1,
};

export default function SpeciesChecklistPanel({
  summary,
  catalog,
  unit,
  units,
  subjectNoun,
  subjectsNoun,
  subjectColumn,
  onMarkAsNothingSeenCode,
  onLeaveOutSpecies,
}: {
  summary: AuthoringCoverageSummary;
  catalog?: ReadonlyMap<string, OrganismCatalogRow>;
  unit: string;
  units: string;
  subjectNoun: string;
  subjectsNoun: string;
  subjectColumn: string;
  onMarkAsNothingSeenCode?: (code: string) => void;
  onLeaveOutSpecies?: (code: string) => void;
}) {
  const { t } = useTranslation("admin:data");
  const [filter, setFilter] = useState<keyof typeof filters>("all");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<SubjectSort>("sites");
  const [ascending, setAscending] = useState(false);
  const scrollport = useRef<HTMLDivElement>(null);
  const details = useRef<HTMLTableRowElement>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const { coverage, funnel, siteMatrix } = summary;
  const { dynamic, mean, nonzeroOnly, showBreakdown, rows } = useMemo(
    () => subjectCoverage(summary, catalog),
    [summary, catalog]
  );
  const studySpan = useMemo(() => subjectStudySpan(siteMatrix), [siteMatrix]);
  const matches = useMemo(() => {
    const query = search.trim().toLowerCase();
    return rows
      .filter((row) => filters[filter](row) && row.searchText.includes(query))
      .sort((a, b) => compareSubjects(a, b, sort, ascending));
  }, [rows, filter, search, sort, ascending]);
  const resetList = () => {
    setExpanded(null);
    if (scrollport.current) scrollport.current.scrollTop = 0;
  };
  // Reveal newly opened details without scrolling the modal or moving the
  // selected row behind the sticky header on shorter screens.
  useLayoutEffect(() => {
    const el = scrollport.current;
    const detail = details.current;
    const row = detail?.previousElementSibling;
    if (!el || !detail || !row) return;
    const top = el.getBoundingClientRect().top + el.clientTop;
    const header = detail.closest("table")?.tHead?.offsetHeight ?? 0;
    const overflow =
      detail.getBoundingClientRect().bottom - top - el.clientHeight;
    el.scrollTop += Math.min(
      row.getBoundingClientRect().top - top - header,
      Math.max(0, overflow)
    );
  }, [expanded]);

  if (!rows.length) {
    return (
      <p className={emptyStateClassName}>
        {coverage.distinctSubjects
          ? t("Coverage by {{subject}} is unavailable for this preview.", {
              subject: subjectNoun,
            })
          : t("No {{subjects}} remain after applying these settings.", {
              subjects: subjectsNoun,
            })}
      </p>
    );
  }

  const split = funnel.events !== funnel.replicates;
  const total = formatCount(funnel.events);
  const sample = split ? t("events") : units;
  const subjectCount = coverage.distinctSubjects;
  const recordedLabel = nonzeroOnly
    ? t("Nonzero")
    : mean
    ? t("Measured")
    : t("Retained");
  const shareLabel = showBreakdown ? recordedLabel : t("Included");
  const showRange = studySpan && rows.some((row) => row.span || row.fileSpan);
  const enriched = rows.some(
    (row) =>
      row.label !== row.subject || row.taxon?.inat_taxon_id || row.scientific
  );
  const numberWidth = enriched ? "w-[10%]" : "w-[12%]";
  const showFileSites = !dynamic && showBreakdown;
  const hasFoldedZeros = funnel.foldedZeroRows > 0;
  const remainderLabel = mean
    ? t("Missing")
    : !dynamic
    ? t("Zero only")
    : hasFoldedZeros
    ? t("As zero")
    : t("Assumed 0");
  const countColumns = 5 + (showBreakdown ? 1 : 0) + (showRange ? 1 : 0);
  const filterButton = (id: keyof typeof filters, label: string) => {
    const n = rows.filter(filters[id]).length;
    if (id !== "all" && filter !== id && (!n || n === rows.length)) return null;
    return (
      <button
        type="button"
        aria-pressed={id === filter}
        onClick={() => {
          setFilter(id);
          resetList();
        }}
        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium ${
          id === filter
            ? "bg-gray-800 text-white"
            : "bg-gray-100 text-gray-700 hover:bg-gray-200"
        }`}
      >
        {label}
        <span className="tabular-nums opacity-75">{formatCount(n)}</span>
      </button>
    );
  };
  const header = (field: SubjectSort, label: string, width: string) => {
    const active = sort === field;
    const Icon = !active
      ? CaretSortIcon
      : ascending
      ? ArrowUpIcon
      : ArrowDownIcon;
    return (
      <th
        scope="col"
        aria-sort={!active ? "none" : ascending ? "ascending" : "descending"}
        className={`px-2 py-2 font-medium ${width}`}
      >
        <button
          type="button"
          className={`inline-flex items-center gap-0.5 hover:text-gray-900 ${
            active ? "text-primary-700" : "text-gray-600"
          }`}
          onClick={() => {
            setSort(field);
            setAscending(active ? !ascending : field === "subject");
            resetList();
          }}
        >
          {label}
          <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        </button>
      </th>
    );
  };

  return (
    <section className="flex min-h-0 flex-col gap-2 text-xs leading-5 text-gray-600 md:flex-1">
      <div className="space-y-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h4
            className="min-w-0 break-words text-sm font-medium text-gray-900"
            role="status"
          >
            {matches.length !== rows.length
              ? t("{{matched}} of {{n}} {{subjects}} in {{column}}", {
                  matched: formatCount(matches.length),
                  n: formatCount(rows.length),
                  subjects: subjectsNoun,
                  column: subjectColumn,
                })
              : t("{{n}} {{subjects}} in {{column}}", {
                  n: formatCount(subjectCount),
                  subjects: subjectCount === 1 ? subjectNoun : subjectsNoun,
                  column: subjectColumn,
                })}
          </h4>
          <span className="font-medium tabular-nums text-gray-700">
            {split
              ? t("{{events}} events across {{n}} {{units}}", {
                  events: total,
                  n: formatCount(funnel.replicates),
                  units: funnel.replicates === 1 ? unit : units,
                })
              : t("{{total}} {{sample}}", {
                  total,
                  sample: funnel.events === 1 ? unit : units,
                })}
          </span>
        </div>
        <p>
          {dynamic
            ? mean
              ? t(
                  "Missing rows are eligible, but only {{units}} with a measurement contribute to the mean. Blank-only entries stay excluded.",
                  { units }
                )
              : t(
                  "Missing rows count as zero. This can pull averages toward zero if a {{subject}} was not measured everywhere. Blank-only entries stay excluded.",
                  { subject: subjectNoun }
                )
            : t(
                "Only {{sample}} with a value for that {{subject}} count, including written zeros. If the file omits zeros, the sample may be too small.",
                { sample, subject: subjectNoun }
              )}{" "}
          {dynamic &&
            hasFoldedZeros &&
            t(
              "The zero count can include both written and assumed zeros; this preview cannot separate them."
            )}{" "}
          {split &&
            t("Counts below are events before grouping by {{unit}}.", { unit })}
        </p>
        {!nonzeroOnly && (
          <p>
            {mean
              ? t(
                  "Measurements include written zeros. Nonzero counts are unavailable."
                )
              : t(
                  "Retained values include nonzero readings and rows mixing zeros with blanks. Nonzero counts are unavailable."
                )}
          </p>
        )}
        {coverage.subjectSummariesTruncated && (
          <p className="text-amber-800">
            {t(
              "Search, filters and sorting cover only the {{n}} {{subjects}} returned for review.",
              {
                n: formatCount(rows.length),
                subjects: subjectsNoun,
              }
            )}
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {filterButton("all", t("All"))}
          {filterButton("empty", t("No sample"))}
          {filterButton(
            "none",
            nonzeroOnly
              ? t("No nonzero values")
              : mean
              ? t("No measurements")
              : t("None retained")
          )}
          {filterButton("sparse", t("{{label}} ≤10%", { label: shareLabel }))}
          {filterButton(
            "singleSite",
            t("{{label}} at one site", { label: recordedLabel })
          )}
        </div>
        <div className="relative">
          <MagnifyingGlassIcon
            aria-hidden="true"
            className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-gray-400"
          />
          <input
            type="search"
            aria-label={t("Search {{subjects}}", { subjects: subjectsNoun })}
            placeholder={
              enriched
                ? t("Search names or codes…")
                : t("Search {{subjects}}…", { subjects: subjectsNoun })
            }
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              resetList();
            }}
            className="w-48 rounded-md border border-gray-300 py-1.5 pl-7 pr-2 text-xs text-gray-900 focus:border-primary-500 focus:ring-1 focus:ring-primary-500"
          />
        </div>
      </div>

      <div
        ref={scrollport}
        tabIndex={0}
        role="region"
        aria-label={t("Coverage by {{subject}}", { subject: subjectNoun })}
        className="min-h-0 max-h-[55vh] scroll-pt-10 overflow-auto overscroll-contain rounded-md border border-gray-200 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500 md:max-h-none md:flex-1"
      >
        <table
          className={`w-full table-fixed text-right tabular-nums ${
            enriched ? "min-w-[860px]" : "min-w-[740px]"
          }`}
        >
          <thead
            className={`${tableHeadClassName} sticky top-0 z-20 shadow-sm`}
          >
            <tr>
              {header(
                "subject",
                subjectNoun.charAt(0).toUpperCase() + subjectNoun.slice(1),
                "text-left"
              )}
              {header(
                "eligible",
                dynamic && mean ? t("Eligible") : t("Included"),
                numberWidth
              )}
              {showBreakdown ? (
                <>
                  {header("recorded", recordedLabel, numberWidth)}
                  {header("remainder", remainderLabel, numberWidth)}
                </>
              ) : (
                header("excluded", t("Excluded"), numberWidth)
              )}
              {header(
                "share",
                t("{{label}} %", { label: shareLabel }),
                "w-[14%]"
              )}
              {header(
                "sites",
                showFileSites
                  ? t("Sites")
                  : t("{{label}} sites", { label: recordedLabel }),
                "w-[12%]"
              )}
              {showRange && (
                <th
                  scope="col"
                  className={`px-3 py-2 text-left font-medium text-gray-600 ${
                    enriched ? "w-[14%]" : "w-40"
                  }`}
                >
                  {siteMatrix.orientation === "north-south"
                    ? t("North → South")
                    : t("West → East")}
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 bg-white text-gray-800">
            {matches.map((row) => {
              const open = expanded === row.subject;
              const Toggle = open ? ChevronDownIcon : ChevronRightIcon;
              const showValue =
                row.subject !== row.label && row.subject !== row.scientific;
              const showScientific =
                row.scientific && row.scientific !== row.label;
              return (
                <Fragment key={row.subject}>
                  <tr className={open ? "bg-gray-50" : "hover:bg-gray-50/70"}>
                    <th
                      scope="row"
                      className="px-2 text-left font-medium text-gray-900"
                    >
                      <button
                        type="button"
                        aria-expanded={open}
                        title={Array.from(
                          new Set([row.label, row.scientific, row.subject])
                        )
                          .filter(Boolean)
                          .join(" · ")}
                        onClick={() => setExpanded(open ? null : row.subject)}
                        className="flex w-full items-center gap-1.5 py-2 text-left hover:text-primary-700"
                      >
                        <Toggle
                          aria-hidden="true"
                          className="shrink-0 text-gray-400"
                        />
                        {row.taxon?.inat_taxon_id ? (
                          <INaturalistThumbnail
                            sourceId={row.taxon.inat_taxon_id}
                            lazy
                            size="sm"
                            className="!h-8 !w-8"
                          />
                        ) : null}
                        <span className="min-w-0 leading-4">
                          <span
                            className={`line-clamp-2 [overflow-wrap:anywhere] ${
                              row.label === row.scientific ? "italic" : ""
                            }`}
                          >
                            {row.label}
                          </span>
                          {(showValue || showScientific) && (
                            <span className="block truncate font-normal text-gray-500">
                              {showValue && (
                                <span className="font-mono text-[11px]">
                                  {row.subject}
                                </span>
                              )}
                              {showValue && showScientific && " · "}
                              {showScientific && <i>{row.scientific}</i>}
                            </span>
                          )}
                        </span>
                      </button>
                    </th>
                    <td
                      className={`px-2 ${
                        !row.eligible ? "font-medium text-amber-800" : ""
                      }`}
                    >
                      {formatCount(row.eligible)}
                    </td>
                    {showBreakdown ? (
                      <>
                        <td
                          className={`px-2 ${
                            !row.recorded && row.eligible
                              ? "font-medium text-amber-800"
                              : ""
                          }`}
                        >
                          {formatCount(row.recorded)}
                        </td>
                        <td className="px-2">{formatCount(row.remainder)}</td>
                      </>
                    ) : (
                      <td className="px-2">{formatCount(row.excluded)}</td>
                    )}
                    <td className="px-2">
                      {row.share === null ? (
                        "—"
                      ) : (
                        <div className="flex items-center justify-end gap-2">
                          <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-gray-100">
                            <div
                              className="h-full rounded-full bg-blue-600"
                              style={{ width: `${row.share * 100}%` }}
                            />
                          </div>
                          <span className="w-10">{formatShare(row.share)}</span>
                        </div>
                      )}
                    </td>
                    <td className="px-2">
                      {formatCount(row.sites)}
                      {showFileSites && (
                        <span className="text-gray-500">
                          {" "}
                          / {formatCount(row.fileSites)}
                        </span>
                      )}
                    </td>
                    {showRange && studySpan && (
                      <td className="px-3 text-left">
                        {row.span || row.fileSpan ? (
                          <GeographicRangeBar
                            studySpan={studySpan}
                            sites={siteMatrix.sites}
                            occupancyKeys={coverage.siteOccupancyKeys}
                            surveyedOccupancy={row.surveyedOccupancy}
                            observedOccupancy={row.observedOccupancy}
                            surveyedSpan={row.fileSpan}
                            observedSpan={row.span}
                            orientation={siteMatrix.orientation}
                            label={
                              row.span
                                ? t(
                                    "{{subject}} · {{label}} · {{min}}° to {{max}}°",
                                    {
                                      subject: row.subject,
                                      label: recordedLabel,
                                      min: row.span.min.toFixed(3),
                                      max: row.span.max.toFixed(3),
                                    }
                                  )
                                : t("Only written zeros have mapped locations.")
                            }
                          />
                        ) : (
                          "—"
                        )}
                      </td>
                    )}
                  </tr>
                  {open && (
                    <tr ref={details}>
                      <td
                        colSpan={countColumns}
                        className="bg-gray-50 px-4 py-3 text-left"
                      >
                        {row.taxon ? (
                          <div className="mb-2 rounded-md border border-gray-200 bg-white [overflow-wrap:anywhere]">
                            <OrganismPreviewRow
                              row={row.taxon}
                              light
                              listEl={null}
                              context="review"
                            />
                          </div>
                        ) : (
                          <div className="break-words font-medium [overflow-wrap:anywhere]">
                            {row.subject}
                          </div>
                        )}
                        <p className="text-gray-600">
                          {t(
                            "{{included}} of {{total}} {{sample}} eligible. {{excluded}} excluded.",
                            {
                              included: formatCount(row.eligible),
                              total,
                              sample,
                              excluded: formatCount(row.excluded),
                            }
                          )}{" "}
                          {!row.eligible
                            ? t(
                                "This value appears only with blank measurements."
                              )
                            : !row.recorded
                            ? t(
                                "Check whether this is a placeholder before changing the rules."
                              )
                            : showFileSites &&
                              row.fileSites !== null &&
                              row.fileSites > row.sites
                            ? t(
                                "Some sites have only zeros. Check that these reflect real sampling."
                              )
                            : null}
                        </p>
                        <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                          {!row.recorded && onMarkAsNothingSeenCode && (
                            <button
                              type="button"
                              className="font-medium text-primary-700 hover:underline"
                              onClick={() => {
                                setExpanded(null);
                                onMarkAsNothingSeenCode(row.subject);
                              }}
                            >
                              {t("Mark as a “nothing seen” code")}
                            </button>
                          )}
                          {onLeaveOutSpecies && (
                            <button
                              type="button"
                              className="font-medium text-primary-700 hover:underline"
                              onClick={() => {
                                setExpanded(null);
                                onLeaveOutSpecies(row.subject);
                              }}
                            >
                              {t("Exclude all matching rows")}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {!matches.length && (
              <tr>
                <td
                  colSpan={countColumns}
                  className="p-6 text-center text-gray-500"
                >
                  {t("No matching {{subjects}}.", { subjects: subjectsNoun })}{" "}
                  <button
                    type="button"
                    className="font-medium text-primary-700 hover:underline"
                    onClick={() => {
                      setFilter("all");
                      setSearch("");
                      resetList();
                    }}
                  >
                    {t("Clear filters")}
                  </button>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-gray-500">
        {!showBreakdown
          ? t("Percent of all {{sample}}.", { sample })
          : dynamic && mean
          ? t("Percent of eligible {{sample}}.", { sample })
          : t("Percent of included {{sample}}.", { sample })}
        {(showRange || showFileSites) && (
          <span className="inline-flex items-center gap-1.5">
            {showRange && <span className="h-2 w-4 rounded-sm bg-blue-600" />}
            {t("{{label}} sites", { label: recordedLabel })}
          </span>
        )}
        {showFileSites && (
          <span className="inline-flex items-center gap-1.5">
            {showRange && <span className="h-2 w-4 rounded-sm bg-blue-200" />}
            {t("All sites with a value")}
          </span>
        )}
        {showRange && t("Gaps mark mapped sites where the taxon was not recorded.")}
        {(sort !== "sites" || ascending) && (
          <button
            type="button"
            onClick={() => {
              setSort("sites");
              setAscending(false);
              resetList();
            }}
            className="ml-auto font-medium text-primary-700 hover:underline"
          >
            {t("Reset sort")}
          </button>
        )}
      </div>
    </section>
  );
}
