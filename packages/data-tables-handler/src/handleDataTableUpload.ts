import { dirSync } from "tmp";
import * as path from "path";
import { rewriteParquetClustered } from "./clusterParquet";
import { copyFileSync, linkSync, readFileSync, writeFileSync } from "fs";
import {
  isDataTableOrganismConfig,
  isDataTableTemporalConfig,
  isOrganismInfo,
  sourceColumnNames,
  validateDataTableCoverage,
  type DataTableNodataValue,
  type DataTableTemporalConfig,
  type GeostatsAttribute,
} from "@seasketch/geostats-types";
import { getClient } from "./lambda-db-client";
import {
  buildCsvContentDisposition,
  buildR2Remote,
  buildV2SourceRemote,
  copySiblingObject,
  CSV_CONTENT_TYPE,
  getR2Object,
  getStagingObject,
  putObject,
  storedCsvObjectName,
  tryGetR2Object,
} from "./remotes";
import { handleCompileV2 } from "./v2/compileV2";
import {
  handleClassifyTaxa,
  handleTaxonSourceUpload,
} from "./v2/taxonSource";
import {
  copyCoverageSidecar,
  copyOrganismSidecars,
  runOrganismEnrichment,
} from "./handleOrganismReprocess";
import {
  configFromStoredTemporal,
  deriveWhenColumnsOnParquet,
  missingSourceColumns,
} from "./deriveWhenColumns";
import {
  applyNodataValuesOnParquet,
  configFromStoredNodata,
  parseNodataConfig,
} from "./applyNodataValues";
import {
  assertUnmatchedRecordFractionAllowed,
  getGeostatsLayer,
  validateJoinColumnChoice,
} from "./validateJoinColumn";
import {
  computeColumnStatsFromParquet,
  countParquetJoinMatches,
  filterParquetByJoinValues,
  processCsvWithDuckDb,
  readJoinValues,
} from "./processWithDuckDb";
import type {
  DataTableUploadProcessingOptions,
  DataTablesHandlerRequest,
  DataTablesHandlerResponse,
} from "./types";

const PARQUET_CONTENT_TYPE = "application/vnd.apache.parquet";
const JSON_CONTENT_TYPE = "application/json; charset=utf-8";

function clusterHintsFromTable(
  row: {
    required_filter_columns?: string[] | null;
    organism?: unknown;
    temporal?: unknown;
    additional_replicate_identifiers?: string[] | null;
    subject_column?: string | null;
  } | undefined,
  joinColumn: string,
) {
  const temporal = configFromStoredTemporal(row?.temporal);
  return {
    joinColumn,
    organismColumn: isOrganismInfo(row?.organism)
      ? row.organism.column
      : undefined,
    subjectColumn:
      row?.subject_column ||
      (isOrganismInfo(row?.organism) ? row.organism.column : undefined),
    requiredFilterColumns: Array.isArray(row?.required_filter_columns)
      ? row.required_filter_columns
      : undefined,
    temporalColumns: temporal
      ? sourceColumnNames(temporal.sourceColumns)
      : undefined,
    replicateColumns: Array.isArray(row?.additional_replicate_identifiers)
      ? row.additional_replicate_identifiers
      : undefined,
  };
}

function defaultTableName(filename: string): string {
  return filename.replace(/\.[^.]+$/, "");
}

function logDebug(message: string, details?: Record<string, unknown>) {
  const suffix = details ? ` ${JSON.stringify(details)}` : "";
  console.log(`[data-tables-handler] ${message}${suffix}`);
}

/**
 * Keep the original upload reachable after a reprocess writes a new prefix.
 * Returns the filename when the object was copied.
 */
async function copyOriginalCsv(
  fromParquetRemote: string,
  toParquetRemote: string,
  filename: string | null | undefined,
): Promise<string | null> {
  const name = typeof filename === "string" ? filename.trim() : "";
  if (!name || name.includes("/") || name.includes("\\") || name.includes("..")) {
    logDebug("no original csv to copy", { fromParquetRemote, toParquetRemote });
    return null;
  }
  const copied = await copySiblingObject(
    fromParquetRemote,
    toParquetRemote,
    name,
    CSV_CONTENT_TYPE,
  );
  logDebug(copied ? "copied original csv" : "no original csv to copy", {
    fromParquetRemote,
    toParquetRemote,
    filename: name,
  });
  return copied ? name : null;
}

/**
 * Keep a second name for the staged CSV. DuckDB may delete the download
 * after rewriting a non-UTF-8 file, and a hard link keeps the original bytes
 * without copying a multi-gigabyte upload.
 */
function retainOriginalCsv(csvPath: string, sourceCsvPath: string) {
  try {
    linkSync(csvPath, sourceCsvPath);
  } catch {
    copyFileSync(csvPath, sourceCsvPath);
  }
}

export default async function handleDataTableUpload(
  request: DataTablesHandlerRequest,
): Promise<DataTablesHandlerResponse> {
  const {
    taskId,
    uploadId,
    objectKey,
    slug,
    sourceUuid,
    skipLoggingProgress,
  } = request;
  logDebug("starting upload", {
    taskId,
    uploadId,
    objectKey,
    slug,
    sourceUuid,
    skipLoggingProgress: Boolean(skipLoggingProgress),
  });

  const tmpobj = dirSync({ unsafeCleanup: true, keep: false, prefix: "dt-" });
  const csvPath = path.join(tmpobj.name, "input.csv");
  const parquetPath = path.join(tmpobj.name, "data.parquet");
  const statsPath = path.join(tmpobj.name, "column-stats.json");

  // Established inside try so that connection failures are still reported to
  // the caller; if the DB is unreachable the job fails via timeout instead.
  let pgClient: Awaited<ReturnType<typeof getClient>> | null = null;

  const updateProgress = async (
    state: "running" | "complete" | "failed",
    progressMessage: string,
    progress?: number,
  ) => {
    if (skipLoggingProgress || !pgClient) return;
    logDebug("updateProgress", { taskId, state, progressMessage, progress });
    if (progress !== undefined) {
      const result = await pgClient.query(
        `update project_background_jobs set state = $1, progress = least($2::numeric, 1.0::numeric), progress_message = $3 where id = $4`,
        [state, progress, progressMessage, taskId],
      );
      if (state === "running" && result.rowCount === 0) {
        throw new Error("Job cancelled");
      }
    } else {
      const result = await pgClient.query(
        `update project_background_jobs set state = $1, progress_message = $2 where id = $3`,
        [state, progressMessage, taskId],
      );
      if (state === "running" && result.rowCount === 0) {
        throw new Error("Job cancelled");
      }
    }
  };

  try {
    if (!sourceUuid) {
      throw new Error(
        "sourceUuid is required to store data tables under the parent layer path",
      );
    }
    pgClient = await getClient();
    await updateProgress("running", "downloading", 0.05);

    const uploadQ = await pgClient.query(
      `select filename, content_type, processing_options, overlay_geostats, overlay_join_column,
              replace_overlay_data_table_id, reprocess_of_overlay_data_table_id,
              temporal_config, nodata_config, organism_config
       from overlay_data_table_uploads where id = $1`,
      [uploadId],
    );
    if (!uploadQ.rows[0]) {
      throw new Error("Upload record not found");
    }
    const upload = uploadQ.rows[0];
    const processingOptions = (upload.processing_options ||
      {}) as DataTableUploadProcessingOptions;
    const joinColumn = processingOptions.joinColumn;
    const overlayJoinColumn =
      processingOptions.overlayJoinColumn || upload.overlay_join_column;
    if (!joinColumn || !overlayJoinColumn) {
      throw new Error("Join column and overlay join column are required");
    }

    const temporalConfig = isDataTableTemporalConfig(upload.temporal_config)
      ? (upload.temporal_config as DataTableTemporalConfig)
      : null;
    const jobNodata = parseNodataConfig(upload.nodata_config);
    const isReprocess = Boolean(upload.reprocess_of_overlay_data_table_id);
    const organismConfig = isDataTableOrganismConfig(upload.organism_config)
      ? upload.organism_config
      : null;

    if (processingOptions.kind === "compile_v2") {
      const targetTableId =
        Number(processingOptions.tableId) ||
        Number(upload.reprocess_of_overlay_data_table_id);
      if (!targetTableId) {
        throw new Error("compile_v2 job is missing target tableId");
      }
      const compiled = await handleCompileV2({
        pgClient,
        taskId,
        uploadId,
        slug,
        sourceUuid,
        tableId: targetTableId,
        targetRevision: processingOptions.targetRevision,
        pendingConfig: processingOptions.pendingConfig,
        uploadOrganismConfig: upload.organism_config,
        tmpDir: tmpobj.name,
        updateProgress,
      });
      return {
        success: {
          uploadId,
          rowCount: compiled.rowCount,
          derivedProductRevision: compiled.derivedProductRevision,
          derivedProductRemote: compiled.derivedProductRemote,
          ...(compiled.organism ? { organism: compiled.organism } : {}),
        },
      };
    }

    if (
      processingOptions.kind === "taxon_source" ||
      processingOptions.kind === "classify_taxa"
    ) {
      const targetTableId =
        Number(processingOptions.tableId) ||
        Number(upload.reprocess_of_overlay_data_table_id);
      if (!targetTableId) {
        throw new Error(
          `${processingOptions.kind} job is missing target tableId`,
        );
      }
      if (!organismConfig) {
        throw new Error(
          `${processingOptions.kind} job is missing valid organism_config`,
        );
      }
      let stableId = processingOptions.stableId;
      if (!stableId) {
        const sQ = await pgClient.query(
          `select stable_id from overlay_data_tables where id = $1`,
          [targetTableId],
        );
        stableId = sQ.rows[0]?.stable_id;
      }
      if (!stableId) {
        throw new Error(
          `${processingOptions.kind} job could not resolve table stable_id`,
        );
      }
      if (
        processingOptions.kind === "taxon_source" &&
        processingOptions.targetTaxonRevision === undefined
      ) {
        const result = await handleTaxonSourceUpload({
          pgClient,
          taskId,
          uploadId,
          objectKey,
          uploadedFilename: upload.filename || undefined,
          slug,
          sourceUuid,
          tableId: targetTableId,
          stableId,
          organismConfig,
          tmpDir: tmpobj.name,
          updateProgress,
        });
        return {
          success: {
            uploadId,
            taxonSourceRemote: result.taxonSourceRemote,
            organism: result.organism,
          },
        };
      }
      const result = await handleClassifyTaxa({
        pgClient,
        taskId,
        uploadId,
        objectKey:
          processingOptions.kind === "taxon_source" ? objectKey : undefined,
        uploadedFilename:
          processingOptions.kind === "taxon_source"
            ? upload.filename || undefined
            : undefined,
        slug,
        sourceUuid,
        tableId: targetTableId,
        stableId,
        targetTaxonRevision: processingOptions.targetTaxonRevision,
        keepExistingTaxonSource: processingOptions.keepExistingTaxonSource,
        organismConfig,
        tmpDir: tmpobj.name,
        updateProgress,
      });
      return {
        success: {
          uploadId,
          taxonSourceRemote: result.taxonSourceRemote || undefined,
          organism: result.organism,
        },
      };
    }

    if (processingOptions.kind === "coverage") {
      if (!upload.reprocess_of_overlay_data_table_id) {
        throw new Error("Coverage upload is missing its data table");
      }
      const sourceQ = await pgClient.query(
        `select parquet_remote, column_stats_remote, subject_column,
                observation_detail_columns, visualization_columns, join_column, temporal
         from overlay_data_tables where id = $1`,
        [upload.reprocess_of_overlay_data_table_id],
      );
      const source = sourceQ.rows[0];
      if (!source?.parquet_remote) {
        throw new Error("Source data table parquet is missing");
      }
      const subjectColumn =
        processingOptions.subjectColumn || source.subject_column;
      if (!subjectColumn) {
        throw new Error("Choose a subject column before uploading coverage");
      }
      await updateProgress("running", "validating coverage", 0.4);
      await getStagingObject(path.join(tmpobj.name, "coverage.json"), objectKey);
      const parsed = JSON.parse(
        readFileSync(path.join(tmpobj.name, "coverage.json"), "utf8"),
      );
      let surveyColumns: string[] = [];
      if (source.column_stats_remote) {
        const statsPathLocal = path.join(tmpobj.name, "column-stats.json");
        if (await tryGetR2Object(source.column_stats_remote, statsPathLocal)) {
          const stats = JSON.parse(readFileSync(statsPathLocal, "utf8")) as {
            columns?: GeostatsAttribute[];
          };
          const details = new Set<string>(
            source.observation_detail_columns || [],
          );
          const values = new Set<string>(source.visualization_columns || []);
          const numericWhenEmpty = (source.visualization_columns || []).length === 0;
          surveyColumns = (stats.columns || [])
            .map((column) => column.attribute)
            .filter((name) => {
              if (!name || name === subjectColumn) return false;
              if (name === source.join_column) return false;
              if (name.startsWith("_when_")) return false;
              if (details.has(name)) return false;
              if (values.has(name)) return false;
              if (numericWhenEmpty) {
                const column = (stats.columns || []).find(
                  (item) => item.attribute === name,
                );
                if (column?.type === "number") return false;
              }
              return true;
            });
        }
      }
      const validation = validateDataTableCoverage(parsed, {
        subjectColumn,
        surveyColumns,
      });
      if (validation.errors.length > 0) {
        const message = validation.errors
          .map((issue) =>
            issue.index < 0
              ? issue.message
              : `Record ${issue.index + 1}: ${issue.message}`,
          )
          .join("\n");
        throw new Error(message);
      }
      const parquetDir = String(source.parquet_remote).replace(/\/[^/]+$/, "");
      const beside = `${parquetDir}/coverage.json`;
      await putObject(
        path.join(tmpobj.name, "coverage.json"),
        beside,
        JSON_CONTENT_TYPE,
      );
      await pgClient.query(
        `select complete_overlay_data_table_coverage($1::uuid, $2::text)`,
        [taskId, beside],
      );
      return {
        success: {
          uploadId,
          coverageRemote: beside,
        },
      };
    }

    if (organismConfig) {
      if (!upload.reprocess_of_overlay_data_table_id) {
        throw new Error("Organism enrichment is missing reprocess_of_overlay_data_table_id");
      }
      const sourceQ = await pgClient.query(
        `select parquet_remote, column_stats_remote, source_parquet_remote,
                join_column, required_filter_columns, source_csv_filename
         from overlay_data_tables where id = $1`,
        [upload.reprocess_of_overlay_data_table_id],
      );
      if (!sourceQ.rows[0]?.parquet_remote) {
        throw new Error("Source data table parquet is missing");
      }
      await updateProgress("running", "downloading parquet", 0.1);
      await getR2Object(sourceQ.rows[0].parquet_remote, parquetPath);
      const parquetTarget = buildR2Remote(
        slug,
        sourceUuid,
        uploadId,
        "data.parquet",
      );
      const statsTarget = buildR2Remote(
        slug,
        sourceUuid,
        uploadId,
        "column-stats.json",
      );
      const sourceTarget = buildR2Remote(
        slug,
        sourceUuid,
        uploadId,
        "source.parquet",
      );
      let classCsvPath: string | undefined;
      const looksLikeCsv =
        /\.csv$/i.test(String(upload.filename || "")) ||
        String(upload.content_type || "").includes("csv");
      if (looksLikeCsv) {
        classCsvPath = path.join(tmpobj.name, "class.csv");
        await getStagingObject(classCsvPath, objectKey);
      }
      const { organism } = await runOrganismEnrichment({
        parquetPath,
        parquetRemote: parquetTarget.remote,
        config: organismConfig,
        joinColumn: sourceQ.rows[0].join_column || joinColumn,
        requiredFilterColumns: Array.isArray(
          sourceQ.rows[0].required_filter_columns
        )
          ? sourceQ.rows[0].required_filter_columns
          : undefined,
        classCsvPath,
        slug,
        sourceUuid,
        uploadId,
        tmpDir: tmpobj.name,
        updateProgress: (state, message, progress) =>
          updateProgress(state, message, progress),
      });
      await updateProgress("running", "uploading", 0.94);
      await putObject(parquetPath, parquetTarget.remote, PARQUET_CONTENT_TYPE);
      await copyCoverageSidecar(
        sourceQ.rows[0].parquet_remote,
        parquetTarget.remote,
      );
      const copiedCsv = await copyOriginalCsv(
        sourceQ.rows[0].parquet_remote,
        parquetTarget.remote,
        sourceQ.rows[0].source_csv_filename,
      );
      if (sourceQ.rows[0].source_csv_filename && !copiedCsv) {
        await pgClient.query(
          `update overlay_data_tables set source_csv_filename = null where id = $1`,
          [upload.reprocess_of_overlay_data_table_id],
        );
      }
      const statsPathLocal = path.join(tmpobj.name, "column-stats.json");
      if (
        !(await tryGetR2Object(
          sourceQ.rows[0].column_stats_remote,
          statsPathLocal,
        ))
      ) {
        throw new Error("Source data table column-stats.json is missing");
      }
      await putObject(statsPathLocal, statsTarget.remote, JSON_CONTENT_TYPE);
      let sourceParquetRemote = sourceQ.rows[0].source_parquet_remote || null;
      const sourceCopyPath = path.join(tmpobj.name, "source-copy.parquet");
      if (
        sourceParquetRemote &&
        (await tryGetR2Object(sourceParquetRemote, sourceCopyPath))
      ) {
        await putObject(sourceCopyPath, sourceTarget.remote, PARQUET_CONTENT_TYPE);
        sourceParquetRemote = sourceTarget.remote;
      }
      const result = {
        uploadId,
        organism,
        parquetRemote: parquetTarget.remote,
        columnStatsRemote: statsTarget.remote,
        sourceParquetRemote,
      };
      logDebug("organism enrichment complete, enqueueing outputs job", {
        taskId,
        uploadId,
        parquetRemote: result.parquetRemote,
        classifiedCount:
          result.organism &&
          typeof result.organism === "object" &&
          "classifiedCount" in result.organism
            ? result.organism.classifiedCount
            : undefined,
      });
      await pgClient.query(
        `SELECT graphile_worker.add_job('processDataTableUploadOutputs', $1::json)`,
        [JSON.stringify({ jobId: taskId, data: result })],
      );
      return { success: result };
    }

    if (isReprocess) {
      const sourceQ = await pgClient.query(
        `select name, join_column, overlay_join_column, parquet_remote,
                source_parquet_remote, temporal, nodata_values,
                required_filter_columns, organism,
                additional_replicate_identifiers, subject_column,
                source_csv_filename
         from overlay_data_tables where id = $1`,
        [upload.reprocess_of_overlay_data_table_id],
      );
      if (!sourceQ.rows[0]?.parquet_remote) {
        throw new Error("Source data table parquet is missing");
      }
      if (processingOptions.clusterOnly) {
        await updateProgress("running", "reindexing", 0.2);
        await getR2Object(sourceQ.rows[0].parquet_remote, parquetPath);
        const clusterHints = clusterHintsFromTable(sourceQ.rows[0], joinColumn);
        await rewriteParquetClustered(parquetPath, clusterHints);
        const tableName =
          processingOptions.name ||
          sourceQ.rows[0].name ||
          defaultTableName(upload.filename);
        const columnStats = await computeColumnStatsFromParquet(
          parquetPath,
          tableName,
          {
            column: joinColumn,
            overlayAttribute: overlayJoinColumn,
            matchRate: 1,
            matchedRows: sourceQ.rows[0].row_count || 0,
            unmatchedRows: 0,
            unmatchedOverlayValues: 0,
          },
        );
        writeFileSync(statsPath, JSON.stringify(columnStats));
        const parquetTarget = buildR2Remote(slug, sourceUuid, uploadId, "data.parquet");
        const statsTarget = buildR2Remote(slug, sourceUuid, uploadId, "column-stats.json");
        const sourceTarget = buildR2Remote(slug, sourceUuid, uploadId, "source.parquet");
        await putObject(parquetPath, parquetTarget.remote, PARQUET_CONTENT_TYPE);
        await putObject(statsPath, statsTarget.remote, JSON_CONTENT_TYPE);
        if (sourceQ.rows[0].source_parquet_remote) {
          const sourceCopyPath = path.join(tmpobj.name, "source.parquet");
          if (await tryGetR2Object(sourceQ.rows[0].source_parquet_remote, sourceCopyPath)) {
            await putObject(sourceCopyPath, sourceTarget.remote, PARQUET_CONTENT_TYPE);
          }
        }
        await copyOrganismSidecars(sourceQ.rows[0].parquet_remote, parquetTarget.remote);
        const copiedCsv = await copyOriginalCsv(
          sourceQ.rows[0].parquet_remote,
          parquetTarget.remote,
          sourceQ.rows[0].source_csv_filename,
        );
        const result = {
          uploadId,
          name: tableName,
          joinColumn,
          overlayJoinColumn,
          rowCount: columnStats.rowCount,
          parquetRemote: parquetTarget.remote,
          columnStatsRemote: statsTarget.remote,
          sourceParquetRemote:
            sourceQ.rows[0].source_parquet_remote || sourceTarget.remote,
          ...(sourceQ.rows[0].temporal ? { temporal: sourceQ.rows[0].temporal } : {}),
          nodataValues: configFromStoredNodata(sourceQ.rows[0].nodata_values)?.values ?? [],
          sourceCsvFilename: copiedCsv ?? "",
        };
        await pgClient.query(
          `SELECT graphile_worker.add_job('processDataTableUploadOutputs', $1::json)`,
          [JSON.stringify({ jobId: taskId, data: result })],
        );
        return { success: result };
      }
      const nextTemporal =
        temporalConfig || configFromStoredTemporal(sourceQ.rows[0].temporal);
      const nextNodata =
        jobNodata || configFromStoredNodata(sourceQ.rows[0].nodata_values);
      if (!nextTemporal && !nextNodata) {
        throw new Error("Reprocess job is missing temporal_config or nodata_config");
      }
      const sourceRemote =
        sourceQ.rows[0].source_parquet_remote || sourceQ.rows[0].parquet_remote;
      await updateProgress("running", "downloading parquet", 0.1);
      await getR2Object(sourceRemote, parquetPath);
      const sourceParquetPath = path.join(tmpobj.name, "source.parquet");
      copyFileSync(parquetPath, sourceParquetPath);
      let appliedNodata: DataTableNodataValue[] = nextNodata?.values ?? [];
      let rowCount = 0;
      const clusterHints = clusterHintsFromTable(sourceQ.rows[0], joinColumn);
      if (nextNodata) {
        await updateProgress("running", "applying no-data values", 0.25);
        const nodataResult = await applyNodataValuesOnParquet(
          parquetPath,
          nextNodata.values,
          [joinColumn],
          clusterHints,
        );
        appliedNodata = nodataResult.values;
        rowCount = nodataResult.rowCount;
        logDebug("nodata values applied", {
          values: appliedNodata,
          rowCount: nodataResult.rowCount,
        });
      }
      let derivedTemporal: unknown = sourceQ.rows[0].temporal ?? undefined;
      if (nextTemporal) {
        await updateProgress("running", "deriving temporal columns", 0.35);
        const derived = await deriveWhenColumnsOnParquet(
          parquetPath,
          nextTemporal,
          clusterHints,
        );
        derivedTemporal = derived.temporal;
        rowCount = derived.rowCount;
        logDebug("temporal columns derived", {
          parseableCount: derived.parseableCount,
          unparseableCount: derived.unparseableCount,
        });
      }
      await updateProgress("running", "computing stats", 0.6);
      const tableName =
        processingOptions.name ||
        sourceQ.rows[0].name ||
        defaultTableName(upload.filename);
      const columnStats = await computeColumnStatsFromParquet(
        parquetPath,
        tableName,
        {
          column: joinColumn,
          overlayAttribute: overlayJoinColumn,
          matchRate: 1,
          matchedRows: rowCount,
          unmatchedRows: 0,
          unmatchedOverlayValues: 0,
        },
      );
      writeFileSync(statsPath, JSON.stringify(columnStats));
      await updateProgress("running", "uploading", 0.8);
      const parquetTarget = buildR2Remote(
        slug,
        sourceUuid,
        uploadId,
        "data.parquet",
      );
      const sourceTarget = buildR2Remote(
        slug,
        sourceUuid,
        uploadId,
        "source.parquet",
      );
      const statsTarget = buildR2Remote(
        slug,
        sourceUuid,
        uploadId,
        "column-stats.json",
      );
      await putObject(sourceParquetPath, sourceTarget.remote, PARQUET_CONTENT_TYPE);
      await putObject(parquetPath, parquetTarget.remote, PARQUET_CONTENT_TYPE);
      await putObject(statsPath, statsTarget.remote, JSON_CONTENT_TYPE);
      await copyOrganismSidecars(
        sourceQ.rows[0].parquet_remote,
        parquetTarget.remote,
      );
      const copiedCsv = await copyOriginalCsv(
        sourceQ.rows[0].parquet_remote,
        parquetTarget.remote,
        sourceQ.rows[0].source_csv_filename,
      );
      const result = {
        uploadId,
        name: tableName,
        joinColumn,
        overlayJoinColumn,
        rowCount,
        parquetRemote: parquetTarget.remote,
        columnStatsRemote: statsTarget.remote,
        sourceParquetRemote: sourceTarget.remote,
        sourceCsvFilename: copiedCsv ?? "",
        ...(derivedTemporal ? { temporal: derivedTemporal } : {}),
        nodataValues: appliedNodata,
      };
      await pgClient.query(
        `SELECT graphile_worker.add_job('processDataTableUploadOutputs', $1::json)`,
        [JSON.stringify({ jobId: taskId, data: result })],
      );
      return { success: result };
    }

    logDebug("downloading staging object", { objectKey, csvPath });
    await getStagingObject(csvPath, objectKey);
    const sourceCsvName = storedCsvObjectName(String(upload.filename || ""));
    const sourceCsvPath = path.join(tmpobj.name, "original-upload.csv");
    retainOriginalCsv(csvPath, sourceCsvPath);
    await updateProgress("running", "processing", 0.2);

    logDebug("processing csv with duckdb", { csvPath, parquetPath });
    const { rowCount: importedRowCount, headers } = await processCsvWithDuckDb(
      csvPath,
      parquetPath,
      processingOptions,
    );
    logDebug("csv processed", {
      rowCount: importedRowCount,
      columnCount: headers.length,
    });

    const joinValues = await readJoinValues(parquetPath, joinColumn);
    const layer = getGeostatsLayer(upload.overlay_geostats);
    const joinValidation = validateJoinColumnChoice(
      headers,
      joinColumn,
      overlayJoinColumn,
      layer,
      joinValues,
    );
    logDebug("join validation complete", {
      joinColumn,
      overlayJoinColumn,
      matchRate: joinValidation.matchRate,
      matchedRows: joinValidation.matchedRows,
      unmatchedRows: joinValidation.unmatchedRows,
      histogramComplete: joinValidation.histogramComplete,
    });

    let rowCount = Math.trunc(Number(importedRowCount));
    let droppedJoinValues: string[] = [];
    let droppedRowCount = 0;
    const canDropUnmatched =
      joinValidation.histogramComplete &&
      joinValidation.unmatchedJoinValues.length > 0;
    if (canDropUnmatched) {
      droppedJoinValues = [...joinValidation.unmatchedJoinValues].sort((a, b) =>
        a.localeCompare(b),
      );
      const matchCounts = await countParquetJoinMatches(
        parquetPath,
        joinColumn,
        joinValidation.matchedJoinValues,
      );
      assertUnmatchedRecordFractionAllowed(
        matchCounts.unmatchedRowCount,
        matchCounts.totalRowCount,
        droppedJoinValues,
      );
      await updateProgress("running", "dropping unmatched sites", 0.45);
      const filtered = await filterParquetByJoinValues(
        parquetPath,
        joinColumn,
        joinValidation.matchedJoinValues,
      );
      rowCount = filtered.rowCount;
      droppedRowCount = filtered.droppedRowCount;
      logDebug("dropped unmatched join values", {
        droppedSites: droppedJoinValues.length,
        droppedRowCount,
        remainingRowCount: rowCount,
      });
    }

    let derivedTemporal: unknown = undefined;
    let temporalReplaceWarning: string | undefined;
    let appliedNodata: DataTableNodataValue[] = [];
    const sourceParquetPath = path.join(tmpobj.name, "source.parquet");
    copyFileSync(parquetPath, sourceParquetPath);
    if (upload.replace_overlay_data_table_id) {
      const prevQ = await pgClient.query(
        `select temporal, nodata_values, parquet_remote,
                required_filter_columns, organism
         from overlay_data_tables where id = $1`,
        [upload.replace_overlay_data_table_id],
      );
      const replaceClusterHints = clusterHintsFromTable(prevQ.rows[0], joinColumn);
      const prevNodata =
        jobNodata || configFromStoredNodata(prevQ.rows[0]?.nodata_values);
      if (prevNodata && prevNodata.values.length > 0) {
        await updateProgress("running", "applying no-data values", 0.5);
        const nodataResult = await applyNodataValuesOnParquet(
          parquetPath,
          prevNodata.values,
          [joinColumn],
          replaceClusterHints,
        );
        appliedNodata = nodataResult.values;
        logDebug("csv replace applied nodata values", {
          values: appliedNodata,
        });
      }
      const prevConfig =
        temporalConfig || configFromStoredTemporal(prevQ.rows[0]?.temporal);
      if (prevConfig) {
        const missing = missingSourceColumns(
          headers,
          prevConfig.sourceColumns,
        );
        if (missing.length > 0) {
          temporalReplaceWarning = `Missing date columns: ${missing.join(", ")}`;
          logDebug("csv replace skipped temporal re-derive; missing columns", {
            missing,
          });
        } else {
          try {
            await updateProgress("running", "deriving temporal columns", 0.55);
            const derived = await deriveWhenColumnsOnParquet(
              parquetPath,
              prevConfig,
              replaceClusterHints,
            );
            derivedTemporal = derived.temporal;
            logDebug("csv replace re-derived temporal columns", {
              parseableCount: derived.parseableCount,
              unparseableCount: derived.unparseableCount,
            });
          } catch (deriveError) {
            const message = (deriveError as Error).message;
            temporalReplaceWarning = message;
            logDebug("csv replace could not re-derive temporal columns", {
              message,
            });
          }
        }
      }
    }

    await updateProgress("running", "computing stats", 0.6);

    const tableName =
      processingOptions.name || defaultTableName(upload.filename);
    const DROPPED_VALUES_LIMIT = 500;
    const columnStats = await computeColumnStatsFromParquet(
      parquetPath,
      tableName,
      {
        column: joinColumn,
        overlayAttribute: overlayJoinColumn,
        matchRate: joinValidation.matchRate,
        matchedRows: joinValidation.matchedRows,
        unmatchedRows: joinValidation.unmatchedRows,
        unmatchedOverlayValues: joinValidation.unmatchedOverlayValues,
        ...(droppedJoinValues.length > 0
          ? {
              droppedJoinValues: droppedJoinValues.slice(
                0,
                DROPPED_VALUES_LIMIT,
              ),
              droppedRowCount,
            }
          : {}),
      },
    );
    if (temporalReplaceWarning) {
      columnStats.temporalReplaceWarning = temporalReplaceWarning;
    }

    writeFileSync(statsPath, JSON.stringify(columnStats));

    await updateProgress("running", "uploading", 0.8);

    const isV2DraftUpload =
      String(processingOptions.initialDerivedProductVersion ?? "") === "0";
    const csvContentDisposition = buildCsvContentDisposition(sourceCsvName);

    if (isV2DraftUpload) {
      let stableIdForSource = processingOptions.stableId;
      if (!stableIdForSource && upload.replace_overlay_data_table_id) {
        const prevStableQ = await pgClient.query(
          `select stable_id from overlay_data_tables where id = $1`,
          [upload.replace_overlay_data_table_id],
        );
        stableIdForSource = prevStableQ.rows[0]?.stable_id;
      }
      const sourceGroupId = stableIdForSource || uploadId;
      const sourceTarget = buildV2SourceRemote(
        slug,
        sourceUuid,
        sourceGroupId,
        uploadId,
        "source.parquet",
      );
      const statsTarget = buildV2SourceRemote(
        slug,
        sourceUuid,
        sourceGroupId,
        uploadId,
        "column-stats.json",
      );
      const sourceCsvTarget = buildV2SourceRemote(
        slug,
        sourceUuid,
        sourceGroupId,
        uploadId,
        "original.csv",
      );
      await putObject(
        sourceParquetPath,
        sourceTarget.remote,
        PARQUET_CONTENT_TYPE,
      );
      await putObject(statsPath, statsTarget.remote, JSON_CONTENT_TYPE);
      await putObject(sourceCsvPath, sourceCsvTarget.remote, CSV_CONTENT_TYPE, {
        contentDisposition: csvContentDisposition,
      });

      const result = {
        uploadId,
        name: tableName,
        joinColumn,
        overlayJoinColumn,
        rowCount,
        parquetRemote: sourceTarget.remote,
        columnStatsRemote: statsTarget.remote,
        sourceParquetRemote: sourceTarget.remote,
        sourceCsvFilename: sourceCsvName,
        ...(derivedTemporal ? { temporal: derivedTemporal } : {}),
        nodataValues: appliedNodata,
      };
      logDebug("v2 draft upload complete, enqueueing outputs job", {
        taskId,
        uploadId,
        rowCount: result.rowCount,
        sourceParquetRemote: result.sourceParquetRemote,
      });
      await pgClient.query(
        `SELECT graphile_worker.add_job('processDataTableUploadOutputs', $1::json)`,
        [JSON.stringify({ jobId: taskId, data: result })],
      );
      return { success: result };
    }

    const parquetTarget = buildR2Remote(
      slug,
      sourceUuid,
      uploadId,
      "data.parquet",
    );
    const sourceTarget = buildR2Remote(
      slug,
      sourceUuid,
      uploadId,
      "source.parquet",
    );
    const statsTarget = buildR2Remote(
      slug,
      sourceUuid,
      uploadId,
      "column-stats.json",
    );
    const sourceCsvTarget = buildR2Remote(
      slug,
      sourceUuid,
      uploadId,
      sourceCsvName,
    );
    await putObject(sourceParquetPath, sourceTarget.remote, PARQUET_CONTENT_TYPE);
    await putObject(parquetPath, parquetTarget.remote, PARQUET_CONTENT_TYPE);
    await putObject(statsPath, statsTarget.remote, JSON_CONTENT_TYPE);
    await putObject(sourceCsvPath, sourceCsvTarget.remote, CSV_CONTENT_TYPE, {
      contentDisposition: csvContentDisposition,
    });
    if (upload.replace_overlay_data_table_id) {
      const prevRemoteQ = await pgClient.query(
        `select parquet_remote from overlay_data_tables where id = $1`,
        [upload.replace_overlay_data_table_id],
      );
      if (prevRemoteQ.rows[0]?.parquet_remote) {
        await copyOrganismSidecars(
          prevRemoteQ.rows[0].parquet_remote,
          parquetTarget.remote,
        );
      }
    }

    const result = {
      uploadId,
      name: tableName,
      joinColumn,
      overlayJoinColumn,
      rowCount,
      parquetRemote: parquetTarget.remote,
      columnStatsRemote: statsTarget.remote,
      sourceParquetRemote: sourceTarget.remote,
      sourceCsvFilename: sourceCsvName,
      ...(derivedTemporal ? { temporal: derivedTemporal } : {}),
      nodataValues: appliedNodata,
    };
    logDebug("upload processing complete, enqueueing outputs job", {
      taskId,
      uploadId,
      rowCount: result.rowCount,
      parquetRemote: result.parquetRemote,
    });

    await pgClient.query(
      `SELECT graphile_worker.add_job('processDataTableUploadOutputs', $1::json)`,
      [JSON.stringify({ jobId: taskId, data: result })],
    );

    return { success: result };
  } catch (e) {
    const error = e as Error;
    logDebug("upload failed", {
      taskId,
      uploadId,
      message: error.message,
      stack: error.stack,
    });
    const errorDetails = { message: error.message };
    if (pgClient) {
      try {
        await pgClient.query(
          `select fail_overlay_data_table_upload($1, $2, $3)`,
          [taskId, error.message, JSON.stringify(errorDetails)],
        );
      } catch (failError) {
        logDebug("failed to record job failure", {
          taskId,
          error: (failError as Error).message,
        });
      }
    }
    return { error: error.message, errorDetails };
  } finally {
    tmpobj.removeCallback();
  }
}
