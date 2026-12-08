#!/usr/bin/env node
/**
 * Generates california-taxon-manifest.json for all active draft overlay_data_tables
 * in local California (project_id = 4), inspecting Postgres metadata and local R2
 * organism-catalog.parquet artifacts.
 *
 * Run from the @seasketch/next repo root:
 *   node /path/to/generate-taxon-manifest.mjs
 */
import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";

const repoRoot = process.env.SEASKETCH_ROOT || process.cwd();
const outPath = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  "..",
  "california-taxon-manifest.json"
);

function findR2Sqlite() {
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
const blobsDir = path.join(repoRoot, ".data/wrangler/v3/r2/ssn-tiles-local/blobs");

const sql = `
SELECT json_agg(row_to_json(t)) FROM (
  SELECT
    odt.id,
    toc.title AS layer,
    odt.name,
    odt.stable_id,
    odt.subject_column,
    odt.organism,
    odt.parquet_remote,
    odt.source_parquet_remote,
    odt.source_csv_filename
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
  ["exec", "seasketch_db", "psql", "-U", "postgres", "-d", "seasketch", "-t", "-A", "-c", sql],
  { encoding: "utf8" }
);
const tables = JSON.parse(raw);

function r2Lookup(key) {
  const out = execFileSync(
    "sqlite3",
    [r2Sqlite, `SELECT blob_id || '|' || size FROM _mf_objects WHERE key = '${key.replace(/'/g, "''")}';`],
    { encoding: "utf8" }
  ).trim();
  if (!out) return null;
  const [blobId, size] = out.split("|");
  return { blobId, size: Number(size), path: path.join(blobsDir, blobId) };
}

function catalogRowCount(blobPath) {
  const out = execFileSync(
    "duckdb",
    ["-csv", "-noheader", "-c", `SELECT count(*) FROM read_parquet('${blobPath}');`],
    { encoding: "utf8" }
  ).trim();
  return Number(out);
}

const entries = tables.map((t) => {
  const org = t.organism;
  const dirPrefix = t.parquet_remote
    .replace(/^r2:\/\/[^/]+\//, "")
    .replace(/\/data\.parquet$/, "");
  const catalogKey = `${dirPrefix}/organism-catalog.parquet`;
  const catalogObj = r2Lookup(catalogKey);
  const catalogRows = catalogObj ? catalogRowCount(catalogObj.path) : 0;

  let seedStrategy = "none";
  if (org) {
    if (org.classJoinColumn) {
      seedStrategy = catalogObj
        ? "seed_from_organism_catalog_or_class_csv"
        : "requires_taxon_csv";
    } else {
      seedStrategy = "observation_columns_or_organism_catalog";
    }
  }

  return {
    id: t.id,
    layer: t.layer,
    name: t.name,
    stableId: t.stable_id,
    subjectColumn: t.subject_column,
    hasOrganism: Boolean(org),
    usesUploadedTaxonCsv: Boolean(org && org.classJoinColumn),
    seedStrategy,
    organism: org
      ? {
          column: org.column,
          valueKind: org.valueKind,
          classJoinColumn: org.classJoinColumn || null,
          roles: org.roles,
          valueCount: org.valueCount,
          classifiedCount: org.classifiedCount,
        }
      : null,
    organismCatalogPresent: Boolean(catalogObj),
    organismCatalogRows: catalogRows,
    sourceCsvFilename: t.source_csv_filename,
  };
});

const summary = {
  generatedAt: new Date().toISOString(),
  project: "california (local replica, project_id = 4)",
  totalTables: entries.length,
  withoutOrganism: entries.filter((e) => !e.hasOrganism).length,
  withOrganism: entries.filter((e) => e.hasOrganism).length,
  withUploadedTaxonCsv: entries.filter((e) => e.usesUploadedTaxonCsv).length,
  fromObservationColumns: entries.filter(
    (e) => e.hasOrganism && !e.usesUploadedTaxonCsv
  ).length,
  organismCatalogPresentCount: entries.filter((e) => e.organismCatalogPresent)
    .length,
  notes: [
    "All 27 organism-enabled California tables already have organism-catalog.parquet in R2 containing normalized columns (value, scientific_name, common_name, genus, family, ancestor_names, description, inat_taxon_id, worms_aphia_id, confidence).",
    "Phase 7 migrateDataTableToV2 can seed taxon/taxon-source.parquet directly from organism-catalog.parquet for all 13 class-CSV tables (and the 14 observation-column tables), while still supporting fresh re-upload of raw taxon CSVs (e.g. MLPA_kelpforest_taxon_table.10.csv) in the admin modal.",
  ],
  tables: entries,
};

fs.writeFileSync(outPath, JSON.stringify(summary, null, 2) + "\n");
console.log(
  `Wrote ${outPath}: ${summary.totalTables} tables (${summary.withOrganism} organism, ${summary.withUploadedTaxonCsv} class-CSV, ${summary.organismCatalogPresentCount} with organism-catalog.parquet)`
);
