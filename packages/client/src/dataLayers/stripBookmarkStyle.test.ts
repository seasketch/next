import { describe, expect, it } from "@jest/globals";
import {
  BLANK_IMAGE_DATA_URI,
  BOOKMARK_CUSTOM_SOURCES_METADATA_KEY,
  dehydrateBookmarkStyle,
  extractReferencedPropertyNames,
  isBookmarkCustomSourceDef,
  isPlainRecord,
  isQueryParametersMap,
  parseBookmarkCustomSources,
  stripEphemeralLayers,
} from "./stripBookmarkStyle";

describe("stripEphemeralLayers", () => {
  it("keeps the basemap and the overlay, and drops sketch, measure, and draw layers", () => {
    const style = {
      layers: [
        { id: "basemap", source: "basemap" },
        { id: "overlay-a", source: "overlay-1" },
        { id: "sketch-class-4", source: "sketch-class-4" },
        { id: "gl-draw-line", source: "mapbox-gl-draw-cold" },
        { id: "__measure-points", source: "__measure-points" },
        { id: "__measure-lines", source: "__measure-lines" },
        { id: "__measure-cursor", source: "__measure-cursor" },
        { id: "filter-layer-1", source: "filter-src" },
        { id: "all-cells", source: "all-cells" },
        { id: "a-sketch", source: "sketch-9" },
      ],
      sources: {
        basemap: { type: "raster" },
        "overlay-1": { type: "vector" },
        "sketch-class-4": { type: "geojson" },
        "mapbox-gl-draw-cold": { type: "geojson" },
        "__measure-points": { type: "geojson" },
        "__measure-lines": { type: "geojson" },
        "__measure-cursor": { type: "geojson" },
        "filter-src": { type: "vector" },
        "all-cells": { type: "geojson" },
        "sketch-9": { type: "geojson" },
        "terrain-source": { type: "raster-dem" },
      },
      terrain: { source: "terrain-source" },
    };
    const next = stripEphemeralLayers(style, ["sketch-class-4"]);
    expect(next.layers?.map((layer) => layer.id)).toEqual([
      "basemap",
      "overlay-a",
    ]);
    expect(Object.keys(next.sources || {}).sort()).toEqual([
      "basemap",
      "overlay-1",
      "terrain-source",
    ]);
    expect(style.layers).toHaveLength(10);
  });

  it("retains sketch-* layers for forum bookmarks when keepSketches is true while dropping measure/draw", () => {
    const style = {
      layers: [
        { id: "basemap", source: "basemap" },
        { id: "gl-draw-polygon", source: "mapbox-gl-draw-hot" },
        { id: "__measure-points", source: "__measure-points" },
        { id: "sketch-12-fill", source: "sketch-12" },
      ],
      sources: {
        basemap: { type: "raster" },
        "mapbox-gl-draw-hot": { type: "geojson" },
        "__measure-points": { type: "geojson" },
        "sketch-12": { type: "geojson" },
      },
    };
    const next = stripEphemeralLayers(style, [], { keepSketches: true });
    expect(next.layers?.map((l) => l.id)).toEqual([
      "basemap",
      "sketch-12-fill",
    ]);
    expect(Object.keys(next.sources || {}).sort()).toEqual([
      "basemap",
      "sketch-12",
    ]);
  });
});

describe("extractReferencedPropertyNames", () => {
  it("extracts modern get/has, legacy filters, legacy stops functions, and layout tokens", () => {
    const fields = extractReferencedPropertyNames([
      {
        id: "wdpa-marine",
        source: "overlay-1",
        filter: ["==", ["get", "realm"], "Marine"],
        paint: {
          "fill-opacity": {
            property: "gis_m_area",
            stops: [
              [0, 0.2],
              [100, 0.8],
            ],
          },
        },
        layout: {
          "text-field": "{orig_name} ({iso3})",
        },
      },
      {
        id: "legacy-filter",
        source: "overlay-1",
        filter: ["all", ["==", "$type", "Polygon"], ["in", "iucn_cat", "Ia", "Ib"]],
      },
    ]);
    expect(fields).toEqual([
      "gis_m_area",
      "iso3",
      "iucn_cat",
      "orig_name",
      "realm",
    ]);
  });

  it("returns empty array when no data-driven properties are referenced", () => {
    expect(
      extractReferencedPropertyNames([
        {
          id: "solid",
          source: "overlay-1",
          paint: { "fill-color": "#00ff88", "fill-opacity": 0.5 },
        },
      ])
    ).toEqual([]);
  });

  it("falls back to * when a dynamic expression accesses properties", () => {
    expect(
      extractReferencedPropertyNames([
        {
          id: "dynamic",
          source: "overlay-1",
          paint: {
            "fill-color": ["get", ["concat", "col_", "1"]],
          },
        },
      ])
    ).toBe("*");
    expect(
      extractReferencedPropertyNames([
        {
          id: "props",
          source: "overlay-1",
          filter: ["has", "x", ["properties"]],
        },
      ])
    ).toBe("*");
  });
});

describe("dehydrateBookmarkStyle", () => {
  it("strips inline Esri FeatureCollection data, attaches metadata, and leaves input unmutated", () => {
    const original = {
      version: 8,
      layers: [
        { id: "basemap", source: "basemap" },
        {
          id: "wdpa-1",
          source: "overlay-1468345",
          filter: ["==", ["get", "realm"], "Marine"],
          paint: { "fill-color": "rgba(76, 179, 242, 1)" },
        },
      ],
      sources: {
        basemap: { type: "raster" },
        "overlay-1468345": {
          type: "geojson",
          attribution: "UNEP-WCMC and IUCN",
          data: {
            type: "FeatureCollection",
            features: [
              {
                type: "Feature",
                id: 1,
                properties: { realm: "Marine", name: "Big MPA" },
                geometry: {
                  type: "Polygon",
                  coordinates: [
                    [
                      [0, 0],
                      [1, 0],
                      [1, 1],
                      [0, 0],
                    ],
                  ],
                },
              },
            ],
          },
        },
        "overlay-99": {
          type: "image",
          url: "https://example.com/arcgis/rest/services/Ocean/MapServer/export?bbox=1,2,3,4",
          coordinates: [
            [-10, 10],
            [10, 10],
            [10, -10],
            [-10, -10],
          ],
        },
        "sketch-42": {
          type: "geojson",
          data: {
            type: "Feature",
            properties: { id: 42 },
            geometry: { type: "Point", coordinates: [5, 5] },
          },
        },
        "sketch-43": {
          type: "geojson",
          data: "https://api.seasketch.org/sketches/43.geojson.json?timestamp=abc",
        },
      },
    };

    const result = dehydrateBookmarkStyle(
      original,
      [
        {
          sourceId: "overlay-1468345",
          type: "arcgis-vector",
          url: "https://data-gis.unep-wcmc.org/server/rest/services/ProtectedSites/The_World_Database_of_Protected_Areas/FeatureServer/1",
          fetchStrategy: "tiled",
        },
        {
          sourceId: "overlay-99",
          type: "arcgis-dynamic-mapserver",
          url: "https://example.com/arcgis/rest/services/Ocean/MapServer",
          supportHighDpiDisplays: true,
          sublayers: [{ id: "0", opacity: 0.75 }],
        },
        {
          sourceId: "overlay-not-in-style",
          type: "arcgis-vector",
          url: "https://example.com/arcgis/rest/services/Unused/FeatureServer/0",
        fetchStrategy: "raw",
      },
    ],
    // eslint-disable-next-line i18next/no-literal-string
    (id) => `https://api.seasketch.org/sketches/${id}.geojson.json?timestamp=t1`
  );

    // Input style is untouched
    expect(
      ((original.sources["overlay-1468345"] as any).data.features as unknown[])
        .length
    ).toBe(1);

    // Output style has empty placeholder FeatureCollection
    expect(result.sources["overlay-1468345"]).toEqual({
      type: "geojson",
      attribution: "UNEP-WCMC and IUCN",
      data: {
        type: "FeatureCollection",
        features: [],
      },
    });

    // Dynamic MapServer image URL reset to blank data URI
    expect((result.sources["overlay-99"] as any).url).toBe(
      BLANK_IMAGE_DATA_URI
    );

    // Cached inline sketch GeoJSON replaced with canonical sketch URL, string URL preserved
    expect((result.sources["sketch-42"] as any).data).toBe(
      "https://api.seasketch.org/sketches/42.geojson.json?timestamp=t1"
    );
    expect((result.sources["sketch-43"] as any).data).toBe(
      "https://api.seasketch.org/sketches/43.geojson.json?timestamp=abc"
    );

    const parsed = parseBookmarkCustomSources(result.metadata);
    expect(parsed).toEqual([
      {
        sourceId: "overlay-1468345",
        type: "arcgis-vector",
        url: "https://data-gis.unep-wcmc.org/server/rest/services/ProtectedSites/The_World_Database_of_Protected_Areas/FeatureServer/1",
        fetchStrategy: "tiled",
        outFields: ["realm"],
      },
      {
        sourceId: "overlay-99",
        type: "arcgis-dynamic-mapserver",
        url: "https://example.com/arcgis/rest/services/Ocean/MapServer",
        supportHighDpiDisplays: true,
        sublayers: [{ id: "0", opacity: 0.75 }],
      },
    ]);
  });
});

describe("custom source metadata type guards", () => {
  it("handles null, undefined, primitives, arrays, and invalid records safely", () => {
    expect(isPlainRecord(null)).toBe(false);
    expect(isPlainRecord(undefined)).toBe(false);
    expect(isPlainRecord("str")).toBe(false);
    expect(isPlainRecord([1, 2])).toBe(false);
    expect(isPlainRecord({ a: 1 })).toBe(true);

    expect(isQueryParametersMap(null)).toBe(false);
    expect(isQueryParametersMap(undefined)).toBe(false);
    expect(isQueryParametersMap({ bad: true })).toBe(false);
    expect(isQueryParametersMap({ token: "abc", dpi: 96 })).toBe(true);

    expect(isBookmarkCustomSourceDef(null)).toBe(false);
    expect(isBookmarkCustomSourceDef(undefined)).toBe(false);
    expect(isBookmarkCustomSourceDef(42)).toBe(false);
    expect(isBookmarkCustomSourceDef([])).toBe(false);
    expect(
      isBookmarkCustomSourceDef({
        sourceId: "overlay-1",
        type: "arcgis-vector",
        url: "https://example.com/FeatureServer/0",
        fetchStrategy: "invalid-strategy",
      })
    ).toBe(false);

    expect(parseBookmarkCustomSources(null)).toEqual([]);
    expect(parseBookmarkCustomSources(undefined)).toEqual([]);
    expect(parseBookmarkCustomSources("nope")).toEqual([]);
    expect(
      parseBookmarkCustomSources({
        [BOOKMARK_CUSTOM_SOURCES_METADATA_KEY]: [
          null,
          undefined,
          { bad: true },
          {
            sourceId: "overlay-1",
            type: "arcgis-vector",
            url: "https://example.com/arcgis/rest/services/Test/FeatureServer/0",
            fetchStrategy: "auto",
            outFields: ["cat"],
          },
        ],
      })
    ).toEqual([
      {
        sourceId: "overlay-1",
        type: "arcgis-vector",
        url: "https://example.com/arcgis/rest/services/Test/FeatureServer/0",
        fetchStrategy: "auto",
        outFields: ["cat"],
      },
    ]);
  });
});
