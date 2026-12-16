import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  availableHistogramResolutions,
  computeSiteOrientation,
  chooseTimelineResolution,
  generateCalendarPeriods,
  binEpochToPeriodIndex,
  rebinNativeHistogram,
} from "../lib/authoringHelpers.js";

describe("computeSiteOrientation", () => {
  it("detects north-south orientation on California coastal sites and sorts north to south", () => {
    const sites = [
      { joinKey: "SD_LAJOLLA", lon: -117.27, lat: 32.85 },
      { joinKey: "MENDOCINO", lon: -123.82, lat: 39.36 },
      { joinKey: "MONTEREY", lon: -121.9, lat: 36.62 },
      { joinKey: "CRESCENT_CITY", lon: -124.2, lat: 41.75 },
    ];
    const result = computeSiteOrientation(sites);
    assert.equal(result.orientation, "north-south");
    assert.ok(result.latSpanKm > result.lonSpanKm);
    assert.deepEqual(
      result.orderedSites.map((s) => s.joinKey),
      ["CRESCENT_CITY", "MENDOCINO", "MONTEREY", "SD_LAJOLLA"]
    );
  });

  it("detects west-east orientation on Gulf Coast sites and sorts west to east", () => {
    const sites = [
      { joinKey: "TAMPA", lon: -82.6, lat: 27.7 },
      { joinKey: "CORPUS_CHRISTI", lon: -97.1, lat: 27.8 },
      { joinKey: "GALVESTON", lon: -94.8, lat: 29.3 },
      { joinKey: "MOBILE", lon: -88.0, lat: 30.2 },
    ];
    const result = computeSiteOrientation(sites);
    assert.equal(result.orientation, "west-east");
    assert.ok(result.lonSpanKm > result.latSpanKm);
    assert.deepEqual(
      result.orderedSites.map((s) => s.joinKey),
      ["CORPUS_CHRISTI", "GALVESTON", "MOBILE", "TAMPA"]
    );
  });

  it("handles empty and single-site inputs cleanly", () => {
    const empty = computeSiteOrientation([]);
    assert.equal(empty.orientation, "north-south");
    assert.deepEqual(empty.orderedSites, []);

    const one = computeSiteOrientation([{ joinKey: "A", lon: -120, lat: 34 }]);
    assert.equal(one.orientation, "north-south");
    assert.equal(one.orderedSites.length, 1);
  });
});

describe("calendar-grid timeline helpers", () => {
  it("generates dense, gap-preserving calendar periods without collapsing empty months or days", () => {
    const months = generateCalendarPeriods("2020-01-15", "2020-06-02", "month");
    assert.deepEqual(
      months.map((p) => p.key),
      ["2020-01", "2020-02", "2020-03", "2020-04", "2020-05", "2020-06"]
    );
    // Half-open adjacency check: each period's endSec equals next period's startSec
    for (let i = 0; i < months.length - 1; i++) {
      assert.equal(months[i].endSec, months[i + 1].startSec);
    }

    // Leap year February 2020 has 29 days
    const leapDays = generateCalendarPeriods("2020-02-27", "2020-03-02", "day");
    assert.deepEqual(
      leapDays.map((p) => p.key),
      ["2020-02-27", "2020-02-28", "2020-02-29", "2020-03-01", "2020-03-02"]
    );

    const quarters = generateCalendarPeriods("2020-02-01", "2021-04-15", "quarter");
    assert.deepEqual(
      quarters.map((p) => p.key),
      ["2020-Q1", "2020-Q2", "2020-Q3", "2020-Q4", "2021-Q1", "2021-Q2"]
    );

    const years = generateCalendarPeriods("2018", "2022", "year");
    assert.deepEqual(
      years.map((p) => p.key),
      ["2018", "2019", "2020", "2021", "2022"]
    );

    const weeks = generateCalendarPeriods("2024-01-03", "2024-01-24", "week");
    assert.deepEqual(
      weeks.map((p) => p.key),
      ["2024-W01", "2024-W02", "2024-W03", "2024-W04"]
    );
    // Weeks are Monday-aligned UTC
    assert.equal(new Date(weeks[0].startIso).getUTCDay(), 1);
  });

  it("chooses the finest resolution fitting within maxColumns", () => {
    assert.equal(chooseTimelineResolution("2024-01-01", "2024-02-15", "day", 60), "day");
    assert.equal(chooseTimelineResolution("2020-01-01", "2024-12-31", "day", 120), "month");
    assert.equal(chooseTimelineResolution("1999-01-01", "2025-12-31", "month", 120), "quarter");
    assert.equal(chooseTimelineResolution("1999-01-01", "2025-12-31", "year", 120), "year");
  });

  it("bins epoch timestamps into half-open [startSec, endSec) periods", () => {
    const periods = generateCalendarPeriods("2020-01-01", "2020-03-31", "month");
    assert.equal(binEpochToPeriodIndex(periods[0].startSec - 1, periods), -1);
    assert.equal(binEpochToPeriodIndex(periods[0].startSec, periods), 0);
    assert.equal(binEpochToPeriodIndex(periods[0].endSec - 1, periods), 0);
    assert.equal(binEpochToPeriodIndex(periods[0].endSec, periods), 1);
    assert.equal(binEpochToPeriodIndex(periods[2].endSec, periods), -1);
  });

  it("lists available histogram resolutions at or coarser than native granularity", () => {
    assert.deepEqual(availableHistogramResolutions("day"), [
      "day",
      "week",
      "month",
      "quarter",
      "year",
    ]);
    assert.deepEqual(availableHistogramResolutions("month"), [
      "month",
      "quarter",
      "year",
    ]);
    assert.deepEqual(availableHistogramResolutions("year"), ["year"]);
  });

  it("re-bins sparse native histogram buckets into dense gap-preserving periods", () => {
    const histogram = {
      resolution: "day" as const,
      buckets: [
        {
          key: "2024-01-01",
          startSec: Date.UTC(2024, 0, 1) / 1000,
          replicateCount: 3,
          observationCount: 30,
        },
        {
          key: "2024-01-03",
          startSec: Date.UTC(2024, 0, 3) / 1000,
          replicateCount: 5,
          observationCount: 50,
        },
        {
          key: "2024-03-02",
          startSec: Date.UTC(2024, 2, 2) / 1000,
          replicateCount: 2,
          observationCount: 20,
        },
      ],
    };

    const daily = rebinNativeHistogram(histogram, "day");
    assert.equal(daily.resolution, "day");
    // Jan 1..Mar 2 in leap year 2024 = 31 + 29 + 2 = 62 days
    assert.equal(daily.periods.length, 62);
    assert.equal(daily.periods[0].replicateCount, 3);
    assert.equal(daily.periods[1].replicateCount, 0);
    assert.equal(daily.periods[2].replicateCount, 5);
    assert.equal(daily.periods[61].replicateCount, 2);

    const monthly = rebinNativeHistogram(histogram, "month");
    assert.equal(monthly.resolution, "month");
    assert.equal(monthly.periods.length, 3);
    assert.deepEqual(
      monthly.periods.map((p) => [p.key, p.replicateCount, p.observationCount]),
      [
        ["2024-01", 8, 80],
        ["2024-02", 0, 0],
        ["2024-03", 2, 20],
      ]
    );

    // Never refines below native resolution
    const monthlySource = {
      resolution: "month" as const,
      buckets: [
        {
          key: "2024-01",
          startSec: Date.UTC(2024, 0, 1) / 1000,
          replicateCount: 4,
          observationCount: 40,
        },
      ],
    };
    assert.equal(rebinNativeHistogram(monthlySource, "day").resolution, "month");
  });
});
