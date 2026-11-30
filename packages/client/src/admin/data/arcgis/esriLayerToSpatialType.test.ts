import { SpatialType } from "../../../generated/graphql";
import { esriLayerToSpatialType } from "./arcgis";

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
      esriLayerToSpatialType({ geometryType: "esriGeometryUnknown" })
    ).toBeNull();
  });
});
