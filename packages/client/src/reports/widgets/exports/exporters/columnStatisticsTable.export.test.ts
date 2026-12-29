import {
  SpatialMetricState,
  SketchGeometryType,
} from "../../../../generated/graphql";
import { exportColumnStatisticsTable } from "./columnStatisticsTable.export";
import { WidgetExporterInput } from "../types";

function tStub(key: string) {
  return key;
}

function populationGeostats() {
  return {
    layerCount: 1,
    layers: [
      {
        layer: "test",
        count: 10,
        geometry: "Polygon",
        attributeCount: 1,
        attributes: [
          {
            attribute: "Population",
            type: "number",
            count: 100,
            values: {},
            min: 0,
            max: 100,
            stats: {
              avg: 250,
              stdev: 1,
              equalInterval: {},
              naturalBreaks: {},
              quantiles: [],
              geometricInterval: {},
              standardDeviations: {},
              histogram: [],
            },
          },
        ],
      },
    ],
  };
}

function columnStatisticsExportInput(
  overrides: Partial<WidgetExporterInput> = {}
): WidgetExporterInput {
  return {
    dependencies: [
      {
        type: "column_values",
        subjectType: "fragments",
        stableId: "layerA",
        parameters: { includedColumns: ["Population"] },
      },
    ],
    metrics: [],
    sources: [
      {
        stableId: "layerA",
        sourceUrl: "https://example.com/a.geojson",
        tableOfContentsItem: { title: "Layer A" },
        geostats: populationGeostats(),
      } as WidgetExporterInput["sources"][0],
    ],
    geographies: [{ id: 1, name: "G1", translatedProps: {}, stableIds: [] }],
    componentSettings: { columns: ["Population"] },
    sketchClass: {
      id: 1,
      projectId: 1,
      geometryType: SketchGeometryType.Polygon,
      form: {} as WidgetExporterInput["sketchClass"]["form"],
      clippingGeographies: [{ id: 1 }],
      project: {} as WidgetExporterInput["sketchClass"]["project"],
      validChildren: [],
    },
    subject: {
      sketchId: 10,
      sketchName: "Sketch",
      isCollection: false,
      childSketches: [],
    },
    relatedFragments: [],
    t: tStub as WidgetExporterInput["t"],
    ...overrides,
  };
}

describe("exportColumnStatisticsTable totals", () => {
  const overlappingPopulation = {
    id: 1,
    type: "column_values",
    state: SpatialMetricState.Complete,
    value: {
      "*": {
        Population: {
          type: "number",
          count: 4,
          min: 10,
          max: 40,
          mean: 25,
          stdDev: 5,
          histogram: [],
          countDistinct: 4,
          sum: 6250,
        },
      },
    },
    sourceUrl: "https://example.com/a.geojson",
    subject: {
      __typename: "FragmentSubject",
      geographies: [1],
      sketches: [10],
      hash: "frag1",
    },
  } as WidgetExporterInput["metrics"][0];

  test("exports the full-dataset column total and overlapping percent of total", () => {
    const sections = exportColumnStatisticsTable(
      columnStatisticsExportInput({
        metrics: [overlappingPopulation],
      })
    );

    expect(sections[0].rows[0].sum).toBe(6250);
    expect(sections[0].rows[0].total).toBe(25000);
    expect(sections[0].rows[0].percentOfTotal).toBe(0.25);
  });

  test("exports the column total even when no fragment metrics are present", () => {
    const sections = exportColumnStatisticsTable(columnStatisticsExportInput());

    expect(sections[0].rows[0].sum).toBeNull();
    expect(sections[0].rows[0].total).toBe(25000);
    expect(sections[0].rows[0].percentOfTotal).toBeNull();
  });
});
