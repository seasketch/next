import { randomUUID } from "crypto";
import { Helpers } from "graphile-worker";
import { PoolClient } from "pg";
import {
  BACKFILL_QUEUE,
  buildArcgisMetadataUrl,
  esriLayerMetadataToSpatialType,
  runBackfillArcgisSpatialType,
} from "../tasks/backfillArcgisSpatialType";
import { PgLayerCatalogStore } from "../src/layerCatalog/pgStore";
import { catalogRecords } from "../src/layerCatalog/columns";
import { createPgPool } from "./pool";
import {
  ESRI_SAMPLE_RESPONSES,
  ESRI_SAMPLE_URLS,
} from "./fixtures/esriSampleServices";

function sid() {
  return randomUUID().replace(/-/g, "").slice(0, 12);
}

function makeHelpers(client: PoolClient): Helpers {
  const logs: string[] = [];
  return {
    job: {} as any,
    logger: {
      debug: (msg: string) => logs.push(msg),
      info: (msg: string) => logs.push(msg),
      warn: (msg: string) => logs.push(msg),
      error: (msg: string) => logs.push(msg),
      scope: () => ({} as any),
    } as any,
    withPgClient: async <T>(fn: (c: PoolClient) => Promise<T>) => fn(client),
    query: ((text: any, values?: any) => client.query(text, values)) as any,
    addJob: async () => ({} as any),
  };
}

function jsonResponse(body: unknown, status = 200, statusText = "OK"): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    json: async () => body,
  } as unknown as Response;
}

describe("esriLayerMetadataToSpatialType", () => {
  test("handles null, undefined, primitives, arrays, and unknown metadata", () => {
    expect(esriLayerMetadataToSpatialType(null)).toBeNull();
    expect(esriLayerMetadataToSpatialType(undefined)).toBeNull();
    expect(esriLayerMetadataToSpatialType("esriGeometryPoint")).toBeNull();
    expect(esriLayerMetadataToSpatialType(42)).toBeNull();
    expect(esriLayerMetadataToSpatialType([])).toBeNull();
    expect(esriLayerMetadataToSpatialType({})).toBeNull();
    expect(
      esriLayerMetadataToSpatialType({ type: "Group Layer" })
    ).toBeNull();
    expect(
      esriLayerMetadataToSpatialType({ geometryType: "esriGeometryUnknown" })
    ).toBeNull();
  });

  test("maps ESRI geometry types and raster layer types", () => {
    expect(
      esriLayerMetadataToSpatialType({ geometryType: "esriGeometryPoint" })
    ).toBe("point");
    expect(
      esriLayerMetadataToSpatialType({ geometryType: "esriGeometryMultipoint" })
    ).toBe("point");
    expect(
      esriLayerMetadataToSpatialType({ geometryType: "esriGeometryPolyline" })
    ).toBe("line");
    expect(
      esriLayerMetadataToSpatialType({ geometryType: "esriGeometryPolygon" })
    ).toBe("polygon");
    expect(
      esriLayerMetadataToSpatialType({ geometryType: "esriGeometryEnvelope" })
    ).toBe("polygon");
    expect(
      esriLayerMetadataToSpatialType({ type: "Raster Layer" })
    ).toBe("raster");
    expect(
      esriLayerMetadataToSpatialType({ type: "Mosaic Layer" })
    ).toBe("raster");
  });
});

describe("buildArcgisMetadataUrl", () => {
  test("builds clean f=json URLs and preserves query parameters", () => {
    expect(
      buildArcgisMetadataUrl(
        "https://gis.example.gov/arcgis/rest/services/Habitat/FeatureServer/0/"
      )
    ).toBe(
      "https://gis.example.gov/arcgis/rest/services/Habitat/FeatureServer/0?f=json"
    );

    expect(
      buildArcgisMetadataUrl(
        "https://gis.example.gov/arcgis/rest/services/Habitat/MapServer/",
        "layers",
        { token: "abc123" }
      )
    ).toBe(
      "https://gis.example.gov/arcgis/rest/services/Habitat/MapServer/layers?token=abc123&f=json"
    );

    expect(
      buildArcgisMetadataUrl(
        "https://gis.example.gov/arcgis/rest/services/Habitat/MapServer?token=fromurl",
        "3",
        { token: "fromjson", extra: 7 }
      )
    ).toBe(
      "https://gis.example.gov/arcgis/rest/services/Habitat/MapServer/3?token=fromurl&extra=7&f=json"
    );

    expect(buildArcgisMetadataUrl("not a url")).toBeNull();
    expect(buildArcgisMetadataUrl("ftp://gis.example.gov/MapServer")).toBeNull();
  });
});

describe("ArcGIS spatial_type schema, import, lifecycle, and backfill", () => {
  const pool = createPgPool("test");

  afterAll(async () => {
    await pool.end();
  });

  async function withProject(
    fn: (ctx: {
      client: PoolClient;
      projectId: number;
      slug: string;
      userId: number;
    }) => Promise<void>
  ) {
    const client = await pool.connect();
    try {
      await client.query("begin");
      const unique = sid();
      const email = `test-${unique}@example.com`;
      const userRes = await client.query<{ id: number }>(
        `insert into users (sub, canonical_email) values ($1, $2) returning id`,
        [`test-sub-${unique}`, email]
      );
      const userId = userRes.rows[0].id;
      await client.query(
        `select set_config('session.user_id', $1, true), set_config('session.canonical_email', $2, true), set_config('session.email_verified', 'true', true)`,
        [String(userId), email]
      );
      const slug = `ag-${unique}`;
      const projectRes = await client.query<{ id: number }>(
        `select id from create_project($1, $2)`,
        [`ArcGIS Spatial Test ${unique}`, slug]
      );
      const projectId = projectRes.rows[0].id;
      await fn({ client, projectId, slug, userId });
    } finally {
      await client.query("rollback").catch(() => {});
      client.release();
    }
  }

  test("import_arcgis_services persists spatial_type across vector, raster-tiles, and dynamic mapserver sources", async () => {
    await withProject(async ({ client, projectId }) => {
      const vecStable = sid();
      await client.query(
        `
        select * from import_arcgis_services(
          $1,
          array[
            row(1, false, 'Kelp Points', 1, null, null, $2, null, 'point')::arcgis_import_item
          ],
          array[
            row(1, 'arcgis-vector', 'https://gis.example.gov/arcgis/rest/services/Kelp/FeatureServer/0', 'auto')::arcgis_import_source
          ]
        )
        `,
        [projectId, vecStable]
      );

      const tileStable = sid();
      await client.query(
        `
        select * from import_arcgis_services(
          $1,
          array[
            row(1, false, 'Bathymetry Tiles', 1, null, null, $2, null, null)::arcgis_import_item
          ],
          array[
            row(1, 'arcgis-raster-tiles', 'https://gis.example.gov/arcgis/rest/services/Bathy/MapServer', null)::arcgis_import_source
          ]
        )
        `,
        [projectId, tileStable]
      );

      const folderStable = sid();
      const subPolyStable = sid();
      const subLineStable = sid();
      const subRasterStable = sid();
      const subUnsetStable = sid();
      await client.query(
        `
        select * from import_arcgis_services(
          $1,
          array[
            row(100, true, 'Habitat Service', null, null, null, $2, null, null)::arcgis_import_item,
            row(1, false, 'Reef Polygons', 1, $2, 1, $3, 'vector', 'polygon')::arcgis_import_item,
            row(2, false, 'Transect Lines', 1, $2, 2, $4, 'vector', 'line')::arcgis_import_item,
            row(3, false, 'Depth Raster', 1, $2, 3, $5, 'raster', 'raster')::arcgis_import_item,
            row(4, false, 'Unspecified Sublayer', 1, $2, 4, $6, 'raster', null)::arcgis_import_item
          ],
          array[
            row(1, 'arcgis-dynamic-mapserver', 'https://gis.example.gov/arcgis/rest/services/Habitat/MapServer', null)::arcgis_import_source
          ]
        )
        `,
        [
          projectId,
          folderStable,
          subPolyStable,
          subLineStable,
          subRasterStable,
          subUnsetStable,
        ]
      );

      const rows = await client.query<{
        stable_id: string;
        spatial_type: string | null;
      }>(
        `
        select toc.stable_id, dl.spatial_type::text
        from table_of_contents_items toc
        join data_layers dl on dl.id = toc.data_layer_id
        where toc.project_id = $1 and toc.is_draft = true
        `,
        [projectId]
      );
      const byStable = new Map(rows.rows.map((r) => [r.stable_id, r.spatial_type]));
      expect(byStable.get(vecStable)).toBe("point");
      expect(byStable.get(tileStable)).toBe("raster");
      expect(byStable.get(subPolyStable)).toBe("polygon");
      expect(byStable.get(subLineStable)).toBe("line");
      expect(byStable.get(subRasterStable)).toBe("raster");
      expect(byStable.get(subUnsetStable)).toBeNull();

      // Verify layer catalog query + formatting exposes "Spatial type"
      const store = new PgLayerCatalogStore(client);
      const rawItems = await store.draftItems(projectId);
      const catalog = catalogRecords(
        rawItems
          .filter((i) => !i.isFolder)
          .map((i) => ({
            ...i,
            folder: "",
            accessType: i.accessType || "public",
            styleUrl: "",
            geostatsUrl: "",
            metadataUrl: "",
          }))
      );
      const catalogByStable = new Map(
        catalog.map((r) => [r["Stable ID"], r["Spatial type"]])
      );
      expect(catalogByStable.get(vecStable)).toBe("Point");
      expect(catalogByStable.get(tileStable)).toBe("Raster");
      expect(catalogByStable.get(subPolyStable)).toBe("Polygon");
      expect(catalogByStable.get(subLineStable)).toBe("Line");
      expect(catalogByStable.get(subRasterStable)).toBe("Raster");
      expect(catalogByStable.get(subUnsetStable)).toBe("");
    });
  });

  test("publish_table_of_contents, copy_table_of_contents_item, replace_data_source, and rollback preserve spatial_type", async () => {
    await withProject(async ({ client, projectId }) => {
      const stableId = sid();
      await client.query(
        `
        select * from import_arcgis_services(
          $1,
          array[
            row(1, false, 'Coral Polygons', 1, null, null, $2, null, 'polygon')::arcgis_import_item
          ],
          array[
            row(1, 'arcgis-vector', 'https://gis.example.gov/arcgis/rest/services/Coral/FeatureServer/0', 'auto')::arcgis_import_source
          ]
        )
        `,
        [projectId, stableId]
      );

      // Publish and confirm published data_layers row has spatial_type = 'polygon'
      await client.query(`select * from publish_table_of_contents($1)`, [projectId]);
      const publishedRes = await client.query<{ spatial_type: string | null }>(
        `
        select dl.spatial_type::text
        from table_of_contents_items toc
        join data_layers dl on dl.id = toc.data_layer_id
        where toc.project_id = $1 and toc.stable_id = $2 and toc.is_draft = false
        `,
        [projectId, stableId]
      );
      expect(publishedRes.rows[0]?.spatial_type).toBe("polygon");

      // Duplicate draft item and confirm copied data_layers row has spatial_type = 'polygon'
      const draftRes = await client.query<{
        id: number;
        data_layer_id: number;
        data_source_id: number;
      }>(
        `
        select toc.id, toc.data_layer_id, dl.data_source_id
        from table_of_contents_items toc
        join data_layers dl on dl.id = toc.data_layer_id
        where toc.project_id = $1 and toc.stable_id = $2 and toc.is_draft = true
        `,
        [projectId, stableId]
      );
      const { id: draftTocId, data_layer_id: draftLayerId, data_source_id: originalSourceId } =
        draftRes.rows[0];

      const copyRes = await client.query<{ copy_id: number }>(
        `select copy_table_of_contents_item($1, true, true, $2, ''::ltree, null) as copy_id`,
        [draftTocId, projectId]
      );
      const copiedLayerRes = await client.query<{ spatial_type: string | null }>(
        `
        select dl.spatial_type::text
        from table_of_contents_items toc
        join data_layers dl on dl.id = toc.data_layer_id
        where toc.id = $1
        `,
        [copyRes.rows[0].copy_id]
      );
      expect(copiedLayerRes.rows[0]?.spatial_type).toBe("polygon");

      // Replace data source -> archives spatial_type and clears it on data_layers
      const newSourceRes = await client.query<{ id: number }>(
        `
        insert into data_sources (project_id, type, url)
        values ($1, 'geojson', 'https://example.org/coral.geojson')
        returning id
        `,
        [projectId]
      );
      await client.query(
        `select replace_data_source($1, $2, null, null, '{"layers":[]}'::jsonb, $3)`,
        [draftLayerId, newSourceRes.rows[0].id, stableId]
      );

      const afterReplace = await client.query<{ spatial_type: string | null }>(
        `select spatial_type::text from data_layers where id = $1`,
        [draftLayerId]
      );
      expect(afterReplace.rows[0]?.spatial_type).toBeNull();

      const archived = await client.query<{ spatial_type: string | null }>(
        `select spatial_type::text from archived_data_sources where data_source_id = $1`,
        [originalSourceId]
      );
      expect(archived.rows[0]?.spatial_type).toBe("polygon");

      // Rollback -> restores spatial_type on data_layers
      await client.query(
        `select * from rollback_to_archived_source($1, false)`,
        [originalSourceId]
      );
      const afterRollback = await client.query<{ spatial_type: string | null }>(
        `select spatial_type::text from data_layers where id = $1`,
        [draftLayerId]
      );
      expect(afterRollback.rows[0]?.spatial_type).toBe("polygon");
    });
  });

  test("backfillArcgisSpatialType coordinator updates raster layers in SQL and enqueues per-source jobs without flagging unpublished changes", async () => {
    await withProject(async ({ client, projectId, slug }) => {
      // Create:
      // 1) arcgis-raster-tiles layer with spatial_type = null
      // 2) arcgis-vector layer with spatial_type = null
      // 3) arcgis-vector layer already populated (should NOT be enqueued)
      // 4) arcgis-dynamic-mapserver with 1 raster sublayer + 1 vector sublayer
      // 5) non-ArcGIS layer (should be ignored)
      const tileSource = (
        await client.query<{ id: number }>(
          `insert into data_sources (project_id, type, url) values ($1, 'arcgis-raster-tiles', 'https://gis.example.gov/arcgis/rest/services/Tiles/MapServer') returning id`,
          [projectId]
        )
      ).rows[0].id;
      const tileLayer = (
        await client.query<{ id: number }>(
          `insert into data_layers (project_id, data_source_id) values ($1, $2) returning id`,
          [projectId, tileSource]
        )
      ).rows[0].id;

      const vecMissingSource = (
        await client.query<{ id: number }>(
          `insert into data_sources (project_id, type, url) values ($1, 'arcgis-vector', 'https://gis.example.gov/arcgis/rest/services/Points/FeatureServer/0') returning id`,
          [projectId]
        )
      ).rows[0].id;
      await client.query(
        `insert into data_layers (project_id, data_source_id) values ($1, $2)`,
        [projectId, vecMissingSource]
      );

      const vecAlreadySetSource = (
        await client.query<{ id: number }>(
          `insert into data_sources (project_id, type, url) values ($1, 'arcgis-vector', 'https://gis.example.gov/arcgis/rest/services/Done/FeatureServer/0') returning id`,
          [projectId]
        )
      ).rows[0].id;
      await client.query(
        `insert into data_layers (project_id, data_source_id, spatial_type) values ($1, $2, 'polygon')`,
        [projectId, vecAlreadySetSource]
      );

      const dynSource = (
        await client.query<{ id: number }>(
          `insert into data_sources (project_id, type, url) values ($1, 'arcgis-dynamic-mapserver', 'https://gis.example.gov/arcgis/rest/services/Dyn/MapServer') returning id`,
          [projectId]
        )
      ).rows[0].id;
      const dynRasterLayer = (
        await client.query<{ id: number }>(
          `insert into data_layers (project_id, data_source_id, sublayer, sublayer_type) values ($1, $2, '0', 'raster') returning id`,
          [projectId, dynSource]
        )
      ).rows[0].id;
      const dynVectorLayer = (
        await client.query<{ id: number }>(
          `insert into data_layers (project_id, data_source_id, sublayer, sublayer_type) values ($1, $2, '1', 'vector') returning id`,
          [projectId, dynSource]
        )
      ).rows[0].id;

      const geojsonSource = (
        await client.query<{ id: number }>(
          `insert into data_sources (project_id, type, url) values ($1, 'geojson', 'https://example.org/data.geojson') returning id`,
          [projectId]
        )
      ).rows[0].id;
      await client.query(
        `insert into data_layers (project_id, data_source_id, mapbox_gl_styles) values ($1, $2, '{"layers":[]}'::jsonb)`,
        [projectId, geojsonSource]
      );

      // Attach TOC item and clear draft_table_of_contents_has_changes so we can assert it stays false
      await client.query(
        `
        insert into table_of_contents_items (project_id, is_draft, is_folder, data_layer_id, title, stable_id, path)
        values ($1, true, false, $2, 'Tiles', $3::text, text2ltree($3::text))
        `,
        [projectId, tileLayer, sid()]
      );
      await client.query(
        `update projects set draft_table_of_contents_has_changes = false where id = $1`,
        [projectId]
      );

      await runBackfillArcgisSpatialType({ slug }, makeHelpers(client));

      // Direct SQL raster update ran only for arcgis-raster-tiles; dynamic mapserver sublayers await ArcGIS metadata
      const layerStates = await client.query<{ id: number; spatial_type: string | null }>(
        `select id, spatial_type::text from data_layers where id = any($1::int[])`,
        [[tileLayer, dynRasterLayer, dynVectorLayer]]
      );
      const stateMap = new Map(layerStates.rows.map((r) => [r.id, r.spatial_type]));
      expect(stateMap.get(tileLayer)).toBe("raster");
      expect(stateMap.get(dynRasterLayer)).toBeNull();
      expect(stateMap.get(dynVectorLayer)).toBeNull();

      // draft_table_of_contents_has_changes was NOT flipped
      const projRes = await client.query<{ draft_table_of_contents_has_changes: boolean }>(
        `select draft_table_of_contents_has_changes from projects where id = $1`,
        [projectId]
      );
      expect(projRes.rows[0].draft_table_of_contents_has_changes).toBe(false);

      // Check enqueued graphile_worker jobs
      const jobsRes = await client.query<{
        task_identifier: string;
        payload: { dataSourceId: number };
        queue_name: string;
      }>(
        `
        select task_identifier, payload, queue_name
        from graphile_worker.jobs
        where queue_name = $1
          and (payload->>'dataSourceId')::int = any($2::int[])
        order by (payload->>'dataSourceId')::int
        `,
        [
          BACKFILL_QUEUE,
          [tileSource, vecMissingSource, vecAlreadySetSource, dynSource, geojsonSource],
        ]
      );
      expect(jobsRes.rows.map((j) => j.payload.dataSourceId)).toEqual(
        [vecMissingSource, dynSource].sort((a, b) => a - b)
      );
      expect(jobsRes.rows.every((j) => j.task_identifier === "backfillArcgisSpatialType")).toBe(
        true
      );
    });
  });

  test("backfillArcgisSpatialType single-source mode fetches ArcGIS REST metadata for vector, dynamic /layers, fallback, and error handling", async () => {
    await withProject(async ({ client, projectId }) => {
      // 1) arcgis-vector with query_parameters
      const vecSource = (
        await client.query<{ id: number }>(
          `
          insert into data_sources (project_id, type, url, query_parameters)
          values ($1, 'arcgis-vector', 'https://gis.example.gov/arcgis/rest/services/Lines/FeatureServer/0', '{"token":"secret"}'::jsonb)
          returning id
          `,
          [projectId]
        )
      ).rows[0].id;
      const vecLayer = (
        await client.query<{ id: number }>(
          `insert into data_layers (project_id, data_source_id) values ($1, $2) returning id`,
          [projectId, vecSource]
        )
      ).rows[0].id;

      const requestedUrls: string[] = [];
      const mockFetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url === "https://gis.example.gov/arcgis/rest/services/Lines/FeatureServer/0?token=secret&f=json") {
          return jsonResponse({
            id: 0,
            type: "Feature Layer",
            geometryType: "esriGeometryPolyline",
          });
        }
        return jsonResponse({ error: { code: 404, message: "Not found" } }, 404);
      }) as typeof fetch;

      await runBackfillArcgisSpatialType(
        { dataSourceId: vecSource },
        makeHelpers(client),
        { fetchImpl: mockFetch }
      );
      expect(requestedUrls).toEqual([
        "https://gis.example.gov/arcgis/rest/services/Lines/FeatureServer/0?token=secret&f=json",
      ]);
      const vecResult = await client.query<{ spatial_type: string | null }>(
        `select spatial_type::text from data_layers where id = $1`,
        [vecLayer]
      );
      expect(vecResult.rows[0].spatial_type).toBe("line");

      // 2) arcgis-dynamic-mapserver resolved via single /layers?f=json request
      const dynBulkSource = (
        await client.query<{ id: number }>(
          `insert into data_sources (project_id, type, url) values ($1, 'arcgis-dynamic-mapserver', 'https://gis.example.gov/arcgis/rest/services/Bulk/MapServer') returning id`,
          [projectId]
        )
      ).rows[0].id;
      const bulkPt = (
        await client.query<{ id: number }>(
          `insert into data_layers (project_id, data_source_id, sublayer, sublayer_type) values ($1, $2, '0', 'vector') returning id`,
          [projectId, dynBulkSource]
        )
      ).rows[0].id;
      const bulkPoly = (
        await client.query<{ id: number }>(
          `insert into data_layers (project_id, data_source_id, sublayer, sublayer_type) values ($1, $2, '1', 'raster') returning id`,
          [projectId, dynBulkSource]
        )
      ).rows[0].id;
      const bulkRaster = (
        await client.query<{ id: number }>(
          `insert into data_layers (project_id, data_source_id, sublayer, sublayer_type) values ($1, $2, '2', null) returning id`,
          [projectId, dynBulkSource]
        )
      ).rows[0].id;

      const bulkUrls: string[] = [];
      await runBackfillArcgisSpatialType(
        { dataSourceId: dynBulkSource },
        makeHelpers(client),
        {
          fetchImpl: (async (input: RequestInfo | URL) => {
            const url = String(input);
            bulkUrls.push(url);
            return jsonResponse({
              layers: [
                { id: 0, type: "Feature Layer", geometryType: "esriGeometryPoint" },
                { id: 1, type: "Feature Layer", geometryType: "esriGeometryPolygon" },
                { id: 2, type: "Raster Layer" },
              ],
            });
          }) as typeof fetch,
        }
      );
      expect(bulkUrls).toEqual([
        "https://gis.example.gov/arcgis/rest/services/Bulk/MapServer/layers?f=json",
      ]);
      const bulkRows = await client.query<{ id: number; spatial_type: string | null }>(
        `select id, spatial_type::text from data_layers where id = any($1::int[])`,
        [[bulkPt, bulkPoly, bulkRaster]]
      );
      const bulkMap = new Map(bulkRows.rows.map((r) => [r.id, r.spatial_type]));
      expect(bulkMap.get(bulkPt)).toBe("point");
      expect(bulkMap.get(bulkPoly)).toBe("polygon");
      expect(bulkMap.get(bulkRaster)).toBe("raster");

      // 3) arcgis-dynamic-mapserver fallback to /{sublayer}?f=json when /layers returns ArcGIS 400 error
      const dynFallbackSource = (
        await client.query<{ id: number }>(
          `insert into data_sources (project_id, type, url) values ($1, 'arcgis-dynamic-mapserver', 'https://gis.example.gov/arcgis/rest/services/Legacy/MapServer') returning id`,
          [projectId]
        )
      ).rows[0].id;
      const fbLayer = (
        await client.query<{ id: number }>(
          `insert into data_layers (project_id, data_source_id, sublayer, sublayer_type) values ($1, $2, '5', 'vector') returning id`,
          [projectId, dynFallbackSource]
        )
      ).rows[0].id;

      const fallbackUrls: string[] = [];
      await runBackfillArcgisSpatialType(
        { dataSourceId: dynFallbackSource },
        makeHelpers(client),
        {
          fetchImpl: (async (input: RequestInfo | URL) => {
            const url = String(input);
            fallbackUrls.push(url);
            if (url.endsWith("/layers?f=json")) {
              return jsonResponse({
                error: { code: 400, message: "Invalid URL" },
              });
            }
            if (url.endsWith("/5?f=json")) {
              return jsonResponse({
                id: 5,
                type: "Feature Layer",
                geometryType: "esriGeometryMultipoint",
              });
            }
            return jsonResponse({}, 404);
          }) as typeof fetch,
        }
      );
      expect(fallbackUrls).toEqual([
        "https://gis.example.gov/arcgis/rest/services/Legacy/MapServer/layers?f=json",
        "https://gis.example.gov/arcgis/rest/services/Legacy/MapServer/5?f=json",
      ]);
      const fbResult = await client.query<{ spatial_type: string | null }>(
        `select spatial_type::text from data_layers where id = $1`,
        [fbLayer]
      );
      expect(fbResult.rows[0].spatial_type).toBe("point");

      // 4) Error handling: 404 skips cleanly; 503 throws so Graphile retries
      const brokenSource = (
        await client.query<{ id: number }>(
          `insert into data_sources (project_id, type, url) values ($1, 'arcgis-vector', 'https://gis.example.gov/arcgis/rest/services/Dead/FeatureServer/0') returning id`,
          [projectId]
        )
      ).rows[0].id;
      const brokenLayer = (
        await client.query<{ id: number }>(
          `insert into data_layers (project_id, data_source_id) values ($1, $2) returning id`,
          [projectId, brokenSource]
        )
      ).rows[0].id;

      await expect(
        runBackfillArcgisSpatialType(
          { dataSourceId: brokenSource },
          makeHelpers(client),
          {
            fetchImpl: (async () =>
              jsonResponse({ error: { code: 404, message: "Not Found" } }, 404, "Not Found")) as typeof fetch,
          }
        )
      ).resolves.toBeUndefined();

      await expect(
        runBackfillArcgisSpatialType(
          { dataSourceId: brokenSource },
          makeHelpers(client),
          {
            fetchImpl: (async () =>
              jsonResponse(
                { error: { code: 503, message: "Service Unavailable" } },
                503,
                "Service Unavailable"
              )) as typeof fetch,
          }
        )
      ).rejects.toThrow(/transient error/i);

      const brokenCheck = await client.query<{ spatial_type: string | null }>(
        `select spatial_type::text from data_layers where id = $1`,
        [brokenLayer]
      );
      expect(brokenCheck.rows[0].spatial_type).toBeNull();
    });
  });

  async function verifyAuthoritativeSampleServerSublayers(
    fetchImpl: typeof fetch
  ) {
    await withProject(async ({ client, projectId, slug }) => {
      type ExpectedLayer = {
        layerId: number;
        stableId: string;
        expectedDb: string | null;
        expectedCatalog: string;
      };
      const expected: ExpectedLayer[] = [];

      async function addDynamicService(
        url: string,
        sublayers: Array<{
          sublayer: string;
          sublayerType: "vector" | "raster" | null;
          title: string;
          expectedDb: string | null;
          expectedCatalog: string;
        }>
      ) {
        const sourceId = (
          await client.query<{ id: number }>(
            `insert into data_sources (project_id, type, url) values ($1, 'arcgis-dynamic-mapserver', $2) returning id`,
            [projectId, url]
          )
        ).rows[0].id;
        for (const sub of sublayers) {
          const layerId = (
            await client.query<{ id: number }>(
              `insert into data_layers (project_id, data_source_id, sublayer, sublayer_type) values ($1, $2, $3, $4) returning id`,
              [projectId, sourceId, sub.sublayer, sub.sublayerType]
            )
          ).rows[0].id;
          const stableId = sid();
          await client.query(
            `
            insert into table_of_contents_items (project_id, is_draft, is_folder, data_layer_id, title, stable_id, path)
            values ($1, true, false, $2, $3, $4::text, text2ltree($4::text))
            `,
            [projectId, layerId, sub.title, stableId]
          );
          expected.push({
            layerId,
            stableId,
            expectedDb: sub.expectedDb,
            expectedCatalog: sub.expectedCatalog,
          });
        }
        return sourceId;
      }

      async function addVectorService(
        url: string,
        title: string,
        expectedDb: string | null,
        expectedCatalog: string
      ) {
        const sourceId = (
          await client.query<{ id: number }>(
            `insert into data_sources (project_id, type, url) values ($1, 'arcgis-vector', $2) returning id`,
            [projectId, url]
          )
        ).rows[0].id;
        const layerId = (
          await client.query<{ id: number }>(
            `insert into data_layers (project_id, data_source_id) values ($1, $2) returning id`,
            [projectId, sourceId]
          )
        ).rows[0].id;
        const stableId = sid();
        await client.query(
          `
          insert into table_of_contents_items (project_id, is_draft, is_folder, data_layer_id, title, stable_id, path)
          values ($1, true, false, $2, $3, $4::text, text2ltree($4::text))
          `,
          [projectId, layerId, title, stableId]
        );
        expected.push({ layerId, stableId, expectedDb, expectedCatalog });
        return sourceId;
      }

      // 1) USA/MapServer: point (0), line (1), polygon (2, 3), including a layer
      //    whose legacy sublayer_type was incorrectly set to 'raster'
      const usaSource = await addDynamicService(ESRI_SAMPLE_URLS.usaMapServer, [
        { sublayer: "0", sublayerType: "vector", title: "Cities", expectedDb: "point", expectedCatalog: "Point" },
        { sublayer: "1", sublayerType: "raster", title: "Highways", expectedDb: "line", expectedCatalog: "Line" },
        { sublayer: "2", sublayerType: null, title: "States", expectedDb: "polygon", expectedCatalog: "Polygon" },
        { sublayer: "3", sublayerType: "vector", title: "Counties", expectedDb: "polygon", expectedCatalog: "Polygon" },
      ]);

      // 2) Elevation/GlacierBay/MapServer: mixed Raster Layers (0..2) and Feature Layer contour line (3)
      const glacierSource = await addDynamicService(
        ESRI_SAMPLE_URLS.glacierBayMapServer,
        [
          { sublayer: "0", sublayerType: "raster", title: "Glacier Bay DEM", expectedDb: "raster", expectedCatalog: "Raster" },
          { sublayer: "1", sublayerType: null, title: "Glacier Bay Hillshade", expectedDb: "raster", expectedCatalog: "Raster" },
          { sublayer: "2", sublayerType: "raster", title: "Glacier Bay Slope", expectedDb: "raster", expectedCatalog: "Raster" },
          { sublayer: "3", sublayerType: "vector", title: "Glacier Bay 10m Contour", expectedDb: "line", expectedCatalog: "Line" },
        ]
      );

      // 3) Military/MapServer: nested Group Layers with point (2,3,6), line (4,8), polygon (5,9) sublayers
      const militarySource = await addDynamicService(
        ESRI_SAMPLE_URLS.militaryMapServer,
        [
          { sublayer: "2", sublayerType: "vector", title: "Units", expectedDb: "point", expectedCatalog: "Point" },
          { sublayer: "4", sublayerType: "vector", title: "C2 Military Operations Line", expectedDb: "line", expectedCatalog: "Line" },
          { sublayer: "5", sublayerType: "vector", title: "C2 Military Operations Area", expectedDb: "polygon", expectedCatalog: "Polygon" },
          { sublayer: "8", sublayerType: "vector", title: "Lansing River", expectedDb: "line", expectedCatalog: "Line" },
          { sublayer: "9", sublayerType: "vector", title: "Areas", expectedDb: "polygon", expectedCatalog: "Polygon" },
        ]
      );

      // 4) Wildfire/FeatureServer: individual arcgis-vector layers for point (0), line (1), polygon (2)
      const wildfirePt = await addVectorService(
        `${ESRI_SAMPLE_URLS.wildfireFeatureServer}/0`,
        "Wildfire Response Points",
        "point",
        "Point"
      );
      const wildfireLine = await addVectorService(
        `${ESRI_SAMPLE_URLS.wildfireFeatureServer}/1`,
        "Wildfire Response Lines",
        "line",
        "Line"
      );
      const wildfirePoly = await addVectorService(
        `${ESRI_SAMPLE_URLS.wildfireFeatureServer}/2`,
        "Wildfire Response Polygons",
        "polygon",
        "Polygon"
      );

      // 5) RiversAnnotation/MapServer: Annotation SubLayer (geometryType: null) must stay null/""
      //    even if legacy sublayer_type was 'raster'
      const annoSource = await addDynamicService(
        ESRI_SAMPLE_URLS.riversAnnotationMapServer,
        [
          { sublayer: "1", sublayerType: "raster", title: "Burn Annotation", expectedDb: null, expectedCatalog: "" },
        ]
      );

      const allSourceIds = [
        usaSource,
        glacierSource,
        militarySource,
        wildfirePt,
        wildfireLine,
        wildfirePoly,
        annoSource,
      ];

      // Run coordinator for this project and execute every enqueued per-source job
      await runBackfillArcgisSpatialType({ slug }, makeHelpers(client));

      const jobsRes = await client.query<{ payload: { dataSourceId: number } }>(
        `
        select payload
        from graphile_worker.jobs
        where queue_name = $1
          and (payload->>'dataSourceId')::int = any($2::int[])
        order by (payload->>'dataSourceId')::int
        `,
        [BACKFILL_QUEUE, allSourceIds]
      );
      expect(jobsRes.rows.map((r) => r.payload.dataSourceId)).toEqual(
        [...allSourceIds].sort((a, b) => a - b)
      );

      for (const job of jobsRes.rows) {
        await runBackfillArcgisSpatialType(job.payload, makeHelpers(client), {
          fetchImpl,
        });
      }

      // Assert DB data_layers.spatial_type for every sublayer
      const dbRes = await client.query<{ id: number; spatial_type: string | null }>(
        `select id, spatial_type::text from data_layers where id = any($1::int[])`,
        [expected.map((e) => e.layerId)]
      );
      const dbById = new Map(dbRes.rows.map((r) => [r.id, r.spatial_type]));
      for (const entry of expected) {
        expect(dbById.get(entry.layerId)).toBe(entry.expectedDb);
      }

      // Assert layer catalog "Spatial type" column for every sublayer
      const store = new PgLayerCatalogStore(client);
      const rawItems = await store.draftItems(projectId);
      const catalog = catalogRecords(
        rawItems
          .filter((i) => !i.isFolder)
          .map((i) => ({
            ...i,
            folder: "",
            accessType: i.accessType || "public",
            styleUrl: "",
            geostatsUrl: "",
            metadataUrl: "",
          }))
      );
      const catalogByStable = new Map(
        catalog.map((r) => [r["Stable ID"], r["Spatial type"]])
      );
      for (const entry of expected) {
        expect(catalogByStable.get(entry.stableId)).toBe(entry.expectedCatalog);
      }
    });
  }

  test("determines sublayer spatial types across authoritative Esri SampleServer6 service fixtures", async () => {
    const fixtureFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url in ESRI_SAMPLE_RESPONSES) {
        return jsonResponse(ESRI_SAMPLE_RESPONSES[url]);
      }
      return jsonResponse({ error: { code: 404, message: `Unmocked URL: ${url}` } }, 404, "Not Found");
    }) as typeof fetch;

    await verifyAuthoritativeSampleServerSublayers(fixtureFetch);
  });

  test("falls back to per-sublayer metadata on authoritative Esri SampleServer6 fixtures when /layers fails", async () => {
    await withProject(async ({ client, projectId }) => {
      const sourceId = (
        await client.query<{ id: number }>(
          `insert into data_sources (project_id, type, url) values ($1, 'arcgis-dynamic-mapserver', $2) returning id`,
          [projectId, ESRI_SAMPLE_URLS.glacierBayMapServer]
        )
      ).rows[0].id;
      const demLayer = (
        await client.query<{ id: number }>(
          `insert into data_layers (project_id, data_source_id, sublayer, sublayer_type) values ($1, $2, '0', null) returning id`,
          [projectId, sourceId]
        )
      ).rows[0].id;
      const contourLayer = (
        await client.query<{ id: number }>(
          `insert into data_layers (project_id, data_source_id, sublayer, sublayer_type) values ($1, $2, '3', 'raster') returning id`,
          [projectId, sourceId]
        )
      ).rows[0].id;

      const requested: string[] = [];
      const fallbackFetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        requested.push(url);
        if (url.endsWith("/layers?f=json")) {
          return jsonResponse({ error: { code: 400, message: "Invalid URL" } });
        }
        if (url in ESRI_SAMPLE_RESPONSES) {
          return jsonResponse(ESRI_SAMPLE_RESPONSES[url]);
        }
        return jsonResponse({ error: { code: 404, message: "Not Found" } }, 404, "Not Found");
      }) as typeof fetch;

      await runBackfillArcgisSpatialType(
        { dataSourceId: sourceId },
        makeHelpers(client),
        { fetchImpl: fallbackFetch }
      );

      expect(requested).toEqual([
        `${ESRI_SAMPLE_URLS.glacierBayMapServer}/layers?f=json`,
        `${ESRI_SAMPLE_URLS.glacierBayMapServer}/0?f=json`,
        `${ESRI_SAMPLE_URLS.glacierBayMapServer}/3?f=json`,
      ]);

      const rows = await client.query<{ id: number; spatial_type: string | null }>(
        `select id, spatial_type::text from data_layers where id = any($1::int[])`,
        [[demLayer, contourLayer]]
      );
      const byId = new Map(rows.rows.map((r) => [r.id, r.spatial_type]));
      expect(byId.get(demLayer)).toBe("raster");
      expect(byId.get(contourLayer)).toBe("line");
    });
  });

  const liveTest = process.env.RUN_LIVE_ESRI_TESTS === "1" ? test : test.skip;
  liveTest(
    "live Esri SampleServer6 verification of sublayer spatial types",
    async () => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const nodeFetch = require("node-fetch");
      const liveFetch = (typeof globalThis.fetch === "function"
        ? globalThis.fetch
        : nodeFetch) as typeof fetch;
      await verifyAuthoritativeSampleServerSublayers(liveFetch);
    },
    30_000
  );
});
