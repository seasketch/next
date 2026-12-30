import { AuthoringSiteEntry } from "@seasketch/data-tables";
import { encodeSiteOccupancy } from "@seasketch/data-tables";
import {
  mergeOccupancySegments,
  occupancySlots,
  orderSitesForRange,
} from "./GeographicRangeBar";

const sites: AuthoringSiteEntry[] = [
  {
    joinKey: "SOUTH",
    lat: 33,
    lon: -117,
    matchedInOverlay: true,
    totalReplicates: 1,
    totalEvents: 1,
    totalObservations: 1,
  },
  {
    joinKey: "NORTH",
    lat: 40,
    lon: -124,
    matchedInOverlay: true,
    totalReplicates: 1,
    totalEvents: 1,
    totalObservations: 1,
  },
  {
    joinKey: "MID",
    lat: 36,
    lon: -122,
    matchedInOverlay: true,
    totalReplicates: 1,
    totalEvents: 1,
    totalObservations: 0,
  },
];

const keys = ["MID", "NORTH", "SOUTH"];

test("display order follows coordinates while occupancy stays in join-key order", () => {
  expect(orderSitesForRange(sites, "north-south").map((site) => site.joinKey)).toEqual([
    "NORTH",
    "MID",
    "SOUTH",
  ]);
  const slots = occupancySlots({
    studySpan: { min: 33, max: 40, span: 7 },
    sites,
    occupancyKeys: keys,
    surveyedOccupancy: encodeSiteOccupancy([true, true, true]),
    observedOccupancy: encodeSiteOccupancy([false, true, true]),
    orientation: "north-south",
  });
  expect(slots?.map((slot) => slot.key)).toEqual(["NORTH", "MID", "SOUTH"]);
  const mid = slots?.find((slot) => slot.key === "MID");
  const north = slots?.find((slot) => slot.key === "NORTH");
  const south = slots?.find((slot) => slot.key === "SOUTH");
  expect(mid?.surveyed).toBe(true);
  expect(mid?.observed).toBe(false);
  expect(north && south && mid).toBeTruthy();
  expect(north!.left).toBeLessThan(mid!.left);
  expect(mid!.left + mid!.width).toBeLessThanOrEqual(south!.left + 0.01);
});

test("an unoccupied site between detections leaves a gap", () => {
  const slots = occupancySlots({
    studySpan: { min: 33, max: 40, span: 7 },
    sites,
    occupancyKeys: keys,
    surveyedOccupancy: encodeSiteOccupancy([false, true, true]),
    observedOccupancy: encodeSiteOccupancy([false, true, true]),
    orientation: "north-south",
  });
  expect(slots?.map((slot) => slot.key)).toEqual(["NORTH", "SOUTH"]);
  const north = slots![0];
  const south = slots![1];
  expect(north.left + north.width).toBeLessThan(south.left);
});

test("touching occupied sites merge into one square segment", () => {
  const slots = occupancySlots({
    studySpan: { min: 33, max: 40, span: 7 },
    sites,
    occupancyKeys: keys,
    surveyedOccupancy: encodeSiteOccupancy([true, true, true]),
    observedOccupancy: encodeSiteOccupancy([true, true, true]),
    orientation: "north-south",
  });
  const observed = mergeOccupancySegments(slots || [], "observed");
  expect(observed).toHaveLength(1);
  expect(observed[0].left).toBeCloseTo(slots![0].left);
  expect(observed[0].left + observed[0].width).toBeCloseTo(
    slots![2].left + slots![2].width
  );
});

test("a surveyed-only site keeps a gap between observed segments", () => {
  const slots = occupancySlots({
    studySpan: { min: 33, max: 40, span: 7 },
    sites,
    occupancyKeys: keys,
    surveyedOccupancy: encodeSiteOccupancy([true, true, true]),
    observedOccupancy: encodeSiteOccupancy([false, true, true]),
    orientation: "north-south",
  });
  const observed = mergeOccupancySegments(slots || [], "observed");
  expect(observed).toHaveLength(2);
  expect(observed[0].left + observed[0].width).toBeLessThan(observed[1].left);
});
