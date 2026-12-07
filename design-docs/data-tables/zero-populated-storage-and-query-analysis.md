# Zero-Populated Data Tables: Storage, Complexity, and Query Engine Analysis

This document investigates why zero-populated monitoring tables (specifically `Fish Transects_v2.parquet`, alongside California's other large zero-populated tables like `Benthic Swath` and `Benthic Point Contact`) are slow in the current Data Tables engine, measures the true information complexity of arbitrary per-replicate survey history, and evaluates a refactored storage and query architecture.

**Key constraint:** We do **not** assume survey eligibility can be reconstructed from external rules such as taxon-table `LOOKED` flags. Partner-provided zero-populated tables are treated as the ground truth for which `(survey event, subject)` pairs were surveyed (`0` or `>0`) versus not surveyed (`NULL` / absent).

---

## Executive Summary

1. **Why queries are slow today:** On `Fish Transects_v2.parquet` (15.2M rows, 94 MB), cold queries take **4.5–7.5 seconds** because Pass 1 (`registerReplicates`) scans all **15.2M rows across all 124 row groups** (ignoring `v.classcode`) just to discover **40,795 replicates**. Pass 2 (the actual species query) only scans 1–2 row groups and takes **50–180 ms**. Changing any survey filter (`q.level`, `q.depth`, `q.campus`, `when.*`) or hitting a cold Worker isolate busts the in-memory roster cache and repeats the 6–7.5 s scan.
2. **Why the file is 94 MB:** **96.4%** of rows are `count = 0` (14.68M zeros vs 543K positive rows), and **96.1% of the compressed file size (90.3 MB of 94 MB)** is just repeating 19 survey-event metadata columns (`depth`, `observer`, `temp`, `vis`, `site`, `day`, …) 155 times across 96,538 survey passes.
3. **Irreducible complexity is tiny:** Even if every single `(event, species)` pair in `Fish Transects_v2` had completely arbitrary, incompressible 50/50 random survey history (theoretical maximum entropy), a dense 1-bit-per-pair surveyed bitmap is only **1.83 MB uncompressed** total (**11.8 KB per species** at pass level, or **5.0 KB per species** at replicate level). On real 3-state partner data (`Benthic Swath`: 723K NULLs, 3.29M zeros, 374K positives), the exact lossless event-level bitmap compresses to **51.5 KB gzip / 11.0 KB ZSTD** (**0.62 KB/species**).
4. **Refactored architecture performance:** Decomposing an upload at ingest into three artifacts — `events.parquet` (pre-assigned `event_id`/`replicate_id` + survey columns), `observations.parquet` (non-zero rows referencing `event_id`), and `surveyed.bin` (subject-major bit-vectors) — cuts `Fish Transects_v2` from **94 MB → ~5.5–7.3 MB** (Snappy) and drops cold `hyparquet` query latency from **4.5–7.5 s → 50–84 ms (~90–104× faster)** with **0.0 numerical error** verified against DuckDB across all 3,666 Fish groups and all 3,417 3-state Benthic Swath groups.

---

## 1. Anatomy of `Fish Transects_v2.parquet` and Peer Tables

Measured directly via DuckDB on `/Users/cburt/Downloads/Fish Transects_v2.parquet` (identical row count to production Fish Transects) and California's other large zero-populated tables (`Benthic Swath` and `Benthic Point Contact` / UPC):

| Table | Flat Parquet | Total Rows | `> 0` Rows | `= 0` Rows | `NULL` Rows | Distinct Subjects | Survey Events | Replicates (`site, _when_start, zone, transect`) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Fish Transects v2** | 94 MB | 15,227,801 | 543,319 (3.6%) | 14,684,482 (96.4%) | 0 | 155 | 96,538 | 40,795 (42,803 by YMD) |
| **Benthic Swath** | 19 MB | 4,387,580 | 373,709 (8.5%) | 3,290,886 (75.0%) | 722,985 (16.5%) | 189 | 40,873 | 19,457 |
| **Benthic Point Contact (UPC)** | 12 MB | 2,397,226 | 232,588 (9.7%) | 1,947,107 (81.2%) | 217,531 (9.1%) | 91 `(cat, class)` | 32,692 | 19,089 |

### Structural findings in `Fish Transects_v2.parquet`

1. **Strict 1:1 functional dependency on survey passes:**
   - Every one of the **19 survey-context columns** (`campus`, `method`, `survey_year`, `year`, `month`, `day`, `site`, `zone`, `level`, `transect`, `observer`, `depth`, `vis`, `temp`, `surge`, `pctcnpy`, `site_name_old`, `_when_start`, `_when_end`) has `max(COUNT DISTINCT) = 1` within each of the **96,538** `(site, year, month, day, zone, transect, level)` passes.
   - Repeating those 19 columns across 155 species accounts for **90.3 MB of the 94.0 MB file (96.1%)**:
     - Top compressed columns: `depth` (15.1 MB), `observer` (14.0 MB), `temp` (12.3 MB), `vis` (11.8 MB), `site` (9.1 MB), `day` (7.4 MB), `level` (4.9 MB), `pctcnpy` (3.6 MB), `surge` (3.1 MB), `month` (3.1 MB).
     - All 8 observation-level columns combined (`row_biomass_kgt`, `count`, `fish_tl`, `notes`, `min_tl`, `max_tl`, `sex`, `classcode`): **3.7 MB total**.
   - Why do survey columns compress so poorly in the flat file? Because `clusterParquet.ts` sorts by `(classcode, _when_start, zone, transect, …)`. Within each `classcode` block, `site`, `day`, `observer`, `depth`, `temp`, and `vis` vary on every row, destroying run-length encoding and forcing all 155 species blocks to store independent copies of all 96,538 passes.

2. **Zero rows carry no observation details:**
   - Across all 14,684,482 zero rows in `Fish Transects_v2`: **0** have `fish_tl`, `min_tl`, `max_tl`, `sex`, or non-zero `row_biomass_kgt`. (3,141 zero rows have `notes`, all on `classcode = 'NO_ORG'`.)
   - Checked across California's other tables: **0** zero rows carry `size_bin` in Rocky Intertidal Sea Stars; **1** zero row (out of 3.29M) carries `size` in Benthic Swath, and **0** carry `disease`.

3. **Note on `Fish Transects_v2.parquet` vs `Swath`/`UPC`:**
   - In this specific export of `Fish Transects_v2.parquet`, `COUNT(DISTINCT (pass, classcode)) = 14,963,390 = 96,538 × 155` with **0 NULL counts** — every single pass has all 155 species populated (including `NO_ORG`).
   - By contrast, **Benthic Swath** (722,985 NULLs) and **Benthic UPC** (217,531 NULLs) contain genuine 3-state partner data (`>0` vs `0` vs `NULL`), with **zero conflicts** per `(replicate, classcode)` (no pair has both `NULL` and `0` or `>0`). Those two tables therefore serve as exact real-world benchmarks for non-trivial survey history without relying on `LOOKED` flags.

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
| Fish (old, 544K rows) — All years, `v.classcode=SPUL` (cold) | **0.47 s** | 1,087,914 | 543,957 | 3,481 |
| Benthic Swath (4.4M rows) — All years, `v.classcode=STRPURAD` (cold) | **4.61 s** | 8,775,160 | 4,387,580 | 3,418 |
| Benthic Swath — All years, `v.classcode=MESFRAAD` (warm roster, unclustered) | **1.74 s** | 4,387,580 | 4,387,580 | 3,418 |

### Why this happens in `packages/pmtiles-server/src/dataTables/engine/execute.ts`

1. **Pass 1 (`registerReplicates`) ignores `v.classcode`:** Replicate registration runs over `plan.filters` + `plan.when` only, so it must decode `site`, `zone`, `transect`, `_when_start`, `_when_end` (and any `q.*` column) across **every row group** — all 15.2M rows — to discover 40,795 unique replicate keys via `JSON.stringify` into a JS `Map`.
2. **Time clustering conflicts with species clustering:** Because the file is sorted by `(classcode, _when_start, …)`, each species's row groups span all 28 years (`1999–2026`). Even a single-year query (`2024`) cannot prune a single row group in Pass 1 (`15,350,681` rows scanned, 4.49 s).
3. **The in-memory `rosterCache` is brittle:** Any change to a survey filter (`q.level`, `q.depth`, `q.campus`, `when.*`) or a different Cloudflare Worker isolate misses the cache and triggers another 6–7.5 s full scan.

---

## 3. How Irreducible Is the Survey-State Complexity?

Suppose we treat the partner's uploaded zero-populated table as an opaque oracle: **any arbitrary `(event_id, subject_id)` cell** can independently be surveyed (`0` or `>0`) or not surveyed (`NULL` / absent), with no reliance on external taxonomy/protocol rules.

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
- Furthermore, storing `(event_id, classcode)` as a relational parquet table instead of a bitset is ~300× worse (`swath_event_surveyed.parquet` was **3.3 MB** ZSTD vs **11.0 KB** ZSTD as a bitmap). The bitset representation is the decisive factor.

---

## 4. Proposed Normalized + Bitset Architecture

Instead of storing one flat denormalized parquet containing millions of duplicate zero rows, decompose each replicate-mode table at ingest (in DuckDB, taking ~2–3 seconds on Fish Transects v2) into **three artifacts** under the table's R2 prefix:

```
dataTables/{uploadId}/
  events.parquet         # 1 row per distinct survey event/pass; integer event_id (0..E-1) & replicate_id (0..R-1)
  observations.parquet   # non-zero (and any non-pure-zero) rows referencing event_id; clustered by (subject, event_id)
  surveyed.bin           # subject-major bitset index: tiny JSON/binary header + per-subject bit-vectors (HTTP Range readable)
```

### 4.1 Artifact Details

1. **`events.parquet` (Survey Events / Passes)**
   - One row per distinct survey event (finest combination of survey-context columns — 96,538 rows for Fish Transects, 40,873 for Swath, 32,692 for UPC).
   - Assigns compact, contiguous `event_id: int32` (`0 .. E-1`) ordered by `(campus/survey-group, _when_start, site, …)` so temporally and programmatically adjacent surveys share adjacent bits (dramatically improving bitmap compression and time pruning).
   - Also stores `replicate_id: int32` (`0 .. R-1`) for the currently configured `replicateBy` columns, plus `_when_start`, `_when_end`, join column, and all survey-context columns (`campus`, `method`, `level`, `depth`, `observer`, `temp`, `vis`, …).
   - **Why key by `event_id` rather than `replicate_id`?** Because survey filters like `q.level=BOT` or `q.depth>=10` operate at pass/event granularity (e.g., `level` varies inside a `(site, date, zone, transect)` replicate in Fish; `observer` and `depth` vary inside a transect in Swath). Keying `observations` and `surveyed.bin` by `event_id` means:
     - Every survey filter (`q.*`) evaluates accurately over `events.parquet`.
     - Changing `additionalReplicateIdentifiers` in admin settings **never** invalidates `observations.parquet` or `surveyed.bin` — `replicate_id` can either be derived dynamically in ~4 ms from `events.parquet` or refreshed with a fast rewrite of `events.parquet` alone.

2. **`observations.parquet` (Positive & Non-Pure-Zero Rows)**
   - Keeps every row where any value column is `> 0` (or non-zero), **plus** any rare zero row that carries non-null detail values (or differs in another value column) so the split is **100% lossless**.
   - Drops pure zero rows (all value columns `= 0`, all detail columns `NULL`) and pure `NULL` rows.
   - Columns: `event_id: int32`, `replicate_id: int32`, subject column, value column(s), detail columns (`fish_tl`, `min_tl`, `max_tl`, `sex`, `size`, `disease`, `notes`).
   - Sorted by `(subject, event_id)` with moderate row groups (e.g. **32,768 rows**, Snappy compressed for fast `hyparquet` decode).

3. **`surveyed.bin` (Subject-Major Surveyed Bitset)**
   - Header: `{ version, eventCount, subjects: { [subjectKey]: { offset, length, encoding: "all1" | "all0" | "raw" | "gzip" } } }`.
   - For each subject, bit `i` is `1` iff `event_id = i` had at least one non-null value (`0` or `>0`) for that subject in the uploaded table, and `0` if that subject was `NULL` or absent for `event_id = i`.
   - A query for subject `SPUL` fetches **only `SPUL`'s byte range** (40 B – 12 KB), never the whole file.
   - For non-zero-populated tables (`all_surveyed`), `surveyed.bin` is omitted (implicitly `all1`).

### 4.2 Storage Reduction (Measured)

| Table | Current Flat Parquet | `events.parquet` (Snappy / ZSTD) | `observations.parquet` (Snappy / ZSTD) | `surveyed.bin` (gzip / ZSTD) | **New Total (Snappy / ZSTD)** | **Reduction** |
|---|---:|---:|---:|---:|---:|---:|
| **Fish Transects v2** | 94 MB | 1.0 MB / 488 KB | 4.5 MB / 2.8 MB | 1.8 KB–696 KB* | **5.5–6.2 MB** / **3.3–4.0 MB** | **15–28×** |
| **Benthic Swath** | 19 MB | 440 KB / 240 KB | 2.7 MB / 1.6 MB | 51.5 KB / 11.0 KB | **3.2 MB** / **1.85 MB** | **6–10×** |
| **Benthic UPC** | 12 MB | 385 KB / ~200 KB | 2.2 MB / ~1.3 MB | 20.6 KB / 7.6 KB | **2.6 MB** / **~1.5 MB** | **4.6–8×** |

*\*`1.8 KB` for Fish v2 as uploaded; `~57–696 KB` with realistic campus/year history + up to 5% random exceptions; `1.83 MB` absolute ceiling at 50% pure random noise.*

---

## 5. Query Execution Algorithm & Measured Benchmarks

### 5.1 How a Query Executes

1. **Event Pass (`events.parquet`):** Read only `event_id`, `replicate_id`, `site`, `_when_start` (plus any active `q.*` columns). Build:
   - `eventActive: Uint8Array(E)` (1 if event passes `when.*` and `q.*`)
   - `repActive: Uint8Array(R)`, `repSurveyed: Uint8Array(R)`
   - Fetch the subject's bit-vector from `surveyed.bin` (1 range request, ≤ 12 KB) and set `repSurveyed[rep_id] = 1` whenever `eventActive[i] === 1 && bit(i) === 1`.
   - Because `event_id` and `replicate_id` are dense integers `0..E-1` and `0..R-1`, **there is zero `JSON.stringify` and zero string-keyed `Map` allocation** for replicates.
2. **Observation Pass (`observations.parquet`):** Row-group prune by `subject`, read `event_id`, `replicate_id`, value column, and any `v.*` detail columns. For rows where `eventActive[event_id] === 1` and detail filters pass, accumulate into `repSum: Float64Array(R)` (or `min`/`max`/`count` typed arrays) and mark `repHasVal[r] = 1`.
3. **Finalize Across Replicates:** Loop `r = 0..R-1`:
   - `repActive[r] === 0` → filtered out by `q.*` / `when.*`.
   - `repSurveyed[r] === 0 && repHasVal[r] === 0` → `notSurveyed` (excluded from denominator).
   - Otherwise → value is `repHasVal[r] ? reduced(r) : 0` (for `within = sum/min/max`; or `noValue` for `within = mean`).

### 5.2 Prototype Benchmarks (`hyparquet` in Node, Cold — No Cache)

Tested using `hyparquet` (the exact library used in `packages/pmtiles-server`) on Snappy-compressed `events.parquet` + `observations.parquet` + `surveyed.bin`, and cross-checked group-for-group against DuckDB running on the original flat parquets:

| Query | Current Flat Engine | Normalized + Bitmap Prototype | Speedup | Bytes Read | Exactness vs DuckDB Oracle |
|---|---:|---:|---:|---:|---|
| Fish v2 — All years `SPUL` (cold) | **7,479 ms** | **84.4 ms** | **89×** | 1.92 MB | 3,666 / 3,666 groups, `maxAbsErr = 0` |
| Fish v2 — All years `SPUL + q.level=BOT` (cold) | **6,585 ms** | **63.5 ms** | **104×** | 1.93 MB | Exact |
| Fish v2 — All years `SPUL + q.depth>=10` (cold) | **6,364 ms** | **69.1 ms** | **92×** | 2.01 MB | Exact |
| Fish v2 — All years `SPUL + v.sex=MALE` (cold) | — | **67.5 ms** | — | 1.93 MB | 3,666 / 3,666 groups, `maxAbsErr = 0` |
| Fish v2 — All years `AARG` (warm `events`) | **184 ms** | **40.3 ms** (13.7 ms w/ 32K RGs) | **4.6–13×** | 0.70–1.17 MB | Exact |
| Benthic Swath — All years `STRPURAD` (cold, **real 3-state**) | **4,609 ms** | **50.1 ms** | **92×** | 2.20 MB | 3,417 / 3,417 groups, `countDiff = 0`, `maxAbsErr = 0` |

**Time breakdown of the 84.4 ms cold Fish v2 query:**
- Read `events.parquet` (5 cols, 96.5K rows): **46.5 ms** (and **0.8 ms** when warm)
- Event filter + 11.8 KB bitmap AND + replicate table: **3.8 ms**
- Read `observations.parquet` (pruned to 1 RG): **26.2 ms**
- Typed-array within/across aggregation across 40,795 replicates: **7.9 ms**

---

## 6. Edge Cases & Design Considerations

1. **Detail filters (`v.sex=MALE`, `v.fish_tl>=10`) and size-specific survey history:**
   - When a user filters on a detail column like `v.sex=MALE`, replicates where `SPUL` was surveyed (bitmap bit = 1) but only females or 0 fish were seen resolve to `0`, while replicates where `SPUL` was not surveyed (bitmap bit = 0) resolve to `notSurveyed` (excluded). Verified `maxAbsErr = 0` against DuckDB on `SPUL + sex=MALE`.
   - When size cutoffs are modeled as distinct subject codes (e.g., `STRPURAD` vs `STRPURREC` in Swath), the `(event_id, subject)` bitmap captures them automatically.
   - If a partner table ever zero-populates `(event, subject, size_bin)` explicitly (so one size bin is `0` and another is `NULL` on the same event), the bitmap key simply becomes the compound tuple `(subject, size_bin)` — the same mechanism needed for UPC's `(category, classcode)`.

2. **Multi-value columns with differing `NULL` vs `0` states:**
   - Checked across California: in `Fish Transects_v2`, 2,806 rows have `count > 0` and `row_biomass_kgt = 0` (0 mismatches on `count = 0`); in `Fishing Effort`, 126 rows have `CPUE > 0` and `BPUE IS NULL` (0 mismatches on `CPUE = 0`). Because all rows where *any* value column is `> 0` stay in `observations.parquet`, both are preserved losslessly.
   - If a future table has zero rows where `colA = 0` and `colB IS NULL`, ingest can either retain those rows in `observations.parquet` or emit a separate bitmap per value column only when they differ.

3. **Multi-species queries (`v.classcode=in.(A,B,C)` or unfiltered):**
   - Fetch the `k` bit-vectors from `surveyed.bin` (typically a few KB total) and bitwise-OR them into `eventSurveyed` before rolling up to replicates. Unlike flat parquet, performance does not degrade with the number of zero rows across selected species.

4. **QA/QC "Rows behind this value" modal (`raw` / `explain=1`):**
   - For a single feature, read the matching `event_id`s from `events.parquet` (for that site) and join with `observations.parquet` rows for those `event_id`s. Replicates with `repSurveyed[r] === 1 && repHasVal[r] === 0` are surfaced cleanly as `"surveyed — 0 observed"` from `events.parquet` + `surveyed.bin`, without ever storing or scanning 14.7M placeholder zero rows.

5. **Upload & Ingest Pipeline Benefits:**
   - Ingesting a 2 GB zero-populated CSV currently risks timeouts during file transfer and 15M-row sorting/writing. Normalizing in DuckDB takes ~2–3 s and shrinks R2 output from 94 MB to ~5.5 MB.
   - Note: If partners upload a zero-populated CSV directly, the ingest step can auto-detect functional dependencies (columns with `max(distinct) = 1` per survey event) or use the configured column roles to split `events` vs `observations` automatically.

6. **Scaling Bounds:**
   - Dense bit-vector size grows as `(E × S) / 8` bytes raw. Even at 5× Fish Transects (`500K events × 500 subjects`), raw size is 31 MB total and **62.5 KB per subject** uncompressed (typically 1–10 KB per subject gzipped). Above ~1M events, sparse subjects can use Roaring/delta-varint encoding per subject slice using the exact same `surveyed.bin` header (`encoding: "roaring"`), keeping the reader interface identical.

---

## 7. Recommended Path Forward (Two-Step Strategy)

### Step A — Immediate Tactical Relief (No Schema Change, ~1 Day)
In `packages/pmtiles-server/src/dataTables/engine/execute.ts`:
- When `coverageMode === "rows_only"` and a subject equality filter (`v.classcode = X` or `in.(...)`) is present, **include the subject filter in Pass 1 (`registerReplicates`)** so row-group pruning skips the other 154 species.
- On a species-clustered table like `Fish Transects_v2`, this alone eliminates ~98% of Pass 1 I/O and cuts cold single-species latency from **~7.5 s → ~0.15–0.25 s**.
- *Limitations:* Does not shrink the 94 MB file, does not help multi-species/unfiltered queries, does not help unclustered tables, and keeps string-keyed replicate overhead.

### Step B — Full Schema & Engine Refactor (Normalized `events` + `observations` + `surveyed.bin`)
- Adopt the 3-artifact normalized layout for replicate-mode tables (with automatic zero-row extraction into `surveyed.bin` at ingest).
- Pair with the config simplifications identified from auditing all 31 California tables:
  - Replace the per-column `within`/`across` matrix with a single table-level `within` choice (default `sum`; only 1 of 23 replicate tables uses `mean`) and fixed `mean` across replicates (0 of 31 tables offer multiple ops).
  - Retire the `coverage_file` sidecar path if partner zero-populated uploads + `surveyed.bin` absorb arbitrary per-event survey history cleanly without requiring scientists to author JSON coverage rules by hand.
- Result: **6–28× smaller storage**, **~50–85 ms cold queries across all filter combinations**, **100% lossless handling of arbitrary partner survey history**, and a dramatically simpler query engine built on dense integer `event_id` / `replicate_id` typed arrays.
