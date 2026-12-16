import { writeFileSync } from "fs";
import * as path from "path";
import type { Client } from "pg";
import {
  ORGANISM_SIDECAR_FILES,
  isDataTableOrganismConfig,
  organismClassificationCounts,
  organismInfoFromConfig,
  type DataTableOrganismConfig,
  type OrganismColumnRole,
  type OrganismInfo,
  type OrganismRoles,
} from "@seasketch/geostats-types";
import { all, run, withDuckDb } from "../duckDb";
import {
  readClassTableRows,
  readDistinctOrganismValues,
  readOrganismSourceRows,
  writeOrganismCatalogParquet,
} from "../handleOrganismReprocess";
import {
  enrichOrganismValues,
  previewPayloadFromCatalog,
  serializeOrganismSearchIndex,
  type ClassTableRow,
} from "../enrichOrganisms";
import { getOverlayEngineAccessToken } from "../overlayEngineAccessToken";
import {
  CSV_CONTENT_TYPE,
  buildCsvContentDisposition,
  buildTaxonProductRemote,
  buildTaxonSourceCsvRemote,
  buildTaxonSourceRemote,
  deleteR2Prefix,
  getStagingObject,
  putObject,
} from "../remotes";
import {
  WORMS_MIN_INTERVAL_MS,
  createRateLimiter,
  createTaxonomyFetch,
  type TaxonomyClients,
} from "../taxonomyApis";
import { ensureWormsParquet } from "../wormsParquet";
import { getCachedRemoteFile } from "./cache";

const PARQUET_CONTENT_TYPE = "application/vnd.apache.parquet";
const JSON_CONTENT_TYPE = "application/json; charset=utf-8";

export interface NormalizedTaxonSourceRow {
  code: string;
  scientificName: string | null;
  commonName: string | null;
  genus: string | null;
  species: string | null;
  wormsAphiaId: string | null;
  description: string | null;
  classJoinColumn: string;
}

/** Normalized `OrganismRoles` matching the columns stored in `taxon-source.parquet`. */
export const NORMALIZED_TAXON_SOURCE_ROLES: OrganismRoles = {
  code: "code",
  scientificName: "scientificName",
  commonName: "commonName",
  genus: "genus",
  species: "species",
  wormsAphiaId: "wormsAphiaId",
  description: "description",
};

function escapePath(p: string): string {
  return p.replace(/'/g, "''");
}

function findHeaderCaseInsensitive(
  headers: string[],
  target: string,
): string | null {
  const lower = target.toLowerCase();
  return headers.find((h) => h.toLowerCase() === lower) ?? null;
}

function normalizeCellString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  return s.length > 0 ? s : null;
}

function rolesForColumn(
  roles: OrganismRoles,
  columnName: string,
): OrganismColumnRole[] {
  const assigned = roles[columnName];
  if (!assigned) return [];
  return Array.isArray(assigned) ? assigned : [assigned];
}

/**
 * Normalizes a taxon lookup CSV into canonical `taxon-source.parquet` rows
 * (`code`, `scientificName`, `commonName`, `genus`, `species`, `wormsAphiaId`,
 * `description`, `classJoinColumn`) and writes the Parquet file.
 */
export async function buildTaxonSourceParquet(
  csvPath: string,
  config: DataTableOrganismConfig,
  outputParquetPath: string,
): Promise<{ rowCount: number; distinctCodes: number }> {
  if (!isDataTableOrganismConfig(config)) {
    throw new Error("Invalid organism_config for taxon source upload");
  }
  const classRows = await readClassTableRows(csvPath);
  if (classRows.length === 0) {
    throw new Error("Taxon CSV contains no rows");
  }
  const headers = Object.keys(classRows[0]);
  const joinColName = config.classJoinColumn
    ? findHeaderCaseInsensitive(headers, config.classJoinColumn)
    : null;
  if (!joinColName) {
    throw new Error(
      `classJoinColumn "${config.classJoinColumn || ""}" not found in taxon CSV headers`,
    );
  }

  // Build role -> source header mapping (case-insensitive header resolution).
  const roleToHeaders = new Map<OrganismColumnRole, string[]>();
  for (const [configuredCol] of Object.entries(config.roles)) {
    const actualHeader = findHeaderCaseInsensitive(headers, configuredCol);
    if (!actualHeader) continue;
    for (const role of rolesForColumn(config.roles, configuredCol)) {
      const list = roleToHeaders.get(role) || [];
      if (!list.includes(actualHeader)) list.push(actualHeader);
      roleToHeaders.set(role, list);
    }
  }

  const pickRoleValue = (
    row: ClassTableRow,
    role: OrganismColumnRole,
  ): string | null => {
    const cols = roleToHeaders.get(role);
    if (!cols) return null;
    for (const col of cols) {
      const val = normalizeCellString(row[col]);
      if (val !== null) return val;
    }
    return null;
  };

  // Deduplicate by normalized `code`, preserving the first non-null value per role.
  const byCode = new Map<string, NormalizedTaxonSourceRow>();
  for (const row of classRows) {
    const code = normalizeCellString(row[joinColName]);
    if (!code) continue;
    const existing = byCode.get(code);
    const next: NormalizedTaxonSourceRow = {
      code,
      scientificName: pickRoleValue(row, "scientificName"),
      commonName: pickRoleValue(row, "commonName"),
      genus: pickRoleValue(row, "genus"),
      species: pickRoleValue(row, "species"),
      wormsAphiaId: pickRoleValue(row, "wormsAphiaId"),
      description: pickRoleValue(row, "description"),
      classJoinColumn: joinColName,
    };
    if (!existing) {
      byCode.set(code, next);
    } else {
      if (!existing.scientificName && next.scientificName) {
        existing.scientificName = next.scientificName;
      }
      if (!existing.commonName && next.commonName) {
        existing.commonName = next.commonName;
      }
      if (!existing.genus && next.genus) existing.genus = next.genus;
      if (!existing.species && next.species) existing.species = next.species;
      if (!existing.wormsAphiaId && next.wormsAphiaId) {
        existing.wormsAphiaId = next.wormsAphiaId;
      }
      if (!existing.description && next.description) {
        existing.description = next.description;
      }
    }
  }

  const normalizedRows = Array.from(byCode.values()).sort((a, b) =>
    a.code < b.code ? -1 : a.code > b.code ? 1 : 0,
  );
  if (normalizedRows.length === 0) {
    throw new Error(
      `No non-empty values found in classJoinColumn "${joinColName}"`,
    );
  }

  const jsonPath = `${outputParquetPath}.tmp.json`;
  writeFileSync(jsonPath, JSON.stringify(normalizedRows));

  await withDuckDb(async (conn) => {
    await run(
      conn,
      `COPY (
         SELECT
           CAST(code AS VARCHAR) AS code,
           CAST(scientificName AS VARCHAR) AS scientificName,
           CAST(commonName AS VARCHAR) AS commonName,
           CAST(genus AS VARCHAR) AS genus,
           CAST(species AS VARCHAR) AS species,
           CAST(wormsAphiaId AS VARCHAR) AS wormsAphiaId,
           CAST(description AS VARCHAR) AS description,
           CAST(classJoinColumn AS VARCHAR) AS classJoinColumn
         FROM read_json(
           '${escapePath(jsonPath)}',
           format='array',
           columns={
             code: 'VARCHAR',
             scientificName: 'VARCHAR',
             commonName: 'VARCHAR',
             genus: 'VARCHAR',
             species: 'VARCHAR',
             wormsAphiaId: 'VARCHAR',
             description: 'VARCHAR',
             classJoinColumn: 'VARCHAR'
           }
         )
         ORDER BY code
       ) TO '${escapePath(outputParquetPath)}' (FORMAT PARQUET, COMPRESSION SNAPPY)`,
    );
  });

  return {
    rowCount: classRows.length,
    distinctCodes: normalizedRows.length,
  };
}

/**
 * Reads `taxon-source.parquet` back as `ClassTableRow[]` so `compileV2` can
 * automatically re-enrich organisms without requiring CSV re-upload or role remapping.
 */
export async function readTaxonSourceAsClassRows(
  parquetPath: string,
): Promise<ClassTableRow[]> {
  return withDuckDb(async (conn) => {
    const rows = await all<ClassTableRow>(
      conn,
      `SELECT code, scientificName, commonName, genus, species, wormsAphiaId, description, classJoinColumn
       FROM read_parquet('${escapePath(parquetPath)}')`,
    );
    return rows;
  });
}

/**
 * Builds a normalized `DataTableOrganismConfig` targeting `taxon-source.parquet`
 * columns while preserving the table's observation column, valueKind, and flags.
 */
export function organismConfigForTaxonSource(
  config: DataTableOrganismConfig,
): DataTableOrganismConfig {
  return {
    column: config.column,
    valueKind: config.valueKind,
    roles: { ...NORMALIZED_TAXON_SOURCE_ROLES },
    classJoinColumn: "code",
  };
}

/**
 * Handles both:
 * - `processing_options.kind === "taxon_source"` (new Taxonomic Table CSV uploaded + immediate standalone classification), and
 * - `processing_options.kind === "classify_taxa"` (standalone classification using existing Taxonomic Table CSV or no CSV).
 *
 * Produces an independent, immutable taxonomy revision at
 * `dataTables/{stableId}/taxon/{nextRev}/` without recompiling observation parquets.
 */
export async function handleClassifyTaxa(options: {
  pgClient: Client;
  taskId: string;
  uploadId: string;
  /** Staged CSV key when `kind === "taxon_source"`; omitted for `kind === "classify_taxa"`. */
  objectKey?: string;
  /** Uploaded CSV filename when `kind === "taxon_source"`. */
  uploadedFilename?: string;
  slug: string;
  sourceUuid: string;
  tableId: number;
  stableId: string;
  targetTaxonRevision?: number;
  keepExistingTaxonSource?: boolean;
  organismConfig: DataTableOrganismConfig;
  tmpDir: string;
  updateProgress: (
    state: "running" | "complete" | "failed",
    message: string,
    progress?: number,
  ) => Promise<void>;
  fetchImpl?: typeof fetch;
}): Promise<{
  taxonProductRevision: number;
  taxonProductRemote: string;
  taxonSourceRemote: string | null;
  taxonSourceCsvRemote: string | null;
  taxonSourceFilename: string | null;
  organism: OrganismInfo;
}> {
  const {
    pgClient,
    taskId,
    objectKey,
    uploadedFilename,
    slug,
    sourceUuid,
    tableId,
    stableId,
    organismConfig,
    tmpDir,
    updateProgress,
    fetchImpl,
  } = options;

  if (!isDataTableOrganismConfig(organismConfig)) {
    throw new Error("Invalid organism_config for taxonomy classification");
  }

  const tblQ = await pgClient.query(
    `select
       odt.id,
       odt.stable_id,
       odt.source_parquet_remote,
       odt.parquet_remote,
       odt.taxon_source_remote,
       odt.taxon_source_csv_remote,
       odt.taxon_source_filename,
       odt.taxon_product_revision,
       odt.taxon_product_remote
     from overlay_data_tables odt
     where odt.id = $1 and odt.deleted_at is null`,
    [tableId],
  );
  const row = tblQ.rows[0];
  if (!row) {
    throw new Error(`Active overlay_data_table ${tableId} not found`);
  }

  const sourceRemote: string | null =
    row.source_parquet_remote || row.parquet_remote || null;
  if (!sourceRemote) {
    throw new Error(`Table ${tableId} has no source parquet remote`);
  }

  const currentRev = Number(row.taxon_product_revision) || 0;
  const nextRev = Math.max(
    currentRev + 1,
    Number(options.targetTaxonRevision) || currentRev + 1,
  );
  const prevTaxonRemote: string | null = row.taxon_product_remote || null;

  let classRows: ClassTableRow[] | undefined;
  let effectiveConfig: DataTableOrganismConfig = { ...organismConfig };
  let persistedConfig: DataTableOrganismConfig = { ...organismConfig };
  let updateTaxonSource = false;
  let nextTaxonSourceRemote: string | null = row.taxon_source_remote || null;
  let nextTaxonSourceCsvRemote: string | null = row.taxon_source_csv_remote || null;
  let nextTaxonSourceFilename: string | null = row.taxon_source_filename || null;

  const isNewCsvUpload = Boolean(objectKey);
  const keepExisting = options.keepExistingTaxonSource !== false;

  if (isNewCsvUpload && objectKey) {
    await updateProgress("running", "downloading taxonomic table csv", 0.08);
    const csvPath = path.join(tmpDir, "taxon-source.csv");
    await getStagingObject(csvPath, objectKey);

    const originalName = (uploadedFilename || "taxon-table.csv").trim();
    await updateProgress("running", "saving taxonomic table", 0.16);
    const csvTarget = buildTaxonSourceCsvRemote(
      slug,
      sourceUuid,
      stableId,
      originalName,
    );
    await putObject(csvPath, csvTarget.remote, CSV_CONTENT_TYPE, {
      contentDisposition: buildCsvContentDisposition(originalName),
    });

    const normalizedParquetPath = path.join(tmpDir, "taxon-source.parquet");
    await buildTaxonSourceParquet(csvPath, organismConfig, normalizedParquetPath);
    const sourceTarget = buildTaxonSourceRemote(slug, sourceUuid, stableId);
    await putObject(
      normalizedParquetPath,
      sourceTarget.remote,
      PARQUET_CONTENT_TYPE,
    );

    classRows = await readClassTableRows(csvPath);
    updateTaxonSource = true;
    nextTaxonSourceRemote = sourceTarget.remote;
    nextTaxonSourceCsvRemote = csvTarget.remote;
    nextTaxonSourceFilename = originalName;
  } else if (keepExisting && row.taxon_source_csv_remote) {
    await updateProgress("running", "loading taxonomic table csv", 0.1);
    const cachedCsvPath = await getCachedRemoteFile(row.taxon_source_csv_remote, {
      prefix: "taxon-csv",
      ext: ".csv",
      optional: true,
    });
    if (cachedCsvPath) {
      // Re-normalize taxon-source.parquet with the latest column assignments so
      // authoring coverage missing-code checks stay in sync.
      const normalizedParquetPath = path.join(tmpDir, "taxon-source.parquet");
      await buildTaxonSourceParquet(
        cachedCsvPath,
        organismConfig,
        normalizedParquetPath,
      );
      const sourceTarget = buildTaxonSourceRemote(slug, sourceUuid, stableId);
      await putObject(
        normalizedParquetPath,
        sourceTarget.remote,
        PARQUET_CONTENT_TYPE,
      );
      classRows = await readClassTableRows(cachedCsvPath);
      updateTaxonSource = true;
      nextTaxonSourceRemote = sourceTarget.remote;
    }
  } else if (keepExisting && row.taxon_source_remote) {
    await updateProgress("running", "loading taxonomic table", 0.1);
    const cachedTaxonParquet = await getCachedRemoteFile(
      row.taxon_source_remote,
      {
        prefix: "taxon",
        ext: ".parquet",
        optional: true,
      },
    );
    if (cachedTaxonParquet) {
      classRows = await readTaxonSourceAsClassRows(cachedTaxonParquet);
      effectiveConfig = organismConfigForTaxonSource(organismConfig);
      persistedConfig = effectiveConfig;
    }
  } else if (!keepExisting) {
    updateTaxonSource = true;
    nextTaxonSourceRemote = null;
    nextTaxonSourceCsvRemote = null;
    nextTaxonSourceFilename = null;
    persistedConfig = {
      column: organismConfig.column,
      valueKind: organismConfig.valueKind,
      roles: organismConfig.roles,
    };
    effectiveConfig = persistedConfig;
  }

  await updateProgress("running", "reading distinct subjects", 0.22);
  const sourceParquetPath = await getCachedRemoteFile(sourceRemote, {
    prefix: "source",
    ext: ".parquet",
  });
  if (!sourceParquetPath) {
    throw new Error(`Source parquet missing at ${sourceRemote}`);
  }

  const distinctValues = await readDistinctOrganismValues(
    sourceParquetPath,
    effectiveConfig.column,
  );
  const sourceRows = await readOrganismSourceRows(
    sourceParquetPath,
    effectiveConfig.column,
    Object.keys(effectiveConfig.roles),
  );

  await updateProgress("running", "preparing taxonomy databases", 0.3);
  const wormsSnapshot = await ensureWormsParquet();
  const proxyBase = process.env.TAXONOMY_PROXY_URL;
  const accessToken = proxyBase
    ? await getOverlayEngineAccessToken()
    : undefined;
  const clients: TaxonomyClients = {
    fetch: createTaxonomyFetch(fetchImpl || fetch, proxyBase, accessToken),
    waitWorms: createRateLimiter(WORMS_MIN_INTERVAL_MS),
    wormsParquetDir: wormsSnapshot?.dir || null,
  };

  const enrichedRows = await enrichOrganismValues({
    values: distinctValues,
    classRows,
    sourceRows,
    config: effectiveConfig,
    clients,
    includeExtraClassRows: true,
    onProgress: async (update) => {
      const fraction =
        0.32 + (update.done / Math.max(update.total, 1)) * 0.52;
      await updateProgress(
        "running",
        `resolving ${update.phase.replace("-", " ")} ${update.done}/${update.total}`,
        fraction,
      );
    },
  });

  await updateProgress("running", "uploading taxonomy catalog", 0.88);
  const catalogPath = path.join(tmpDir, ORGANISM_SIDECAR_FILES.catalog);
  const indexPath = path.join(tmpDir, ORGANISM_SIDECAR_FILES.searchIndex);
  const previewPath = path.join(tmpDir, ORGANISM_SIDECAR_FILES.preview);
  await writeOrganismCatalogParquet(enrichedRows, catalogPath);
  writeFileSync(
    indexPath,
    serializeOrganismSearchIndex(enrichedRows, effectiveConfig.column),
  );
  writeFileSync(
    previewPath,
    JSON.stringify(previewPayloadFromCatalog(enrichedRows, persistedConfig)),
  );

  const prefixTarget = buildTaxonProductRemote(
    slug,
    sourceUuid,
    stableId,
    nextRev,
  );
  await putObject(
    catalogPath,
    buildTaxonProductRemote(
      slug,
      sourceUuid,
      stableId,
      nextRev,
      ORGANISM_SIDECAR_FILES.catalog,
    ).remote,
    PARQUET_CONTENT_TYPE,
  );
  await putObject(
    indexPath,
    buildTaxonProductRemote(
      slug,
      sourceUuid,
      stableId,
      nextRev,
      ORGANISM_SIDECAR_FILES.searchIndex,
    ).remote,
    JSON_CONTENT_TYPE,
  );
  await putObject(
    previewPath,
    buildTaxonProductRemote(
      slug,
      sourceUuid,
      stableId,
      nextRev,
      ORGANISM_SIDECAR_FILES.preview,
    ).remote,
    JSON_CONTENT_TYPE,
  );

  const counts = organismClassificationCounts(enrichedRows);
  const finalOrganism = organismInfoFromConfig(persistedConfig, "admin", counts);

  await updateProgress("running", "committing taxonomy catalog", 0.96);
  await pgClient.query(
    `select complete_overlay_data_table_taxon_classification(
       $1::uuid,
       $2::integer,
       $3::text,
       $4::jsonb,
       $5::boolean,
       $6::text,
       $7::text,
       $8::text
     )`,
    [
      taskId,
      nextRev,
      prefixTarget.remote,
      JSON.stringify(finalOrganism),
      updateTaxonSource,
      nextTaxonSourceRemote,
      nextTaxonSourceCsvRemote,
      nextTaxonSourceFilename,
    ],
  );

  // Best-effort pruning of previous `taxon/{prevRev}/` directory if no other
  // active row (e.g. a published copy) still references it.
  if (prevTaxonRemote && prevTaxonRemote !== prefixTarget.remote) {
    try {
      const refQ = await pgClient.query(
        `select exists(
           select 1
           from overlay_data_tables
           where deleted_at is null
             and taxon_product_remote = $1
         ) as still_referenced`,
        [prevTaxonRemote],
      );
      if (!refQ.rows[0]?.still_referenced) {
        const deletedCount = await deleteR2Prefix(prevTaxonRemote);
        console.log(
          `[data-tables-handler] pruned ${deletedCount} objects from unreferenced previous taxon revision ${prevTaxonRemote}`,
        );
      }
    } catch (pruneErr) {
      console.warn(
        `[data-tables-handler] failed to prune previous taxon revision ${prevTaxonRemote}: ${(pruneErr as Error).message}`,
      );
    }
  }

  return {
    taxonProductRevision: nextRev,
    taxonProductRemote: prefixTarget.remote,
    taxonSourceRemote: nextTaxonSourceRemote,
    taxonSourceCsvRemote: nextTaxonSourceCsvRemote,
    taxonSourceFilename: nextTaxonSourceFilename,
    organism: finalOrganism,
  };
}

/**
 * Legacy entrypoint kept for compatibility; delegates to `handleClassifyTaxa`
 * when `targetTaxonRevision` is provided or uploads + normalizes `taxon-source.parquet`.
 */
export async function handleTaxonSourceUpload(options: {
  pgClient: Client;
  taskId: string;
  uploadId: string;
  objectKey: string;
  uploadedFilename?: string;
  slug: string;
  sourceUuid: string;
  tableId: number;
  stableId: string;
  targetTaxonRevision?: number;
  organismConfig: DataTableOrganismConfig;
  tmpDir: string;
  updateProgress: (
    state: "running" | "complete" | "failed",
    message: string,
    progress?: number,
  ) => Promise<void>;
}): Promise<{
  taxonSourceRemote: string;
  taxonProductRemote?: string;
  taxonProductRevision?: number;
  organism: OrganismInfo;
}> {
  if (options.targetTaxonRevision !== undefined) {
    const res = await handleClassifyTaxa({
      ...options,
      keepExistingTaxonSource: true,
    });
    return {
      taxonSourceRemote: res.taxonSourceRemote || "",
      taxonProductRemote: res.taxonProductRemote,
      taxonProductRevision: res.taxonProductRevision,
      organism: res.organism,
    };
  }
  const {
    pgClient,
    taskId,
    objectKey,
    slug,
    sourceUuid,
    stableId,
    organismConfig,
    tmpDir,
    updateProgress,
  } = options;

  await updateProgress("running", "downloading taxon csv", 0.15);
  const csvPath = path.join(tmpDir, "taxon-source.csv");
  await getStagingObject(csvPath, objectKey);

  await updateProgress("running", "normalizing taxon source", 0.45);
  const parquetPath = path.join(tmpDir, "taxon-source.parquet");
  const { distinctCodes } = await buildTaxonSourceParquet(
    csvPath,
    organismConfig,
    parquetPath,
  );

  await updateProgress("running", "uploading taxon source", 0.75);
  const target = buildTaxonSourceRemote(slug, sourceUuid, stableId);
  await putObject(parquetPath, target.remote, PARQUET_CONTENT_TYPE);

  const normalizedInfo = organismInfoFromConfig(
    organismConfigForTaxonSource(organismConfig),
    "admin",
    { valueCount: distinctCodes, classifiedCount: 0 },
  );

  await pgClient.query(
    `select complete_overlay_data_table_taxon_source($1::uuid, $2::text, $3::jsonb)`,
    [taskId, target.remote, JSON.stringify(normalizedInfo)],
  );

  return {
    taxonSourceRemote: target.remote,
    organism: normalizedInfo,
  };
}
