/**
 * Pure authoring helpers shared between the DuckDB preview/compiler and the
 * client Preview tab:
 *   - Automatic cosine-corrected N-S vs W-E site ordering
 *   - Dense, gap-preserving UTC calendar grid generation (`day | week | month | quarter | year`)
 */
import {
  AuthoringNativeHistogram,
  AuthoringTimelinePeriod,
  SiteOrientation,
  TimelineResolution,
} from "./diagnostics.js";

/** Minimal geographic site descriptor used to orient and sort sites along a coastline or transect. */
export interface OverlaySitePoint {
  joinKey: string;
  label?: string;
  /** WGS84 longitude in decimal degrees. */
  lon: number;
  /** WGS84 latitude in decimal degrees. */
  lat: number;
}

/** Result of `computeSiteOrientation`, including span diagnostics and the geographically ordered sites. */
export interface SiteOrientationResult<T extends OverlaySitePoint = OverlaySitePoint> {
  orientation: SiteOrientation;
  /** North-south geographic span across sites in kilometers. */
  latSpanKm: number;
  /** Cosine-corrected east-west geographic span across sites in kilometers. */
  lonSpanKm: number;
  /** Deterministically sorted copy (`lat DESC` for `"north-south"`, `lon ASC` for `"west-east"`). */
  orderedSites: T[];
}

const KM_PER_DEG_LAT = 111.32;

/**
 * Determines whether a set of geographic sites is oriented primarily
 * north-south (`latSpanKm >= lonSpanKm`) or west-east (`lonSpanKm > latSpanKm`)
 * using cosine-corrected longitude span at the midpoint latitude, and returns
 * a deterministically sorted copy (`lat DESC` for N-S, `lon ASC` for W-E).
 */
export function computeSiteOrientation<T extends OverlaySitePoint>(
  sites: readonly T[]
): SiteOrientationResult<T> {
  if (sites.length === 0) {
    return {
      orientation: "north-south",
      latSpanKm: 0,
      lonSpanKm: 0,
      orderedSites: [],
    };
  }

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;

  for (const s of sites) {
    if (Number.isFinite(s.lat)) {
      if (s.lat < minLat) minLat = s.lat;
      if (s.lat > maxLat) maxLat = s.lat;
    }
    if (Number.isFinite(s.lon)) {
      if (s.lon < minLon) minLon = s.lon;
      if (s.lon > maxLon) maxLon = s.lon;
    }
  }

  const latSpanKm =
    Number.isFinite(minLat) && Number.isFinite(maxLat)
      ? Math.max(0, maxLat - minLat) * KM_PER_DEG_LAT
      : 0;
  const midLatRad =
    Number.isFinite(minLat) && Number.isFinite(maxLat)
      ? (((minLat + maxLat) / 2) * Math.PI) / 180
      : 0;
  const lonSpanKm =
    Number.isFinite(minLon) && Number.isFinite(maxLon)
      ? Math.max(0, maxLon - minLon) * KM_PER_DEG_LAT * Math.abs(Math.cos(midLatRad))
      : 0;

  const orientation: SiteOrientation =
    latSpanKm >= lonSpanKm ? "north-south" : "west-east";

  const orderedSites = [...sites].sort((a, b) => {
    if (orientation === "north-south") {
      if (b.lat !== a.lat) return b.lat - a.lat;
      if (a.lon !== b.lon) return a.lon - b.lon;
    } else {
      if (a.lon !== b.lon) return a.lon - b.lon;
      if (b.lat !== a.lat) return b.lat - a.lat;
    }
    return a.joinKey < b.joinKey ? -1 : a.joinKey > b.joinKey ? 1 : 0;
  });

  return {
    orientation,
    latSpanKm,
    lonSpanKm,
    orderedSites,
  };
}

/** Single half-open UTC calendar bucket (`[startSec, endSec)`) emitted by `generateCalendarPeriods`. */
export interface CalendarPeriod {
  /** Period key formatted for its resolution (`"2020"`, `"2020-Q1"`, `"2020-03"`, `"2020-W05"`, `"2020-03-15"`). */
  key: string;
  /** Inclusive UTC ISO-8601 start timestamp. */
  startIso: string;
  /** Exclusive UTC ISO-8601 end timestamp. */
  endIso: string;
  /** Inclusive UTC Unix epoch seconds. */
  startSec: number;
  /** Exclusive UTC Unix epoch seconds. */
  endSec: number;
}

const RESOLUTION_ORDER: readonly TimelineResolution[] = [
  "day",
  "week",
  "month",
  "quarter",
  "year",
];

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function pad4(n: number): string {
  return String(n).padStart(4, "0");
}

function parseUtcDate(iso: string): Date {
  const trimmed = iso.trim();
  // Accept YYYY, YYYY-MM, YYYY-MM-DD, or full ISO timestamps.
  if (/^\d{4}$/.test(trimmed)) {
    return new Date(Date.UTC(Number(trimmed), 0, 1));
  }
  if (/^\d{4}-\d{2}$/.test(trimmed)) {
    const [y, m] = trimmed.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, 1));
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [y, m, d] = trimmed.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d));
  }
  const ms = Date.parse(trimmed);
  if (Number.isNaN(ms)) {
    throw new RangeError(`Invalid ISO date string: "${iso}"`);
  }
  return new Date(ms);
}

function floorToPeriodStartUtc(date: Date, resolution: TimelineResolution): Date {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth();
  const d = date.getUTCDate();
  switch (resolution) {
    case "year":
      return new Date(Date.UTC(y, 0, 1));
    case "quarter": {
      const qMonth = Math.floor(m / 3) * 3;
      return new Date(Date.UTC(y, qMonth, 1));
    }
    case "month":
      return new Date(Date.UTC(y, m, 1));
    case "week": {
      // ISO week: Monday = 0 .. Sunday = 6
      const dow = (date.getUTCDay() + 6) % 7;
      return new Date(Date.UTC(y, m, d - dow));
    }
    case "day":
      return new Date(Date.UTC(y, m, d));
  }
}

function advancePeriodUtc(start: Date, resolution: TimelineResolution): Date {
  const y = start.getUTCFullYear();
  const m = start.getUTCMonth();
  const d = start.getUTCDate();
  switch (resolution) {
    case "year":
      return new Date(Date.UTC(y + 1, 0, 1));
    case "quarter":
      return new Date(Date.UTC(y, m + 3, 1));
    case "month":
      return new Date(Date.UTC(y, m + 1, 1));
    case "week":
      return new Date(Date.UTC(y, m, d + 7));
    case "day":
      return new Date(Date.UTC(y, m, d + 1));
  }
}

/** ISO-8601 week year and week number for a UTC date. */
function isoWeekParts(date: Date): { isoYear: number; isoWeek: number } {
  const utc = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
  );
  // Shift to Thursday of the same ISO week.
  const dow = (utc.getUTCDay() + 6) % 7;
  utc.setUTCDate(utc.getUTCDate() + 3 - dow);
  const isoYear = utc.getUTCFullYear();
  const jan4 = new Date(Date.UTC(isoYear, 0, 4));
  const jan4Dow = (jan4.getUTCDay() + 6) % 7;
  const week1Mon = new Date(Date.UTC(isoYear, 0, 4 - jan4Dow));
  const diffDays = Math.round((utc.getTime() - week1Mon.getTime()) / 86400000);
  const isoWeek = Math.floor(diffDays / 7) + 1;
  return { isoYear, isoWeek };
}

function formatPeriodKey(start: Date, resolution: TimelineResolution): string {
  const y = start.getUTCFullYear();
  const m = start.getUTCMonth() + 1;
  const d = start.getUTCDate();
  switch (resolution) {
    case "year":
      return pad4(y);
    case "quarter":
      return `${pad4(y)}-Q${Math.floor((m - 1) / 3) + 1}`;
    case "month":
      return `${pad4(y)}-${pad2(m)}`;
    case "week": {
      const { isoYear, isoWeek } = isoWeekParts(start);
      return `${pad4(isoYear)}-W${pad2(isoWeek)}`;
    }
    case "day":
      return `${pad4(y)}-${pad2(m)}-${pad2(d)}`;
  }
}

function estimatePeriodCount(
  minDate: Date,
  maxDate: Date,
  resolution: TimelineResolution
): number {
  const start = floorToPeriodStartUtc(minDate, resolution);
  const end = floorToPeriodStartUtc(maxDate, resolution);
  const diffMs = Math.max(0, end.getTime() - start.getTime());
  const diffDays = diffMs / 86400000;
  switch (resolution) {
    case "day":
      return Math.floor(diffDays) + 1;
    case "week":
      return Math.floor(diffDays / 7) + 1;
    case "month":
      return (
        (end.getUTCFullYear() - start.getUTCFullYear()) * 12 +
        (end.getUTCMonth() - start.getUTCMonth()) +
        1
      );
    case "quarter":
      return (
        (end.getUTCFullYear() - start.getUTCFullYear()) * 4 +
        (Math.floor(end.getUTCMonth() / 3) -
          Math.floor(start.getUTCMonth() / 3)) +
        1
      );
    case "year":
      return end.getUTCFullYear() - start.getUTCFullYear() + 1;
  }
}

/**
 * Picks the finest calendar resolution (starting at `preferredResolution`,
 * defaulting to `"year"` for multi-year spans or finest that fits) whose dense
 * uniform grid has at most `maxColumns` periods (default 120).
 */
export function chooseTimelineResolution(
  minIso: string,
  maxIso: string,
  preferredResolution?: TimelineResolution,
  maxColumns = 120
): TimelineResolution {
  const dMin = parseUtcDate(minIso);
  const dMax = parseUtcDate(maxIso);
  const lo = dMin.getTime() <= dMax.getTime() ? dMin : dMax;
  const hi = dMin.getTime() <= dMax.getTime() ? dMax : dMin;

  const startIdx = preferredResolution
    ? RESOLUTION_ORDER.indexOf(preferredResolution)
    : 0;
  for (let i = Math.max(0, startIdx); i < RESOLUTION_ORDER.length; i++) {
    const res = RESOLUTION_ORDER[i];
    if (estimatePeriodCount(lo, hi, res) <= maxColumns) {
      return res;
    }
  }
  return "year";
}

/**
 * Generates a dense, uniform, gap-preserving UTC calendar period sequence
 * covering `[minIso, maxIso]` at `resolution`. Empty calendar periods are
 * always emitted so histograms and Site x Time matrices never collapse gaps.
 */
export function generateCalendarPeriods(
  minIso: string,
  maxIso: string,
  resolution: TimelineResolution
): CalendarPeriod[] {
  const dMin = parseUtcDate(minIso);
  const dMax = parseUtcDate(maxIso);
  const lo = dMin.getTime() <= dMax.getTime() ? dMin : dMax;
  const hi = dMin.getTime() <= dMax.getTime() ? dMax : dMin;

  const firstStart = floorToPeriodStartUtc(lo, resolution);
  const lastStart = floorToPeriodStartUtc(hi, resolution);

  const periods: CalendarPeriod[] = [];
  let cursor = firstStart;
  while (cursor.getTime() <= lastStart.getTime()) {
    const next = advancePeriodUtc(cursor, resolution);
    periods.push({
      key: formatPeriodKey(cursor, resolution),
      startIso: cursor.toISOString(),
      endIso: next.toISOString(),
      startSec: Math.floor(cursor.getTime() / 1000),
      endSec: Math.floor(next.getTime() / 1000),
    });
    cursor = next;
  }
  return periods;
}

/**
 * Binary-searches a dense sorted `CalendarPeriod[]` array for the period
 * containing `epochSec` (`startSec <= epochSec < endSec`). Returns `-1` if out of bounds.
 */
export function binEpochToPeriodIndex(
  epochSec: number,
  periods: readonly CalendarPeriod[]
): number {
  let lo = 0;
  let hi = periods.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const p = periods[mid];
    if (epochSec < p.startSec) {
      hi = mid - 1;
    } else if (epochSec >= p.endSec) {
      lo = mid + 1;
    } else {
      return mid;
    }
  }
  return -1;
}

/**
 * Calendar resolutions available for binning a histogram whose recorded dates
 * have precision `nativeResolution` (never finer than the recorded data).
 */
export function availableHistogramResolutions(
  nativeResolution: TimelineResolution
): TimelineResolution[] {
  const idx = RESOLUTION_ORDER.indexOf(nativeResolution);
  if (idx < 0) return ["year"];
  return RESOLUTION_ORDER.slice(idx);
}

/**
 * Re-bins a sparse native-granularity histogram into a dense, gap-preserving
 * `AuthoringTimelinePeriod[]` array at `targetResolution` (clamped so it is
 * never finer than `histogram.resolution` and never exceeds `maxBins`).
 */
export function rebinNativeHistogram(
  histogram: AuthoringNativeHistogram,
  targetResolution: TimelineResolution,
  maxBins = 40000
): { resolution: TimelineResolution; periods: AuthoringTimelinePeriod[] } {
  if (!histogram.buckets || histogram.buckets.length === 0) {
    return { resolution: targetResolution, periods: [] };
  }

  let minSec = histogram.buckets[0].startSec;
  let maxSec = histogram.buckets[0].startSec;
  for (let i = 1; i < histogram.buckets.length; i++) {
    const s = histogram.buckets[i].startSec;
    if (s < minSec) minSec = s;
    if (s > maxSec) maxSec = s;
  }

  const minIso = new Date(minSec * 1000).toISOString();
  const maxIso = new Date(maxSec * 1000).toISOString();
  const nativeIdx = Math.max(0, RESOLUTION_ORDER.indexOf(histogram.resolution));
  const requestedIdx = Math.max(
    nativeIdx,
    RESOLUTION_ORDER.indexOf(targetResolution)
  );
  const effectiveResolution = chooseTimelineResolution(
    minIso,
    maxIso,
    RESOLUTION_ORDER[requestedIdx],
    maxBins
  );

  const calendar = generateCalendarPeriods(minIso, maxIso, effectiveResolution);
  const periods: AuthoringTimelinePeriod[] = calendar.map((p) => ({
    key: p.key,
    startIso: p.startIso,
    endIso: p.endIso,
    startSec: p.startSec,
    endSec: p.endSec,
    eventCount: 0,
    replicateCount: 0,
    observationCount: 0,
    siteCount: 0,
  }));

  for (const bucket of histogram.buckets) {
    const idx = binEpochToPeriodIndex(bucket.startSec, calendar);
    if (idx >= 0) {
      periods[idx].replicateCount += bucket.replicateCount;
      periods[idx].observationCount += bucket.observationCount;
    }
  }

  return { resolution: effectiveResolution, periods };
}
