import { describe, expect, it } from "@jest/globals";
import {
  AuthoringDiagnosticWarning,
  AuthoringTimelinePeriod,
} from "@seasketch/data-tables";
import {
  countIssues,
  datedPeriods,
  distinctWarnings,
  formatColumnRange,
  formatCount,
  formatMeasurement,
  formatPeriodLabel,
  formatShare,
  stringArrayDetail,
  summarizeCodeHits,
  summarizeSurveyPeriod,
  tabForWarningCode,
  worstIssueByTab,
} from "./previewInsights";

function warning(
  code: string,
  severity: AuthoringDiagnosticWarning["severity"]
): AuthoringDiagnosticWarning {
  return { code, severity, message: code };
}

function period(
  key: string,
  replicateCount: number,
  eventCount = replicateCount
): AuthoringTimelinePeriod {
  const startMs = Date.UTC(Number(key.slice(0, 4)), 0, 1);
  const endMs = Date.UTC(Number(key.slice(0, 4)) + 1, 0, 1);
  return {
    key,
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
    startSec: Math.floor(startMs / 1000),
    endSec: Math.floor(endMs / 1000),
    eventCount,
    replicateCount,
    observationCount: replicateCount * 3,
    siteCount: replicateCount > 0 ? 1 : 0,
  };
}

describe("previewInsights", () => {
  it("sends each warning to the tab that can resolve it", () => {
    expect(tabForWarningCode("UNPARSEABLE_DATES")).toBe("dates");
    expect(tabForWarningCode("WITHIN_EVENT_VARYING_COLUMNS")).toBe("sampling");
    expect(tabForWarningCode("ZERO_POPULATION_MODE_MISMATCH")).toBe("sampling");
    expect(tabForWarningCode("UNCONFIGURED_SENTINEL_CANDIDATES")).toBe(
      "cleaning"
    );
    expect(tabForWarningCode("NODATA_MATCHED_KEY_COLUMN")).toBe("cleaning");
    expect(tabForWarningCode("EXCLUSION_TYPE_MISMATCH")).toBe("cleaning");
    // Fixed outside this modal, or not recognized.
    expect(tabForWarningCode("UNMATCHED_JOIN_KEYS")).toBeNull();
    expect(tabForWarningCode("SOMETHING_NEW")).toBeNull();
  });

  it("keeps the most serious issue per tab", () => {
    const byTab = worstIssueByTab([
      warning("SUBJECTS_NEVER_OBSERVED", "info"),
      warning("ZERO_POPULATION_MODE_MISMATCH", "warning"),
      warning("UNKNOWN_SUBJECTS", "info"),
      warning("UNPARSEABLE_DATES", "error"),
      warning("UNMATCHED_JOIN_KEYS", "error"),
    ]);
    expect(byTab).toEqual({
      species: "info",
      sampling: "warning",
      dates: "error",
    });
    expect(worstIssueByTab([])).toEqual({});
  });

  it("merges the never-recorded warning into the placeholder prompt when they cover the same codes", () => {
    const species = (subject: string, observedEvents: number) => ({
      subject,
      surveyedEvents: 10,
      surveyedEventShare: 1,
      observedEvents,
      surveyedSites: 3,
      observedSites: observedEvents > 0 ? 1 : 0,
    });
    const candidate = (value: string) => ({
      column: "classcode",
      value,
      rowCount: 10,
      zeroOrNullShare: 1,
      sampleNotes: [],
    });
    const summary = (
      candidates: string[],
      neverObservedSubjectCount: number,
      truncated = false
    ) =>
      ({
        warnings: [
          warning("SUBJECTS_NEVER_OBSERVED", "warning"),
          warning("UNCONFIGURED_SENTINEL_CANDIDATES", "warning"),
          warning("UNPARSEABLE_DATES", "error"),
        ],
        coverage: {
          neverObservedSubjectCount,
          subjectSummariesTruncated: truncated,
          subjectSummaries: [
            species("NO_ORG", 0),
            species("AHEX", 0),
            species("SMYS", 4),
          ],
        },
        sentinels: { applied: [], candidates: candidates.map(candidate) },
      }) as unknown as Parameters<typeof distinctWarnings>[0];

    // Same codes in both: one finding.
    expect(
      distinctWarnings(summary(["NO_ORG", "AHEX"], 2)).map((w) => w.code)
    ).toEqual(["UNCONFIGURED_SENTINEL_CANDIDATES", "UNPARSEABLE_DATES"]);

    // A never-recorded species that is not a candidate keeps its own warning.
    expect(distinctWarnings(summary(["NO_ORG"], 2))).toHaveLength(3);
    // So does a list that may be incomplete.
    expect(distinctWarnings(summary(["NO_ORG", "AHEX"], 5))).toHaveLength(3);
    expect(distinctWarnings(summary(["NO_ORG", "AHEX"], 2, true))).toHaveLength(
      3
    );
  });

  it("counts issues by severity and treats unknown severities as notes", () => {
    expect(
      countIssues([
        warning("A", "error"),
        warning("B", "warning"),
        warning("C", "warning"),
        warning("D", "info"),
        { code: "E", severity: "critical", message: "E" } as unknown as AuthoringDiagnosticWarning,
      ])
    ).toEqual({ errors: 1, warnings: 2, notes: 2 });
  });

  it("finds the first and last periods with surveys", () => {
    expect(summarizeSurveyPeriod([])).toBeNull();
    expect(summarizeSurveyPeriod([period("1999", 0)])).toBeNull();

    // A table without readable dates comes back with one placeholder bin.
    const placeholder: AuthoringTimelinePeriod = {
      key: "all",
      startIso: "",
      endIso: "",
      startSec: 0,
      endSec: 0,
      eventCount: 40,
      replicateCount: 40,
      observationCount: 90,
      siteCount: 6,
    };
    expect(datedPeriods([placeholder])).toEqual([]);
    expect(summarizeSurveyPeriod([placeholder])).toBeNull();
    expect(datedPeriods([period("1999", 1), placeholder])).toHaveLength(1);

    const summary = summarizeSurveyPeriod([
      period("1998", 0),
      period("1999", 4),
      period("2000", 0),
      period("2001", 2),
      period("2002", 0),
    ]);
    expect(summary?.first.key).toBe("1999");
    expect(summary?.last.key).toBe("2001");
    expect(summary?.periodsWithSurveys).toBe(2);
    expect(summary?.periodsInRange).toBe(3);
  });

  it("labels month bins by name and other bins by key", () => {
    expect(
      formatPeriodLabel(
        { key: "1999-03", startIso: "1999-03-01T00:00:00.000Z" },
        "month",
        "en-US"
      )
    ).toBe("Mar 1999");
    expect(
      formatPeriodLabel(
        { key: "1999-03", startIso: "not a date" },
        "month",
        "en-US"
      )
    ).toBe("1999-03");
    expect(
      formatPeriodLabel(
        { key: "2020-Q1", startIso: "2020-01-01T00:00:00.000Z" },
        "quarter"
      )
    ).toBe("2020-Q1");
    expect(
      formatPeriodLabel(
        { key: "2020", startIso: "2020-01-01T00:00:00.000Z" },
        "year"
      )
    ).toBe("2020");
  });

  it("never rounds a partial share to 0% or 100%", () => {
    expect(formatShare(0)).toBe("0%");
    expect(formatShare(1)).toBe("100%");
    expect(formatShare(0.004)).toBe("<1%");
    expect(formatShare(0.996)).toBe(">99%");
    expect(formatShare(0.5)).toBe("50%");
    expect(formatShare(null)).toBe("0%");
    expect(formatShare(undefined)).toBe("0%");
    expect(formatShare(Number.NaN)).toBe("0%");
  });

  it("formats counts and measurements defensively", () => {
    expect(formatCount(null)).toBe("0");
    expect(formatCount(undefined)).toBe("0");
    expect(formatCount(Number.NaN)).toBe("0");
    expect(formatCount(12)).toBe("12");
    expect(formatMeasurement(null)).toBe("—");
    expect(formatMeasurement(undefined)).toBe("—");
    expect(formatMeasurement(Number.POSITIVE_INFINITY)).toBe("—");
    expect(formatMeasurement(7)).toBe("7");
    expect(formatMeasurement(0.012345)).toBe("0.0123");
    expect(formatMeasurement(0.2)).toBe("0.2");
    // Years are not given thousands separators; other numbers are.
    expect(formatColumnRange(1999, 2025)).toEqual({
      min: "1999",
      max: "2025",
    });
    expect(formatColumnRange(1, 10000)).toEqual({ min: "1", max: "10,000" });
    expect(formatColumnRange(0.2, 33.5)).toEqual({ min: "0.2", max: "33.5" });
  });

  it("splits code matches by what the code means", () => {
    expect(summarizeCodeHits([])).toEqual({
      nothingSeenRows: 0,
      nothingSeenSurveys: 0,
      notCompletedRows: 0,
      notCompletedSurveys: 0,
    });
    expect(
      summarizeCodeHits([
        { ruleId: "a", effect: "zero", matchedRows: 10, affectedEvents: 8 },
        { ruleId: "b", effect: "zero", matchedRows: 5, affectedEvents: 5 },
        { ruleId: "c", effect: "null", matchedRows: 3, affectedEvents: 2 },
      ])
    ).toEqual({
      nothingSeenRows: 15,
      nothingSeenSurveys: 13,
      notCompletedRows: 3,
      notCompletedSurveys: 2,
    });
  });

  it("reads string arrays out of untrusted warning details", () => {
    expect(stringArrayDetail(null, "columns")).toEqual([]);
    expect(stringArrayDetail(undefined, "columns")).toEqual([]);
    expect(stringArrayDetail("columns", "columns")).toEqual([]);
    expect(stringArrayDetail(42, "columns")).toEqual([]);
    expect(stringArrayDetail({}, "columns")).toEqual([]);
    expect(stringArrayDetail({ columns: "depth" }, "columns")).toEqual([]);
    expect(stringArrayDetail({ columns: null }, "columns")).toEqual([]);
    expect(
      stringArrayDetail({ columns: ["depth", 3, null, "observer"] }, "columns")
    ).toEqual(["depth", "observer"]);
  });
});
