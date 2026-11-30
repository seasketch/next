import { Helpers } from "graphile-worker";
import { PoolClient } from "pg";

export type SpatialTypeValue = "point" | "line" | "polygon" | "raster";

export const BACKFILL_QUEUE = "arcgis_spatial_type_backfill";

const DEFAULT_FETCH_TIMEOUT_MS = 15_000;
const ARCGIS_SOURCE_TYPES = [
  "arcgis-vector",
  "arcgis-dynamic-mapserver",
  "arcgis-raster-tiles",
] as const;

type ArcgisSourceType = (typeof ARCGIS_SOURCE_TYPES)[number];

type CoordinatorPayload = {
  mode: "coordinator";
  projectId?: number;
  slug?: string;
  force: boolean;
};

type SingleSourcePayload = {
  mode: "source";
  dataSourceId: number;
  force: boolean;
};

type ParsedPayload = CoordinatorPayload | SingleSourcePayload;

type DataSourceRow = {
  id: number;
  type: string;
  url: string | null;
  query_parameters: unknown;
};

type DataLayerRow = {
  id: number;
  sublayer: string | null;
  sublayer_type: string | null;
  spatial_type: SpatialTypeValue | null;
};

type FetchResult =
  | { ok: true; data: unknown }
  | { ok: false; retryable: boolean; reason: string };

export type BackfillArcgisSpatialTypeOptions = {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isArcgisSourceType(value: string): value is ArcgisSourceType {
  return (ARCGIS_SOURCE_TYPES as readonly string[]).includes(value);
}

function parsePositiveInt(value: unknown, fieldName: string): number {
  const num =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
      ? Number(value)
      : NaN;
  if (!Number.isInteger(num) || num < 1) {
    throw new Error(
      `backfillArcgisSpatialType: ${fieldName} must be a positive integer`
    );
  }
  return num;
}

function parsePayload(payload: unknown): ParsedPayload {
  if (payload === null || payload === undefined) {
    return { mode: "coordinator", force: false };
  }
  if (!isRecord(payload)) {
    throw new Error("backfillArcgisSpatialType: payload must be an object");
  }
  const force = payload.force === true;
  if ("dataSourceId" in payload && payload.dataSourceId !== undefined && payload.dataSourceId !== null) {
    return {
      mode: "source",
      dataSourceId: parsePositiveInt(payload.dataSourceId, "dataSourceId"),
      force,
    };
  }
  const projectId =
    "projectId" in payload && payload.projectId !== undefined && payload.projectId !== null
      ? parsePositiveInt(payload.projectId, "projectId")
      : undefined;
  const slug =
    "slug" in payload && typeof payload.slug === "string" && payload.slug.trim() !== ""
      ? payload.slug.trim()
      : undefined;
  if (projectId !== undefined && slug !== undefined) {
    throw new Error(
      "backfillArcgisSpatialType: specify either projectId or slug, not both"
    );
  }
  return { mode: "coordinator", projectId, slug, force };
}

export function esriLayerMetadataToSpatialType(
  metadata: unknown
): SpatialTypeValue | null {
  if (!isRecord(metadata)) {
    return null;
  }
  const geometryType =
    typeof metadata.geometryType === "string" ? metadata.geometryType : null;
  switch (geometryType) {
    case "esriGeometryPoint":
    case "esriGeometryMultipoint":
      return "point";
    case "esriGeometryPolyline":
      return "line";
    case "esriGeometryPolygon":
    case "esriGeometryEnvelope":
      return "polygon";
    default:
      break;
  }
  if (
    metadata.type === "Raster Layer" ||
    metadata.type === "Mosaic Layer"
  ) {
    return "raster";
  }
  return null;
}

export function buildArcgisMetadataUrl(
  rawUrl: string,
  suffixPath?: string,
  queryParameters?: unknown
): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return null;
  }
  const trimmedPath = url.pathname.replace(/\/+$/, "");
  if (suffixPath) {
    const cleanSuffix = suffixPath.replace(/^\/+/, "");
    url.pathname = `${trimmedPath}/${cleanSuffix}`;
  } else {
    url.pathname = trimmedPath || "/";
  }
  if (isRecord(queryParameters)) {
    for (const [key, val] of Object.entries(queryParameters)) {
      if (
        val !== null &&
        val !== undefined &&
        (typeof val === "string" ||
          typeof val === "number" ||
          typeof val === "boolean")
      ) {
        if (!url.searchParams.has(key)) {
          url.searchParams.set(key, String(val));
        }
      }
    }
  }
  url.searchParams.set("f", "json");
  return url.toString();
}

function arcgisJsonError(
  data: unknown
): { code: number | null; message: string } | null {
  if (!isRecord(data) || !isRecord(data.error)) {
    return null;
  }
  const code =
    typeof data.error.code === "number" && Number.isFinite(data.error.code)
      ? data.error.code
      : null;
  const message =
    typeof data.error.message === "string"
      ? data.error.message
      : "ArcGIS REST error";
  return { code, message };
}

async function fetchArcgisJson(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<FetchResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) {
      const retryable =
        response.status === 408 ||
        response.status === 429 ||
        response.status >= 500;
      return {
        ok: false,
        retryable,
        reason: `HTTP ${response.status} ${response.statusText}`.trim(),
      };
    }
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      return {
        ok: false,
        retryable: false,
        reason: "Response was not valid JSON",
      };
    }
    const err = arcgisJsonError(data);
    if (err) {
      const retryable = err.code !== null && err.code >= 500 && err.code < 600;
      return {
        ok: false,
        retryable,
        reason: `ArcGIS error${err.code !== null ? ` ${err.code}` : ""}: ${
          err.message
        }`,
      };
    }
    return { ok: true, data };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : String(error ?? "fetch failed");
    return { ok: false, retryable: true, reason: message };
  } finally {
    clearTimeout(timer);
  }
}

async function withDeferredTocHasChanges<T>(
  client: PoolClient,
  fn: () => Promise<T>
): Promise<T> {
  await client.query(
    `select set_config('seasketch.defer_toc_has_changes', 'true', false)`
  );
  try {
    return await fn();
  } finally {
    await client
      .query(
        `select set_config('seasketch.defer_toc_has_changes', 'false', false)`
      )
      .catch(() => {});
  }
}

async function runCoordinator(
  client: PoolClient,
  payload: CoordinatorPayload,
  helpers: Helpers
): Promise<void> {
  let scopedProjectId: number | null = payload.projectId ?? null;
  if (payload.slug !== undefined) {
    const projectRes = await client.query<{ id: number }>(
      `select id from projects where slug = $1 and is_deleted = false`,
      [payload.slug]
    );
    if (projectRes.rows.length === 0) {
      helpers.logger.info(
        `backfillArcgisSpatialType: project slug "${payload.slug}" not found; skipping`
      );
      return;
    }
    scopedProjectId = projectRes.rows[0].id;
  }

  const directRasterUpdated = await withDeferredTocHasChanges(client, async () => {
    const res = await client.query<{ id: number }>(
      `
      update data_layers dl
      set spatial_type = 'raster'::spatial_type
      from data_sources ds
      where dl.data_source_id = ds.id
        and ($1::int is null or dl.project_id = $1)
        and ($2::boolean or dl.spatial_type is null)
        and (
          ds.type = 'arcgis-raster-tiles'
          or (ds.type = 'arcgis-dynamic-mapserver' and dl.sublayer_type = 'raster')
        )
        and dl.spatial_type is distinct from 'raster'::spatial_type
      returning dl.id
      `,
      [scopedProjectId, payload.force]
    );
    return res.rowCount ?? res.rows.length;
  });

  const enqueueRes = await client.query<{ enqueued: number }>(
    `
    with pending_sources as (
      select distinct ds.id
      from data_sources ds
      join data_layers dl on dl.data_source_id = ds.id
      where ds.type in ('arcgis-vector', 'arcgis-dynamic-mapserver')
        and ds.url is not null
        and btrim(ds.url) <> ''
        and ($1::int is null or dl.project_id = $1)
        and ($2::boolean or dl.spatial_type is null)
    ),
    enqueued as (
      select graphile_worker.add_job(
        'backfillArcgisSpatialType',
        case
          when $2::boolean then json_build_object('dataSourceId', id, 'force', true)
          else json_build_object('dataSourceId', id)
        end,
        queue_name := $3::text,
        max_attempts := 2,
        job_key := 'backfillArcgisSpatialType:' || id::text,
        priority := 10
      )
      from pending_sources
    )
    select count(*)::int as enqueued from enqueued
    `,
    [scopedProjectId, payload.force, BACKFILL_QUEUE]
  );

  const enqueued = enqueueRes.rows[0]?.enqueued ?? 0;
  helpers.logger.info(
    `backfillArcgisSpatialType: updated ${directRasterUpdated} raster layer(s) in SQL and enqueued ${enqueued} source job(s) on queue ${BACKFILL_QUEUE}`
  );
}

async function processDataSource(
  client: PoolClient,
  payload: SingleSourcePayload,
  helpers: Helpers,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<void> {
  const sourceRes = await client.query<DataSourceRow>(
    `select id, type::text as type, url, query_parameters from data_sources where id = $1`,
    [payload.dataSourceId]
  );
  if (sourceRes.rows.length === 0) {
    helpers.logger.info(
      `backfillArcgisSpatialType: data source ${payload.dataSourceId} not found; skipping`
    );
    return;
  }
  const source = sourceRes.rows[0];
  if (!isArcgisSourceType(source.type)) {
    helpers.logger.info(
      `backfillArcgisSpatialType: data source ${source.id} has non-ArcGIS type "${source.type}"; skipping`
    );
    return;
  }

  const layersRes = await client.query<DataLayerRow>(
    `
    select id, sublayer, sublayer_type::text as sublayer_type, spatial_type::text as spatial_type
    from data_layers
    where data_source_id = $1
      and ($2::boolean or spatial_type is null)
    order by id
    `,
    [source.id, payload.force]
  );
  if (layersRes.rows.length === 0) {
    helpers.logger.info(
      `backfillArcgisSpatialType: data source ${source.id} has no layers needing spatial_type; skipping`
    );
    return;
  }

  const updates = new Map<number, SpatialTypeValue>();

  if (source.type === "arcgis-raster-tiles") {
    for (const layer of layersRes.rows) {
      updates.set(layer.id, "raster");
    }
  } else if (source.type === "arcgis-vector") {
    if (!source.url || !source.url.trim()) {
      helpers.logger.warn(
        `backfillArcgisSpatialType: data source ${source.id} (${source.type}) has no url; skipping`
      );
      return;
    }
    const metadataUrl = buildArcgisMetadataUrl(
      source.url,
      undefined,
      source.query_parameters
    );
    if (!metadataUrl) {
      helpers.logger.warn(
        `backfillArcgisSpatialType: data source ${source.id} has invalid url "${source.url}"; skipping`
      );
      return;
    }
    const result = await fetchArcgisJson(metadataUrl, fetchImpl, timeoutMs);
    if (!result.ok) {
      if (result.retryable) {
        throw new Error(
          `backfillArcgisSpatialType: transient error fetching ${metadataUrl}: ${result.reason}`
        );
      }
      helpers.logger.warn(
        `backfillArcgisSpatialType: skipping data source ${source.id} (${metadataUrl}): ${result.reason}`
      );
      return;
    }
    const resolved = esriLayerMetadataToSpatialType(result.data);
    if (!resolved) {
      helpers.logger.warn(
        `backfillArcgisSpatialType: could not determine spatial_type for data source ${source.id} (${metadataUrl})`
      );
      return;
    }
    for (const layer of layersRes.rows) {
      updates.set(layer.id, resolved);
    }
  } else if (source.type === "arcgis-dynamic-mapserver") {
    const remaining: DataLayerRow[] = [];
    for (const layer of layersRes.rows) {
      if (layer.sublayer_type === "raster") {
        updates.set(layer.id, "raster");
      } else if (layer.sublayer !== null && layer.sublayer.trim() !== "") {
        remaining.push(layer);
      }
    }

    if (remaining.length > 0) {
      if (!source.url || !source.url.trim()) {
        helpers.logger.warn(
          `backfillArcgisSpatialType: data source ${source.id} (${source.type}) has no url; skipping sublayer lookup`
        );
      } else {
        const sublayerTypes = new Map<string, SpatialTypeValue>();
        const layersUrl = buildArcgisMetadataUrl(
          source.url,
          "layers",
          source.query_parameters
        );

        if (layersUrl) {
          const bulkResult = await fetchArcgisJson(
            layersUrl,
            fetchImpl,
            timeoutMs
          );
          if (bulkResult.ok) {
            if (isRecord(bulkResult.data) && Array.isArray(bulkResult.data.layers)) {
              for (const entry of bulkResult.data.layers) {
                if (isRecord(entry) && (typeof entry.id === "number" || typeof entry.id === "string")) {
                  const mapped = esriLayerMetadataToSpatialType(entry);
                  if (mapped) {
                    sublayerTypes.set(String(entry.id), mapped);
                  }
                }
              }
            }
          } else if (bulkResult.retryable) {
            throw new Error(
              `backfillArcgisSpatialType: transient error fetching ${layersUrl}: ${bulkResult.reason}`
            );
          } else {
            helpers.logger.info(
              `backfillArcgisSpatialType: /layers failed for data source ${source.id} (${bulkResult.reason}); falling back to per-sublayer requests`
            );
          }
        }

        const unresolvedSublayers = Array.from(
          new Set(
            remaining
              .map((l) => l.sublayer!.trim())
              .filter((sub) => !sublayerTypes.has(sub))
          )
        );

        let retryableError: string | null = null;
        for (const sub of unresolvedSublayers) {
          const subUrl = buildArcgisMetadataUrl(
            source.url,
            sub,
            source.query_parameters
          );
          if (!subUrl) {
            continue;
          }
          const subResult = await fetchArcgisJson(subUrl, fetchImpl, timeoutMs);
          if (subResult.ok) {
            const mapped = esriLayerMetadataToSpatialType(subResult.data);
            if (mapped) {
              sublayerTypes.set(sub, mapped);
            }
          } else if (subResult.retryable) {
            retryableError = `transient error fetching ${subUrl}: ${subResult.reason}`;
          } else {
            helpers.logger.warn(
              `backfillArcgisSpatialType: skipping data source ${source.id} sublayer ${sub} (${subUrl}): ${subResult.reason}`
            );
          }
        }

        for (const layer of remaining) {
          const mapped = sublayerTypes.get(layer.sublayer!.trim());
          if (mapped) {
            updates.set(layer.id, mapped);
          }
        }

        if (updates.size > 0) {
          await applyLayerUpdates(client, updates);
        }

        if (retryableError) {
          throw new Error(`backfillArcgisSpatialType: ${retryableError}`);
        }
        helpers.logger.info(
          `backfillArcgisSpatialType: updated ${updates.size}/${layersRes.rows.length} layer(s) for data source ${source.id}`
        );
        return;
      }
    }
  }

  if (updates.size > 0) {
    await applyLayerUpdates(client, updates);
  }
  helpers.logger.info(
    `backfillArcgisSpatialType: updated ${updates.size}/${layersRes.rows.length} layer(s) for data source ${source.id}`
  );
}

async function applyLayerUpdates(
  client: PoolClient,
  updates: Map<number, SpatialTypeValue>
): Promise<void> {
  const ids: number[] = [];
  const types: SpatialTypeValue[] = [];
  for (const [id, spatialType] of updates.entries()) {
    ids.push(id);
    types.push(spatialType);
  }
  await withDeferredTocHasChanges(client, async () => {
    await client.query(
      `
      update data_layers dl
      set spatial_type = v.spatial_type::spatial_type
      from unnest($1::int[], $2::text[]) as v(id, spatial_type)
      where dl.id = v.id
        and dl.spatial_type is distinct from v.spatial_type::spatial_type
      `,
      [ids, types]
    );
  });
}

export async function runBackfillArcgisSpatialType(
  payload: unknown,
  helpers: Helpers,
  options: BackfillArcgisSpatialTypeOptions = {}
): Promise<void> {
  const parsed = parsePayload(payload);
  const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;

  await helpers.withPgClient(async (client) => {
    if (parsed.mode === "coordinator") {
      await runCoordinator(client, parsed, helpers);
    } else {
      const fetchImpl = options.fetchImpl ?? globalThis.fetch;
      await processDataSource(client, parsed, helpers, fetchImpl, timeoutMs);
    }
  });
}

/**
 * Manually-triggered Graphile Worker backfill job that populates
 * `data_layers.spatial_type` for existing ArcGIS services (`arcgis-vector`,
 * `arcgis-dynamic-mapserver`, and `arcgis-raster-tiles`).
 *
 * ## Modes
 *
 * 1. **Coordinator mode** (`{}`, `{ projectId }`, or `{ slug }`):
 *    - Immediately sets `spatial_type = 'raster'` in SQL for
 *      `arcgis-raster-tiles` sources and `arcgis-dynamic-mapserver` layers with
 *      `sublayer_type = 'raster'`.
 *    - Enqueues one per-source `backfillArcgisSpatialType` job
 *      (`{ dataSourceId }`) onto queue `arcgis_spatial_type_backfill` for each
 *      remaining ArcGIS data source that still has `data_layers` with
 *      `spatial_type IS NULL`.
 *
 * 2. **Single-source mode** (`{ dataSourceId }`):
 *    - Queries the ArcGIS REST metadata (`?f=json`, or `/layers?f=json` with
 *      per-sublayer `/{sublayer}?f=json` fallback for dynamic mapservers) and
 *      updates matching `data_layers.spatial_type` rows.
 *
 * Pass `"force": true` to re-evaluate layers that already have `spatial_type`
 * set.
 *
 * ## Triggering from `psql`
 *
 * Backfill all projects:
 *
 * ```sql
 * SELECT graphile_worker.add_job(
 *   'backfillArcgisSpatialType',
 *   '{}'::json,
 *   job_key := 'backfillArcgisSpatialType',
 *   max_attempts := 1
 * );
 * ```
 *
 * Backfill a single project by slug or id:
 *
 * ```sql
 * SELECT graphile_worker.add_job(
 *   'backfillArcgisSpatialType',
 *   json_build_object('slug', 'my-project'),
 *   job_key := 'backfillArcgisSpatialType:slug:my-project',
 *   max_attempts := 1
 * );
 * ```
 *
 * Backfill a single data source directly:
 *
 * ```sql
 * SELECT graphile_worker.add_job(
 *   'backfillArcgisSpatialType',
 *   json_build_object('dataSourceId', 12345),
 *   queue_name := 'arcgis_spatial_type_backfill',
 *   job_key := 'backfillArcgisSpatialType:12345',
 *   max_attempts := 2
 * );
 * ```
 *
 * ## Monitoring & cancellation
 *
 * Progress:
 *
 * ```sql
 * SELECT
 *   count(*) FILTER (WHERE locked_at IS NULL AND attempts < max_attempts) AS queued,
 *   count(*) FILTER (WHERE locked_at IS NOT NULL) AS running,
 *   count(*) FILTER (WHERE attempts >= max_attempts) AS failed
 * FROM graphile_worker.jobs
 * WHERE queue_name = 'arcgis_spatial_type_backfill';
 * ```
 *
 * Stop pending jobs that have not started:
 *
 * ```sql
 * DELETE FROM graphile_worker.jobs
 * WHERE queue_name = 'arcgis_spatial_type_backfill'
 *   AND locked_at IS NULL;
 * ```
 */
export default async function backfillArcgisSpatialType(
  payload: unknown,
  helpers: Helpers
): Promise<void> {
  await runBackfillArcgisSpatialType(payload, helpers);
}
