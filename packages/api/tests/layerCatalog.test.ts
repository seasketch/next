import express from "express";
import http, { Server } from "http";
import jwt from "jsonwebtoken";
import { AddressInfo } from "net";
import { randomUUID } from "crypto";
import { createApiKey, isApiKeyToken, revoke } from "../src/apiKeys";
import * as jwks from "../src/auth/jwks";
import layerApi from "../src/layerApi";
import { createCatalogAuthenticator } from "../src/layerCatalog/authenticate";
import { PgLayerCatalogStore } from "../src/layerCatalog/pgStore";
import { createPgPool } from "./pool";
import { layerIsOpenToAnyone, passesLayerAccess } from "../src/layerCatalog/access";
import {
  CatalogLayer,
  CatalogOutput,
  bytesUsed,
  catalogColumns,
  catalogCsv,
  catalogRecords,
  quotaUsed,
  sublayerId,
  whereHosted,
} from "../src/layerCatalog/columns";
import {
  METADATA_HTML_LIMIT,
  METADATA_PLAIN_TEXT_LIMIT,
  metadataHtml,
  metadataPlainText,
  parseMetadataFormat,
  renderMetadata,
} from "../src/layerCatalog/metadataDocument";
import { layersInOverlayOrder } from "../src/layerCatalog/order";
import { registerLayerCatalog } from "../src/layerCatalog/router";
import {
  AccessListRecord,
  LayerCatalogStore,
  LayerResourceRecord,
  RawTocItem,
} from "../src/layerCatalog/types";

const HEADERS = [
  "Layer name",
  "Folder",
  "Stable ID",
  "Attribution",
  "Access type",
  "Access groups",
  "Added at",
  "Added by",
  "Downloadable",
  "Spatial type",
  "Source type",
  "Where hosted",
  "Service host",
  "Service URL",
  "Sublayer",
  "Tile service URL",
  "Raster type",
  "Uploaded file type",
  "Normalized file",
  "Feature count",
  "Uploaded file",
  "Uploaded file URL",
  "Normalized file URL",
  "Quota Used",
  "Bytes Used",
  "Metadata",
  "Metadata HTML",
  "Metadata file URL",
  "Style URL",
  "Geostats URL",
  "Metadata URL",
];

function layer(overrides: Partial<CatalogLayer> = {}): CatalogLayer {
  return {
    title: "Kelp",
    folder: "Habitat / Nearshore",
    stableId: "kelpLayer",
    accessType: "public",
    accessGroupNames: [],
    sourceType: "seasketch-mvt",
    sublayerType: null,
    spatialType: null,
    sublayer: null,
    sourceUrl: "https://tiles.seasketch.org/kelp",
    sourceLayer: "kelp",
    createdAt: "2024-05-12T18:04:00.123Z",
    authorName: "Jane Doe",
    authorEmail: "jane@example.gov",
    geostats: {
      layers: [{ layer: "kelp", geometry: "MultiPolygon", count: 12480 }],
    },
    attribution: "DFO",
    enableDownload: true,
    metadata: {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "Kelp" }],
        },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Nearshore canopy surveyed in 2024." },
          ],
        },
      ],
    },
    uploadedSourceFilename: "kelp.shp",
    outputs: [
      {
        type: "ZippedShapefile",
        url: "https://uploads.example/kelp.zip",
        isOriginal: true,
        originalFilename: "kelp_2024.zip",
      },
      {
        type: "FlatGeobuf",
        url: "https://uploads.example/kelp.fgb",
        isOriginal: false,
        originalFilename: "kelp_2024.zip",
      },
      {
        type: "XMLMetadata",
        url: "https://uploads.example/kelp.xml",
        isOriginal: false,
        originalFilename: "kelp.xml",
      },
    ],
    quotaUsedBytes: 12345,
    styleUrl: "https://api.example/layers/demo/kelpLayer/style",
    geostatsUrl: "https://api.example/layers/demo/kelpLayer/geostats",
    metadataUrl: "https://api.example/layers/demo/kelpLayer/metadata",
    ...overrides,
  };
}

function record(overrides: Partial<CatalogLayer> = {}) {
  return catalogRecords([layer(overrides)])[0];
}

describe("layer catalog columns", () => {
  test("keeps the agreed header order", () => {
    expect(catalogColumns.map((column) => column.header)).toEqual(HEADERS);
  });

  test("describes a hosted vector layer", () => {
    const row = record();
    expect(row["Layer name"]).toBe("Kelp");
    expect(row["Folder"]).toBe("Habitat / Nearshore");
    expect(row["Stable ID"]).toBe("kelpLayer");
    expect(row["Where hosted"]).toBe("SeaSketch");
    expect(row["Service host"]).toBe("");
    expect(row["Service URL"]).toBe("");
    expect(row["Source type"]).toBe("Vector Tiles hosted on SeaSketch");
    expect(row["Added at"]).toBe("2024-05-12T18:04:00Z");
    expect(row["Added by"]).toBe("Jane Doe <jane@example.gov>");
    expect(row["Spatial type"]).toBe("Polygon");
    expect(row["Feature count"]).toBe("12480");
    expect(row["Raster type"]).toBe("");
    expect(row["Uploaded file type"]).toBe("Shapefile");
    expect(row["Uploaded file"]).toBe("kelp_2024.zip");
    expect(row["Uploaded file URL"]).toBe("https://uploads.example/kelp.zip");
    expect(row["Tile service URL"]).toBe("https://tiles.seasketch.org/kelp.json");
    expect(row["Normalized file"]).toBe("FlatGeobuf");
    expect(row["Normalized file URL"]).toBe("https://uploads.example/kelp.fgb");
    expect(row["Metadata"]).toBe("Kelp Nearshore canopy surveyed in 2024.");
    expect(row["Metadata HTML"]).toBe(
      "<h1>Kelp</h1>\n<p>Nearshore canopy surveyed in 2024.</p>"
    );
    expect(row["Metadata file URL"]).toBe("https://uploads.example/kelp.xml");
    expect(row["Quota Used"]).toBe("12.06 KB");
    expect(row["Bytes Used"]).toBe("12345");
    expect(row["Downloadable"]).toBe("Yes");
    expect(row["Attribution"]).toBe("DFO");
  });

  test("extracts sublayer id from data_layers.sublayer or ArcGIS service URL", () => {
    expect(
      sublayerId({
        sourceType: "arcgis-dynamic-mapserver",
        sublayer: "38",
        sourceUrl: "https://maps.gov.bc.ca/arcserver/rest/services/demo/MapServer",
      })
    ).toBe("38");
    expect(
      sublayerId({
        sourceType: "arcgis-dynamic-mapserver",
        sublayer: "0",
        sourceUrl: "https://maps.gov.bc.ca/arcserver/rest/services/demo/MapServer",
      })
    ).toBe("0");
    expect(
      sublayerId({
        sourceType: "arcgis-vector",
        sublayer: null,
        sourceUrl:
          "https://services8.arcgis.com/org/arcgis/rest/services/Crown_Tenures/FeatureServer/10",
      })
    ).toBe("10");
    expect(
      sublayerId({
        sourceType: "arcgis-vector",
        sublayer: null,
        sourceUrl:
          "https://services.arcgis.com/abc/FeatureServer/0?token=secret",
      })
    ).toBe("0");
    expect(
      sublayerId({
        sourceType: "arcgis-vector",
        sublayer: null,
        sourceUrl:
          "https://gis.example.gov/arcgis/rest/services/Habitat/MapServer/4/",
      })
    ).toBe("4");
    expect(
      sublayerId({
        sourceType: "arcgis-raster-tiles",
        sublayer: null,
        sourceUrl:
          "https://tiles.arcgis.com/tiles/org/arcgis/rest/services/Bathy/MapServer",
      })
    ).toBe("");
    expect(
      sublayerId({
        sourceType: "seasketch-mvt",
        sublayer: "3",
        sourceUrl: "https://tiles.seasketch.org/kelp",
      })
    ).toBe("");
  });

  test("reports humanized Quota Used and raw Bytes Used for hosted layers and 0 for services", () => {
    expect(
      quotaUsed({ sourceType: "seasketch-mvt", quotaUsedBytes: 1572864 })
    ).toBe("1.5 MB");
    expect(
      bytesUsed({ sourceType: "seasketch-mvt", quotaUsedBytes: 1572864 })
    ).toBe("1572864");
    expect(
      quotaUsed({ sourceType: "seasketch-raster", quotaUsedBytes: 0 })
    ).toBe("0 B");
    expect(
      bytesUsed({ sourceType: "seasketch-raster", quotaUsedBytes: 0 })
    ).toBe("0");
    expect(
      quotaUsed({ sourceType: "seasketch-vector", quotaUsedBytes: 512 })
    ).toBe("512 B");
    expect(
      bytesUsed({ sourceType: "seasketch-vector", quotaUsedBytes: 512 })
    ).toBe("512");
    expect(
      quotaUsed({ sourceType: "arcgis-vector", quotaUsedBytes: 999 })
    ).toBe("0 B");
    expect(
      bytesUsed({ sourceType: "arcgis-vector", quotaUsedBytes: 999 })
    ).toBe("0");
    expect(
      quotaUsed({
        sourceType: "arcgis-dynamic-mapserver",
        quotaUsedBytes: 999,
      })
    ).toBe("0 B");
    expect(
      bytesUsed({
        sourceType: "arcgis-dynamic-mapserver",
        quotaUsedBytes: 999,
      })
    ).toBe("0");
    expect(
      quotaUsed({ sourceType: "arcgis-raster-tiles", quotaUsedBytes: 999 })
    ).toBe("0 B");
    expect(
      bytesUsed({ sourceType: "arcgis-raster-tiles", quotaUsedBytes: 999 })
    ).toBe("0");
    expect(quotaUsed({ sourceType: "vector", quotaUsedBytes: 999 })).toBe("0 B");
    expect(bytesUsed({ sourceType: "vector", quotaUsedBytes: 999 })).toBe("0");
    expect(quotaUsed({ sourceType: null, quotaUsedBytes: 999 })).toBe("0 B");
    expect(bytesUsed({ sourceType: null, quotaUsedBytes: 999 })).toBe("0");
  });

  test("classifies ArcGIS Online, Enterprise, and other remote sources", () => {
    expect(
      whereHosted({
        sourceType: "arcgis-vector",
        sourceUrl: "https://services.arcgis.com/abc/FeatureServer/0",
      })
    ).toBe("ArcGIS Online");
    expect(
      whereHosted({
        sourceType: "arcgis-dynamic-mapserver",
        sourceUrl: "https://gis.example.gov/arcgis/rest/services/Habitat/MapServer",
      })
    ).toBe("ArcGIS Enterprise");
    expect(
      whereHosted({
        sourceType: "vector",
        sourceUrl: "https://tiles.example.gov/kelp.json",
      })
    ).toBe("Other");

    const enterprise = record({
      sourceType: "arcgis-dynamic-mapserver",
      sublayerType: "vector",
      sublayer: "3",
      sourceUrl: "https://gis.example.gov/arcgis/rest/services/Habitat/MapServer",
      geostats: null,
      outputs: [],
    });
    expect(enterprise["Service host"]).toBe("gis.example.gov");
    expect(enterprise["Service URL"]).toBe(
      "https://gis.example.gov/arcgis/rest/services/Habitat/MapServer/3"
    );
    expect(enterprise["Sublayer"]).toBe("3");
    expect(enterprise["Source type"]).toBe("ArcGIS Mapserver Sublayer (vector)");
    expect(enterprise["Uploaded file type"]).toBe("");
    expect(enterprise["Quota Used"]).toBe("0 B");
    expect(enterprise["Bytes Used"]).toBe("0");
    expect(enterprise["Spatial type"]).toBe("");
  });

  test("populates Spatial type from stored data_layers.spatial_type for ArcGIS layers", () => {
    expect(
      record({
        sourceType: "arcgis-vector",
        spatialType: "point",
        geostats: null,
      })["Spatial type"]
    ).toBe("Point");
    expect(
      record({
        sourceType: "arcgis-dynamic-mapserver",
        sublayerType: "vector",
        sublayer: "2",
        spatialType: "line",
        geostats: null,
      })["Spatial type"]
    ).toBe("Line");
    expect(
      record({
        sourceType: "arcgis-dynamic-mapserver",
        sublayerType: "vector",
        sublayer: "4",
        spatialType: "polygon",
        geostats: null,
      })["Spatial type"]
    ).toBe("Polygon");
    expect(
      record({
        sourceType: "arcgis-dynamic-mapserver",
        sublayerType: "raster",
        sublayer: "5",
        spatialType: null,
        geostats: null,
      })["Spatial type"]
    ).toBe("");
    expect(
      record({
        sourceType: "arcgis-dynamic-mapserver-raster-sublayer",
        spatialType: null,
        geostats: null,
      })["Spatial type"]
    ).toBe("");
    expect(
      record({
        sourceType: "arcgis-dynamic-mapserver",
        sublayerType: "raster",
        sublayer: "5",
        spatialType: "raster",
        geostats: null,
      })["Spatial type"]
    ).toBe("Raster");
    expect(
      record({
        sourceType: "arcgis-raster-tiles",
        spatialType: "raster",
        geostats: null,
      })["Spatial type"]
    ).toBe("Raster");
    // geostats takes precedence when present
    expect(
      record({
        sourceType: "seasketch-mvt",
        spatialType: "point",
        geostats: {
          layers: [{ layer: "kelp", geometry: "MultiPolygon", count: 10 }],
        },
      })["Spatial type"]
    ).toBe("Polygon");
  });

  test("lists group names only when access type is group", () => {
    expect(
      record({ accessType: "group", accessGroupNames: ["Advisors", "Science team"] })[
        "Access groups"
      ]
    ).toBe("Advisors, Science team");
    expect(
      record({ accessType: "public", accessGroupNames: ["Science team"] })["Access groups"]
    ).toBe("");
    expect(record({ accessType: "admins_only" })["Access type"]).toBe("admins_only");
  });

  test("describes a raster and a legacy geojson upload", () => {
    const raster = record({
      sourceType: "seasketch-raster",
      sourceUrl: "https://tiles.seasketch.org/bathy",
      geostats: {
        presentation: 2,
        bands: [{}, {}, {}, {}],
      },
      outputs: [
        {
          type: "GeoTIFF",
          url: "https://uploads.example/bathy.tif",
          isOriginal: true,
          originalFilename: "bathy.tif",
        },
        {
          type: "GeoTIFF",
          url: "https://uploads.example/bathy-normalized.tif",
          isOriginal: false,
          originalFilename: null,
        },
      ] as CatalogOutput[],
    });
    expect(raster["Spatial type"]).toBe("Raster");
    expect(raster["Feature count"]).toBe("");
    expect(raster["Raster type"]).toBe("4 bands, RGBA");
    expect(raster["Normalized file"]).toBe("GeoTIFF");
    expect(raster["Tile service URL"]).toBe("https://tiles.seasketch.org/bathy.json");

    const legacy = record({
      sourceType: "seasketch-vector",
      sourceUrl: "https://uploads.example/old.json",
      uploadedSourceFilename: "old.geojson",
      outputs: [],
      geostats: { layers: [{ geometry: "Point", count: 2 }] },
    });
    expect(legacy["Uploaded file type"]).toBe("GeoJSON");
    expect(legacy["Uploaded file URL"]).toBe("https://uploads.example/old.json");
    expect(legacy["Uploaded file"]).toBe("old.geojson");
    expect(legacy["Spatial type"]).toBe("Point");
    expect(legacy["Added by"]).toBe("Jane Doe <jane@example.gov>");
  });

  test("writes metadata text, or the service endpoint when metadata is dynamic", () => {
    const stored = record({
      sourceType: "arcgis-vector",
      sourceUrl: "https://services.arcgis.com/abc/FeatureServer/0",
      metadata: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "See " },
              {
                type: "text",
                text: "the survey",
                marks: [
                  { type: "strong" },
                  { type: "link", attrs: { href: "https://example.gov/kelp" } },
                ],
              },
              { type: "text", text: "." },
            ],
          },
        ],
      },
    });
    expect(stored["Metadata"]).toBe("See the survey (https://example.gov/kelp).");
    expect(stored["Metadata"]).not.toContain("<");
    expect(stored["Metadata"]).not.toContain("**");
    expect(stored["Metadata HTML"]).toBe(
      '<p>See <a href="https://example.gov/kelp"><strong>the survey</strong></a>.</p>'
    );

    const dynamic = record({
      metadata: null,
      sourceType: "arcgis-dynamic-mapserver",
      sublayer: "3",
      sourceUrl: "https://gis.example.gov/arcgis/rest/services/Habitat/MapServer",
    });
    expect(dynamic["Metadata"]).toBe(
      "https://gis.example.gov/arcgis/rest/services/Habitat/MapServer/3"
    );
    expect(dynamic["Metadata HTML"]).toBe("");

    const withToken = record({
      metadata: null,
      sourceType: "arcgis-vector",
      sourceUrl: "https://services.arcgis.com/abc/FeatureServer/0?token=abc",
    });
    expect(withToken["Metadata"]).toBe(
      "https://services.arcgis.com/abc/FeatureServer/0?token=abc"
    );

    const placeholder = record({
      metadata: { type: "doc", content: [{ type: "paragraph" }] },
    });
    expect(placeholder["Metadata"]).toBe("");
    expect(placeholder["Metadata HTML"]).toBe("");

    const hostedWithoutDoc = record({ metadata: null, sourceType: "seasketch-mvt" });
    expect(hostedWithoutDoc["Metadata"]).toBe("");
    expect(hostedWithoutDoc["Metadata HTML"]).toBe("");
  });

  test("quotes csv cells and neutralizes formulas", () => {
    const csv = catalogCsv([
      layer({ title: 'Kelp, "north"', attribution: "=1+1" }),
    ]);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain('"Kelp, ""north"""');
    expect(csv).toContain("'=1+1");
    expect(csv.startsWith("\uFEFFLayer name,Folder,")).toBe(true);
  });

  test("quotes metadata html without changing the markup", () => {
    const metadata = {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 2 },
          content: [{ type: "text", text: 'Kelp, "north" & south' }],
        },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "See " },
            {
              type: "text",
              text: "the survey",
              marks: [
                { type: "strong" },
                {
                  type: "link",
                  attrs: { href: "https://example.gov/kelp?q=a,b&view=map" },
                },
              ],
            },
            { type: "text", text: ".\nLine two" },
          ],
        },
      ],
    };
    const rowLayer = layer({
      title: 'Kelp, "north"',
      attribution: "=1+1",
      metadata,
    });
    const csv = catalogCsv([rowLayer]);
    const rows = parseCsv(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual(HEADERS);
    expect(rows[1]).toHaveLength(HEADERS.length);

    const htmlIndex = HEADERS.indexOf("Metadata HTML");
    const html = metadataHtml(metadata);
    expect(rows[1][htmlIndex]).toBe(html);
    expect(html.startsWith("<h2>")).toBe(true);
    expect(html).toContain("Kelp, &quot;north&quot; &amp; south");
    expect(html).toContain('href="https://example.gov/kelp?q=a,b&amp;view=map"');
    expect(html).toContain("<strong>the survey</strong>");
    expect(html).not.toMatch(/^[=+\-@']/);
    expect(rows[1][HEADERS.indexOf("Style URL")]).toBe(rowLayer.styleUrl);
    expect(rows[1][HEADERS.indexOf("Geostats URL")]).toBe(rowLayer.geostatsUrl);
    expect(rows[1][HEADERS.indexOf("Metadata URL")]).toBe(rowLayer.metadataUrl);
    expect(rows[1][HEADERS.indexOf("Attribution")]).toBe("'=1+1");
  });

  test("walks the overlay list depth-first", () => {
    const ordered = layersInOverlayOrder([
      { stableId: "b", parentStableId: null, title: "B", isFolder: true, sortIndex: 1 },
      { stableId: "a", parentStableId: null, title: "A", isFolder: true, sortIndex: 0 },
      { stableId: "a2", parentStableId: "a", title: "Second", isFolder: false, sortIndex: 1 },
      { stableId: "a1", parentStableId: "a", title: "First", isFolder: false, sortIndex: 0 },
      { stableId: "root", parentStableId: null, title: "Root", isFolder: false, sortIndex: 2 },
    ]);
    expect(ordered.map((item) => [item.title, item.folder])).toEqual([
      ["First", "A"],
      ["Second", "A"],
      ["Root", ""],
    ]);
  });
});

describe("layer access", () => {
  test("requires every list on the path", () => {
    expect(passesLayerAccess({ isProjectAdmin: false, lists: [] })).toBe(true);
    expect(
      passesLayerAccess({
        isProjectAdmin: false,
        lists: [{ type: "public", member: false }],
      })
    ).toBe(true);
    expect(
      passesLayerAccess({
        isProjectAdmin: false,
        lists: [{ type: "group", member: true }],
      })
    ).toBe(true);
    expect(
      passesLayerAccess({
        isProjectAdmin: false,
        lists: [
          { type: "group", member: true },
          { type: "group", member: false },
        ],
      })
    ).toBe(false);
    expect(
      passesLayerAccess({
        isProjectAdmin: false,
        lists: [{ type: "admins_only", member: false }],
      })
    ).toBe(false);
    expect(
      passesLayerAccess({
        isProjectAdmin: true,
        lists: [{ type: "admins_only", member: false }],
      })
    ).toBe(true);
  });

  test("opens a layer only when the project and the path are public", () => {
    expect(
      layerIsOpenToAnyone({ projectAccess: "public", lists: [{ type: "public" }] })
    ).toBe(true);
    expect(layerIsOpenToAnyone({ projectAccess: "public", lists: [] })).toBe(true);
    expect(
      layerIsOpenToAnyone({
        projectAccess: "public",
        lists: [{ type: "public" }, { type: "group" }],
      })
    ).toBe(false);
    expect(
      layerIsOpenToAnyone({ projectAccess: "invite_only", lists: [{ type: "public" }] })
    ).toBe(false);
    expect(
      layerIsOpenToAnyone({ projectAccess: "admins_only", lists: [{ type: "public" }] })
    ).toBe(false);
  });
});

describe("metadata documents", () => {
  const doc = {
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { level: 1 },
        content: [{ type: "text", text: "Kelp" }],
      },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "See " },
          {
            type: "text",
            text: "the survey",
            marks: [{ type: "link", attrs: { href: "https://example.gov/kelp" } }],
          },
          { type: "text", text: "." },
        ],
      },
    ],
  };

  test("selects a format", () => {
    expect(parseMetadataFormat(undefined)).toBe("json");
    expect(parseMetadataFormat("markdown")).toBe("md");
    expect(parseMetadataFormat("HTML")).toBe("html");
    expect(parseMetadataFormat("pdf")).toBeNull();
  });

  test("renders html, text, and markdown", () => {
    expect(renderMetadata(doc, "html")).toContain("<h1>Kelp</h1>");
    expect(renderMetadata(doc, "html")).toContain(
      '<a href="https://example.gov/kelp">the survey</a>'
    );
    expect(renderMetadata(doc, "txt")).toContain("Kelp");
    expect(renderMetadata(doc, "txt")).toContain("the survey (https://example.gov/kelp)");
    expect(renderMetadata(doc, "md")).toContain("# Kelp");
    expect(renderMetadata(doc, "md")).toContain("[the survey](https://example.gov/kelp)");
    expect(JSON.parse(renderMetadata(doc, "json"))).toEqual(doc);
  });

  test("flattens a document to truncated plain text", () => {
    expect(metadataPlainText(null)).toBe("");
    expect(metadataPlainText({ type: "doc", content: [] })).toBe("");
    expect(metadataPlainText({ type: "doc", content: [{ type: "paragraph" }] })).toBe("");
    expect(metadataPlainText(doc)).toBe("Kelp See the survey (https://example.gov/kelp).");

    const long = "🙂".repeat(METADATA_PLAIN_TEXT_LIMIT + 20);
    const excerpt = metadataPlainText({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: long }] }],
    });
    expect(Array.from(excerpt).length).toBe(METADATA_PLAIN_TEXT_LIMIT);
    expect(excerpt.endsWith("…")).toBe(true);
    expect(excerpt.startsWith("🙂")).toBe(true);
  });

  test("keeps formatted metadata up to the spreadsheet cell budget", () => {
    expect(METADATA_HTML_LIMIT).toBe(32000);
    const doc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "a".repeat(METADATA_HTML_LIMIT) }],
        },
      ],
    };
    const html = metadataHtml(doc);
    expect(html.startsWith("<p>")).toBe(true);
    expect(html.endsWith("…")).toBe(true);
    expect(Array.from(html).length).toBe(METADATA_HTML_LIMIT);
    expect(metadataHtml(doc, 1)).toBe("…");
    expect(metadataHtml(null)).toBe("");
  });
});

function fakeApiKeyJwt(projectId: number, tag: string): string {
  return jwt.sign(
    {
      id: randomUUID(),
      projectId,
      createdBy: 1,
      tag,
    },
    "test-secret",
    {
      issuer: "seasketch.org",
      keyid: randomUUID(),
      algorithm: "HS256",
    }
  );
}

describe("isApiKeyToken", () => {
  test("recognizes project API key JWT structure and rejects other tokens", () => {
    expect(isApiKeyToken(fakeApiKeyJwt(7, "demo"))).toBe(true);
    expect(isApiKeyToken("not-a-jwt")).toBe(false);
    expect(
      isApiKeyToken(
        jwt.sign({ id: randomUUID(), projectId: 7 }, "secret", {
          issuer: "https://seasketch.auth0.com/",
          keyid: randomUUID(),
        })
      )
    ).toBe(false);
    expect(
      isApiKeyToken(
        jwt.sign({ id: randomUUID(), projectId: 7 }, "secret", {
          issuer: "seasketch.org",
          keyid: "not-a-uuid",
        })
      )
    ).toBe(false);
    expect(
      isApiKeyToken(
        jwt.sign({ type: "map-access", projectSlug: "demo" }, "secret", {
          issuer: "seasketch.org",
          keyid: randomUUID(),
        })
      )
    ).toBe(false);
  });
});

describe("layer catalog routes", () => {
  let server: Server;
  let base: string;
  const demoApiKey = fakeApiKeyJwt(7, "demo");
  const closedApiKey = fakeApiKeyJwt(8, "closed");
  const revokedApiKey = fakeApiKeyJwt(7, "revoked");
  let userAuthCalls = 0;

  beforeAll((done) => {
    const store = new MemoryStore();
    const app = express();
    const router = express.Router();
    registerLayerCatalog(router, {
      store,
      authenticate: createCatalogAuthenticator({
        verifyApiKey: async (token) => {
          if (token === demoApiKey) {
            return { projectId: 7, createdBy: 1, label: "demo-key" };
          }
          if (token === closedApiKey) {
            return { projectId: 8, createdBy: 1, label: "closed-key" };
          }
          return false;
        },
        authenticateUser: async (req) => {
          userAuthCalls++;
          const header = req.header("authorization") || "";
          if (header === "Bearer admin") {
            return { kind: "user", id: 1, superuser: false, emailVerified: true };
          }
          if (header === "Bearer member") {
            return { kind: "user", id: 5, superuser: false, emailVerified: true };
          }
          if (header === "Bearer other") {
            return { kind: "user", id: 9, superuser: false, emailVerified: true };
          }
          return null;
        },
      }),
    });
    app.use("/layers", router);
    server = app.listen(0, () => {
      const address = server.address() as AddressInfo;
      base = `http://127.0.0.1:${address.port}`;
      done();
    });
  });

  afterAll((done) => {
    server.close(done);
  });

  test("requires a project admin or project API key for the spreadsheet", async () => {
    expect((await request(`${base}/layers/demo.csv`)).status).toBe(401);
    expect(
      (await request(`${base}/layers/demo.csv`, { authorization: "Bearer other" })).status
    ).toBe(403);
    expect((await request(`${base}/layers/missing.csv`)).status).toBe(404);

    const response = await request(`${base}/layers/demo.csv`, {
      authorization: "Bearer admin",
    });
    expect(response.status).toBe(200);
    expect(String(response.headers["content-type"])).toContain("text/csv");
    const csv = response.body;
    expect(csv).toContain("Layer name");
    expect(csv).toContain("Kelp");
    expect(csv).toContain("Habitat");
    expect(csv).toContain("ArcGIS Online");
    expect(csv).toContain("services.arcgis.com");
    expect(csv).toContain("/layers/demo/kelpLayer/style");
    expect(csv).toContain("Secret");

    const withKey = await request(
      `${base}/layers/demo.csv?api_key=${encodeURIComponent(demoApiKey)}`
    );
    expect(withKey.status).toBe(200);
    expect(withKey.headers["cache-control"]).toBe("private, no-store");
    expect(withKey.headers["referrer-policy"]).toBe("no-referrer");
    expect(withKey.body).toContain("Kelp");

    expect(
      (
        await request(
          `${base}/layers/demo.csv?api_key=${encodeURIComponent(closedApiKey)}`
        )
      ).status
    ).toBe(403);
    expect(
      (
        await request(
          `${base}/layers/demo.csv?api_key=${encodeURIComponent(revokedApiKey)}`
        )
      ).status
    ).toBe(401);
    expect((await request(`${base}/layers/demo.csv?api_key=`)).status).toBe(401);
    expect(
      (
        await request(
          `${base}/layers/demo.csv?api_key=${encodeURIComponent(demoApiKey)}&api_key=${encodeURIComponent(demoApiKey)}`
        )
      ).status
    ).toBe(401);
  });

  test("returns the same rows as json", async () => {
    const response = await request(`${base}/layers/demo.json`, {
      authorization: "Bearer admin",
    });
    const rows = JSON.parse(response.body);
    expect(rows).toHaveLength(2);
    expect(rows[0]["Stable ID"]).toBe("kelpLayer");
    expect(rows[0]["Access type"]).toBe("group");
    expect(rows[0]["Access groups"]).toBe("Science team");
    expect(Object.keys(rows[0])).toEqual(HEADERS);

    const viaApiKey = await request(
      `${base}/layers/demo.json?api_key=${encodeURIComponent(demoApiKey)}`
    );
    expect(viaApiKey.status).toBe(200);
    expect(JSON.parse(viaApiKey.body)).toEqual(rows);
  });

  test("serves style, geostats, and metadata with access checks", async () => {
    const anonPublic = await request(`${base}/layers/demo/portsLayer/style`);
    expect(anonPublic.status).toBe(200);
    expect(JSON.parse(anonPublic.body)).toEqual({ published: "ports" });

    expect((await request(`${base}/layers/demo/secretLayer/style`)).status).toBe(401);
    expect(
      (
        await request(`${base}/layers/demo/secretLayer/style`, {
          authorization: "Bearer other",
        })
      ).status
    ).toBe(403);

    const member = await request(`${base}/layers/demo/kelpLayer/style`, {
      authorization: "Bearer member",
    });
    expect(member.status).toBe(200);
    expect(JSON.parse(member.body)).toEqual({ published: "kelp" });

    const admin = await request(`${base}/layers/demo/kelpLayer/geostats`, {
      authorization: "Bearer admin",
    });
    expect(JSON.parse(admin.body)).toEqual({ draft: true });

    const metadata = await request(`${base}/layers/demo/portsLayer/metadata?format=txt`);
    expect(metadata.status).toBe(204);
    expect(metadata.body).toBe("");

    const stored = await request(`${base}/layers/demo/kelpLayer/metadata?format=json`, {
      authorization: "Bearer admin",
    });
    expect(stored.status).toBe(200);
    expect(JSON.parse(stored.body)).toEqual({ type: "doc", content: [] });

    const html = await request(`${base}/layers/demo/kelpLayer/metadata?format=html`, {
      authorization: "Bearer admin",
    });
    expect(html.status).toBe(200);
    expect(String(html.headers["content-disposition"])).toBe(
      'attachment; filename="kelpLayer.html"'
    );
    expect(String(html.headers["x-content-type-options"])).toBe("nosniff");
    expect(html.body).toContain("<article>");

    expect(
      (await request(`${base}/layers/demo/kelpLayer/metadata?format=pdf`, {
        authorization: "Bearer admin",
      })).status
    ).toBe(400);
    expect((await request(`${base}/layers/demo/nope/style`)).status).toBe(404);

    const closedAnon = await request(`${base}/layers/closed/openLayer/style`);
    expect(closedAnon.status).toBe(401);
    const closedUser = await request(`${base}/layers/closed/openLayer/style`, {
      authorization: "Bearer other",
    });
    expect(closedUser.status).toBe(200);
    expect(JSON.parse(closedUser.body)).toEqual({ published: "open" });
    const closedUnknownBearer = await request(
      `${base}/layers/closed/openLayer/geostats`,
      {
        authorization: "Bearer unrecognized-token",
      }
    );
    expect(closedUnknownBearer.status).toBe(401);
  });

  test("authenticates resource endpoints with project ?api_key= and Bearer API keys", async () => {
    const callsBefore = userAuthCalls;

    const secretStyle = await request(
      `${base}/layers/demo/secretLayer/style?api_key=${encodeURIComponent(demoApiKey)}`
    );
    expect(secretStyle.status).toBe(200);
    expect(JSON.parse(secretStyle.body)).toEqual({ draft: "secret" });
    expect(secretStyle.headers["cache-control"]).toBe("private, no-store");
    expect(secretStyle.headers["referrer-policy"]).toBe("no-referrer");

    const kelpGeostats = await request(
      `${base}/layers/demo/kelpLayer/geostats?api_key=${encodeURIComponent(demoApiKey)}`
    );
    expect(kelpGeostats.status).toBe(200);
    expect(JSON.parse(kelpGeostats.body)).toEqual({ draft: true });

    const kelpMetadataHtml = await request(
      `${base}/layers/demo/kelpLayer/metadata?format=html&api_key=${encodeURIComponent(demoApiKey)}`
    );
    expect(kelpMetadataHtml.status).toBe(200);
    expect(kelpMetadataHtml.body).toContain("<article>");

    const closedResource = await request(
      `${base}/layers/closed/openLayer/style?api_key=${encodeURIComponent(closedApiKey)}`
    );
    expect(closedResource.status).toBe(200);
    expect(JSON.parse(closedResource.body)).toEqual({ draft: "open" });

    // Bearer API key also works without invoking Auth0 user auth
    const bearerApiKeyRes = await request(`${base}/layers/demo/secretLayer/style`, {
      authorization: `Bearer ${demoApiKey}`,
    });
    expect(bearerApiKeyRes.status).toBe(200);
    expect(JSON.parse(bearerApiKeyRes.body)).toEqual({ draft: "secret" });
    expect(bearerApiKeyRes.headers["cache-control"]).toBe("private, no-store");
    expect(bearerApiKeyRes.headers["referrer-policy"]).toBeUndefined();

    // Revoked/invalid API key in Bearer or ?api_key= returns 401 (even on public layers)
    expect(
      (
        await request(`${base}/layers/demo/portsLayer/style`, {
          authorization: `Bearer ${revokedApiKey}`,
        })
      ).status
    ).toBe(401);
    expect(
      (
        await request(
          `${base}/layers/demo/portsLayer/style?api_key=${encodeURIComponent(revokedApiKey)}`
        )
      ).status
    ).toBe(401);

    // Explicit ?api_key= invalid does not fall back to a valid Bearer user token
    expect(
      (
        await request(`${base}/layers/demo/secretLayer/style?api_key=invalid`, {
          authorization: "Bearer admin",
        })
      ).status
    ).toBe(401);

    // Valid ?api_key= takes precedence over an unprivileged Bearer user token
    expect(
      (
        await request(
          `${base}/layers/demo/secretLayer/style?api_key=${encodeURIComponent(demoApiKey)}`,
          { authorization: "Bearer other" }
        )
      ).status
    ).toBe(200);

    // Wrong project API key returns 403 on both private and public projects/layers
    expect(
      (
        await request(
          `${base}/layers/closed/openLayer/style?api_key=${encodeURIComponent(demoApiKey)}`
        )
      ).status
    ).toBe(403);
    expect(
      (
        await request(
          `${base}/layers/demo/portsLayer/style?api_key=${encodeURIComponent(closedApiKey)}`
        )
      ).status
    ).toBe(403);
    expect(
      (
        await request(`${base}/layers/closed/openLayer/style`, {
          authorization: `Bearer ${demoApiKey}`,
        })
      ).status
    ).toBe(403);

    // None of the API key requests should have touched user auth middleware
    expect(userAuthCalls).toBe(callsBefore);
  });
});

describe("layer catalog sql", () => {
  const pool = createPgPool("test");

  afterAll(() => pool.end());

  test("loads a draft layer with its folder, group, and upload", async () => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      const slug = `cat${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const userId = (
        await client.query(
          `select get_or_create_user_by_sub($1, $2) as id`,
          [`test:${slug}`, `${slug}@example.com`]
        )
      ).rows[0].id;
      await client.query(
        `select set_config('session.user_id', $1, true),
                set_config('session.email_verified', 'true', true),
                set_config('session.canonical_email', $2, true)`,
        [String(userId), `${slug}@example.com`]
      );
      await client.query(
        `update user_profiles set fullname = 'Jane Doe' where user_id = $1`,
        [userId]
      );
      const projectId = (
        await client.query(`select id from create_project($1, $1)`, [slug])
      ).rows[0].id;
      const sourceId = (
        await client.query(
          `insert into data_sources (
             project_id, type, url, created_by, uploaded_source_filename, import_type, geostats
           ) values (
             $1, 'seasketch-mvt', 'https://tiles.example/kelp', $2, 'kelp.shp', 'upload',
             '{"layers":[{"geometry":"Polygon","count":12}]}'::jsonb
           ) returning id`,
          [projectId, userId]
        )
      ).rows[0].id;
      await client.query(
        `insert into data_upload_outputs (
           data_source_id, project_id, type, url, remote, is_original, size, filename, original_filename, epsg
         ) values
           ($1, $2, 'ZippedShapefile', 'https://uploads.example/kelp.zip', 'r2://kelp.zip', true, 10, 'kelp.zip', 'kelp_2024.zip', 3005),
           ($1, $2, 'FlatGeobuf', 'https://uploads.example/kelp.fgb', 'r2://kelp.fgb', false, 20, 'kelp.fgb', 'kelp_2024.zip', 4326)`,
        [sourceId, projectId]
      );
      const layerId = (
        await client.query(
          `insert into data_layers (project_id, data_source_id, mapbox_gl_styles)
           values ($1, $2, '{"layers":[]}'::jsonb) returning id`,
          [projectId, sourceId]
        )
      ).rows[0].id;
      const folderId = (
        await client.query(
          `insert into table_of_contents_items (project_id, title, is_folder, stable_id)
           values ($1, 'Habitat', true, 'habitat01') returning stable_id`,
          [projectId]
        )
      ).rows[0].stable_id;
      const itemId = (
        await client.query(
          `insert into table_of_contents_items (
             project_id, title, is_folder, stable_id, parent_stable_id, data_layer_id, metadata
           ) values (
             $1, 'Kelp', false, 'kelpLayer', $2, $3,
             '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Kelp beds surveyed in 2024."}]}]}'::jsonb
           )
           returning id`,
          [projectId, folderId, layerId]
        )
      ).rows[0].id;
      const aclId = (
        await client.query(
          `update access_control_lists set type = 'group'
           where table_of_contents_item_id = $1
           returning id`,
          [itemId]
        )
      ).rows[0].id;
      const groupId = (
        await client.query(
          `insert into project_groups (project_id, name) values ($1, 'Science team') returning id`,
          [projectId]
        )
      ).rows[0].id;
      await client.query(`select add_group_to_acl($1, $2)`, [aclId, groupId]);

      // Add an archived version of kelpLayer so Quota Used matches the overlay
      // list Quota view (current + archived outputs owned by this project).
      const archivedSourceId = (
        await client.query(
          `insert into data_sources (
             project_id, type, url, created_by, import_type
           ) values (
             $1, 'seasketch-mvt', 'https://tiles.example/kelp-v1', $2, 'upload'
           ) returning id`,
          [projectId, userId]
        )
      ).rows[0].id;
      await client.query(
        `insert into data_upload_outputs (
           data_source_id, project_id, type, url, remote, is_original, size, filename, original_filename, epsg
         ) values (
           $1, $2, 'PMTiles', 'https://tiles.example/kelp-v1.pmtiles', 'r2://kelp-v1.pmtiles', false, 50, 'kelp-v1.pmtiles', 'kelp_v1.zip', 4326
         )`,
        [archivedSourceId, projectId]
      );
      await client.query(
        `insert into archived_data_sources (data_source_id, data_layer_id, version, project_id)
         values ($1, $2, 1, $3)`,
        [archivedSourceId, layerId, projectId]
      );

      // Add a hosted layer referencing another project's data source (Data
      // Library pattern) -- must report 0 quota used for this project.
      const otherSlug = `lib${randomUUID().replace(/-/g, "").slice(0, 14)}`;
      const otherProjectId = (
        await client.query(`select id from create_project($1, $1)`, [otherSlug])
      ).rows[0].id;
      const sharedSourceId = (
        await client.query(
          `insert into data_sources (
             project_id, type, url, created_by, import_type
           ) values (
             $1, 'seasketch-mvt', 'https://tiles.example/shared', $2, 'upload'
           ) returning id`,
          [otherProjectId, userId]
        )
      ).rows[0].id;
      await client.query(
        `insert into data_upload_outputs (
           data_source_id, project_id, type, url, remote, is_original, size, filename, original_filename, epsg
         ) values (
           $1, $2, 'PMTiles', 'https://tiles.example/shared.pmtiles', 'r2://shared.pmtiles', false, 999, 'shared.pmtiles', 'shared.zip', 4326
         )`,
        [sharedSourceId, otherProjectId]
      );
      const sharedLayerId = (
        await client.query(
          `insert into data_layers (project_id, data_source_id, mapbox_gl_styles)
           values ($1, $2, '{"layers":[]}'::jsonb) returning id`,
          [projectId, sharedSourceId]
        )
      ).rows[0].id;
      await client.query(
        `insert into table_of_contents_items (
           project_id, title, is_folder, stable_id, data_layer_id
         ) values ($1, 'Shared Library Layer', false, 'sharedLayer', $2)`,
        [projectId, sharedLayerId]
      );

      // Add ArcGIS feature service, dynamic mapserver sublayer, and tiled raster
      const arcgisFeatureSourceId = (
        await client.query(
          `insert into data_sources (project_id, type, url, created_by)
           values ($1, 'arcgis-vector', 'https://services8.arcgis.com/org/arcgis/rest/services/Crown_Tenures/FeatureServer/10', $2)
           returning id`,
          [projectId, userId]
        )
      ).rows[0].id;
      const arcgisFeatureLayerId = (
        await client.query(
          `insert into data_layers (project_id, data_source_id)
           values ($1, $2) returning id`,
          [projectId, arcgisFeatureSourceId]
        )
      ).rows[0].id;
      await client.query(
        `insert into table_of_contents_items (
           project_id, title, is_folder, stable_id, data_layer_id
         ) values ($1, 'Crown Tenures', false, 'crownTenures', $2)`,
        [projectId, arcgisFeatureLayerId]
      );

      const arcgisDynamicSourceId = (
        await client.query(
          `insert into data_sources (project_id, type, url, created_by)
           values ($1, 'arcgis-dynamic-mapserver', 'https://maps.gov.bc.ca/arcserver/rest/services/demo/MapServer', $2)
           returning id`,
          [projectId, userId]
        )
      ).rows[0].id;
      const arcgisDynamicLayerId = (
        await client.query(
          `insert into data_layers (project_id, data_source_id, sublayer, sublayer_type)
           values ($1, $2, '38', 'vector') returning id`,
          [projectId, arcgisDynamicSourceId]
        )
      ).rows[0].id;
      await client.query(
        `insert into table_of_contents_items (
           project_id, title, is_folder, stable_id, data_layer_id
         ) values ($1, 'Census Subdivisions', false, 'censusSub', $2)`,
        [projectId, arcgisDynamicLayerId]
      );

      const arcgisRasterSourceId = (
        await client.query(
          `insert into data_sources (project_id, type, url, created_by)
           values ($1, 'arcgis-raster-tiles', 'https://tiles.arcgis.com/tiles/org/arcgis/rest/services/Bathy/MapServer', $2)
           returning id`,
          [projectId, userId]
        )
      ).rows[0].id;
      const arcgisRasterLayerId = (
        await client.query(
          `insert into data_layers (project_id, data_source_id)
           values ($1, $2) returning id`,
          [projectId, arcgisRasterSourceId]
        )
      ).rows[0].id;
      await client.query(
        `insert into table_of_contents_items (
           project_id, title, is_folder, stable_id, data_layer_id
         ) values ($1, 'Bathymetry', false, 'bathyTiles', $2)`,
        [projectId, arcgisRasterLayerId]
      );

      const store = new PgLayerCatalogStore(client);
      const items = await store.draftItems(projectId);
      const ordered = layersInOverlayOrder(items).filter((item) => !item.isFolder);
      const byId = new Map(
        ordered.map((item) => [
          item.stableId,
          catalogRecords([
            {
              ...item,
              styleUrl: "style",
              geostatsUrl: "geostats",
              metadataUrl: "metadata",
            },
          ])[0],
        ])
      );
      const row = byId.get("kelpLayer")!;
      expect(row["Layer name"]).toBe("Kelp");
      expect(row["Folder"]).toBe("Habitat");
      expect(row["Access type"]).toBe("group");
      expect(row["Access groups"]).toBe("Science team");
      expect(row["Where hosted"]).toBe("SeaSketch");
      expect(row["Uploaded file type"]).toBe("Shapefile");
      expect(row["Uploaded file"]).toBe("kelp_2024.zip");
      expect(row["Normalized file"]).toBe("FlatGeobuf");
      expect(row["Quota Used"]).toBe("80 B");
      expect(row["Bytes Used"]).toBe("80");
      expect(row["Metadata"]).toBe("Kelp beds surveyed in 2024.");
      expect(row["Metadata HTML"]).toBe("<p>Kelp beds surveyed in 2024.</p>");
      expect(row["Added by"]).toBe(`Jane Doe <${slug}@example.com>`);

      const sharedRow = byId.get("sharedLayer")!;
      expect(sharedRow["Quota Used"]).toBe("0 B");
      expect(sharedRow["Bytes Used"]).toBe("0");

      const featureRow = byId.get("crownTenures")!;
      expect(featureRow["Sublayer"]).toBe("10");
      expect(featureRow["Quota Used"]).toBe("0 B");
      expect(featureRow["Bytes Used"]).toBe("0");

      const dynamicRow = byId.get("censusSub")!;
      expect(dynamicRow["Sublayer"]).toBe("38");
      expect(dynamicRow["Quota Used"]).toBe("0 B");
      expect(dynamicRow["Bytes Used"]).toBe("0");

      const rasterRow = byId.get("bathyTiles")!;
      expect(rasterRow["Sublayer"]).toBe("");
      expect(rasterRow["Quota Used"]).toBe("0 B");
      expect(rasterRow["Bytes Used"]).toBe("0");

      const admin = await store.isProjectAdmin(projectId, userId);
      expect(admin).toBe(true);
      const project = await store.projectBySlug(slug);
      expect(project).toEqual({ id: projectId, accessControl: "admins_only" });
      const resource = await store.layerResource(projectId, "kelpLayer", true);
      expect(resource?.path).toContain("kelpLayer");
      const lists = await store.accessLists(projectId, true, resource!.path);
      expect(lists.some((list) => list.type === "group")).toBe(true);
      const memberIds = await store.memberAclIds(
        lists.map((list) => list.id),
        userId
      );
      expect(memberIds).toEqual([]);
    } finally {
      await client.query("rollback");
      client.release();
    }
  });

  test("authenticates layerApi REST endpoints with real project API keys via ?api_key=", async () => {
    const client = await pool.connect();
    let testServer: Server | null = null;
    try {
      await client.query("begin");
      const slugA = `catA${randomUUID().replace(/-/g, "").slice(0, 14)}`;
      const slugB = `catB${randomUUID().replace(/-/g, "").slice(0, 14)}`;
      const userId = (
        await client.query(
          `select get_or_create_user_by_sub($1, $2) as id`,
          [`test:${slugA}`, `${slugA}@example.com`]
        )
      ).rows[0].id;
      await client.query(
        `select set_config('session.user_id', $1, true),
                set_config('session.email_verified', 'true', true),
                set_config('session.canonical_email', $2, true)`,
        [String(userId), `${slugA}@example.com`]
      );
      const projectAId = (
        await client.query(`select id from create_project($1, $1)`, [slugA])
      ).rows[0].id;
      const projectBId = (
        await client.query(`select id from create_project($1, $1)`, [slugB])
      ).rows[0].id;
      const sourceId = (
        await client.query(
          `insert into data_sources (
             project_id, type, url, created_by, uploaded_source_filename, import_type, geostats
           ) values (
             $1, 'seasketch-mvt', 'https://tiles.example/kelp', $2, 'kelp.shp', 'upload',
             '{"layers":[{"geometry":"Polygon","count":42}]}'::jsonb
           ) returning id`,
          [projectAId, userId]
        )
      ).rows[0].id;
      const layerId = (
        await client.query(
          `insert into data_layers (project_id, data_source_id, mapbox_gl_styles)
           values ($1, $2, '[{"id":"kelp-fill","type":"fill"}]'::jsonb) returning id`,
          [projectAId, sourceId]
        )
      ).rows[0].id;
      const itemId = (
        await client.query(
          `insert into table_of_contents_items (
             project_id, title, is_folder, stable_id, data_layer_id, metadata
           ) values (
             $1, 'Kelp', false, 'kelpLayer', $2,
             '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Protected kelp metadata."}]}]}'::jsonb
           ) returning id`,
          [projectAId, layerId]
        )
      ).rows[0].id;
      await client.query(
        `update access_control_lists set type = 'admins_only'
         where table_of_contents_item_id = $1`,
        [itemId]
      );

      const keyA = await createApiKey("project-a-key", projectAId, userId, client);
      const keyB = await createApiKey("project-b-key", projectBId, userId, client);
      const keyAClaims = jwt.decode(keyA) as { id: string };

      const app = express();
      app.use("/layers", layerApi(client));
      const base = await new Promise<string>((resolve) => {
        testServer = app.listen(0, () => {
          const address = testServer!.address() as AddressInfo;
          resolve(`http://127.0.0.1:${address.port}`);
        });
      });

      // CSV export via ?api_key= returns links to REST endpoints
      const csvRes = await request(
        `${base}/layers/${slugA}.csv?api_key=${encodeURIComponent(keyA)}`
      );
      expect(csvRes.status).toBe(200);
      expect(csvRes.body).toContain(`/layers/${slugA}/kelpLayer/style`);
      expect(csvRes.body).toContain(`/layers/${slugA}/kelpLayer/geostats`);
      expect(csvRes.body).toContain(`/layers/${slugA}/kelpLayer/metadata`);

      // JSON inventory via ?api_key=
      const jsonRes = await request(
        `${base}/layers/${slugA}.json?api_key=${encodeURIComponent(keyA)}`
      );
      expect(jsonRes.status).toBe(200);
      const rows = JSON.parse(jsonRes.body);
      expect(rows).toHaveLength(1);

      // Follow the exact REST URLs emitted in the inventory with ?api_key=
      const styleRes = await request(
        `${rows[0]["Style URL"]}?api_key=${encodeURIComponent(keyA)}`
      );
      expect(styleRes.status).toBe(200);
      expect(JSON.parse(styleRes.body)).toEqual([{ id: "kelp-fill", type: "fill" }]);

      const geostatsRes = await request(
        `${rows[0]["Geostats URL"]}?api_key=${encodeURIComponent(keyA)}`
      );
      expect(geostatsRes.status).toBe(200);
      expect(JSON.parse(geostatsRes.body)).toEqual({
        layers: [{ geometry: "Polygon", count: 42 }],
      });

      const metadataRes = await request(
        `${rows[0]["Metadata URL"]}?format=txt&api_key=${encodeURIComponent(keyA)}`
      );
      expect(metadataRes.status).toBe(200);
      expect(metadataRes.body.trim()).toBe("Protected kelp metadata.");

      // Geoprocessing bundle route also accepts ?api_key=
      const bundleRes = await request(
        `${base}/layers/${slugA}/kelpLayer?api_key=${encodeURIComponent(keyA)}`
      );
      expect(bundleRes.status).toBe(200);
      expect(JSON.parse(bundleRes.body).title).toBe("Kelp");

      // Bearer header with real project API key also works on catalog/resource endpoints
      const bearerStyleRes = await request(rows[0]["Style URL"], {
        authorization: `Bearer ${keyA}`,
      });
      expect(bearerStyleRes.status).toBe(200);

      // last_used_at should be recorded in api_keys
      const keyRow = await client.query(
        `select last_used_at from api_keys where id = $1`,
        [keyAClaims.id]
      );
      expect(keyRow.rows[0].last_used_at).not.toBeNull();

      // Another project's API key is forbidden
      expect(
        (
          await request(
            `${rows[0]["Style URL"]}?api_key=${encodeURIComponent(keyB)}`
          )
        ).status
      ).toBe(403);
      expect(
        (
          await request(
            `${base}/layers/${slugA}.csv?api_key=${encodeURIComponent(keyB)}`
          )
        ).status
      ).toBe(403);
      expect(
        (
          await request(
            `${base}/layers/${slugA}/kelpLayer?api_key=${encodeURIComponent(keyB)}`
          )
        ).status
      ).toBe(401);

      // A jwks-signed token is rejected as ?api_key=
      await jwks.rotateKeys(client);
      const jwksToken = await jwks.sign(
        client,
        { id: keyAClaims.id, projectId: projectAId, createdBy: userId },
        undefined,
        "seasketch.org"
      );
      expect(
        (
          await request(
            `${rows[0]["Style URL"]}?api_key=${encodeURIComponent(jwksToken)}`
          )
        ).status
      ).toBe(401);

      // Revoking keyA immediately invalidates access
      await revoke(keyAClaims.id, client);
      expect(
        (
          await request(
            `${rows[0]["Style URL"]}?api_key=${encodeURIComponent(keyA)}`
          )
        ).status
      ).toBe(401);
      expect(
        (
          await request(
            `${base}/layers/${slugA}.csv?api_key=${encodeURIComponent(keyA)}`
          )
        ).status
      ).toBe(401);
      expect(
        (
          await request(
            `${base}/layers/${slugA}/kelpLayer?api_key=${encodeURIComponent(keyA)}`
          )
        ).status
      ).toBe(401);
    } finally {
      if (testServer) {
        await new Promise<void>((resolve) => testServer!.close(() => resolve()));
      }
      await client.query("rollback");
      client.release();
    }
  });
});

/** Minimal RFC 4180 reader for the catalog writer. Fields may contain quotes, commas, and line breaks. */
function parseCsv(csv: string): string[][] {
  const text = csv.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
      continue;
    }
    if (char === ",") {
      row.push(cell);
      cell = "";
      continue;
    }
    if (char === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      continue;
    }
    cell += char;
  }
  return rows.filter((parsed) => parsed.length > 1 || parsed[0] !== "");
}

function request(
  url: string,
  headers?: Record<string, string>
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        resolve({
          status: res.statusCode || 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        });
      });
    });
    req.on("error", reject);
  });
}

class MemoryStore implements LayerCatalogStore {
  async projectBySlug(slug: string) {
    if (slug === "demo") {
      return { id: 7, accessControl: "public" };
    }
    if (slug === "closed") {
      return { id: 8, accessControl: "admins_only" };
    }
    return null;
  }

  async draftItems(): Promise<RawTocItem[]> {
    return [
      item({
        stableId: "habitat",
        title: "Habitat",
        isFolder: true,
        sortIndex: 0,
      }),
      item({
        stableId: "kelpLayer",
        parentStableId: "habitat",
        title: "Kelp",
        sortIndex: 0,
        accessType: "group",
        accessGroupNames: ["Science team"],
        sourceType: "arcgis-vector",
        sourceUrl: "https://services.arcgis.com/abc/arcgis/rest/services/Kelp/FeatureServer/0",
        geostats: { layers: [{ geometry: "Polygon", count: 12 }] },
      }),
      item({
        stableId: "secretLayer",
        title: "Secret",
        sortIndex: 1,
        accessType: "admins_only",
      }),
    ];
  }

  async layerResource(projectId: number, stableId: string, isDraft: boolean) {
    const key = `${isDraft ? "draft" : "published"}:${stableId}`;
    return resources.get(key) || null;
  }

  async accessLists(projectId: number, isDraft: boolean, path: string) {
    return access.get(`${isDraft ? "draft" : "published"}:${path}`) || [];
  }

  async isProjectAdmin(_projectId: number, userId: number) {
    return userId === 1;
  }

  async memberAclIds(aclIds: number[], userId: number) {
    if (userId !== 5) {
      return [];
    }
    return aclIds.filter((id) => id === 11);
  }
}

function item(overrides: Partial<RawTocItem>): RawTocItem {
  return {
    stableId: "layer",
    parentStableId: null,
    title: "Layer",
    isFolder: false,
    sortIndex: 0,
    accessType: "public",
    accessGroupNames: [],
    sourceType: null,
    sublayerType: null,
    spatialType: null,
    sublayer: null,
    sourceUrl: null,
    sourceLayer: null,
    createdAt: null,
    authorName: null,
    authorEmail: null,
    geostats: null,
    attribution: null,
    enableDownload: false,
    metadata: null,
    uploadedSourceFilename: null,
    outputs: [],
    quotaUsedBytes: 0,
    ...overrides,
  };
}

const resources = new Map<string, LayerResourceRecord>([
  [
    "draft:kelpLayer",
    {
      stableId: "kelpLayer",
      path: "habitat.kelpLayer",
      metadata: { type: "doc", content: [] },
      sublayer: null,
      style: { draft: "kelp" },
      geostats: { draft: true },
      sourceType: "arcgis-vector",
      sourceUrl: "https://services.arcgis.com/abc/FeatureServer/0",
    },
  ],
  [
    "published:kelpLayer",
    {
      stableId: "kelpLayer",
      path: "habitat.kelpLayer",
      metadata: null,
      sublayer: null,
      style: { published: "kelp" },
      geostats: { published: true },
      sourceType: "arcgis-vector",
      sourceUrl: "https://services.arcgis.com/abc/FeatureServer/0",
    },
  ],
  [
    "published:portsLayer",
    {
      stableId: "portsLayer",
      path: "portsLayer",
      metadata: null,
      sublayer: null,
      style: { published: "ports" },
      geostats: null,
      sourceType: "arcgis-vector",
      sourceUrl: "https://services.arcgis.com/abc/FeatureServer/1",
    },
  ],
  [
    "draft:secretLayer",
    {
      stableId: "secretLayer",
      path: "secretLayer",
      metadata: null,
      sublayer: null,
      style: { draft: "secret" },
      geostats: null,
      sourceType: "seasketch-mvt",
      sourceUrl: "https://tiles.seasketch.org/secret",
    },
  ],
  [
    "published:secretLayer",
    {
      stableId: "secretLayer",
      path: "secretLayer",
      metadata: null,
      sublayer: null,
      style: { published: "secret" },
      geostats: null,
      sourceType: "seasketch-mvt",
      sourceUrl: "https://tiles.seasketch.org/secret",
    },
  ],
  [
    "draft:openLayer",
    {
      stableId: "openLayer",
      path: "openLayer",
      metadata: null,
      sublayer: null,
      style: { draft: "open" },
      geostats: null,
      sourceType: "arcgis-vector",
      sourceUrl: "https://services.arcgis.com/abc/FeatureServer/2",
    },
  ],
  [
    "published:openLayer",
    {
      stableId: "openLayer",
      path: "openLayer",
      metadata: null,
      sublayer: null,
      style: { published: "open" },
      geostats: null,
      sourceType: "arcgis-vector",
      sourceUrl: "https://services.arcgis.com/abc/FeatureServer/2",
    },
  ],
]);

const access = new Map<string, AccessListRecord[]>([
  ["draft:habitat.kelpLayer", [{ id: 11, type: "group" }]],
  ["published:habitat.kelpLayer", [{ id: 11, type: "group" }]],
  ["published:portsLayer", [{ id: 2, type: "public" }]],
  ["published:secretLayer", [{ id: 3, type: "admins_only" }]],
  ["published:openLayer", [{ id: 4, type: "public" }]],
]);
