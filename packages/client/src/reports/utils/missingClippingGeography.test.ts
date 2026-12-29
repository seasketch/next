import { SketchGeometryType } from "../../generated/graphql";
import { sketchClassIsMissingClippingGeography } from "./missingClippingGeography";

describe("sketchClassIsMissingClippingGeography", () => {
  test("returns false for null and undefined", () => {
    expect(sketchClassIsMissingClippingGeography(null)).toBe(false);
    expect(sketchClassIsMissingClippingGeography(undefined)).toBe(false);
  });

  test("flags a polygon class with clipping enabled and no geography", () => {
    expect(
      sketchClassIsMissingClippingGeography({
        geometryType: SketchGeometryType.Polygon,
        clippingGeographies: [],
        isGeographyClippingEnabled: true,
        previewNewReports: false,
        useGeographyClipping: false,
      })
    ).toBe(true);
  });

  test("flags preview reports when no clipping geography is assigned", () => {
    expect(
      sketchClassIsMissingClippingGeography({
        geometryType: SketchGeometryType.Polygon,
        clippingGeographies: [],
        isGeographyClippingEnabled: false,
        previewNewReports: true,
        useGeographyClipping: false,
      })
    ).toBe(true);
  });

  test("does not flag a polygon class that already has a clipping geography", () => {
    expect(
      sketchClassIsMissingClippingGeography({
        geometryType: SketchGeometryType.Polygon,
        clippingGeographies: [{ id: 1 }],
        isGeographyClippingEnabled: true,
        previewNewReports: false,
        useGeographyClipping: true,
      })
    ).toBe(false);
  });

  test("does not flag legacy geoprocessing classes", () => {
    expect(
      sketchClassIsMissingClippingGeography({
        geometryType: SketchGeometryType.Polygon,
        clippingGeographies: [],
        isGeographyClippingEnabled: false,
        previewNewReports: false,
        useGeographyClipping: false,
      })
    ).toBe(false);
  });

  test("flags a collection when no child polygon class has a clipping geography", () => {
    expect(
      sketchClassIsMissingClippingGeography({
        geometryType: SketchGeometryType.Collection,
        clippingGeographies: [],
        validChildren: [
          {
            id: 2,
            geometryType: SketchGeometryType.Polygon,
            isArchived: false,
            clippingGeographies: [],
          },
        ],
      })
    ).toBe(true);
  });

  test("does not flag a collection whose child polygon class has a clipping geography", () => {
    expect(
      sketchClassIsMissingClippingGeography({
        geometryType: SketchGeometryType.Collection,
        clippingGeographies: [],
        validChildren: [
          {
            id: 2,
            geometryType: SketchGeometryType.Polygon,
            isArchived: false,
            clippingGeographies: [{ id: 9 }],
          },
        ],
      })
    ).toBe(false);
  });
});
