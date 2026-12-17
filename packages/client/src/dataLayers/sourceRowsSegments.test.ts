import {
  SourceRowRecord,
  buildSourceRowSegments,
  computeGapExpandRange,
  computeSourceLineBounds,
  formatLineRangeQueryParam,
  getRowLineNumber,
} from "./sourceRowsSegments";

function makeRow(line: number, parquetRow = line): SourceRowRecord {
  return {
    parquetRow,
    sourceRow: line,
    values: { depth: 4.6, site: "ABALONE_POINT_1" },
  };
}

describe("sourceRowsSegments", () => {
  test("getRowLineNumber prefers _source_row and falls back to 1-based parquetRow", () => {
    expect(getRowLineNumber({ parquetRow: 10, sourceRow: 32725, values: {} }, true)).toBe(32725);
    expect(getRowLineNumber({ parquetRow: 10, sourceRow: null, values: {} }, true)).toBe(11);
    expect(getRowLineNumber({ parquetRow: 0, sourceRow: 99, values: {} }, false)).toBe(1);
  });

  test("computeSourceLineBounds uses footer sourceRowRange and falls back cleanly", () => {
    expect(
      computeSourceLineBounds({
        totalRows: 2397226,
        hasSourceRow: true,
        sourceRowRange: { min: 2, max: 2397227 },
      })
    ).toEqual({ min: 2, max: 2397227 });

    // Legacy table without _source_row
    expect(
      computeSourceLineBounds({
        totalRows: 40,
        hasSourceRow: false,
        sourceRowRange: null,
      })
    ).toEqual({ min: 1, max: 40 });

    // Older server without sourceRowRange assumes header row at line 1
    expect(
      computeSourceLineBounds({
        totalRows: 100,
        hasSourceRow: true,
        sourceRowRange: null,
      })
    ).toEqual({ min: 2, max: 101 });
  });

  test("buildSourceRowSegments creates top, middle, and bottom gaps around disjoint focal rows", () => {
    const rows = new Map<number, SourceRowRecord>([
      [32725, makeRow(32725)],
      [32726, makeRow(32726)],
      [66112, makeRow(66112)],
      [66114, makeRow(66114)],
    ]);
    const focal = new Set([32725, 32726, 66112, 66114]);
    const segments = buildSourceRowSegments({
      rowsByLine: rows,
      focalLines: focal,
      bounds: { min: 2, max: 100000 },
    });

    expect(segments.map((s) => (s.type === "gap" ? `${s.position}:${s.startLine}-${s.endLine}(${s.hiddenCount})` : `row:${s.line}:${s.isFocal ? "F" : "C"}`))).toEqual([
      "top:2-32724(32723)",
      "row:32725:F",
      "row:32726:F",
      "middle:32727-66111(33385)",
      "row:66112:F",
      "middle:66113-66113(1)",
      "row:66114:F",
      "bottom:66115-100000(33886)",
    ]);
  });

  test("expanding a gap stitches rows cleanly and eliminates top/middle/bottom gaps at boundaries", () => {
    const rows = new Map<number, SourceRowRecord>([
      [2, makeRow(2)],
      [3, makeRow(3)],
      [4, makeRow(4)],
      [5, makeRow(5)],
    ]);
    const focal = new Set([2, 5]);
    const segments = buildSourceRowSegments({
      rowsByLine: rows,
      focalLines: focal,
      bounds: { min: 2, max: 5 },
    });

    expect(segments.every((s) => s.type === "row")).toBe(true);
    expect(
      segments.map((s) => (s.type === "row" ? `${s.line}:${s.isFocal}` : ""))
    ).toEqual(["2:true", "3:false", "4:false", "5:true"]);
  });

  test("absentLines suppresses unfillable gaps (e.g. skipped blank CSV lines)", () => {
    const rows = new Map<number, SourceRowRecord>([
      [10, makeRow(10)],
      [12, makeRow(12)],
    ]);
    const segments = buildSourceRowSegments({
      rowsByLine: rows,
      focalLines: new Set([10, 12]),
      bounds: { min: 10, max: 12 },
      absentLines: new Set([11]),
    });
    expect(segments.filter((s) => s.type === "gap")).toHaveLength(0);
    expect(segments).toHaveLength(2);
  });

  test("computeGapExpandRange respects direction, step, and bounds", () => {
    const largeGap = { startLine: 32727, endLine: 66111, position: "middle" as const };
    expect(computeGapExpandRange(largeGap, "down", 20)).toEqual({
      startLine: 32727,
      endLine: 32746,
    });
    expect(computeGapExpandRange(largeGap, "up", 20)).toEqual({
      startLine: 66092,
      endLine: 66111,
    });

    const smallGap = { startLine: 99493, endLine: 99493, position: "middle" as const };
    expect(computeGapExpandRange(smallGap, "all", 20)).toEqual({
      startLine: 99493,
      endLine: 99493,
    });

    const topSmall = { startLine: 2, endLine: 8, position: "top" as const };
    expect(computeGapExpandRange(topSmall, "up", 20)).toEqual({
      startLine: 2,
      endLine: 8,
    });
  });

  test("formatLineRangeQueryParam uses sourceRows for CSV lines and 0-based rows for legacy files", () => {
    expect(formatLineRangeQueryParam(32727, 32746, true)).toEqual({
      param: "sourceRows",
      value: "32727-32746",
    });
    expect(formatLineRangeQueryParam(99493, 99493, true)).toEqual({
      param: "sourceRows",
      value: "99493",
    });
    expect(formatLineRangeQueryParam(1, 20, false)).toEqual({
      param: "rows",
      value: "0-19",
    });
  });
});
