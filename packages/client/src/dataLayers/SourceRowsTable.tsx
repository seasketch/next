import {
  ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { ReloadIcon, ResetIcon } from "@radix-ui/react-icons";
import { encodeRowOrdinals } from "@seasketch/data-tables";
import Spinner from "../components/Spinner";
import { withHostedDownloadAuth } from "./tilesAuth";
import {
  SourceRowExpandDirection,
  SourceRowGapSegment,
  SourceRowRange,
  SourceRowRecord,
  SourceRowsResponse,
  buildSourceRowSegments,
  computeGapExpandRange,
  computeSourceLineBounds,
  formatLineRangeQueryParam,
  getRowLineNumber,
} from "./sourceRowsSegments";

/**
 * GitHub diff-style "expand down" icon: dotted rule along the top edge with a
 * downward arrow pulling hidden rows below the preceding hunk into view.
 */
function ExpandDownIcon({ className = "h-3.5 w-3.5" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <circle cx="3" cy="2.5" r="0.9" />
      <circle cx="6.33" cy="2.5" r="0.9" />
      <circle cx="9.67" cy="2.5" r="0.9" />
      <circle cx="13" cy="2.5" r="0.9" />
      <path d="M8 5.25a.75.75 0 0 1 .75.75v4.94l1.72-1.72a.75.75 0 1 1 1.06 1.06l-3 3a.75.75 0 0 1-1.06 0l-3-3a.75.75 0 0 1 1.06-1.06l1.72 1.72V6A.75.75 0 0 1 8 5.25Z" />
    </svg>
  );
}

/**
 * GitHub diff-style "expand up" icon: upward arrow with a dotted rule along
 * the bottom edge, pulling hidden rows above the following hunk into view.
 */
function ExpandUpIcon({ className = "h-3.5 w-3.5" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M7.47 2.47a.75.75 0 0 1 1.06 0l3 3a.75.75 0 0 1-1.06 1.06L8.75 4.81V9.75a.75.75 0 0 1-1.5 0V4.81L5.53 6.53a.75.75 0 0 1-1.06-1.06l3-3Z" />
      <circle cx="3" cy="13.5" r="0.9" />
      <circle cx="6.33" cy="13.5" r="0.9" />
      <circle cx="9.67" cy="13.5" r="0.9" />
      <circle cx="13" cy="13.5" r="0.9" />
    </svg>
  );
}

/**
 * GitHub diff-style "unfold all" icon for small gaps: opposing vertical arrows
 * separated by a dotted rule.
 */
function ExpandAllIcon({ className = "h-3.5 w-3.5" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M8 1.25a.75.75 0 0 1 .53.22l2.5 2.5a.75.75 0 1 1-1.06 1.06L8.75 3.81V5.5a.75.75 0 0 1-1.5 0V3.81L6.03 5.03a.75.75 0 0 1-1.06-1.06l2.5-2.5A.75.75 0 0 1 8 1.25Z" />
      <circle cx="3" cy="8" r="0.85" />
      <circle cx="6.33" cy="8" r="0.85" />
      <circle cx="9.67" cy="8" r="0.85" />
      <circle cx="13" cy="8" r="0.85" />
      <path d="M8 14.75a.75.75 0 0 1-.53-.22l-2.5-2.5a.75.75 0 1 1 1.06-1.06l1.22 1.22V10.5a.75.75 0 0 1 1.5 0v1.69l1.22-1.22a.75.75 0 1 1 1.06 1.06l-2.5 2.5a.75.75 0 0 1-.53.22Z" />
    </svg>
  );
}

export interface SourceRowsTableMeta {
  totalRows: number;
  hasSourceRow: boolean;
  sourceRowRange: SourceRowRange | null;
  rowGroups?: { total: number; scanned: number };
  timing?: { metadataMs: number; readMs: number; totalMs: number };
  focalCount: number;
  contextCount: number;
}

export interface LocalSourceRowsData {
  /** Column names in original file order. */
  columns: string[];
  /**
   * In-memory table rows in file order. Row index `i` maps to 1-based line
   * `i + headerLineCount + 1` (default `headerLineCount = 1`, so index 0 is CSV line 2).
   */
  rows: Array<Record<string, unknown>>;
  /** Number of header lines preceding row 0. Default: 1. */
  headerLineCount?: number;
}

export interface SourceRowsTableProps {
  /** Base URL for the `/source-rows` endpoint (required unless `localData` is provided). */
  sourceRowsUrl?: string;
  /** Optional download auth token appended via `withHostedDownloadAuth`. */
  accessToken?: string | null;
  /**
   * Optional in-memory row data (e.g. a parsed CSV already loaded in the client).
   * When supplied, focal rows and gap expansions are served directly from memory
   * using the exact same segment, gutter, and highlighting engine.
   */
  localData?: LocalSourceRowsData;
  /** Initial focal rows addressed by 0-based physical Parquet row ordinals. */
  parquetRows?: number[];
  /** Initial focal rows addressed by 1-based original CSV line numbers. */
  sourceRows?: number[];
  /**
   * Columns pinned first. The first column (e.g. a varying column) is pinned
   * without color tinting; subsequent identifier columns receive a subtle blue tint.
   */
  highlightColumns?: string[];
  /**
   * Optional additional columns placed immediately after `highlightColumns`
   * (with neutral styling) so high-signal fields like Subject ID stay visible.
   */
  priorityColumns?: string[];
  /** Optional column subset to request/display. Omit for all columns. */
  columns?: string[];
  /** Number of rows revealed per partial gap expansion (default: 20). */
  expandStep?: number;
  /** Show the compact context header strip above the table. Default: true. */
  showToolbar?: boolean;
  /** Optional content rendered on the left side of the header strip. */
  toolbarLeft?: ReactNode;
  /** Optional content rendered on the right side of the header strip. */
  toolbarRight?: ReactNode;
  /** Total matching rows in the dataset if the focal set is a capped sample. */
  totalMatchingRows?: number;
  /** Called whenever file metadata or focal/context counts change. */
  onMetadataChange?: (meta: SourceRowsTableMeta | null) => void;
  /** Additional classes for the root flex container. */
  className?: string;
  emptyMessage?: string;
}

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "";
  }
  return String(value);
}

async function fetchSourceRowsJson(
  sourceRowsUrl: string,
  accessToken: string | null | undefined,
  params: Record<string, string>,
  signal?: AbortSignal
): Promise<SourceRowsResponse> {
  const url = new URL(sourceRowsUrl, window.location.origin);
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, v);
  }
  const authedUrl =
    withHostedDownloadAuth(url.toString(), accessToken) || url.toString();

  const res = await fetch(authedUrl, {
    signal,
    // eslint-disable-next-line i18next/no-literal-string
    headers: { accept: "application/json" },
  });
  if (!res.ok) {
    // eslint-disable-next-line i18next/no-literal-string
    let detail = `HTTP ${res.status}`;
    try {
      const parsed = (await res.json()) as { error?: string };
      if (parsed?.error) detail = parsed.error;
    } catch {
      // ignore non-json error body
    }
    throw new Error(detail);
  }
  return (await res.json()) as SourceRowsResponse;
}

interface PendingGapState {
  direction: SourceRowExpandDirection;
  startLine: number;
  endLine: number;
}

interface GapErrorState {
  direction: SourceRowExpandDirection;
  message: string;
}

/**
 * Reusable raw CSV/Parquet row inspector table that talks directly to the
 * `/source-rows` worker service. Renders matched focal rows in original file
 * line order with GitHub-diff-style gutter expanders for partially revealing
 * hidden rows upward or downward on demand.
 */
export default function SourceRowsTable({
  sourceRowsUrl,
  accessToken,
  localData,
  parquetRows,
  sourceRows,
  highlightColumns,
  priorityColumns,
  columns,
  expandStep = 20,
  showToolbar = true,
  toolbarLeft,
  toolbarRight,
  totalMatchingRows,
  onMetadataChange,
  className = "",
  emptyMessage,
}: SourceRowsTableProps) {
  const { t } = useTranslation("admin:data");

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [baseMeta, setBaseMeta] = useState<{
    totalRows: number;
    hasSourceRow: boolean;
    sourceRowRange: SourceRowRange | null;
    columns: string[];
    rowGroups?: { total: number; scanned: number };
    timing?: { metadataMs: number; readMs: number; totalMs: number };
  } | null>(null);

  const [focalRowsByLine, setFocalRowsByLine] = useState<
    Map<number, SourceRowRecord>
  >(() => new Map());
  const [contextRowsByLine, setContextRowsByLine] = useState<
    Map<number, SourceRowRecord>
  >(() => new Map());
  const [absentLines, setAbsentLines] = useState<Set<number>>(() => new Set());
  const [recentLines, setRecentLines] = useState<Set<number>>(() => new Set());
  const [pendingGaps, setPendingGaps] = useState<
    Record<string, PendingGapState>
  >({});
  const [gapErrors, setGapErrors] = useState<Record<string, GapErrorState>>({});
  const [isScrolledX, setIsScrolledX] = useState(false);

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const activeGapControllersRef = useRef<Set<AbortController>>(new Set());
  const recentTimerRef = useRef<number | null>(null);

  const initialQuery = useMemo(() => {
    if (parquetRows && parquetRows.length > 0) {
      const encoded = encodeRowOrdinals(parquetRows);
      if (encoded) return { param: "rows" as const, value: encoded };
    }
    if (sourceRows && sourceRows.length > 0) {
      const encoded = encodeRowOrdinals(sourceRows);
      if (encoded) return { param: "sourceRows" as const, value: encoded };
    }
    return null;
  }, [parquetRows, sourceRows]);

  const columnsParam = useMemo(() => {
    if (!columns || columns.length === 0) return null;
    return columns.join(",");
  }, [columns]);

  const abortGapRequests = useCallback(() => {
    activeGapControllersRef.current.forEach((ctrl) => ctrl.abort());
    activeGapControllersRef.current.clear();
  }, []);

  useEffect(() => {
    return () => {
      abortGapRequests();
      if (recentTimerRef.current !== null) {
        window.clearTimeout(recentTimerRef.current);
      }
    };
  }, [abortGapRequests]);

  // Stable primitive key for the requested focal ordinals so re-renders with
  // fresh array references containing the same line numbers don't reset context.
  const focalRequestKey = useMemo(() => {
    if (!initialQuery) return "";
    return `${initialQuery.param}:${initialQuery.value}`;
  }, [initialQuery]);

  const latestRequestedRef = useRef({ parquetRows, sourceRows });
  latestRequestedRef.current = { parquetRows, sourceRows };

  // Initial load of focal rows from in-memory `localData` or remote `/source-rows`.
  useEffect(() => {
    abortGapRequests();
    setPendingGaps({});
    setGapErrors({});
    if (recentTimerRef.current !== null) {
      window.clearTimeout(recentTimerRef.current);
      recentTimerRef.current = null;
    }

    if (!initialQuery) {
      setLoading(false);
      setError(null);
      setBaseMeta(null);
      setFocalRowsByLine(new Map());
      setContextRowsByLine(new Map());
      setAbsentLines(new Set());
      setRecentLines(new Set());
      setIsScrolledX(false);
      return;
    }

    if (localData) {
      const headerLineCount = localData.headerLineCount ?? 1;
      const totalRows = localData.rows.length;
      const requested = latestRequestedRef.current;
      const map = new Map<number, SourceRowRecord>();
      const addIndex = (idx: number) => {
        if (!Number.isInteger(idx) || idx < 0 || idx >= totalRows) return;
        const line = idx + headerLineCount + 1;
        if (!map.has(line)) {
          map.set(line, {
            parquetRow: idx,
            sourceRow: line,
            values: localData.rows[idx],
          });
        }
      };

      if (requested.parquetRows && requested.parquetRows.length > 0) {
        for (const idx of requested.parquetRows) {
          addIndex(idx);
        }
      } else if (requested.sourceRows && requested.sourceRows.length > 0) {
        for (const line of requested.sourceRows) {
          addIndex(line - headerLineCount - 1);
        }
      }

      const visibleColumns =
        columnsParam && columnsParam.length > 0
          ? columnsParam
              .split(",")
              .filter((c) => localData.columns.includes(c))
          : localData.columns;

      setContextRowsByLine(new Map());
      setAbsentLines(new Set());
      setRecentLines(new Set());
      setIsScrolledX(false);
      setBaseMeta({
        totalRows,
        hasSourceRow: true,
        sourceRowRange:
          totalRows > 0
            ? { min: headerLineCount + 1, max: headerLineCount + totalRows }
            : null,
        columns: visibleColumns,
      });
      setFocalRowsByLine(map);
      setError(null);
      setLoading(false);
      if (scrollerRef.current) {
        scrollerRef.current.scrollTop = 0;
        scrollerRef.current.scrollLeft = 0;
      }
      return;
    }

    if (!sourceRowsUrl) {
      setLoading(false);
      setError(null);
      setBaseMeta(null);
      setFocalRowsByLine(new Map());
      setContextRowsByLine(new Map());
      setAbsentLines(new Set());
      setRecentLines(new Set());
      setIsScrolledX(false);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setError(null);

    const params: Record<string, string> = {
      [initialQuery.param]: initialQuery.value,
    };
    if (columnsParam) {
      params.columns = columnsParam;
    }

    fetchSourceRowsJson(sourceRowsUrl, accessToken, params, controller.signal)
      .then((json) => {
        if (controller.signal.aborted) return;
        const map = new Map<number, SourceRowRecord>();
        for (const row of json.rows) {
          const line = getRowLineNumber(row, json.hasSourceRow);
          if (!map.has(line)) {
            map.set(line, row);
          }
        }
        setContextRowsByLine(new Map());
        setAbsentLines(new Set());
        setRecentLines(new Set());
        setIsScrolledX(false);
        setBaseMeta({
          totalRows: json.totalRows,
          hasSourceRow: json.hasSourceRow,
          sourceRowRange: json.sourceRowRange ?? null,
          columns: json.columns,
          rowGroups: json.rowGroups,
          timing: json.timing,
        });
        setFocalRowsByLine(map);
        setLoading(false);
        if (scrollerRef.current) {
          scrollerRef.current.scrollTop = 0;
          scrollerRef.current.scrollLeft = 0;
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setFocalRowsByLine(new Map());
        setContextRowsByLine(new Map());
        setAbsentLines(new Set());
        setRecentLines(new Set());
        setIsScrolledX(false);
        setError((err as Error).message || String(err));
        setLoading(false);
      });

    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    sourceRowsUrl,
    accessToken,
    localData,
    focalRequestKey,
    columnsParam,
    abortGapRequests,
  ]);

  const focalLines = useMemo(
    () => new Set(focalRowsByLine.keys()),
    [focalRowsByLine]
  );

  const combinedRowsByLine = useMemo(() => {
    if (contextRowsByLine.size === 0) return focalRowsByLine;
    const merged = new Map<number, SourceRowRecord>(focalRowsByLine);
    contextRowsByLine.forEach((rec, line) => {
      if (!merged.has(line)) {
        merged.set(line, rec);
      }
    });
    return merged;
  }, [focalRowsByLine, contextRowsByLine]);

  const lineBounds = useMemo(() => {
    if (!baseMeta) return null;
    return computeSourceLineBounds({
      totalRows: baseMeta.totalRows,
      hasSourceRow: baseMeta.hasSourceRow,
      sourceRowRange: baseMeta.sourceRowRange,
      observedLines: Array.from(combinedRowsByLine.keys()),
    });
  }, [baseMeta, combinedRowsByLine]);

  const segments = useMemo(
    () =>
      buildSourceRowSegments({
        rowsByLine: combinedRowsByLine,
        focalLines,
        bounds: lineBounds,
        absentLines,
      }),
    [combinedRowsByLine, focalLines, lineBounds, absentLines]
  );

  // Report metadata changes upward to any hosting shell (e.g. SourceRowsModal footer).
  useEffect(() => {
    if (!onMetadataChange) return;
    if (!baseMeta) {
      onMetadataChange(null);
      return;
    }
    onMetadataChange({
      totalRows: baseMeta.totalRows,
      hasSourceRow: baseMeta.hasSourceRow,
      sourceRowRange: baseMeta.sourceRowRange,
      rowGroups: baseMeta.rowGroups,
      timing: baseMeta.timing,
      focalCount: focalRowsByLine.size,
      contextCount: contextRowsByLine.size,
    });
  }, [
    onMetadataChange,
    baseMeta,
    focalRowsByLine.size,
    contextRowsByLine.size,
  ]);

  // First highlight column (e.g. varying column) is pinned first without color
  // tinting; subsequent identifier columns get a subtle blue highlight.
  const primaryCol = highlightColumns?.[0] ?? null;
  const identifierHighlightSet = useMemo(
    () => new Set((highlightColumns ?? []).slice(1)),
    [highlightColumns]
  );

  const orderedColumns = useMemo(() => {
    const allCols = baseMeta?.columns ?? [];
    if (allCols.length === 0) return [];
    const colSet = new Set(allCols);
    const seen = new Set<string>();
    const out: string[] = [];

    for (const col of highlightColumns ?? []) {
      if (colSet.has(col) && !seen.has(col)) {
        seen.add(col);
        out.push(col);
      }
    }
    for (const col of priorityColumns ?? []) {
      if (colSet.has(col) && !seen.has(col)) {
        seen.add(col);
        out.push(col);
      }
    }
    for (const col of allCols) {
      if (!seen.has(col)) {
        seen.add(col);
        out.push(col);
      }
    }
    return out;
  }, [baseMeta, highlightColumns, priorityColumns]);

  const handleScroll = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const scrolled = scroller.scrollLeft > 0;
    setIsScrolledX((prev) => (prev === scrolled ? prev : scrolled));
  }, []);

  const handleExpandGap = useCallback(
    (gap: SourceRowGapSegment, direction: SourceRowExpandDirection) => {
      if (!baseMeta) return;
      if (pendingGaps[gap.id]) return;

      const range = computeGapExpandRange(gap, direction, expandStep);

      if (localData) {
        const headerLineCount = localData.headerLineCount ?? 1;
        const returnedLines = new Set<number>();
        setContextRowsByLine((prev) => {
          const next = new Map(prev);
          for (let line = range.startLine; line <= range.endLine; line++) {
            const idx = line - headerLineCount - 1;
            if (idx >= 0 && idx < localData.rows.length) {
              returnedLines.add(line);
              next.set(line, {
                parquetRow: idx,
                sourceRow: line,
                values: localData.rows[idx],
              });
            }
          }
          return next;
        });

        if (returnedLines.size > 0) {
          setRecentLines(returnedLines);
          if (recentTimerRef.current !== null) {
            window.clearTimeout(recentTimerRef.current);
          }
          recentTimerRef.current = window.setTimeout(() => {
            setRecentLines(new Set());
            recentTimerRef.current = null;
          }, 1400);
        }

        const missing: number[] = [];
        for (let l = range.startLine; l <= range.endLine; l++) {
          if (!returnedLines.has(l)) {
            missing.push(l);
          }
        }
        if (missing.length > 0) {
          setAbsentLines((prev) => {
            const next = new Set(prev);
            for (const l of missing) next.add(l);
            return next;
          });
        }
        return;
      }

      if (!sourceRowsUrl) return;

      const query = formatLineRangeQueryParam(
        range.startLine,
        range.endLine,
        baseMeta.hasSourceRow
      );

      const controller = new AbortController();
      activeGapControllersRef.current.add(controller);

      setPendingGaps((prev) => ({
        ...prev,
        [gap.id]: {
          direction,
          startLine: range.startLine,
          endLine: range.endLine,
        },
      }));
      setGapErrors((prev) => {
        if (!prev[gap.id]) return prev;
        const next = { ...prev };
        delete next[gap.id];
        return next;
      });

      const params: Record<string, string> = {
        [query.param]: query.value,
      };
      if (columnsParam) {
        params.columns = columnsParam;
      }

      fetchSourceRowsJson(sourceRowsUrl, accessToken, params, controller.signal)
        .then((json) => {
          activeGapControllersRef.current.delete(controller);
          if (controller.signal.aborted) return;

          const returnedLines = new Set<number>();
          setContextRowsByLine((prev) => {
            const next = new Map(prev);
            for (const row of json.rows) {
              const line = getRowLineNumber(row, json.hasSourceRow);
              returnedLines.add(line);
              next.set(line, row);
            }
            return next;
          });

          if (returnedLines.size > 0) {
            setRecentLines(returnedLines);
            if (recentTimerRef.current !== null) {
              window.clearTimeout(recentTimerRef.current);
            }
            recentTimerRef.current = window.setTimeout(() => {
              setRecentLines(new Set());
              recentTimerRef.current = null;
            }, 1400);
          }

          // Mark any requested lines absent from source.parquet so gaps don't stall.
          const missing: number[] = [];
          for (let l = range.startLine; l <= range.endLine; l++) {
            if (!returnedLines.has(l)) {
              missing.push(l);
            }
          }
          if (missing.length > 0) {
            setAbsentLines((prev) => {
              const next = new Set(prev);
              for (const l of missing) next.add(l);
              return next;
            });
          }

          setBaseMeta((prev) =>
            prev
              ? {
                  ...prev,
                  rowGroups: json.rowGroups,
                  timing: json.timing,
                }
              : prev
          );
          setPendingGaps((prev) => {
            const next = { ...prev };
            delete next[gap.id];
            return next;
          });
        })
        .catch((err) => {
          activeGapControllersRef.current.delete(controller);
          if (controller.signal.aborted) return;
          setPendingGaps((prev) => {
            const next = { ...prev };
            delete next[gap.id];
            return next;
          });
          setGapErrors((prev) => ({
            ...prev,
            [gap.id]: {
              direction,
              message: (err as Error).message || String(err),
            },
          }));
        });
    },
    [
      baseMeta,
      pendingGaps,
      expandStep,
      localData,
      columnsParam,
      sourceRowsUrl,
      accessToken,
    ]
  );

  const handleCollapseContext = useCallback(() => {
    abortGapRequests();
    setContextRowsByLine(new Map());
    setRecentLines(new Set());
    setPendingGaps({});
    setGapErrors({});
  }, [abortGapRequests]);

  const focalCount = focalRowsByLine.size;
  const contextCount = contextRowsByLine.size;

  const stickyGutterShadow = isScrolledX
    ? "shadow-[4px_0_8px_-4px_rgba(15,23,42,0.2)]"
    : "";

  const renderGapRow = (gap: SourceRowGapSegment) => {
    const pending = pendingGaps[gap.id];
    const gapErr = gapErrors[gap.id];
    const step = Math.min(expandStep, gap.hiddenCount);
    const isSmallGap = gap.hiddenCount <= expandStep;
    const isSplitMiddle = gap.position === "middle" && !isSmallGap;

    const lineRangeLabel =
      gap.startLine === gap.endLine
        ? t("line {{line}}", { line: gap.startLine.toLocaleString() })
        : t("lines {{start}}–{{end}}", {
            start: gap.startLine.toLocaleString(),
            end: gap.endLine.toLocaleString(),
          });

    const hiddenLabel =
      gap.hiddenCount === 1
        ? t("1 hidden row")
        : t("{{n}} hidden rows", { n: gap.hiddenCount.toLocaleString() });

    const downPreview = computeGapExpandRange(gap, "down", expandStep);
    const upPreview = computeGapExpandRange(gap, "up", expandStep);

    const singleDirection: SourceRowExpandDirection =
      gap.position === "top"
        ? isSmallGap
          ? "all"
          : "up"
        : gap.position === "bottom"
          ? isSmallGap
            ? "all"
            : "down"
          : "all";

    return (
      <tr
        key={gap.id}
        data-gap-id={gap.id}
        className="border-y border-[#cce5ff] bg-[#eef7ff]"
      >
        {/* Cell 1: GitHub-diff-style gutter icon controls */}
        <td
          className={`sticky left-0 z-10 w-[5.75rem] min-w-[5.75rem] max-w-[5.75rem] border-r border-[#cce5ff] bg-[#ddf0ff] p-0 align-middle ${stickyGutterShadow}`}
        >
          {pending ? (
            <div
              className={`flex items-center justify-center ${
                isSplitMiddle ? "h-11" : "h-7"
              }`}
            >
              <Spinner mini />
            </div>
          ) : isSplitMiddle ? (
            <div className="flex flex-col divide-y divide-[#cce5ff]/80">
              <button
                type="button"
                onClick={() => handleExpandGap(gap, "down")}
                aria-label={t(
                  "Expand down {{n}} rows (lines {{start}}–{{end}})",
                  {
                    n: step,
                    start: downPreview.startLine.toLocaleString(),
                    end: downPreview.endLine.toLocaleString(),
                  }
                )}
                title={t("Expand down {{n}} rows (lines {{start}}–{{end}})", {
                  n: step,
                  start: downPreview.startLine.toLocaleString(),
                  end: downPreview.endLine.toLocaleString(),
                })}
                className="flex h-[22px] w-full items-center justify-center text-[#57606a] transition-colors hover:bg-[#0969da] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#0969da]"
              >
                <ExpandDownIcon className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => handleExpandGap(gap, "up")}
                aria-label={t(
                  "Expand up {{n}} rows (lines {{start}}–{{end}})",
                  {
                    n: step,
                    start: upPreview.startLine.toLocaleString(),
                    end: upPreview.endLine.toLocaleString(),
                  }
                )}
                title={t("Expand up {{n}} rows (lines {{start}}–{{end}})", {
                  n: step,
                  start: upPreview.startLine.toLocaleString(),
                  end: upPreview.endLine.toLocaleString(),
                })}
                className="flex h-[22px] w-full items-center justify-center text-[#57606a] transition-colors hover:bg-[#0969da] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#0969da]"
              >
                <ExpandUpIcon className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => handleExpandGap(gap, singleDirection)}
              aria-label={
                gap.position === "top"
                  ? t("Expand up {{n}} rows (lines {{start}}–{{end}})", {
                      n: step,
                      start: upPreview.startLine.toLocaleString(),
                      end: upPreview.endLine.toLocaleString(),
                    })
                  : gap.position === "bottom"
                    ? t("Expand down {{n}} rows (lines {{start}}–{{end}})", {
                        n: step,
                        start: downPreview.startLine.toLocaleString(),
                        end: downPreview.endLine.toLocaleString(),
                      })
                    : gap.hiddenCount === 1
                      ? t("Show 1 hidden row ({{range}})", {
                          range: lineRangeLabel,
                        })
                      : t("Show {{n}} hidden rows ({{range}})", {
                          n: gap.hiddenCount.toLocaleString(),
                          range: lineRangeLabel,
                        })
              }
              title={
                gap.position === "top"
                  ? t("Expand up {{n}} rows (lines {{start}}–{{end}})", {
                      n: step,
                      start: upPreview.startLine.toLocaleString(),
                      end: upPreview.endLine.toLocaleString(),
                    })
                  : gap.position === "bottom"
                    ? t("Expand down {{n}} rows (lines {{start}}–{{end}})", {
                        n: step,
                        start: downPreview.startLine.toLocaleString(),
                        end: downPreview.endLine.toLocaleString(),
                      })
                    : gap.hiddenCount === 1
                      ? t("Show 1 hidden row ({{range}})", {
                          range: lineRangeLabel,
                        })
                      : t("Show {{n}} hidden rows ({{range}})", {
                          n: gap.hiddenCount.toLocaleString(),
                          range: lineRangeLabel,
                        })
              }
              className="flex h-7 w-full items-center justify-center text-[#57606a] transition-colors hover:bg-[#0969da] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#0969da]"
            >
              {gap.position === "top" ? (
                <ExpandUpIcon className="h-3.5 w-3.5" />
              ) : gap.position === "bottom" ? (
                <ExpandDownIcon className="h-3.5 w-3.5" />
              ) : (
                <ExpandAllIcon className="h-3.5 w-3.5" />
              )}
            </button>
          )}
        </td>

        {/* Cell 2: Quiet GitHub-style hunk banner (no chunky buttons) */}
        <td
          colSpan={orderedColumns.length}
          className="bg-[#eef7ff] p-0 align-middle"
        >
          <div className="sticky left-[5.75rem] flex w-max max-w-full items-center gap-2 px-3 py-1 font-mono text-[11px] text-[#57606a]">
            {pending ? (
              <span>
                {pending.startLine === pending.endLine
                  ? t("Loading line {{line}}…", {
                      line: pending.startLine.toLocaleString(),
                    })
                  : t("Loading lines {{start}}–{{end}}…", {
                      start: pending.startLine.toLocaleString(),
                      end: pending.endLine.toLocaleString(),
                    })}
              </span>
            ) : (
              <>
                <span className="font-sans text-xs text-[#4b5c6b]">
                  {hiddenLabel}
                </span>
                {/* eslint-disable-next-line i18next/no-literal-string */}
                <span aria-hidden="true" className="text-[#9bb8d3]">
                  ·
                </span>
                <span className="tabular-nums text-[#63778a]">
                  {lineRangeLabel}
                </span>
                {gapErr && (
                  <span className="ml-2 inline-flex items-center gap-1.5 rounded border border-red-200 bg-red-50 px-2 py-0.5 font-sans text-[11px] text-red-700">
                    <span>{gapErr.message}</span>
                    <button
                      type="button"
                      onClick={() => handleExpandGap(gap, gapErr.direction)}
                      className="inline-flex items-center gap-0.5 font-medium underline hover:text-red-900"
                    >
                      <ReloadIcon className="h-3 w-3" />
                      <span>{t("Retry")}</span>
                    </button>
                  </span>
                )}
              </>
            )}
          </div>
        </td>
      </tr>
    );
  };

  const isRefetching = loading && segments.length > 0;

  return (
    <div className={`flex min-h-0 flex-1 flex-col gap-2 ${className}`}>
      {showToolbar &&
        (toolbarLeft || toolbarRight || (baseMeta && focalCount > 0)) && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-gray-200 bg-gray-50/90 px-3 py-1.5 text-xs text-gray-700">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
              {toolbarLeft}
              {loading ? (
                <span
                  role="status"
                  aria-live="polite"
                  className="inline-flex items-center gap-1.5 text-gray-500"
                >
                  <Spinner mini />
                  <span>{t("Loading…")}</span>
                </span>
              ) : (
                <>
                  {baseMeta && focalCount > 0 && (
                    <span className="text-gray-500">
                      {typeof totalMatchingRows === "number" &&
                      totalMatchingRows > focalCount
                        ? t("Showing {{shown}} of {{total}} matching rows", {
                            shown: focalCount.toLocaleString(),
                            total: totalMatchingRows.toLocaleString(),
                          })
                        : focalCount === 1
                          ? t("1 matching row")
                          : t("{{n}} matching rows", {
                              n: focalCount.toLocaleString(),
                            })}
                    </span>
                  )}
                  {contextCount > 0 && (
                    <span className="inline-flex items-center rounded-full border border-sky-200/80 bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-900">
                      {contextCount === 1
                        ? t("+1 context row")
                        : t("+{{n}} context rows", {
                            n: contextCount.toLocaleString(),
                          })}
                    </span>
                  )}
                </>
              )}
            </div>

            {((!loading && contextCount > 0) || toolbarRight) && (
              <div className="flex shrink-0 items-center gap-1.5">
                {!loading && contextCount > 0 && (
                  <button
                    type="button"
                    onClick={handleCollapseContext}
                    className="inline-flex shrink-0 items-center gap-1 rounded px-2 py-0.5 text-xs font-medium text-gray-600 transition-colors hover:bg-gray-200/60 hover:text-gray-900"
                  >
                    <ResetIcon className="h-3 w-3" />
                    <span>{t("Collapse context")}</span>
                  </button>
                )}
                {toolbarRight}
              </div>
            )}
          </div>
        )}

      {loading && !isRefetching ? (
        <div className="flex flex-1 items-center justify-center gap-2 rounded-md border border-gray-200 bg-white py-12 text-sm text-gray-500">
          <Spinner />
          <span>{t("Loading original source rows…")}</span>
        </div>
      ) : error ? (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {t("Could not load source rows ({{error}})", { error })}
        </div>
      ) : segments.length === 0 ? (
        <div className="flex flex-1 items-center justify-center rounded-md border border-gray-200 bg-gray-50 px-4 py-6 text-center text-sm text-gray-500">
          {emptyMessage || t("No matching source rows were found.")}
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-gray-200 bg-white">
          {!showToolbar && isRefetching && (
            <div
              role="status"
              aria-live="polite"
              className="pointer-events-none absolute right-3 top-2.5 z-30 inline-flex items-center gap-1.5 rounded-full border border-gray-200 bg-white/95 px-2.5 py-1 text-xs text-gray-600 shadow-sm"
            >
              <Spinner mini />
              <span>{t("Loading…")}</span>
            </div>
          )}
          <div
            ref={scrollerRef}
            onScroll={handleScroll}
            aria-busy={isRefetching}
            className={`min-h-0 flex-1 overflow-auto transition-opacity duration-150 ${
              isRefetching ? "pointer-events-none opacity-50" : "opacity-100"
            }`}
          >
            <table className="min-w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 z-20 bg-gray-50 text-gray-700 shadow-[0_1px_0_0_rgba(229,231,235,1)]">
              <tr>
                <th
                  scope="col"
                  className={`sticky left-0 z-30 w-[5.75rem] min-w-[5.75rem] max-w-[5.75rem] whitespace-nowrap border-b border-r border-gray-200 bg-gray-100 px-3 py-2 text-right font-medium text-gray-600 ${stickyGutterShadow}`}
                >
                  {baseMeta?.hasSourceRow ? t("CSV line") : t("Source row")}
                </th>
                {orderedColumns.map((col) => {
                  const isIdentifier = identifierHighlightSet.has(col);
                  return (
                    <th
                      key={col}
                      scope="col"
                      className={`whitespace-nowrap border-b border-gray-200 px-3 py-2 font-mono font-medium ${
                        isIdentifier
                          ? "bg-[#eff6ff] text-blue-950"
                          : "bg-gray-50 text-gray-700"
                      }`}
                    >
                      {col}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 bg-white">
              {segments.map((seg) => {
                if (seg.type === "gap") {
                  return renderGapRow(seg);
                }
                const { line, record, isFocal } = seg;
                const isRecent = !isFocal && recentLines.has(line);
                return (
                  <tr
                    key={`row:${line}`}
                    data-source-line={line}
                    data-row-kind={isFocal ? "focal" : "context"}
                    className={`transition-colors duration-700 ${
                      isFocal
                        ? "bg-white hover:bg-gray-50/80"
                        : isRecent
                          ? "bg-[#e0f2fe]/60"
                          : "bg-[#f8fafc] hover:bg-slate-100/70"
                    }`}
                  >
                    <td
                      className={`sticky left-0 z-10 w-[5.75rem] min-w-[5.75rem] max-w-[5.75rem] whitespace-nowrap border-r border-gray-200 px-3 py-1.5 text-right font-mono tabular-nums transition-colors duration-700 ${
                        isFocal
                          ? `bg-white font-medium text-gray-700 ${stickyGutterShadow}`
                          : isRecent
                            ? `bg-[#dbeafe] text-sky-800 ${stickyGutterShadow}`
                            : `bg-[#f1f5f9] text-slate-400 ${stickyGutterShadow}`
                      }`}
                    >
                      {line.toLocaleString()}
                    </td>
                    {orderedColumns.map((col) => {
                      const val = record.values[col];
                      const isEmpty =
                        val === null || val === undefined || val === "";
                      const isPrimary = col === primaryCol;
                      const isIdentifier = identifierHighlightSet.has(col);
                      return (
                        <td
                          key={col}
                          className={`max-w-xs truncate whitespace-nowrap px-3 py-1.5 font-mono ${
                            isFocal
                              ? isPrimary
                                ? "font-semibold text-gray-900"
                                : isIdentifier
                                  ? "bg-blue-50/30 text-gray-900"
                                  : "text-gray-800"
                              : isIdentifier
                                ? "bg-blue-50/15 text-slate-500"
                                : "text-slate-500"
                          }`}
                          title={isEmpty ? undefined : formatCellValue(val)}
                        >
                          {isEmpty ? (
                            <span className="font-sans italic text-gray-400">
                              {t("(blank)")}
                            </span>
                          ) : (
                            formatCellValue(val)
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
