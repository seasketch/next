export interface SourceRowRecord {
  parquetRow: number;
  sourceRow: number | null;
  values: Record<string, unknown>;
}

export interface SourceRowRange {
  min: number;
  max: number;
}

export interface SourceRowsResponse {
  source: string;
  totalRows: number;
  hasSourceRow: boolean;
  sourceRowRange?: SourceRowRange | null;
  columns: string[];
  rows: SourceRowRecord[];
  rowGroups: {
    total: number;
    scanned: number;
  };
  timing?: {
    metadataMs: number;
    readMs: number;
    totalMs: number;
  };
}

export type SourceRowGapPosition = "top" | "middle" | "bottom";
export type SourceRowExpandDirection = "up" | "down" | "all";

export interface SourceRowGapSegment {
  type: "gap";
  id: string;
  position: SourceRowGapPosition;
  /** Inclusive first hidden line number. */
  startLine: number;
  /** Inclusive last hidden line number. */
  endLine: number;
  /** Number of hidden lines in this gap (`endLine - startLine + 1`). */
  hiddenCount: number;
}

export interface SourceRowItemSegment {
  type: "row";
  line: number;
  record: SourceRowRecord;
  /** True when the row was part of the initially requested focal rows. */
  isFocal: boolean;
  /** True when this row immediately follows a gap or is the first visible row. */
  isFirstInHunk: boolean;
  /** True when this row immediately precedes a gap or is the last visible row. */
  isLastInHunk: boolean;
}

export type SourceRowSegment = SourceRowGapSegment | SourceRowItemSegment;

/**
 * Returns the 1-based line coordinate for a `SourceRowRecord`.
 * Prefers the original CSV line number (`_source_row`) when available,
 * falling back to 1-based physical Parquet row number (`parquetRow + 1`).
 */
export function getRowLineNumber(
  row: SourceRowRecord,
  hasSourceRow: boolean
): number {
  if (hasSourceRow && row.sourceRow !== null) {
    return row.sourceRow;
  }
  return row.parquetRow + 1;
}

/**
 * Computes inclusive `[min, max]` line bounds for the full source file.
 * Uses Parquet footer statistics (`sourceRowRange`) when present, and ensures
 * any observed row lines remain within bounds.
 */
export function computeSourceLineBounds(options: {
  totalRows: number;
  hasSourceRow: boolean;
  sourceRowRange?: SourceRowRange | null;
  observedLines?: readonly number[];
}): SourceRowRange | null {
  const { totalRows, hasSourceRow, sourceRowRange, observedLines } = options;
  if (totalRows <= 0 && (!observedLines || observedLines.length === 0)) {
    return null;
  }
  let min: number;
  let max: number;
  if (
    hasSourceRow &&
    sourceRowRange &&
    Number.isSafeInteger(sourceRowRange.min) &&
    Number.isSafeInteger(sourceRowRange.max) &&
    sourceRowRange.min <= sourceRowRange.max
  ) {
    min = sourceRowRange.min;
    max = sourceRowRange.max;
  } else if (hasSourceRow && totalRows > 0) {
    // Default assumption for CSV with 1-line header when older server lacks sourceRowRange
    min = 2;
    max = totalRows + 1;
  } else if (totalRows > 0) {
    min = 1;
    max = totalRows;
  } else {
    min = Infinity;
    max = -Infinity;
  }

  if (observedLines) {
    for (const line of observedLines) {
      if (line < min) min = line;
      if (line > max) max = line;
    }
  }

  if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) {
    return null;
  }
  return { min, max };
}

/**
 * Given a candidate gap `[rawStart, rawEnd]`, trims away any leading/trailing
 * lines already known to be absent from the source file (e.g. skipped blank CSV
 * lines), returning `null` if every line in the span is known absent.
 */
function trimAbsentLines(
  rawStart: number,
  rawEnd: number,
  absentLines?: ReadonlySet<number>
): { startLine: number; endLine: number; hiddenCount: number } | null {
  if (rawStart > rawEnd) return null;
  if (!absentLines || absentLines.size === 0) {
    return {
      startLine: rawStart,
      endLine: rawEnd,
      hiddenCount: rawEnd - rawStart + 1,
    };
  }
  let start = rawStart;
  let end = rawEnd;
  while (start <= end && absentLines.has(start)) start++;
  while (end >= start && absentLines.has(end)) end--;
  if (start > end) return null;
  let absentInside = 0;
  absentLines.forEach((line) => {
    if (line >= start && line <= end) {
      absentInside++;
    }
  });
  const hiddenCount = end - start + 1 - absentInside;
  if (hiddenCount <= 0) return null;
  return { startLine: start, endLine: end, hiddenCount };
}

/**
 * Builds the ordered sequence of visible rows and collapsible gap rows
 * (GitHub diff-hunk style) from all loaded rows, focal line markers, and
 * source file bounds.
 */
export function buildSourceRowSegments(options: {
  rowsByLine: ReadonlyMap<number, SourceRowRecord>;
  focalLines: ReadonlySet<number>;
  bounds: SourceRowRange | null;
  absentLines?: ReadonlySet<number>;
}): SourceRowSegment[] {
  const { rowsByLine, focalLines, bounds, absentLines } = options;
  const sortedLines = Array.from(rowsByLine.keys()).sort((a, b) => a - b);
  if (sortedLines.length === 0) return [];

  const segments: SourceRowSegment[] = [];

  // Optional top gap before the first visible row
  if (bounds && sortedLines[0] > bounds.min) {
    const trimmed = trimAbsentLines(bounds.min, sortedLines[0] - 1, absentLines);
    if (trimmed) {
      segments.push({
        type: "gap",
        // eslint-disable-next-line i18next/no-literal-string
        id: `top:${trimmed.startLine}-${trimmed.endLine}`,
        position: "top",
        startLine: trimmed.startLine,
        endLine: trimmed.endLine,
        hiddenCount: trimmed.hiddenCount,
      });
    }
  }

  for (let i = 0; i < sortedLines.length; i++) {
    const line = sortedLines[i];
    const record = rowsByLine.get(line)!;
    const prevLine = i > 0 ? sortedLines[i - 1] : null;
    const nextLine = i < sortedLines.length - 1 ? sortedLines[i + 1] : null;

    let gapBefore = false;
    if (prevLine !== null && line - prevLine > 1) {
      const trimmed = trimAbsentLines(prevLine + 1, line - 1, absentLines);
      if (trimmed) {
        gapBefore = true;
        segments.push({
          type: "gap",
          // eslint-disable-next-line i18next/no-literal-string
          id: `mid:${trimmed.startLine}-${trimmed.endLine}`,
          position: "middle",
          startLine: trimmed.startLine,
          endLine: trimmed.endLine,
          hiddenCount: trimmed.hiddenCount,
        });
      }
    } else if (i === 0) {
      gapBefore = true;
    }

    let gapAfter = false;
    if (nextLine !== null && nextLine - line > 1) {
      gapAfter = Boolean(trimAbsentLines(line + 1, nextLine - 1, absentLines));
    } else if (i === sortedLines.length - 1) {
      gapAfter = true;
    }

    segments.push({
      type: "row",
      line,
      record,
      isFocal: focalLines.has(line),
      isFirstInHunk: gapBefore,
      isLastInHunk: gapAfter,
    });
  }

  // Optional bottom gap after the last visible row
  const lastLine = sortedLines[sortedLines.length - 1];
  if (bounds && lastLine < bounds.max) {
    const trimmed = trimAbsentLines(lastLine + 1, bounds.max, absentLines);
    if (trimmed) {
      segments.push({
        type: "gap",
        // eslint-disable-next-line i18next/no-literal-string
        id: `bot:${trimmed.startLine}-${trimmed.endLine}`,
        position: "bottom",
        startLine: trimmed.startLine,
        endLine: trimmed.endLine,
        hiddenCount: trimmed.hiddenCount,
      });
    }
  }

  return segments;
}

/**
 * Computes the inclusive line range `[startLine, endLine]` to fetch when
 * expanding a gap in the given direction by `step` rows.
 *
 * - `"down"`: expands downward from the hunk above (lines immediately following `startLine`).
 * - `"up"`: expands upward from the hunk below (lines immediately preceding `endLine`).
 * - `"all"`: expands the entire gap (capped to `maxBatch`).
 */
export function computeGapExpandRange(
  gap: Pick<SourceRowGapSegment, "startLine" | "endLine" | "position">,
  direction: SourceRowExpandDirection,
  step: number,
  maxBatch = 200
): { startLine: number; endLine: number } {
  const safeStep = Math.max(1, Math.min(Math.trunc(step), maxBatch));
  if (direction === "all") {
    const end = Math.min(gap.endLine, gap.startLine + maxBatch - 1);
    return { startLine: gap.startLine, endLine: end };
  }
  if (direction === "up") {
    const start = Math.max(gap.startLine, gap.endLine - safeStep + 1);
    return { startLine: start, endLine: gap.endLine };
  }
  // direction === "down"
  const end = Math.min(gap.endLine, gap.startLine + safeStep - 1);
  return { startLine: gap.startLine, endLine: end };
}

/**
 * Formats an inclusive `[startLine, endLine]` span into the appropriate
 * `/source-rows` query parameter (`sourceRows` when `_source_row` exists,
 * or 0-based `rows` for legacy Parquet files without `_source_row`).
 */
export function formatLineRangeQueryParam(
  startLine: number,
  endLine: number,
  hasSourceRow: boolean
): { param: "sourceRows" | "rows"; value: string } {
  if (hasSourceRow) {
    return {
      param: "sourceRows",
      value: startLine === endLine ? `${startLine}` : `${startLine}-${endLine}`,
    };
  }
  const pStart = Math.max(0, startLine - 1);
  const pEnd = Math.max(pStart, endLine - 1);
  return {
    param: "rows",
    value: pStart === pEnd ? `${pStart}` : `${pStart}-${pEnd}`,
  };
}
