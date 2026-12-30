import {
  AuthoringCoverageSummary,
  AuthoringDiagnosticWarning,
  AuthoringSiteEntry,
  AuthoringTimelinePeriod,
  SentinelRuleHit,
  TimelineResolution,
} from "@seasketch/data-tables";

/** Tabs of the configuration modal, in workflow order (configure, then review). */
export type ConfigTab =
  | "basics"
  | "dates"
  | "sampling"
  | "species"
  | "cleaning"
  | "visualization"
  | "review";

/** Where the live preview is in its fetch cycle. */
export interface PreviewStatus {
  /** A newer preview is being computed for the current settings. */
  pending: boolean;
  /** Message from the last failed preview request, if any. */
  error: string | null;
}

export type IssueSeverity = "error" | "warning" | "info";

const SEVERITY_RANK: Record<IssueSeverity, number> = {
  info: 0,
  warning: 1,
  error: 2,
};

/**
 * Tab holding the settings that resolve a preview warning. `null` when the
 * fix is outside this modal (for example, site names that are not on the
 * map layer) or the code is not recognized.
 */
export function tabForWarningCode(code: string): ConfigTab | null {
  switch (code) {
    case "UNPARSEABLE_DATES":
      return "dates";
    case "WITHIN_EVENT_VARYING_COLUMNS":
      return "sampling";
    case "ZERO_POPULATION_MODE_MISMATCH":
    case "UNIFORM_SUBJECT_CHECKLIST":
    case "WEIGHT_COLUMN_NON_POSITIVE":
    case "WEIGHT_COLUMN_NON_NUMERIC":
      return "sampling";
    case "UNCONFIGURED_SENTINEL_CANDIDATES":
      return "cleaning";
    case "UNKNOWN_SUBJECTS":
    case "SUBJECTS_NEVER_OBSERVED":
      return "species";
    case "NODATA_MATCHED_KEY_COLUMN":
    case "EXCLUSION_TYPE_MISMATCH":
      return "cleaning";
    default:
      return null;
  }
}

function normalizeSeverity(severity: unknown): IssueSeverity {
  return severity === "error" || severity === "warning" ? severity : "info";
}

/**
 * Preview warnings with overlapping findings merged. When every species that
 * is never recorded above zero is also flagged as a possible placeholder
 * code, the "never recorded" warning repeats the placeholder prompt, so only
 * the prompt (the one with something to act on) is kept.
 */
export function distinctWarnings(
  summary: Pick<AuthoringCoverageSummary, "warnings" | "coverage" | "sentinels">
): AuthoringDiagnosticWarning[] {
  const { warnings, coverage, sentinels } = summary;
  const hasPlaceholderPrompt = warnings.some(
    (w) => w.code === "UNCONFIGURED_SENTINEL_CANDIDATES"
  );
  if (!hasPlaceholderPrompt || coverage.subjectSummariesTruncated) {
    return warnings;
  }
  const candidates = new Set(sentinels.candidates.map((c) => c.value));
  const neverRecorded = (coverage.subjectSummaries ?? []).filter(
    (s) => s.surveyedEvents > 0 && s.observedEvents === 0
  );
  const allAreCandidates =
    neverRecorded.length > 0 &&
    neverRecorded.length === (coverage.neverObservedSubjectCount ?? 0) &&
    neverRecorded.every((s) => candidates.has(s.subject));
  if (!allAreCandidates) return warnings;
  return warnings.filter((w) => w.code !== "SUBJECTS_NEVER_OBSERVED");
}

/** Most serious preview warning that points at each tab. */
export function worstIssueByTab(
  warnings: AuthoringDiagnosticWarning[]
): Partial<Record<ConfigTab, IssueSeverity>> {
  const result: Partial<Record<ConfigTab, IssueSeverity>> = {};
  for (const warning of warnings) {
    const tab = tabForWarningCode(warning.code);
    if (!tab) continue;
    const severity = normalizeSeverity(warning.severity);
    const existing = result[tab];
    if (!existing || SEVERITY_RANK[severity] > SEVERITY_RANK[existing]) {
      result[tab] = severity;
    }
  }
  return result;
}

export function countIssues(warnings: AuthoringDiagnosticWarning[]): {
  errors: number;
  warnings: number;
  notes: number;
} {
  let errors = 0;
  let warningCount = 0;
  let notes = 0;
  for (const warning of warnings) {
    const severity = normalizeSeverity(warning.severity);
    if (severity === "error") errors += 1;
    else if (severity === "warning") warningCount += 1;
    else notes += 1;
  }
  return { errors, warnings: warningCount, notes };
}

export interface SurveyPeriodSummary {
  /** First time bin that contains at least one survey. */
  first: AuthoringTimelinePeriod;
  /** Last time bin that contains at least one survey. */
  last: AuthoringTimelinePeriod;
  /** Time bins with at least one survey, between `first` and `last` inclusive. */
  periodsWithSurveys: number;
  /** All time bins between `first` and `last` inclusive. */
  periodsInRange: number;
}

/**
 * Time bins that sit on the calendar. A table with no dates, or whose dates
 * could not be read, comes back with a single placeholder bin that holds
 * every survey and has no start date.
 */
export function datedPeriods(
  periods: AuthoringTimelinePeriod[]
): AuthoringTimelinePeriod[] {
  return periods.filter(
    (period) => typeof period.startIso === "string" && period.startIso !== ""
  );
}

/** Span of the surveys on the preview timeline, ignoring empty leading and trailing bins. */
export function summarizeSurveyPeriod(
  allPeriods: AuthoringTimelinePeriod[]
): SurveyPeriodSummary | null {
  const periods = datedPeriods(allPeriods);
  let firstIdx = -1;
  let lastIdx = -1;
  let periodsWithSurveys = 0;
  for (let i = 0; i < periods.length; i++) {
    if (periods[i].replicateCount > 0 || periods[i].eventCount > 0) {
      if (firstIdx === -1) firstIdx = i;
      lastIdx = i;
      periodsWithSurveys += 1;
    }
  }
  if (firstIdx === -1) return null;
  return {
    first: periods[firstIdx],
    last: periods[lastIdx],
    periodsWithSurveys,
    periodsInRange: lastIdx - firstIdx + 1,
  };
}

/**
 * Label for one end of the survey period. Year and month bins are spelled
 * out; quarter, week, and day bins use the bin key (`2020-Q1`, `2020-W05`,
 * `2020-03-15`), which is already exact.
 */
export function formatPeriodLabel(
  period: Pick<AuthoringTimelinePeriod, "key" | "startIso">,
  resolution: TimelineResolution,
  locale?: string
): string {
  if (resolution === "month") {
    const date = new Date(period.startIso);
    if (!Number.isNaN(date.getTime())) {
      return date.toLocaleDateString(locale, {
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      });
    }
  }
  return period.key;
}

export function formatCount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "0";
  }
  return Math.round(value).toLocaleString();
}

/** Percentage for a `0..1` share that never rounds a non-zero share to 0% or a partial share to 100%. */
export function formatShare(share: number | null | undefined): string {
  if (share === null || share === undefined || !Number.isFinite(share)) {
    return "0%";
  }
  if (share <= 0) return "0%";
  if (share >= 1) return "100%";
  const pct = share * 100;
  if (pct < 1) return "<1%";
  if (pct > 99) return ">99%";
  // eslint-disable-next-line i18next/no-literal-string
  return `${Math.round(pct)}%`;
}

/** Compact number for a measured value (min, mean, sum) of unknown magnitude. */
export function formatMeasurement(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  if (Number.isInteger(value)) return value.toLocaleString();
  const abs = Math.abs(value);
  if (abs >= 100) {
    return value.toLocaleString(undefined, { maximumFractionDigits: 1 });
  }
  if (abs >= 1) {
    return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }
  return value.toLocaleString(undefined, { maximumSignificantDigits: 3 });
}

function looksLikeYear(value: number): boolean {
  return Number.isInteger(value) && value >= 1800 && value <= 2200;
}

/**
 * Lowest and highest value of a numeric column. A column of years is written
 * without thousands separators (`1999`, not `1,999`).
 */
export function formatColumnRange(
  min: number,
  max: number
): { min: string; max: string } {
  if (looksLikeYear(min) && looksLikeYear(max)) {
    return { min: String(min), max: String(max) };
  }
  return { min: formatMeasurement(min), max: formatMeasurement(max) };
}

export function countSitesOnMap(sites: AuthoringSiteEntry[]): number {
  let count = 0;
  for (const site of sites) {
    if (site.matchedInOverlay) count += 1;
  }
  return count;
}

/** Rows and surveys matched by configured codes, split by what the code means. */
export function summarizeCodeHits(hits: SentinelRuleHit[]): {
  nothingSeenRows: number;
  nothingSeenSurveys: number;
  notCompletedRows: number;
  notCompletedSurveys: number;
} {
  const summary = {
    nothingSeenRows: 0,
    nothingSeenSurveys: 0,
    notCompletedRows: 0,
    notCompletedSurveys: 0,
  };
  for (const hit of hits) {
    if (hit.effect === "zero") {
      summary.nothingSeenRows += hit.matchedRows;
      summary.nothingSeenSurveys += hit.affectedEvents;
    } else {
      summary.notCompletedRows += hit.matchedRows;
      summary.notCompletedSurveys += hit.affectedEvents;
    }
  }
  return summary;
}

/** Read a string array out of an untrusted `warning.details` field. */
export function stringArrayDetail(
  details: unknown,
  key: string
): string[] {
  if (details === null || typeof details !== "object") return [];
  if (!(key in details)) return [];
  const value = (details as Record<string, unknown>)[key];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}
