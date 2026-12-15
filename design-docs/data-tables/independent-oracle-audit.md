# Data Tables v2 vs v1 — Independent Oracle Audit & Ecological Verification

**Date:** December 14, 2026  
**Branch audited:** `data-tables-refactor` (cross-checked against Phase 0 baselines in `data-tables-v2-smoke-artifacts` and the prior comparison in `design-docs/data-tables/v1-v2-comparison.md`)  
**Scope:** All **32 active draft monitoring tables across 12 California MPA monitoring layers** (`projects.id = 4` in the local database, covering all 32 v1 tables in folder `V1` and all 32 compiled v2 tables in folder `V2`), **verified against live production (`https://www.seasketch.org/california/admin/data` via `https://api.seasket.ch/graphql`) on December 14, 2026**.  
**Method:** Independent DuckDB SQL oracle directly against `source.parquet`, live HTTP queries against both v1 (`/query`) and v2 (`/v2/1/query`) on `pmtiles-server` (`localhost:8788`), live production GraphQL + `columnStatsUrl` + `parquetUrl` parity checks across all 32 tables, raw parquet column/value forensics across all 32 tables, source-code inspection of the v1 engine (`packages/pmtiles-server/src/dataTables/`) and v2 compiler/engine (`packages/data-tables-handler/src/v2/sourcePipeline.ts`, `packages/pmtiles-server/src/dataTablesV2/executeV2.ts`), and verification against upstream **DataOne EML** and **MARINe DOI** protocol documentation.

---

## 0. Production Sync Verification (`seasketch.org/california/admin/data`)

Before finalizing this audit, all **32 active draft tables** in live production (`https://www.seasketch.org/california/admin/data`) were pulled via GraphQL and compared field-by-field (all calculation/filter/temporal/nodata configs) and data-by-data (`rowCount`, full column schemas, and `columnStatsUrl` non-null counts / distinct counts / numeric min & max) against our local database and R2 parquets:

- **Parquet data parity: 31 / 32 tables are 100% identical** in row count, schema, non-null counts, distinct counts, and min/max values.
  - **Only 1 data diff:** `#14 Kelp Forest :: Fish Transects (old)` has **`543,976` rows** in production vs `543,957` locally (**+19 rows**, all at one site `PORTUGUESE_1` with `0` `SPUL` across 8 transects). This is the legacy `(old)` table superseded by `#13 Fish Transects`, which matches production 100% across all `15,227,801` rows.
- **Calculation config parity: 31 / 32 tables are 100% identical** across every query/calculation field (`joinColumn`, `calculationMode`, `visualizationColumns`, `additionalReplicateIdentifiers`, `withinReplicateOperations`, `acrossReplicateOperations`, `subjectColumn`, `observationDetailColumns`, `coverageMode`, `effortMarkerValues`, `excludedValues`, `requiredFilterColumns`, `nodataValues`, `temporal`).
  - **Only 1 calculation config diff:** **`#29 Sandy Beach and Surf Zones Birds :: Kelp`** (prod `id = 2035`, updated **`2026-12-11`**): production has **`excludedValues: {}`** (the `month IN ('Aug','Dec','Feb','Jan')` exclusion was removed on Dec 11), whereas our local database still has `excludedValues: {'month': ['Aug', 'Dec', 'Feb', 'Jan']}`.
  - **Impact on audit:** All v2 compiler findings and all ecological/protocol findings across the 32 tables remain **unchanged** — except on `#29 Sandy Beach :: Kelp`, where production's `excludedValues: {}` yields true visit means of **`456.44`** (`n=25` visits; `52` raw rows) at `Asil` and **`378.45`** (`n=22` visits; `47` raw rows) at `Scot` (still broken ~2.1× by v2 Bug #1!), eliminates the "March `month='NA'` evading exclusion" edge case on `#29`, and creates an inconsistency with sibling tables `#28 Birds` and `#30 Visitors` (which still exclude `Aug/Dec/Feb/Jan` in production).
  - *(Non-calculation diffs: `#7 Estuaries :: Vegetative Cover` removed `'status'` from `hiddenFilterColumns` on Dec 9, and `organism` catalog classifier counts differ slightly on 9 tables despite identical underlying parquet distinct counts.)*

---

## 1. Executive Verdict — Is This System Ready for Public Release?

**No — do not publish as-is.** While the v2 storage model (`events.parquet` + `observations.parquet` + `surveyed.bin`) and query engine (`executeV2.ts`) are architecturally sound and fix a major silent bug in v1 (`rows_only` zero-fabrication), **this audit found severe numeric distortions in both the v2 compiler and the underlying dataset configurations** that would visibly misrepresent California MPA monitoring data to the public, scientists, and stakeholders.

The issues fall into **two distinct buckets**, both of which must be resolved before public launch:

### Bucket A — v2 Compiler / Engine Bugs (5 findings, including 3 missed by `v1-v2-comparison.md`)

1. **Empty `additional_replicate_identifiers` splits single visits into fake zero replicates (`sourcePipeline.ts:985–988` & column partitioning lines `640–856`)** — **CRITICAL.**
   - Confirmed on all 5 tables identified in `v1-v2-comparison.md` (**Sandy Beach Birds** up to 7.4× too low, **Sandy Beach Kelp** 2.4× too low, **Reef Check Urchin Size** 12.5× too low, **Mid-Depth Fish Mean Biomass** 6× too low, **Hook-and-Line Individual Sites**).
   - **Missed by `v1-v2-comparison.md`:** The exact same bug also corrupts **3 additional tables**:
     - **#18 Reef Check Fish** (`Transect` in `additional_replicate_identifiers` does not exist in CSV, so `replicateColumns = []`; `Transect_n` varies on 172 of 1,961 visits → `2,133` replicates instead of `1,961`; diverges from oracle on 15 sites for top species, 54 sites pooled by up to `155`, 39 sites sparse).
     - **#21 Reef Check Uniform Point Contact** (same nonexistent `Transect`, `Transect_n` varies on 2 visits → `1,968` vs `1,966` replicates; diverges by up to `13.7%` by year and `15.8%` pooled).
     - **#27 Rocky Intertidal Long Term — Sea Stars and Katharina** (`addReps = []`; `method_code` and `num_plots_sampled` vary by species within 82 site-dates → `2,186` vs `2,104` replicates; diverges from oracle on **10 sites pooled by up to `445` individuals**).
   - **Latent bloat on non-empty `addReps`:** Even when `addReps` is non-empty, the 5% functional-dependency (FD) heuristic leaks typo-ridden species columns onto `events.parquet` (e.g., **#31 Sandy Beach Fish BRUVs** bloats from `1,543` replicates to `5,311` events due to capitalization typos in `common_name`).

2. **Numeric `excluded_values` silently fail on `DOUBLE` columns (`sourcePipeline.ts:125–142` + `v1Translate.ts:130`)** — **CRITICAL.**
   - Confirmed on **#7 Estuaries Vegetative Cover** (`estimatedcover IN ('-88')` drops **0** of 1,533 sentinel rows because DuckDB evaluates `CAST(-88.0 AS VARCHAR) = '-88.0' != '-88'`, dragging `CC-MCS` *Salicornia pacifica* from `34.14%` down to `4.32%` and producing negative means at other sites).
   - Note: This affects **every** numeric exclusion rule translated from v1 because `translateV1ExclusionRules` stringifies all rule values while `exclusionConditionToSql` only takes the numeric `TRY_CAST` path if every rule value is already a JS `number`.

3. **v1 `calculation_mode = 'simple'` vs v2 replicate engine divergence when `subject_column` is set** — **HIGH.**
   - In v1, `calculation_mode = 'simple'` ignores `within` and `coverageMode` completely (averaging raw rows and never zero-filling). In v2, **any table with `subject_column != NULL` is compiled into `(events, observations)` and runs the full replicate + `within` + `zero_population_mode` engine** even when `calculation_mode = 'simple'`.
   - This affects **4 tables** in the local DB (`#5 Fish Length (Seine)`, `#18 Reef Check Fish`, `#19 Reef Check Invertebrates`, `#21 Reef Check UPC`, plus `#20 Reef Check Kelp` on the office DB). For example, on `#19 Reef Check Invertebrates` at `Ship Rock` (pooled), v1 returns `5.93` (row average across species) while v2 returns `178.93` (sum across species per visit — **30× higher**). On `#18 Reef Check Fish`, v1 returns `142` sites for `Black Perch` while v2 returns `224` sites (+82 bogus zero sites).

4. **v1 bug fixed by v2: `coverageMode = 'rows_only'` was never implemented in v1 for omitted species (`packages/pmtiles-server/src/dataTables/engine/replicates.ts:217–226`)** — **V2 IS RIGHT, V1 IS WRONG.**
   - `v1-v2-comparison.md` caught this only on **#27 LTM Sea Stars** (`PISOCH` at `ESP`: v1 `104.43` vs v2 `112.46`).
   - Our audit found **3 more `rows_only` tables where v1 silently fabricates false zeros** whenever a user queries a species not on every campus/site checklist:
     - **#12 Kelp Forest Benthic Swath** (e.g., `MEGSPP` omitted by UCSC & VRG: v1 fabricates `0.0` at **214 sites** where v2 & oracle rightly return `null`).
     - **#11 Kelp Forest Benthic Point Contact** (sparse species: v1 fabricates `0.0` at **212 sites** where v2 & oracle rightly return `null`).
     - **#26 Rocky Intertidal LTM Percent Cover** (sparse species: v1 fabricates `0.0` at **40 sites** and corrupts **6 site means by up to `23.2%`**).

5. **Latent `within = 'mean'` zero-folding hazard (`sourcePipeline.ts:1066`)** — **LOW TODAY, HIGH FUTURE RISK.**
   - `obsKeepWhere` drops pure-zero rows whenever `subjectColumn !== null`. That is mathematically exact for `within = 'sum'`, and safe on the two current California `within = 'mean'` tables (`#5 Fish Length` and `#15 Invertebrate Size`) only because neither contains any `0` rows (`zero = 0` on both). If any future `within = 'mean'` table (e.g., temperature, percent cover, growth rate) has explicit `0` rows alongside positive rows within a replicate, dropping `0` rows will silently bias the within-replicate mean upward.

---

### Bucket B — Underlying Ecological, Data, and Configuration Bugs (Affecting **BOTH v1 and v2**)

Even after every v2 compiler bug is fixed so that `v2 == oracle(config)`, **our independent audit of the raw parquet files and DataOne EML protocols uncovered 10 major scientific/configuration defects** that cause **both v1 and v2** to publish misleading numbers:

| Severity | Program / Table(s) | Underlying Ecological / Configuration Bug | Public Impact |
|---|---|---|---|
| **CRITICAL** | **#13 Kelp Forest — Fish Transects** (15.2M rows) | Temporal config uses calendar `year` instead of `survey_year`. Per DataOne EML, early-year completion dives (Jan–Apr) belong to the *prior* `survey_year`. All **156/156** multi-date `(site, year, zone, transect)` pairs at `level='BOT'` are **two different annual surveys** merged and **SUMMED** together. (Using `year,month,day` as in `#14` instead splits 1,860 `CAN`/`BOT` passes done on different days of the same `survey_year` into separate zero transects.) | Inflates site fish counts up to **2.0×** (e.g., `SCAI_LOVERS_COVE` `SPUL` mean is `6.67` instead of `3.33`); biases **96 of 393 sites** (48 sites by >0.01). Also missing `NO_ORG` sentinel and `row_biomass_kgt` vis column. |
| **CRITICAL** | **#18–21 Reef Check (Fish, Invertebrates, Kelp, UPC)** | All 4 tables are **regionally zero-populated** pre-summarized site-date tables (e.g., Fish has 61 species total, only 21–37 per survey: `Black Perch` is on 100% of South/Central surveys and only 55% of North/OR/WA surveys; `Yelloweye Rockfish` is on the exact complementary 262 North/OR/WA surveys and 0% of South/Central). Configured as `all_surveyed` (`any_missing_subjects`), v2 **fabricates hundreds of false zeros outside species' monitored regions**. Also has stale columns (`Amount`, `Transect`, `Sex_Age`, `Size`) and `#20 Kelp` has `subject_column = NULL`. | Adds **82 bogus `0.0` sites** for `Black Perch`, cuts `Macklyn Cove` mean by 33% (`0.0625 → 0.0417`), and fabricates **1,699 false zeros** for `Yelloweye Rockfish` across Southern/Central CA. Must switch all 4 to `filtered_subjects_only`. |
| **CRITICAL** | **#15 Kelp Forest — Invertebrate Size** (`size`) | Table is a **size-frequency** table: `count > 1` on **30,236 of 82,041 rows** (36.9%, up to `count = 75`; 177,861 total individuals). Neither v1 nor v2 weights `AVG(size)` by `count`. | Systematically biases mean organism size: **+4.80 cm (+22.5%!)** upward bias on ochre sea star (`PISOCH`: `26.14` vs true `21.34 cm`), `+0.29 cm` on purple urchin (`STRPUR`: `4.16` vs `3.87 cm`), `-0.95 cm` on red abalone (`HALRUF`: `22.90` vs `23.85 cm`). |
| **CRITICAL** | **#7 Estuaries — Vegetative Cover** (`estimatedcover`) | **345 of 3,077 plots (11.2%)** — all `within_elevation` protocol plots — have `estimatedcover = -88` (`not recorded`) and **0** mixed plots, while `daubenmiremidpoint` is **100% populated across all 15,270 rows**. Excluding `estimatedcover = -88` silently drops 11.2% of plots (which have much higher cover, e.g., `60–70%` at `CC-MCS` vs `34%`). Also `within = sum` sums `Live + Dead` (producing >100% cover, e.g. `103%`) AND sums unexplained duplicate `Live` rows within the same plot. | Silent 11.2% protocol-biased plot drop (dropping an entire monitoring method) AND >100% single-species cover values unless `live_dead` is required or `daubenmiremidpoint` is exposed. |
| **HIGH** | **#26 Rocky Intertidal LTM — Percent Cover** (`average_percent_cover`) | `additional_replicate_identifiers = ['target_assemblage']` without `target_assemblage` in `required_filter_columns`. Every species appears in up to **7 different `target_assemblage` plots** per site-date (e.g., `MYTCAL` California mussel averages **`64.54%`** in `mytilus` plots vs `0.61%–6.02%` in barnacle/surfgrass/algae plots). | Unfiltered species queries average target-zone cover with non-target zones, **understating mussel bed cover by ~4×** (`~15%` instead of `64.5%`). |
| **HIGH** | **#8 & #9 Hook-and-Line (CCFRP)** (`CPUE`, `BPUE`) | `ID_Cell_per_Trip` (DataOne's official unique survey key) is NOT in `additional_replicate_identifiers`. Two `(Grid_Cell_ID, Date)` pairs have 2 separate fishing trips (`PC10` `2018-10-09` with typoed 2008 trip `PCM10090810`, and `BH26` `2023-09-12` with both `BHR` and `BHM` trips). `within = sum` **adds two CPUE rates together** (mathematically invalid, inflating `BH26` Gopher Rockfish CPUE by **+33%**: `1.495` vs `1.121`). Also **103 rows at `PB21` have unparseable date `2023-08-32`**, `#8` vs `#9` have inconsistent `coverage_mode` (`all_surveyed` vs `rows_only`), and `BPUE` is `NULL` on 159 positive-catch rows. | Rate-summing corrupts `BH26` by +33%; `PB21` loses a trip under `when.step=year` while keeping it under all-years. |
| **HIGH** | **#32 Sandy Beach — Fish (Seine)** (`count`) | (1) `excluded_values` has `month IN ('Aug','Dec','Feb','Jan')`, but `month` is **`BIGINT` (`5..12`)**, so **0 rows are excluded** (August is actually the peak sampling month with 12,894 rows — copy-pasted from Birds!). (2) `subject_column = 'scientificname_accepted'` is `NULL` on **736 rows**: 630 empty `NOSP` hauls (`count=0`), **7 data-error `NOSP` rows with `count=1`**, and **99 real fish rows** (`YOY`, `SCAR`, `OTSH`, `SCAU`, etc.) invisible to species filters yet included in pooled totals. | Dead/misleading exclusion rule; 99 real fish invisible under species filtering; 7 empty-haul errors inflate pooled totals. Switching `subject_column` to `species_code` (`0` nulls) + `NOSP` sentinel resolves it. |
| **HIGH** | **#2 Bull Kelp — Observed Species** (`Count`) | **Mixed zero-population across decades**: 1999–2001 & 2017–2023 have explicit zeros, 2004–2011 have **0 explicit zeros** (presence-only), and 2017–2023 have 638 `Presence='present', Count=NULL` rows (including `WS1` Sea Star Wasting Syndrome, which was not monitored before 2017). `all_surveyed` fabricates zeros for `WS1` across 1999–2016. Also 13 duplicate `(site, date, SurveyNum, SpeciesID)` pairs including exact duplicates in 2022 (`[14,14]`, `[37,37]`) that `within=sum` doubles. | False 1999–2016 zeros for post-2017 indicators (`WS1`); doubled counts on duplicate 2022 rows. |
| **HIGH** | **#28–30 Sandy Beach — Birds, Kelp, Visitors** | String `month` (target survey month) disagrees with integer `month_num` (calendar month) on hundreds of rows (e.g., `month='Aug', month_num=9` on 67 Bird rows; `month='NA', month_num=3` on 22 Kelp rows). Production removed `#29 Kelp`'s month exclusion on `2026-12-11` (`excludedValues: {}`), while `#28 Birds` and `#30 Visitors` still exclude `Aug/Dec/Feb/Jan`. `Birds` uses `survey_year` with `month_num` (shifting Jan/Feb dates back 1 year if ever un-excluded), has fractional extrapolated bird counts (`5158.73`), and all 3 have invalid `day = 0` (`Blue 2019-9-0`) / `day = 99` (`Isla 2022-1-99`) rows that drop under `when.step=year`. | Inconsistent month exclusions across `#28–30`; `month` vs `month_num` mismatches on `#28`/`#30`; invalid-day rows vanish on time-series charts while appearing on all-years maps. |
| **MEDIUM** | **#16 Mid-Depth ROV — Fish Mean Biomass** & **#11–12 Kelp Forest Benthic** & **#1/#3 Bull Kelp** & **#4–5 Estuaries Fish** & **#22 Reef Check Urchin Size** | `#16` has 12 species-name typos (`Sebastes minatus`, mojibake `‚Ä†`) causing 9 duplicate `(siteID, Year, Common_Name)` pairs summed together, and omits 52 of 206 density site-years; `#11–12` contain `DELETE` as a `classcode` (~4,165 VRG rows each); `#1/#3` Bull Kelp give 2× weight to `'L'`/`'R'` split-half transects vs `'LR'` combined transects (`Algal Habitat` has `PercentCover = 140%`, `Substrate` has 4 rows with extra `column19`); `#4` has 24 uncounted `-88`-only invertebrate taxa zero-filled across all hauls and `stationno = -88`; `#5` puts individual fish index `replicate` (`1..36` + 961 `-88`s) into `additional_replicate_identifiers`; `#22` `required_filter_columns` references nonexistent `Size_bin_cm` (actual column: `Size_cm`). | Multiple localized distortions, stale UI filters, and QA artifacts exposed to public users. |

---

## 2. Independent Verification of `v1-v2-comparison.md`

Every claim and example number in `design-docs/data-tables/v1-v2-comparison.md` was re-executed independently against both live endpoints (`pmtiles-server` v1 and v2) and a standalone DuckDB SQL oracle.

### 2.1 Point-by-Point Number Check

| Dataset & Case Cited in `v1-v2-comparison.md` | `v1-v2-comparison.md` Numbers (v1 → v2) | Our Independent Reproduction (v1 → v2) | Verdict & Notes |
|---|---|---|---|
| **#29 Sandy Beach Kelp**, `count`, `luetkeana` @ `Asil` | `277.8` (16) → `123.5` (36, 20 zero) | Local: `277.8125` (16) → `123.4722` (36, 20 zero)<br>Prod (`excludedValues: {}`, Dec 11): `456.44` (25) → `219.44` (52) | **Confirmed exact on local config; prod updated Dec 11 to remove month exclusion** (still split ~2.1× on `column00` / `cover` / `size`). |
| **#29 Sandy Beach Kelp**, `count`, `luetkeana` @ `Scot` | `528.4` (15) → `220.2` (36, 21 zero) | Local: `528.4000` (15) → `220.1667` (36, 21 zero)<br>Prod (`excludedValues: {}`, Dec 11): `378.45` (22) → `177.15` (47) | **Confirmed exact on local config; prod updated Dec 11 to remove month exclusion** (still split ~2.1×). |
| **#28 Sandy Beach Birds**, `count`, `WeGu` @ `Read` | `68.33` (18) → `9.18` (134) | `68.3333` (18, 2 zero) → `9.1791` (134, 118 zero) | **Confirmed exact.** Split on `column00` / `activity` / `survey_year`. |
| **#22 Reef Check Urchin Size**, `Amount`, `Red Urchin` @ `Crystal Cove` | `256` (2) → `20.48` (25) | `256.0000` (2) → `20.4800` (25, 1 zero) | **Confirmed exact.** Split on `Size_cm` (`card = 24 <= 50`). |
| **#16 Mid-Depth Biomass**, `Mean_Biomass`, `Vermilion Rockfish` @ `Campus Point_SMCA_MPA` | `0.427` (1) → `0.071` (6) | `0.426830` (1) → `0.071138` (6, 5 zero) | **Confirmed exact.** Split on typo-ridden `Species Name`. |
| **#8 Hook-and-Line Individual Sites**, `CPUE`, `California Lizardfish` @ `PB21` | `0.00476` (28) → `0.00459` (29) | `0.004441` (30) → `0.004441` (30) *(see note)* | **Dataset version diff between office DB and local DB.** Local DB has 2007–2024 (`30` trips at `PB21`, no duplicate date on `PB21`). Instead, local DB splits **`PC10`** (`1 → 2` visits) and **`BH26`** (`3 → 4` visits; `Gopher Rockfish`: v1 `1.494984` → v2 `1.121238`, **+33% diff**). And critically: **v2's `n=4` on `BH26` is actually ecologically RIGHT** because `BH26` had 2 distinct CCFRP trips (`BHR09122326` and `BHM09122326`) on `2023-09-12` — see Section 6.5! |
| **#7 Estuaries Vegetative Cover**, `estimatedcover`, `Salicornia pacifica` @ `CC-MCS` | `34.14` (154) → `4.32` (219) | `34.1364` (154) → `4.3151` (219) | **Confirmed exact.** Caused by `CAST(-88.0 AS VARCHAR) = '-88.0' != '-88'`. |
| **#27 LTM Sea Stars**, `total`, `PISOCH` @ `ESP` | `104.43` (14, 1 zero) → `112.46` (13, 0 zero) | `104.4286` (14, 1 zero) → `112.4615` (13, 0 zero, 3 notSurv) | **Confirmed exact for `PISOCH`**, **BUT** `v1-v2-comparison.md` missed that `#27` ALSO suffers from Bug #1 (`2,186` vs `2,104` replicates) on **pooled queries** (10 sites diverge from oracle by up to `445`!). |
| **#20 Reef Check Kelp**, `MeanDens60m` (no species filter) @ `Ship Rock` | `1.63` → `121.44` | Local DB `#20`: `121.4439` → `121.4439` (`subject_column = NULL` locally). Local DB **`#19` Invertebrates** @ `Ship Rock`: `5.9285` → `178.9322` | **Confirmed mechanism, config diff noted.** In our local DB, `#20 Kelp` has `subject_column = NULL` so both v1 and v2 return `121.44`, while `#19 Invertebrates`, `#18 Fish`, and `#21 UPC` exhibit the exact `simple`-mode vs v2-replicate divergence. |
| **#5 Estuaries Fish Length (Seine)**, `length_mm`, `Topsmelt` | 18 sites → 20 sites (`CC-ADLC`, `CC-CAR` `mean: null`) | Exact match (`18` vs `20`; `CC-ADLC` & `CC-CAR` `mean: null`) | **Confirmed exact.** Also true on `#15 Kelp Forest Invertebrate Size` (`216` vs `296` sites, `+80` null-mean sites). |

### 2.2 What `v1-v2-comparison.md` Missed

`v1-v2-comparison.md` only tested each table's **first `visualization_column`** and **single most-common subject value** (and missed the 32nd table, Hook-and-Line MPA & Reference). Testing **top subject, sparse subject, all-subjects pooled, `when.step=year`, all value columns, and `v.<detail>` filters** across all 32 tables uncovered **seven major findings absent from `v1-v2-comparison.md`**:

1. **Three more tables broken by `replicateColumns.length === 0 => replicate_id = event_id`:** `#18 Reef Check Fish`, `#21 Reef Check UPC`, and `#27 Rocky Intertidal LTM Sea Stars` (pooled).
2. **Three more `rows_only` tables where v1 silently fabricates zeros on sparse subjects:** `#11 Kelp Forest Benthic Point Contact` (212 sites), `#12 Kelp Forest Benthic Swath` (214 sites), and `#26 Rocky Intertidal LTM Percent Cover` (40 null-vs-0 sites + 6 numeric diffs up to `23.2%`).
3. **Hook-and-Line (`#8` vs `#9`) reversal:** Once Fix 1 (`replicateColumns = []`) is applied, `#8` will start **summing two CPUE rates together** on `BH26` and `PC10` (just as `#9` already does) unless `ID_Cell_per_Trip` is added to `additional_replicate_identifiers`.
4. **All 4 Reef Check summary tables (`#18–#21`) use regional checklists** — leaving them on `any_missing_subjects` fabricates thousands of false zeros across Oregon/Washington and Central/Southern California (already visible as the lone value failure in the Phase 0 baseline!).
5. **`#13 Kelp Forest Fish Transects` `year` vs `survey_year` bug** — merging two annual surveys on 156 transects across 96 sites (up to 2.0× inflation).
6. **`#15 Kelp Forest Invertebrate Size` unweighted frequency bug** (+22.5% bias on ochre sea star).
7. **Raw data/protocol defects across Estuaries (`#4–7`), Bull Kelp (`#1–3`), Mid-Depth (`#16`), Rocky Intertidal LTM (`#26–27`), and Sandy Beach (`#28–32`)** (summarized in Bucket B above and detailed in Section 6).

---

## 3. Verification Against Phase 0 Baselines (`data-tables-v2-smoke-artifacts`)

All **16 committed baseline cases** in `data-tables-v2-smoke-artifacts:baselines/california-oracle-baselines.json` were re-run against the live local v2 endpoint (`pmtiles-server` `/v2/1/query`):

| Status | Count | Cases | Explanation |
|---|---|---|---|
| **EXACT MATCH** (`0` site diffs, max diff `< 1e-6`) | **13 / 16** | `fish-v2-spul`, `fish-v2-spul-male`, `fish-v2-all-rockfish`, `fish-v2-all-fish`, `fish-v2-spul-2020`, `benthic-swath-strpurad`, `benthic-swath-urchins`, `benthic-upc-bedrk`, `estuaries-fish-abund-topsmelt`, `hook-line-mpa-gopher-cpue`, `hook-line-mpa-gopher-bpue`, `human-use-total`, `bull-kelp-algal-habitat` | Bit-for-bit agreement with the Phase 0 oracle (note: `fish-v2-*` baselines themselves inherit the configured `year`-only bug on `#13`!). |
| **EXACT ON SHARED SITES, EXTRA `mean: null` SITES IN V2** | **2 / 16** | `kelp-inv-size-strpur` (oracle `216` vs v2 `296`, +80 `null`-mean sites); `estuaries-fish-len-topsmelt` (oracle `18` vs v2 `20`, +2 `null`-mean sites: `CC-ADLC`, `CC-CAR`) | Benign contract difference: v2 returns every site that had surveyed events, with `mean: null` when `replicatesSurveyed = 0` (`replicatesNoValue > 0`). All shared non-null means match to `< 1e-9`. |
| **REAL VALUE & SITE FAILURE** | **1 / 16** | `reef-check-fish-black-perch` (oracle `142` sites vs v2 `224` sites: **+82 extra sites with `mean = 0.0`** + **2 value diffs**: `Macklyn Cove` `0.0625 → 0.041667`, `North Monastery` `0.50399 → 0.47747`) | **Confirmed real defect.** Exposed the exact regional-checklist bug on `#18 Reef Check Fish`: Phase 0 oracle matched v1 `simple` mode (only averaging rows where `Black Perch` appeared on the regional checklist), whereas v2 ran `any_missing_subjects` and zero-filled `Black Perch` across 82 Oregon/Washington sites and `Macklyn Cove`'s 2022–2023 OR-checklist surveys! |

---

## 4. Critique & Extension of Compiler / Engine Fixes

Reviewing the three fixes proposed in `v1-v2-comparison.md` against `packages/data-tables-handler/src/v2/sourcePipeline.ts`:

### Fix 1 — `replicateColumns.length === 0` (`sourcePipeline.ts:985–988`)
- **Current buggy code:**
  ```ts
  const replicateIdExpr =
    replicateColumns.length === 0
      ? `ROW_NUMBER() OVER (ORDER BY ${eventOrderCols.join(", ")}) - 1`
      : `DENSE_RANK() OVER (ORDER BY ${replicateKeyCols.join(", ")}) - 1`;
  ```
- **`v1-v2-comparison.md`'s proposal:** Always use `DENSE_RANK() OVER (ORDER BY join_column, _when_start[, ...replicateColumns]) - 1` (and when `subject_column IS NULL`, row-per-event mode still gives one replicate per event).
- **Our audit verdict: NECESSARY — fixes all 8 affected tables (`#8`, `#16`, `#18`, `#21`, `#22`, `#27`, `#28`, `#29`), BUT check 2 critical subtleties:**
  1. **Verify `NULL` handling in `ORDER BY`:** DuckDB `DENSE_RANK() OVER (ORDER BY join_column, _when_start)` treats all `(site, NULL)` rows for the same site as a **single** replicate! If a site has multiple visits with unparseable dates (`_when_start IS NULL`), they collapse into one replicate (which actually matches v1's `site|\0` key, and only affects `PB21` [1 visit], `Blue` [1 visit], and `Isla` [1 visit]).
  2. **Do NOT stop at Fix 1 for `#8 Hook-and-Line`:** Once Fix 1 ships, `#8` (`addReps = []`) will start merging the two trips on `BH26` (`2023-09-12`) and `PC10` (`2018-10-09`) and summing two CPUE rates — **`ID_Cell_per_Trip` must be added to `additional_replicate_identifiers` on BOTH `#8` and `#9` at the same time.**
  3. **Also fix non-existent columns in `additional_replicate_identifiers`:** `#18`, `#19`, `#21` all configure `additional_replicate_identifiers = ['Transect']`, which doesn't exist in the parquet file and is silently ignored. The compiler should emit a **hard warning/error** whenever a configured `additional_replicate_identifiers`, `visualization_columns`, `observation_detail_columns`, or `required_filter_columns` entry is missing from `source.parquet`.

### Fix 2 — Column Partitioning (`sourcePipeline.ts:640–856`)
- **Current buggy behavior:** Any column varying within a replicate lands on `events.parquet` unless it matches `notes` regex, zero-vs-nonzero activity, `subjectFdRow` (`varyFracPerSubject <= 0.05`), or `zeroRows === 0 && variesWithinSubject && card > 50`.
- **What leaked onto `events.parquet` across our 32 tables:**
  - Row indices: `column00` (`#28`, `#29`)
  - Size bins (`card <= 50`): `Size_cm` (`#22`, `card = 24`)
  - Typo-ridden subject synonyms: `Species Name` (`#16`, `varyFrac > 0.05` due to typos), `common_name` (`#31`, capitalization typos bloated `events` from `1,543` to `5,311`)
  - Observation-level attributes: `activity` (`#28`), `cover` / `size` (`#29`), `qualifier` (`#6`), `live_dead` (`#7` — already in `observation_detail_columns` so safe), `method_code` / `num_plots_sampled` (`#27`), `Transect_n` (`#18`, `#21`).
- **Our audit verdict:** `v1-v2-comparison.md`'s recommendation to route **any non-key column that varies within a replicate** to `observations.parquet` (unless explicitly pinned as an event-filter column like `level` on Kelp Forest Fish!) is **the right architectural principle — with one huge caveat:**
  - **Check `level` (`BOT`/`MID`/`CAN`) on `#13/#14 Kelp Forest Fish Transects` and `zone`/`transect`!**
  - In `#13` and `#14`, `level` varies *within* a `(site, _when_start, zone, transect)` replicate (`96,538` events vs `40,795` replicates), AND users **must** be able to filter `q.level=BOT` as an **event-level filter** so that `events.parquet` restricts the replicate universe to bottom passes (remember Phase 0 tests and PISCO protocol filter by `level`, `habitat`, etc.)!
  - Therefore, a column varying within a replicate should stay on `events.parquet` **ONLY if** either (a) it is explicitly in `replicateColumns`, (b) it is explicitly marked by admin as an event-level dimension (e.g., `level` on `#13/#14`, `method_code` on `#27`, `habitat`/`plotreplicate`), OR (c) every distinct value of that column within a replicate covers a **substantial set of subjects** (e.g., a sub-replicate sampling stratum like `level` which has all 155 species per level, rather than a per-row attribute like `column00`, `Size_cm`, `Species Name`, `activity`, `Transect_n`). Putting row-level attributes on `observations.parquet` will also eliminate the 3.4× event bloat on `#31 Fish BRUVs` and keep `events.parquet` compact.

### Fix 3 — Numeric `excluded_values` (`sourcePipeline.ts:125–142`)
- **Current buggy code:** Checks `rule.values.every((v) => typeof v === "number")`, which is **always `false`** after `translateV1ExclusionRules` (`packages/data-tables/lib/v1Translate.ts:130`) stringifies every rule value.
- **Our audit verdict: NECESSARY — and make it schema-aware using DuckDB's column type!**
  - Inspect the actual DuckDB column type of `rule.column` from `DESCRIBE`:
    - If the column is numeric (`INTEGER`, `BIGINT`, `DOUBLE`, `FLOAT`, `DECIMAL`, etc.), parse numeric rule values with `Number(v)` and compare via `CAST("col" AS DOUBLE) IN (...)` (matching both `-88` and `-88.0`).
    - If **every** rule value fails to parse as a number on a numeric column (like **`#32 Sandy Beach Fish (Seine)`**, where `excluded_values = {"month": ["Aug","Dec","Feb","Jan"]}` on a `BIGINT` column!), emit an **explicit compiler warning** (`EXCLUSION_TYPE_MISMATCH`) instead of silently matching 0 rows!
    - Conversely, on string columns, keep string comparison (`CAST("col" AS VARCHAR) IN (...)`).

### Fix 4 (NEW — Not in `v1-v2-comparison.md`) — `within = 'mean'` Zero-Folding Guard (`sourcePipeline.ts:1066`)
- Do **not** fold/drop explicit `0` rows from `observations.parquet` when `within_replicate_op = 'mean'` (or when any value column can be queried with `within=mean`), because dropping explicit `0`s while keeping `> 0` rows in the same replicate inflates `SUM / COUNT`!

### Fix 5 (NEW — Not in `v1-v2-comparison.md`) — `calculation_mode = 'simple'` + `subject_column` Semantics
- Clarify and enforce the contract when `calculation_mode = 'simple'` AND `subject_column` is set (`#5`, `#18`, `#19`, `#21`). Right now, v1 ignores `within` and `coverageMode`, while v2 runs the full replicate engine. Either:
  - Migrate `#18–#21` to `calculation_mode = 'replicates'` with `zero_population_mode = 'filtered_subjects_only'` (and set `subject_column = 'Classcode'` on `#20`), and migrate `#5` to `calculation_mode = 'replicates'` with `within = 'mean'` and `zero_population_mode = 'filtered_subjects_only'` (after removing `replicate` from `addReps`), **or**
  - Disallow `calculation_mode = 'simple'` with `subject_column != NULL` in the v2 config schema so there is no silent mode mismatch.

---

## 5. Master 32-Table Audit Matrix

All 32 active tables were queried across **4–5 scenarios each** (`top_all`, `top_year`, `pooled_all`, `sparse_all`, plus secondary value columns and `v.<detail>` filters) against live v1, live v2, and an independent DuckDB oracle built directly from `source.parquet` using the table's configured settings.

**Column legend:**
- **Engine Parity (v2 vs Config Oracle):** `EXACT` = v2 matches DuckDB oracle of current config across all tested scenarios (`< 1e-6`); `BUG` = v2 compiler/engine bug diverges from config oracle.
- **v1 Parity (v1 vs Config Oracle):** `EXACT` = v1 matches config oracle; `V1 BUG` = v1 diverges from config oracle (`rows_only` zero-fill or `simple`-mode fallback).
- **Ecological / Config Fitness:** `CLEAN` = reflects underlying monitoring protocol accurately; `FIX CONFIG` = config change required for public accuracy; `DATA/PROTOCOL` = source data or engine capability limitation requires attention/caveat.

| # | Program / Layer | Table | Rows | Events / Reps (v2) | Zero Mode (v2) | v2 vs Config Oracle | v1 vs Config Oracle | Ecological / Config Fitness | Key Finding(s) |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Bull Kelp | Algal Habitat | 11,846 | 11,846 / 11,846 | `none` | **EXACT** | **EXACT** | `DATA/PROTOCOL` | `'L'`/`'R'` split-halves get 2× weight vs `'LR'`; `PercentCover=140%` outlier; `HABITAT` not `subject_column` |
| 2 | Bull Kelp | Observed Species | 25,107 | 3,973 / 2,878 | `any_missing` | **EXACT** | **EXACT** | `FIX CONFIG` + `DATA` | Mixed zero-pop across decades (2004–2011 presence-only); `WS1` zero-filled 1999–2016; 638 `present`/`NULL` rows; 2022 exact dupes doubled |
| 3 | Bull Kelp | Substrate | 8,090 | 8,090 / 8,090 | `none` | **EXACT** | **EXACT** | `DATA/PROTOCOL` | `'L'`/`'R'` 2× weight vs `'LR'`; 4 rows have extra `column19`; `Substrate` not `subject_column` |
| 4 | Estuaries | Fish Abundances (Seine) | 4,635 | 1,162 / 1,161 | `any_missing` | **EXACT** | **EXACT** | `FIX CONFIG` | 24 uncounted `-88`-only inv species zero-filled across all hauls; `stationno=-88` (5 rows); `method` has `'1'..'5'`/`None` |
| 5 | Estuaries | Fish Length (Seine) | 16,258 | 7,812 / 7,678 | `filtered_only` | **EXACT** (+2 null sites) | **V1 `simple` diff** | `FIX CONFIG` | `replicate` is individual fish # (`1..36` + 961 `-88`s), NOT net haul; causes `NODATA_MATCHED_KEY_COLUMN` & breaks pooled queries |
| 6 | Estuaries | Sediment Chemistry | 1,188 | 376 / 283 | `filtered_only` | **EXACT** | **EXACT** | `CLEAN` (note `within`) | All 43 `-88`/negative rows excluded; `Nitrogen, Total` & `Organic Carbon` exact; caution pooling 2 analytes under `within=sum` |
| 7 | Estuaries | Vegetative Cover | 15,270 | 9,233 / 3,077 | `any_missing` | **BUG (Fix 3)** | **EXACT** | `FIX CONFIG` + `DATA` | **V2 BUG:** `estimatedcover='-88'` fails on DOUBLE (`CC-MCS` `34.14 → 4.32`). **DATA:** 345/3,077 plots (11.2%) are Daubenmire-only (`-88`); `Live+Dead` >100%; duplicate `Live` rows |
| 8 | Hook-and-Line (Indiv.) | Fishing Effort | 400,464 | 3,888 / 3,888 | `any_missing` | **BUG (Fix 1)** | **EXACT** | `FIX CONFIG` + `DATA` | **V2 BUG** splits `PC10` & `BH26` (accidentally right on `BH26`!). **CONFIG:** add `ID_Cell_per_Trip` so Fix 1 doesn't sum 2 CPUE rates! `PB21` date `2023-08-32` (103r); `BPUE` NULL on 159 catches |
| 9 | Hook-and-Line (MPA/Ref) | Fishing Effort | 400,464 | 3,888 / 3,886 | `filtered_only` | **EXACT** | **EXACT** | `FIX CONFIG` + `DATA` | Sums 2 CPUE rates on `PC10` & `BH26` (add `ID_Cell_per_Trip`); inconsistent `zero_mode` vs `#8`; `PB21` `2023-08-32`; `BPUE` NULL on 159 catches |
| 10 | Human Use | Human Use | 60,253 | 60,253 / 60,253 | `none` | **EXACT** | **EXACT** | `CLEAN` | 60,253 unique surveys across 238 sites, 0 nulls, 0 bad miles, exact parity across v1, v2, oracle, and Phase 0 |
| 11 | Kelp Forest | Benthic Point Contact | 2,397,226 | 32,692 / 19,089 | `filtered_only` | **EXACT** | **V1 BUG (`rows_only`)** | `DATA` (minor) | V1 fabricates `0.0` at 212 sites on sparse species; v2 & oracle match. Contains 4,165 VRG `classcode='DELETE'` rows |
| 12 | Kelp Forest | Benthic Swath | 4,387,580 | 40,873 / 19,457 | `filtered_only` | **EXACT** | **V1 BUG (`rows_only`)** | `DATA` (minor) | V1 fabricates `0.0` at 214 sites on `MEGSPP`; v2 & oracle match. Contains 4,166 VRG `classcode='DELETE'` rows |
| 13 | Kelp Forest | Fish Transects | 15,227,801 | 96,538 / 40,795 | `any_missing` | **EXACT** | **EXACT** | **CRITICAL CONFIG** | Temporal uses `year` instead of `survey_year`: **156/156** multi-date transects merge 2 annual surveys (up to **2.0× inflation** across 96 sites)! Missing `NO_ORG` sentinel & `row_biomass_kgt`; global zero-fill across regions |
| 14 | Kelp Forest | Fish Transects (old) | 543,957 *(prod: 543,976)* | 92,018 / 40,726 | `any_missing` | **EXACT** | **EXACT** | `FIX CONFIG` | Temporal uses `year,month,day`: splits 1,860 multi-day `CAN`/`BOT` passes of same `survey_year` into separate zero-filled transects (dilutes bottom fish). Prod has +19 rows (`PORTUGUESE_1`) |
| 15 | Kelp Forest | Invertebrate Size | 82,042 | 3,685 / 3,630 | `filtered_only` | **EXACT** (+80 null sites) | **EXACT** | **CRITICAL PROTOCOL** | Size-frequency table (`count > 1` on 36.9% of rows, 177,861 indivs): unweighted `AVG(size)` biases `PISOCH` by **+4.80 cm (+22.5%)**, `STRPUR` by `+0.29 cm`, `HALRUF` by `-0.95 cm` |
| 16 | Mid-Depth Rock | Fish Mean Biomass | 1,815 | 1,813 / 1,813 | `any_missing` | **BUG (Fix 1+2)** | **EXACT** | `DATA` + `CONFIG` | **V2 BUG** splits 158 site-years into 1,813 reps (6× too low on `Campus Point`). **DATA:** 12 species typos + mojibake create 9 duplicate `(site,Year,Common_Name)` pairs summed together; omits 52 of 206 density site-years |
| 17 | Mid-Depth Rock | Fish Mean Density | 8,820 | 206 / 206 | `any_missing` | **EXACT** | **EXACT** | `CLEAN` | 99.6% zero-populated (`8,820` vs `206×43=8,858`; only `Phanerodon atripes` missing on 38 site-years); exact v1/v2/oracle parity |
| 18 | Reef Check | Fish | 67,907 | 2,133 / 2,133 | `any_missing` | **BUG (Fix 1+2)** | **V1 `simple` diff** | **CRITICAL CONFIG** | **V2 BUG** (`Transect` missing → `Transect_n` splits 172 visits → `2,133` vs `1,961` reps). **CRITICAL:** Regional checklist (21–37 of 61 spp/visit) → `any_missing` fabricates **82 bogus `Black Perch` zero sites** & 1,699 `Yelloweye` zeros! Stale `Amount`, `Transect`, `Sex_Age` |
| 19 | Reef Check | Invertebrates | 57,493 | 1,968 / 1,968 | `any_missing` | **EXACT** | **V1 `simple` diff** | **CRITICAL CONFIG** | Regional checklist (23–33 of 50 spp/visit) → `any_missing` fabricates false zeros; v1 `simple` vs v2 `sum` diverges 30× pooled (`5.93` vs `178.93` @ `Ship Rock`). Stale `Transect`, `Size` |
| 20 | Reef Check | Kelp | 15,645 | 15,645 / 15,645 | `none` | **EXACT** | **EXACT** | **CRITICAL CONFIG** | Locally `subject_column = NULL` (unlike office DB): averages all kelp species together when unfiltered! Regional checklist (5–13 of 19 spp/visit) → needs `subject_column='Classcode'` + `filtered_subjects_only`; `MeanStipe60m` not exposed |
| 21 | Reef Check | Uniform Point Contact | 39,957 | 1,968 / 1,968 | `any_missing` | **BUG (Fix 1+2)** | **V1 `simple` diff** | **CRITICAL CONFIG** | **V2 BUG** (`Transect` missing → `Transect_n` splits 2 visits → `1,968` vs `1,966` reps, max diff `15.8%`). Regional checklist (17–30 of 33 spp/visit) → switch to `filtered_subjects_only`. Stale `Amount`, `Transect` |
| 22 | Reef Check | Urchin Size | 7,838 | 5,324 / 5,324 | `any_missing` | **BUG (Fix 1+2)** | **EXACT** | `FIX CONFIG` | **V2 BUG** (`Size_cm` splits 783 visits into 5,324 reps; `Crystal Cove` `256 → 20.48`, 12.5× too low). **CONFIG:** `required_filter_columns` references nonexistent `Size_bin_cm` (actual: `Size_cm`); `Size_cm` missing from `observation_detail_columns` |
| 23 | Rocky Intertidal CBS | Percent Cover | 122,821 | 467 / 467 | `any_missing` | **EXACT** | **EXACT** | `CLEAN` | 100% uniform (`467 × 263 = 122,821`), 0 nulls, 0 dupes, exact v1/v2/oracle parity |
| 24 | Rocky Intertidal CBS | Sea Stars & Large Mobile Inv | 9,012 | 751 / 751 | `any_missing` | **EXACT** | **EXACT** | `CLEAN` | 100% uniform (`751 × 12 = 9,012`), 0 nulls, 0 dupes, exact v1/v2/oracle parity |
| 25 | Rocky Intertidal CBS | Small Mobile Inv Density | 78,775 | 575 / 575 | `any_missing` | **EXACT** | **EXACT** | `CLEAN` | 100% uniform (`575 × 137 = 78,775`), 0 nulls, 0 dupes, exact v1/v2/oracle parity |
| 26 | Rocky Intertidal LTM | Percent Cover | 330,483 | 7,934 / 7,929 | `filtered_only` | **EXACT** | **V1 BUG (`rows_only`)** | **HIGH CONFIG** | V1 fabricates `0.0` at 40 sites & corrupts 6 means by up to `23.2%`; v2 matches oracle. **CONFIG:** `target_assemblage` MUST be required filter (`MYTCAL` is `64.5%` in `mytilus` plots vs `~15%` pooled across all 7 assemblages) |
| 27 | Rocky Intertidal LTM | Sea Stars and Katharina | 27,213 | 2,186 / 2,186 | `filtered_only` | **BUG (Fix 1+2)** on pooled | **V1 BUG (`rows_only`)** | `FIX CONFIG` + `DATA` | **V1 BUG** zero-fills `PISOCH` at `ESP` (`104.43` vs `112.46`). **V2 BUG** splits 82 multi-method site-dates (`IP` vs `GSES`), corrupting `pooled_all` on 10 sites by up to `445`. Note MARINe warning: counts not comparable across sites |
| 28 | Sandy Beach | Birds | 7,120 | 4,717 / 4,717 | `any_missing` | **BUG (Fix 1+2)** | **EXACT** | `FIX CONFIG` + `DATA` | **V2 BUG** splits 438 visits into 4,717 reps (`Read` `WeGu`: `68.33 → 9.18`). **DATA:** `month` vs `month_num` disagree on 245+ rows; `survey_year` used for temporal; fractional counts (`5158.73`); 10 `day=0/99` unparseable dates |
| 29 | Sandy Beach | Kelp | 1,246 | 839 / 839 *(prod: 1,246)* | `any_missing` | **BUG (Fix 1+2)** | **EXACT** | `FIX CONFIG` + `DATA` | **V2 BUG** splits visits (`Asil` `456.44 → 219.44`, `Scot` `378.45 → 177.15` under prod's Dec 11 `excludedValues:{}`; local still excludes `Aug/Dec/Feb/Jan`). **DATA:** `month='NA'` on 22 Mar rows; 2 `day=0` unparseable dates |
| 30 | Sandy Beach | Visitors | 1,804 | 267 / 267 | `any_missing` | **EXACT** | **EXACT** | `DATA` (minor) | Exact parity across v1/v2/oracle (`column00` was not present). `month` vs `month_num` disagree on 86 rows; 4 `day=0` unparseable dates |
| 31 | Sandy Beach | Fish (BRUVs) | 5,323 | 5,311 / 1,543 | `any_missing` | **EXACT** | **EXACT** | `CLEAN` (bloat) | Exact numeric parity because `addReps=['bruv']` is non-empty, but `common_name` capitalization typos bloat `events` 3.4× (`5,311` vs `1,543` reps) |
| 32 | Sandy Beach | Fish (Seine) | 41,491 | 2,611 / 2,611 | `any_missing` | **EXACT** | **EXACT** | **HIGH CONFIG** + `DATA` | `month` exclusion uses strings on `BIGINT` column (matches 0 rows; August is peak month!). `scientificname_accepted` is `NULL` on 736 rows (630 `NOSP=0`, **7 data-error `NOSP=1`**, **99 real fish**). Switch subject to `species_code` + `NOSP` sentinel |

---

## 6. Program-by-Program Deep Dive & Independent Oracle Findings

### 6.1 Bull Kelp Ecosystem Monitoring (`#1 Algal Habitat`, `#2 Observed Species`, `#3 Substrate`)
- **Engine parity:** All 3 tables match our config oracle identically in both v1 and v2 (`0` diffs across all scenarios).
- **#1 Algal Habitat (`11,846` rows, `simple`) & #3 Substrate (`8,090` rows, `simple`):**
  - **Split-half transect weighting:** `Subsample` takes `'LR'` (whole combined transect) OR separate `'L'` and `'R'` rows (left and right halves of the same transect). In row-per-event `simple` mode, every split-half transect receives **2× the weight** of an `'LR'` transect in site means.
  - **No `subject_column`:** Neither `HABITAT` (`#1`) nor `Substrate` (`#3`) is configured as `subject_column`. In `#1`, `CANOPY` is absent from `489` of `2,221` `(Survey_Num, Subsample)` records (`avg_habs = 3.73` when absent vs `5.79` when present). When a user filters `HABITAT = 'CANOPY'`, those 489 subsamples with zero kelp canopy are **omitted rather than averaged as `0%`**, substantially inflating mean canopy cover at sparse-kelp sites! Verify with CDFW whether omitted habitat/substrate rows mean `0%` cover.
  - **Raw data anomalies:** `#1 Algal Habitat` contains `PercentCover = 140.0` (`VD03-B7`). `#3 Substrate` contains 4 non-null rows in an unnamed `column19` (`VD03-D7`, `Subsample='L'`: `112.5, 9.0, 22.5, 2.25` — each exactly `1.5 × PercentCover`, an apparent stray spreadsheet column).
- **#2 Observed Species (`25,107` rows, `replicates`, `any_missing_subjects`):**
  - **Mixed zero-population across decades:** 1999–2001 and 2017–2023 include explicit `0` rows (`7,940` folded zeros), whereas **2004–2011 contain zero explicit `0` rows** (presence-only). Meanwhile, 2017–2023 include **638 `Presence = 'present', Count = NULL`** rows — including `WS1` (Sea Star Wasting Syndrome, `23` present/`NULL` rows and `703` absent/`0` rows, never monitored before 2017). Because `zero_population_mode = any_missing_subjects`, both v1 and v2 fabricate `0` counts for `WS1` and other post-2017 taxa across all 1999–2016 transects!
  - **Duplicate rows doubled by `within = sum`:** 13 `(site, date, SurveyNum, SpeciesID)` combinations have multiple rows, including apparent exact duplicates in 2022 (`[14, 14]`, `[37, 37]`, `[2, 2]`) that `within = sum` doubles.

### 6.2 Estuaries & Wetlands — CalEMP (`#4 Fish Abundances`, `#5 Fish Length`, `#6 Sediment Chemistry`, `#7 Vegetative Cover`)
- **Upstream DataOne EML consulted:** `urn:uuid:a68ca24b-a41d-4cd5-8a31-827ae63cccad` (Fish Seines), `urn:uuid:05c51170-96e4-411d-99ce-fc9ecf7a68a1` (Sediment Chemistry), `urn:uuid:bf86dc8d-4747-4795-9c3a-855d97b95554` (Vegetative Cover).
- **#4 Fish Abundances (Seine) (`4,635` rows):**
  - Exact v1/v2/oracle parity (`1,495` excluded rows, `165` nodata cells converted from `-88`).
  - **Protocol findings:** Per DataOne EML, `method` should be `'count'` or `'PA'`, yet the file also contains `'1'..'5'` and `None`. `stationno = -88` ("not recorded", documented for Bolinas Lagoon station 1 in EML) appears on 5 rows at `NC-BOL`. Most importantly, **24 uncounted invertebrate taxa** appear ONLY with `abundance = -88` (converted to `NULL`), yet under `any_missing_subjects` they are zero-filled as `0` across all ~1,160 other hauls where they were never surveyed.
- **#5 Fish Length (Seine) (`16,258` rows, `within = mean`):**
  - Exact parity on shared sites; v2 adds 2 `mean: null` sites (`CC-ADLC`, `CC-CAR`) where all lengths were `-88` (`nodata`).
  - **Config defect:** Per DataOne EML, `length_mm` records the first 10 individuals per taxon, and `replicate` is the **individual fish index (`1..36`, plus 961 `-88` nodata values)** — NOT the seine haul (`netreplicate` is the haul). Putting `replicate` in `additional_replicate_identifiers` triggers `NODATA_MATCHED_KEY_COLUMN` (961 rows!) and makes pooled multi-species queries average Fish #1 of Species A with Fish #1 of Species B. Removing `replicate` from `additional_replicate_identifiers` switches from fish-weighted mean to haul-weighted mean (an intentional ecological choice that should be documented; note that unlike `#15`, each row here is 1 fish).
- **#6 Sediment Chemistry (`1,188` rows, `filtered_subjects_only`):**
  - Exact v1/v2/oracle parity across both retained analytes (`Nitrogen, Total`: 284 rows across 21 sites; `Organic Carbon`: 284 rows across 21 sites). All 43 `-88`/negative rows are cleanly eliminated by the `matrix` and `analytename` exclusions (`620` rows excluded).
  - **Minor caveat:** `within = sum` is safe only when a single analyte is selected; pooling `Nitrogen, Total (%)` + `Organic Carbon (%)` sums two different chemical percentages. Consider making `analytename` a `required_filter_column`.
- **#7 Vegetative Cover (`15,270` rows, `any_missing_subjects`):**
  - **CRITICAL v2 BUG (Fix 3):** `excluded_values` has `estimatedcover: ["-88"]`, which fails on `DOUBLE` column `estimatedcover` (`CAST(-88.0 AS VARCHAR) = '-88.0'`), letting all **1,533** `-88` rows into v2 and collapsing `CC-MCS` *Salicornia pacifica* from `34.14%` to `4.32%`.
  - **CRITICAL PROTOCOL FINDING (both v1 & v2):** Forensics against DataOne EML reveal that **345 of 3,077 plots (11.2%)** — exclusively from `method = 'within_elevation'` (`1,533` of `4,268` rows; `0` of `11,002` `across_elevation` rows) — recorded **only Daubenmire cover classes** (`estimatedcover = -88`, `mixed_plots = 0`), while `daubenmiremidpoint` is **100% populated across all 15,270 rows**! Excluding `estimatedcover = -88` silently discards 11.2% of monitoring plots (whose Daubenmire cover at `CC-MCS` averages `60–70%`, nearly double the `34%` of retained plots!). **Recommendation:** Expose `daubenmiremidpoint` as the primary complete cover metric (or document clearly that `estimatedcover` excludes Daubenmire-only `within_elevation` plots).
  - **Second protocol finding:** `within = sum` sums `live_dead = 'Live'` + `'Dead'` (producing >100% single-species cover, e.g. `103%`). In addition, some plots have **two `Live` rows for the same species** (e.g., `CC-MCS` `2023-10-30`, `across_elevation`, `High marsh`, `transect 2`, `plot 5`, *Jaumea carnosa*: `estimatedcover = 50.0` AND `30.0`, both `daubenmiremidpoint = 37.5`), which `within = sum` sums to `80.0%`. Consider making `live_dead` a required/default filter (`Live`).

### 6.3 Hook-and-Line — CCFRP (`#8 Individual Sites`, `#9 MPA and Reference`)
- **Upstream DataOne EML consulted:** `urn:uuid:e90ef5b2-03db-4824-8302-35503e096201` (`CCFRP_derived_effort_table.csv`).
- **Structure:** `400,464` rows = **100% zero-populated** (`3,888` trips × `103` species, `372,497` folded zeros).
- **CRITICAL INTERACTION WITH FIX 1 (`ID_Cell_per_Trip`):**
  - Per DataOne EML, `ID_Cell_per_Trip` is the unique identifier for each fishing survey. Neither `#8` nor `#9` includes `ID_Cell_per_Trip` in `additional_replicate_identifiers`.
  - Two `(Grid_Cell_ID, Year, Month, Day)` combinations contain **2 distinct fishing trips (206 rows each)**:
    1. `PC10` on `2018-10-09`: `PCM10091810` (`2.425` angler-hrs) and `PCM10090810` (`4.967` angler-hrs — trip ID indicates `2008`, likely a `Year` typo in the source CSV).
    2. `BH26` on `2023-09-12`: `BHR09122326` (`2.99` angler-hrs) and `BHM09122326` (`6.02` angler-hrs — two distinct trips both assigned `Grid_Cell_ID = BH26`).
  - On `#9` (`addReps = ['Grid_Cell_ID']`) and on `#8` in v1 (`addReps = []`), those 2 trips are collapsed into 1 replicate and **`within = sum` adds two CPUE rates together (`CPUE_1 + CPUE_2`)**, inflating `BH26` Gopher Rockfish CPUE by **+33%** (`1.494984` over `n=3` vs true `1.121238` over `n=4`; Blue Rockfish `0.276855` vs `0.207641`).
  - By coincidence, v2's Bug #1 kept `BH26` split on `#8` (`n=4`, `1.121238`). **Applying Fix 1 without adding `ID_Cell_per_Trip` to `additional_replicate_identifiers` will introduce the +33% rate-summing bug into `#8`!** Add `ID_Cell_per_Trip` to BOTH `#8` and `#9`.
- **Additional data/config issues:**
  - **Unparseable date `2023-08-32` (`103` rows at `PB21`, trip `PBR08322321`, `2.006` angler-hrs, 2 fish caught):** `_when_start` is `NULL`, so `PB21` has `30` trips in all-years queries and `29` trips in `when.step = year` queries.
  - **Inconsistent `zero_population_mode`:** `#8` uses `any_missing_subjects` while `#9` uses `filtered_subjects_only` on the exact same `400,464`-row CSV (harmless while 100% zero-populated, but should be standardized).
  - **`BPUE` `NULL`s on positive catches:** `159` rows have `CPUE > 0` (`Count > 0`) yet `BPUE_biomass_per_angler_hour IS NULL` (unmeasured fish or missing length–weight equation). Both v1 and v2 correctly treat `NULL` as `noValue` (`0` is NOT substituted), which is statistically appropriate.

### 6.4 Human Use (`#10 Human Use`)
- **Structure & Parity:** `60,253` rows = `60,253` unique `Survey ID#`s across `238` sites (`0` nulls, `0` zero/negative `Survey Miles`, `6,010` zero-activity surveys, `54,243` positive, max `8,647.5` activities/mile at Big Corona on Memorial Day 2016).
- **Verdict:** **CLEAN.** Exact parity across v1, v2, DuckDB oracle, and Phase 0 baseline (`human-use-total`).

### 6.5 Kelp Forest Ecosystems — PISCO / VRG / CPH (`#11 Benthic Point Contact`, `#12 Benthic Swath`, `#13 Fish Transects`, `#14 Fish Transects (old)`, `#15 Invertebrate Size`)
- **Upstream DataOne EML consulted:** `urn:uuid:d2f5ca21-1075-4927-befc-b3387512146e` (v14).
- **#13 Fish Transects (`15,227,801` rows) & #14 Fish Transects (old) (`543,957` rows) — CRITICAL TEMPORAL CONFIG FINDING:**
  - **Engine parity:** Exact match between v1, v2, DuckDB oracle, and all 5 Phase 0 `fish-v2-*` baselines (including `v.fish_tl` and `v.sex` detail filters).
  - **CRITICAL ECOLOGICAL BUG (`year` vs `survey_year` vs `year,month,day`):**
    - `#13` configures temporal as calendar **`year` only**, so replicate = `(site, year, zone, transect)` (`40,795` replicates).
    - Inspecting `source.parquet` at `level = 'BOT'` proves that **156 out of 156** multi-date `(site, year, zone, transect)` pairs (`diff_survey_year = 156, same_survey_year = 0`!) are **two completely separate annual surveys** — e.g., `SCAI_LOVERS_COVE` `2012-01-13` (`survey_year = 2011`) and `2012-12-12` (`survey_year = 2012`), `POINT_FERMIN` `2008-04-02` (`2007`) and `2008-10-16` (`2008`). DataOne EML explicitly warns: *"In rare cases, surveys are completed early in the year following the designated survey year. In these cases, `survey_year` will differ from `year`."*
    - Merging two annual surveys into one replicate under `within = sum` **doubles fish counts on those transects**, inflating **96 of 393 sites** (48 sites by >0.01; `SCAI_LOVERS_COVE` `SPUL` jumps from **`3.333` to `6.667` — a 2.0× inflation!**).
    - Conversely, `#14 Fish Transects (old)` configures temporal as **`(year, month, day)`** (`42,803` distinct YMD transects across `#13`). Checking `(site, survey_year, zone, transect)` proves that **1,860 out of 1,860** multi-date groups within a single `survey_year` (`split_multi_level = 1,860, split_single_level = 0`!) are `BOT`+`MID` passes swum on one day and `CAN` (canopy) passes swum on another day (confirmed by DataOne EML: *"Canopy transects... are usually completed separately from the bottom and midwater transects"*). Using `(year, month, day)` splits those canopy passes into separate zero-filled transects, diluting bottom-dwelling fish means!
    - **Definitive ecological fix:** Configure `#13` (and `#14`, if retained) to use **`survey_year`** as the temporal column (`40,943` true annual water-column transects).
  - **Other `#13` config gaps:**
    - `NO_ORG` (`96,538` rows, `0` positive) is **not configured as a sentinel** (unlike `#14` and `#12`), so `NO_ORG` appears as a bogus species in the UI.
    - `row_biomass_kgt` (`540,513` positive rows) is present in `source.parquet` but not exposed in `visualization_columns`.
    - All 155 species are zero-filled across all 4 campuses (`UNIFORM_SUBJECT_CHECKLIST`), including warm-water Southern CA species zero-filled into Humboldt/Northern CA (inherent to the published v14 zero-filled CSV).
- **#11 Benthic Point Contact (`2,397,226` rows) & #12 Benthic Swath (`4,387,580` rows):**
  - **Engine parity:** v2 matches our independent oracle **100% identically** across all scenarios and `v.disease` detail filters. **v1 has a major bug** on sparse species (`rows_only` never implemented for omitted rows): v1 fabricates `0.0` at **212 sites** on `#11` and **214 sites** on `#12` (`MEGSPP`, which UCSC & VRG omit while UCSB writes explicit `NULL`s and CPH writes `0`s).
  - **Data QA artifact:** Both `#11` (`4,165` rows) and `#12` (`4,166` rows) contain `classcode = 'DELETE'` (all VRG, all `0` values) — an uncleaned QA code that should be excluded via `excluded_values`.
- **#15 Invertebrate Size (`82,042` rows, `within = mean`, `filtered_subjects_only`):**
  - **Engine parity:** Exact match on all `216` non-null sites (`+80` `mean: null` sites in v2 where `STRPUR` was not observed).
  - **CRITICAL PROTOCOL LIMITATION (both v1 & v2):** This is a **size-frequency** table (`MLPA_kelpforest_sizefreq`) where each row represents `count` individuals (`count > 1` on `30,236` of `82,041` rows = `36.9%`, max `count = 75`, `177,861` total individuals). Averaging `size` across rows without weighting by `count` introduces large, systematic biases:
    - `PISOCH` (ochre sea star, 5,941 indivs): row mean = **`26.14 cm`** vs true individual mean = **`21.34 cm`** (**`+4.80 cm` / +22.5% bias!**)
    - `STRPUR` (purple sea urchin, 57,151 indivs): `4.16 cm` vs **`3.87 cm`** (`+0.29 cm` / +7.5%)
    - `HALRUF` (red abalone, 7,395 indivs): `22.90 cm` vs **`23.85 cm`** (`-0.95 cm` / -4.0%)
    - `MEGUND` (wavy turban snail, 30,998 indivs): `8.34 cm` vs **`8.15 cm`** (`+0.19 cm`)
  - **Recommendation:** Either expand rows by `count` during ingestion (creating `177,861` 1-individual rows — trivial size for v2!), add a weighted-mean column option (`weightColumn: 'count'`), or do not publish mean sizes from this table until count-weighted.

### 6.6 Mid-Depth Rock Ecosystems — ROV (`#16 Fish Mean Biomass`, `#17 Fish Mean Density`)
- **Upstream DataOne EML consulted:** `urn:uuid:7353f779-b722-4064-8074-3e9c651ed38e`.
- **#17 Fish Mean Density (`8,820` rows, `206` site-years):**
  - **CLEAN.** Exact v1/v2/oracle parity across all scenarios. 99.6% explicitly zero-populated (`8,820` vs `206 × 43 = 8,858`; only *Phanerodon atripes* is omitted on 38 site-years).
- **#16 Fish Mean Biomass (`1,815` rows, `158` site-years):**
  - **CRITICAL v2 BUG (Fix 1 + Fix 2):** `Species Name` contains 12 spelling/case/encoding errors (`Sebastes minatus`, `sebastes miniatus`, `Sebaste miniatus`, `Sebastes hopskini`, `Sebastes services`, `Sebastes pauscipinis`, mojibake `Hexagrammos decagrammus‚Ä†`, `Oxylebius rictus‚Ä†`), breaking the 5% FD check, leaking onto `events.parquet`, and splitting `158` site-years into `1,813` replicates (`Campus Point_SMCA_MPA` Vermilion Rockfish drops 6× from `0.427` to `0.071`).
  - **Underlying data/protocol findings (both v1 & v2):**
    - `#16` is **presence-only** (verified against `#17`: e.g., `Gull Island_SMR_MPA` 2007 has 43 density rows [11 positive, 32 zero] vs 12 biomass rows = the 11 positive species with Vermilion Rockfish duplicated!). Thus `any_missing_subjects` is ecologically defensible *within the 158 surveyed site-years* once Fix 1+2 ship — **however, 52 of the 206 site-years in `#17` are completely absent from `#16`** (and 4 site-years appear only in `#16`).
    - Because of the `Species Name` typos, **9 `(siteID, Year, Common_Name)` pairs have 2 rows** (e.g., `Gull Island_SMR_MPA 2007` Vermilion Rockfish has `Sebastes miniatus = 0.00200` and `Sebastes minatus = 0.00709`), which `within = sum` adds together. Confirm with Mid-Depth ROV data authors whether those rows are partitioned sub-estimates (should sum) or duplicate entries (should not).

### 6.7 Reef Check California (`#18 Fish`, `#19 Invertebrates`, `#20 Kelp`, `#21 Uniform Point Contact`, `#22 Urchin Size`)
- **#18 Fish (`67,907` rows), #19 Invertebrates (`57,493` rows), #20 Kelp (`15,645` rows), #21 UPC (`39,957` rows):**
  - All 4 files are **pre-summarized site-date tables** (`MeanDens60m` / `Mean_percent`, with `Transect_n` recording how many transects were averaged). None has raw transects (`0` duplicate `(Site, Date, Classcode)` pairs in any of the 4 files).
  - **CRITICAL v2 BUG (Fix 1 + Fix 2) on `#18` and `#21`:** Both configure `additional_replicate_identifiers = ['Transect']` (a nonexistent column from an earlier raw-transect schema!), causing `replicateColumns = []`. `Transect_n` varies across species within **172** of `1,961` visits in `#18` (`2,133` replicates!) and **2** of `1,966` visits in `#21` (`1,968` replicates!), corrupting `#18` on 15 sites (`top_all`), 28 site-years (`top_year`), 54 sites (`pooled_all`, max diff `155`), and 39 sites (`sparse_all`), and `#21` by up to `15.8%`.
  - **CRITICAL ECOLOGICAL BUG (regional checklists + `any_missing_subjects`):**
    - All 4 tables are **explicitly zero-populated per regional protocol** (`45,920`, `35,407`, `9,575`, and `9,091` explicit `0` rows!), with varying per-visit checklists:
      - `#18 Fish`: `21–37` of `61` total species per visit (`Black Perch`: 795/795 South, 578/578 Central, 326/588 North; `Yelloweye Rockfish`: 0/795 South, 0/578 Central, **262/588 North** — exact `326 + 262 = 588` CA vs OR/WA partition!).
      - `#19 Invertebrates`: `23–33` of `50` total species per visit.
      - `#20 Kelp`: `5–13` of `19` total species per visit.
      - `#21 UPC`: `17–30` of `33` total species per visit.
    - Running `any_missing_subjects` on `#18`, `#19`, `#21` **fabricates thousands of false zeros outside each species' monitored region/protocol** (causing the lone Phase 0 baseline failure: `+82` bogus zero sites for `Black Perch` and a `-33%` drop at `Macklyn Cove`, plus `1,699` bogus Southern/Central CA zeros for `Yelloweye Rockfish`!).
    - **Definitive fix for all 4 tables:** Switch all 4 to `calculation_mode = 'replicates'`, **`zero_population_mode = 'filtered_subjects_only'`**, set `subject_column = 'Classcode'` on `#20 Kelp` (currently `NULL` locally!), clear stale columns (`Amount`, `Transect`, `Sex_Age`, `Size_category`, `Size_max_cm`, `Size_min_cm`, `Size`), and expose `MeanStipe60m` on `#20 Kelp` if desired.
- **#22 Reef Check Urchin Size (`7,838` rows):**
  - **CRITICAL v2 BUG (Fix 1 + Fix 2):** `Size_cm` (`card = 24 <= 50`) leaks onto `events.parquet`, splitting `783` site-dates into `5,324` replicates (`Crystal Cove` Red Urchin drops 12.5× from `256` to `20.48`).
  - **Config bugs:** `required_filter_columns` references nonexistent `Size_bin_cm` (actual column is `Size_cm`), and `Size_cm` is missing from `observation_detail_columns`. Also note `Classcode` splits juvenile/adult size classes (`Purple Urchin` vs `Purple Urchin (<2.5)`, `Red Urchin` vs `Red Urchin (<2.5)`), so users filtering only `Red Urchin` exclude juveniles `< 2.5 cm`.

### 6.8 Rocky Intertidal — Coastal Biodiversity Surveys (MARINe CBS) (`#23 Percent Cover`, `#24 Sea Stars & Large Mobile Inv`, `#25 Small Mobile Inv`)
- **Upstream MARINe EML consulted:** `doi:10.6085/AA/marine_cbs.5.8`.
- **Verdict: CLEAN.** All 3 tables are **100% uniform, explicitly zero-populated** (`467 × 263 = 122,821`; `751 × 12 = 9,012`; `575 × 137 = 78,775`), with `0` nulls, `0` duplicate `(marine_site_name, Min(sample_date), species_lump)` pairs, and **exact v1/v2/oracle parity** across every tested scenario.

### 6.9 Rocky Intertidal — Long Term Monitoring (MARINe LTM) (`#26 Percent Cover`, `#27 Sea Stars and Katharina`)
- **Upstream MARINe EML consulted:** `doi:10.6085/AA/marine_ltm.12.17` (Percent Cover) and `doi:10.6085/AA/marine_ltm.4.16` (Sea Stars & Katharina).
- **#26 Percent Cover (`330,483` rows, `filtered_subjects_only`):**
  - **Engine parity:** v2 matches our independent oracle **100% identically**; **v1 is wrong** on sparse species (`rows_only` zero-fill bug creates 40 bogus `0.0` sites and corrupts 6 site means by up to `23.2%`).
  - **HIGH CONFIG DEFECT (`target_assemblage`):** Per MARINe EML, photoplots are placed deliberately inside a specific `target_assemblage` zone (e.g., `mytilus`, `chthamalus_balanus`, `phyllospadix`, `endocladia`, `silvetia`, `fucus`, `balanus`). Because `additional_replicate_identifiers = ['target_assemblage']` and `target_assemblage` is NOT in `required_filter_columns`, selecting `species_code = 'MYTCAL'` without filtering `target_assemblage` averages California mussel cover in `mytilus` plots (**`64.54%`**) together with its incidental cover in barnacle (`1.99%`), surfgrass (`0.61%`), and algae (`0.99%–6.02%`) plots — **understating mussel bed cover by ~4×**! Add `target_assemblage` to `required_filter_columns`.
- **#27 Sea Stars and Katharina (`27,213` rows, `filtered_subjects_only`):**
  - **Engine parity:**
    - On single-species queries (`PISOCH` @ `ESP`), **v2 (`112.46`) is right and v1 (`104.43`) is wrong** due to v1's missing `rows_only` implementation.
    - **HOWEVER (missed by `v1-v2-comparison.md`):** Because `addReps = []` and `method_code` (`IP` Irregular Plot vs `GSES` General Search Entire Site) and `num_plots_sampled` vary across *different* species on 54+28 = **82** of `2,104` site-dates (`0` same-species overlaps), v2 Bug #1 splits those site-dates into `2,186` replicates, corrupting **`pooled_all` on 10 sites by up to `445` individuals**!
  - **Protocol caveat:** MARINe's own documentation explicitly warns that LTM sea star counts are **not directly comparable between sites** because plot sizes and methods (`IP`, `GSES`, `BT25`, `TS30`) vary by site. Also consider requiring `species_code` (or `method_code`) so users don't pool `IP` counts with `GSES` whole-site searches.

#### 6.9a External Ground-Truth Validation Against MARINe's Live Interactive Tool (`marinedb.ucsc.edu`)
All 5 Rocky Intertidal tables (`#23–#27`) were ground-truthed directly against the live JSON APIs powering MARINe's official interactive map and graphing tool (`https://marinedb.ucsc.edu/interactive/intertidalmap.html` → `https://marinedb.ucsc.edu/ig/public/api/*`):

- **CBS `#23 Percent Cover`, `#24 Sea Stars Swath`, `#25 Small Mobile Inv Quadrat` (`getgraphpcssiteplot`, `getgraphswathsiteplot`, `getgraphquadsiteplot`):**
  - Tested 5 California sites (`Enderts`, `Bodega`, `Hopkins`, `Alegria`, `Point Fermin`) across **2,200+ species × site-year data points (`2000–2025`)**.
  - **Result: 100.0% exact match** (`0` discrepancies `>= 0.011` beyond MARINe's 2–3 decimal display rounding). Example 2024–2025 checks: `Hopkins 2025` *Anthopleura sola* `2.85%` vs `2.8483%` (`#23`), `Enderts 2025` *Pisaster ochraceus* `0.859` vs `0.8593`/m² (`#24`), `Hopkins 2025` *Cyanoplax hartwegii* `1.818` vs `1.8182`/m² (`#25`).
- **LTM `#26 Percent Cover` (`getltphotoplotse`):**
  - **MARINe's own UI requires selecting one `plot type (target species)` (`target_assemblage`) before graphing.**
  - Tested 7 sites (`Alegria`, `Bodega`, `Dana Point`, `Enderts`, `Hopkins`, `Point Fermin`, `Point Sierra Nevada`) on `mytilus` (`MYTCAL`, `237` shared seasons) plus 5 non-`mytilus` site × target pairs (`chthamalus_balanus` `CHTBAL`, `silvetia` `SILCOM`, `endocladia` `ENDMUR`, `180` shared seasons).
  - **Result when filtered by `target_assemblage`: `417 / 417` shared seasons match MARINe to `< 0.01%` (`0` discrepancies)!** Per-year `when.step = year` also matches verbatim (e.g., `Hopkins` `MYTCAL` 2020–2025: MARINe `85.00, 85.80, 80.40, 66.80, 67.60, 55.20` vs SeaSketch v2 `85, 85.8, 80.4, 66.8, 67.6, 55.2`; in two-season years, SeaSketch `year` averages Spring + Fall while MARINe plots each season separately).
  - **Result when `target_assemblage` is left UNFILTERED (current SeaSketch default): 2.4× to 6.7× understatement on every single site and species!**

| Site (`site_code`) | Target Plot (`target_assemblage`) | Species | MARINe Official (Shared Seasons) | SeaSketch v2 (`target_assemblage` Filtered) | SeaSketch v2 (**Unfiltered Default!**) | Distortion |
|---|---|---|---|---|---|---|
| Hopkins (`HOP`) | `mytilus` | `MYTCAL` | `85.24%` | `85.24%` (**exact**) | **`12.76%`** | **6.7× too low** |
| Point Sierra Nevada (`PSN`) | `mytilus` | `MYTCAL` | `81.39%` | `81.39%` (**exact**) | **`13.54%`** | **6.0× too low** |
| Point Fermin (`PTFM`) | `mytilus` | `MYTCAL` | `10.35%` | `10.35%` (**exact**) | **`2.22%`** | **4.7× too low** |
| Alegria (`ALEG`) | `chthamalus_balanus` | `CHTBAL` | `42.25%` | `42.25%` (**exact**) | **`11.14%`** | **3.8× too low** |
| Point Fermin (`PTFM`) | `silvetia` | `SILCOM` | `76.61%` | `76.61%` (**exact**) | **`20.89%`** | **3.7× too low** |
| Bodega (`BML`) | `mytilus` | `MYTCAL` | `93.60%` | `93.60%` (**exact**) | **`28.48%`** | **3.3× too low** |
| Enderts (`END`) | `mytilus` | `MYTCAL` | `82.47%` | `82.47%` (**exact**) | **`25.23%`** | **3.3× too low** |
| Dana Point (`DAPT`) | `mytilus` | `MYTCAL` | `78.24%` | `78.24%` (**exact**) | **`26.11%`** | **3.0× too low** |

  - **Temporal window notes vs live MARINe DB:** Our DataOne `#26` export begins at **Fall 2002 (`season 87`)** (MARINe's live DB includes earlier `1992–SP02` seasons, e.g. 21 earlier seasons at `Alegria` where 1990s mussel cover was much higher: `30.82%` all-years vs `15.71%` since `FA02`), and MARINe's live DB already includes **Summer 2026 (`SU26`)** on a few sites while our export ends in late `2025`.
- **LTM `#27 Sea Stars and Katharina` (`getltcountplot?targetspecies=sea_star`):**
  - Tested 8 sites (`BML`, `ESP` Ecola, `END`, `HOP`, `NOBE`, `PTFM`, `PSN`, `WEBE`) on `PISOCH` (*Pisaster ochraceus*): **`246 / 246` shared seasons match MARINe's live database with `0` discrepancies!**
  - **Direct external proof that v2 fixed a severe v1 bug at Ecola (`ESP`):** On the 13 shared `PISOCH` seasons (`2001–2014`), MARINe's official mean is **`112.46`** and SeaSketch v2 gives **`112.46`** (**exact**), whereas SeaSketch v1 gave **`104.43`** because v1 fabricated a `0` on `2016-07-20` (`KATTUN`-only row in our export) when MARINe's live DB actually recorded **`199` ochre stars** at Ecola in `SU16`!
  - **Coverage nuances:** MARINe's live DB includes `SP26`/`SU26` plus 11 newer `SU12–SU26` `PISOCH` seasons at Oregon's `ESP` absent from our DataOne export; conversely, our DataOne export contains `40` `IP` `PISOCH` seasons (`2002–2025`) at `Alegria` (`ALEG`), which MARINe's interactive `sea_star` dropdown does not expose.

### 6.10 Sandy Beach & Surf Zones (`#28 Birds`, `#29 Kelp`, `#30 Visitors`, `#31 Fish BRUVs`, `#32 Fish Seine`)
- **Upstream DataOne EML consulted:** `urn:uuid:9ea66d7e-ddbe-4acc-a78e-902d6d19fd4b`.
- **#28 Birds (`7,120` rows) & #29 Kelp (`1,246` rows):**
  - **CRITICAL v2 BUG (Fix 1 + Fix 2):** `column00`, `activity`, `cover`, `size`, and `survey_year` leak onto `events.parquet`, splitting `#28` (`438 → 4,717` replicates; `Read` `WeGu` drops 7.4× from `68.33` to `9.18`) and `#29` (under local's old month exclusion: `350 → 839` replicates, `Asil` `277.8 → 123.5`, `Scot` `528.4 → 220.2`; under production's Dec 11 `excludedValues: {}`: `Asil` `456.44` over 25 visits → `219.44` over 52 rows, `Scot` `378.45` over 22 visits → `177.15` over 47 rows).
  - **Data/protocol defects (both v1 & v2):**
    - `month` (target survey month string) disagrees with `month_num` (actual calendar month) on **245+ Bird rows**, **86 Visitor rows**, and **30 Kelp rows** (plus 22 March Kelp rows with `month = 'NA'`). Note also that production removed `#29 Kelp`'s month exclusion on `2026-12-11` (`excludedValues: {}`), whereas sibling tables `#28 Birds` and `#30 Visitors` on the same layer still exclude `month IN ('Aug','Dec','Feb','Jan')` in production — confirm whether `#28`/`#30` should also drop the month exclusion or `#29` should match them.
    - `#28 Birds` configures temporal with `survey_year` + `month_num` (rather than `year` + `month_num`), which shifts Jan/Feb dates back by 1 year if Jan/Feb exclusions are ever removed.
    - `#28 Birds` contains 4 fractional `count` rows (`5158.73`, `5034.91` at `MadR`/`Samo` Sep 2022, likely sub-sampled flock extrapolations).
    - All three (`#28`, `#29`, `#30`) contain unparseable dates (`day = 0` at `Blue 2019-9-0`, `day = 99` at `Isla 2022-1-99`: 10 Bird rows, 2 Kelp rows, 4 Visitor rows) which are included in all-years queries (`_when_start IS NULL`) and silently dropped under `when.step = year`.
- **#30 Visitors (`1,804` rows):** Exact v1/v2/oracle parity (`267` replicates). Same `month`/`month_num` mismatch (86 rows) and `day = 0` (4 rows) caveats as above.
- **#31 Fish (BRUVs) (`5,323` rows):** Exact numeric parity (`1,543` replicates) because `addReps = ['bruv']` is non-empty, but capitalization typos in `common_name` (`california corbina` vs `California corbina`) cause `events.parquet` to bloat 3.4× (`5,311` events). Fix 2 will eliminate this bloat.
- **#32 Fish (Seine) (`41,491` rows):**
  - Exact parity between v1, v2, and config oracle (`2,611` hauls), **BUT two serious config/data defects affect both v1 and v2:**
    1. **Broken exclusion rule:** `excluded_values` specifies `month IN ('Aug','Dec','Feb','Jan')`, but `month` in `Fish_Seine_.csv` is **`BIGINT` (`5..12`)**, so **0 rows are excluded**. Worse, `month = 8` (August) has **`12,894` rows (31% of the entire dataset — the #1 peak sampling month!)**, confirming this rule was mistakenly copy-pasted from Birds and should be **removed**, NOT "fixed" to exclude integer `8`!
    2. **736 `NULL` `scientificname_accepted` rows:** Because `subject_column = 'scientificname_accepted'`, **630** empty-haul `NOSP` rows (`count=0`), **7 data-entry-error `NOSP` rows with `count = 1`** (`Drak`, `LeoC`, `Span`×2, `Stran`×2, `Twin`), and **99 real fish rows** (`YOY` 44, `SCAR` gopher rockfish 21, `OTSH` chinook salmon 10, `SCAU` copper rockfish 5, `EMBI` 5, etc.) all have `scientificname_accepted IS NULL`. Consequently, those 99 real fish are invisible under any species filter while both the 99 real fish and the 7 bogus `NOSP=1` rows inflate pooled totals. **Fix:** Switch `subject_column` to `species_code` (`0` nulls, `99` codes) and configure `NOSP` as a `zero` sentinel (after confirming the 7 `NOSP=1` rows are empty hauls).

---

## 7. Prioritized Pre-Launch Remediation Checklist

### Step 1 — v2 Compiler & Engine Fixes (Required Before Any Recompile)
1. **Fix `replicateIdExpr`** (`sourcePipeline.ts:985–988`): Always compute `DENSE_RANK() OVER (ORDER BY join_column, _when_start[, ...replicateColumns]) - 1` whenever `subject_column !== null` (never fall back to `ROW_NUMBER()` when `replicateColumns.length === 0`).
2. **Tighten column partitioning** (`sourcePipeline.ts:640–856`): Move non-key attributes that vary within a replicate (`column00`, `Size_cm`, `Species Name`, `common_name`, `activity`, `cover`, `size`, `Transect_n`, etc.) to `observations.parquet` unless they are explicitly configured event-level strata (like `level` on Kelp Forest Fish).
3. **Fix numeric `excluded_values`** (`sourcePipeline.ts:125–142`): Check actual DuckDB column types from `DESCRIBE`; cast numeric columns/values to `DOUBLE` for comparison, and emit an explicit warning when string exclusion values cannot parse on a numeric column.
4. **Guard zero-folding on `within = 'mean'`** (`sourcePipeline.ts:1066`): Keep explicit `0` rows in `observations.parquet` when `within_replicate_op = 'mean'`.
5. **Validate configured column references at compile time:** Fail or prominently warn when `visualization_columns`, `additional_replicate_identifiers`, `observation_detail_columns`, or `required_filter_columns` reference columns absent from `source.parquet`.

### Step 2 — Mandatory California Dataset Config & Data Fixes (Before Public Release)
1. **`#13` Kelp Forest Fish Transects (and `#14`):** Change temporal column to **`survey_year`**; add `NO_ORG` as a `zero` sentinel; consider exposing `row_biomass_kgt`.
2. **`#18–21` Reef Check (Fish, Invertebrates, Kelp, UPC):** Switch all 4 to `calculation_mode = 'replicates'` and **`zero_population_mode = 'filtered_subjects_only'`**, set `subject_column = 'Classcode'` on `#20 Kelp`, and remove stale column references (`Amount`, `Transect`, `Sex_Age`, `Size`, etc.).
3. **`#22` Reef Check Urchin Size:** Fix `required_filter_columns` (`Size_bin_cm` → `Size_cm`) and add `Size_cm` to `observation_detail_columns`.
4. **`#15` Kelp Forest Invertebrate Size:** Implement count-weighted mean size (expand rows by `count` on ingest or add `weightColumn: 'count'` support) before publishing mean sizes.
5. **`#8` & `#9` Hook-and-Line (CCFRP):** Add **`ID_Cell_per_Trip`** to `additional_replicate_identifiers` on BOTH tables; standardize `zero_population_mode`; verify/flag `PB21` `2023-08-32` and `PC10` `PCM10090810` (`2008` vs `2018`).
6. **`#7` Estuaries Vegetative Cover:** After Fix 3 lands, decide with CalEMP leads whether to switch primary cover column to `daubenmiremidpoint` (100% plot coverage) or explicitly label `estimatedcover` as excluding Daubenmire-only `within_elevation` plots; require/default `live_dead = 'Live'`.
7. **`#26` Rocky Intertidal LTM Percent Cover:** Add **`target_assemblage`** to `required_filter_columns`.
8. **`#32` Sandy Beach Fish (Seine):** Remove the copy-pasted `month IN ('Aug','Dec','Feb','Jan')` exclusion rule; switch `subject_column` to **`species_code`** and configure `NOSP` as a `zero` sentinel (addressing the 7 `NOSP=1` rows).
9. **`#5` Estuaries Fish Length (Seine):** Remove individual fish index `replicate` from `additional_replicate_identifiers` (or document fish-level vs haul-level weighting explicitly).
10. **Secondary cleanup:** Exclude `classcode = 'DELETE'` on `#11–12` Kelp Forest Benthic; review `#2` Bull Kelp post-2017 indicators (`WS1`) and 2022 duplicate rows; review `#1` & `#3` Bull Kelp `'L'`/`'R'` weighting and `PercentCover=140%`/`column19`; review `#16` Mid-Depth Biomass species typos & duplicate pairs; reconcile month exclusions across `#28 Birds`, `#29 Kelp` (prod removed exclusion on Dec 11), and `#30 Visitors` and fix `survey_year` → `year` on `#28` Birds; sync local `#29` (`excludedValues: {}`) and `#14` (`+19` rows at `PORTUGUESE_1`) with prod if keeping `#14`; surface MARINe's site-comparability warning on `#27` LTM Sea Stars.

### Step 3 — Recompile & Re-Run Oracle Verification
After Steps 1 and 2, recompile all 32 v2 tables and re-run the automated 32-table multi-scenario oracle suite (plus updated Phase 0 baselines, especially `fish-v2-*` on `survey_year` and `reef-check-fish-black-perch` on `filtered_subjects_only`) verifying **0 value diffs and 0 unexpected null diffs** across all 32 tables.
