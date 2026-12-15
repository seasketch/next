# Data Tables v1 vs v2 — comparison and proposed fixes

Status: **resolved locally (December 14, 2026)**. The original office-machine comparison is preserved below for history; see the [Post-Fix Resolution & Re-Verification](#post-fix-resolution--re-verification) section at the bottom and [independent-oracle-audit.md](independent-oracle-audit.md) for the implemented compiler fixes, California config updates, and 32-table verification results.

Related: [implementation-plan.md](implementation-plan.md), [zero-populated-storage-and-query-analysis.md](zero-populated-storage-and-query-analysis.md).

The home-machine table ids in the implementation plan (Fish Transects `id=65`, and so on) are a different database. This run used the office California project (`projects.id = 6`, restored 2026-12-07). Behavior is what transfers, not those ids. The plan's "12 layers / 32 tables" is 11 layers and 31 active tables here. Fish Transects id 31 is a deleted predecessor of the active v1 row.

## What was compared

Local California, `http://localhost:3000/california/admin/data`, `npm run dev -- --local-data`.

- **V1 folder:** 11 layers, 31 tables, `derived_product_version = 1`. Queried on the flat `data.parquet` `/query` endpoint the way the v1 map does: `groupBy` = join column, `op=mean`, and in replicate mode `replicateBy` (additional identifiers only), per-column `within`, subject filter, effort markers, `coverageMode`, and `excluded_values` as `not.in`.
- **V2 folder:** the same 11 layers copied with `copy_table_of_contents_item_recursive`, then each table compiled with `translateV1ToV2Config` + `save_overlay_data_table_v2_config`. All 31 jobs completed at `derived_product_version = 2`, `derived_product_revision = 1`. Queried on `v2/1/query` with `groupBy`, `column`, table-level `within`, and the subject filter. Exclusions, effort markers, and coverage are compiled in, so they are not query parameters.

Each table was asked three things, using the first `visualization_columns` entry and the most common subject value that is not an effort marker:

1. One subject, all years, grouped by the join column.
2. The same, with `when.step=year` over the table's temporal coverage.
3. Every subject pooled, all years, when the table has a subject column.

A mean counted as a mismatch when the absolute gap was greater than `1e-6` and the relative gap was greater than `1e-9`. Null versus a number is a mismatch. An extra group fails the match even when every shared mean is identical.

The oracle is DuckDB on the v1 `data.parquet` (the same rows as `source.parquet` for these tables, plus `_when_start` / `_when_end`). A replicate is one visit: join column + `_when_start` + `_when_end` + `additional_replicate_identifiers`. Within the visit the value is summed (or averaged, when that is the configured op). A surveyed visit with no row for the requested subject contributes 0 when coverage is `all_surveyed` / `any_missing_subjects`. `rows_only` / `filtered_subjects_only` does not invent that zero.

Admin settings were not the thing that drifted. The V1 and V2 rows carry the same `additional_replicate_identifiers`, `calculation_mode`, subject column, and coverage mode. An empty identifier list is a real setting: the visit is the site plus the survey time, which is what the Sampling units tab says. Copying the layers into the V2 folder did not drop that list. The 11 monitoring layers are draft-only on production, so this note does not include a fresh anonymous read of the live draft. The values compared are the ones already stored in this database.

## Where the numbers match

19 of 31 tables agree on every scenario, to floating-point noise. Cold time is the one-subject (or no-subject) all-years query.

| Layer | Table | Rows | v1 cold | v2 cold |
| --- | --- | ---: | ---: | ---: |
| Kelp Forest | Fish Transects | 15,227,801 | 8.6 s | 57 ms |
| Kelp Forest | Benthic Swath | 4,387,580 | 4.7 s | 43 ms |
| Kelp Forest | Benthic Point Contact | 2,397,226 | 2.3 s | 35 ms |
| Kelp Forest | Fish Transects (old) | 543,957 | 389 ms | 53 ms |
| Rocky intertidal long term | Percent Cover | 330,483 | 189 ms | 20 ms |
| Rocky intertidal biodiversity | Percent Cover | 122,821 | 58 ms | 15 ms |
| Kelp Forest | Invertebrate Size | 82,042 | 68 ms | 19 ms |
| Rocky intertidal biodiversity | Small Mobile Invertebrate Density | 78,775 | 47 ms | 12 ms |
| Human Use | Human Use | 60,253 | 34 ms | 98 ms |
| Sandy beach fish | Fish (Seine) | 41,491 | 34 ms | 17 ms |
| Bull kelp | Observed Species | 25,107 | 26 ms | 13 ms |
| Bull kelp | Algal Habitat | 11,846 | 9 ms | 13 ms |
| Rocky intertidal biodiversity | Sea Stars and Large Mobile Invertebrate Density | 9,012 | 13 ms | 10 ms |
| Mid-depth | Fish Mean Density | 8,820 | 11 ms | 10 ms |
| Bull kelp | Substrate | 8,090 | 37 ms | 16 ms |
| Sandy beach fish | Fish (BRUVs) | 5,323 | 13 ms | 13 ms |
| Estuary | Fish Abundances (Seine) | 4,635 | 16 ms | 10 ms |
| Sandy beach birds | Visitors | 1,804 | 4 ms | 4 ms |
| Estuary | Sediment Chemistry | 1,188 | 13 ms | 11 ms |

Fish Transects is about 150× faster cold for one species. A warm v1 cache already makes that one-species query fast, but every species pooled stays about 8.3 s warm on v1 and 37 ms on v2. Swath and Point Contact are the same shape. Human Use is slower on the first v2 request and the same once warm. Tables under about 50,000 rows are a few tens of milliseconds either way.

These matches include tables whose identifier list is empty (Fish Mean Density, both rocky density tables, long-term Percent Cover). An empty list is the right description of those files: nothing else varies inside a visit, so v2's event grain and v1's replicate grain are the same thing.

## Where they disagree

### v2 splits one visit into many replicates

The admin list is empty, so a replicate should be one site at one survey time. v2's event grain is finer, and with an empty list it sets `replicate_id = event_id`. Zero-filling then inserts a zero for the requested species on every other row from the same visit.

| Table | Subject | Oracle / v1 | v2 | What varied inside the visit |
| --- | --- | --- | --- | --- |
| Sandy beach Kelp, `count` | `luetkeana` at Asil, winter months excluded | **277.8** over 16 days (total 4,445) | **123.5** over 36, 20 of them zeros | `column00`, a row number running 1..1246 |
| Sandy beach Birds, `count` | `WeGu` at Read, same month exclusion | **68.3** over 18 days (total 1,230) | **9.2** over 134, 118 of them zeros | `column00` again |
| Reef Check Urchin Size, `Amount` | Red Urchin at Crystal Cove | **256** over 2 survey days (128 + 384) | **20.5** over 25 size bins (same 512 animals) | `Size_cm`, about 16 bins, on every one of 509 site-times |
| Mid-depth Fish Mean Biomass, `Mean_Biomass` | Vermilion Rockfish at Campus Point | **0.427** over 1 year (one row) | **0.071** over 6, five of them zeros | `Species Name` |
| Hook-and-line Fishing Effort, `CPUE_catch_per_angler_hour` | California Lizardfish at PB21 | **0.00476** over 28 visits | **0.00459** over 29 | one visit has two `Total_Angler_Hours` rows, same trip id, both CPUE 0. The catch total is 0.133 either way |

Kelp's largest gap in the full run is Scot, not Asil: v1 **528.4** over 15 days, v2 **220.2** over 36. Same cause. Birds, urchin size, and biomass disagree at every site, not just the examples. Fishing Effort disagrees at one of 369 sites for one species (`maxAbs` 0.000164). By year it matches. Pooling every species widens it (`maxAbs` about 6) because CPUE is a rate and `within=sum` adds the two hour-rows. Neither sum nor the split is catch divided by total hours. The one-species miss is the extra zero.

The classifier that puts those columns on the event is in `packages/data-tables-handler/src/v2/sourcePipeline.ts`. A column that varies inside the replicate key is kept as survey context unless it is constant per species (within 5%) or it varies within a species and has more than 50 distinct values. `column00` is unique per row but constant inside one species on one day, so it looks like part of the visit. `Size_cm` varies within the species but has fewer than 50 values. The scientific name fails the 5% test often enough to land on the event.

The assignment that then turns each event into a replicate:

```ts
const replicateIdExpr =
  replicateColumns.length === 0
    ? `(ROW_NUMBER() OVER (ORDER BY ${eventOrderSql}) - 1)::INTEGER`
    : `(DENSE_RANK() OVER (ORDER BY ${repOrderSql}) - 1)::INTEGER`;
```

`repOrderSql` is already the admin key: join column, `_when_start`, `_when_end`, and `additional_replicate_identifiers`. That expression is skipped whenever the identifier list is empty. Urchin events and replicates are both 5,324, against 509 distinct site-times. Biomass events and replicates are both 1,813, against 158 site-times.

### Vegetative Cover kept the excluded value `-88`

The plot columns are configured and were copied: `habitat`, `plotreplicate`, `projectid`, `stationno`, `transectreplicate`. Replicate grain is not the bug. At CC-MCS, Salicornia pacifica:

- v1, with `estimatedcover` not in `-88`: **34.1** over 154 plots. The real cover sums to 5,257.
- v2: **4.3** over 219. The compiled observations still contain 49 Salicornia rows whose cover is `-88`. Drop those and the remaining sum is the same 5,257.

`estimatedcover` is a DOUBLE. `CAST(-88.0 AS VARCHAR)` is `'-88.0'`. `translateV1ExclusionRules` stores the excluded value as the string `"-88"`, and `exclusionConditionToSql` only takes the numeric comparison path when every rule value is already a JS number. The string path compares `CAST(column AS VARCHAR) IN ('-88')`, which matches 0 of the 1,533 `-88` rows in the file. Month-name exclusions on the beach tables are strings in a string column, and those did apply.

### Sea Stars: v2 is the one that matches the setting

Sea Stars and Katharina is `coverage_mode = rows_only`, which compiles to `filtered_subjects_only`: a missing species is not a zero. At ESP, ochre stars (`PISOCH`) were recorded on 13 of 14 site-times. The mean of those 13 is **112.5** (total 1,462). v2 reports that. v1 still zero-fills the 14th visit and reports **104.4**. `112.46 × 13 / 14 = 104.43`. By year the numeric means match and the gaps are null versus 0, which is the same choice. Do not "fix" v2 to match v1 here. v1's `rows_only` path still contributes a zero for `within=sum`.

### Simple mode is a different statistic, not this grain bug

v2 drops `calculation_mode = simple` and always aggregates replicates, with across-replicate mean and the compiled within-op. For one species, Reef Check Kelp and Reef Check Invertebrates match on every site and every year (events already equal site-times; nothing extra splits them). Pooling every species:

- Reef Check Kelp at Ship Rock: v1 averages the spreadsheet rows, **121.4**. v2 sums species on each survey and then averages surveys, **960.5**. The gap of 839 is that difference. Giant kelp alone is **11.99** on both.
- Reef Check Invertebrates: one species matches; every species pooled has `maxAbs` about 2,452. Same shape.

Those rows are different species on the same survey, and the densities add, so the v2 figure is a community total. It is a real change from what simple mode published. Fish Length (Seine) is simple in v1 and `within=mean` in v2 (the translator saw `length_mm: mean`). Shared site means for topsmelt are exact. v2 also returns two sites, CC-ADLC and CC-CAR, with a null mean, because those sites were surveyed and that species was not measured. A mean length should stay null there.

Reef Check Fish and Uniform Point Contact are configured to plot `Amount`, which is not in the file. Both engines return 400. The files do contain `MeanDens60m` and `Mean_percent`. Those were not part of the 90-query run. Invertebrates, Fish, and Uniform Point Contact also name a replicate column `Transect` that is not in the Invertebrates file (the file has `Transect_n`, a count). v1 ignores it because the table is simple.

## Proposed fixes

Trust the admin key. A column the admin did not select must not become another survey.

1. **Number replicates from the admin key even when the extra list is empty.** In `sourcePipeline.ts`, always set `replicate_id` with `DENSE_RANK` over join column, `_when_start`, `_when_end`, and `additional_replicate_identifiers`. Keep `replicate_id = event_id` only for the summary-table branch that already exists: no subject column and no replicate columns (`isRowPerEventSummary`). Several events may share one replicate. The query already sums observations across the events of a replicate, and it already marks the replicate surveyed if any of those events is surveyed. That is the Asil, Read, Crystal Cove, Campus Point, and PB21 fix, without asking admins to select `column00` or `Size_cm`.

2. **A column that varies inside the admin key belongs on the observations, or it is dropped when it is a row id.** Survey context should be columns that are constant for the visit (site name, region, and a depth that does not change mid-visit). The heuristic may suggest a varying column in the Sampling units tab. It should not write that column into the event key and then, via fix 1's absence, turn it into a replicate. `column00` and any column whose distinct count is essentially the row count should be dropped. `Size_cm` and a scientific name that describes the subject should be observation columns. The `card > 50` gate is what left the size bins on the event.

3. **Apply numeric exclusions numerically.** In `exclusionConditionToSql`, a numeric column should compare with `TRY_CAST` to double, including when the rule values arrived as strings (`"-88"` matches `-88` and `-88.0`). `translateV1ExclusionRules` can keep storing strings; the SQL compiler knows the column type. Add a test whose column is DOUBLE and whose rule value is the string `"-88"`.

After a recompile of the five tables in the first section, these should hold:

- Asil bull kelp: 277.8 over 16 days.
- Read Western Gull: 68.3 over 18 days.
- Crystal Cove red urchin: 256 over 2 days.
- Campus Point vermilion rockfish: 0.427 over 1 year.
- PB21 lizardfish: 0.00476 over 28 visits.
- CC-MCS Salicornia: 34.1, and no `-88` left in `observations.parquet`.
- ESP ochre stars: stay at 112.5 over 13 surveys.
- Fish Transects, Swath, and Point Contact: stay exact, including every species pooled.

Reef Check all-species totals should stay on the v2 definition (sum within the survey, then mean across surveys) unless we deliberately keep a simple-mode "average the published rows" path. That is a product choice, separate from the replicate-id bug. Both engines rejecting `Amount` is a bad visualization column in the stored config, not a query-engine disagreement.

---

## Post-Fix Resolution & Re-Verification (December 14, 2026)

All three compiler fixes proposed above — plus two additional hardening fixes identified in [independent-oracle-audit.md](independent-oracle-audit.md) — have been implemented in the codebase, and all 23 affected local California V2 tables have been updated and recompiled through `save_overlay_data_table_v2_config` (`rev = 2`, `#5` at `rev = 3`):

### Codebase Fixes Implemented
1. **`replicate_id` always uses `DENSE_RANK()` on the replicate key** (`packages/data-tables-handler/src/v2/sourcePipeline.ts`): Removed the `replicateColumns.length === 0` `ROW_NUMBER()` fallback in the non-summary branch.
2. **Numeric exclusion & sentinel coercion** (`sourcePipeline.ts`): Numeric columns now parse finite numeric strings (e.g. `"-88"`) and compare via `TRY_CAST(col AS DOUBLE)` in both `exclusionConditionToSql` and `sentinelRuleToSql`.
3. **Principled column partitioning + safe `q.<col>` filter routing** (`sourcePipeline.ts`, `packages/pmtiles-server/src/dataTablesV2/executeV2.ts`, `rawV2.ts`): Promotes row-index columns (`column00`, unique-per-row IDs), compound `*notes` columns (`lengthnotes`, `identificationnotes`), case/whitespace-variant subject FDs (`common_name`), and reverse-FD taxonomic synonyms (`Species Name`) to `observations.parquet` while preserving genuine sub-replicate strata (`level`, `method_code`). `normalizeV2QueryFilters` routes `q.<col>` filters on compiler-promoted observation columns to `observations.parquet` instead of returning HTTP 400.
4. **`withinReplicateOp === "mean"` zero-folding guard** (`sourcePipeline.ts`): Preserves explicit `0` rows in `observations.parquet` when `withinReplicateOp === "mean"`.
5. **Compile-time config diagnostics** (`packages/data-tables/lib/diagnostics.ts`, `sourcePipeline.ts`, `previewInsights.ts`): Added `MISSING_CONFIGURED_COLUMNS` and `EXCLUSION_TYPE_MISMATCH` warnings.

### Live 32-Table Verification Results (`http://localhost:8788`)
- **All 32 / 32 active California V2 tables (`88 / 88` scenario checks across `pooled_all`, `top_all`, and `sparse_all`) match the independent DuckDB oracle with `0` mismatches (`< 1e-6`).**
- **`0` `MISSING_CONFIGURED_COLUMNS` warnings and `0` `EXCLUSION_TYPE_MISMATCH` warnings across all 32 `diagnostics.json` artifacts.**
- **Spot-check verification against ground truth & live MARINe API (`marinedb.ucsc.edu`):**
  - **#7 Vegetative Cover** (`Salicornia pacifica @ CC-MCS`): **`34.14%`** (`n = 154`, all `1,533` `-88.0` rows excluded; previously `4.32%`).
  - **#8 & #9 Hook-and-Line** (`Gopher Rockfish @ BH26`): both **`1.1212`** (`n = 4` with `ID_Cell_per_Trip`, fixing the +33% rate-summing bug).
  - **#13 Kelp Forest Fish Transects** (`SPUL @ SCAI_LOVERS_COVE`): **`3.333`** (`n = 24` on `survey_year`; previously doubled to `6.667`; `NO_ORG` hidden via `zero` sentinel; `level` untouched).
  - **#16 Mid-Depth Biomass** (`Vermilion Rockfish @ Campus Point_SMCA_MPA`): **`0.4268`** (`n = 1`; `158` events = `158` reps; previously `0.071`).
  - **#18 Reef Check Fish** (`Black Perch @ Macklyn Cove`): **`0.0625`** (`n = 4`, `142` non-null sites, `0` bogus OR/WA zero sites — Phase 0 baseline now **0 value diffs**).
  - **#22 Reef Check Urchin Size** (`Red Urchin @ Crystal Cove`): **`256.0`** (`n = 2`; `509` events = `509` reps; previously `20.48`).
  - **#26 Rocky Intertidal LTM Percent Cover** (`MYTCAL` with required filter `q.target_assemblage=mytilus`): `HOP = 85.24%`, `BML = 93.60%` — **exact match to MARINe live API**.
  - **#27 Rocky Intertidal LTM Sea Stars** (`PISOCH @ ESP`): **`112.46`** (`n = 13`, `2,104` replicates; exact match to MARINe live API and pooled queries fixed).
  - **#28 Sandy Beach Birds** (`WeGu @ Read`): **`68.33`** (`n = 18`; `648` events = `648` reps; previously `9.18`).
  - **#29 Sandy Beach Kelp** (`luetkeana @ Asil`, synced to production's Dec 11 `excludedValues: {}`): **`456.44`** (`n = 25`; `769` events = `769` reps; previously `219.44`).
  - **#31 Sandy Beach Fish (BRUVs)**: `events` reduced from `5,311 → 1,543` (`1:1` with replicates).
  - **#32 Sandy Beach Fish (Seine)**: switched to `subject_column = "species_code"` with `NOSP` zero sentinel (`637` matched rows) and broken string `month` exclusion removed.

Production rollout notes for all California config updates are recorded in [implementation-plan.md](implementation-plan.md) (Phase 7).

