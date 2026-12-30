import { mkdirSync, statSync, writeFileSync } from "fs";
import * as path from "path";
import type { Client } from "pg";
import {
  isDataTableV2Config,
  parseValueColumnCalculations,
  type DataTableV2Config,
  type DiagnosticsReport,
} from "@seasketch/data-tables";
import {
  ORGANISM_SIDECAR_FILES,
  isDataTableOrganismConfig,
  organismClassificationCounts,
  organismInfoFromConfig,
  type DataTableOrganismConfig,
  type OrganismInfo,
  type TemporalInfo,
} from "@seasketch/geostats-types";
import { all, withDuckDb } from "../duckDb";
import {
  enrichOrganismValues,
  previewPayloadFromCatalog,
  serializeOrganismSearchIndex,
  type ClassTableRow,
} from "../enrichOrganisms";
import {
  readOrganismSourceRows,
  writeOrganismCatalogParquet,
} from "../handleOrganismReprocess";
import { getOverlayEngineAccessToken } from "../overlayEngineAccessToken";
import {
  buildTaxonProductRemote,
  buildV2RevisionRemote,
  copyR2Object,
  deleteR2Prefix,
  headR2Object,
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
import { loadOverlayFeatureIndex } from "./overlayFeatureIndex";
import {
  buildSurveyedBinFromPipeline,
  buildV2SourcePipeline,
  computeAuthoringCoverageSummary,
  computeDerivedTemporalInfo,
  computeV2ColumnStats,
  exportV2Parquets,
  quoteIdent,
} from "./sourcePipeline";
import {
  organismConfigForTaxonSource,
  readTaxonSourceAsClassRows,
} from "./taxonSource";

const PARQUET_CONTENT_TYPE = "application/vnd.apache.parquet";
const JSON_CONTENT_TYPE = "application/json; charset=utf-8";
const OCTET_STREAM_CONTENT_TYPE = "application/octet-stream";

export interface CompileV2LocalArtifacts {
  eventsParquetPath: string;
  observationsParquetPath: string;
  surveyedBinPath: string | null;
  columnStatsPath: string;
  diagnosticsPath: string;
  diagnostics: DiagnosticsReport;
  derivedTemporal: TemporalInfo | null;
  rowCount: number;
  distinctSubjects: Array<{ value: string; occurrenceCount: number }>;
}

/**
 * Pure local DuckDB v2 compilation step (writes all compiled artifacts into
 * `outputDir` without touching R2 or Postgres). Used by both `handleCompileV2`
 * and unit/integration tests.
 */
export async function compileV2ToDirectory(options: {
  sourceParquetPath: string;
  config: DataTableV2Config;
  tableName: string;
  revision: number;
  outputDir: string;
  overlayGeometryRemote?: string | null;
  taxonSourcePath?: string | null;
}): Promise<CompileV2LocalArtifacts> {
  const startTimeMs = Date.now();
  const {
    sourceParquetPath,
    config,
    tableName,
    revision,
    outputDir,
    overlayGeometryRemote,
    taxonSourcePath,
  } = options;

  const overlayIndex = await loadOverlayFeatureIndex(
    overlayGeometryRemote,
    config.overlayJoinColumn,
  ).catch((err) => {
    console.warn(
      `[data-tables-handler] overlay feature index load failed during compileV2: ${(err as Error).message}`,
    );
    return null;
  });

  mkdirSync(outputDir, { recursive: true });

  const eventsParquetPath = path.join(outputDir, "events.parquet");
  const observationsParquetPath = path.join(outputDir, "observations.parquet");
  const surveyedBinPath = path.join(outputDir, "surveyed.bin");
  const columnStatsPath = path.join(outputDir, "column-stats.json");
  const diagnosticsPath = path.join(outputDir, "diagnostics.json");

  return withDuckDb(async (conn) => {
    const ctx = await buildV2SourcePipeline(conn, {
      sourceParquetPath,
      config,
    });

    await exportV2Parquets(conn, eventsParquetPath, observationsParquetPath);

    const surveyedBytes = await buildSurveyedBinFromPipeline(conn, ctx);
    let finalSurveyedBinPath: string | null = null;
    if (surveyedBytes !== null) {
      writeFileSync(surveyedBinPath, surveyedBytes);
      finalSurveyedBinPath = surveyedBinPath;
    }

    const summary = await computeAuthoringCoverageSummary(conn, ctx, {
      startTimeMs,
      overlayIndex,
      taxonSourcePath,
    });

    const columnStats = await computeV2ColumnStats(conn, ctx, {
      tableName,
      overlayIndex,
      summary,
    });
    writeFileSync(columnStatsPath, JSON.stringify(columnStats));

    const derivedTemporal = await computeDerivedTemporalInfo(conn, ctx);

    // Collect distinct compiled subjects (including zero-only surveyed subjects)
    // so organism sidecars cover every filterable subject value.
    let distinctSubjects: Array<{ value: string; occurrenceCount: number }> = [];
    if (ctx.subjectColumn) {
      const qSubj = quoteIdent(ctx.subjectColumn);
      const subjRows = await all<{ value: string; occurrence_count: number }>(
        conn,
        `WITH obs_counts AS (
           SELECT CAST(${qSubj} AS VARCHAR) AS value, COUNT(*)::INTEGER AS cnt
           FROM _v2_observations
           WHERE ${qSubj} IS NOT NULL
           GROUP BY 1
         )
         SELECT
           s.subject AS value,
           COALESCE(o.cnt, 0)::INTEGER AS occurrence_count
         FROM _v2_subjects s
         LEFT JOIN obs_counts o ON s.subject = o.value
         ORDER BY s.subject`,
      );
      distinctSubjects = subjRows.map((r) => ({
        value: String(r.value),
        occurrenceCount: Number(r.occurrence_count) || 0,
      }));
    }

    const eventsBytes = statSync(eventsParquetPath).size;
    const obsBytes = statSync(observationsParquetPath).size;
    const survBytes = finalSurveyedBinPath
      ? statSync(finalSurveyedBinPath).size
      : 0;
    const statsBytes = statSync(columnStatsPath).size;

    const reportDraft: DiagnosticsReport = {
      ...summary,
      revision,
      artifactBytes: {
        eventsParquet: eventsBytes,
        observationsParquet: obsBytes,
        surveyedBin: survBytes,
        columnStatsJson: statsBytes,
        diagnosticsJson: 0,
      },
      appliedExclusionRules: config.exclusionRules,
      appliedSentinelRules: config.sentinelRules,
    };

    // Measure serialized diagnostics.json size and embed exact byte count.
    const preliminary = JSON.stringify(reportDraft);
    reportDraft.artifactBytes.diagnosticsJson = Buffer.byteLength(
      preliminary,
      "utf8",
    );
    const finalJson = JSON.stringify(reportDraft);
    reportDraft.artifactBytes.diagnosticsJson = Buffer.byteLength(
      finalJson,
      "utf8",
    );
    writeFileSync(diagnosticsPath, JSON.stringify(reportDraft));

    return {
      eventsParquetPath,
      observationsParquetPath,
      surveyedBinPath: finalSurveyedBinPath,
      columnStatsPath,
      diagnosticsPath,
      diagnostics: reportDraft,
      derivedTemporal,
      rowCount: ctx.stats.retainedRows,
      distinctSubjects,
    };
  });
}

function buildConfigFromPendingOrRow(
  pendingConfig: Record<string, unknown> | undefined,
  row: {
    join_column: string;
    overlay_join_column: string;
    visualization_columns: string[] | null;
    subject_column: string | null;
    observation_detail_columns: string[] | null;
    additional_replicate_identifiers: string[] | null;
    replicate_label: string | null;
    replicate_label_custom: string | null;
    within_replicate_op: string;
    zero_population_mode: string;
    column_calculations?: unknown;
    sentinel_rules: unknown;
    exclusion_rules: unknown;
    nodata_values: unknown;
    temporal: unknown;
    hidden_filter_columns: string[] | null;
    required_filter_columns: string[] | null;
    filter_column_labels: unknown;
  },
): DataTableV2Config {
  const cfg = pendingConfig || {};
  const candidate: Record<string, unknown> = {
    joinColumn: row.join_column,
    overlayJoinColumn: row.overlay_join_column,
    visualizationColumns: Array.isArray(cfg.visualizationColumns)
      ? cfg.visualizationColumns
      : row.visualization_columns || [],
    subjectColumn:
      "subjectColumn" in cfg ? (cfg.subjectColumn ?? null) : (row.subject_column ?? null),
    observationDetailColumns: Array.isArray(cfg.observationDetailColumns)
      ? cfg.observationDetailColumns
      : row.observation_detail_columns || [],
    additionalReplicateIdentifiers: Array.isArray(
      cfg.additionalReplicateIdentifiers,
    )
      ? cfg.additionalReplicateIdentifiers
      : row.additional_replicate_identifiers || [],
    replicateLabel:
      typeof cfg.replicateLabel === "string"
        ? cfg.replicateLabel
        : row.replicate_label || "replicate",
    replicateLabelCustom:
      "replicateLabelCustom" in cfg
        ? (cfg.replicateLabelCustom ?? null)
        : (row.replicate_label_custom ?? null),
    withinReplicateOp:
      typeof cfg.withinReplicateOp === "string"
        ? cfg.withinReplicateOp
        : row.within_replicate_op || "sum",
    zeroPopulationMode:
      typeof cfg.zeroPopulationMode === "string"
        ? cfg.zeroPopulationMode
        : row.zero_population_mode || "any_missing_subjects",
    columnCalculations: parseValueColumnCalculations(
      "columnCalculations" in cfg
        ? cfg.columnCalculations
        : row.column_calculations,
    ),
    sentinelRules: Array.isArray(cfg.sentinelRules)
      ? cfg.sentinelRules
      : Array.isArray(row.sentinel_rules)
        ? row.sentinel_rules
        : [],
    exclusionRules: Array.isArray(cfg.exclusionRules)
      ? cfg.exclusionRules
      : Array.isArray(row.exclusion_rules)
        ? row.exclusion_rules
        : [],
    nodataValues: Array.isArray(cfg.nodataValues)
      ? cfg.nodataValues
      : Array.isArray(row.nodata_values)
        ? row.nodata_values
        : [],
    temporal: "temporal" in cfg ? (cfg.temporal ?? null) : (row.temporal ?? null),
    hiddenFilterColumns: Array.isArray(cfg.hiddenFilterColumns)
      ? cfg.hiddenFilterColumns
      : row.hidden_filter_columns || [],
    requiredFilterColumns: Array.isArray(cfg.requiredFilterColumns)
      ? cfg.requiredFilterColumns
      : row.required_filter_columns || [],
    filterColumnLabels:
      cfg.filterColumnLabels && typeof cfg.filterColumnLabels === "object"
        ? cfg.filterColumnLabels
        : row.filter_column_labels && typeof row.filter_column_labels === "object"
          ? row.filter_column_labels
          : {},
  };

  if (!isDataTableV2Config(candidate)) {
    throw new Error("Compiled v2 configuration failed validation");
  }
  return candidate;
}

function normalizedRolesKey(roles: unknown): string {
  if (!roles || typeof roles !== "object" || Array.isArray(roles)) return "{}";
  const entries = Object.entries(roles as Record<string, unknown>).sort(
    ([a], [b]) => a.localeCompare(b),
  );
  return JSON.stringify(entries);
}

/**
 * Returns true when `prevOrganism` and `nextOrganism` describe the same
 * taxonomic column/role mapping for `subjectColumn`, meaning existing enriched
 * organism sidecars can be promoted to `taxon/{rev}/` without re-calling
 * WoRMS/Wikidata/iNaturalist.
 */
export function sameOrganismConfigForReuse(
  prevOrganism: unknown,
  nextOrganism: unknown,
  subjectColumn: string,
): boolean {
  if (
    !subjectColumn ||
    !prevOrganism ||
    typeof prevOrganism !== "object" ||
    !nextOrganism ||
    typeof nextOrganism !== "object"
  ) {
    return false;
  }
  const prev = prevOrganism as Record<string, unknown>;
  const next = nextOrganism as Record<string, unknown>;
  if (prev.column !== subjectColumn || next.column !== subjectColumn) {
    return false;
  }
  if ((prev.classJoinColumn ?? null) !== (next.classJoinColumn ?? null)) {
    return false;
  }
  return normalizedRolesKey(prev.roles) === normalizedRolesKey(next.roles);
}

/**
 * Handles async `processing_options.kind === "compile_v2"` background jobs:
 *   1. Reads staged `pendingConfig` + table row + overlay geometry remote
 *   2. Compiles immutable `v2/{nextRev}/` artifacts via shared `sourcePipeline.ts`
 *   3. Automatically re-enriches organism sidecars from persisted `taxon/taxon-source.parquet`
 *      (when organism config is set) without requiring CSV re-upload
 *   4. Uploads all files to `v2/{nextRev}/`
 *   5. Atomically commits via `complete_overlay_data_table_v2_compile`
 *   6. Prunes the previous `v2/{prevRev}/` directory if no other active row references it
 */
export async function handleCompileV2(options: {
  pgClient: Client;
  taskId: string;
  uploadId: string;
  slug: string;
  sourceUuid: string;
  tableId: number;
  targetRevision?: number;
  pendingConfig?: Record<string, unknown>;
  uploadOrganismConfig?: unknown;
  tmpDir: string;
  updateProgress: (
    state: "running" | "complete" | "failed",
    message: string,
    progress?: number,
  ) => Promise<void>;
  fetchImpl?: typeof fetch;
}): Promise<{
  derivedProductRevision: number;
  derivedProductRemote: string;
  rowCount: number;
  organism?: OrganismInfo;
}> {
  const {
    pgClient,
    taskId,
    slug,
    sourceUuid,
    tableId,
    pendingConfig,
    uploadOrganismConfig,
    tmpDir,
    updateProgress,
    fetchImpl,
  } = options;

  const tblQ = await pgClient.query(
    `select
       odt.id,
       odt.stable_id,
       odt.name,
       odt.join_column,
       odt.overlay_join_column,
       odt.source_parquet_remote,
       odt.taxon_source_remote,
       odt.taxon_product_revision,
       odt.taxon_product_remote,
       odt.derived_product_version,
       odt.derived_product_revision,
       odt.derived_product_remote,
       odt.visualization_columns,
       odt.subject_column,
       odt.observation_detail_columns,
       odt.additional_replicate_identifiers,
       odt.replicate_label,
       odt.replicate_label_custom,
       odt.within_replicate_op,
       odt.zero_population_mode,
       odt.column_calculations,
       odt.sentinel_rules,
       odt.exclusion_rules,
       odt.nodata_values,
       odt.temporal,
       odt.hidden_filter_columns,
       odt.required_filter_columns,
       odt.filter_column_labels,
       odt.organism,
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
    [tableId],
  );
  const row = tblQ.rows[0];
  if (!row) {
    throw new Error(`Active data table ${tableId} not found for compileV2`);
  }
  if (!row.source_parquet_remote) {
    throw new Error("Data table is missing source_parquet_remote");
  }

  const stableId = String(row.stable_id);
  const currentRev = Number(row.derived_product_revision) || 0;
  const nextRev = Math.max(
    currentRev + 1,
    Number(options.targetRevision) || currentRev + 1,
  );
  const prevRemote: string | null = row.derived_product_remote || null;
  const tableName =
    typeof pendingConfig?.name === "string" && pendingConfig.name.trim()
      ? pendingConfig.name.trim()
      : String(row.name);

  const config = buildConfigFromPendingOrRow(pendingConfig, row);

  await updateProgress("running", "downloading source parquet", 0.1);
  const [sourceParquetPath, taxonSourcePath] = await Promise.all([
    getCachedRemoteFile(row.source_parquet_remote, {
      prefix: "source",
      ext: ".parquet",
    }),
    row.taxon_source_remote
      ? getCachedRemoteFile(row.taxon_source_remote, {
          prefix: "taxon",
          ext: ".parquet",
          optional: true,
        })
      : Promise.resolve(null),
  ]);
  if (!sourceParquetPath) {
    throw new Error(`Source parquet missing at ${row.source_parquet_remote}`);
  }

  await updateProgress("running", "compiling v2 artifacts", 0.25);
  const compiled = await compileV2ToDirectory({
    sourceParquetPath,
    config,
    tableName,
    revision: nextRev,
    outputDir: tmpDir,
    overlayGeometryRemote: row.overlay_geometry_remote,
    taxonSourcePath,
  });

  // Upload core v2 artifacts to immutable `v2/{nextRev}/` prefix.
  await updateProgress("running", "uploading v2 artifacts", 0.6);
  const prefixTarget = buildV2RevisionRemote(slug, sourceUuid, stableId, nextRev);
  const eventsTarget = buildV2RevisionRemote(
    slug,
    sourceUuid,
    stableId,
    nextRev,
    "events.parquet",
  );
  const obsTarget = buildV2RevisionRemote(
    slug,
    sourceUuid,
    stableId,
    nextRev,
    "observations.parquet",
  );
  const statsTarget = buildV2RevisionRemote(
    slug,
    sourceUuid,
    stableId,
    nextRev,
    "column-stats.json",
  );
  const diagTarget = buildV2RevisionRemote(
    slug,
    sourceUuid,
    stableId,
    nextRev,
    "diagnostics.json",
  );

  await putObject(
    compiled.eventsParquetPath,
    eventsTarget.remote,
    PARQUET_CONTENT_TYPE,
  );
  await putObject(
    compiled.observationsParquetPath,
    obsTarget.remote,
    PARQUET_CONTENT_TYPE,
  );
  if (compiled.surveyedBinPath) {
    const survTarget = buildV2RevisionRemote(
      slug,
      sourceUuid,
      stableId,
      nextRev,
      "surveyed.bin",
    );
    await putObject(
      compiled.surveyedBinPath,
      survTarget.remote,
      OCTET_STREAM_CONTENT_TYPE,
    );
  }
  await putObject(
    compiled.columnStatsPath,
    statsTarget.remote,
    JSON_CONTENT_TYPE,
  );
  await putObject(
    compiled.diagnosticsPath,
    diagTarget.remote,
    JSON_CONTENT_TYPE,
  );

  // Taxonomy is an independent product (`taxon_product_remote`). Skip slow
  // external WoRMS/Wikidata/iNaturalist enrichment during observation compiles
  // when an independent taxonomy product already covers this subject column.
  const hasIndependentTaxonProduct = Boolean(
    row.taxon_product_remote &&
      row.organism &&
      typeof row.organism === "object" &&
      (row.organism as { column?: unknown }).column === config.subjectColumn,
  );

  let compiledOrganism: OrganismInfo | undefined;
  let compiledTaxonRevision: number | null = null;
  let compiledTaxonRemote: string | null = null;
  const prevTaxonRemote: string | null = row.taxon_product_remote || null;
  const nextTaxonRev = (Number(row.taxon_product_revision) || 0) + 1;

  const rawOrganism =
    pendingConfig && "organism" in pendingConfig
      ? pendingConfig.organism
      : uploadOrganismConfig ?? row.organism;

  if (
    !hasIndependentTaxonProduct &&
    config.subjectColumn &&
    rawOrganism &&
    isDataTableOrganismConfig(rawOrganism) &&
    compiled.distinctSubjects.length > 0
  ) {
    const taxonPrefix = buildTaxonProductRemote(
      slug,
      sourceUuid,
      stableId,
      nextTaxonRev,
    );
    const sidecarFiles = [
      ORGANISM_SIDECAR_FILES.catalog,
      ORGANISM_SIDECAR_FILES.searchIndex,
      ORGANISM_SIDECAR_FILES.preview,
    ] as const;

    // If a legacy compile previously wrote the organism sidecars into
    // `v2/{prevRev}/` without setting `taxon_product_remote`, promote those
    // existing files straight to `taxon/{nextTaxonRev}/` via server-side copy
    // instead of re-running slow WoRMS/Wikidata/iNaturalist lookups.
    let promotedLegacySidecars = false;
    if (
      prevRemote &&
      sameOrganismConfigForReuse(row.organism, rawOrganism, config.subjectColumn)
    ) {
      const normalizedPrev = prevRemote.replace(/\/+$/, "");
      const srcRemotes = sidecarFiles.map((f) => `${normalizedPrev}/${f}`);
      const heads = await Promise.all(
        srcRemotes.map((remote) => headR2Object(remote)),
      );
      if (heads.every((h) => h !== null)) {
        await updateProgress("running", "preserving taxonomy catalog", 0.85);
        await Promise.all(
          sidecarFiles.map((file, idx) =>
            copyR2Object(
              srcRemotes[idx],
              buildTaxonProductRemote(
                slug,
                sourceUuid,
                stableId,
                nextTaxonRev,
                file,
              ).remote,
            ),
          ),
        );
        compiledTaxonRevision = nextTaxonRev;
        compiledTaxonRemote = taxonPrefix.remote;
        compiledOrganism = row.organism as OrganismInfo;
        promotedLegacySidecars = true;
      }
    }

    if (!promotedLegacySidecars) {
      await updateProgress("running", "enriching taxonomy sidecars", 0.72);
      let effectiveOrgConfig: DataTableOrganismConfig = {
        ...rawOrganism,
        column: config.subjectColumn,
      };
      let classRows: ClassTableRow[] | undefined;
      if (taxonSourcePath) {
        classRows = await readTaxonSourceAsClassRows(taxonSourcePath);
        effectiveOrgConfig = organismConfigForTaxonSource(effectiveOrgConfig);
      }

      const sourceRows = await readOrganismSourceRows(
        sourceParquetPath,
        effectiveOrgConfig.column,
        Object.keys(effectiveOrgConfig.roles),
      );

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
        values: compiled.distinctSubjects,
        classRows,
        sourceRows,
        config: effectiveOrgConfig,
        clients,
        onProgress: async (update) => {
          const fraction =
            0.74 + (update.done / Math.max(update.total, 1)) * 0.18;
          await updateProgress(
            "running",
            `resolving ${update.phase.replace("-", " ")} ${update.done}/${update.total}`,
            fraction,
          );
        },
      });

      const catalogPath = path.join(tmpDir, ORGANISM_SIDECAR_FILES.catalog);
      const indexPath = path.join(tmpDir, ORGANISM_SIDECAR_FILES.searchIndex);
      const previewPath = path.join(tmpDir, ORGANISM_SIDECAR_FILES.preview);
      await writeOrganismCatalogParquet(enrichedRows, catalogPath);
      writeFileSync(
        indexPath,
        serializeOrganismSearchIndex(
          enrichedRows,
          effectiveOrgConfig.column,
        ),
      );
      writeFileSync(
        previewPath,
        JSON.stringify(
          previewPayloadFromCatalog(enrichedRows, effectiveOrgConfig),
        ),
      );

      await putObject(
        catalogPath,
        buildTaxonProductRemote(
          slug,
          sourceUuid,
          stableId,
          nextTaxonRev,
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
          nextTaxonRev,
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
          nextTaxonRev,
          ORGANISM_SIDECAR_FILES.preview,
        ).remote,
        JSON_CONTENT_TYPE,
      );

      compiledTaxonRevision = nextTaxonRev;
      compiledTaxonRemote = taxonPrefix.remote;
      compiledOrganism = organismInfoFromConfig(
        effectiveOrgConfig,
        "admin",
        organismClassificationCounts(enrichedRows),
      );
    }
  }

  await updateProgress("running", "committing v2 revision", 0.96);
  await pgClient.query(
    `select complete_overlay_data_table_v2_compile(
       $1::uuid,
       $2::integer,
       $3::text,
       $4::integer,
       $5::jsonb,
       $6::jsonb,
       $7::integer,
       $8::text
     )`,
    [
      taskId,
      nextRev,
      prefixTarget.remote,
      compiled.rowCount,
      compiledOrganism ? JSON.stringify(compiledOrganism) : null,
      compiled.derivedTemporal ? JSON.stringify(compiled.derivedTemporal) : null,
      compiledTaxonRevision,
      compiledTaxonRemote,
    ],
  );

  // Best-effort pruning of previous `taxon/{prevRev}/` directory if replaced
  // and no other active row references it.
  if (
    prevTaxonRemote &&
    compiledTaxonRemote &&
    prevTaxonRemote !== compiledTaxonRemote
  ) {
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

  // Best-effort pruning of previous `v2/{prevRev}/` directory if no other
  // active row (e.g. a published copy sharing `stable_id`) still references it.
  if (prevRemote && prevRemote !== prefixTarget.remote) {
    try {
      const refQ = await pgClient.query(
        `select exists(
           select 1
           from overlay_data_tables
           where deleted_at is null
             and derived_product_remote = $1
         ) as still_referenced`,
        [prevRemote],
      );
      if (!refQ.rows[0]?.still_referenced) {
        const deletedCount = await deleteR2Prefix(prevRemote);
        console.log(
          `[data-tables-handler] pruned ${deletedCount} objects from unreferenced previous revision ${prevRemote}`,
        );
      } else {
        console.log(
          `[data-tables-handler] preserving previous revision ${prevRemote} (still referenced by another active row)`,
        );
      }
    } catch (pruneErr) {
      console.warn(
        `[data-tables-handler] failed to prune previous revision ${prevRemote}: ${(pruneErr as Error).message}`,
      );
    }
  }

  return {
    derivedProductRevision: nextRev,
    derivedProductRemote: prefixTarget.remote,
    rowCount: compiled.rowCount,
    ...(compiledOrganism ? { organism: compiledOrganism } : {}),
  };
}
