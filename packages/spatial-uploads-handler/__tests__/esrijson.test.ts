import { esriJsonSrsDecision } from "../src/formats/esrijson";
import { vectorTypeFromOgrInfo } from "../src/formats/geoparquet";

const NAD27_UTM = `
INFO: Open of \`/tmp/uploads/Flat Fishing Zones v2.geojson'
      using driver \`ESRIJSON' successful.

Layer name: Flat Fishing Zones v2
Geometry: Polygon
Feature Count: 13
Extent: (307739.332200, 1775937.021700) - (420849.334800, 2029423.399500)
Layer SRS WKT:
PROJCRS["NAD27 / UTM zone 16N",
    BASEGEOGCRS["NAD27",
        DATUM["North American Datum 1927",
            ELLIPSOID["Clarke 1866",6378206.4,294.978698213898]]],
    ID["EPSG",26716]]
Data axis to CRS axis mapping: 1,2
`;

const WEB_MERCATOR = `
INFO: Open of \`/tmp/uploads/ports.json'
      using driver \`ESRIJSON' successful.
Geometry: Point
Extent: (-13627617.000000, 4548049.000000) - (-13627617.000000, 4548049.000000)
Layer SRS WKT:
PROJCRS["WGS 84 / Pseudo-Mercator",
    BASEGEOGCRS["WGS 84",
        ENSEMBLE["World Geodetic System 1984 ensemble",
            ELLIPSOID["WGS 84",6378137,298.257223563]]],
    ID["EPSG",3857]]
Data axis to CRS axis mapping: 1,2
`;

const WGS84 = `
INFO: Open of \`/tmp/uploads/sites.json'
      using driver \`ESRIJSON' successful.
Geometry: Point
Extent: (-122.400000, 37.800000) - (-122.400000, 37.800000)
Layer SRS WKT:
GEOGCRS["WGS 84",
    ENSEMBLE["World Geodetic System 1984 ensemble",
        ELLIPSOID["WGS 84",6378137,298.257223563]],
    ID["EPSG",4326]]
Data axis to CRS axis mapping: 2,1
`;

const NO_SRS_GEOGRAPHIC = `
INFO: Open of \`/tmp/uploads/sites.json'
      using driver \`ESRIJSON' successful.
Geometry: Point
Extent: (-122.400000, 37.800000) - (-122.400000, 37.800000)
Layer SRS WKT:
(unknown)
`;

const NO_SRS_PROJECTED = NAD27_UTM.replace(
  /Layer SRS WKT:[\s\S]*$/,
  "Layer SRS WKT:\n(unknown)\n",
);

describe("Esri JSON uploads", () => {
  test("recognizes the ESRIJSON driver even when the file is named .geojson", () => {
    expect(vectorTypeFromOgrInfo(NAD27_UTM)).toBe("EsriJSON");
    expect(vectorTypeFromOgrInfo(WEB_MERCATOR)).toBe("EsriJSON");
  });

  test("keeps a recognized CRS, including one whose datum is WGS 84", () => {
    expect(esriJsonSrsDecision(NAD27_UTM)).toEqual({ assumeWgs84: false });
    expect(esriJsonSrsDecision(WEB_MERCATOR)).toEqual({ assumeWgs84: false });
    expect(esriJsonSrsDecision(WGS84)).toEqual({ assumeWgs84: false });
  });

  test("assumes WGS 84 only when the CRS is missing and coordinates are geographic", () => {
    expect(esriJsonSrsDecision(NO_SRS_GEOGRAPHIC)).toEqual({
      assumeWgs84: true,
    });
  });

  test("rejects projected coordinates that have no spatial reference", () => {
    expect(esriJsonSrsDecision(NO_SRS_PROJECTED)).toEqual({
      error:
        "This Esri JSON file has no spatial reference, and its coordinates are not longitude and latitude. Include the layer's spatialReference, or export it as WGS 84 (EPSG:4326) GeoJSON, and upload it again.",
    });
  });
});
