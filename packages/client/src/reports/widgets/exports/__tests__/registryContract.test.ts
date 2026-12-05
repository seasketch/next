import {
  SketchGeometryType,
  SpatialMetricState,
} from "../../../../generated/graphql";
import { collectCardExportSections } from "../exportCard";
import {
  getRegisteredWidgetTypes,
  getWidgetExporter,
  NON_EXPORTED_REPORT_WIDGET_TYPES,
} from "../registry";
import type { CardExportInput, WidgetExporterInput } from "../types";

const tStub = ((key: string) => key) as WidgetExporterInput["t"];

function baseExporterInput(
  overrides: Partial<WidgetExporterInput> = {}
): WidgetExporterInput {
  return {
    dependencies: [],
    metrics: [],
    sources: [],
    geographies: [{ id: 1, name: "EEZ", translatedProps: {}, stableIds: [] }],
    componentSettings: {},
    sketchClass: {
      id: 1,
      projectId: 1,
      geometryType: SketchGeometryType.Polygon,
      form: { formElements: [] } as unknown as WidgetExporterInput["sketchClass"]["form"],
      clippingGeographies: [{ id: 1 }],
      project: {} as WidgetExporterInput["sketchClass"]["project"],
      validChildren: [],
    },
    subject: {
      sketchId: 10,
      sketchName: "Single Sketch",
      isCollection: false,
      childSketches: [],
    },
    relatedFragments: [],
    primaryGeographyId: 1,
    t: tStub,
    ...overrides,
  };
}

function baseCardInput(
  body: CardExportInput["body"],
  overrides: Partial<CardExportInput> = {}
): CardExportInput {
  return {
    reportId: 1,
    cardId: 1,
    cardTitle: "Contract Test Card",
    body,
    metrics: [],
    sources: [],
    geographies: [{ id: 1, name: "EEZ", translatedProps: {}, stableIds: [] }],
    sketchClass: baseExporterInput().sketchClass,
    subject: baseExporterInput().subject,
    relatedFragments: [],
    primaryGeographyId: 1,
    t: tStub,
    ...overrides,
  };
}

describe("report widget exporter registry contracts", () => {
  const registeredTypes = getRegisteredWidgetTypes();

  test("registered exporters and NON_EXPORTED_REPORT_WIDGET_TYPES are strictly disjoint", () => {
    const nonExported = new Set<string>(NON_EXPORTED_REPORT_WIDGET_TYPES);
    for (const widgetType of registeredTypes) {
      expect(nonExported.has(widgetType)).toBe(false);
      expect(getWidgetExporter(widgetType)).toBeDefined();
    }
  });

  test("every registered exporter handles empty inputs and malformed card componentSettings without throwing", () => {
    for (const widgetType of registeredTypes) {
      const exporter = getWidgetExporter(widgetType)!;
      expect(() => exporter(baseExporterInput())).not.toThrow();
      expect(() =>
        exporter(
          baseExporterInput({
            subject: {
              sketchId: 10,
              sketchName: "Collection",
              isCollection: true,
              childSketches: [
                { id: 11, name: "Child A" },
                { id: 12, name: "Child B" },
              ],
            },
          })
        )
      ).not.toThrow();

      // Malformed non-object componentSettings in saved ProseMirror JSON must be normalized safely.
      for (const badSettings of [null, "not-an-object", 42, ["bad"]]) {
        expect(() =>
          collectCardExportSections(
            baseCardInput({
              type: "doc",
              content: [
                {
                  type: "blockMetric",
                  attrs: {
                    type: widgetType,
                    componentSettings: badSettings as unknown as Record<
                      string,
                      unknown
                    >,
                    metrics: [],
                  },
                },
              ],
            })
          )
        ).not.toThrow();
      }
    }
  });

  test('single-sketch exports never emit scope="sketch" (reserved for collection child rows)', () => {
    for (const widgetType of registeredTypes) {
      const exporter = getWidgetExporter(widgetType)!;
      const sections = exporter(baseExporterInput());
      for (const section of sections) {
        for (const row of section.rows) {
          if ("scope" in row) {
            expect(row.scope).not.toBe("sketch");
          }
        }
      }
    }
  });

  test("full-stats policy: GeographySizeTable exports full fields even when UI settings hide columns", () => {
    const exporter = getWidgetExporter("GeographySizeTable")!;
    const metrics = [
      {
        id: "m1",
        type: "total_area",
        state: SpatialMetricState.Complete,
        subject: {
          __typename: "MetricSubjectFragment",
          hash: "f1",
          geographies: [1],
          sketches: [10],
        },
        value: 25,
      },
      {
        id: "m2",
        type: "total_area",
        state: SpatialMetricState.Complete,
        subject: {
          __typename: "MetricSubjectGeography",
          id: 1,
        },
        value: 100,
      },
    ] as unknown as WidgetExporterInput["metrics"];

    const baseline = exporter(
      baseExporterInput({ metrics, componentSettings: {} })
    );
    const withUiHidden = exporter(
      baseExporterInput({
        metrics,
        componentSettings: {
          showArea: false,
          showPercent: false,
          hidePercent: true,
        },
      })
    );

    expect(withUiHidden.length).toBeGreaterThan(0);
    expect(withUiHidden[0].columns.map((c) => c.key)).toEqual(
      baseline[0].columns.map((c) => c.key)
    );
    expect(withUiHidden[0].rows[0]).toMatchObject({
      scope: "collection",
      areaSqKm: 25,
      geographyTotalAreaSqKm: 100,
      fractionOfGeography: 0.25,
    });
  });
});
