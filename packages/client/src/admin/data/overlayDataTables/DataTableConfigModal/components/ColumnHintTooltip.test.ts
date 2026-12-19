import { GeostatsAttribute } from "@seasketch/geostats-types";
import {
  buildCategoricalTooltipData,
  buildColumnTooltipData,
  buildNumericTooltipData,
  MAX_TOOLTIP_VALUES,
} from "./ColumnHintTooltip";

describe("ColumnHintTooltip data builders", () => {
  test("truncates categorical values past 12 sorted by frequency", () => {
    const values: Record<string, number> = {};
    for (let i = 1; i <= 18; i += 1) {
      values[`val_${i}`] = i * 10;
    }
    const attr: GeostatsAttribute = {
      attribute: "zone",
      type: "string",
      count: 1000,
      countDistinct: 25,
      values,
    };

    const data = buildCategoricalTooltipData(attr);
    expect(data).not.toBeNull();
    expect(data?.values).toHaveLength(MAX_TOOLTIP_VALUES);
    expect(data?.values[0]).toBe("val_18");
    expect(data?.remainingCount).toBe(25 - MAX_TOOLTIP_VALUES);
    expect(data?.totalDistinct).toBe(25);
  });

  test("breaks categorical frequency ties alphabetically", () => {
    const attr: GeostatsAttribute = {
      attribute: "campus",
      type: "string",
      count: 30,
      countDistinct: 3,
      values: { UCSB: 10, HSU: 10, UCSC: 10 },
    };

    const data = buildCategoricalTooltipData(attr);
    expect(data?.values).toEqual(["HSU", "UCSB", "UCSC"]);
    expect(data?.totalDistinct).toBe(3);
    expect(data?.remainingCount).toBe(0);
  });

  test("builds 1-bar-per-integer histogram for discrete integer ranges", () => {
    const attr: GeostatsAttribute = {
      attribute: "month",
      type: "number",
      count: 100,
      countDistinct: 3,
      min: 6,
      max: 10,
      values: { "6": 20, "8": 50, "10": 30 },
    };

    const data = buildNumericTooltipData(attr);
    expect(data).not.toBeNull();
    expect(data?.bins.map((b) => [b.start, b.count])).toEqual([
      [6, 20],
      [7, 0],
      [8, 50],
      [9, 0],
      [10, 30],
    ]);
    expect(data?.isComplete).toBe(true);
    expect(data?.median).toBe(8);
    expect(data?.mean).toBeCloseTo(8.2, 5);
  });

  test("builds 20 equal-width bins for continuous values and flags truncated stats", () => {
    const attr: GeostatsAttribute = {
      attribute: "depth",
      type: "number",
      count: 5000,
      countDistinct: 1200,
      min: 1.5,
      max: 29.5,
      values: { "2.0": 40, "15.5": 120, "29.0": 10 },
    };

    const data = buildColumnTooltipData(attr);
    expect(data?.kind).toBe("numeric");
    if (data?.kind === "numeric") {
      expect(data.bins).toHaveLength(20);
      expect(data.isComplete).toBe(false);
      expect(data.mean).toBeNull();
      expect(data.median).toBeNull();
      expect(data.maxBinCount).toBe(120);
    }
  });

  test("handles missing or malformed values safely", () => {
    expect(buildColumnTooltipData(undefined)).toBeNull();
    expect(
      buildNumericTooltipData({
        attribute: "empty",
        type: "number",
        count: 0,
        countDistinct: 0,
        values: {},
      })
    ).toBeNull();
  });
});
