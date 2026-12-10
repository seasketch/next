import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "fs";
import * as path from "path";
import { dirSync } from "tmp";
import { geojson as fgbGeoJson } from "flatgeobuf";
import {
  buildOverlayFeatureIndexFromFeatures,
  parseOverlayGeometryFile,
} from "./overlayFeatureIndex";

describe("overlayFeatureIndex", () => {
  it("extracts centroids, labels, and deduplicates multi-feature join keys from GeoJSON", async () => {
    const tmp = dirSync({ unsafeCleanup: true });
    try {
      const geojsonPath = path.join(tmp.name, "sites.geojson");
      const fc = {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            properties: { SITE_ID: "NORTH_1", name: "Point Arena" },
            geometry: { type: "Point", coordinates: [-123.7, 38.9] },
          },
          {
            type: "Feature",
            properties: { SITE_ID: "SOUTH_1", site_name: "La Jolla" },
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [-117.3, 32.8],
                  [-117.1, 32.8],
                  [-117.1, 33.0],
                  [-117.3, 33.0],
                  [-117.3, 32.8],
                ],
              ],
            },
          },
          // Second feature sharing SOUTH_1 extends bounding box northward to 33.2
          {
            type: "Feature",
            properties: { SITE_ID: "SOUTH_1" },
            geometry: { type: "Point", coordinates: [-117.3, 33.2] },
          },
        ],
      };
      writeFileSync(geojsonPath, JSON.stringify(fc));

      // Case-insensitive join column matching (`site_id` matches `SITE_ID`)
      const idx = await parseOverlayGeometryFile(geojsonPath, "site_id");
      assert.equal(idx.distinctCount, 2);
      assert.equal(idx.sites.length, 2);

      const north = idx.byKey.get("NORTH_1")!;
      assert.equal(north.label, "Point Arena");
      assert.ok(Math.abs(north.lon - -123.7) < 1e-6);
      assert.ok(Math.abs(north.lat - 38.9) < 1e-6);

      const south = idx.byKey.get("SOUTH_1")!;
      assert.equal(south.label, "La Jolla");
      assert.ok(Math.abs(south.lon - -117.2) < 1e-6);
      assert.ok(Math.abs(south.lat - 33.0) < 1e-6);
    } finally {
      tmp.removeCallback();
    }
  });

  it("parses FlatGeobuf (.fgb) files identically to GeoJSON", async () => {
    const tmp = dirSync({ unsafeCleanup: true });
    try {
      const fgbPath = path.join(tmp.name, "sites.fgb");
      const fc = {
        type: "FeatureCollection" as const,
        features: [
          {
            type: "Feature" as const,
            properties: { site: "SITE_A", name: "Alpha" },
            geometry: {
              type: "Point" as const,
              coordinates: [-121.9, 36.6],
            },
          },
          {
            type: "Feature" as const,
            properties: { site: "SITE_B", name: "Beta" },
            geometry: {
              type: "Point" as const,
              coordinates: [-119.8, 34.4],
            },
          },
        ],
      };
      const bytes = fgbGeoJson.serialize(fc);
      writeFileSync(fgbPath, bytes);

      const idx = await parseOverlayGeometryFile(fgbPath, "site");
      assert.equal(idx.distinctCount, 2);
      assert.equal(idx.byKey.get("SITE_A")?.label, "Alpha");
      assert.ok(Math.abs((idx.byKey.get("SITE_B")?.lat ?? 0) - 34.4) < 1e-5);
    } finally {
      tmp.removeCallback();
    }
  });

  it("handles null geometries without crashing", () => {
    const idx = buildOverlayFeatureIndexFromFeatures(
      [
        { properties: { site: "NO_GEOM" }, geometry: null },
        { properties: { site: "   " }, geometry: { type: "Point", coordinates: [0, 0] } },
      ],
      "site",
    );
    assert.equal(idx.distinctCount, 1);
    assert.equal(idx.sites.length, 0);
    assert.ok(idx.byKey.has("NO_GEOM"));
  });
});
