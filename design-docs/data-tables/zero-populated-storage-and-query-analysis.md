# Data Tables Storage, Reprocessing, and Query Engine Refactor

Related issue: [seasketch/next#1145](https://github.com/seasketch/next/issues/1145)

This document investigates why zero-populated monitoring tables (specifically `Fish Transects_v2.parquet`, alongside California's other large zero-populated tables like `Benthic Swath` and `Benthic Point Contact`) are slow or timing out in the current Data Tables engine, measures the true information complexity of arbitrary per-replicate survey history, and defines a unified storage, reprocessing, and query architecture aligned with the goals in [#1145](https://github.com/seasketch/next/issues/1145).

**Core design principles:**
- **Compile configuration into standardized derived products; keep the query engine minimal.** Exclusions, no-data conversions, sentinel-row normalization, and survey-eligibility resolution happen during DuckDB reprocessing from immutable source files — not in the Cloudflare Worker query string.
- **One unified calculation model (retire `simple` mode).** Every Data Table explicitly models how rows relate to sampling replicates; summary tables simply default to one row per event = one replicate. Across-replicate aggregation is fixed to `mean`; within-replicate aggregation is a single table-level choice of `sum` (amounts/counts/cover) vs `mean` (sizes/measurements).
- **Support both partner-zero-populated tables and sparse ("virtually zero-populated") tables through one format.** We do **not** assume survey eligibility can be reconstructed from external rules such as taxon-table `LOOKED` flags; partner-zero-populated uploads are treated as ground truth for `0` vs `NULL`/absent, while sparse uploads continue to assume missing subjects are `0` whenever an event occurred.
- **Explicit readiness gate.** `derived_product_version` is `0` (`NOT NULL DEFAULT 0`) until a saved configuration has been compiled. End-user queries only expose tables where `derived_product_version > 0` and route to the versioned endpoint (`/query` for `1`, `/v2/{rev}/query` for `2`). While a configuration is being authored, a synchronous DuckDB coverage call summarizes events, replicates, and drops from `source.parquet` and the unsaved settings. It does not write a product or start a second job.

---

## Executive Summary

1. **Why queries are slow or time out today:** On `Fish Transects_v2.parquet` (15.2M rows, 94 MB parquet from a ~2 GB CSV), cold single-taxon queries take **4.5–7.5 seconds** because Pass 1 (`registerReplicates`) scans all **15.2M rows across all 124 row groups** (ignoring `v.classcode`) just to discover **40,795 replicates**. Pass 2 only takes **50–180 ms**. Changing any survey filter (`q.level`, `q.depth`, `q.campus`, `when.*`) or hitting a cold Worker isolate busts the in-memory roster cache and repeats the scan. Multi-taxon queries like **"All rockfish"** or **"All fish"** time out because Pass 2 must also scan millions of zero rows across many row groups.
2. **Why the file is 94 MB:** **96.4%** of rows are `count = 0` (14.68M zeros vs 543K positive rows), and **96.1% of the compressed size (90.3 MB of 94 MB)** is repeating 19 survey-pass columns (`depth`, `observer`, `temp`, `vis`, `site`, `day`, …) 155 times across the exact same 96,538 survey passes.
3. **Irreducible complexity is tiny:** Even if every single `(event, species)` cell in `Fish Transects_v2` had completely arbitrary, incompressible 50/50 random survey history (theoretical maximum entropy), a dense 1-bit-per-pair surveyed bitmap is only **1.83 MB uncompressed** total (**11.8 KB per species** at pass level, or **5.0 KB per species** at replicate level). On real 3-state partner data (`Benthic Swath`: 723K NULLs, 3.29M zeros, 374K positives), the exact lossless event-level bitmap compresses to **51.5 KB gzip / 11.0 KB ZSTD** (**0.62 KB/species**).
4. **Compiled derived products make every query fast and the engine tiny:** Keeping the original CSV + 1:1 `source.parquet` (plus a persisted normalized taxon table when supplied) and compiling standardized query artifacts (`events.parquet`, `observations.parquet`, `surveyed.bin`, `diagnostics.json`):
   - Shrinks `Fish Transects_v2` from **94 MB → ~5.5–6.2 MB** (Snappy) / **~3.3–4.0 MB** (ZSTD).
   - Drops cold `hyparquet` queries from **4.5–7.5 s → 50–84 ms** for single species (**~90–104× faster**), and runs **"All rockfish"** (31 taxa) in **145 ms** and **"All fish"** (all 155 taxa) in **130 ms** cold across all 28 years — with **0.0 numerical error** verified against DuckDB on Fish Transects and 3-state Benthic Swath.
   - Eliminates `calculation_mode`, `visualization_ops`, `across_replicate_operations`, `coverage_file`, and query-time `excludedValues`/`effortMarkers`/`nodata` handling from the Worker query engine.

---

## 1. Anatomy of `Fish Transects_v2.parquet` and Peer Tables

Measured via DuckDB on `/Users/cburt/Downloads/Fish Transects_v2.parquet` (identical row count to production Fish Transects) alongside California's other large Kelp Forest tables — two real 3-state zero-populated tables (`Benthic Swath`, `Benthic Point Contact`) and one sparse virtually zero-populated table (`Fish Transects (old)`):

| Table | Type | Flat Parquet | Total Rows | `> 0` Rows | `= 0` Rows | `NULL` Rows | Distinct Subjects | Survey Events | Replicates (`site, _when_start, zone, transect`) |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Fish Transects v2** | Zero-populated | 94 MB | 15,227,801 | 543,319 (3.6%) | 14,684,482 (96.4%) | 0 | 155 | 96,538 | 40,795 (42,803 by YMD) |
| **Benthic Swath** | Zero-populated (3-state) | 19 MB | 4,387,580 | 373,709 (8.5%) | 3,290,886 (75.0%) | 722,985 (16.5%) | 189 | 40,873 | 19,457 |
| **Benthic Point Contact (UPC)** | Zero-populated (3-state) | 12 MB | 2,397,226 | 232,588 (9.7%) | 1,947,107 (81.2%) | 217,531 (9.1%) | 91 `(cat, class)` | 32,692 | 19,089 |
| **Fish Transects (old)** | Sparse (virtual zeros) | 5 MB | 543,976 | 524,573 (96.4%) | 19,403* (3.6%) | 0 | 154 | 92,034 | 40,734 (by YMD) |

*\*In `Fish Transects (old)`, 100% of the 19,403 zero rows are `classcode = 'NO_ORG'` sentinel rows.*

### Structural findings in `Fish Transects_v2.parquet`

1. **Strict 1:1 functional dependency on survey passes:**
   - Every one of the **19 survey-context columns** (`campus`, `method`, `survey_year`, `year`, `month`, `day`, `site`, `zone`, `level`, `transect`, `observer`, `depth`, `vis`, `temp`, `surge`, `pctcnpy`, `site_name_old`, `_when_start`, `_when_end`) has `max(COUNT DISTINCT) = 1` within each of the **96,538** `(site, year, month, day, zone, transect, level)` passes.
   - Repeating those 19 columns across 155 species accounts for **90.3 MB of the 94.0 MB file (96.1%)**:
     - Top compressed columns: `depth` (15.1 MB), `observer` (14.0 MB), `temp` (12.3 MB), `vis` (11.8 MB), `site` (9.1 MB), `day` (7.4 MB), `level` (4.9 MB), `pctcnpy` (3.6 MB), `surge` (3.1 MB), `month` (3.1 MB).
     - All 8 observation-level columns combined (`row_biomass_kgt`, `count`, `fish_tl`, `notes`, `min_tl`, `max_tl`, `sex`, `classcode`): **3.7 MB total**.
   - Sorting by `(classcode, _when_start, …)` destroys compression on survey columns: within each `classcode` block, `site`, `day`, `observer`, `depth`, `temp`, and `vis` vary on every row, forcing all 155 species blocks to store independent copies of all 96,538 passes.

2. **Zero rows carry no observation details:**
   - Across all 14,684,482 zero rows in `Fish Transects_v2`: **0** have `fish_tl`, `min_tl`, `max_tl`, `sex`, or non-zero `row_biomass_kgt`. (3,141 zero rows have `notes`, all on `classcode = 'NO_ORG'`.)
   - Checked across California's other tables: **0** zero rows carry `size_bin` in Rocky Intertidal Sea Stars; **1** zero row (out of 3.29M) carries `size` in Benthic Swath, and **0** carry `disease`.

3. **Important upstream caveat on `Fish Transects_v2.parquet` vs `Swath`/`UPC`:**
   - In this export of `Fish Transects_v2.parquet`, `COUNT(DISTINCT (pass, classcode)) = 14,963,390 = 96,538 × 155` with **0 NULL counts** — every single pass has all 155 species populated (including `NO_ORG`). From this file alone, no system can tell whether any of those `0`s should have been `NULL`; that distinction must be preserved upstream before upload (leaving not-surveyed pairs as `NULL` or omitted).
   - By contrast, **Benthic Swath** (722,985 NULLs) and **Benthic UPC** (217,531 NULLs) **do** preserve genuine 3-state partner data (`>0` vs `0` vs `NULL`), with **zero conflicts** per `(replicate, classcode)` (no pair has both `NULL` and `0` or `>0`). They serve as exact real-world benchmarks for non-trivial survey history without relying on `LOOKED` flags.

---

## 2. Current Query Engine Bottleneck (Measured)

Benchmarked against the running local `pmtiles-server` Worker (`http://localhost:8788/.../query`) using real timeslider and filter parameters (`groupBy=site&column=count&op=mean&replicateBy=zone,transect&within=sum&subjectColumn=classcode&coverageMode=rows_only`):

| Query | Time | `rowsScanned` | `rowsMatched` | Groups |
|---|---:|---:|---:|---:|
| Fish v2 — 2024 only, `v.classcode=SPUL` (cold) | **4.49 s** | 15,350,681 | 807,238 | 206 |
| Fish v2 — All years (`when.step=year`), `v.classcode=SPUL` (cold) | **7.48 s** | 15,473,561 | 15,227,801 | 3,666 |
| Fish v2 — All years, `v.classcode=AARG` (**warm** roster cache) | **0.18 s** | 122,880 | 15,227,801 | 3,666 |
| Fish v2 — All years, `v.classcode=SPUL` + `q.level=BOT` (cold) | **6.58 s** | 15,473,561 | 6,517,366 | 3,664 |
| Fish v2 — All years, `v.classcode=SPUL` + `q.depth>=10` (cold) | **6.36 s** | 15,473,561 | 4,788,280 | 3,487 |
| Fish (old, 544K rows, sparse) — All years, `v.classcode=SPUL` (cold) | **0.47 s** | 1,087,914 | 543,957 | 3,481 |
| Benthic Swath (4.4M rows) — All years, `v.classcode=STRPURAD` (cold) | **4.61 s** | 8,775,160 | 4,387,580 | 3,418 |
| Benthic Swath — All years, `v.classcode=MESFRAAD` (warm roster, unclustered) | **1.74 s** | 4,387,580 | 4,387,580 | 3,418 |

### Why this happens in `packages/pmtiles-server/src/dataTables/engine/execute.ts`

1. **Pass 1 (`registerReplicates`) ignores `v.classcode`:** Replicate registration runs over `plan.filters` + `plan.when` only, decoding `site`, `zone`, `transect`, `_when_start`, `_when_end` (and any `q.*` column) across **all 15.2M rows** and building a string-keyed JS `Map` (`JSON.stringify`) for 40,795 replicates.
2. **Time clustering conflicts with species clustering:** Because the file is sorted by `(classcode, _when_start, …)`, each species's row groups span all 28 years (`1999–2026`). Even a single-year query (`2024`) cannot prune a single row group in Pass 1 (`15,350,681` rows scanned, 4.49 s).
3. **The in-memory `rosterCache` is brittle:** Any change to a survey filter (`q.level`, `q.depth`, `q.campus`, `when.*`) or a cold Cloudflare Worker isolate misses the cache and triggers another 6–7.5 s full scan.
4. **Multi-taxon queries ("All rockfish", "All fish") blow up Pass 2 too:** Selecting 30+ taxa or all taxa causes Pass 2 to decode millions of zero rows across dozens or all 124 row groups, exceeding Worker CPU/time limits.

---

## 3. How Irreducible Is the Survey-State Complexity?

Suppose we treat a partner's uploaded zero-populated table as an opaque oracle: **any arbitrary `(event_id, subject_id)` cell** can independently be surveyed (`0` or `>0`) or not surveyed (`NULL` / absent), with no reliance on external taxonomy/protocol rules.

How many bits does it take to store that exact boolean matrix (`surveyed[subject][event_id] ∈ {0, 1}`)?

### Measured Bitmap Sizes Across Real and Synthetic Complexity Regimes

All bitmaps are stored **subject-major** (one contiguous bit-vector of `ceil(N_events / 8)` bytes per subject):

| Dataset / Complexity Scenario | Dimensions (`events × subjects`) | Raw Uncompressed | Gzip | ZSTD | Per-Subject Raw | Per-Subject Gzip (avg / max) |
|---|---|---:|---:|---:|---:|---:|
| **Benthic Swath (real 3-state, event-level)** | 40,873 × 189 | 943.2 KB | 51.5 KB | **11.0 KB** | 4.99 KB | 0.62 / 1.36 KB |
| **Benthic Swath (real 3-state, replicate-level)** | 19,457 × 189 | 449.1 KB | 26.1 KB | **8.1 KB** | 2.38 KB | 0.48 / 0.99 KB |
| **Benthic UPC (real 3-state, event-level)** | 32,692 × 91 | 363.2 KB | 20.6 KB | **7.6 KB** | 3.99 KB | — |
| **Fish v2 (actual upload, 100% surveyed)** | 96,538 × 155 | 1,826.7 KB | 1.8 KB | **0.1 KB** | 11.79 KB | 0.04 / 0.04 KB |
| **Fish v2 (campus+year history, time-ordered)** | 96,538 × 155 | 1,826.7 KB | 56.8 KB | **10.4 KB** | 11.79 KB | 0.50 / 1.20 KB |
| **Fish v2 (campus+year history, campus-ordered)** | 96,538 × 155 | 1,826.7 KB | 3.0 KB | **1.7 KB** | 11.79 KB | 0.06 / 0.07 KB |
| **Fish v2 (history + 1% random exceptions)** | 96,538 × 155 | 1,826.7 KB | 234.4 KB | 272.1 KB | 11.79 KB | 1.58 / 1.71 KB |
| **Fish v2 (history + 5% random exceptions)** | 96,538 × 155 | 1,826.7 KB | 696.0 KB | 729.2 KB | 11.79 KB | 4.55 / 4.83 KB |
| **Fish v2 (50% pure random noise — worst case)** | 96,538 × 155 | **1,826.7 KB** | 1,827.3 KB | 1,826.8 KB | **11.79 KB** | 11.81 / 11.81 KB |
| **Fish v2 (50% random noise, replicate-level)** | 40,795 × 155 | **772.0 KB** | 772.2 KB | 772.0 KB | **4.98 KB** | 5.00 / 5.00 KB |

### Key Insight

The "irreducible complexity" fear does **not** hold up as a storage or bandwidth problem:
- Even at **maximum possible entropy** (every single pass × species cell chosen by a fair coin flip, zero patterns whatsoever), the entire observation-state matrix for 15.2M rows is **1.83 MB raw**, and **one species's entire 28-year survey history across 96,538 passes is 11.8 KB**.
- In real 3-state monitoring datasets (Swath, UPC) — even with arbitrary per-transect/per-observer exceptions — the matrix compresses to **8–52 KB total** (**< 1.4 KB per species**).
- Storing `(event_id, classcode)` as a relational parquet table instead of a bitset is ~300× worse (`swath_event_surveyed.parquet` was **3.3 MB** ZSTD vs **11.0 KB** ZSTD as a bitmap). The bitset representation is the decisive factor.

---

## 4. Target Storage & Data Model Architecture

Instead of treating a Data Table as a single CSV→parquet file interpreted at query time through a dozen runtime parameters, split storage cleanly into **canonical source artifacts** (retained for fast reprocessing) and **compiled query artifacts** (standardized, minimal, fast).

```
dataTables/{tableStableId}/
  sources/{uploadId}/          # versioned per observation CSV upload (preserves Draft/Published & rollback)
    original.csv               # verbatim uploaded CSV (downloaded with Content-Disposition from source_csv_filename)
    source.parquet             # 1:1 lossless CSV->parquet for fast DuckDB reprocessing
  taxon/
    taxon-source.parquet       # optional persisted normalized taxon DB (survives reprocessing & CSV replacement)

  v2/{revision}/               # immutable revisioned directory; atomic swap on compile, unreferenced old revisions pruned
    events.parquet             # 1 row per distinct survey event; dense event_id (0..E-1) & replicate_id (0..R-1)
    observations.parquet       # non-zero (+ non-pure-zero) rows keyed by event_id; clustered by (subject, event_id)
    surveyed.bin               # subject-major bitset over event_id (+ precomputed _any_subject vector)
    column-stats.json          # post-exclusion, post-normalization stats for filter menus
    diagnostics.json           # AuthoringCoverageSummary persisted alongside the compiled revision
    organism-catalog.parquet   # derived from observations + taxon-source.parquet (when configured)
    organism-search.json
    organism-preview.json
```

v1 products stay where they are today (`parquet_remote` → `data.parquet` beside `column-stats.json`, and `source_parquet_remote` at `dataTables/{uploadId}/source.parquet`). They are not moved under this tree. Writing each v2 compile to an immutable `v2/{revision}/` prefix (stored on the row as `derived_product_remote` + `derived_product_revision`) gives atomic swaps without torn reads, keeps Draft and Published TOC rows isolated even though they share `stable_id`, and preserves `immutable` CDN and Worker isolate caching. Old revisions are pruned once no active draft or published row references them. A later product format gets its own prefix (`v3/{revision}/`, …) and endpoint.

### 4.1 Canonical Source Artifacts (Persisted Across Reprocessing)

1. **`original.csv` + `source.parquet`**
   - On initial upload (and on CSV replacement), the raw CSV is stored deterministically at `dataTables/{tableStableId}/sources/{uploadId}/original.csv` (versioned by `{uploadId}` so Draft replacements never overwrite Published or rollback sources), while the original filename is kept in `overlay_data_tables.source_csv_filename` (used dynamically to set `Content-Disposition: attachment; filename="…"` on admin download via `?download=` and R2 metadata). Legacy tables uploaded before CSV retention only have `source.parquet` (`source_csv_filename IS NULL`); the UI hides/disables original CSV download for those rows.
   - DuckDB converts `original.csv` 1:1 into sibling `source.parquet` (preserving raw types and strings before exclusions, no-data conversions, or sentinel normalization) and emits initial column stats + auto-detected sentinel candidates.
   - Any subsequent configuration change reprocesses directly from `source_parquet_remote` (~1–3 s in DuckDB even for 15M rows) rather than re-parsing a multi-gigabyte CSV.

2. **`taxon-source.parquet` (Persisted Normalized Taxon DB)**
   - Once an admin uploads a taxon/species CSV and identifies its column roles (`code`, `scientificName`, `commonName`, `genus`, `species`, `wormsAphiaId`, `description`, `classJoinColumn`), the processor writes a normalized `taxon-source.parquet` alongside the table's sources.
   - Reprocessing the data table (e.g., changing exclusions, temporal mapping, sentinel rows, or uploading a new version of the observation CSV) automatically re-enriches against `taxon-source.parquet` without requiring the admin to re-upload or re-map the taxon table.
   - Admins can explicitly clear or replace `taxon-source.parquet` independently of observation reprocessing.

### 4.2 Postgres Schema & Configuration Simplifications

Aligned with [#1145](https://github.com/seasketch/next/issues/1145) and the audit of all 31 California monitoring tables:

| Area | Current Schema | Target Schema |
|---|---|---|
| **Readiness and product format** | Immediately queryable on upload with open-ended defaults | `derived_product_version integer DEFAULT 0 NOT NULL`, `derived_product_revision integer DEFAULT 0 NOT NULL`, and `derived_product_remote text`. `0` = not configured / no product built (hidden from end users); `1` = legacy flat parquet (`/query`); `2` = split products (`{tablePath}/v2/{rev}/query`). Each compile writes an immutable `v2/{rev}/` prefix and prunes unreferenced old revisions. |
| **Calculation mode** | Dual mode: `calculation_mode` (`simple` \| `replicates`) + `visualization_ops` | **Single model** (`simple` mode removed). Every table defines its replicate structure (`additional_replicate_identifiers`, `replicate_label`); summary tables use the default (`additional_replicate_identifiers = []`, 1 row = 1 event = 1 replicate). |
| **Within / across ops** | Per-column maps `within_replicate_operations` (`sum`/`mean`/`min`/`max`) + `across_replicate_operations` (multi-choice) | **Across replicates fixed to `mean`** (no map-user op switcher). **Single table-level Postgres enum `within_replicate_op`** (`overlay_data_table_within_replicate_op`: `'sum' \| 'mean'`, default `'sum'` for counts/amounts/cover; `'mean'` for sizes/measurements such as Kelp Invertebrate Size). |
| **Missing subjects / zero-population** | `coverage_mode` (`all_surveyed` \| `rows_only` \| `coverage_file`) + `coverage_remote` | Single build-time Postgres enum **`zero_population_mode`** (`overlay_data_table_zero_population_mode`): **`'any_missing_subjects'`** (full virtual zero-population: any missing subject on a valid event = `0`) \| **`'filtered_subjects_only'`** (upload provides its own per-subject `0` vs `NULL`/absent, while detail filters such as `sex=MALE` still zero-populate to `0` on events where that subject was surveyed). Compiled into `surveyed.bin`; `coverage_file` retired. |
| **Sentinel rows** (formerly `"Nothing seen"` rows) | `effort_marker_values text[]` evaluated at query time | **`sentinel_rules jsonb`**: distinguishes **zero-sentinels** (e.g. `NO_ORG`, `NOSP`, `Not recorded` → event surveyed, `0` observed) from **null-sentinels** (e.g. aborted/not-done pass → event not surveyed / `NULL`). Compiled into `events.parquet` + `surveyed.bin` at build time; never sent to `/query`. |
| **Rows to ignore** | `excluded_values jsonb` (`{ col: string[] }`, exact case-sensitive strings only, sent as `q.col=not.in.(...)` at query time) | **`exclusion_rules jsonb`**: structured predicate list (see §4.4) evaluated in DuckDB **at build time** before writing `events`/`observations`/`surveyed.bin`. Never sent to `/query`. |
| **No-data values** | `nodata_values jsonb` | Converted to `NULL` in DuckDB **at build time** before building derived products. Never sent to `/query`. |

`table_of_contents_items` does not change. `enable_data_tables` and `data_table_join_column` stay where they are. End-user visibility follows `derived_product_version`: `0` is hidden, and any value `> 0` selects the endpoint that knows how to read that generation of files. The existing `version` column stays the row-replacement counter. It is not the product format.

Two Postgres tables change: `overlay_data_tables` (configuration plus which product generation and revision exists) and `overlay_data_table_uploads` (the one job that writes a product). The flat `data.parquet` remains the v1 product. v2 adds `events.parquet`, `observations.parquet`, and `surveyed.bin` under an immutable revisioned prefix (`v2/{revision}/`) pointed to by `derived_product_remote`, keeping Draft and Published isolated and CDN caches `immutable`.

#### `overlay_data_tables` before

Current definition in `packages/api/schema.sql`. Defaults and checks are the live ones.

```sql
CREATE TABLE public.overlay_data_tables (
    id integer NOT NULL,
    table_of_contents_item_id integer NOT NULL,
    project_id integer NOT NULL,
    name text NOT NULL,
    join_column text NOT NULL,
    overlay_join_column text NOT NULL,
    row_count integer NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    created_by integer NOT NULL,
    deleted_at timestamp with time zone,
    replaced_by_id integer,
    version integer DEFAULT 1 NOT NULL,
    stable_id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    parquet_remote text NOT NULL,          -- R2 key of the flat query file, data.parquet
    parquet_url text NOT NULL,             -- public URL of that file
    column_stats_remote text NOT NULL,     -- column-stats.json beside data.parquet
    source_parquet_remote text,            -- pre-nodata reprocess source
    source_csv_filename text,              -- basename of the kept original CSV, or null
    description text,
    temporal jsonb,
    organism jsonb,
    visualization_columns text[] DEFAULT '{}'::text[],
    visualization_ops text[] DEFAULT '{mean}'::text[],                   -- removed
    required_filter_columns text[] DEFAULT '{}'::text[],
    hidden_filter_columns text[] DEFAULT '{}'::text[],
    filter_column_labels jsonb DEFAULT '{}'::jsonb,
    nodata_values jsonb DEFAULT '[]'::jsonb NOT NULL,
    calculation_mode text DEFAULT 'simple'::text NOT NULL,               -- 'simple' | 'replicates'
    additional_replicate_identifiers text[] DEFAULT '{}'::text[] NOT NULL,
    replicate_label text DEFAULT 'replicate'::text NOT NULL,
    replicate_label_custom text,
    within_replicate_operations jsonb DEFAULT '{}'::jsonb NOT NULL,      -- { column: sum|mean|min|max }
    across_replicate_operations jsonb DEFAULT '{}'::jsonb NOT NULL,      -- { column: [sum|mean|min|max] }
    subject_column text,
    observation_detail_columns text[] DEFAULT '{}'::text[] NOT NULL,
    coverage_mode text DEFAULT 'all_surveyed'::text NOT NULL,            -- all_surveyed | rows_only | coverage_file
    coverage_remote text,                                                 -- coverage.json, or null
    effort_marker_values text[] DEFAULT '{}'::text[] NOT NULL,
    excluded_values jsonb DEFAULT '{}'::jsonb NOT NULL,                  -- { column: string[] }
    CONSTRAINT overlay_data_tables_calculation_mode_check
      CHECK (calculation_mode = ANY (ARRAY['simple','replicates'])),
    CONSTRAINT overlay_data_tables_coverage_mode_check
      CHECK (coverage_mode = ANY (ARRAY['all_surveyed','rows_only','coverage_file'])),
    CONSTRAINT overlay_data_tables_description_length
      CHECK (description IS NULL OR char_length(description) <= 200),
    CONSTRAINT overlay_data_tables_replicate_label_check
      CHECK (replicate_label = ANY (ARRAY['replicate','transect','quadrat','station','camera','sample','custom'])),
    CONSTRAINT overlay_data_tables_replicate_label_custom_length
      CHECK (replicate_label_custom IS NULL OR char_length(replicate_label_custom) <= 40),
    CONSTRAINT overlay_data_tables_version_positive CHECK (version > 0)
);
```

`row_count` is the flat parquet row count. A config change that rewrites parquet inserts a new version and sets `replaced_by_id` on the old row. `visualization_ops`, the two operation maps, `coverage_*`, `effort_marker_values`, and `excluded_values` are read again on every `/query`.

#### `overlay_data_tables` after

Identity, filters, temporal config, organism config, and replicate identity stay. `parquet_remote`, `parquet_url`, and `column_stats_remote` stay during the v1 coexistence window (removed in final teardown). The columns the Worker used to interpret at query time become compile rules using proper Postgres `ENUM` types (which PostGraphile exports directly to GraphQL and generated TypeScript), `derived_product_version` (`NOT NULL DEFAULT 0`) records which generation of files is built, and every new type and column carries `COMMENT ON` metadata so descriptions flow through PostGraphile into GraphQL and TypeScript IntelliSense.

```sql
CREATE TYPE public.overlay_data_table_within_replicate_op AS ENUM (
    'sum',
    'mean'
);

COMMENT ON TYPE public.overlay_data_table_within_replicate_op IS
  'How multiple observation rows inside a single sampling replicate are combined before taking the mean across replicates. sum: counts, amounts, percent cover; mean: sizes, lengths, concentrations.';

CREATE TYPE public.overlay_data_table_zero_population_mode AS ENUM (
    'any_missing_subjects',
    'filtered_subjects_only'
);

COMMENT ON TYPE public.overlay_data_table_zero_population_mode IS
  'Controls how absent or detail-filtered subject rows are zero-populated into surveyed.bin. any_missing_subjects: every valid event counts all subjects, so any missing subject is 0. filtered_subjects_only: the upload zero-populates surveyed subjects itself (0 vs NULL/absent), while detail filters (e.g. sex=MALE on a surveyed species) still resolve to 0 on surveyed events.';

CREATE TABLE public.overlay_data_tables (
    id integer NOT NULL,
    table_of_contents_item_id integer NOT NULL,
    project_id integer NOT NULL,
    name text NOT NULL,
    join_column text NOT NULL,
    overlay_join_column text NOT NULL,
    row_count integer NOT NULL,             -- source rows, not compiled observation rows
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    created_by integer NOT NULL,
    deleted_at timestamp with time zone,
    replaced_by_id integer,                 -- CSV replacement only; a recompile does not version the row
    version integer DEFAULT 1 NOT NULL,     -- row-replacement counter, not the product format
    stable_id uuid DEFAULT public.uuid_generate_v4() NOT NULL,

    -- 0: uploaded, not configured, no product built. Hidden from end users.
    -- 1: legacy flat data.parquet (parquet_remote), served by /query.
    -- 2: v2/{rev}/events.parquet + observations.parquet + surveyed.bin, served by /v2/{rev}/query.
    -- A compile in flight leaves these columns unchanged. Success writes the new revision and swaps atomically.
    derived_product_version integer DEFAULT 0 NOT NULL,
    derived_product_revision integer DEFAULT 0 NOT NULL,
    derived_product_remote text,            -- r2://.../dataTables/{stable_id}/v2/{rev} directory prefix
    parquet_remote text,                    -- legacy v1 data.parquet (dropped in v1 teardown)
    parquet_url text,
    column_stats_remote text,
    source_parquet_remote text,             -- r2://.../sources/{uploadId}/source.parquet (or legacy {uploadId}/source.parquet)
    source_csv_filename text,               -- original filename; Content-Disposition for sibling original.csv
    taxon_source_remote text,               -- r2://.../taxon/taxon-source.parquet, or null

    description text,
    temporal jsonb,
    organism jsonb,
    visualization_columns text[] DEFAULT '{}'::text[] NOT NULL,
    required_filter_columns text[] DEFAULT '{}'::text[],
    hidden_filter_columns text[] DEFAULT '{}'::text[],
    filter_column_labels jsonb DEFAULT '{}'::jsonb,
    nodata_values jsonb DEFAULT '[]'::jsonb NOT NULL,   -- config only; applied when a product is compiled

    additional_replicate_identifiers text[] DEFAULT '{}'::text[] NOT NULL,
    replicate_label text DEFAULT 'replicate'::text NOT NULL,
    replicate_label_custom text,
    within_replicate_op public.overlay_data_table_within_replicate_op DEFAULT 'sum'::public.overlay_data_table_within_replicate_op NOT NULL,
    subject_column text,
    observation_detail_columns text[] DEFAULT '{}'::text[] NOT NULL,
    zero_population_mode public.overlay_data_table_zero_population_mode DEFAULT 'any_missing_subjects'::public.overlay_data_table_zero_population_mode NOT NULL,
    sentinel_rules jsonb DEFAULT '[]'::jsonb NOT NULL,
    exclusion_rules jsonb DEFAULT '[]'::jsonb NOT NULL,

    CONSTRAINT overlay_data_tables_derived_product_version_check
      CHECK (derived_product_version >= 0),
    CONSTRAINT overlay_data_tables_derived_product_revision_check
      CHECK (derived_product_revision >= 0),
    CONSTRAINT overlay_data_tables_description_length
      CHECK (description IS NULL OR char_length(description) <= 200),
    CONSTRAINT overlay_data_tables_replicate_label_check
      CHECK (replicate_label = ANY (ARRAY['replicate','transect','quadrat','station','camera','sample','custom'])),
    CONSTRAINT overlay_data_tables_replicate_label_custom_length
      CHECK (replicate_label_custom IS NULL OR char_length(replicate_label_custom) <= 40),
    CONSTRAINT overlay_data_tables_version_positive CHECK (version > 0)
);

COMMENT ON COLUMN public.overlay_data_tables.derived_product_version IS
  'Derived query artifact generation built for this table. 0 = unconfigured / no products (hidden from end users); 1 = legacy flat data.parquet (/query); 2 = split v2/{rev}/ products (/v2/{rev}/query).';
COMMENT ON COLUMN public.overlay_data_tables.derived_product_revision IS
  'Monotonic compile revision for the current derived product version (e.g. 1, 2, 3). Allows atomic swaps, Draft/Published isolation across rows sharing stable_id, and immutable CDN/Worker caching.';
COMMENT ON COLUMN public.overlay_data_tables.derived_product_remote IS
  'R2 directory prefix of the active compiled v2+ artifact set (e.g. r2://.../dataTables/{stable_id}/v2/{rev}). Used by overlayDataTablePlugin to derive queryV2Url, columnStatsUrl, diagnosticsUrl, orgQueryUrl, and organism sidecar URLs without depending on legacy parquet_url or current data_sources.uuid.';
COMMENT ON COLUMN public.overlay_data_tables.source_csv_filename IS
  'Original uploaded CSV filename used to set Content-Disposition when admins download sibling original.csv beside source_parquet_remote. Null for legacy uploads without a stored CSV.';
COMMENT ON COLUMN public.overlay_data_tables.taxon_source_remote IS
  'R2 key of the optional normalized taxon DB (taxon/taxon-source.parquet) retained across observation recompiles until cleared or replaced.';
COMMENT ON COLUMN public.overlay_data_tables.within_replicate_op IS
  'How multiple observation rows inside one replicate combine (sum or mean). Across-replicate aggregation is always mean.';
COMMENT ON COLUMN public.overlay_data_tables.zero_population_mode IS
  'any_missing_subjects: every valid event counts all subjects (absent subject = 0). filtered_subjects_only: upload provides its own per-subject 0 vs NULL/absent, while detail filters (e.g. sex=MALE) still zero-populate within surveyed subjects.';
COMMENT ON COLUMN public.overlay_data_tables.sentinel_rules IS
  'JSON array of SentinelRule objects normalizing sentinel rows (zero = surveyed, nothing seen; null = event not surveyed) at compile time.';
COMMENT ON COLUMN public.overlay_data_tables.exclusion_rules IS
  'JSON array of structured ExclusionRule predicates evaluated in DuckDB at compile time before events, observations, and surveyed.bin are written.';
```

v2 object keys under `derived_product_remote` (`projects/{slug}/public/{sourceUuid}/dataTables/{stable_id}/v2/{revision}`):

```
{derived_product_remote}/events.parquet
{derived_product_remote}/observations.parquet
{derived_product_remote}/surveyed.bin
{derived_product_remote}/column-stats.json
{derived_product_remote}/diagnostics.json
{derived_product_remote}/organism-catalog.parquet   # when organism is configured
{derived_product_remote}/organism-search.json       # read by /orgQuery?tables={v2RevPath}
{derived_product_remote}/organism-preview.json
```

The canonical v2 query endpoint is `{tablePath}/v2/{revision}/query`, keeping the query route, `column-stats.json`, `diagnostics.json`, and organism sidecars (`/orgQuery`) under one immutable revisioned prefix. `surveyed.bin` is absent when `subject_column` is null. `source_parquet_remote` and `taxon_source_remote` stay full R2 keys so source artifacts remain independent of compiled revisions (and `overlayDataTablePlugin.ts` never has to assume `data_sources.uuid` matches historical upload paths).

Existing production rows load as `derived_product_version = 1` with their current `parquet_remote`. The v2 engine does not read those files. A graphile-worker migration selects `derived_product_version = 1`, compiles `v2/1/`, sets `derived_product_version = 2`, `derived_product_revision = 1`, and `derived_product_remote`, and leaves v1 intact for rollback until teardown. Rows still at `0` are skipped. On subsequent v2 config edits, the compile job writes `v2/{rev + 1}/`, atomically updates the draft row, and deletes old `v2/{oldRev}/` objects only if no other active row (e.g. the published copy sharing `stable_id`) references that prefix. Failure leaves the previous revision and files untouched.

#### Authoring coverage (Lambda + DuckDB)

The config modal does not compile a product on each edit, and it does not keep a second directory. It sends the unsaved form settings through the GraphQL API to a synchronous (`RequestResponse`) invocation of `DataTablesHandler` (`action: "authoringCoverage"`). That handler runs the exact same DuckDB CTE pipeline that `v2/{rev}/` compilation uses (exclusions, no-data, temporal mapping, sentinel classification, replicate identity) against `source.parquet`, and returns an `AuthoringCoverageSummary` (the same shape persisted as `v2/{rev}/diagnostics.json` on Save). Nothing is written under `v2/`, no background job row is created, no Postgres connection is needed inside the Lambda (the API passes `source_parquet_remote`, overlay feature info, and the form settings), and `{tablePath}/v2/{rev}/query` cannot see it. Save is the one background job: it writes a fresh immutable `v2/{nextRev}/` directory and atomically updates `derived_product_version = 2`, `derived_product_revision = nextRev`, and `derived_product_remote`.

**Why Lambda + DuckDB instead of Cloudflare Workers:** Benchmarked on the real California `source.parquet` files (13 columns: exclusions, replicate/event keys, temporal parts, subject, value columns, notes) comparing `hyparquet` chunked column-at-a-time streaming against DuckDB:

| Table | Rows | `hyparquet` wall / CPU (Apple Silicon) | `hyparquet` peak heap | `hyparquet` R2 calls | DuckDB wall / CPU | DuckDB peak RAM |
|---|---:|---:|---:|---:|---:|---:|
| **Fish Transects v2** | 15,227,801 | **11.6 s** / **13.3 s** | 8.6 MB live / 82 MB peak* | 156 (512 KB blocks) / 1,489 uncoalesced | **0.67 s** / 3.6 s (3.0 s on 1 thread) | 70 MB |
| **Benthic Swath** | 4,387,580 | **3.2 s** / **3.7 s** | 83.5 MB | 7 (3.1 MB) | **0.17 s** / 1.0 s | 52 MB |
| **Benthic Point Contact** | 2,397,226 | **1.8 s** / **2.1 s** | 81.7 MB | 6 (2.6 MB) | **0.14 s** / 0.6 s | 55 MB |

*\*Decoding all 12 columns of a row group together peaked at 140.6 MB, exceeding Workers' 128 MB isolate limit. Streaming one column at a time kept live heap at 8.6 MB, but `hyparquet` still spent **8.3 s wall / 10.5 s CPU** just unpacking dictionary indices into 15.2M JS array elements per column (~500–750 ms/col even for `site`, which is 13 KB compressed).*

On Cloudflare Workers' server cores (~1.5–2× slower single-threaded than Apple Silicon), Fish Transects v2 lands at **~20–27 s CPU** before string date parsing or complex exclusion predicates — right against the 30 s CPU limit and uncomfortably slow for an interactive modal, without introducing client-driven cursor pagination. `DataTablesHandler` already has DuckDB, R2 credentials, 8 GB RAM, 8 GB `/tmp`, and `grantInvoke` from `GraphQLStack`. Caching `source.parquet` on Lambda's `/tmp` disk by `{stableId}-{etag}` gives **~1.5–2 s** on the first modal edit (78 MB R2 download + 0.67 s DuckDB) and **~0.7 s** on each subsequent edit while the container stays warm. It can start on the existing `DataTablesHandler` Lambda with no new CDK stack, and split to a lightweight non-VPC Lambda later only if cold starts are noticeable.

#### Preview summary & `diagnostics.json` contract (`AuthoringCoverageSummary`)

The synchronous authoring call and the persisted `v2/{rev}/diagnostics.json` share the same payload shape, defined in `@seasketch/data-tables`. It is organized around three primary authoring views, plus supporting diagnostics kept available for secondary panels and automated warnings:

1. **Data-drop funnel (`funnel`):** rows and data dropped or unmatched at every stage — `exclusion_rules` (total + per rule), `nodata_values` (per column with before/after mean & min, plus join/replicate-column warnings), **unknown subjects/taxa** (against `taxon-source.parquet` / organism config when present), **unknown join-features** (against the full overlay feature key list rather than truncated geostats histograms), and unparseable dates.
2. **Site × Time block diagram (`siteMatrix`, centerpiece of the preview tab):**
   - **Geographic site ordering:** extracted once from the parent overlay layer's FlatGeobuf/GeoJSON (`{ joinKey, label?, lon, lat }[]`, cached alongside `sources/` or `/tmp` — also giving exact join-key validation for layers with >500 features). Orientation is chosen automatically from the cosine-corrected geographic span: `latSpanKm >= lonSpanKm ? "north-south" : "west-east"` (`lat DESC` top-to-bottom for N–S coastlines like California; `lon ASC` for E–W coastlines). Overlay features with zero data rows stay in the list so spatial gaps are visible; unmatched join keys are grouped separately.
   - **Sparse cell encoding:** `[siteIdx, periodIdx, replicateCount, eventCount, observationCount, surveyedSubjectCount]` referencing `siteMatrix.sites` and the shared `timeline.periods` axis. On Fish Transects v2 (393 sites × 28 years), ~3,666 non-empty cells take ~60 KB raw (~15 KB gzipped). Supports an optional `dimension` column breakdown (e.g. `campus`, `method`) when the admin wants to color blocks by another survey attribute.
3. **All-sites timeline histogram (`timeline.periods`):**
   - Uses a **single uniform, gap-preserving calendar grid** shared by both the histogram and `siteMatrix` so gaps align vertically across the entire view.
   - Fixes the existing temporal preview histogram issues for non-`year` time steps (previously `downsamplePreviewBins` lumped sparse non-empty bins by array index whenever `bins.length > 96`, collapsing empty periods and creating unequal bucket widths). Instead, DuckDB bins onto explicit calendar units (`day`, `week`, `month`, `quarter`, `year`), starting from `defaultViewResolution` (or `nativeResolution`) and stepping up strictly on calendar boundaries only if the span exceeds a readable column cap (~180–240 columns), with explicit zero-count entries for empty periods. Each period carries `eventCount`, `replicateCount`, `observationCount`, and `siteCount`.

```ts
type AuthoringCoverageSummary = {
  funnel: {
    sourceRows: number;
    excludedRows: number;
    excludedByRule: Array<{ ruleId: string; label?: string; matchedRows: number }>;
    retainedRows: number;
    unmatchedJoin: {
      rowCount: number;
      distinctKeyCount: number;
      topKeys: Array<{ value: string; rowCount: number }>;
      overlayFeatureCount: number;
      overlayFeaturesWithData: number;
    };
    nodata: {
      totalCellsConverted: number;
      columns: Array<{
        column: string;
        matchCount: number;
        meanBefore: number | null;
        meanAfter: number | null;
        minBefore: number | null;
        minAfter: number | null;
      }>;
      joinOrReplicateColumnWarnings: Array<{ column: string; matchCount: number }>;
    };
    unknownSubjects: {
      rowCount: number;
      distinctValueCount: number;
      topValues: Array<{ value: string; rowCount: number }>;
    } | null;
    temporal: {
      parseableCount: number;
      unparseableCount: number;
      coverage: { start: string; end: string } | null;
      nativeResolution: TemporalPrecision | null;
      sampleUnparseable: Array<Record<string, unknown>>;
    } | null;
  };

  timeline: {
    binResolution: "year" | "quarter" | "month" | "week" | "day";
    coarsenedFrom?: TemporalPrecision;
    periods: Array<{
      start: string;
      end: string;
      label: string;
      eventCount: number;
      replicateCount: number;
      observationCount: number;
      siteCount: number;
    }>;
  };

  siteMatrix: {
    orientation: "north-south" | "west-east" | "unpositioned";
    sites: Array<{
      joinKey: string;
      label?: string;
      lat: number | null;
      lon: number | null;
      totalReplicates: number;
      totalEvents: number;
      totalObservations: number;
    }>;
    // [siteIdx, periodIdx, replicateCount, eventCount, observationCount, surveyedSubjectCount]
    cells: Array<[number, number, number, number, number, number]>;
    dimension?: {
      column: string;
      values: string[];
      cellValueIdx: number[]; // parallel to cells
    };
  };

  replicates: {
    eventCount: number;
    replicateCount: number;
    eventsPerReplicate: { min: number; median: number; max: number };
    rowsPerReplicate: { min: number; median: number; p95: number; max: number };
    subjectsPerReplicate: { min: number; median: number; max: number } | null;
    spotChecks: Array<{
      joinKey: string;
      when: string;
      identifiers: Record<string, unknown>;
      eventCount: number;
      rowCount: number;
      withinValues: Record<string, number | null>;
    }>;
  };

  coverage: {
    subjectCount: number;
    positiveRows: number;
    foldedZeroRows: number;
    nullOrAbsentPairs: number;
    explicitZeroFraction: number;
    explicitNullFraction: number;
    eventColumns: string[];
    observationColumns: string[];
    withinEventVaryingColumns: string[];
  };

  sentinels: {
    activeRules: Array<{ ruleId: string; effect: "zero" | "null"; matchedRows: number; affectedEvents: number }>;
    candidates: Array<{
      value: string;
      rowCount: number;
      zeroRows: number;
      nullRows: number;
      positiveRows: number;
      sampleNotes: string[];
    }>;
  };

  warnings: Array<{
    code: string;
    severity: "error" | "warning" | "info";
    message: string;
    details?: Record<string, unknown>;
  }>;
};
```

#### Monorepo package boundaries

Keep shared overlay-layer types separate from Data-Tables-only contracts and logic:

- **`packages/geostats-types` (`@seasketch/geostats-types`):** stays scoped to geostats and types shared across overlay layers generally (such as common temporal intervals, precision, and availability used by temporal map layers). Do not add Data-Tables-only rules or formats here.
- **`packages/data-tables` (`@seasketch/data-tables`):** new workspace package (built with `tsc -b`) for Data-Tables-only types, type guards, validation, and pure logic shared across `client`, `api`, `data-tables-handler`, and `pmtiles-server`:
  - Configuration & rule contracts: `ExclusionRule`, `SentinelRule`, `WithinReplicateOp`, `ZeroPopulationMode`, `AuthoringCoverageConfig`, `AuthoringCoverageSummary`, `DiagnosticsReport`.
  - Binary & wire formats: `surveyed.bin` encoder/decoder and `{tablePath}/v2/{rev}/query` parameter parsing/serialization.
  - Gradual home for Data-Tables-only helpers currently in `geostats-types` (such as `nodata.ts` and `organism.ts`).
- **`packages/data-tables-handler`:** owns the single DuckDB SQL/CTE source pipeline (exclusions, no-data, temporal derivation, sentinel classification, event/replicate grouping). Both the synchronous authoring coverage action and the asynchronous `v2/{rev}/` compile job run this same pipeline, so authoring summaries and compiled query products cannot drift.
- **`packages/pmtiles-server`:** stays purely the minimal `{tablePath}/v2/{rev}/query` reader over immutable `v2/{rev}/` artifacts (plus legacy `{tablePath}/query` for `derived_product_version = 1`), importing `surveyed.bin` decoding and query contracts from `@seasketch/data-tables`. No `source.parquet` scanning and no authoring rule engine.

`sentinel_rules` replaces `effort_marker_values`:

```ts
type SentinelRule = {
  id: string;
  label?: string;
  column: string;              // subject column, or a detail column
  values: string[];
  effect: "zero" | "null";     // zero: surveyed and nothing seen; null: event not surveyed
};
```

`exclusion_rules` replaces `excluded_values`. The rule type is in §4.4. `zero_population_mode = 'any_missing_subjects'` is today's `all_surveyed` (every valid event counts the full subject list, so any missing subject is `0`). `'filtered_subjects_only'` is for tables that zero-populate their own surveyed subjects (today's `rows_only` and compiled `coverage_file`): `surveyed.bin` marks `(event_id, subject) = 1` only where that subject actually has a non-null observation or zero-sentinel on the event, while **still** zero-populating detail filters (e.g. `classcode = 'SPUL' AND sex = 'MALE'`) to `0` on every event where `SPUL` was surveyed (even if only females or a `0` row were recorded).

Existing California rows migrate without a query-result change:

| Current | After |
|---|---|
| `calculation_mode = 'simple'` | `additional_replicate_identifiers` stays `[]` (`replicate_id = event_id`) |
| `coverage_mode = 'all_surveyed'` | `zero_population_mode = 'any_missing_subjects'` |
| `coverage_mode = 'rows_only'` | `zero_population_mode = 'filtered_subjects_only'` |
| `coverage_mode = 'coverage_file'` | `zero_population_mode = 'filtered_subjects_only'`; the coverage file is compiled into the first `surveyed.bin` and then dropped |
| `within_replicate_operations` empty, or every value `sum` | `within_replicate_op = 'sum'` |
| every configured within-op is `mean` (Kelp Invertebrate Size, Estuary Fish Length) | `within_replicate_op = 'mean'` |
| `effort_marker_values` | one `sentinel_rules` entry per value, `effect: "zero"`, column = `subject_column` |
| `excluded_values` `{ col: ["a","b"] }` | one `exclusion_rules` entry, `{ column: col, op: "in", values: ["a","b"] }` |
| `nodata_values` | unchanged; applied when the build runs, not stored as a second parquet |

No California table mixes `sum` and `mean` on different value columns, so the single `within_replicate_op` is lossless. Across-replicate choices also turn out to be lossless across all 32 California tables: every active table actually runs `mean` today in `resolveDataTableVisualizationSettings` — the non-`mean` entries (`visualization_ops = {sum}` on Fishing Effort, `{mean,sum}` on Benthic Swath / Fish Transects (old) / Observed Species / Sandy Beach Fish (Seine), `{max}` on BRUVs, and `across_replicate_operations = {"Amount": ["mean", "sum"]}` on `simple`-mode Reef Check Fish) are all stale leftovers in columns ignored by the table's active `calculation_mode`. Collapsing to across-replicate `mean` therefore changes zero active California map values.

Saving a config edit (exclusions, sentinels, nodata, temporal mapping, replicate columns, within-op, zero-population mode) compiles a new immutable `v2/{rev + 1}/` directory, atomically updates `derived_product_version = 2`, `derived_product_revision`, and `derived_product_remote` on the same row, and prunes the old revision directory if no other active row (such as a published copy) still references it. It does not insert a new `overlay_data_tables` row version. Uploading a new observation CSV still does. Edits that have not been saved only hit the coverage call.

#### `overlay_data_table_uploads` before

```sql
CREATE TABLE public.overlay_data_table_uploads (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    project_background_job_id uuid NOT NULL,
    table_of_contents_item_id integer NOT NULL,
    filename text NOT NULL,
    content_type text NOT NULL,
    processing_options jsonb DEFAULT '{}'::jsonb NOT NULL,
    overlay_geostats jsonb NOT NULL,
    overlay_join_column text,
    replace_overlay_data_table_id integer,
    error_details jsonb,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    temporal_config jsonb,                  -- copied onto the table when the job succeeds
    reprocess_of_overlay_data_table_id integer,
    nodata_config jsonb,
    organism_config jsonb
);
```

Coverage uploads are a row in this table (`processing_options.kind = 'coverage'`) whose success writes `coverage_remote`. Organism and nodata jobs rewrite the flat `data.parquet` and replace the table version.

#### `overlay_data_table_uploads` after

```sql
CREATE TABLE public.overlay_data_table_uploads (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    project_background_job_id uuid NOT NULL,
    table_of_contents_item_id integer NOT NULL,
    filename text NOT NULL,
    content_type text NOT NULL,
    processing_options jsonb DEFAULT '{}'::jsonb NOT NULL,
    overlay_geostats jsonb NOT NULL,
    overlay_join_column text,
    replace_overlay_data_table_id integer,          -- set only when the observation CSV itself is replaced
    reprocess_of_overlay_data_table_id integer,     -- set when recompiling the current source
    error_details jsonb,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    temporal_config jsonb,
    nodata_config jsonb,
    organism_config jsonb
);
```

The upload row is the one job. On success it writes `v2/{nextRev}/`, atomically updates `derived_product_version = 2`, `derived_product_revision = nextRev`, and `derived_product_remote`, and prunes the previous revision directory if no other active row (e.g. a published copy sharing `stable_id`) still references it. On failure the columns stay at their previous values (`0`, `1`, or prior `v2/{rev}`), and queries keep reading the previous product with zero torn reads. There is no coverage upload; the authoring summary is the synchronous Lambda call above. A taxon CSV upload writes `taxon/taxon-source.parquet` and sets `taxon_source_remote`; it does not require the admin to re-map roles on the next observation rebuild. Exclusion rules, sentinel rules, `within_replicate_op`, and `zero_population_mode` are read from the table row when the compile starts, not copied onto the upload. `temporal_config`, `nodata_config`, and `organism_config` stay ephemeral job inputs and are still copied onto the table only when the job succeeds.

#### Query files before

Today one parquet is the query table. Its columns are the uploaded CSV columns plus derived `_when_start` and `_when_end`, one row per source row, sorted for species locality (Fish Transects v2 is sorted by `classcode`, then time). For Fish Transects v2 that is 15,227,801 rows and these columns:

| Role | Columns |
|---|---|
| Survey context, repeated on every species row | `campus`, `method`, `survey_year`, `year`, `month`, `day`, `site`, `zone`, `level`, `transect`, `observer`, `depth`, `vis`, `temp`, `surge`, `pctcnpy`, `site_name_old`, `_when_start`, `_when_end` |
| Observation | `classcode`, `count`, `row_biomass_kgt`, `fish_tl`, `min_tl`, `max_tl`, `sex`, `notes` |

Zeros, sentinel rows, and not-surveyed pairs are all rows in that file. The Worker re-derives replicates from them on every cold query.

#### Query files after

`events.parquet` — one row per survey event. Ordered by `(survey group, _when_start, join column, …)`.

| Column | Type | Notes |
|---|---|---|
| `event_id` | `int32` | Dense, `0 .. E-1` |
| `replicate_id` | `int32` | Dense, `0 .. R-1`. Equal to `event_id` when `additional_replicate_identifiers` is empty |
| `_when_start`, `_when_end` | timestamp | From `temporal` |
| join column | source type | Feature id (`site` on Kelp Forest) |
| each `additional_replicate_identifiers` column | source type | `zone`, `transect` on Fish Transects |
| remaining survey-context columns | source type | `campus`, `method`, `level`, `observer`, `depth`, … |

`observations.parquet` — non-zero rows and any non-pure-zero row. Clustered by `(subject, event_id)`. Pure zeros and sentinel rows are not stored. Keyed strictly by `event_id` (not `replicate_id`, which is looked up via `eventToRep[event_id]` from `events.parquet` at query time).

| Column | Type | Notes |
|---|---|---|
| `event_id` | `int32` | Foreign key to `events.parquet` |
| subject column | source type | Omitted when `subject_column` is null (single-column in v2) |
| each `visualization_columns` entry | source type | `count`, `row_biomass_kgt` |
| each `observation_detail_columns` entry | source type | `fish_tl`, `sex`, … |
| any other column that varies within an event | source type | `notes` |

`surveyed.bin` — subject-major bitset over `event_id`, plus one precomputed `_any_subject` slice. Absent when there is no subject column (Human Use, Bull Kelp Algal Habitat).

| Field | Type |
|---|---|
| magic | 4 bytes, `SSSV` |
| format | `uint8` = 1. Bitset layout, not `derived_product_version`. |
| encoding | `uint8`, `0` dense bits, `1` roaring (per slice, for subjects above ~1M events) |
| `event_count` | `uint32` |
| `subject_count` | `uint32` |
| subject names | `subject_count` length-prefixed UTF-8 strings, slice order |
| slices | `subject_count` bit-vectors of `ceil(event_count / 8)` bytes, then the `_any_subject` vector |

Fish Transects v2 after the split: `events.parquet` has the 19 survey columns plus `event_id` and `replicate_id` (96,538 rows). `observations.parquet` keeps `classcode`, `count`, `row_biomass_kgt`, `fish_tl`, `min_tl`, `max_tl`, `sex`, and `notes` for the 543,319 positive rows. `NO_ORG` is a zero-sentinel, so those rows are a bit in `surveyed.bin` and are not observation rows. Benthic Swath and Benthic Point Contact use the same two files; their `NULL` pairs stay bit `0` because `zero_population_mode` is `filtered_subjects_only`.

### 4.3 How `> 0`, `0`, `NULL`, and Sentinel Rows Are Compiled

All cleanup runs in a deterministic DuckDB build pipeline from `source.parquet`:

1. **Apply `exclusion_rules`:** Drop ignored rows completely before anything else.
2. **Apply `nodata_values`:** Replace configured no-data tokens (e.g. `-88`) with `NULL`.
3. **Derive `_when_start` / `_when_end`** from temporal settings.
4. **Partition columns explicitly by role** (not functional dependencies alone, because sparse tables often have 1-row events where detail columns trivially look constant):
   - **`events.parquet`**: `event_id: int32`, `replicate_id: int32`, `_when_start`, `_when_end`, `joinColumn`, `additionalReplicateIdentifiers`, and all remaining survey-context columns (`campus`, `method`, `level`, `observer`, `depth`, …). Ordered by `(survey-group/campus, _when_start, joinColumn, …)` for optimal bitmap compression and time locality.
   - **`observations.parquet`**: `event_id: int32`, `subjectColumn` (if any), value column(s), `observationDetailColumns`, plus any remaining column that varies within an event (such as `notes`). Clustered by `(subjectColumn, event_id)` with ~32,768-row Snappy row groups.
5. **Normalize Sentinel Rows & build `surveyed.bin`** *(with non-throwing `TRY_CAST` / `TRY_STRPTIME` date parsing so bad dates like Hook-and-Line's `2023-8-32` are logged in `funnel.unparseableDates` rather than crashing compilation)*:
   - **Zero-sentinels** (e.g., `classcode = 'NO_ORG'`, `scientificname = 'Not recorded'` meaning "surveyed, nothing seen"): register their event in `events.parquet`, set `_any_subject[event_id] = 1`, and **omit the sentinel row from `observations.parquet` and the subject list**.
     - In `any_missing_subjects` mode (sparse tables): sets `surveyed[subject][event_id] = 1` for all subjects that do not have an explicit `value IS NULL` row on that event.
     - In `filtered_subjects_only` mode (zero-populated tables): does **not** set `surveyed[subject][event_id] = 1` for individual subjects that are absent or `NULL` on that event — so zero-populated tables that carry a `NO_ORG, count = 0` row on every transect (like Benthic Swath and Fish Transects v2) never fabricate `0`s for species a campus did not look for.
   - **Null-sentinels** (e.g., a row indicating a pass was aborted / not sampled, such as `NO CANOPY, NOT DONE`): **exclude that aborted event from `events.parquet`** (so it never enters denominators whether or not `subject_column` is set), omit from `observations.parquet`, and record the affected event/row count in `diagnostics.json`.
   - **Unified handling of zero-populated + null-populated AND zero-populated-only datasets (`filtered_subjects_only`):**
     - Real monitoring CSVs use both conventions — Benthic Swath even mixes them in the same file (UCSB emits explicit `count IS NULL` rows for uncounted taxa like `MEGSPP`, while UCSC and VRG omit rows for `MEGSPP` completely; Fish Transects v2 is zero-populated only with no `NULL` rows). Both conventions MUST produce identical final behavior:
       - Any row with `value !== null` (`> 0`, `< 0`, or `= 0`) → **`surveyed[subject][event_id] = 1`**. Non-zero rows (or zero rows carrying non-null detail values / multi-value mismatch) are written to `observations.parquet`; pure zero rows (`value = 0`, all detail columns `NULL`) are dropped from `observations.parquet` and reconstructed as `0` via `surveyed.bin`.
       - Explicit `value IS NULL` row **OR** absent `(event_id, subject)` row → **`surveyed[subject][event_id] = 0`** (no-data / not-surveyed on the map, excluded from denominators).
     - In `any_missing_subjects` mode (sparse / presence-only uploads):
       - An event sets `surveyed[subject][event_id] = 1` for absent subjects **only** when the event has either at least one non-null measurement or a `zero`-sentinel row (events whose only rows are all `NULL`/nodata, such as unmeasured `-88` seine hauls in Estuaries, stay `bit = 0` so they are not falsely zero-populated), and an explicit `value IS NULL` row for a specific `(event_id, subject)` keeps that subject's bit at `0`.
     - Because `surveyed.bin` is keyed by `(event_id, subject)` rather than detail columns, detail filters such as `v.classcode=SPUL&v.sex=MALE` still zero-populate to `0` on every event where `SPUL` was surveyed (`bit = 1`), in both modes.
   - **Precompute `_any_subject` bit-vector** in `surveyed.bin` (bitwise OR across all subjects) so unfiltered "All taxa" queries fetch a single ≤ 12 KB bit-vector instead of all 155 slices.
6. **Emit `diagnostics.json`** next to the v2 products when a save compiles them, using the exact `AuthoringCoverageSummary` contract in §4.2 (the authoring coverage call returns the same payload without writing the file):
   - Row counts: source rows, excluded rows, no-data conversions, events, replicates, retained observations, folded zero rows, null/unsurveyed pairs.
   - Replicate distributions across time (replicates per year/time step) and space (replicates per join feature, unmatched join keys, sites with zero replicates).
   - **Auto-flagged sentinel candidates:** subject values whose rows are 100% zero or null (or match common patterns like `NO_ORG`, `NOSP`, `NONE`, `NA`, `Not recorded`), with row counts and sample `notes` so admins can classify them during configuration.

### 4.4 More Flexible `exclusion_rules` Schema

Because exclusions are evaluated in DuckDB at build time rather than serialized into `/query` URL parameters, the schema is no longer constrained to `{ [column]: string[] }`. A simple typed rule array covers every pattern seen in California and common edge cases cleanly:

```ts
type ExclusionCondition =
  | { column: string; op: "in" | "notIn"; values: (string | number | boolean)[]; caseInsensitive?: boolean }
  | { column: string; op: "lt" | "lte" | "gt" | "gte"; value: number | string }
  | { column: string; op: "between"; min: number | string; max: number | string }
  | { column: string; op: "isNull" | "notNull" };

// A row is dropped if ANY rule matches; conditions within one rule are ANDed.
type ExclusionRule = {
  id: string;
  label?: string;
  all: ExclusionCondition[];
};
```

This directly addresses real pain points found in the California audit (e.g., Estuary Fish Abundances having to list both `"pa"` and `"PA"`, dropping numeric sentinel ranges like `< 0`, dropping rows where a required field `isNull`, or compound rules like `method = 'pa' AND year < 2010`) with **zero runtime cost** in the query engine.

### 4.5 Storage Reduction (Measured)

| Table | Current Flat Parquet | `events.parquet` (Snappy / ZSTD) | `observations.parquet` (Snappy / ZSTD) | `surveyed.bin` (gzip / ZSTD) | **New Derived Total (Snappy / ZSTD)** | **Reduction** |
|---|---:|---:|---:|---:|---:|---:|
| **Fish Transects v2** | 94 MB | 1.0 MB / 488 KB | 4.5 MB / 2.8 MB | 1.8 KB–696 KB* | **5.5–6.2 MB** / **3.3–4.0 MB** | **15–28×** |
| **Benthic Swath** | 19 MB | 440 KB / 240 KB | 2.7 MB / 1.6 MB | 51.5 KB / 11.0 KB | **3.2 MB** / **1.85 MB** | **6–10×** |
| **Benthic UPC** | 12 MB | 385 KB / ~200 KB | 2.2 MB / ~1.3 MB | 20.6 KB / 7.6 KB | **2.6 MB** / **~1.5 MB** | **4.6–8×** |

*\*`1.8 KB` for Fish v2 as uploaded; `~57–696 KB` with realistic campus/year history + up to 5% random exceptions; `1.83 MB` absolute ceiling at 50% pure random noise.*

---

## 5. Minimal Query Engine & Measured Benchmarks

### 5.1 Simplified Runtime Query Contract

Because exclusions, no-data, sentinel rows, zero-population mode, and calculation rules are compiled into the v2 products, the Cloudflare Worker `{tablePath}/v2/{rev}/query` endpoint shrinks to a single code path with a minimal parameter set. The client calls `{tablePath}/query` when `derived_product_version = 1` and `{tablePath}/v2/{rev}/query` when it is `2`. The v2 handler does not open a v1 parquet.

- `groupBy` (feature join column)
- `column` (value column)
- `when.start`, `when.end`, `when.step` (timeslider window & step)
- `q.*` (interactive user survey filters → evaluated on `events.parquet`)
- `v.*` (interactive user subject & detail filters → evaluated on `observations.parquet` + `surveyed.bin`)
- `within` (`sum` \| `mean`, from build metadata; across-replicates is always `mean`)

**Removed from `/v2/{rev}/query`:** `coverageMode`, `effortMarkers`, `excludedValues`/`not.in` plumbing, `replicateBy` runtime string hashing, `calculationMode` branching, and multi-op `across` calculation switches.

### 5.2 Execution Steps

1. **Event Pass (`events.parquet`):** Read `event_id`, `replicate_id`, join column, `_when_start`, `_when_end`, plus any active `q.*` columns. Populate `eventActive: Uint8Array(E)`, `eventToRep: Int32Array(E)`, and `repActive: Uint8Array(R)`.
2. **Surveyed Mask (`surveyed.bin`):**
   - Single subject (`v.classcode=SPUL`): 1 range fetch (≤ 12 KB), set `repSurveyed[eventToRep[i]] = 1` where `eventActive[i] && bit(i)`.
   - Multi-subject (`v.classcode=in.(…)` — e.g. "All rockfish"): fetch matching slices and bitwise-OR into `repSurveyed`.
   - Unfiltered ("All fish") or `mode === "all1"`: use precomputed `_any_subject` vector (1 range fetch, ≤ 12 KB) or `eventActive` directly.
3. **Observation Pass (`observations.parquet`):** Row-group prune by subject, read `event_id`, value column, and active `v.*` detail columns. Look up `r = eventToRep[event_id]`, accumulate into `repSum: Float64Array(R)` (and `repCount: Uint32Array(R)` if `within = mean`), and mark `repHasVal[r] = 1`.
4. **Finalize Across Replicates (`mean`):** Loop `r = 0..R-1`:
   - `repActive[r] === 0` → filtered out by `q.*` / `when.*`.
   - `repSurveyed[r] === 0 && repHasVal[r] === 0` → `notSurveyed` (excluded from denominator).
   - `repHasVal[r] === 1` → counted (`repSum[r]` or `repSum[r] / repCount[r]`).
   - `repHasVal[r] === 0 && repSurveyed[r] === 1` → `0` (for `within = sum`) or `noValue` (excluded from across-replicate mean for `within = mean`, e.g. organism length/size where nothing seen is undefined rather than `0 cm`).

Zero `JSON.stringify` keys and zero string-keyed `Map` allocations for replicates.

### 5.3 Prototype Benchmarks (`hyparquet` in Node, Cold — No Cache)

Tested with `hyparquet` (the exact library used in `packages/pmtiles-server`) on Snappy-compressed `events.parquet` + `observations.parquet` + `surveyed.bin`, cross-checked group-for-group against DuckDB on the original flat parquets:

| Query | Current Flat Engine | Normalized + Bitmap Prototype | Speedup | Bytes Read | Exactness vs DuckDB Oracle |
|---|---:|---:|---:|---:|---|
| Fish v2 — All years `SPUL` (cold) | **7,479 ms** | **84.4 ms** | **89×** | 1.92 MB | 3,666 / 3,666 groups, `maxAbsErr = 0` |
| Fish v2 — All years `SPUL + q.level=BOT` (cold) | **6,585 ms** | **63.5 ms** | **104×** | 1.93 MB | Exact |
| Fish v2 — All years `SPUL + q.depth>=10` (cold) | **6,364 ms** | **69.1 ms** | **92×** | 2.01 MB | Exact |
| Fish v2 — All years `SPUL + v.sex=MALE` (cold) | — | **67.5 ms** | — | 1.93 MB | 3,666 / 3,666 groups, `maxAbsErr = 0` |
| Fish v2 — All years `AARG` (warm `events`) | **184 ms** | **40.3 ms** (13.7 ms w/ 32K RGs) | **4.6–13×** | 0.70–1.17 MB | Exact |
| Fish v2 — **All rockfish** (31 `Sebastes` taxa, all years, cold) | **Timeout** | **144.5 ms** | **>100×** | 2.56 MB | 3,666 groups (170,273 obs) |
| Fish v2 — **All fish** (all 155 taxa, all years, cold) | **Timeout** | **130.4 ms** | **>100×** | 3.09 MB | 3,666 groups (543,319 obs) |
| Benthic Swath — All years `STRPURAD` (cold, **real 3-state**) | **4,609 ms** | **50.1 ms** | **92×** | 2.20 MB | 3,417 / 3,417 groups, `countDiff = 0`, `maxAbsErr = 0` |

**Time breakdown of the 84.4 ms cold Fish v2 query:**
- Read `events.parquet` (5 cols, 96.5K rows): **46.5 ms** (**0.8 ms** when warm)
- Event filter + 11.8 KB bitmap AND + replicate typed arrays: **3.8 ms**
- Read `observations.parquet` (pruned to 1 RG): **26.2 ms**
- Typed-array within/across aggregation across 40,795 replicates: **7.9 ms**

Even on sparse non-zero-populated tables (`Fish Transects (old)`, 544K rows), pre-materializing `events.parquet` (92K rows) eliminates Pass 1 row deduplication and cuts cold latency from **~467 ms → ~45 ms**.

---

## 6. Edge Cases & Design Details

1. **Keying by `event_id` vs `replicate_id`:**
   - Survey filters like `q.level=BOT` (Fish) and `q.observer` / `q.depth` (Swath) vary *within* a `(site, date, zone, transect)` replicate.
   - Keying `observations.parquet` and `surveyed.bin` by `event_id` keeps every `q.*` filter exact, preserves per-pass survey history, and ensures changing `additionalReplicateIdentifiers` only needs to refresh `replicate_id` on `events.parquet` (without touching `observations.parquet` or `surveyed.bin`).

2. **Detail filters (`v.sex=MALE`, `v.fish_tl>=10`) and size-specific survey history:**
   - Verified `maxAbsErr = 0` against DuckDB on `SPUL + sex=MALE`: surveyed events with no matching males resolve to `0`, while unsurveyed events stay `notSurveyed`.
   - When size cutoffs are modeled as distinct subject codes (e.g. `STRPURAD` vs `STRPURREC`), the `(event_id, subject)` bitmap captures them automatically.
   - `subject_column` remains a single column in v2 (matching all 32 California tables today). Compound subject tuples such as `(subject, size_bin)` or `(category, classcode)` are deferred to a future derived product version.

3. **Multi-value columns with differing `NULL` vs `0` states:**
   - Checked across California: in `Fish Transects_v2`, 2,806 rows have `count > 0` and `row_biomass_kgt = 0` (0 mismatches on `count = 0`); in `Fishing Effort`, 126 rows have `CPUE > 0` and `BPUE IS NULL` (0 mismatches on `CPUE = 0`). Because all rows where *any* value column is `> 0` stay in `observations.parquet`, both are preserved losslessly.
   - If a future table has zero rows where `colA = 0` and `colB IS NULL`, the builder can retain those rows in `observations.parquet` or emit a per-value-column bitmap only when they differ.

4. **Summary tables (formerly `simple` mode):**
   - Tables like `Human Use` (60,253 rows, 23 value columns, no subject column) or `Bull Kelp Algal Habitat` map cleanly onto the same artifacts: `events.parquet` holds survey columns with `replicate_id = event_id`, `observations.parquet` holds value columns keyed 1:1 by `event_id`, and `surveyed.bin` is omitted when there is no `subjectColumn`.

5. **QA/QC "Rows behind this value" modal (`raw` / `explain=1`):**
   - For a single feature, read matching `event_id`s from `events.parquet` and join with `observations.parquet` rows for those `event_id`s. Replicates with `repSurveyed[r] === 1 && repHasVal[r] === 0` are surfaced cleanly as `"surveyed — 0 observed"` from `events.parquet` + `surveyed.bin`, without storing or scanning 14.7M placeholder zero rows.

6. **Scaling bounds:**
   - Dense bit-vector size grows as `(E × S) / 8` bytes raw. Even at 5× Fish Transects (`500K events × 500 subjects`), raw size is 31 MB total and **62.5 KB per subject** uncompressed (typically 1–10 KB per subject gzipped). Above ~1M events, sparse subjects can use Roaring/delta-varint encoding per slice under the same `surveyed.bin` header (`encoding: "roaring"`), keeping the Worker reader unchanged.

---

## 7. Implementation Plan

The step-wise rollout, v1/v2 coexistence strategy, California migration process, legacy v1 teardown checklist, and per-phase manual smoke tests live in [implementation-plan.md](implementation-plan.md).
