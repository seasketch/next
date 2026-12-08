#!/usr/bin/env npx tsx
/**
 * Phase 0 Primary-Source Oracle & v1 Baseline Harness
 *
 * Runs representative queries across 10 California monitoring table archetypes:
 *   1. Independent DuckDB primary-source oracle directly against `source.parquet`
 *   2. Current v1 query engine (`packages/pmtiles-server/src/dataTables`) against `data.parquet`
 *   3. Exact site-by-site comparison logging every pre-existing v1 vs primary-source delta
 *
 * Run from the @seasketch/next repo root:
 *   npx tsx /path/to/scripts/run-oracle-baseline.ts
 */
import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { pathToFileURL } from "url";

const repoRoot = process.env.SEASKETCH_ROOT || process.cwd();
const outDir = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  "..",
  "baselines"
);
fs.mkdirSync(outDir, { recursive: true });

// Loaded dynamically inside main() so tsx works regardless of CJS/ESM package context
let asyncBufferFromFile: any;
let parquetMetadataAsync: any;
let parseQueryParams: any;
let planQuery: any;
let executeQuery: any;

async function loadV1Modules() {
  const hyparquet = await import(
    pathToFileURL(
      path.join(repoRoot, "node_modules/hyparquet/src/node.js")
    ).href
  );
  asyncBufferFromFile = hyparquet.asyncBufferFromFile;
  parquetMetadataAsync = hyparquet.parquetMetadataAsync;
  parseQueryParams = (
    await import(
      pathToFileURL(
        path.join(repoRoot, "packages/pmtiles-server/src/dataTables/params.ts")
      ).href
    )
  ).parseQueryParams;
  planQuery = (
    await import(
      pathToFileURL(
        path.join(
          repoRoot,
          "packages/pmtiles-server/src/dataTables/engine/plan.ts"
        )
      ).href
    )
  ).planQuery;
  executeQuery = (
    await import(
      pathToFileURL(
        path.join(
          repoRoot,
          "packages/pmtiles-server/src/dataTables/engine/execute.ts"
        )
      ).href
    )
  ).executeQuery;
}

function findR2Sqlite(): string {
  const dir = path.join(
    repoRoot,
    ".data/wrangler/v3/r2/miniflare-R2BucketObject"
  );
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".sqlite") && f !== "metadata.sqlite")
    .map((f) => ({
      path: path.join(dir, f),
      size: fs.statSync(path.join(dir, f)).size,
    }))
    .sort((a, b) => b.size - a.size);
  if (!files.length) throw new Error(`No R2 sqlite index found in ${dir}`);
  return files[0].path;
}

const r2Sqlite = findR2Sqlite();
const blobsDir = path.join(
  repoRoot,
  ".data/wrangler/v3/r2/ssn-tiles-local/blobs"
);

interface TableRow {
  id: number;
  layer: string;
  name: string;
  stable_id: string;
  join_column: string;
  overlay_join_column: string;
  row_count: number;
  calculation_mode: "simple" | "replicates";
  additional_replicate_identifiers: string[];
  within_replicate_operations: Record<string, "sum" | "mean">;
  across_replicate_operations: Record<string, string[]>;
  visualization_columns: string[];
  visualization_ops: string[];
  subject_column: string | null;
  observation_detail_columns: string[];
  coverage_mode: "all_surveyed" | "rows_only" | "coverage_file";
  effort_marker_values: string[];
  excluded_values: Record<string, string[]>;
  nodata_values: (string | number)[];
  temporal_mapping: any;
  parquet_remote: string;
  source_parquet_remote: string;
}

function loadCaliforniaTables(): TableRow[] {
  const sql = `
    SELECT json_agg(row_to_json(t)) FROM (
      SELECT
        odt.id,
        toc.title AS layer,
        odt.name,
        odt.stable_id,
        odt.join_column,
        odt.overlay_join_column,
        odt.row_count,
        odt.calculation_mode,
        odt.additional_replicate_identifiers,
        odt.within_replicate_operations,
        odt.across_replicate_operations,
        odt.visualization_columns,
        odt.visualization_ops,
        odt.subject_column,
        odt.observation_detail_columns,
        odt.coverage_mode,
        odt.effort_marker_values,
        odt.excluded_values,
        odt.nodata_values,
        odt.temporal->'mapping' AS temporal_mapping,
        odt.parquet_remote,
        odt.source_parquet_remote
      FROM overlay_data_tables odt
      JOIN table_of_contents_items toc ON toc.id = odt.table_of_contents_item_id
      WHERE odt.project_id = 4
        AND toc.is_draft = true
        AND odt.deleted_at IS NULL
        AND odt.replaced_by_id IS NULL
      ORDER BY toc.title, odt.name
    ) t;
  `;
  const raw = execFileSync(
    "docker",
    [
      "exec",
      "seasketch_db",
      "psql",
      "-U",
      "postgres",
      "-d",
      "seasketch",
      "-t",
      "-A",
      "-c",
      sql,
    ],
    { encoding: "utf8" }
  );
  return JSON.parse(raw);
}

function r2BlobPath(remoteUrl: string): string {
  const key = remoteUrl.replace(/^r2:\/\/[^/]+\//, "");
  const blobId = execFileSync(
    "sqlite3",
    [
      r2Sqlite,
      `SELECT blob_id FROM _mf_objects WHERE key = '${key.replace(/'/g, "''")}';`,
    ],
    { encoding: "utf8" }
  ).trim();
  if (!blobId) throw new Error(`Missing R2 blob for key ${key}`);
  return path.join(blobsDir, blobId);
}

function quoteIdent(col: string): string {
  return `"${col.replace(/"/g, '""')}"`;
}

function sqlLit(val: string | number): string {
  if (typeof val === "number") return String(val);
  return `'${String(val).replace(/'/g, "''")}'`;
}

function duckdbJson(sql: string): any[] {
  const out = execFileSync("duckdb", ["-json", "-c", sql], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
  if (!out) return [];
  return JSON.parse(out);
}

function getSebastesCodes(fishTable: TableRow): string[] {
  const dirPrefix = fishTable.parquet_remote
    .replace(/^r2:\/\/[^/]+\//, "")
    .replace(/\/data\.parquet$/, "");
  const catalogBlob = r2BlobPath(`r2://ssn-tiles-local/${dirPrefix}/organism-catalog.parquet`);
  const rows = duckdbJson(
    `SELECT value FROM read_parquet('${catalogBlob}') WHERE genus = 'Sebastes' ORDER BY value;`
  );
  return rows.map((r) => r.value);
}

/**
 * Derive SQL expression for _when_start (epoch seconds) directly from source.parquet
 * matching the table's temporal mapping.
 */
function whenStartExpr(mapping: any): { startExpr: string; endExpr: string } | null {
  const src = mapping?.sourceColumns;
  if (!src) return null;
  if (src.kind === "instant") {
    const col = quoteIdent(src.column);
    if (src.format === "year") {
      return {
        startExpr: `epoch(TRY_STRPTIME(CAST(TRY_CAST(${col} AS INTEGER) AS VARCHAR) || '-01-01', '%Y-%m-%d'))::BIGINT`,
        endExpr: `epoch(TRY_STRPTIME(CAST(TRY_CAST(${col} AS INTEGER) + 1 AS VARCHAR) || '-01-01', '%Y-%m-%d'))::BIGINT`,
      };
    }
    if (src.format === "iso") {
      return {
        startExpr: `epoch(TRY_CAST(${col} AS DATE))::BIGINT`,
        endExpr: `(epoch(TRY_CAST(${col} AS DATE))::BIGINT + 86400)`,
      };
    }
    if (src.format === "mdy") {
      return {
        startExpr: `epoch(TRY_STRPTIME(CAST(${col} AS VARCHAR), '%m/%d/%Y'))::BIGINT`,
        endExpr: `(epoch(TRY_STRPTIME(CAST(${col} AS VARCHAR), '%m/%d/%Y'))::BIGINT + 86400)`,
      };
    }
  }
  if (src.kind === "components") {
    const y = `TRY_CAST(${quoteIdent(src.year)} AS INTEGER)`;
    const m = src.month ? `COALESCE(TRY_CAST(${quoteIdent(src.month)} AS INTEGER), 1)` : "1";
    const d = src.day ? `COALESCE(TRY_CAST(${quoteIdent(src.day)} AS INTEGER), 1)` : "1";
    const dtExpr = `TRY_CAST(format('{:04d}-{:02d}-{:02d}', ${y}, ${m}, ${d}) AS DATE)`;
    return {
      startExpr: `epoch(${dtExpr})::BIGINT`,
      endExpr: `(epoch(${dtExpr})::BIGINT + 86400)`,
    };
  }
  return null;
}

interface OracleCase {
  id: string;
  label: string;
  layer: string;
  tableName: string;
  column: string;
  withinOverride?: "sum" | "mean";
  subjectFilter?: string[]; // values for subject_column
  detailFilters?: Record<string, string[]>; // v.<detailCol> filters
  whenRange?: { startIso: string; endIso: string };
  notes?: string;
}

interface SiteStat {
  value: number | null;
  n: number; // replicates with value (or rows in simple mode)
  surveyedReplicates?: number;
}

function runDuckDbOracle(
  table: TableRow,
  spec: OracleCase,
  sourceBlob: string
): { sites: Record<string, SiteStat>; elapsedMs: number; sql: string } {
  const t0 = performance.now();
  const joinCol = quoteIdent(table.join_column);
  const valCol = quoteIdent(spec.column);
  const subjCol = table.subject_column ? quoteIdent(table.subject_column) : null;

  const whenExprs = whenStartExpr(table.temporal_mapping);
  const startSel = whenExprs ? `${whenExprs.startExpr} AS _ws` : `NULL::BIGINT AS _ws`;
  const endSel = whenExprs ? `${whenExprs.endExpr} AS _we` : `NULL::BIGINT AS _we`;

  // Exclusions (WHERE NOT ...)
  const exclPreds: string[] = [];
  for (const [col, vals] of Object.entries(table.excluded_values || {})) {
    if (vals && vals.length > 0) {
      const list = vals.map((v) => sqlLit(v)).join(", ");
      exclPreds.push(`(CAST(${quoteIdent(col)} AS VARCHAR) IS NULL OR CAST(${quoteIdent(col)} AS VARCHAR) NOT IN (${list}))`);
    }
  }
  const baseWhere = exclPreds.length > 0 ? exclPreds.join(" AND ") : "TRUE";

  // Temporal window filter (half-open interval overlap: _ws < end AND _we > start)
  let whenWhere = "TRUE";
  if (spec.whenRange) {
    const startSec = Math.floor(Date.parse(spec.whenRange.startIso) / 1000);
    const endSec = Math.floor(Date.parse(spec.whenRange.endIso) / 1000);
    whenWhere = `(_ws IS NOT NULL AND _we IS NOT NULL AND _ws < ${endSec} AND _we > ${startSec})`;
  }

  // Nodata conversion on the target value column
  let valExpr = `TRY_CAST(${valCol} AS DOUBLE)`;
  if (table.nodata_values && table.nodata_values.length > 0) {
    const numericNodatas = table.nodata_values
      .map((v) => Number(v))
      .filter((v) => Number.isFinite(v));
    const strNodatas = table.nodata_values.map((v) => sqlLit(String(v)));
    const checks: string[] = [];
    if (numericNodatas.length > 0) {
      checks.push(`TRY_CAST(${valCol} AS DOUBLE) IN (${numericNodatas.join(", ")})`);
    }
    if (strNodatas.length > 0) {
      checks.push(`CAST(${valCol} AS VARCHAR) IN (${strNodatas.join(", ")})`);
    }
    valExpr = `CASE WHEN ${checks.join(" OR ")} THEN NULL ELSE TRY_CAST(${valCol} AS DOUBLE) END`;
  }

  // Replicate identity: (join_col, _ws, ...additional_replicate_identifiers)
  // Note: filter additional_replicate_identifiers to columns that actually exist in source.parquet
  const existingCols = new Set(
    duckdbJson(`DESCRIBE SELECT * FROM read_parquet('${sourceBlob}');`).map(
      (r) => r.column_name
    )
  );
  const validAddReps = (table.additional_replicate_identifiers || []).filter(
    (c) => existingCols.has(c)
  );

  const effortList = (table.effort_marker_values || []).map((v) => sqlLit(v));
  const isEffortExpr =
    subjCol && effortList.length > 0
      ? `CAST(${subjCol} AS VARCHAR) IN (${effortList.join(", ")})`
      : "FALSE";

  // Subject filter expression (on non-sentinel rows)
  let subjectMatchExpr = subjCol ? `NOT (${isEffortExpr})` : "TRUE";
  if (subjCol && spec.subjectFilter && spec.subjectFilter.length > 0) {
    const list = spec.subjectFilter.map((v) => sqlLit(v)).join(", ");
    subjectMatchExpr = `CAST(${subjCol} AS VARCHAR) IN (${list})`;
  }

  // Detail filter expression
  const detailPreds: string[] = [];
  if (spec.detailFilters) {
    for (const [col, vals] of Object.entries(spec.detailFilters)) {
      const list = vals.map((v) => sqlLit(v)).join(", ");
      detailPreds.push(`CAST(${quoteIdent(col)} AS VARCHAR) IN (${list})`);
    }
  }
  const detailMatchExpr =
    detailPreds.length > 0 ? detailPreds.join(" AND ") : "TRUE";

  let sql: string;

  if (table.calculation_mode === "simple") {
    // Simple mode: average non-null matching values directly per group
    const matchPred = `(${subjectMatchExpr}) AND (${detailMatchExpr})`;
    sql = `
      WITH src AS (
        SELECT
          CAST(${joinCol} AS VARCHAR) AS _grp,
          ${valExpr} AS _val,
          ${startSel},
          ${endSel},
          *
        FROM read_parquet('${sourceBlob}')
        WHERE ${baseWhere}
      ),
      filtered AS (
        SELECT _grp, _val
        FROM src
        WHERE _grp IS NOT NULL
          AND ${whenWhere}
          AND (${matchPred})
          AND _val IS NOT NULL
      )
      SELECT
        _grp AS grp,
        AVG(_val) AS val,
        COUNT(*)::INTEGER AS n
      FROM filtered
      GROUP BY _grp
      ORDER BY _grp;
    `;
  } else {
    // Replicates mode (true v2 domain semantics)
    const within =
      spec.withinOverride ||
      table.within_replicate_operations?.[spec.column] ||
      "sum";

    const repKeyCols = [
      `_grp`,
      `_ws`,
      ...validAddReps.map((c) => `COALESCE(CAST(${quoteIdent(c)} AS VARCHAR), '__NULL__')`),
    ];
    const repGroupBy = repKeyCols.join(", ");

    // Survey eligibility per replicate:
    // - all_surveyed (any_missing_subjects): a replicate is surveyed if it has at least one
    //     zero-sentinel row (`isEffortExpr`) OR at least one non-null measurement (`_val IS NOT NULL`),
    //     so replicates whose only rows were all nodata/NULL (e.g. unmeasured -88 hauls) are NOT
    //     falsely zero-populated.
    // - rows_only (filtered_subjects_only): replicate is surveyed for the requested subject(s) if
    //     either (a) a matching subject row has `_val IS NOT NULL` (explicit 0 or positive; detail
    //     filters do NOT disqualify survey eligibility), OR (b) a zero-sentinel row (`isEffortExpr`)
    //     is present AND the requested subject(s) do NOT have an explicit `_val IS NULL` row on
    //     that replicate (so e.g. Benthic Swath's zero-populated `NO_ORG` row never overrides an
    //     explicit `STRPURAD count=NULL` uncountable transect).
    const repSurveyedExpr =
      table.coverage_mode === "rows_only"
        ? `(BOOL_OR((${subjectMatchExpr}) AND _val IS NOT NULL) OR (BOOL_OR(${isEffortExpr}) AND NOT BOOL_OR((${subjectMatchExpr}) AND _val IS NULL)))`
        : `BOOL_OR((${isEffortExpr}) OR (_val IS NOT NULL))`;

    const obsMatchPred = `(${subjectMatchExpr}) AND (${detailMatchExpr}) AND NOT (${isEffortExpr}) AND _val IS NOT NULL`;

    const repValExpr =
      within === "mean"
        ? `AVG(_val) FILTER (WHERE ${obsMatchPred})`
        : `CASE WHEN COUNT(*) FILTER (WHERE ${obsMatchPred}) > 0 THEN SUM(_val) FILTER (WHERE ${obsMatchPred}) ELSE 0.0 END`;

    sql = `
      WITH src AS (
        SELECT
          CAST(${joinCol} AS VARCHAR) AS _grp,
          ${valExpr} AS _val,
          ${startSel},
          ${endSel},
          *
        FROM read_parquet('${sourceBlob}')
        WHERE ${baseWhere}
      ),
      windowed AS (
        SELECT *
        FROM src
        WHERE _grp IS NOT NULL AND ${whenWhere}
      ),
      reps AS (
        SELECT
          _grp,
          ${repSurveyedExpr} AS is_surveyed,
          ${repValExpr} AS rep_val
        FROM windowed
        GROUP BY ${repGroupBy}
      )
      SELECT
        _grp AS grp,
        AVG(rep_val) FILTER (WHERE is_surveyed AND rep_val IS NOT NULL) AS val,
        COUNT(*) FILTER (WHERE is_surveyed AND rep_val IS NOT NULL)::INTEGER AS n,
        COUNT(*) FILTER (WHERE is_surveyed)::INTEGER AS surveyed_reps
      FROM reps
      GROUP BY _grp
      HAVING COUNT(*) FILTER (WHERE is_surveyed AND rep_val IS NOT NULL) > 0
      ORDER BY _grp;
    `;
  }

  const rows = duckdbJson(sql);
  const sites: Record<string, SiteStat> = {};
  for (const r of rows) {
    sites[String(r.grp)] = {
      value: r.val === null || r.val === undefined ? null : Number(r.val),
      n: Number(r.n),
      ...(r.surveyed_reps !== undefined
        ? { surveyedReplicates: Number(r.surveyed_reps) }
        : {}),
    };
  }
  return { sites, elapsedMs: Math.round(performance.now() - t0), sql };
}

async function runV1Engine(
  table: TableRow,
  spec: OracleCase,
  dataBlob: string
): Promise<{ sites: Record<string, SiteStat>; elapsedMs: number; queryString: string }> {
  const t0 = performance.now();
  const params = new URLSearchParams();
  params.set("groupBy", table.join_column);
  params.set("column", spec.column);
  params.set("op", "mean");

  // Excluded values -> q.<col>=not.in.(...)
  for (const [col, vals] of Object.entries(table.excluded_values || {})) {
    if (vals && vals.length > 0) {
      params.append(`q.${col}`, `not.in.(${vals.join(",")})`);
    }
  }

  if (spec.whenRange) {
    params.set(
      "when.start",
      String(Math.floor(Date.parse(spec.whenRange.startIso) / 1000))
    );
    params.set(
      "when.end",
      String(Math.floor(Date.parse(spec.whenRange.endIso) / 1000))
    );
  }

  const isRep = table.calculation_mode === "replicates";
  if (isRep) {
    const within =
      spec.withinOverride ||
      table.within_replicate_operations?.[spec.column] ||
      "sum";
    params.set("within", within);
    if (table.additional_replicate_identifiers?.length > 0) {
      params.set(
        "replicateBy",
        table.additional_replicate_identifiers.join(",")
      );
    }
    if (table.subject_column) {
      params.set("subjectColumn", table.subject_column);
    }
    if (table.observation_detail_columns?.length > 0) {
      params.set("detailColumns", table.observation_detail_columns.join(","));
    }
    if (table.effort_marker_values?.length > 0) {
      params.set("effortMarkers", table.effort_marker_values.join(","));
    }
    if (table.coverage_mode) {
      params.set("coverageMode", table.coverage_mode);
    }
    params.set("joinColumn", table.join_column);

    if (table.subject_column && spec.subjectFilter?.length) {
      params.append(
        `v.${table.subject_column}`,
        spec.subjectFilter.length === 1
          ? `eq.${spec.subjectFilter[0]}`
          : `in.(${spec.subjectFilter.join(",")})`
      );
    }
    if (spec.detailFilters) {
      for (const [col, vals] of Object.entries(spec.detailFilters)) {
        params.append(
          `v.${col}`,
          vals.length === 1 ? `eq.${vals[0]}` : `in.(${vals.join(",")})`
        );
      }
    }
  } else {
    // simple mode: filters go on q.*
    if (table.subject_column && spec.subjectFilter?.length) {
      params.append(
        `q.${table.subject_column}`,
        spec.subjectFilter.length === 1
          ? `eq.${spec.subjectFilter[0]}`
          : `in.(${spec.subjectFilter.join(",")})`
      );
    }
    if (spec.detailFilters) {
      for (const [col, vals] of Object.entries(spec.detailFilters)) {
        params.append(
          `q.${col}`,
          vals.length === 1 ? `eq.${vals[0]}` : `in.(${vals.join(",")})`
        );
      }
    }
  }

  params.set("limit", "10000");

  const file = await asyncBufferFromFile(dataBlob);
  const metadata = await parquetMetadataAsync(file);
  const parsed = parseQueryParams(params);
  const plan = await planQuery(metadata, parsed, file);
  const res = await executeQuery({ file, metadata, query: parsed, plan });

  const sites: Record<string, SiteStat> = {};
  if (Array.isArray(res.groups)) {
    for (const row of res.groups) {
      const grp = String(row[table.join_column]);
      const val = row.mean ?? null;
      const surveyed =
        typeof row.replicatesSurveyed === "number"
          ? row.replicatesSurveyed
          : undefined;
      const n =
        surveyed !== undefined
          ? surveyed -
            (typeof row.replicatesNoValue === "number"
              ? row.replicatesNoValue
              : 0)
          : Number(row.count ?? 0);
      if (val !== null && val !== undefined) {
        sites[grp] = {
          value: Number(val),
          n,
          ...(surveyed !== undefined ? { surveyedReplicates: surveyed } : {}),
        };
      }
    }
  }
  return {
    sites,
    elapsedMs: Math.round(performance.now() - t0),
    queryString: params.toString(),
  };
}

function compareResults(
  oracle: Record<string, SiteStat>,
  v1: Record<string, SiteStat>
) {
  const oracleKeys = new Set(Object.keys(oracle));
  const v1Keys = new Set(Object.keys(v1));
  const onlyInOracle = [...oracleKeys].filter((k) => !v1Keys.has(k));
  const onlyInV1 = [...v1Keys].filter((k) => !oracleKeys.has(k));
  const shared = [...oracleKeys].filter((k) => v1Keys.has(k));

  let exactMatches = 0;
  let valueDiffs: Array<{
    site: string;
    oracleVal: number | null;
    v1Val: number | null;
    oracleN: number;
    v1N: number;
    absDiff: number;
  }> = [];
  let maxAbsDiff = 0;

  for (const site of shared) {
    const o = oracle[site];
    const v = v1[site];
    const diff = Math.abs((o.value ?? 0) - (v.value ?? 0));
    if (diff > maxAbsDiff) maxAbsDiff = diff;
    if (diff <= 1e-6 && o.n === v.n) {
      exactMatches++;
    } else if (diff <= 1e-6) {
      exactMatches++;
    } else {
      valueDiffs.push({
        site,
        oracleVal: o.value,
        v1Val: v.value,
        oracleN: o.n,
        v1N: v.n,
        absDiff: diff,
      });
    }
  }

  valueDiffs.sort((a, b) => b.absDiff - a.absDiff);

  return {
    oracleSiteCount: oracleKeys.size,
    v1SiteCount: v1Keys.size,
    sharedSiteCount: shared.length,
    exactMatches,
    valueDiffCount: valueDiffs.length,
    onlyInOracleCount: onlyInOracle.length,
    onlyInV1Count: onlyInV1.length,
    maxAbsDiff,
    sampleOnlyInOracle: onlyInOracle.slice(0, 5),
    sampleOnlyInV1: onlyInV1.slice(0, 5),
    sampleValueDiffs: valueDiffs.slice(0, 5),
  };
}

async function main() {
  await loadV1Modules();
  const tables = loadCaliforniaTables();
  const findTable = (layer: string, name: string) => {
    const t = tables.find((r) => r.layer === layer && r.name === name);
    if (!t) throw new Error(`Table not found: ${layer} / ${name}`);
    return t;
  };

  const fishTable = findTable("Kelp Forest", "Fish Transects");
  const sebastesCodes = getSebastesCodes(fishTable);

  const cases: OracleCase[] = [
    {
      id: "fish-v2-spul",
      label: "Fish Transects v2 — SPUL (single species, 15.2M rows)",
      layer: "Kelp Forest",
      tableName: "Fish Transects",
      column: "count",
      subjectFilter: ["SPUL"],
    },
    {
      id: "fish-v2-spul-male",
      label: "Fish Transects v2 — SPUL + sex=MALE (detail filter zero-pop)",
      layer: "Kelp Forest",
      tableName: "Fish Transects",
      column: "count",
      subjectFilter: ["SPUL"],
      detailFilters: { sex: ["MALE"] },
    },
    {
      id: "fish-v2-all-rockfish",
      label: `Fish Transects v2 — All rockfish (${sebastesCodes.length} Sebastes spp.)`,
      layer: "Kelp Forest",
      tableName: "Fish Transects",
      column: "count",
      subjectFilter: sebastesCodes,
    },
    {
      id: "fish-v2-all-fish",
      label: "Fish Transects v2 — All fish (unfiltered, all 155 taxa)",
      layer: "Kelp Forest",
      tableName: "Fish Transects",
      column: "count",
    },
    {
      id: "fish-v2-spul-2020",
      label: "Fish Transects v2 — SPUL in 2020 (temporal window)",
      layer: "Kelp Forest",
      tableName: "Fish Transects",
      column: "count",
      subjectFilter: ["SPUL"],
      whenRange: { startIso: "2020-01-01T00:00:00Z", endIso: "2021-01-01T00:00:00Z" },
    },
    {
      id: "benthic-swath-strpurad",
      label: "Benthic Swath — STRPURAD (3-state >0/0/NULL + NO_ORG)",
      layer: "Kelp Forest",
      tableName: "Benthic Swath",
      column: "count",
      subjectFilter: ["STRPURAD"],
    },
    {
      id: "benthic-swath-urchins",
      label: "Benthic Swath — Purple + Red Urchins (multi-species)",
      layer: "Kelp Forest",
      tableName: "Benthic Swath",
      column: "count",
      subjectFilter: ["STRPURAD", "MESFRAAD"],
    },
    {
      id: "benthic-upc-bedrk",
      label: "Benthic Point Contact — BEDRK (pct_cov, 3-state >0/0/NULL)",
      layer: "Kelp Forest",
      tableName: "Benthic Point Contact",
      column: "pct_cov",
      subjectFilter: ["BEDRK"],
    },
    {
      id: "kelp-inv-size-strpur",
      label: "Kelp Invertebrate Size — STRPUR (within=mean)",
      layer: "Kelp Forest",
      tableName: "Invertebrate Size",
      column: "size",
      subjectFilter: ["STRPUR"],
    },
    {
      id: "estuaries-fish-abund-topsmelt",
      label: "Estuaries Fish Abundances — Atherinops affinis (nodata -88, Not recorded, excl pa/PA)",
      layer: "Estuaries",
      tableName: "Fish Abundances (Seine)",
      column: "abundance",
      subjectFilter: ["Atherinops affinis"],
    },
    {
      id: "estuaries-fish-len-topsmelt",
      label: "Estuaries Fish Length — Atherinops affinis (simple mode, nodata -88)",
      layer: "Estuaries",
      tableName: "Fish Length (Seine)",
      column: "length_mm",
      subjectFilter: ["Atherinops affinis"],
    },
    {
      id: "hook-line-mpa-gopher-cpue",
      label: "Hook-and-Line MPA — Gopher Rockfish CPUE (multi-value)",
      layer: "Hook-and-Line Fish (MPA and Reference)",
      tableName: "Fishing Effort",
      column: "CPUE_catch_per_angler_hour",
      subjectFilter: ["Gopher Rockfish"],
    },
    {
      id: "hook-line-mpa-gopher-bpue",
      label: "Hook-and-Line MPA — Gopher Rockfish BPUE (multi-value NULL/0)",
      layer: "Hook-and-Line Fish (MPA and Reference)",
      tableName: "Fishing Effort",
      column: "BPUE_biomass(kg)_per_angler_hour",
      subjectFilter: ["Gopher Rockfish"],
    },
    {
      id: "human-use-total",
      label: "Human Activities / Human Use — TOTAL Activities/mile (no subject)",
      layer: "Human Activities",
      tableName: "Human Use",
      column: "TOTAL Activities per survey mile",
    },
    {
      id: "bull-kelp-algal-habitat",
      label: "Bull Kelp / Algal Habitat — PercentCover (no subject, MDY date)",
      layer: "Bull Kelp Forest Monitoring Sites",
      tableName: "Algal Habitat",
      column: "PercentCover",
    },
    {
      id: "reef-check-fish-black-perch",
      label: "Reef Check Fish — Black Perch MeanDens60m (NA sentinel, simple mode)",
      layer: "Reef Check Kelp Forest Monitoring Sites",
      tableName: "Fish",
      column: "MeanDens60m",
      subjectFilter: ["Black Perch"],
    },
  ];

  const results: any[] = [];
  const mdLines: string[] = [
    "# Phase 0 — Primary-Source DuckDB Oracle vs v1 Engine Report",
    "",
    `Generated: ${new Date().toISOString()}`,
    `Dataset: Local California replica (\`project_id = 4\`, 32 active draft tables)`,
    "",
    "| Case | Oracle Sites | v1 Sites | Exact | Value Diffs | Only Oracle | Only v1 | Max Diff | Oracle ms | v1 ms |",
    "| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];

  for (const spec of cases) {
    const table = findTable(spec.layer, spec.tableName);
    const sourceBlob = r2BlobPath(table.source_parquet_remote);
    const dataBlob = r2BlobPath(table.parquet_remote);

    process.stdout.write(`Running ${spec.id}... `);
    const oracle = runDuckDbOracle(table, spec, sourceBlob);
    const v1 = await runV1Engine(table, spec, dataBlob);
    const cmp = compareResults(oracle.sites, v1.sites);

    const status =
      cmp.valueDiffCount === 0 &&
      cmp.onlyInOracleCount === 0 &&
      cmp.onlyInV1Count === 0
        ? "MATCH"
        : `DELTA (valDiffs=${cmp.valueDiffCount}, onlyOracle=${cmp.onlyInOracleCount}, onlyV1=${cmp.onlyInV1Count}, maxDiff=${cmp.maxAbsDiff.toFixed(4)})`;
    console.log(
      `${status} [oracle=${oracle.elapsedMs}ms, v1=${v1.elapsedMs}ms]`
    );

    mdLines.push(
      `| \`${spec.id}\` | ${cmp.oracleSiteCount} | ${cmp.v1SiteCount} | ${cmp.exactMatches} | ${cmp.valueDiffCount} | ${cmp.onlyInOracleCount} | ${cmp.onlyInV1Count} | ${cmp.maxAbsDiff.toFixed(6)} | ${oracle.elapsedMs} | ${v1.elapsedMs} |`
    );

    results.push({
      id: spec.id,
      label: spec.label,
      tableId: table.id,
      stableId: table.stable_id,
      layer: table.layer,
      tableName: table.name,
      column: spec.column,
      subjectFilter: spec.subjectFilter || null,
      detailFilters: spec.detailFilters || null,
      whenRange: spec.whenRange || null,
      oracleMs: oracle.elapsedMs,
      v1Ms: v1.elapsedMs,
      v1QueryString: v1.queryString,
      comparison: cmp,
      oracleSites: oracle.sites,
      v1Sites: v1.sites,
    });
  }

  mdLines.push("", "## Discrepancy Details (v1 vs Primary-Source Oracle)", "");
  for (const r of results) {
    const c = r.comparison;
    if (
      c.valueDiffCount === 0 &&
      c.onlyInOracleCount === 0 &&
      c.onlyInV1Count === 0
    ) {
      continue;
    }
    mdLines.push(`### \`${r.id}\` — ${r.label}`);
    mdLines.push(
      `- Oracle sites: ${c.oracleSiteCount}, v1 sites: ${c.v1SiteCount}, value diffs: ${c.valueDiffCount}, maxAbsDiff: ${c.maxAbsDiff}`
    );
    if (c.sampleOnlyInOracle.length) {
      mdLines.push(
        `- Only in Oracle (first 5): \`${JSON.stringify(c.sampleOnlyInOracle)}\``
      );
    }
    if (c.sampleOnlyInV1.length) {
      mdLines.push(
        `- Only in v1 (first 5): \`${JSON.stringify(c.sampleOnlyInV1)}\``
      );
    }
    if (c.sampleValueDiffs.length) {
      mdLines.push(`- Top value diffs:`);
      for (const d of c.sampleValueDiffs) {
        mdLines.push(
          `  - \`${d.site}\`: oracle=${d.oracleVal} (n=${d.oracleN}) vs v1=${d.v1Val} (n=${d.v1N}), diff=${d.absDiff.toFixed(6)}`
        );
      }
    }
    mdLines.push("");
  }

  const jsonPath = path.join(outDir, "california-oracle-baselines.json");
  const mdPath = path.join(outDir, "v1-vs-oracle-report.md");
  fs.writeFileSync(
    jsonPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        project: "california (local replica, project_id = 4)",
        caseCount: results.length,
        cases: results,
      },
      null,
      2
    ) + "\n"
  );
  fs.writeFileSync(mdPath, mdLines.join("\n") + "\n");
  console.log(`\nWrote:\n  ${jsonPath}\n  ${mdPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
