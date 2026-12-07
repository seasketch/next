# Data Tables Storage, Reprocessing, and Query Engine Refactor

Related issue: [seasketch/next#1145](https://github.com/seasketch/next/issues/1145)

This document investigates why zero-populated monitoring tables (specifically `Fish Transects_v2.parquet`, alongside California's other large zero-populated tables like `Benthic Swath` and `Benthic Point Contact`) are slow or timing out in the current Data Tables engine, measures the true information complexity of arbitrary per-replicate survey history, and defines a unified storage, reprocessing, and query architecture aligned with the goals in [#1145](https://github.com/seasketch/next/issues/1145).

**Core design principles:**
- **Compile configuration into standardized derived products; keep the query engine minimal.** Exclusions, no-data conversions, sentinel-row normalization, and survey-eligibility resolution happen during DuckDB reprocessing from immutable source files — not in the Cloudflare Worker query string.
- **One unified calculation model (retire `simple` mode).** Every Data Table explicitly models how rows relate to sampling replicates; summary tables simply default to one row per event = one replicate. Across-replicate aggregation is fixed to `mean`; within-replicate aggregation is a single table-level choice of `sum` (amounts/counts/cover) vs `mean` (sizes/measurements).
- **Support both partner-zero-populated tables and sparse ("virtually zero-populated") tables through one format.** We do **not** assume survey eligibility can be reconstructed from external rules such as taxon-table `LOOKED` flags; partner-zero-populated uploads are treated as ground truth for `0` vs `NULL`/absent, while sparse uploads continue to assume missing subjects are `0` whenever an event occurred.
- **Explicit readiness gate.** Newly uploaded tables remain disabled for end-user visualization until configured and compiled into derived query artifacts, giving admins immediate diagnostic feedback on replicate counts, spatial/temporal distributions, and candidate sentinel rows.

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
  sources/
    original.csv               # verbatim uploaded CSV (audit & download)
    source.parquet             # 1:1 lossless CSV->parquet for fast DuckDB reprocessing
    taxon-source.parquet       # optional persisted normalized taxon DB (survives reprocessing)

  builds/{buildId}/            # atomically swapped whenever configuration or source changes
    events.parquet             # 1 row per distinct survey event; dense event_id (0..E-1) & replicate_id (0..R-1)
    observations.parquet       # positive (+ any non-pure-zero) rows referencing event_id; clustered by (subject, event_id)
    surveyed.bin               # subject-major bitset over event_id (+ precomputed _any_subject vector)
    column-stats.json          # post-exclusion, post-normalization stats for filter menus
    diagnostics.json           # replicate counts, time/site distributions, exclusion counts, sentinel candidates
    organism-catalog.parquet   # derived from observations + taxon-source.parquet (when configured)
    organism-search.json
    organism-preview.json
```

### 4.1 Canonical Source Artifacts (Persisted Across Reprocessing)

1. **`original.csv` + `source.parquet`**
   - On initial upload, DuckDB converts `original.csv` 1:1 into `source.parquet` (preserving raw types and strings before exclusions, no-data conversions, or sentinel normalization) and emits initial column stats + auto-detected sentinel candidates.
   - Any subsequent configuration change reprocesses directly from `source.parquet` (~1–3 s in DuckDB even for 15M rows) rather than re-parsing a multi-gigabyte CSV.

2. **`taxon-source.parquet` (Persisted Normalized Taxon DB)**
   - Once an admin uploads a taxon/species CSV and identifies its column roles (`code`, `scientificName`, `commonName`, `genus`, `species`, `wormsAphiaId`, `description`, `classJoinColumn`), the processor writes a normalized `taxon-source.parquet` alongside the table's sources.
   - Reprocessing the data table (e.g., changing exclusions, temporal mapping, sentinel rows, or uploading a new version of the observation CSV) automatically re-enriches against `taxon-source.parquet` without requiring the admin to re-upload or re-map the taxon table.
   - Admins can explicitly clear or replace `taxon-source.parquet` independently of observation reprocessing.

### 4.2 Postgres Schema & Configuration Simplifications

Aligned with [#1145](https://github.com/seasketch/next/issues/1145) and the audit of all 31 California monitoring tables:

| Area | Current Schema | Target Schema |
|---|---|---|
| **Readiness gate** | Immediately queryable on upload with open-ended defaults | Explicit state (`unconfigured` → `building` → `ready` / `failed`, plus `active_build_id`). End-user menus and `/query` only serve `ready` tables. |
| **Calculation mode** | Dual mode: `calculation_mode` (`simple` \| `replicates`) + `visualization_ops` | **Single model** (`simple` mode removed). Every table defines its replicate structure (`additional_replicate_identifiers`, `replicate_label`); summary tables use the default (`additional_replicate_identifiers = []`, 1 row = 1 event = 1 replicate). |
| **Within / across ops** | Per-column maps `within_replicate_operations` (`sum`/`mean`/`min`/`max`) + `across_replicate_operations` (multi-choice) | **Across replicates fixed to `mean`** (no map-user op switcher). **Single table-level `within_replicate_op`: `'sum' \| 'mean'`** (default `'sum'` for counts/amounts/cover; `'mean'` for sizes/measurements such as Kelp Invertebrate Size). |
| **Missing subjects / zero-population** | `coverage_mode` (`all_surveyed` \| `rows_only` \| `coverage_file`) + `coverage_remote` | Single build-time setting: **`zero_population_mode`: `'virtual'` (missing subject = `0` for valid events) \| `'explicit'` (trust uploaded `0` vs `NULL`/absent)**. Compiled into `surveyed.bin`; `coverage_file` retired. |
| **Sentinel rows** (formerly `"Nothing seen"` rows) | `effort_marker_values text[]` evaluated at query time | **`sentinel_rules jsonb`**: distinguishes **zero-sentinels** (e.g. `NO_ORG`, `NOSP`, `Not recorded` → event surveyed, `0` observed) from **null-sentinels** (e.g. aborted/not-done pass → event not surveyed / `NULL`). Compiled into `events.parquet` + `surveyed.bin` at build time; never sent to `/query`. |
| **Rows to ignore** | `excluded_values jsonb` (`{ col: string[] }`, exact case-sensitive strings only, sent as `q.col=not.in.(...)` at query time) | **`exclusion_rules jsonb`**: structured predicate list (see §4.4) evaluated in DuckDB **at build time** before writing `events`/`observations`/`surveyed.bin`. Never sent to `/query`. |
| **No-data values** | `nodata_values jsonb` | Converted to `NULL` in DuckDB **at build time** before building derived products. Never sent to `/query`. |

### 4.3 How `> 0`, `0`, `NULL`, and Sentinel Rows Are Compiled

All cleanup runs in a deterministic DuckDB build pipeline from `source.parquet`:

1. **Apply `exclusion_rules`:** Drop ignored rows completely before anything else.
2. **Apply `nodata_values`:** Replace configured no-data tokens (e.g. `-88`) with `NULL`.
3. **Derive `_when_start` / `_when_end`** from temporal settings.
4. **Partition columns explicitly by role** (not functional dependencies alone, because sparse tables often have 1-row events where detail columns trivially look constant):
   - **`events.parquet`**: `event_id: int32`, `replicate_id: int32`, `_when_start`, `_when_end`, `joinColumn`, `additionalReplicateIdentifiers`, and all remaining survey-context columns (`campus`, `method`, `level`, `observer`, `depth`, …). Ordered by `(survey-group/campus, _when_start, joinColumn, …)` for optimal bitmap compression and time locality.
   - **`observations.parquet`**: `event_id: int32`, `replicate_id: int32`, `subjectColumn` (if any), value column(s), `observationDetailColumns`, plus any remaining column that varies within an event (such as `notes`). Clustered by `(subjectColumn, event_id)` with ~32,768-row Snappy row groups.
5. **Normalize Sentinel Rows & build `surveyed.bin`:**
   - **Zero-sentinels** (e.g., `classcode = 'NO_ORG'` meaning "surveyed, nothing seen"): register their event in `events.parquet`, set `bit = 1` in `surveyed.bin` for surveyed subjects (or for all subjects in `virtual` mode), and **omit the sentinel row from `observations.parquet` and the subject list**.
   - **Null-sentinels** (e.g., a row indicating a pass was aborted / not sampled, such as `NO CANOPY, NOT DONE`): register the event as `notSurveyed` (`bit = 0` in `surveyed.bin`, or exclude from valid events) and omit from `observations.parquet`.
   - **Normal observation rows** for `(event_id, subject)`:
     - Any row with `value > 0` (or non-zero, or a rare zero row carrying non-null detail values / multi-value mismatch) → written to **`observations.parquet`**, and sets **`surveyed[subject][event_id] = 1`**.
     - Pure zero row (`value = 0`, all detail columns `NULL`) → **dropped from `observations.parquet`**, and sets **`surveyed[subject][event_id] = 1`**.
     - `value IS NULL` or absent row → **dropped from `observations.parquet`**, and leaves **`surveyed[subject][event_id] = 0`** (in `explicit` mode) or **`1`** for valid non-null-sentinel events (in `virtual` mode).
   - **Precompute `_any_subject` bit-vector** in `surveyed.bin` (bitwise OR across all subjects) so unfiltered "All taxa" queries fetch a single ≤ 12 KB bit-vector instead of all 155 slices.
6. **Emit `diagnostics.json`** alongside the build:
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

Because exclusions, no-data, sentinel rows, zero-population mode, and calculation rules are compiled into the build artifacts, the Cloudflare Worker `/query` endpoint shrinks to a single code path with a minimal parameter set:

- `groupBy` (feature join column)
- `column` (value column)
- `when.start`, `when.end`, `when.step` (timeslider window & step)
- `q.*` (interactive user survey filters → evaluated on `events.parquet`)
- `v.*` (interactive user subject & detail filters → evaluated on `observations.parquet` + `surveyed.bin`)
- `within` (`sum` \| `mean`, from build metadata; across-replicates is always `mean`)

**Removed from `/query`:** `coverageMode`, `effortMarkers`, `excludedValues`/`not.in` plumbing, `replicateBy` runtime string hashing, `calculationMode` branching, and multi-op `across` calculation switches.

### 5.2 Execution Steps

1. **Event Pass (`events.parquet`):** Read `event_id`, `replicate_id`, join column, `_when_start`, plus any active `q.*` columns. Populate `eventActive: Uint8Array(E)` and `repActive: Uint8Array(R)`.
2. **Surveyed Mask (`surveyed.bin`):**
   - Single subject (`v.classcode=SPUL`): 1 range fetch (≤ 12 KB), set `repSurveyed[rep_id] = 1` where `eventActive[i] && bit(i)`.
   - Multi-subject (`v.classcode=in.(…)` — e.g. "All rockfish"): fetch matching slices and bitwise-OR into `repSurveyed`.
   - Unfiltered ("All fish") or `mode === "all1"`: use precomputed `_any_subject` vector (1 range fetch, ≤ 12 KB) or `eventActive` directly.
3. **Observation Pass (`observations.parquet`):** Row-group prune by subject, read `event_id`, `replicate_id`, value column, and active `v.*` detail columns. Accumulate into `repSum: Float64Array(R)` (and `repCount: Uint32Array(R)` if `within = mean`) and mark `repHasVal[r] = 1`.
4. **Finalize Across Replicates (`mean`):** Loop `r = 0..R-1`:
   - `repActive[r] === 0` → filtered out by `q.*` / `when.*`.
   - `repSurveyed[r] === 0 && repHasVal[r] === 0` → `notSurveyed` (excluded from denominator).
   - `repHasVal[r] === 1` → counted (`repSum[r]` or `repSum[r] / repCount[r]`).
   - `repHasVal[r] === 0 && repSurveyed[r] === 1` → `0` (for `within = sum`) or `noValue` (for `within = mean`).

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
   - If a partner table ever zero-populates `(event, subject, size_bin)` explicitly, the bitmap key becomes the compound tuple `(subject, size_bin)` — the same mechanism used for UPC's `(category, classcode)`.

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

## 7. Implementation Sequencing

1. **Optional immediate tactical mitigation (no schema change):** In `packages/pmtiles-server/src/dataTables/engine/execute.ts`, include equality `v.<subject>` filters in Pass 1 when `coverageMode === "rows_only"`. This drops cold single-species Fish v2 queries from ~7.5 s to ~0.2 s while the refactor is built (it does not fix file size, "All fish"/"All rockfish" timeouts, or engine complexity).
2. **Database & schema refactor (`packages/api/migrations/current.sql`):**
   - Add table build state (`status`, `active_build_id`, `diagnostics_url`, `taxon_source_remote`), `within_replicate_op`, `zero_population_mode`, `sentinel_rules`, and `exclusion_rules`.
   - Remove `calculation_mode`, `visualization_ops`, `within_replicate_operations`, `across_replicate_operations`, `coverage_mode`, `coverage_remote`, `effort_marker_values`, and `excluded_values` (migrating existing California table configs into the simplified fields).
   - Gate end-user TOC/query exposure on `status = 'ready'`.
3. **DuckDB build pipeline (`packages/data-tables-handler`):**
   - Persist `original.csv` + `source.parquet` on initial upload and `taxon-source.parquet` on taxon upload.
   - Implement the build job that compiles `source.parquet` + config (+ `taxon-source.parquet` if present) into `events.parquet`, `observations.parquet`, `surveyed.bin`, `column-stats.json`, `diagnostics.json`, and organism sidecars atomically under `builds/{buildId}/`.
4. **Minimal Worker query engine (`packages/pmtiles-server`):**
   - Replace the two-pass string-keyed flat-parquet replicate engine with the typed-array `events.parquet` + `observations.parquet` + `surveyed.bin` reader.
   - Keep `raw` / `explain=1` audit output consistent with aggregated output using the same `events` + `observations` + `surveyed.bin` join.
