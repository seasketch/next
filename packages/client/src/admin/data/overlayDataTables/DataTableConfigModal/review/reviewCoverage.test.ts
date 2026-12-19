import {
  AuthoringSiteMatrix,
  AuthoringTimelinePeriod,
} from "@seasketch/data-tables";
import { reviewCoverage } from "./reviewCoverage";

function period(key: string, events: number): AuthoringTimelinePeriod {
  return {
    key,
    startIso: key ? new Date(key).toISOString() : "",
    endIso: "",
    startSec: 0,
    endSec: 0,
    eventCount: events,
    replicateCount: events,
    observationCount: 0,
    siteCount: events,
  };
}

const siteMatrix: AuthoringSiteMatrix = {
  orientation: "north-south",
  latSpanKm: 0,
  lonSpanKm: 0,
  sites: [4, 1, 0, 1].map((totalEvents, i) => ({
    joinKey: String(i),
    totalEvents,
    totalReplicates: totalEvents,
    totalObservations: 0,
    matchedInOverlay: i !== 3,
  })),
  cells: [
    [0, 0, 1, 1, 0, 1, 0],
    [0, 0, 1, 1, 0, 1, 1],
    [0, 1, 1, 1, 0, 1, 0],
    [0, 3, 1, 1, 0, 1, 0],
    [1, 0, 1, 1, 0, 1, 1],
    [3, 1, 1, 1, 0, 1, 1],
  ],
};

test("counts sites once per year across categories, including zeros but not unmatched or empty sites", () => {
  const periods = [
    period("2020-01", 3),
    period("2020-02", 2),
    period("2021-01", 0),
    period("2022-01", 1),
  ];
  expect(
    reviewCoverage({ siteMatrix, timeline: { resolution: "month", periods } })
  ).toMatchObject({
    hasLayer: true,
    totalSites: 3,
    activeSites: 2,
    datedSites: 2,
    repeated: 1,
    consistent: 1,
    years: 2,
    annualSites: [
      { year: "2020", sites: 2 },
      { year: "2021", sites: 0 },
      { year: "2022", sites: 1 },
    ],
  });
});

test("does not infer map or time coverage from undated file keys", () => {
  const result = reviewCoverage({
    siteMatrix: {
      ...siteMatrix,
      sites: siteMatrix.sites.slice(0, 2),
      cells: [
        [0, 0, 4, 4, 0, 1],
        [1, 0, 1, 1, 0, 1],
      ],
    },
    timeline: { resolution: "year", periods: [period("", 5)] },
  });
  expect(result).toMatchObject({
    hasLayer: false,
    activeSites: 2,
    period: null,
    annualSites: [],
  });
});
