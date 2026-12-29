import { SketchGeometryType } from "../../generated/graphql";
import {
  resolvePrimaryClippingGeographies,
  SketchClassPrimaryGeoFields,
} from "../hooks/usePrimaryGeography";

export type SketchClassClippingGeographyStatus = SketchClassPrimaryGeoFields & {
  isGeographyClippingEnabled?: boolean | null;
  previewNewReports?: boolean | null;
  useGeographyClipping?: boolean | null;
};

/**
 * True when analytical reports need a clipping geography and none is assigned.
 * `useGeographyClipping` is false until a geography is selected, so this also
 * checks `isGeographyClippingEnabled` and `previewNewReports`.
 */
export function sketchClassIsMissingClippingGeography(
  sketchClass: SketchClassClippingGeographyStatus | null | undefined
): boolean {
  if (!sketchClass) {
    return false;
  }

  const clippingCount =
    resolvePrimaryClippingGeographies(sketchClass).filter(Boolean).length;
  if (clippingCount > 0) {
    return false;
  }

  if (sketchClass.geometryType === SketchGeometryType.Collection) {
    return true;
  }

  if (sketchClass.geometryType !== SketchGeometryType.Polygon) {
    return false;
  }

  return Boolean(
    sketchClass.isGeographyClippingEnabled ||
      sketchClass.previewNewReports ||
      sketchClass.useGeographyClipping
  );
}
