import { SuggestedRasterPresentation, type RasterInfo } from "@seasketch/geostats-types";
import type { AiDataAnalystNotes } from "ai-data-analyst";
import { describe, expect, it } from "vitest";
import {
  buildCategoricalRasterLayer,
  buildContinuousRasterLayer,
} from "../lib/builders/rasters";

function categoricalRasterInfo(): RasterInfo {
  return {
    presentation: SuggestedRasterPresentation.categorical,
    byteEncoding: true,
    bands: [
      {
        name: "b1",
        colorInterpretation: "Palette",
        base: 0,
        count: 2,
        minimum: 1,
        maximum: 2,
        interval: 1,
        noDataValue: 0,
        scale: null,
        offset: null,
        stats: {
          mean: 1,
          stdev: 0,
          equalInterval: {},
          geometricInterval: {},
          naturalBreaks: {},
          quantiles: {},
          standardDeviations: {},
          histogram: [],
          categories: [
            [1, 0.5],
            [2, 0.5],
          ],
        },
      },
    ],
  };
}

function continuousRasterInfo(): RasterInfo {
  return {
    presentation: SuggestedRasterPresentation.continuous,
    byteEncoding: false,
    bands: [
      {
        name: "b1",
        colorInterpretation: "Gray",
        base: 0,
        count: 100,
        minimum: 0,
        maximum: 1820.077932,
        interval: 1,
        noDataValue: null,
        scale: null,
        offset: null,
        stats: {
          mean: 200,
          stdev: 150,
          equalInterval: {},
          geometricInterval: {},
          naturalBreaks: {
            6: [
              [0, 21.509721755981445],
              [21.509721755981445, 64.7794418334961],
              [64.7794418334961, 149.80416870117188],
              [149.80416870117188, 409.74749755859375],
              [409.74749755859375, 656.683349609375],
              [656.683349609375, 1200],
              [1200, 1820.077932],
            ],
          },
          quantiles: {},
          standardDeviations: {},
          histogram: [],
        },
      },
    ],
  };
}

describe("buildContinuousRasterLayer", () => {
  it("keeps raster-color-range at the raster min/max for a continuous ramp", () => {
    const [layer] = buildContinuousRasterLayer(continuousRasterInfo());
    expect(layer.paint?.["raster-color-range"]).toEqual([0, 1820.077932]);
  });

  it("sets raster-color-range to the classified step stops", () => {
    const [layer] = buildContinuousRasterLayer(continuousRasterInfo(), {
      value_steps: "NATURAL_BREAKS",
      value_steps_n: 6,
    } as AiDataAnalystNotes);
    const rasterColor = layer.paint?.["raster-color"];
    expect(Array.isArray(rasterColor) && rasterColor[0]).toBe("step");
    const stops = (rasterColor as unknown[])
      .slice(3)
      .filter((_, i) => i % 2 === 0);
    expect(layer.paint?.["raster-color-range"]).toEqual([
      Math.min(...(stops as number[])),
      Math.max(...(stops as number[])),
    ]);
    expect(layer.paint?.["raster-color-range"]).not.toEqual([0, 1820.077932]);
  });
});

describe("buildCategoricalRasterLayer", () => {
  it("omits s:palette when the scale is a customPalette", () => {
    const [layer] = buildCategoricalRasterLayer(categoricalRasterInfo(), {
      custom_palette: { "1": "#2ca25f", "2": "#99d8c9" },
    } as AiDataAnalystNotes);
    expect(layer.metadata?.["s:type"]).toBe("Categorical Raster");
    expect(layer.metadata?.["s:palette"]).toBeUndefined();
  });

  it("records a named d3 categorical palette", () => {
    const [layer] = buildCategoricalRasterLayer(categoricalRasterInfo(), {
      palette: "schemeTableau10",
    } as AiDataAnalystNotes);
    expect(layer.metadata?.["s:palette"]).toBe("schemeTableau10");
  });
});
