# Empirical Audit Checklist & Lessons Learned

Distilled from a 32-table, 9-program pre-publication audit (24.6M source rows) so subsequent SeaSketch data-table reviews catch defects thoroughly and accurately.

---

## 1. Eight Systemic Failure Classes to Check Every Time

| Failure Class | What Goes Wrong | How to Detect in DuckDB |
|---|---|---|
| **1. Upstream Data Corruption & Clones** | 10× unit errors (mm vs. cm), exact 2× row clones at specific sites, Excel date drag-fills creating phantom years, extreme biomass outliers, `Presence='present'` with `Count=NULL`. | Check min/p99/max per campus/year; group by all natural keys for `COUNT(*) > 1`; inspect dates outside survey window; check `COUNT(*)` where presence flag is positive and value is `NULL`. |
| **2. Silent Replicate Mixing & Pseudoreplication** | Optional/different gear types (`cast net` + `seine`), extra water-column passes (`CAN` summed onto `BOT+MID`), split subsamples (`L`/`R` vs. `LR`), lab/field duplicates, or dual-campus surveys collapsed into one replicate. | Check distinct values of `method`/`gear`/`level`/`subsample`/`campus`/`sampletype` per configured replicate key; compare `COUNT(*)` vs. `COUNT(DISTINCT natural_replicate_key)`. |
| **3. Broken Zero-Filling (`zero_population_mode`)** | Presence-only CSVs missing zero-catch surveys; `subject_column = null` disabling zero-filling on omitted-zero transects; `any_missing_subjects` fabricating false zeros across era-restricted species checklists or `within=mean` body-size/chemistry tables. | Compare `events.parquet` survey counts against expected protocol survey counts; check first/last survey year per subject; verify whether `0` is biologically valid (abundance/cover) vs. invalid (length/concentration). |
| **4. Event-Level Filters Splitting Replicates** | Exposing columns that vary *within* a single multi-event replicate (`depth`, `observer`, `temp`, `surge`, `size_bin`, `tl_mm`, `live_dead`) silently drops half the replicate events or turns unsurveyed events into false `replicatesZero`. | Check `MAX(col) != MIN(col)` grouped by configured replicate key; test live `/query` with `explain=1` and a filter on that column to see if `replicatesSurveyed` drops or `replicatesZero` spikes. |
| **5. Unweighted / Improper Aggregation** | `within_replicate_op = 'mean'` on grouped size-frequency rows ignores `count` weights; `within = 'sum'` on percentages or pre-summed `TOTAL` rows double-counts; multi-visit site-years skew all-years map means. | Compare row-weighted vs. count-weighted means; check for pre-summed summary codes (`PeopleAll`, `TOTAL`, `taxonomic_unit=0`) alongside atomic rows; check surveys-per-year distribution per site. |
| **6. Spatial Join & Scope Distortions** | Misplaced overlay site coordinates (tens to hundreds of km off); out-of-region sites (e.g., AK/WA/OR/BC in a state portal) compressing proportional symbol scaling 3×; unmatched overlay sites. | Compute site bounding boxes and pairwise distances; compare max value inside target region vs. full dataset; inspect `unmatched_sites` and overlay polygons with zero rows. |
| **7. Global `nodata_values` Collisions & Literal `'NA'`** | Global `nodata_values` (e.g., `-88`) silently nulling a replicate-key column (`stationno = -88`); uncleaned literal `"NA"` strings leaking into public filter dropdowns. | Query **every column** in `source.parquet` for occurrences of configured `nodata_values` and literal `"NA"` strings to see whether they hit key columns or exposed filters. |
| **8. Temporal Aliasing** | Calendar-year bucketing splitting fall–winter biological `survey_year` campaigns into phantom boundary years; `supportedViewResolutions` advertising `month`/`day` on year-only timestamps; 3–5 yr revisit cadence appearing 90% empty on a 1-yr default map. | Compare `YEAR(date)` vs. `survey_year` / `season`; check `supportedViewResolutions` vs. `nativeResolution`; compute median inter-survey interval per site and % of sites surveyed per calendar year. |

---

## 2. False-Positive Compiler Diagnostics (Evaluate Critically)

SeaSketch's compiled `diagnostics.json` emits helpful checks, but watch for two recurring false positives when auditing:
- **Suggesting `any_missing_subjects` on `within=mean` measurement tables:** Absence-means-zero is invalid for body size, length, or sediment/water chemistry concentrations (absence of a measurement is `notSurveyed`, not `0 cm` or `0%`). Flag this warning as a false positive rather than echoing it as a required change.
- **Flagging valid rare/ESA species as empty-survey sentinels:** A rare or ESA-listed species with 100% zero counts across all surveyed replicates is a valid biological subject, not an empty-survey marker. Verify against program metadata before classifying any zero-only code as a sentinel.

---

## 3. Read-Only Access: Localhost vs. Remote / Production

### Localhost
- **GraphQL:** `http://localhost:3857/graphql` (`x-ss-slug: <slug>`, `Authorization: Bearer <token>` from signed-in `http://localhost:3000` tab's `@@auth0spajs@@` `localStorage` entry with `body.access_token`).
- **Data-Tables Query Worker:** `http://localhost:8788` (resolve the table's compiled query URL path from its GraphQL fields / local R2 metadata).
- **Read-only Postgres inspection:** `postgres://postgres:password@localhost:54321/seasketch` (via `node` + `pg`; `psql` may not be in `PATH`).

### Staging / Production URL
- **GraphQL:** Target host's `/graphql` endpoint (`https://api.seasketch.org/graphql` for production) with `x-ss-slug: <slug>`.
  - Public published layers can be inspected without admin auth via `projectBySlug(slug) { tableOfContentsItems { ... } }`.
  - Draft or private layers require the Auth0 bearer token from an open signed-in browser tab on that origin (`@@auth0spajs@@` key whose `body.access_token` is set and unexpired).
- **Source Parquet & Compiled Artifacts:** Download `source.parquet`, `column-stats.json`, and `diagnostics.json` from the table's R2/uploads URL (`uploads.seasketch.org/...` or artifact URLs returned by GraphQL) into `.data-table-reviews/<run-slug>/...` using `curl`.
- **Live Query Endpoint:** Query the target environment's live data-tables worker URL directly (never assume `localhost:8788` when reviewing production).
