import {
  extentLooksGeographic,
  ogrInfoExtent,
  ogrInfoSrsUnknown,
  type GeoParquetSrsDecision,
} from "./geoparquet";

/**
 * Decide how to reproject an Esri JSON upload.
 *
 * GDAL's ESRIJSON driver reads `spatialReference` (`latestWkid`, then `wkid`,
 * then `wkt`) and keeps Esri axis order: x is easting or longitude, y is
 * northing or latitude. A recognized CRS, including NAD27 UTM and the old
 * Esri Web Mercator codes 102100 and 102113, is reprojected with `-t_srs
 * EPSG:4326` and must not be overridden. Projected CRS WKT still names the
 * "World Geodetic System 1984" datum, so that string is not evidence the
 * coordinates are already longitude and latitude.
 *
 * With no spatial reference, ogr2ogr `-t_srs EPSG:4326 -skipfailures` exits
 * successfully and writes an empty layer. Geographic coordinates are tagged
 * as WGS 84. Projected coordinates without a CRS are rejected.
 */
export function esriJsonSrsDecision(ogrInfo: string): GeoParquetSrsDecision {
  if (!ogrInfoSrsUnknown(ogrInfo)) {
    return { assumeWgs84: false };
  }
  const extent = ogrInfoExtent(ogrInfo);
  if (extent && extentLooksGeographic(extent)) {
    return { assumeWgs84: true };
  }
  return {
    error:
      "This Esri JSON file has no spatial reference, and its coordinates are not longitude and latitude. Include the layer's spatialReference, or export it as WGS 84 (EPSG:4326) GeoJSON, and upload it again.",
  };
}
