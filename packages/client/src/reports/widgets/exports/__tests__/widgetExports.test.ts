/* eslint-disable import/first */
jest.mock(
  "jszip",
  () => ({
    __esModule: true,
    default: function MockJSZip(this: {
      file: (name: string, data: string) => void;
      generateAsync: (opts: { type: string }) => Promise<Blob>;
    }) {
      this.file = () => {};
      this.generateAsync = async () =>
        new Blob(["PK\u0003\u0004"], { type: "application/zip" });
    },
  }),
  { virtual: true }
);

import { hashMetricDependency, type MetricDependency } from "overlay-engine";
import {
  SpatialMetricState,
  SketchGeometryType,
} from "../../../../generated/graphql";
import { sectionToCsv } from "../csv";
import { packageSectionsAsCsvBlob } from "../package";
import { buildRawExportPayload } from "../raw";
import { buildInlineMetricsSection } from "../exporters/inlineMetrics.export";
import { exportRasterTimeSeries } from "../exporters/rasterTimeSeries.export";
import { exportVectorTimeSeries } from "../exporters/vectorTimeSeries.export";
import type { CardExportInput, WidgetExportSection } from "../types";

const urlMap = { layerA: "https://example.com/a.geojson" };

function tStub(key: string) {
  return key;
}

function minimalCardInput(
  overrides: Partial<CardExportInput> = {}
): CardExportInput {
  return {
    reportId: 9,
    cardId: 3,
    cardTitle: "Test / Card",
    body: null,
    metrics: [],
    sources: [
      {
        stableId: "layerA",
        sourceUrl: "https://example.com/a.geojson",
        tableOfContentsItem: { title: "Layer A" },
      } as CardExportInput["sources"][0],
    ],
    geographies: [{ id: 1, name: "G1", translatedProps: {}, stableIds: [] }],
    sketchClass: {
      id: 1,
      projectId: 1,
      geometryType: SketchGeometryType.Polygon,
      form: {} as CardExportInput["sketchClass"]["form"],
      clippingGeographies: [{ id: 1 }],
      project: {} as CardExportInput["sketchClass"]["project"],
      validChildren: [],
    },
    subject: {
      sketchId: 10,
      sketchName: "Sketch",
      isCollection: false,
      childSketches: [],
    },
    relatedFragments: [],
    t: tStub as CardExportInput["t"],
    ...overrides,
  };
}

describe("widget export helpers", () => {
  test("sectionToCsv uses PapaParse quoting for commas and newlines", () => {
    const section: WidgetExportSection = {
      id: "s1",
      title: "S",
      columns: [
        { key: "a", label: "a", type: "string" },
        { key: "b", label: "b", type: "string" },
      ],
      rows: [
        { a: 'hello, "world"', b: "line1\nline2" },
        { a: "", b: null as unknown as string },
      ],
    };
    const csv = sectionToCsv(section);
    expect(csv).toContain('"hello, ""world"""');
    expect(csv).toContain('"line1\nline2"');
  });

  test("packageSectionsAsCsvBlob returns single CSV when one section", async () => {
    const section: WidgetExportSection = {
      id: "only",
      title: "Only",
      columns: [{ key: "x", label: "x", type: "string" }],
      rows: [{ x: 1 }],
    };
    const { blob, isZip, filenameBase } = await packageSectionsAsCsvBlob([
      section,
    ]);
    expect(isZip).toBe(true);
    expect(filenameBase).toBe("export");
    expect(blob.type).toContain("zip");
  });

  test("packageSectionsAsCsvBlob zips when multiple sections", async () => {
    const a: WidgetExportSection = {
      id: "a",
      title: "A",
      columns: [{ key: "x", label: "x" }],
      rows: [{ x: 1 }],
    };
    const b: WidgetExportSection = {
      id: "b",
      title: "B",
      columns: [{ key: "y", label: "y" }],
      rows: [{ y: 2 }],
    };
    const { blob, isZip } = await packageSectionsAsCsvBlob([a, b]);
    expect(isZip).toBe(true);
    expect(blob.type).toContain("zip");
  });

  test("buildRawExportPayload strips __typename from metrics and context", () => {
    const input = minimalCardInput({
      metrics: [
        {
          __typename: "CompatibleSpatialMetric",
          id: 1,
          type: "total_area",
          state: SpatialMetricState.Complete,
          value: 99,
          dependencyHash: "h",
          sourceUrl: "https://example.com/a.geojson",
          subject: {
            __typename: "FragmentSubject",
            geographies: [1],
            sketches: [10],
            hash: "h1",
          },
        } as CardExportInput["metrics"][0],
      ],
    });
    const raw = buildRawExportPayload(input) as Record<string, unknown>;
    const fragMetrics = (raw.metrics as { fragments: unknown[] }).fragments;
    expect(JSON.stringify(fragMetrics)).not.toContain("__typename");
    expect(JSON.stringify(raw.context)).not.toContain("__typename");
    expect((fragMetrics[0] as { value: number }).value).toBe(99);
  });

  test("buildInlineMetricsSection aligns columns per inline node", () => {
    const dep: MetricDependency = {
      type: "total_area",
      subjectType: "fragments",
      stableId: "layerA",
      parameters: {},
    };
    const h = hashMetricDependency(dep, urlMap);
    const metric = {
      id: 1,
      type: "total_area",
      state: SpatialMetricState.Complete,
      value: 42,
      dependencyHash: h,
      sourceUrl: "https://example.com/a.geojson",
      subject: {
        __typename: "FragmentSubject",
        geographies: [1],
        sketches: [10],
        hash: "frag1",
      },
    } as CardExportInput["metrics"][0];

    const section = buildInlineMetricsSection({
      ...minimalCardInput({ metrics: [metric] }),
      inlineNodes: [
        {
          walkIndex: 0,
          dependencies: [dep],
          componentSettings: { presentation: "total_area" },
        },
        {
          walkIndex: 1,
          dependencies: [dep],
          componentSettings: { presentation: "total_area" },
        },
      ],
      sourceUrlMap: urlMap,
    });

    expect(section).not.toBeNull();
    expect(section!.rows).toHaveLength(1);
    const dataCols = section!.columns
      .map((c) => c.key)
      .filter((k) => !["scope", "sketchId", "sketchName"].includes(k));
    expect(dataCols).toHaveLength(2);
    expect(section!.rows[0][dataCols[0]]).toBe(42);
    expect(section!.rows[0][dataCols[1]]).toBe(42);
  });

  test("buildInlineMetricsSection adds sketch rows for collections", () => {
    const dep: MetricDependency = {
      type: "total_area",
      subjectType: "fragments",
      stableId: "layerA",
      parameters: {},
    };
    const h = hashMetricDependency(dep, urlMap);
    const mParent = {
      id: 1,
      type: "total_area",
      state: SpatialMetricState.Complete,
      value: 100,
      dependencyHash: h,
      sourceUrl: "https://example.com/a.geojson",
      subject: {
        __typename: "FragmentSubject",
        geographies: [1],
        sketches: [10],
        hash: "f1",
      },
    } as CardExportInput["metrics"][0];
    const mChild = {
      id: 2,
      type: "total_area",
      state: SpatialMetricState.Complete,
      value: 30,
      dependencyHash: h,
      sourceUrl: "https://example.com/a.geojson",
      subject: {
        __typename: "FragmentSubject",
        geographies: [1],
        sketches: [20],
        hash: "f2",
      },
    } as CardExportInput["metrics"][0];

    const section = buildInlineMetricsSection({
      ...minimalCardInput({
        metrics: [mParent, mChild],
        subject: {
          sketchId: 10,
          sketchName: "Collection",
          isCollection: true,
          childSketches: [{ id: 20, name: "Child" }],
        },
      }),
      inlineNodes: [
        {
          walkIndex: 0,
          dependencies: [dep],
          componentSettings: { presentation: "total_area" },
        },
      ],
      sourceUrlMap: urlMap,
    });

    expect(section!.rows).toHaveLength(2);
    expect(section!.rows[0].scope).toBe("collection");
    expect(section!.rows[1].scope).toBe("sketch");
    expect(section!.rows[1].sketchId).toBe(20);
    const dataCol = section!.columns
      .map((c) => c.key)
      .find((k) => !["scope", "sketchId", "sketchName"].includes(k));
    expect(dataCol).toBeTruthy();
    expect(section!.rows[0][dataCol!]).toBe(130);
    expect(section!.rows[1][dataCol!]).toBe(30);
  });

  test("buildInlineMetricsSection percent_area requires clipping geography context", () => {
    const dep: MetricDependency = {
      type: "total_area",
      subjectType: "fragments",
      stableId: "layerA",
      parameters: {},
    };
    const h = hashMetricDependency(dep, urlMap);

    const fragmentArea = {
      id: 1,
      type: "total_area",
      state: SpatialMetricState.Complete,
      value: 10,
      dependencyHash: h,
      sourceUrl: "https://example.com/a.geojson",
      subject: {
        __typename: "FragmentSubject",
        geographies: [2],
        sketches: [10],
        hash: "frag1",
      },
    } as CardExportInput["metrics"][0];

    const geographyArea = {
      id: 2,
      type: "total_area",
      state: SpatialMetricState.Complete,
      value: 100,
      dependencyHash: h,
      sourceUrl: "https://example.com/a.geojson",
      subject: {
        __typename: "GeographySubject",
        id: 2,
      },
    } as CardExportInput["metrics"][0];

    const section = buildInlineMetricsSection({
      ...minimalCardInput({
        metrics: [fragmentArea, geographyArea],
      }),
      // Simulate export context where clipping geography cannot be resolved.
      primaryGeographyId: undefined,
      sketchClass: {
        ...minimalCardInput().sketchClass,
        clippingGeographies: [],
      },
      inlineNodes: [
        {
          walkIndex: 0,
          dependencies: [dep],
          componentSettings: { presentation: "percent_area" },
        },
      ],
      sourceUrlMap: urlMap,
    });

    expect(section).not.toBeNull();
    const dataCol = section!.columns
      .map((c) => c.key)
      .find((k) => !["scope", "sketchId", "sketchName"].includes(k));
    expect(dataCol).toBeTruthy();
    expect(section!.rows[0][dataCol!]).toBeNull();
  });

  test("buildInlineMetricsSection percent_count dedupes buffered fragment counts against geography total", () => {
    const fragmentDep: MetricDependency = {
      type: "count",
      subjectType: "fragments",
      stableId: "layerA",
      parameters: { bufferDistanceKm: 1 },
    };
    const geographyDep: MetricDependency = {
      type: "count",
      subjectType: "geographies",
      stableId: "layerA",
      parameters: {},
    };
    const fragmentHash = hashMetricDependency(fragmentDep, urlMap);
    const geographyHash = hashMetricDependency(geographyDep, urlMap);

    // Two fragments whose buffers both matched feature id 3. The dedupe via
    // uniqueIdIndex should produce a combined count of 4, not 5.
    const fragmentCount1 = {
      id: 1,
      type: "count",
      state: SpatialMetricState.Complete,
      value: {
        "*": {
          count: 3,
          uniqueIdIndex: { ranges: [[1, 3]], individuals: [] },
        },
      },
      dependencyHash: fragmentHash,
      sourceUrl: "https://example.com/a.geojson",
      subject: {
        __typename: "FragmentSubject",
        geographies: [1],
        sketches: [10],
        hash: "frag1",
      },
    } as CardExportInput["metrics"][0];

    const fragmentCount2 = {
      id: 2,
      type: "count",
      state: SpatialMetricState.Complete,
      value: {
        "*": {
          count: 2,
          uniqueIdIndex: { ranges: [[3, 4]], individuals: [] },
        },
      },
      dependencyHash: fragmentHash,
      sourceUrl: "https://example.com/a.geojson",
      subject: {
        __typename: "FragmentSubject",
        geographies: [1],
        sketches: [10],
        hash: "frag2",
      },
    } as CardExportInput["metrics"][0];

    const geographyCount = {
      id: 3,
      type: "count",
      state: SpatialMetricState.Complete,
      value: {
        "*": {
          count: 20,
          uniqueIdIndex: { ranges: [[1, 20]], individuals: [] },
        },
      },
      dependencyHash: geographyHash,
      sourceUrl: "https://example.com/a.geojson",
      subject: {
        __typename: "GeographySubject",
        id: 1,
      },
    } as CardExportInput["metrics"][0];

    const section = buildInlineMetricsSection({
      ...minimalCardInput({
        metrics: [fragmentCount1, fragmentCount2, geographyCount],
      }),
      primaryGeographyId: 1,
      inlineNodes: [
        {
          walkIndex: 0,
          dependencies: [fragmentDep, geographyDep],
          componentSettings: { presentation: "percent_count" },
        },
      ],
      sourceUrlMap: urlMap,
    });

    expect(section).not.toBeNull();
    const dataCol = section!.columns
      .map((c) => c.key)
      .find((k) => !["scope", "sketchId", "sketchName"].includes(k));
    expect(dataCol).toBeTruthy();
    // 4 deduped features within buffer / 20 in geography
    expect(section!.rows[0][dataCol!]).toBeCloseTo(0.2);
    const meta = (
      section!.extras as {
        columnMeta: Array<{ bufferDistanceKm?: number }>;
      }
    ).columnMeta;
    expect(meta[0].bufferDistanceKm).toBe(1);
  });

  test("buildInlineMetricsSection geography_proportion_captured divides overlay area by geography total", () => {
    const fragmentDep: MetricDependency = {
      type: "overlay_area",
      subjectType: "fragments",
      stableId: "layerA",
      parameters: {},
    };
    const geographyDep: MetricDependency = {
      type: "overlay_area",
      subjectType: "geographies",
      stableId: "layerA",
      parameters: {},
    };
    const fragmentHash = hashMetricDependency(fragmentDep, urlMap);
    const geographyHash = hashMetricDependency(geographyDep, urlMap);

    const fragmentOverlay = {
      id: 1,
      type: "overlay_area",
      state: SpatialMetricState.Complete,
      value: { "*": 10 },
      dependencyHash: fragmentHash,
      sourceUrl: "https://example.com/a.geojson",
      subject: {
        __typename: "FragmentSubject",
        geographies: [1],
        sketches: [10],
        hash: "frag1",
      },
    } as CardExportInput["metrics"][0];

    const geographyOverlay = {
      id: 2,
      type: "overlay_area",
      state: SpatialMetricState.Complete,
      value: { "*": 50 },
      dependencyHash: geographyHash,
      sourceUrl: "https://example.com/a.geojson",
      subject: {
        __typename: "GeographySubject",
        id: 1,
      },
    } as CardExportInput["metrics"][0];

    const section = buildInlineMetricsSection({
      ...minimalCardInput({
        metrics: [fragmentOverlay, geographyOverlay],
      }),
      primaryGeographyId: 1,
      inlineNodes: [
        {
          walkIndex: 0,
          dependencies: [fragmentDep, geographyDep],
          componentSettings: { presentation: "geography_proportion_captured" },
        },
      ],
      sourceUrlMap: urlMap,
    });

    expect(section).not.toBeNull();
    const dataCol = section!.columns
      .map((c) => c.key)
      .find((k) => !["scope", "sketchId", "sketchName"].includes(k));
    expect(dataCol).toBeTruthy();
    expect(section!.rows[0][dataCol!]).toBeCloseTo(0.2);
  });

  test("buildInlineMetricsSection geography_proportion_captured is 0 when geography overlay area is 0", () => {
    const fragmentDep: MetricDependency = {
      type: "overlay_area",
      subjectType: "fragments",
      stableId: "layerA",
      parameters: {},
    };
    const geographyDep: MetricDependency = {
      type: "overlay_area",
      subjectType: "geographies",
      stableId: "layerA",
      parameters: {},
    };
    const fragmentHash = hashMetricDependency(fragmentDep, urlMap);
    const geographyHash = hashMetricDependency(geographyDep, urlMap);

    const section = buildInlineMetricsSection({
      ...minimalCardInput({
        metrics: [
          {
            id: 1,
            type: "overlay_area",
            state: SpatialMetricState.Complete,
            value: { "*": 10 },
            dependencyHash: fragmentHash,
            sourceUrl: "https://example.com/a.geojson",
            subject: {
              __typename: "FragmentSubject",
              geographies: [1],
              sketches: [10],
              hash: "frag1",
            },
          } as CardExportInput["metrics"][0],
          {
            id: 2,
            type: "overlay_area",
            state: SpatialMetricState.Complete,
            value: { "*": 0 },
            dependencyHash: geographyHash,
            sourceUrl: "https://example.com/a.geojson",
            subject: {
              __typename: "GeographySubject",
              id: 1,
            },
          } as CardExportInput["metrics"][0],
        ],
      }),
      primaryGeographyId: 1,
      inlineNodes: [
        {
          walkIndex: 0,
          dependencies: [fragmentDep, geographyDep],
          componentSettings: { presentation: "geography_proportion_captured" },
        },
      ],
      sourceUrlMap: urlMap,
    });

    expect(section).not.toBeNull();
    const dataCol = section!.columns
      .map((c) => c.key)
      .find((k) => !["scope", "sketchId", "sketchName"].includes(k));
    expect(dataCol).toBeTruthy();
    expect(section!.rows[0][dataCol!]).toBe(0);
  });

  test("buildInlineMetricsSection geography_proportion_captured is 0 when the sketch is outside the selected geography", () => {
    const fragmentDep: MetricDependency = {
      type: "overlay_area",
      subjectType: "fragments",
      stableId: "layerA",
      parameters: {},
    };
    const geographyDep: MetricDependency = {
      type: "overlay_area",
      subjectType: "geographies",
      stableId: "layerA",
      parameters: {},
    };
    const fragmentHash = hashMetricDependency(fragmentDep, urlMap);
    const geographyHash = hashMetricDependency(geographyDep, urlMap);

    const section = buildInlineMetricsSection({
      ...minimalCardInput({
        geographies: [
          { id: 1, name: "G1", translatedProps: {}, stableIds: [] },
          { id: 2, name: "G2", translatedProps: {}, stableIds: [] },
        ],
        metrics: [
          {
            id: 1,
            type: "overlay_area",
            state: SpatialMetricState.Complete,
            value: { "*": 10 },
            dependencyHash: fragmentHash,
            sourceUrl: "https://example.com/a.geojson",
            subject: {
              __typename: "FragmentSubject",
              geographies: [1],
              sketches: [10],
              hash: "frag1",
            },
          } as CardExportInput["metrics"][0],
          {
            id: 2,
            type: "overlay_area",
            state: SpatialMetricState.Complete,
            value: { "*": 50 },
            dependencyHash: geographyHash,
            sourceUrl: "https://example.com/a.geojson",
            subject: {
              __typename: "GeographySubject",
              id: 2,
            },
          } as CardExportInput["metrics"][0],
        ],
      }),
      primaryGeographyId: 1,
      inlineNodes: [
        {
          walkIndex: 0,
          dependencies: [fragmentDep, geographyDep],
          componentSettings: {
            presentation: "geography_proportion_captured",
            geographyId: 2,
          },
        },
      ],
      sourceUrlMap: urlMap,
    });

    expect(section).not.toBeNull();
    const dataCol = section!.columns
      .map((c) => c.key)
      .find((k) => !["scope", "sketchId", "sketchName"].includes(k));
    expect(dataCol).toBeTruthy();
    expect(section!.rows[0][dataCol!]).toBe(0);
  });

  test("buildInlineMetricsSection percent_count is 0 when the sketch is outside the selected geography", () => {
    const fragmentDep: MetricDependency = {
      type: "count",
      subjectType: "fragments",
      stableId: "layerA",
      parameters: {},
    };
    const geographyDep: MetricDependency = {
      type: "count",
      subjectType: "geographies",
      stableId: "layerA",
      parameters: {},
    };
    const fragmentHash = hashMetricDependency(fragmentDep, urlMap);
    const geographyHash = hashMetricDependency(geographyDep, urlMap);

    const section = buildInlineMetricsSection({
      ...minimalCardInput({
        geographies: [
          { id: 1, name: "G1", translatedProps: {}, stableIds: [] },
          { id: 2, name: "G2", translatedProps: {}, stableIds: [] },
        ],
        metrics: [
          {
            id: 1,
            type: "count",
            state: SpatialMetricState.Complete,
            value: {
              "*": {
                count: 10,
                uniqueIdIndex: { ranges: [], individuals: [1] },
              },
            },
            dependencyHash: fragmentHash,
            sourceUrl: "https://example.com/a.geojson",
            subject: {
              __typename: "FragmentSubject",
              geographies: [1],
              sketches: [10],
              hash: "frag1",
            },
          } as CardExportInput["metrics"][0],
          {
            id: 2,
            type: "count",
            state: SpatialMetricState.Complete,
            value: {
              "*": {
                count: 20,
                uniqueIdIndex: { ranges: [[1, 20]], individuals: [] },
              },
            },
            dependencyHash: geographyHash,
            sourceUrl: "https://example.com/a.geojson",
            subject: {
              __typename: "GeographySubject",
              id: 2,
            },
          } as CardExportInput["metrics"][0],
        ],
      }),
      primaryGeographyId: 1,
      inlineNodes: [
        {
          walkIndex: 0,
          dependencies: [fragmentDep, geographyDep],
          componentSettings: {
            presentation: "percent_count",
            geographyId: 2,
          },
        },
      ],
      sourceUrlMap: urlMap,
    });

    expect(section).not.toBeNull();
    const dataCol = section!.columns
      .map((c) => c.key)
      .find((k) => !["scope", "sketchId", "sketchName"].includes(k));
    expect(dataCol).toBeTruthy();
    expect(section!.rows[0][dataCol!]).toBe(0);
  });

  test("buildInlineMetricsSection raster_overlay_area exports total km²", () => {
    const dep: MetricDependency = {
      type: "raster_overlay_area",
      subjectType: "fragments",
      stableId: "layerA",
      parameters: {},
    };
    const h = hashMetricDependency(dep, urlMap);
    const metric = {
      id: 1,
      type: "raster_overlay_area",
      state: SpatialMetricState.Complete,
      value: { areas: { "*": 20.5 } },
      dependencyHash: h,
      sourceUrl: "https://example.com/a.geojson",
      subject: {
        __typename: "FragmentSubject",
        geographies: [1],
        sketches: [10],
        hash: "frag1",
      },
    } as CardExportInput["metrics"][0];

    const section = buildInlineMetricsSection({
      ...minimalCardInput({ metrics: [metric] }),
      inlineNodes: [
        {
          walkIndex: 0,
          dependencies: [dep],
          componentSettings: { presentation: "raster_overlay_area" },
        },
      ],
      sourceUrlMap: urlMap,
    });

    expect(section).not.toBeNull();
    const dataCol = section!.columns
      .map((c) => c.key)
      .find(
        (k) =>
          !["scope", "sketchId", "sketchName"].includes(k) && !k.includes("__")
      );
    expect(dataCol).toBeTruthy();
    expect(section!.rows[0][dataCol!]).toBe(20.5);
    expect(section!.columns.some((c) => c.key === `${dataCol}__minSqKm`)).toBe(
      true
    );
  });

  test("raster time-series export uses its selected geography", () => {
    const source = {
      stableId: "layerA",
      sourceUrl: urlMap.layerA,
      tableOfContentsItem: { title: "Layer A" },
      temporal: {
        version: 1,
        granularity: "layer",
        coverage: {
          kind: "interval",
          start: "2020",
          end: "2021",
          precision: "year",
        },
        nativeResolution: "year",
        defaultViewResolution: "year",
      },
    } as CardExportInput["sources"][0];
    const fragment = {
      id: 1,
      type: "raster_overlay_area",
      state: SpatialMetricState.Complete,
      value: { areas: { "*": 50 } },
      dependencyHash: "fragment",
      sourceUrl: urlMap.layerA,
      subject: {
        __typename: "FragmentSubject",
        geographies: [1, 2],
        sketches: [10],
        hash: "frag1",
      },
    } as CardExportInput["metrics"][0];
    const geography = (id: number, area: number) =>
      ({
        id: id + 1,
        type: "raster_overlay_area",
        state: SpatialMetricState.Complete,
        value: { areas: { "*": area } },
        // eslint-disable-next-line i18next/no-literal-string
        dependencyHash: `geography-${id}`,
        sourceUrl: urlMap.layerA,
        subject: {
          __typename: "GeographySubject",
          id,
        },
      } as CardExportInput["metrics"][0]);

    const sections = exportRasterTimeSeries({
      ...minimalCardInput({
        sources: [source],
        metrics: [fragment, geography(1, 100), geography(2, 200)],
        geographies: [
          { id: 1, name: "G1", translatedProps: {}, stableIds: [] },
          { id: 2, name: "G2", translatedProps: {}, stableIds: [] },
        ],
        primaryGeographyId: 1,
      }),
      dependencies: [],
      componentSettings: {
        mode: "area",
        geographyId: 2,
      },
    });

    expect(sections[0].rows[0].fractionOfGeography).toBe(0.25);
  });

  test("vector time-series export uses its selected geography", () => {
    const source = {
      stableId: "layerA",
      sourceUrl: urlMap.layerA,
      vectorGeometryType: "Polygon",
      tableOfContentsItem: { title: "Layer A" },
      temporal: {
        version: 1,
        granularity: "layer",
        coverage: {
          kind: "interval",
          start: "2020",
          end: "2021",
          precision: "year",
        },
        nativeResolution: "year",
        defaultViewResolution: "year",
      },
    } as CardExportInput["sources"][0];
    const fragment = {
      id: 1,
      type: "overlay_area",
      state: SpatialMetricState.Complete,
      value: { "*": 50 },
      dependencyHash: "fragment",
      sourceUrl: urlMap.layerA,
      subject: {
        __typename: "FragmentSubject",
        geographies: [1, 2],
        sketches: [10],
        hash: "frag1",
      },
    } as CardExportInput["metrics"][0];
    const geography = (id: number, area: number) =>
      ({
        id: id + 1,
        type: "overlay_area",
        state: SpatialMetricState.Complete,
        value: { "*": area },
        // eslint-disable-next-line i18next/no-literal-string
        dependencyHash: `geography-${id}`,
        sourceUrl: urlMap.layerA,
        subject: {
          __typename: "GeographySubject",
          id,
        },
      } as CardExportInput["metrics"][0]);

    const sections = exportVectorTimeSeries({
      ...minimalCardInput({
        sources: [source],
        metrics: [fragment, geography(1, 100), geography(2, 200)],
        geographies: [
          { id: 1, name: "G1", translatedProps: {}, stableIds: [] },
          { id: 2, name: "G2", translatedProps: {}, stableIds: [] },
        ],
        primaryGeographyId: 1,
      }),
      dependencies: [],
      componentSettings: {
        mode: "geometry",
        geographyId: 2,
      },
    });

    expect(sections[0].rows[0].measure).toBe(50);
    expect(sections[0].rows[0].fractionOfGeography).toBe(0.25);
  });

  test("buildInlineMetricsSection column_values total uses the full-dataset geostats sum", () => {
    const dep: MetricDependency = {
      type: "column_values",
      subjectType: "fragments",
      stableId: "layerA",
      parameters: { includedColumns: ["Population"] },
    };
    const h = hashMetricDependency(dep, urlMap);
    const metric = {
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
      dependencyHash: h,
      sourceUrl: "https://example.com/a.geojson",
      subject: {
        __typename: "FragmentSubject",
        geographies: [1],
        sketches: [10],
        hash: "frag1",
      },
    } as CardExportInput["metrics"][0];

    const section = buildInlineMetricsSection({
      ...minimalCardInput({
        metrics: [metric],
        sources: [
          {
            stableId: "layerA",
            sourceUrl: "https://example.com/a.geojson",
            tableOfContentsItem: { title: "Layer A" },
            geostats: {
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
            },
          } as CardExportInput["sources"][0],
        ],
      }),
      inlineNodes: [
        {
          walkIndex: 0,
          dependencies: [dep],
          componentSettings: {
            presentation: "column_values",
            stat: "total",
            column: "Population",
          },
        },
      ],
      sourceUrlMap: urlMap,
    });

    expect(section).not.toBeNull();
    const dataCols = section!.columns
      .map((c) => c.key)
      .filter((k) => !["scope", "sketchId", "sketchName"].includes(k));
    expect(section!.rows[0][dataCols[0]]).toBe(25000);
  });
});
