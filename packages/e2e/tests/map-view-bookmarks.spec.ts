import fs from "fs";
import os from "os";
import path from "path";
import { Client } from "pg";
import { expect, test, type Page } from "@playwright/test";
import { databaseURL, personas } from "../src/config";
import { graphql } from "../src/graphql";
import { uploadOverlay, withDb } from "../src/overlays";
import { openMap, signIn, visibleButton } from "../src/project";

/**
 * Writes an uncompressed baseline 3-band RGB GeoTIFF (EPSG:4326) filled with
 * bright orange pixels (#fe6600 / #ff6701 alternating so per-band range > 0).
 */
function writeOrangeGeoTiff(
  filePath: string,
  bounds = { west: -173.0, east: -171.0, south: -13.3, north: -11.3 },
  size = 512
) {
  const { west, east, south, north } = bounds;
  const pixelBytes = size * size * 3;
  const dataOffset = 268;
  const buf = Buffer.alloc(dataOffset + pixelBytes);

  buf.write("II", 0, "ascii");
  buf.writeUInt16LE(42, 2);
  buf.writeUInt32LE(8, 4);
  buf.writeUInt16LE(12, 8);

  let pos = 10;
  const writeEntry = (
    tag: number,
    type: number,
    count: number,
    valueOrOffset: number
  ) => {
    buf.writeUInt16LE(tag, pos);
    buf.writeUInt16LE(type, pos + 2);
    buf.writeUInt32LE(count, pos + 4);
    buf.writeUInt32LE(valueOrOffset, pos + 8);
    pos += 12;
  };
  writeEntry(256, 4, 1, size); // ImageWidth
  writeEntry(257, 4, 1, size); // ImageLength
  writeEntry(258, 3, 3, 158); // BitsPerSample -> [8, 8, 8]
  writeEntry(259, 3, 1, 1); // Compression = None
  writeEntry(262, 3, 1, 2); // PhotometricInterpretation = RGB
  writeEntry(273, 4, 1, dataOffset); // StripOffsets
  writeEntry(277, 3, 1, 3); // SamplesPerPixel = 3
  writeEntry(278, 4, 1, size); // RowsPerStrip
  writeEntry(279, 4, 1, pixelBytes); // StripByteCounts
  writeEntry(33550, 12, 3, 164); // ModelPixelScaleTag
  writeEntry(33922, 12, 6, 188); // ModelTiepointTag
  writeEntry(34735, 3, 16, 236); // GeoKeyDirectoryTag
  buf.writeUInt32LE(0, pos);

  buf.writeUInt16LE(8, 158);
  buf.writeUInt16LE(8, 160);
  buf.writeUInt16LE(8, 162);

  buf.writeDoubleLE((east - west) / size, 164);
  buf.writeDoubleLE((north - south) / size, 172);
  buf.writeDoubleLE(0, 180);

  buf.writeDoubleLE(0, 188);
  buf.writeDoubleLE(0, 196);
  buf.writeDoubleLE(0, 204);
  buf.writeDoubleLE(west, 212);
  buf.writeDoubleLE(north, 220);
  buf.writeDoubleLE(0, 228);

  const geoKeys = [
    1, 1, 0, 3,
    1024, 0, 1, 2, // GTModelTypeGeoKey = Geographic
    1025, 0, 1, 1, // GTRasterTypeGeoKey = RasterPixelIsArea
    2048, 0, 1, 4326, // GeographicTypeGeoKey = EPSG:4326
  ];
  geoKeys.forEach((v, idx) => buf.writeUInt16LE(v, 236 + idx * 2));

  for (let i = 0; i < size * size; i++) {
    const d = i & 1;
    const o = dataOffset + i * 3;
    buf[o] = 254 + d;
    buf[o + 1] = 102 + d;
    buf[o + 2] = d;
  }

  fs.writeFileSync(filePath, buf);
}

async function nameAdmin(fullname: string) {
  const client = new Client({ connectionString: databaseURL });
  await client.connect();
  try {
    await client.query(
      `update user_profiles set fullname = $1 where user_id = (select id from users where sub = 'e2e|admin')`,
      [fullname]
    );
  } finally {
    await client.end();
  }
}

// The first style document after the dev server boots can take longer than
// the shared 30s wait. A second navigation uses the warm connection.
async function openProjectMap(page: Page) {
  try {
    await openMap(page, "/demo-samoa/app");
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (!message.includes("Mapbox GL style")) {
      throw error;
    }
    await openMap(page, "/demo-samoa/app");
  }
}

test.describe("map view bookmarks @enduser @map", () => {
  test("Create Map Bookmark saves the view and offers a copyable link", async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    await nameAdmin("Test Admin");
    const issued = await signIn(page, request, personas.admin);
    await openProjectMap(page);

    await visibleButton(page, "Overlay Layers").click();
    const folder = page.getByRole("treeitem", { name: "Geography layers" });
    await expect(folder).toBeVisible();
    await folder.getByRole("button", { name: "Expand" }).click();
    const eez = page.getByRole("checkbox", { name: "Exclusive Economic Zone" });
    await eez.click();
    await expect(eez).toBeChecked();

    await page.getByRole("button", { name: "Map settings" }).click();
    await page.getByRole("button", { name: "Create Map Bookmark" }).click();

    const dialog = page.getByRole("dialog");
    await expect(
      dialog.getByRole("heading", { name: /Test Admin created this map bookmark on/ })
    ).toBeVisible();
    await expect(dialog.getByText("Sharing this link")).toBeVisible();
    await expect(
      dialog.getByText("private to your account")
    ).toHaveCount(0);

    const link = dialog.getByRole("textbox", { name: "Link" });
    await expect(link).toBeVisible({ timeout: 30_000 });
    await expect(link).toHaveValue(/\/demo-samoa\/bookmarks\/[0-9a-f-]{36}$/);
    await dialog.getByRole("button", { name: /^Layers \(/ }).click();
    await dialog.getByRole("button", { name: "Details" }).click();
    await expect(dialog.getByText("Exclusive Economic Zone")).toBeVisible();
    await expect(dialog.getByText("Basemap")).toBeVisible();
    const url = await link.inputValue();
    const bookmarkId = url.split("/").pop();

    await dialog.getByRole("button", { name: "Copy" }).click();
    await expect(dialog.getByText("Copied")).toBeVisible();

    const saved = await graphql<{
      bookmarkById: {
        kind: string;
        isPublic: boolean;
        postId: number | null;
        visibleSketches: number[] | null;
        visibleDataLayers: string[];
      };
    }>(
      request,
      issued.accessToken,
      `query($id: UUID!) {
        bookmarkById(id: $id) {
          kind
          isPublic
          postId
          visibleSketches
          visibleDataLayers
        }
      }`,
      { id: bookmarkId }
    );
    expect(saved.bookmarkById.kind).toBe("MAP_VIEW");
    expect(saved.bookmarkById.isPublic).toBe(true);
    expect(saved.bookmarkById.postId).toBeNull();
    expect(saved.bookmarkById.visibleSketches ?? []).toEqual([]);
    expect(saved.bookmarkById.visibleDataLayers.length).toBeGreaterThan(0);

    await page.goto(url);
    const viewing = page.getByRole("dialog");
    await expect(
      viewing.getByRole("heading", { name: /Test Admin created this map bookmark on/ })
    ).toBeVisible();
    await expect(viewing.getByText("Sharing this link")).toHaveCount(0);
    await viewing.getByRole("button", { name: /^Layers \(/ }).click();
    await expect(viewing.getByText("Exclusive Economic Zone")).toBeVisible();
    await expect(viewing.getByText("missing")).toHaveCount(0);
    await expect(viewing.getByText("no longer in the project")).toHaveCount(0);
  });

  test("sketches on the map are called out and left out of the saved style", async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const issued = await signIn(page, request, personas.admin);
    await openProjectMap(page);

    await page.evaluate(() => {
      const manager = (
        window as unknown as {
          mapContext?: {
            setVisibleSketches: (
              sketches: { id: number; sketchClassId: number }[]
            ) => void;
          };
        }
      ).mapContext;
      manager?.setVisibleSketches([{ id: 999001, sketchClassId: 1 }]);
    });

    await page.getByRole("button", { name: "Map settings" }).click();
    await page.getByRole("button", { name: "Create Map Bookmark" }).click();

    const dialog = page.getByRole("dialog");
    await expect(
      dialog.getByText(
        "Sketches currently on screen are private to your account, and so are not included in the bookmark."
      )
    ).toBeVisible();

    const link = dialog.getByRole("textbox", { name: "Link" });
    await expect(link).toBeVisible({ timeout: 30_000 });
    const bookmarkId = (await link.inputValue()).split("/").pop();
    const saved = await graphql<{
      bookmarkById: { style: unknown; visibleSketches: number[] | null };
    }>(
      request,
      issued.accessToken,
      `query($id: UUID!) {
        bookmarkById(id: $id) {
          style
          visibleSketches
        }
      }`,
      { id: bookmarkId }
    );
    expect(saved.bookmarkById.visibleSketches ?? []).toEqual([]);
    expect(JSON.stringify(saved.bookmarkById.style)).not.toContain(
      "sketch-999001"
    );
  });

  test("bookmarks a large ArcGIS FeatureServer layer (WDPA) without inlining vectors and renders screenshot", async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const wdpaUrl =
      "https://data-gis.unep-wcmc.org/server/rest/services/ProtectedSites/The_World_Database_of_Protected_Areas/FeatureServer/1";

    const issued = await signIn(page, request, personas.admin);
    const proj = await graphql<{ projectBySlug: { id: number } }>(
      request,
      issued.accessToken,
      `query { projectBySlug(slug: "demo-samoa") { id } }`
    );
    const projectId = proj.projectBySlug.id;

    await graphql(
      request,
      issued.accessToken,
      `mutation ImportWdpa($projectId: Int!, $items: [ArcgisImportItemInput!]!, $sources: [ArcgisImportSourceInput!]!) {
        importArcgisServices(input: { projectId: $projectId, items: $items, sources: $sources }) {
          tableOfContentsItems { id title }
        }
      }`,
      {
        projectId,
        items: [
          {
            id: 1,
            isFolder: false,
            title: "WDPA Protected Areas",
            sourceId: 1,
            spatialType: "POLYGON",
            stableId: "wdpa_test_1124",
          },
        ],
        sources: [
          {
            id: 1,
            type: "ARCGIS_VECTOR",
            url: wdpaUrl,
            fetchStrategy: "TILED",
          },
        ],
      }
    );

    await graphql(
      request,
      issued.accessToken,
      `mutation Publish($projectId: Int!) {
        publishTableOfContents(input: { projectId: $projectId }) {
          tableOfContentsItems { id }
        }
      }`,
      { projectId }
    );

    await openProjectMap(page);

    // Jump to the European/Mediterranean extent from issue #1124 where raw
    // inlined WDPA GeoJSON exceeds 8 MB (> PostGraphile's 3 MB body limit).
    await page.evaluate(() => {
      const ctx = (window as unknown as { mapContext?: { map?: any } })
        .mapContext;
      ctx?.map?.jumpTo({ center: [6.4337, 41.2981], zoom: 4.53 });
    });

    await visibleButton(page, "Overlay Layers").click();
    const wdpaCheckbox = page.getByRole("checkbox", {
      name: "WDPA Protected Areas",
    });
    await expect(wdpaCheckbox).toBeVisible({ timeout: 30_000 });
    await wdpaCheckbox.click();
    await expect(wdpaCheckbox).toBeChecked();

    // Wait until the live client map has loaded hundreds of WDPA polygons in memory.
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const ctx = (window as unknown as { mapContext?: { map?: any } })
              .mapContext;
            const style = ctx?.map?.getStyle?.();
            if (!style?.sources) return 0;
            for (const key of Object.keys(style.sources)) {
              const src = style.sources[key];
              if (
                key.startsWith("overlay-") &&
                src?.type === "geojson" &&
                Array.isArray(src?.data?.features)
              ) {
                return src.data.features.length;
              }
            }
            return 0;
          }),
        { timeout: 60_000 }
      )
      .toBeGreaterThan(500);

    await page.getByRole("button", { name: "Map settings" }).click();
    await page.getByRole("button", { name: "Create Map Bookmark" }).click();

    const dialog = page.getByRole("dialog");
    const link = dialog.getByRole("textbox", { name: "Link" });
    await expect(link).toBeVisible({ timeout: 30_000 });
    await expect(link).toHaveValue(/\/demo-samoa\/bookmarks\/[0-9a-f-]{36}$/);

    const url = await link.inputValue();
    const bookmarkId = url.split("/").pop();

    const saved = await graphql<{
      bookmarkById: {
        style: {
          sources?: Record<string, { data?: { features?: unknown[] } }>;
          metadata?: Record<string, unknown>;
        };
        clientGeneratedThumbnail: string | null;
      };
    }>(
      request,
      issued.accessToken,
      `query($id: UUID!) {
        bookmarkById(id: $id) {
          style
          clientGeneratedThumbnail
        }
      }`,
      { id: bookmarkId }
    );

    // Client-side blurred thumbnail still generated while saved style omits inline features
    expect(saved.bookmarkById.clientGeneratedThumbnail).toMatch(
      /^data:image\//
    );
    expect(JSON.stringify(saved.bookmarkById.style).length).toBeLessThan(
      250_000
    );

    const customSources = saved.bookmarkById.style.metadata?.[
      "seasketch:customSources"
    ] as Array<{
      sourceId: string;
      type: string;
      url: string;
      fetchStrategy: string;
      outFields?: string[] | "*";
    }>;
    expect(Array.isArray(customSources)).toBe(true);
    const wdpaMeta = customSources.find((c) => c.url === wdpaUrl);
    expect(wdpaMeta).toBeDefined();
    expect(wdpaMeta?.type).toBe("arcgis-vector");
    expect(wdpaMeta?.fetchStrategy).toBe("tiled");
    expect(wdpaMeta?.outFields).toEqual(["realm"]);
    expect(
      saved.bookmarkById.style.sources?.[wdpaMeta!.sourceId]?.data?.features
    ).toEqual([]);

    // Navigate to the bookmark URL and verify map-screenshotter renders the full PNG
    await page.goto(url);
    const full = page.locator("#overlay-body img[src*='bookmark-images/']");
    await expect(full).toBeVisible({ timeout: 90_000 });
    const imgSrc = await full.getAttribute("src");
    expect(imgSrc).toMatch(/\/e2e\/bookmark-images\/[^/]+\/public$/);
    await expect
      .poll(
        async () =>
          full.evaluate(
            (img: HTMLImageElement) => img.complete && img.naturalWidth > 0
          ),
        { timeout: 30_000 }
      )
      .toBe(true);
    await expect(
      page.getByText("The preview could not be created.")
    ).toHaveCount(0);
  });

  test("renders a SeaSketch-hosted GeoTIFF layer visibly in the bookmark screenshot PNG", async ({
    page,
    request,
  }) => {
    test.setTimeout(300_000);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "seasketch-e2e-geotiff-"));
    let stableId = "";
    let layerTitle = "";
    let projectId = 0;

    try {
      const tifFile = path.join(
        dir,
        `orange-bookmark-${Date.now().toString(36)}.tif`
      );
      writeOrangeGeoTiff(tifFile);
      const uploaded = await uploadOverlay(page, request, tifFile, 60_000);
      stableId = uploaded.stableId;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }

    const meta = await withDb(async (client) => {
      const res = await client.query<{
        project_id: number;
        title: string;
        source_type: string;
      }>(
        `select t.project_id, t.title, ds.type::text as source_type
         from table_of_contents_items t
         join data_layers dl on dl.id = t.data_layer_id
         join data_sources ds on ds.id = dl.data_source_id
         where t.stable_id = $1 and t.is_draft = true
         limit 1`,
        [stableId]
      );
      return res.rows[0];
    });
    expect(meta).toBeDefined();
    expect(meta.source_type).toBe("seasketch-raster");
    projectId = meta.project_id;
    layerTitle = meta.title;

    const issued = await signIn(page, request, personas.admin);
    await graphql(
      request,
      issued.accessToken,
      `mutation Publish($projectId: Int!) {
        publishTableOfContents(input: { projectId: $projectId }) {
          tableOfContentsItems { id }
        }
      }`,
      { projectId }
    );

    await openProjectMap(page);

    // Center inside the 2° x 2° [-173..-171, -13.3..-11.3] orange GeoTIFF at zoom 10
    // so the raster covers the entire map viewport edge-to-edge.
    await page.evaluate(() => {
      const ctx = (window as unknown as { mapContext?: { map?: any } })
        .mapContext;
      ctx?.map?.jumpTo({ center: [-172.0, -12.3], zoom: 10 });
    });

    await visibleButton(page, "Overlay Layers").click();
    const rasterCheckbox = page.getByRole("checkbox", { name: layerTitle });
    await expect(rasterCheckbox).toBeVisible({ timeout: 30_000 });
    await rasterCheckbox.click();
    await expect(rasterCheckbox).toBeChecked();

    // Wait for the hosted raster source and its tiles to finish loading on the live map.
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const map = (window as unknown as { mapContext?: { map?: any } })
              .mapContext?.map;
            const sources = map?.getStyle?.()?.sources;
            if (!map || !sources) return false;
            const rasterKeys = Object.keys(sources).filter(
              (k) => k.startsWith("overlay-") && sources[k]?.type === "raster"
            );
            if (rasterKeys.length === 0) return false;
            return (
              rasterKeys.every((k) => map.isSourceLoaded(k)) &&
              Boolean(map.areTilesLoaded?.())
            );
          }),
        { timeout: 60_000 }
      )
      .toBe(true);

    await page.getByRole("button", { name: "Map settings" }).click();
    await page.getByRole("button", { name: "Create Map Bookmark" }).click();

    const dialog = page.getByRole("dialog");
    const link = dialog.getByRole("textbox", { name: "Link" });
    await expect(link).toBeVisible({ timeout: 30_000 });
    await expect(link).toHaveValue(/\/demo-samoa\/bookmarks\/[0-9a-f-]{36}$/);

    const url = await link.inputValue();
    const bookmarkId = url.split("/").pop();

    const saved = await graphql<{
      bookmarkById: {
        visibleDataLayers: string[];
        style: {
          sources?: Record<string, { type?: string; url?: string }>;
        };
      };
    }>(
      request,
      issued.accessToken,
      `query($id: UUID!) {
        bookmarkById(id: $id) {
          visibleDataLayers
          style
        }
      }`,
      { id: bookmarkId }
    );
    expect(saved.bookmarkById.visibleDataLayers).toContain(stableId);
    const hostedRasterSources = Object.entries(
      saved.bookmarkById.style.sources ?? {}
    ).filter(([k, src]) => k.startsWith("overlay-") && src?.type === "raster");
    expect(hostedRasterSources.length).toBeGreaterThan(0);

    await page.goto(url);
    const full = page.locator("#overlay-body img[src*='bookmark-images/']");
    await expect(full).toBeVisible({ timeout: 90_000 });
    const imgSrc = await full.getAttribute("src");
    expect(imgSrc).toMatch(/\/e2e\/bookmark-images\/[^/]+\/public$/);
    await expect
      .poll(
        async () =>
          full.evaluate(
            (img: HTMLImageElement) => img.complete && img.naturalWidth > 0
          ),
        { timeout: 30_000 }
      )
      .toBe(true);
    await expect(
      page.getByText("The preview could not be created.")
    ).toHaveCount(0);

    // Fetch the actual rendered PNG bytes from map-screenshotter and verify
    // that the bright orange GeoTIFF fills the screenshot image.
    const pngResp = await request.get(new URL(imgSrc!, page.url()).toString());
    expect(pngResp.ok()).toBe(true);
    expect(pngResp.headers()["content-type"]).toContain("image/png");
    const pngBuffer = await pngResp.body();

    if (process.env.CAPTURE_BOOKMARK_SCREENSHOTS) {
      fs.mkdirSync(process.env.CAPTURE_BOOKMARK_SCREENSHOTS, {
        recursive: true,
      });
      fs.writeFileSync(
        path.join(
          process.env.CAPTURE_BOOKMARK_SCREENSHOTS,
          "hosted-geotiff-bookmark.png"
        ),
        pngBuffer
      );
    }

    const pixelStats = await page.evaluate(async (b64: string) => {
      const resp = await fetch(`data:image/png;base64,${b64}`);
      const bitmap = await createImageBitmap(await resp.blob());
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(bitmap, 0, 0);

      let totalSamples = 0;
      let orangeSamples = 0;
      const sampleRgb: number[][] = [];
      const grid = 10;
      for (let gy = 0; gy < grid; gy++) {
        for (let gx = 0; gx < grid; gx++) {
          const x = Math.floor(
            bitmap.width * (0.15 + (0.7 * gx) / (grid - 1))
          );
          const y = Math.floor(
            bitmap.height * (0.15 + (0.7 * gy) / (grid - 1))
          );
          const [r, g, b, a] = ctx.getImageData(x, y, 1, 1).data;
          totalSamples++;
          if (sampleRgb.length < 5) {
            sampleRgb.push([r, g, b, a]);
          }
          if (r >= 220 && g >= 75 && g <= 140 && b <= 35 && a >= 240) {
            orangeSamples++;
          }
        }
      }
      return {
        width: bitmap.width,
        height: bitmap.height,
        totalSamples,
        orangeSamples,
        orangeRatio: orangeSamples / totalSamples,
        sampleRgb,
      };
    }, pngBuffer.toString("base64"));

    expect(pixelStats.width).toBeGreaterThan(400);
    expect(pixelStats.height).toBeGreaterThan(400);
    expect(
      pixelStats.orangeRatio,
      `Expected bright orange GeoTIFF to cover screenshot (got ${pixelStats.orangeSamples}/${pixelStats.totalSamples}, sample RGBs: ${JSON.stringify(pixelStats.sampleRgb)})`
    ).toBeGreaterThanOrEqual(0.9);
  });
});
