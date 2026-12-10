import { writeFileSync } from "fs";
import * as path from "path";
import type { Client } from "pg";
import {
  isDataTableOrganismConfig,
  organismInfoFromConfig,
  type DataTableOrganismConfig,
  type OrganismColumnRole,
  type OrganismInfo,
  type OrganismRoles,
} from "@seasketch/geostats-types";
import { all, run, withDuckDb } from "../duckDb";
import { readClassTableRows } from "../handleOrganismReprocess";
import type { ClassTableRow } from "../enrichOrganisms";
import {
  buildTaxonSourceRemote,
  getStagingObject,
  putObject,
} from "../remotes";

const PARQUET_CONTENT_TYPE = "application/vnd.apache.parquet";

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
    ...(config.includeLowConfidenceMatches !== undefined
      ? { includeLowConfidenceMatches: config.includeLowConfidenceMatches }
      : {}),
  };
}

/**
 * Handles `processing_options.kind === "taxon_source"` uploads staged by
 * `uploadOverlayDataTableTaxonSource`: normalizes the uploaded CSV to
 * `taxon/taxon-source.parquet` on R2 and commits via
 * `complete_overlay_data_table_taxon_source`.
 */
export async function handleTaxonSourceUpload(options: {
  pgClient: Client;
  taskId: string;
  uploadId: string;
  objectKey: string;
  slug: string;
  sourceUuid: string;
  tableId: number;
  stableId: string;
  organismConfig: DataTableOrganismConfig;
  tmpDir: string;
  updateProgress: (
    state: "running" | "complete" | "failed",
    message: string,
    progress?: number,
  ) => Promise<void>;
}): Promise<{ taxonSourceRemote: string; organism: OrganismInfo }> {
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
