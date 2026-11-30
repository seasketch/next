import { SpatialType, SublayerType } from "../../../generated/graphql";
import {
  esriLayerToSpatialType,
  resolveArcgisSublayerImportMetadata,
} from "./arcgis";

describe("esriLayerToSpatialType", () => {
  it("maps ESRI vector geometry types to SpatialType", () => {
    expect(
      esriLayerToSpatialType({
        type: "Feature Layer",
        geometryType: "esriGeometryPoint",
      })
    ).toBe(SpatialType.Point);
    expect(
      esriLayerToSpatialType({
        type: "Feature Layer",
        geometryType: "esriGeometryMultipoint",
      })
    ).toBe(SpatialType.Point);
    expect(
      esriLayerToSpatialType({
        type: "Feature Layer",
        geometryType: "esriGeometryLine",
      })
    ).toBe(SpatialType.Line);
    expect(
      esriLayerToSpatialType({
        type: "Feature Layer",
        geometryType: "esriGeometryPolyline",
      })
    ).toBe(SpatialType.Line);
    expect(
      esriLayerToSpatialType({
        type: "Feature Layer",
        geometryType: "esriGeometryPolygon",
      })
    ).toBe(SpatialType.Polygon);
    expect(
      esriLayerToSpatialType({
        type: "Feature Layer",
        geometryType: "esriGeometryEnvelope",
      })
    ).toBe(SpatialType.Polygon);
  });

  it("maps raster layer types to SpatialType.Raster", () => {
    expect(esriLayerToSpatialType({ type: "Raster Layer" })).toBe(
      SpatialType.Raster
    );
    expect(esriLayerToSpatialType({ type: "Mosaic Layer" })).toBe(
      SpatialType.Raster
    );
  });

  it("returns null for missing or unrecognized inputs", () => {
    expect(esriLayerToSpatialType(null)).toBeNull();
    expect(esriLayerToSpatialType(undefined)).toBeNull();
    expect(esriLayerToSpatialType({ type: "Group Layer" })).toBeNull();
    expect(
      esriLayerToSpatialType({ type: "Annotation SubLayer", geometryType: null })
    ).toBeNull();
    expect(
      esriLayerToSpatialType({ geometryType: "esriGeometryUnknown" })
    ).toBeNull();
  });
});

describe("resolveArcgisSublayerImportMetadata with Esri SampleServer6 metadata", () => {
  it("determines point, line, and polygon sublayers for USA/MapServer even when service metadata omits geometryType", () => {
    // Older ArcGIS servers omit geometryType and sometimes type on MapServer?f=json layers[],
    // so detailed metadata from MapServer/layers?f=json is authoritative.
    const serviceLayers = [
      { id: 0, name: "Cities" },
      { id: 1, name: "Highways" },
      { id: 2, name: "States" },
      { id: 3, name: "Counties" },
    ];
    const detailedLayers = [
      { id: 0, type: "Feature Layer", geometryType: "esriGeometryPoint" },
      { id: 1, type: "Feature Layer", geometryType: "esriGeometryPolyline" },
      { id: 2, type: "Feature Layer", geometryType: "esriGeometryPolygon" },
      { id: 3, type: "Feature Layer", geometryType: "esriGeometryPolygon" },
    ];

    expect(
      serviceLayers.map((l) =>
        resolveArcgisSublayerImportMetadata(l, detailedLayers)
      )
    ).toEqual([
      { spatialType: SpatialType.Point, sublayerType: SublayerType.Vector },
      { spatialType: SpatialType.Line, sublayerType: SublayerType.Vector },
      { spatialType: SpatialType.Polygon, sublayerType: SublayerType.Vector },
      { spatialType: SpatialType.Polygon, sublayerType: SublayerType.Vector },
    ]);
  });

  it("distinguishes raster and vector sublayers in a single dynamic MapServer (Elevation/GlacierBay/MapServer)", () => {
    const serviceLayers = [
      { id: 0, type: "Raster Layer" },
      { id: 1, type: "Raster Layer" },
      { id: 2, type: "Raster Layer" },
      { id: 3, type: "Feature Layer" },
    ];
    const detailedLayers = [
      { id: 0, type: "Raster Layer", geometryType: null },
      { id: 1, type: "Raster Layer", geometryType: null },
      { id: 2, type: "Raster Layer", geometryType: null },
      { id: 3, type: "Feature Layer", geometryType: "esriGeometryPolyline" },
    ];

    expect(
      serviceLayers.map((l) =>
        resolveArcgisSublayerImportMetadata(l, detailedLayers)
      )
    ).toEqual([
      { spatialType: SpatialType.Raster, sublayerType: SublayerType.Raster },
      { spatialType: SpatialType.Raster, sublayerType: SublayerType.Raster },
      { spatialType: SpatialType.Raster, sublayerType: SublayerType.Raster },
      { spatialType: SpatialType.Line, sublayerType: SublayerType.Vector },
    ]);
  });

  it("resolves nested sublayers under Group Layers (Military/MapServer) and leaves Annotation SubLayers null (RiversAnnotation/MapServer)", () => {
    const militaryDetailed = [
      { id: 0, type: "Group Layer", geometryType: null },
      { id: 1, type: "Group Layer", geometryType: null },
      { id: 2, type: "Feature Layer", geometryType: "esriGeometryPoint" },
      { id: 4, type: "Feature Layer", geometryType: "esriGeometryPolyline" },
      { id: 5, type: "Feature Layer", geometryType: "esriGeometryPolygon" },
    ];
    expect(
      resolveArcgisSublayerImportMetadata({ id: 2 }, militaryDetailed)
    ).toEqual({
      spatialType: SpatialType.Point,
      sublayerType: SublayerType.Vector,
    });
    expect(
      resolveArcgisSublayerImportMetadata({ id: 4 }, militaryDetailed)
    ).toEqual({
      spatialType: SpatialType.Line,
      sublayerType: SublayerType.Vector,
    });
    expect(
      resolveArcgisSublayerImportMetadata({ id: 5 }, militaryDetailed)
    ).toEqual({
      spatialType: SpatialType.Polygon,
      sublayerType: SublayerType.Vector,
    });

    const riversAnnotationDetailed = [
      { id: 0, type: "Annotation Layer", geometryType: "esriGeometryPolygon" },
      { id: 1, type: "Annotation SubLayer", geometryType: null },
      { id: 2, type: "Annotation SubLayer", geometryType: null },
    ];
    expect(
      resolveArcgisSublayerImportMetadata(
        { id: 1, type: "Annotation SubLayer" },
        riversAnnotationDetailed
      )
    ).toEqual({
      spatialType: null,
      sublayerType: null,
    });
  });

  it("resolves Wildfire/FeatureServer layers from FeatureServer/layers?f=json", () => {
    const featureServerDetailed = [
      { id: 0, type: "Feature Layer", geometryType: "esriGeometryPoint" },
      { id: 1, type: "Feature Layer", geometryType: "esriGeometryPolyline" },
      { id: 2, type: "Feature Layer", geometryType: "esriGeometryPolygon" },
    ];
    expect(
      [0, 1, 2].map((id) =>
        resolveArcgisSublayerImportMetadata({ id }, featureServerDetailed)
      )
    ).toEqual([
      { spatialType: SpatialType.Point, sublayerType: SublayerType.Vector },
      { spatialType: SpatialType.Line, sublayerType: SublayerType.Vector },
      { spatialType: SpatialType.Polygon, sublayerType: SublayerType.Vector },
    ]);
  });
});
