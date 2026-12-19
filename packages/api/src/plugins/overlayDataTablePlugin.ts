import { makeExtendSchemaPlugin, gql } from "graphile-utils";
import AWS from "aws-sdk";
import { isOrganismInfo } from "@seasketch/geostats-types";
import {
  AuthoringCoverageRequest,
  ExcludedSourceRowsRequest,
  isDataTableV2Config,
  isExclusionRule,
  ReplicateSpotChecksRequest,
  TimelineResolution,
} from "@seasketch/data-tables";
import { storageClientV2 } from "../storage/client";
import { replaceUrlFileName } from "../storage/urls";

export const DATA_TABLE_UPLOAD_PRESIGNED_URL_TTL = 60 * 120;

const VALID_TIMELINE_RESOLUTIONS: readonly TimelineResolution[] = [
  "year",
  "quarter",
  "month",
  "week",
  "day",
];

const lambdaClient = new AWS.Lambda({
  region: process.env.AWS_REGION || "us-west-2",
  httpOptions: { timeout: 60000 * 2 },
});

function extractRemoteKey(remote: string | null | undefined): string | null {
  if (!remote) return null;
  const trimmed = remote.trim();
  const key = trimmed.replace(/^(?:r2|s3):\/\/[^/]+\//, "").replace(/\/+$/, "");
  if (!key || key === trimmed) return null;
  return key;
}

function uploadsOrigin(fallbackUrl?: string | null): string {
  const configured = process.env.UPLOADS_BASE_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, "");
  }
  if (fallbackUrl) {
    try {
      return new URL(fallbackUrl).origin;
    } catch {
      // fall through
    }
  }
  return "https://uploads.seasketch.org";
}

function v2DerivedPrefix(table: {
  derivedProductVersion?: number | null;
  derivedProductRemote?: string | null;
  parquetUrl?: string | null;
}): { origin: string; key: string; baseUrl: string } | null {
  if (
    typeof table.derivedProductVersion !== "number" ||
    table.derivedProductVersion < 2
  ) {
    return null;
  }
  const key = extractRemoteKey(table.derivedProductRemote);
  if (!key) return null;
  const origin = uploadsOrigin(table.parquetUrl);
  return { origin, key, baseUrl: `${origin}/${key}` };
}

function tableDirectory(parquetUrl: string | null | undefined): string | null {
  if (!parquetUrl) return null;
  let url: URL;
  try {
    url = new URL(parquetUrl);
  } catch {
    return null;
  }
  if (!url.pathname.endsWith("/data.parquet")) return null;
  return url.pathname.slice(0, -"/data.parquet".length);
}

function queryUrl(parquetUrl: string | null | undefined): string | null {
  const directory = tableDirectory(parquetUrl);
  if (!directory || !parquetUrl) return null;
  const url = new URL(parquetUrl);
  url.pathname = `${directory}/query`;
  url.search = "";
  return url.toString();
}

function orgQueryUrl(parquetUrl: string | null | undefined): string | null {
  const directory = tableDirectory(parquetUrl);
  if (!directory || !parquetUrl) return null;
  const url = new URL(parquetUrl);
  const tablePath = directory.replace(/^\//, "");
  url.pathname = "/orgQuery";
  url.search = "";
  url.searchParams.set("tables", tablePath);
  return url.toString();
}

function temporalPreviewUrl(
  parquetUrl: string | null | undefined
): string | null {
  const directory = tableDirectory(parquetUrl);
  if (!directory || !parquetUrl) return null;
  const url = new URL(parquetUrl);
  url.pathname = `${directory}/temporal-preview`;
  url.search = "";
  return url.toString();
}

function siblingUrl(
  parquetUrl: string | null | undefined,
  filename: string
): string | null {
  if (!tableDirectory(parquetUrl) || !parquetUrl) return null;
  return replaceUrlFileName(parquetUrl, filename);
}

function isSafeFilename(filename: string | null | undefined): filename is string {
  if (!filename) return false;
  const trimmed = filename.trim();
  if (
    !trimmed ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("..") ||
    /[\\/\x00-\x1f\x7f]/.test(trimmed)
  ) {
    return false;
  }
  return true;
}

function originalCsvUrl(table: {
  sourceParquetRemote?: string | null;
  sourceCsvFilename?: string | null;
  parquetUrl?: string | null;
}): string | null {
  if (!isSafeFilename(table.sourceCsvFilename)) return null;
  const key = extractRemoteKey(table.sourceParquetRemote);
  if (!key || !key.endsWith("/source.parquet")) return null;
  const filename = table.sourceCsvFilename.trim();
  const origin = uploadsOrigin(table.parquetUrl);
  const isVersionedSourceLayout = /\/sources\/[^/]+\/source\.parquet$/.test(
    `/${key}`
  );
  const csvKey = key.replace(
    /\/source\.parquet$/,
    `/${isVersionedSourceLayout ? "original.csv" : encodeURIComponent(filename)}`
  );
  const url = new URL(`${origin}/${csvKey}`);
  url.searchParams.set("download", filename);
  return url.toString();
}

function sourceRowsUrl(table: {
  sourceParquetRemote?: string | null;
  parquetUrl?: string | null;
}): string | null {
  const key = extractRemoteKey(table.sourceParquetRemote);
  if (!key || !key.endsWith("/source.parquet")) return null;
  const origin = uploadsOrigin(table.parquetUrl);
  const endpointKey = key.replace(/\/source\.parquet$/, "/source-rows");
  return `${origin}/${endpointKey}`;
}

function taxonProductPrefix(table: {
  taxonProductRemote?: string | null;
  parquetUrl?: string | null;
}): { origin: string; key: string; baseUrl: string } | null {
  const key = extractRemoteKey(table.taxonProductRemote);
  if (!key) return null;
  const origin = uploadsOrigin(table.parquetUrl);
  return { origin, key, baseUrl: `${origin}/${key}` };
}

function taxonSourceCsvUrl(table: {
  taxonSourceCsvRemote?: string | null;
  taxonSourceFilename?: string | null;
  parquetUrl?: string | null;
}): string | null {
  const key = extractRemoteKey(table.taxonSourceCsvRemote);
  if (!key) return null;
  const origin = uploadsOrigin(table.parquetUrl);
  const url = new URL(`${origin}/${key}`);
  if (isSafeFilename(table.taxonSourceFilename)) {
    url.searchParams.set("download", table.taxonSourceFilename.trim());
  }
  return url.toString();
}

function tableHasOrganism(table: { organism?: unknown }): boolean {
  const value = table.organism;
  if (typeof value === "string") {
    try {
      return isOrganismInfo(JSON.parse(value));
    } catch {
      return false;
    }
  }
  return isOrganismInfo(value);
}

async function invokeDataTablesSyncLambda(
  payload:
    | (AuthoringCoverageRequest & {
        action: "authoringCoverage";
        tableId: number;
        stableId: string;
      })
    | (ReplicateSpotChecksRequest & {
        action: "replicateSpotChecks";
        tableId: number;
        stableId: string;
      })
    | (ExcludedSourceRowsRequest & {
        action: "excludedSourceRows";
        tableId: number;
        stableId: string;
      })
): Promise<unknown> {
  if (process.env.DATA_TABLES_LAMBDA_DEV_HANDLER) {
    const response = await fetch(process.env.DATA_TABLES_LAMBDA_DEV_HANDLER, {
      method: "POST",
      body: JSON.stringify(payload),
      headers: { "Content-Type": "application/json" },
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(
        `Data tables dev handler HTTP ${response.status}: ${text.slice(0, 500)}`
      );
    }
    const data = JSON.parse(text);
    if (data && typeof data === "object" && "error" in data && data.error) {
      throw new Error(String(data.error));
    }
    return data;
  }

  if (process.env.DATA_TABLES_HANDLER_LAMBDA_ARN) {
    const res = await lambdaClient
      .invoke({
        InvocationType: "RequestResponse",
        FunctionName: process.env.DATA_TABLES_HANDLER_LAMBDA_ARN,
        Payload: JSON.stringify(payload),
      })
      .promise();
    const raw =
      typeof res.Payload === "string"
        ? res.Payload
        : res.Payload
        ? Buffer.from(res.Payload as Uint8Array).toString("utf8")
        : "";
    if (res.FunctionError) {
      throw new Error(
        `DataTablesHandler ${payload.action} error: ${raw.slice(0, 500)}`
      );
    }
    if (!raw) {
      throw new Error("DataTablesHandler returned an empty response");
    }
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      "error" in parsed &&
      parsed.error
    ) {
      throw new Error(String(parsed.error));
    }
    return parsed;
  }

  throw new Error(
    "Neither DATA_TABLES_HANDLER_LAMBDA_ARN nor DATA_TABLES_LAMBDA_DEV_HANDLER are defined."
  );
}

export const overlayDataTableUrlResolvers = {
  parquetUrl: (table: { parquetUrl?: string | null }) =>
    table.parquetUrl || null,
  columnStatsUrl: (table: {
    derivedProductVersion?: number | null;
    derivedProductRemote?: string | null;
    parquetUrl?: string | null;
  }) => {
    const v2 = v2DerivedPrefix(table);
    if (v2) return `${v2.baseUrl}/column-stats.json`;
    return table.parquetUrl
      ? replaceUrlFileName(table.parquetUrl, "column-stats.json")
      : null;
  },
  queryUrl: (table: { parquetUrl?: string | null }) =>
    queryUrl(table.parquetUrl),
  queryV2Url: (table: {
    derivedProductVersion?: number | null;
    derivedProductRemote?: string | null;
    parquetUrl?: string | null;
  }) => {
    const v2 = v2DerivedPrefix(table);
    return v2 ? `${v2.baseUrl}/query` : null;
  },
  diagnosticsUrl: (table: {
    derivedProductVersion?: number | null;
    derivedProductRemote?: string | null;
    parquetUrl?: string | null;
  }) => {
    const v2 = v2DerivedPrefix(table);
    return v2 ? `${v2.baseUrl}/diagnostics.json` : null;
  },
  orgQueryUrl: (table: {
    derivedProductVersion?: number | null;
    derivedProductRemote?: string | null;
    taxonProductRemote?: string | null;
    parquetUrl?: string | null;
    organism?: unknown;
  }) => {
    if (!tableHasOrganism(table)) return null;
    const taxon = taxonProductPrefix(table);
    if (taxon) {
      const url = new URL(`${taxon.origin}/orgQuery`);
      url.searchParams.set("tables", taxon.key);
      return url.toString();
    }
    const v2 = v2DerivedPrefix(table);
    if (v2) {
      const url = new URL(`${v2.origin}/orgQuery`);
      url.searchParams.set("tables", v2.key);
      return url.toString();
    }
    return orgQueryUrl(table.parquetUrl);
  },
  temporalPreviewUrl: (table: { parquetUrl?: string | null }) =>
    temporalPreviewUrl(table.parquetUrl),
  organismCatalogUrl: (table: {
    derivedProductVersion?: number | null;
    derivedProductRemote?: string | null;
    taxonProductRemote?: string | null;
    parquetUrl?: string | null;
    organism?: unknown;
  }) => {
    if (!tableHasOrganism(table)) return null;
    const taxon = taxonProductPrefix(table);
    if (taxon) return `${taxon.baseUrl}/organism-catalog.parquet`;
    const v2 = v2DerivedPrefix(table);
    if (v2) return `${v2.baseUrl}/organism-catalog.parquet`;
    return siblingUrl(table.parquetUrl, "organism-catalog.parquet");
  },
  organismPreviewUrl: (table: {
    derivedProductVersion?: number | null;
    derivedProductRemote?: string | null;
    taxonProductRemote?: string | null;
    parquetUrl?: string | null;
    organism?: unknown;
  }) => {
    if (!tableHasOrganism(table)) return null;
    const taxon = taxonProductPrefix(table);
    if (taxon) return `${taxon.baseUrl}/organism-preview.json`;
    const v2 = v2DerivedPrefix(table);
    if (v2) return `${v2.baseUrl}/organism-preview.json`;
    return siblingUrl(table.parquetUrl, "organism-preview.json");
  },
  taxonSourceCsvUrl: (table: {
    taxonSourceCsvRemote?: string | null;
    taxonSourceFilename?: string | null;
    parquetUrl?: string | null;
  }) => taxonSourceCsvUrl(table),
  originalCsvUrl: (table: {
    sourceParquetRemote?: string | null;
    sourceCsvFilename?: string | null;
    parquetUrl?: string | null;
  }) => originalCsvUrl(table),
  sourceRowsUrl: (table: {
    sourceParquetRemote?: string | null;
    parquetUrl?: string | null;
  }) => sourceRowsUrl(table),
};

const OverlayDataTablePlugin = makeExtendSchemaPlugin(() => ({
  typeDefs: gql`
    extend type OverlayDataTable {
      parquetUrl: String @requires(columns: ["parquet_url"])
      columnStatsUrl: String
        @requires(
          columns: [
            "derived_product_version"
            "derived_product_remote"
            "parquet_url"
          ]
        )
      queryUrl: String @requires(columns: ["parquet_url"])
      queryV2Url: String
        @requires(
          columns: [
            "derived_product_version"
            "derived_product_remote"
            "parquet_url"
          ]
        )
      diagnosticsUrl: String
        @requires(
          columns: [
            "derived_product_version"
            "derived_product_remote"
            "parquet_url"
          ]
        )
      orgQueryUrl: String
        @requires(
          columns: [
            "derived_product_version"
            "derived_product_remote"
            "taxon_product_remote"
            "parquet_url"
            "organism"
          ]
        )
      temporalPreviewUrl: String @requires(columns: ["parquet_url"])
      organismCatalogUrl: String
        @requires(
          columns: [
            "derived_product_version"
            "derived_product_remote"
            "taxon_product_remote"
            "parquet_url"
            "organism"
          ]
        )
      organismPreviewUrl: String
        @requires(
          columns: [
            "derived_product_version"
            "derived_product_remote"
            "taxon_product_remote"
            "parquet_url"
            "organism"
          ]
        )
      taxonSourceCsvUrl: String
        @requires(
          columns: [
            "taxon_source_csv_remote"
            "taxon_source_filename"
            "parquet_url"
          ]
        )
      originalCsvUrl: String
        @requires(
          columns: [
            "source_parquet_remote"
            "source_csv_filename"
            "parquet_url"
          ]
        )
      sourceRowsUrl: String
        @requires(
          columns: [
            "source_parquet_remote"
            "parquet_url"
          ]
        )
    }

    extend type OverlayDataTableUpload {
      presignedUploadUrl: String
        @requires(columns: ["id", "filename", "contentType"])
    }

    extend type Query {
      """
      Admin-only authoring preview. Runs a synchronous, read-only DuckDB
      coverage summary against the draft table's source.parquet for a proposed
      v2 configuration without writing to Postgres or R2.
      """
      previewOverlayDataTableCoverage(
        tableId: Int!
        config: JSON!
        preferredResolution: String
        maxTimelineColumns: Int
        siteMatrixDimensionColumn: String
      ): JSON
      """
      Admin-only paged lookup of all multi-row replicate groups (transects with
      >1 row per subject, or >1 row overall when no subject column is set)
      against the draft table's source.parquet for a proposed v2 configuration.
      """
      overlayDataTableReplicateSpotChecks(
        tableId: Int!
        config: JSON!
        offset: Int
        limit: Int
        search: String
      ): JSON
      """
      Admin-only paged lookup of source rows matched by row-exclusion rules.
      Scans the draft table's source.parquet on demand. Matching row ordinals
      are not written into diagnostics.json.
      """
      overlayDataTableExcludedRows(
        tableId: Int!
        rules: JSON!
        offset: Int
        limit: Int
      ): JSON
    }
  `,
  resolvers: {
    OverlayDataTable: overlayDataTableUrlResolvers,
    OverlayDataTableUpload: {
      presignedUploadUrl: async (upload) => {
        const bucket = process.env.SPATIAL_UPLOADS_BUCKET;
        return storageClientV2().getSignedUrlPromise("putObject", {
          Bucket: bucket,
          Key: `${upload.id}/${upload.filename}`,
          Expires: DATA_TABLE_UPLOAD_PRESIGNED_URL_TTL,
          ContentType: upload.contentType,
        });
      },
    },
    Query: {
      previewOverlayDataTableCoverage: async (_query, args, context) => {
        const { pgClient } = context;
        const tableId = Number(args.tableId);
        if (!Number.isInteger(tableId) || tableId <= 0) {
          throw new Error("tableId must be a positive integer");
        }
        if (!isDataTableV2Config(args.config)) {
          throw new Error("config is not a valid DataTableV2Config");
        }
        const preferredResolution =
          args.preferredResolution != null
            ? String(args.preferredResolution)
            : undefined;
        if (
          preferredResolution !== undefined &&
          !VALID_TIMELINE_RESOLUTIONS.includes(
            preferredResolution as TimelineResolution
          )
        ) {
          throw new Error(
            `Invalid preferredResolution: ${preferredResolution}`
          );
        }
        const maxTimelineColumns =
          args.maxTimelineColumns != null
            ? Number(args.maxTimelineColumns)
            : undefined;
        if (
          maxTimelineColumns !== undefined &&
          (!Number.isInteger(maxTimelineColumns) ||
            maxTimelineColumns <= 0 ||
            maxTimelineColumns > 1000)
        ) {
          throw new Error(
            "maxTimelineColumns must be a positive integer <= 1000"
          );
        }
        const siteMatrixDimensionColumn =
          args.siteMatrixDimensionColumn != null
            ? String(args.siteMatrixDimensionColumn)
            : undefined;

        const queryResult = await pgClient.query(
          `select
             odt.id,
             odt.stable_id,
             odt.project_id,
             toc.is_draft,
             session_is_admin(odt.project_id) as is_admin,
             odt.source_parquet_remote,
             odt.taxon_source_remote,
             odt.overlay_join_column,
             (
               select duo.remote
               from data_layers dl
               join data_upload_outputs duo on duo.data_source_id = dl.data_source_id
               where dl.id = toc.data_layer_id
                 and duo.type in ('FlatGeobuf', 'GeoJSON', 'ReportingFlatgeobufV1')
               order by
                 case duo.type
                   when 'FlatGeobuf' then 1
                   when 'GeoJSON' then 2
                   when 'ReportingFlatgeobufV1' then 3
                   else 99
                 end,
                 duo.created_at desc
               limit 1
             ) as overlay_geometry_remote
           from overlay_data_tables odt
           join table_of_contents_items toc on toc.id = odt.table_of_contents_item_id
           where odt.id = $1
             and odt.deleted_at is null`,
          [tableId]
        );
        const row = queryResult.rows[0] as
          | {
              id: number;
              stable_id: string;
              project_id: number;
              is_draft: boolean;
              is_admin: boolean;
              source_parquet_remote: string | null;
              taxon_source_remote: string | null;
              overlay_join_column: string;
              overlay_geometry_remote: string | null;
            }
          | undefined;
        if (!row) {
          throw new Error("Active data table not found");
        }
        if (!row.is_admin) {
          throw new Error("Permission denied");
        }
        if (!row.is_draft) {
          throw new Error("Coverage preview is only available on draft tables");
        }
        if (!row.source_parquet_remote) {
          throw new Error(
            "Data table has no source_parquet_remote to preview"
          );
        }

        return invokeDataTablesSyncLambda({
          action: "authoringCoverage",
          tableId: row.id,
          stableId: row.stable_id,
          sourceParquetRemote: row.source_parquet_remote,
          taxonSourceRemote: row.taxon_source_remote,
          overlayGeometryRemote: row.overlay_geometry_remote,
          overlayJoinColumn: row.overlay_join_column,
          config: args.config,
          ...(preferredResolution
            ? {
                preferredResolution:
                  preferredResolution as TimelineResolution,
              }
            : {}),
          ...(maxTimelineColumns !== undefined ? { maxTimelineColumns } : {}),
          ...(siteMatrixDimensionColumn
            ? { siteMatrixDimensionColumn }
            : {}),
        });
      },
      overlayDataTableReplicateSpotChecks: async (_query, args, context) => {
        const { pgClient } = context;
        const tableId = Number(args.tableId);
        if (!Number.isInteger(tableId) || tableId <= 0) {
          throw new Error("tableId must be a positive integer");
        }
        if (!isDataTableV2Config(args.config)) {
          throw new Error("config is not a valid DataTableV2Config");
        }
        const offset = args.offset != null ? Number(args.offset) : 0;
        if (!Number.isInteger(offset) || offset < 0) {
          throw new Error("offset must be a non-negative integer");
        }
        const limit = args.limit != null ? Number(args.limit) : 25;
        if (!Number.isInteger(limit) || limit <= 0 || limit > 100) {
          throw new Error("limit must be an integer between 1 and 100");
        }
        const search =
          typeof args.search === "string" && args.search.trim().length > 0
            ? args.search.trim().slice(0, 200)
            : undefined;

        const queryResult = await pgClient.query(
          `select
             odt.id,
             odt.stable_id,
             toc.is_draft,
             session_is_admin(odt.project_id) as is_admin,
             odt.source_parquet_remote
           from overlay_data_tables odt
           join table_of_contents_items toc on toc.id = odt.table_of_contents_item_id
           where odt.id = $1
             and odt.deleted_at is null`,
          [tableId]
        );
        const row = queryResult.rows[0] as
          | {
              id: number;
              stable_id: string;
              is_draft: boolean;
              is_admin: boolean;
              source_parquet_remote: string | null;
            }
          | undefined;
        if (!row) {
          throw new Error("Active data table not found");
        }
        if (!row.is_admin) {
          throw new Error("Permission denied");
        }
        if (!row.is_draft) {
          throw new Error(
            "Replicate spot checks are only available on draft tables"
          );
        }
        if (!row.source_parquet_remote) {
          throw new Error(
            "Data table has no source_parquet_remote to inspect"
          );
        }

        return invokeDataTablesSyncLambda({
          action: "replicateSpotChecks",
          tableId: row.id,
          stableId: row.stable_id,
          sourceParquetRemote: row.source_parquet_remote,
          config: args.config,
          offset,
          limit,
          ...(search ? { search } : {}),
        });
      },
      overlayDataTableExcludedRows: async (_query, args, context) => {
        const { pgClient } = context;
        const tableId = Number(args.tableId);
        if (!Number.isInteger(tableId) || tableId <= 0) {
          throw new Error("tableId must be a positive integer");
        }
        if (!Array.isArray(args.rules) || !args.rules.every(isExclusionRule)) {
          throw new Error("rules must be finished exclusion rules");
        }
        const offset = args.offset != null ? Number(args.offset) : 0;
        if (!Number.isInteger(offset) || offset < 0) {
          throw new Error("offset must be a non-negative integer");
        }
        const limit = args.limit != null ? Number(args.limit) : 200;
        if (!Number.isInteger(limit) || limit <= 0 || limit > 500) {
          throw new Error("limit must be an integer between 1 and 500");
        }

        const queryResult = await pgClient.query(
          `select
             odt.id,
             odt.stable_id,
             toc.is_draft,
             session_is_admin(odt.project_id) as is_admin,
             odt.source_parquet_remote
           from overlay_data_tables odt
           join table_of_contents_items toc on toc.id = odt.table_of_contents_item_id
           where odt.id = $1
             and odt.deleted_at is null`,
          [tableId]
        );
        const row = queryResult.rows[0] as
          | {
              id: number;
              stable_id: string;
              is_draft: boolean;
              is_admin: boolean;
              source_parquet_remote: string | null;
            }
          | undefined;
        if (!row) {
          throw new Error("Active data table not found");
        }
        if (!row.is_admin) {
          throw new Error("Permission denied");
        }
        if (!row.is_draft) {
          throw new Error(
            "Excluded-row inspection is only available on draft tables"
          );
        }
        if (!row.source_parquet_remote) {
          throw new Error(
            "Data table has no source_parquet_remote to inspect"
          );
        }

        return invokeDataTablesSyncLambda({
          action: "excludedSourceRows",
          tableId: row.id,
          stableId: row.stable_id,
          sourceParquetRemote: row.source_parquet_remote,
          rules: args.rules,
          offset,
          limit,
        });
      },
    },
  },
}));

export default OverlayDataTablePlugin;
