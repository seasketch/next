import { useEffect, useMemo, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import * as Tooltip from "@radix-ui/react-tooltip";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  Cross2Icon,
  MagnifyingGlassIcon,
} from "@radix-ui/react-icons";
import {
  DataTableV2Config,
  isReplicateSpotChecksPage,
  MultiRowJoinKeySummary,
  ReplicateSpotCheck,
  ReplicateSpotChecksPage,
  ValueColumnCalculations,
  WithinReplicateOp,
} from "@seasketch/data-tables";
import Spinner from "../../../../../components/Spinner";
import { useOverlayDataTableReplicateSpotChecksQuery } from "../../../../../generated/graphql";
import { formatCount, formatShare } from "../previewInsights";
import SamplingUnitExamples from "./SamplingUnitExamples";

/**
 * When total multi-row examples are at or below this threshold, opening the
 * card loads all of them in one page with zero pagination friction. Above this
 * threshold, examples are paged in chunks of DEFAULT_PAGE_SIZE.
 */
const SHOW_ALL_THRESHOLD = 50;
const DEFAULT_PAGE_SIZE = 25;
/**
 * Maximum distinct spatial join-key values treated as "low cardinality" and
 * summarized inline with a tooltip listing each location.
 */
const LOW_CARDINALITY_LOCATIONS_MAX = 25;

function scrollCardIntoView(card: HTMLElement) {
  let parent = card.parentElement;
  while (parent) {
    const style = window.getComputedStyle(parent);
    if (
      (style.overflowY === "auto" || style.overflowY === "scroll") &&
      parent.scrollHeight > parent.clientHeight
    ) {
      const parentRect = parent.getBoundingClientRect();
      const cardRect = card.getBoundingClientRect();
      const padding = 16;
      if (cardRect.height + padding * 2 > parentRect.height) {
        const targetTop =
          parent.scrollTop + (cardRect.top - parentRect.top) - padding;
        parent.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
      } else if (cardRect.bottom + padding > parentRect.bottom) {
        const delta = cardRect.bottom + padding - parentRect.bottom;
        parent.scrollTo({ top: parent.scrollTop + delta, behavior: "smooth" });
      }
      return;
    }
    parent = parent.parentElement;
  }
  card.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function LowCardinalityLocationsInline({
  joinColumn,
  joinKeyCount,
  joinKeys,
  unit,
  units,
  prefix,
}: {
  joinColumn: string;
  joinKeyCount?: number;
  joinKeys?: MultiRowJoinKeySummary[];
  unit: string;
  units: string;
  prefix?: string;
}) {
  const { t } = useTranslation("admin:data");
  if (
    !joinKeyCount ||
    joinKeyCount <= 0 ||
    joinKeyCount > LOW_CARDINALITY_LOCATIONS_MAX
  ) {
    return null;
  }

  const label =
    joinKeyCount === 1
      ? t("1 location")
      : t("{{n}} locations", { n: formatCount(joinKeyCount) });

  if (!joinKeys || joinKeys.length === 0) {
    return (
      <span>
        {prefix ? `${prefix} ` : ""}
        {label}
      </span>
    );
  }

  return (
    <span>
      {prefix ? `${prefix} ` : ""}
      <Tooltip.Provider delayDuration={150} skipDelayDuration={300}>
        <Tooltip.Root>
          <Tooltip.Trigger asChild>
            <span
              tabIndex={0}
              onClick={(e) => e.stopPropagation()}
              className="cursor-help border-b border-dotted border-gray-400 font-medium text-gray-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
            >
              {label}
            </span>
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Content
              side="top"
              align="start"
              sideOffset={6}
              className="z-[60] max-w-sm rounded-md bg-gray-900 px-3 py-2 text-xs leading-snug text-white shadow-lg"
            >
              <div className="mb-1.5 flex items-center justify-between gap-4 border-b border-gray-700 pb-1">
                <span className="font-mono font-medium text-gray-200">
                  {joinColumn}
                </span>
                <span className="tabular-nums text-gray-400">{label}</span>
              </div>
              <ul className="max-h-60 space-y-0.5 overflow-y-auto">
                {joinKeys.map((entry) => (
                  <li
                    key={entry.value}
                    className="flex items-center justify-between gap-4"
                  >
                    <span
                      className="truncate font-mono text-white"
                      title={entry.value}
                    >
                      {entry.value === "" ? t("(empty)") : entry.value}
                    </span>
                    <span className="shrink-0 tabular-nums text-gray-400">
                      {entry.replicateCount === 1
                        ? t("1 {{unit}}", { unit })
                        : t("{{n}} {{units}}", {
                            n: formatCount(entry.replicateCount),
                            units,
                          })}
                    </span>
                  </li>
                ))}
              </ul>
              <Tooltip.Arrow className="fill-gray-900" />
            </Tooltip.Content>
          </Tooltip.Portal>
        </Tooltip.Root>
      </Tooltip.Provider>
    </span>
  );
}

/**
 * Collapsible card summarizing how many sampling units have multiple rows per
 * primary key, with progressive disclosure into a paged, searchable table of
 * examples backed by the on-demand `overlayDataTableReplicateSpotChecks` query.
 */
export default function MultiRowExamplesExplorer({
  tableId,
  previewConfig,
  previewKey,
  joinColumn,
  previewExamples,
  totalReplicates,
  multiRowReplicateCount,
  multiRowGroupCount,
  multiRowJoinKeyCount,
  multiRowJoinKeys,
  groupedBySubject,
  unit,
  units,
  subjectNoun,
  selectedOp,
  visualizationColumns,
  columnCalculations,
  weightColumn,
  subjectColumn,
  onInspectExample,
}: {
  tableId?: number;
  previewConfig?: DataTableV2Config;
  previewKey?: string;
  joinColumn: string;
  previewExamples: ReplicateSpotCheck[];
  totalReplicates: number;
  multiRowReplicateCount?: number;
  multiRowGroupCount?: number;
  multiRowJoinKeyCount?: number;
  multiRowJoinKeys?: MultiRowJoinKeySummary[];
  groupedBySubject: boolean;
  unit: string;
  units: string;
  subjectNoun: string;
  selectedOp: WithinReplicateOp;
  visualizationColumns?: string[];
  columnCalculations?: ValueColumnCalculations;
  weightColumn?: string | null;
  subjectColumn?: string | null;
  onInspectExample?: (
    examples: ReplicateSpotCheck[],
    activeIndex: number,
    groupedBySubject: boolean
  ) => void;
}) {
  const { t } = useTranslation("admin:data");
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [cachedPage, setCachedPage] = useState<ReplicateSpotChecksPage | null>(
    null
  );
  const cardRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollRef = useRef(false);

  // Reset open/paging state whenever the proposed configuration changes so
  // stale rows from a previous replicate-key setup are never shown.
  useEffect(() => {
    setOpen(false);
    setOffset(0);
    setSearchInput("");
    setDebouncedSearch("");
    setCachedPage(null);
  }, [previewKey]);

  useEffect(() => {
    if (!open) return;
    const handle = window.setTimeout(() => {
      const next = searchInput.trim();
      setDebouncedSearch((prev) => {
        if (prev !== next) {
          setOffset(0);
        }
        return next;
      });
    }, 250);
    return () => window.clearTimeout(handle);
  }, [open, searchInput]);

  const knownTotalGroups = multiRowGroupCount ?? previewExamples.length;
  const knownMultiRowReplicates = multiRowReplicateCount ?? 0;
  const needsRemotePaging = Boolean(
    tableId && previewConfig && knownTotalGroups > previewExamples.length
  );
  const fitsInSinglePage =
    knownTotalGroups > 0 && knownTotalGroups <= SHOW_ALL_THRESHOLD;
  const pageSize = fitsInSinglePage ? knownTotalGroups : DEFAULT_PAGE_SIZE;

  const queryVariables = useMemo(
    () => ({
      tableId: tableId ?? 0,
      config: previewConfig ?? {},
      offset,
      limit: pageSize,
      search: debouncedSearch || null,
    }),
    [tableId, previewConfig, offset, pageSize, debouncedSearch]
  );

  const { data, loading, error, refetch } =
    useOverlayDataTableReplicateSpotChecksQuery({
      variables: queryVariables,
      skip: !open || !needsRemotePaging,
      fetchPolicy: "cache-first",
    });

  const parsedPage = useMemo<ReplicateSpotChecksPage | null>(() => {
    const raw = data?.overlayDataTableReplicateSpotChecks;
    return isReplicateSpotChecksPage(raw) ? raw : null;
  }, [data]);

  useEffect(() => {
    if (parsedPage) {
      setCachedPage(parsedPage);
    }
  }, [parsedPage]);

  const activePage = needsRemotePaging ? parsedPage ?? cachedPage : null;

  const hasExactCounts =
    multiRowReplicateCount != null &&
    multiRowReplicateCount > 0 &&
    totalReplicates > 0;
  const multiRowCountFormatted = hasExactCounts
    ? formatCount(multiRowReplicateCount!)
    : null;
  const totalUnitsFormatted = formatCount(totalReplicates);
  const multiRowShareFormatted = hasExactCounts
    ? formatShare(multiRowReplicateCount! / totalReplicates)
    : null;

  const showLowCardinalityHeaderLocations = Boolean(
    multiRowJoinKeyCount &&
      multiRowJoinKeyCount > 0 &&
      multiRowJoinKeyCount <= LOW_CARDINALITY_LOCATIONS_MAX
  );
  const showGroupCountInSubtitle = Boolean(
    groupedBySubject &&
      multiRowGroupCount != null &&
      multiRowReplicateCount != null &&
      multiRowGroupCount > multiRowReplicateCount
  );

  const showSearch = needsRemotePaging && knownTotalGroups > 10;
  const totalGroups = activePage?.totalGroups ?? knownTotalGroups;
  const pageTotalReplicates =
    activePage?.totalReplicates ?? knownMultiRowReplicates;
  const currentLimit = activePage?.limit ?? pageSize;
  const currentOffset = activePage?.offset ?? offset;
  const displayedExamples = activePage ? activePage.items : previewExamples;
  const rangeStart = displayedExamples.length > 0 ? currentOffset + 1 : 0;
  const rangeEnd = currentOffset + displayedExamples.length;
  const totalPages =
    currentLimit > 0 ? Math.max(1, Math.ceil(totalGroups / currentLimit)) : 1;
  const currentPageNumber =
    currentLimit > 0 ? Math.floor(currentOffset / currentLimit) + 1 : 1;
  const showPagination = Boolean(activePage && totalGroups > currentLimit);

  const toggleOpen = () => {
    setOpen((prev) => {
      if (!prev) {
        setOffset(0);
        pendingScrollRef.current = true;
      } else {
        pendingScrollRef.current = false;
      }
      return !prev;
    });
  };

  useEffect(() => {
    if (!open || !pendingScrollRef.current || !cardRef.current) return;
    const node = cardRef.current;
    const raf = window.requestAnimationFrame(() => {
      scrollCardIntoView(node);
    });
    if (!needsRemotePaging || activePage) {
      pendingScrollRef.current = false;
    }
    return () => window.cancelAnimationFrame(raf);
  }, [open, needsRemotePaging, activePage]);

  return (
    <div
      ref={cardRef}
      className="overflow-hidden rounded-md border border-gray-200 bg-gray-50"
    >
      <div
        onClick={toggleOpen}
        className="flex cursor-pointer flex-wrap items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-gray-100/70"
      >
        <div className="min-w-0 space-y-0.5">
          <div className="text-sm text-gray-800">
            {hasExactCounts &&
            multiRowCountFormatted &&
            multiRowShareFormatted ? (
              groupedBySubject ? (
                multiRowReplicateCount === 1 ? (
                  <Trans ns="admin:data">
                    <span className="font-semibold tabular-nums text-gray-900">
                      {{ multiRowCountFormatted }}
                    </span>{" "}
                    of {{ totalUnitsFormatted }} {{ units }} (
                    {{ multiRowShareFormatted }}) has multiple rows for the same{" "}
                    {{ subjectNoun }}
                  </Trans>
                ) : (
                  <Trans ns="admin:data">
                    <span className="font-semibold tabular-nums text-gray-900">
                      {{ multiRowCountFormatted }}
                    </span>{" "}
                    of {{ totalUnitsFormatted }} {{ units }} (
                    {{ multiRowShareFormatted }}) have multiple rows for the
                    same {{ subjectNoun }}
                  </Trans>
                )
              ) : multiRowReplicateCount === 1 ? (
                <Trans ns="admin:data">
                  <span className="font-semibold tabular-nums text-gray-900">
                    {{ multiRowCountFormatted }}
                  </span>{" "}
                  of {{ totalUnitsFormatted }} {{ units }} (
                  {{ multiRowShareFormatted }}) has multiple rows
                </Trans>
              ) : (
                <Trans ns="admin:data">
                  <span className="font-semibold tabular-nums text-gray-900">
                    {{ multiRowCountFormatted }}
                  </span>{" "}
                  of {{ totalUnitsFormatted }} {{ units }} (
                  {{ multiRowShareFormatted }}) have multiple rows
                </Trans>
              )
            ) : groupedBySubject ? (
              t("{{units}} with multiple rows for the same {{subject}}", {
                units,
                subject: subjectNoun,
              })
            ) : (
              t("{{units}} with the most rows in this file", { units })
            )}
          </div>

          {(showGroupCountInSubtitle || showLowCardinalityHeaderLocations) && (
            <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-gray-500">
              {showGroupCountInSubtitle && (
                <span>
                  {t("{{groups}} {{unit}}–{{subject}} combinations", {
                    groups: formatCount(multiRowGroupCount!),
                    unit,
                    subject: subjectNoun,
                  })}
                </span>
              )}
              {showGroupCountInSubtitle &&
                showLowCardinalityHeaderLocations && (
                  // eslint-disable-next-line i18next/no-literal-string
                  <span aria-hidden="true">·</span>
                )}
              {showLowCardinalityHeaderLocations && (
                <LowCardinalityLocationsInline
                  joinColumn={joinColumn}
                  joinKeyCount={multiRowJoinKeyCount}
                  joinKeys={multiRowJoinKeys}
                  unit={unit}
                  units={units}
                  prefix={showGroupCountInSubtitle ? t("across") : t("at")}
                />
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          aria-expanded={open}
          onClick={(e) => {
            e.stopPropagation();
            toggleOpen();
          }}
          className="inline-flex shrink-0 items-center gap-1 rounded border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 shadow-sm transition-colors hover:bg-gray-50 hover:text-gray-900"
        >
          <span>{open ? t("Hide") : t("Show examples")}</span>
          {open ? (
            <ChevronUpIcon className="h-3.5 w-3.5 text-gray-500" />
          ) : (
            <ChevronDownIcon className="h-3.5 w-3.5 text-gray-500" />
          )}
        </button>
      </div>

      {open && (
        <div className="border-t border-gray-200 bg-white">
          {(needsRemotePaging || showSearch) && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 bg-gray-50/50 px-3 py-2">
              <div className="flex items-center gap-2 text-xs text-gray-600">
                {loading && <Spinner mini />}
                {!activePage && loading ? (
                  <span>{t("Loading examples...")}</span>
                ) : debouncedSearch ? (
                  totalGroups === 0 ? (
                    <span>
                      {t('No examples match "{{query}}"', {
                        query: debouncedSearch,
                      })}
                    </span>
                  ) : (
                    <span>
                      {groupedBySubject
                        ? t(
                            "Showing {{start}}–{{end}} of {{total}} matching across {{replicates}} {{unitLabel}}",
                            {
                              start: formatCount(rangeStart),
                              end: formatCount(rangeEnd),
                              total: formatCount(totalGroups),
                              replicates: formatCount(pageTotalReplicates),
                              unitLabel:
                                pageTotalReplicates === 1 ? unit : units,
                            }
                          )
                        : t("Showing {{start}}–{{end}} of {{total}} matching", {
                            start: formatCount(rangeStart),
                            end: formatCount(rangeEnd),
                            total: formatCount(totalGroups),
                          })}
                      <LowCardinalityLocationsInline
                        joinColumn={joinColumn}
                        joinKeyCount={activePage?.totalJoinKeys}
                        joinKeys={activePage?.joinKeys}
                        unit={unit}
                        units={units}
                        prefix={t("at")}
                      />
                    </span>
                  )
                ) : totalGroups <= currentLimit ? (
                  <span>
                    {t("Showing all {{total}} examples", {
                      total: formatCount(totalGroups),
                    })}
                  </span>
                ) : (
                  <span>
                    {t("Showing {{start}}–{{end}} of {{total}}", {
                      start: formatCount(rangeStart),
                      end: formatCount(rangeEnd),
                      total: formatCount(totalGroups),
                    })}
                  </span>
                )}
              </div>

              {showSearch && (
                <div className="relative">
                  <MagnifyingGlassIcon className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" />
                  <input
                    type="text"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder={
                      groupedBySubject
                        ? t("Filter by {{joinColumn}}, {{subject}}, or key...", {
                            joinColumn,
                            subject: subjectNoun,
                          })
                        : t("Filter by {{joinColumn}} or key...", {
                            joinColumn,
                          })
                    }
                    aria-label={t("Filter multi-row examples")}
                    className="w-56 rounded border border-gray-300 bg-white py-1 pl-7 pr-6 text-xs text-gray-900 placeholder-gray-400 shadow-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
                  />
                  {searchInput && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchInput("");
                        setDebouncedSearch("");
                        setOffset(0);
                      }}
                      aria-label={t("Clear filter")}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600"
                    >
                      <Cross2Icon className="h-3 w-3" />
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {error && (
            <div className="flex items-center justify-between gap-3 border-b border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              <span>
                {t("Could not load multi-row examples.")} {error.message}
              </span>
              <button
                type="button"
                onClick={() => refetch()}
                className="shrink-0 rounded border border-red-300 bg-white px-2 py-0.5 font-medium text-red-700 hover:bg-red-50"
              >
                {t("Retry")}
              </button>
            </div>
          )}

          {activePage && activePage.items.length === 0 && !loading ? (
            <div className="px-4 py-6 text-center text-sm text-gray-500">
              {debouncedSearch ? (
                <div className="space-y-2">
                  <p>
                    {t('No multi-row examples match "{{query}}".', {
                      query: debouncedSearch,
                    })}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setSearchInput("");
                      setDebouncedSearch("");
                      setOffset(0);
                    }}
                    className="text-xs font-medium text-primary-600 hover:text-primary-700 hover:underline"
                  >
                    {t("Clear filter")}
                  </button>
                </div>
              ) : (
                <p>{t("No multi-row examples found.")}</p>
              )}
            </div>
          ) : (
            <div
              className={
                loading ? "opacity-60 transition-opacity" : "transition-opacity"
              }
            >
              <SamplingUnitExamples
                borderless
                examples={displayedExamples}
                unit={unit}
                selectedOp={selectedOp}
                visualizationColumns={visualizationColumns}
                columnCalculations={columnCalculations}
                weightColumn={weightColumn}
                subjectColumn={subjectColumn}
                maxHeightClassName={
                  displayedExamples.length > 8 ? "max-h-[20rem]" : undefined
                }
                onInspectExample={
                  onInspectExample
                    ? (_example, idx) =>
                        onInspectExample(
                          displayedExamples,
                          idx,
                          activePage
                            ? activePage.groupedBySubject
                            : groupedBySubject
                        )
                    : undefined
                }
              />
            </div>
          )}

          {showPagination && activePage && (
            <div className="flex items-center justify-between gap-2 border-t border-gray-200 bg-gray-50/50 px-3 py-2 text-xs text-gray-600">
              <span>
                {t("Page {{page}} of {{totalPages}}", {
                  page: formatCount(currentPageNumber),
                  totalPages: formatCount(totalPages),
                })}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={offset === 0 || loading}
                  onClick={() => setOffset(Math.max(0, offset - currentLimit))}
                  className="inline-flex items-center gap-1 rounded border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 shadow-sm hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronLeftIcon className="h-3.5 w-3.5" />
                  <span>{t("Previous")}</span>
                </button>
                <button
                  type="button"
                  disabled={!activePage.hasMore || loading}
                  onClick={() => setOffset(offset + currentLimit)}
                  className="inline-flex items-center gap-1 rounded border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 shadow-sm hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-40"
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
  );
}
