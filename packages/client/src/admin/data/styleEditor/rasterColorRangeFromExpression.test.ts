import { describe, expect, it } from "@jest/globals";
import { Expression } from "mapbox-gl";
import { rasterColorRangeFromExpression } from "./visualizationTypes";

const naturalBreaks: Expression = [
  "step",
  ["raster-value"],
  "transparent",
  0,
  "#0d0887",
  21.509721755981445,
  "#6a00a8",
  64.7794418334961,
  "#b12a90",
  149.80416870117188,
  "#e16462",
  409.74749755859375,
  "#fca636",
  656.683349609375,
  "#f0f921",
];

describe("rasterColorRangeFromExpression", () => {
  it("returns null for missing or non-expression values", () => {
    expect(rasterColorRangeFromExpression(null)).toBeNull();
    expect(rasterColorRangeFromExpression(undefined)).toBeNull();
    expect(rasterColorRangeFromExpression("interpolate")).toBeNull();
    expect(rasterColorRangeFromExpression({ 0: "step" })).toBeNull();
  });

  it("returns null when stops do not form a usable range", () => {
    expect(
      rasterColorRangeFromExpression(["step", ["raster-value"], "transparent"])
    ).toBeNull();
    expect(
      rasterColorRangeFromExpression([
        "interpolate",
        ["linear"],
        ["raster-value"],
        5,
        "#000000",
        5,
        "#ffffff",
      ])
    ).toBeNull();
  });

  it("uses the custom interpolate min and max", () => {
    expect(
      rasterColorRangeFromExpression([
        "interpolate",
        ["linear"],
        ["raster-value"],
        10,
        "#0d0887",
        55,
        "#b12a90",
        100,
        "#f0f921",
      ])
    ).toEqual([10, 100]);
  });

  it("uses classified step stops rather than the raster min/max", () => {
    expect(rasterColorRangeFromExpression(naturalBreaks)).toEqual([
      0, 656.683349609375,
    ]);
  });

  it("includes transparent padding when values outside the range are hidden", () => {
    expect(
      rasterColorRangeFromExpression([
        "interpolate",
        ["linear"],
        ["raster-value"],
        9.91,
        "transparent",
        10,
        "#0d0887",
        100,
        "#f0f921",
        100.09,
        "transparent",
      ])
    ).toEqual([9.91, 100.09]);
  });
});
