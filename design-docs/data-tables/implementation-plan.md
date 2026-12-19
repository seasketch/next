# Data Tables v2 — Implementation Plan

Related design doc: [zero-populated-storage-and-query-analysis.md](zero-populated-storage-and-query-analysis.md)  
Related issue: [seasketch/next#1145](https://github.com/seasketch/next/issues/1145)

## Current Status & Handoff

- **Active branch:** `data-tables-refactor` (do **not** merge to `master` or run `npm run db:commit` until the user explicitly asks; keep all SQL in `packages/api/migrations/current.sql`).
- **Smoke-artifacts branch:** `origin/data-tables-v2-smoke-artifacts` holds the Phase 0 DuckDB primary-source oracle, baseline California snapshots, and taxon source manifest.
- **Completed phases:**
  - **Phase 0** — Baseline oracle & artifacts pushed to `origin/data-tables-v2-smoke-artifacts`.
  - **Phase 1** — `@seasketch/data-tables` (`packages/data-tables`) built with `tsc -b`, unit-tested (28/28), wired into root `tsconfig.json` and Dockerfiles.
  - **Phase 2** — Additive DB schema (`overlay_data_table_within_replicate_op`, `overlay_data_table_zero_population_mode`, `derived_product_version`/`revision`/`remote`, `pending_v2_config`, `taxon_source_remote`, `diagnostics_remote`), v1 write-guards, and v2 GraphQL API surface (`previewOverlayDataTableCoverage`, `saveOverlayDataTableV2Config`, `migrateOverlayDataTableToV2`, `createOverlayDataTableTaxonUpload`, `originalCsvUrl`). Note: `complete_overlay_data_table_v2_compile` (`@omit`) was extended in Phase 3 with optional 6th arg `p_temporal jsonb DEFAULT NULL::jsonb` to update `temporal` on compile.
  - **Phase 3** — DuckDB compiler & authoring coverage service in `packages/data-tables-handler/src/v2/` (`sourcePipeline.ts`, `authoringCoverage.ts`, `compileV2.ts`, `overlayFeatureIndex.ts`, `taxonSource.ts`, `cache.ts`) + handler/R2 wiring. Unit-tested (108/108) and smoke-tested against the local California replica:
    - **Fish Transects** (`id=65`, 15.2M rows, 94 MB source): 96,538 events / 40,795 replicates / 543,319 obs; `universalSubjectCount = 155` (`ALL_ONES`, 2.3 KB `surveyed.bin`), `neverObservedSubjectCount = 4` (`NO_ORG`, `HSTE`, `AHEX`, `PANINT`), `UNIFORM_SUBJECT_CHECKLIST` + `SUBJECTS_NEVER_OBSERVED`, `SUMB` statewide `surveyedSpan` vs Southern CA `observedSpan`, `NO_ORG` top sentinel candidate with notes; compiled v2 total **4.68 MB** (`events` 1.01 MB, `obs` 3.63 MB); warm `authoringCoverage` **~2.9s**.
    - **Benthic Swath** (`id=63`, 4.38M rows): 40,873 events / 19,457 replicates / 373,709 obs / 722,985 null pairs; `universalSubjectCount = 25/188` (no `UNIFORM_SUBJECT_CHECKLIST`); `siteMatrix` `surveyedSubjectCount` 49–123; compiled v2 total **3.30 MB**.
    - **Human Use** (`id=50`, summary, no `subjectColumn`): 60,253 events = replicates = obs, no `surveyed.bin`, **5.17 MB**.
    - **Fish (Seine)** (`id=48`): subject-attribute columns (`species_code`, `common_name`, `family`, etc.) auto-promote to `observations.parquet` → 2,611 events = 2,611 hauls.
    - *Deferred live-R2/DB end-to-end checks (can be exercised alongside Phase 6):* Draft vs Published `v2/{rev}` pruning when a Published copy still references `v2/1/` and automatic taxon re-enrichment on a second `compileV2` run.
  - **Phase 4** — Greenfield minimal v2 query engine in `packages/pmtiles-server/src/dataTablesV2/` (`params.ts`, `parquetReader.ts`, `surveyedReader.ts`, `executeV2.ts`, `rawV2.ts`, `handlerV2.ts`) + Worker gateway/backend/`/orgQuery` routing (`src/index.ts`, `src/dataTablesBackend.ts`, `src/dataTables/orgQueryParams.ts`). Zero code shared with v1 execution/planning; all 35 test suites (344/344 tests, including 17 new `test/dataTablesV2/` tests covering raw/agg consistency, `within=sum|mean`, explicit NULLs, negative values, `when.*`/`when.step`, summary tables, immutable caching, `/orgQuery` v2 rev paths, and `original.csv?download=` ACL enforcement) pass. Primary-source parity & latency verified against compiled local California replica (`source.parquet` DuckDB oracle):
    - **Fish Transects** (`id=65`, 15.2M rows): `SPUL` **93.2ms cold / 36.8ms warm** (0B surveyed I/O, 393/393 sites exact `maxDelta=0`, `raw=1&explain=1` exact), `SPUL+MALE` **63.7ms cold / 29.9ms warm**, 31-taxa IN **97.6ms cold / 38.0ms warm**, All fish **132.2ms cold / 41.8ms warm** — all 393/393 sites exact (`maxDelta=0`).
    - **Benthic Swath** (`id=63`, 4.4M rows, `effort_marker=NO_ORG`): `STRPURAD` **29.5ms cold / 7.7ms warm** and `MEGSPP` **17.6ms cold / 4.8ms warm** — exact across all 4 campuses (`maxDelta=0`, omitted & explicit NULL both `notSurveyed`).
    - **Invertebrate Size** (`id=52`, `within=mean`): `STRPURAD` `size` **3.6ms cold / 1.8ms warm** — 296/296 sites exact (`maxDelta=0`, zero-observed → `noValue`).
    - **Human Use** (`id=50`, summary table, no `surveyed.bin`): `TOTAL Activities per survey mile` **34.9ms cold / 13.4ms warm** — 238/238 sites exact (`maxDelta=2.27e-13`).
  - **Phase 5** — Client end-user v2 routing, readiness gate, and UI simplification (`packages/client`):
    - Updated `OverlayDataTables.graphql` + regenerated `src/generated/graphql.ts` & `src/generated/queries.ts` to select `derivedProductVersion`, `derivedProductRevision`, `withinReplicateOp`, `queryV2Url`, `orgQueryUrl`, `diagnosticsUrl`, `originalCsvUrl`, `derivedProductRemote`, `zeroPopulationMode`, `sentinelRules`, `exclusionRules`.
    - Added versioned routing & readiness gate in `dataTableQueryApi.ts` (`isDataTableReadyForEndUsers`, `filterReadyEndUserDataTables`, `isDataTableV2`, `activeDataTableQueryUrl`, `buildDataTableV2QuerySearchParams`, `deriveDataTableV2CalculationRowsQuery`, `parseDataTableV2CalculationRowsBody`, `parseDataTableV2CalculationAuditBody`).
    - Wired `DataTableQueryManager.ts`, `MapContextManager.ts`, `orgQueryApi.ts`, `overlayTaxonSearch.ts`, `useDataTableColumnStats.ts`, `ActivatedDataTableButton.tsx`, `ActivatedDataTablePanel.tsx`, `DataTablesPopupFooter.tsx`, `MapUIContext.tsx`, `DataTableLegendPanel.tsx`, `DataTableVisualizationControls.tsx` (hides across-replicate op switcher for v2, always `mean` across replicates), and `DataTableCalculationRowsModal.tsx` (renders `raw=1&explain=1` rows including synthetic `"surveyed — 0 observed"` rows with badge & audit summary).
    - Verified 7/7 client `dataLayers` test suites (87/87 tests, including new `dataTableV2Routing.test.ts` and v2 routing/UI tests), zero lint errors in modified files, and zero TypeScript errors in production source + new tests.
  - **Phase 6** — Unified Admin Configuration Modal, Preview Tab & Feature-Flagged Upload Gating (`packages/client`, `packages/api`, `packages/data-tables`):
    - Added `translateV1ToV2Config` + unit tests (`packages/data-tables/lib/v1Translate.ts`, 31/31 `@seasketch/data-tables` tests pass).
    - Exposed `featureFlags.dataTablesV2Admin` in `packages/api/src/plugins/featureFlagsPlugin.ts`, regenerated `generated-schema.gql`/`generated-schema-clean.gql`, added toggle in `Admin/Settings.tsx`, and added v2 admin operations (`PreviewOverlayDataTableCoverage`, `SaveOverlayDataTableV2Config`, `UploadOverlayDataTableTaxonSource`, `ClearOverlayDataTableTaxonSource`) + `processingOptions` on `JobDetails.overlayDataTableUpload` in client GraphQL codegen.
    - Built `DataTableConfigModal/` with monitoring-science plain-language UI (zero internal jargon): Preview tab (`DataTableDropFunnel`, synchronized `SiteTimeMatrixAndTimeline` canvas heatmap with Checklist Size / Dimension coloring / Time resolution selector, `SubjectChecklistsPanel` with Never Observed & Geographic Range Bars + one-click fix actions, `SecondaryDiagnosticsDrawer` with spot-checks & varying-column quick-fixes), 6 unified configuration sections (`BasicsDisplaySection`, `TimeSection`, `DataCleaningSection`, `SamplingUnitsSection`, `SpeciesZerosSentinelsSection`, `TaxonomySection`), staged atomic Save with inline progress + dismissible background compile + Retry Save + failed-draft recovery banner, and `dataTablesV2Admin`-gated `RelatedDataTables` & `DataTableUploadModal` (`initialDerivedProductVersion = "0"`).
    - Local California replica cloned into side-by-side **`V1`** (12 original layers / 32 untouched v1 tables) and **`V2`** (12 cloned layers / 32 compiled v2 tables at `derived_product_version = 2, rev = 1` in local Miniflare R2) folders with `dataTablesV2Admin = true` enabled locally for human review.
    - Verified ESLint clean, TypeScript clean across all Phase 6 files, and passing Jest tests (`draftState.test.ts`, `RelatedDataTables.test.tsx`, and `dataLayers` v2 suites).
    - **Compiler audit & v1→v2 parity fixes (`f3fd1502c`):** Reviewed [v1-v2-comparison.md](v1-v2-comparison.md) and completed an independent primary-source DuckDB oracle audit across all 32 local California tables ([independent-oracle-audit.md](independent-oracle-audit.md)). Fixed `DENSE_RANK` replicate numbering, numeric exclusion/sentinel `TRY_CAST(... AS DOUBLE)` + `EXCLUSION_TYPE_MISMATCH`, row-index / notes / subject-FD / reverse-FD column promotion to `observations.parquet` (+ safe `q.<col>` routing in `executeV2`/`rawV2`), `within=mean` zero-folding guard, and `MISSING_CONFIGURED_COLUMNS` diagnostics. Production California config adjustments from the audit are documented in the Phase 7 table below.
    - **UI review rework & second iteration (`fb1160d40`, `38b505807`, and current working tree — supersedes the component names and scientist-facing labels in the Phase 6 section below):**
      - **Tab order & labels** (`TAB_ORDER` in `DataTableConfigModal.tsx`, opens on Basics): **Basics** (`BasicsSection`) → **Data cleaning** (`DataCleaningSection`, `ExclusionConditionRow`) → **Date and Time** (`SurveyDatesSection`, `DateEffortHistogram`) → **Subjects and Taxa** (`SpeciesSection`, `NonSpeciesCodes`, `TaxonomyLookup`, `OrganismPreviewList`) → **Calculation Settings** (`SamplingUnitsSection`, `SamplingUnitChecks`, `SamplingUnitExamples`) → **Visualization options** (`VisualizationOptionsSection`, `ProportionalSymbolMapsSection`, `AvailableFiltersSection`, `ColumnHintTooltip`) → **Review** (`DataTableReviewTab`, `ReviewIssues`, `ReviewSummary`, `SiteTimeMatrixAndTimeline`, `SpeciesChecklistPanel`, `GeographicRangeBar`).
      - **Modal footer & layout:** `Modal.tsx` now supports `footerContent`; rebuild/classification progress bar, inline `Saved`, error alert, and `Cancel` button live in the modal footer while the tab body disables via `<fieldset disabled={isRebuilding}>`. Removed `max-w-3xl` paragraph caps across config/preview sections so prose uses available modal width. `AvailableFiltersSection` (under **Proportional Symbol Maps**) drops the old "What filtering does" column, renames "Always applied" → **"Required"**, and shows full distinct-value previews via `ColumnHintTooltip`.
      - **Shipped copy & semantics (use these; the table further down is the original draft and is stale):** "When a species has no row for a {unit}" → **It was not looked for** (`filtered_subjects_only`) / **It was looked for and not seen** (`any_missing_subjects`); **Codes that are not species** → **Nothing was seen** (`zero`) / **Survey not completed** (`null`); **Missing-value codes**; **Rows to leave out**; filters **Offer as a filter** / **Required**; **Add the rows together** / **Average the rows**. Removed `includeLowConfidenceMatches` (legacy field tolerated/ignored; Wikidata lookups now require a WoRMS match or scientific name, so `confidence` is `"high" | "unresolved"`). `SentinelRule` matching is always exact (`caseInsensitive` legacy/ignored).
      - **Authoring preview & DuckDB pipeline performance:** On 15.2M-row **Fish Transects** (`77 MB` Parquet), modal open dropped from **13–33 s** (duplicate concurrent query on mount) / **5.55 s** (single run) to **~15 ms** on initial open (loading compiled `table.diagnosticsUrl` `v2/{rev}/diagnostics.json` directly when the draft matches the compiled v2 revision with default preview options; Apollo `previewOverlayDataTableCoverage` set to `cache-first`), **~1.27 s** for warm Stage-5 live edits, **~2.75 s** for cold live edits, and **< 5 ms** for cached hits. Key `packages/data-tables-handler` optimizations: numeric fast-path in `deriveWhenColumns.ts` (`whenSelectSql` optional `columnTypes`), `_v2_when_map`, Stage-5 `COUNT(NULLIF(...))` + LRU cache, minimal unique event join key discovery eliminating the 15.2M-row `_v2_joined_rows` join (19 → 6 cols on Fish Transects), `_v2_subject_stats` / `_v2_obs_per_ev`, `mode: "preview"` skipping `_v2_observations` sort and `_v2_surveyed_pairs` materialization (with bit-for-bit parity test against `mode: "compile"` in `sourcePipeline.test.ts`), and ETag/file-fingerprinted LRU cache + in-flight request coalescing in `authoringCoverage.ts`.
      - **Taxon CSV upload / "Classify taxa" fixes:** Fixed `DataTableConfigModal.tsx` reading `upload?.presignedUrl` instead of `upload?.presignedUploadUrl` (which threw immediately after creating an orphaned 15-minute `queued` job that blocked retries); added `upload.contentType || contentType` on the `PUT` header, `trackJob` before `submitUpload`, and automatic `cancelUpload` cleanup if the `PUT` or `submitUpload` fails. Passed newest-first `tableJobs` from `RelatedDataTables.tsx` into `DataTableConfigModal` so Step 1 (`classifyTaxonJobId`) → Step 2 (`classifyCompileJobId`) and completion track jobs directly by ID instead of being shadowed by older failed/completed jobs. Fixed `TaxonomyLookup.tsx` and `DataTableConfigModal.tsx` to resync form state and `draft.organism` once the async post-classification table refetch updates `table.derivedProductRevision` / `table.organism`.
- **Where the UI review left off (continue here, do not rebuild the modal):**
  - **Still to exercise live on the office machine:**
    - End-to-end **Classify taxa** with a lookup CSV upload (the `presignedUploadUrl` + job-tracking + post-classification sync fixes were unit-tested and typechecked but have not yet been clicked through live in the browser).
    - **Save** flow from the reworked modal (footer progress bar, `Cancel`, inline `Saved`, and failed-draft recovery banner) plus a table with no dates and a table with no species column.
    - Side-by-side **`V1` vs `V2`** end-user map behavior on local California.
  - Bugs already fixed in the UI review passes (do not re-investigate): date-layout snap-back (date form state lives in modal; `temporalFromForm` returns `null` until complete); comma-swallowing token inputs (`components/TokenInput.tsx`); unfinished rules failing preview (`unfinishedRules` omits them from preview, badges them, blocks Save); i18next `:` `nsSeparator`; placeholder timeline bin `key: "all"` (`datedPeriods` / `summarizeSurveyPeriod` ignore it); comma-formatted years; duplicate preview query on mount; `presignedUrl` vs `presignedUploadUrl` taxon upload failure and Step 1 → Step 2 job shadowing.
  - **Open decision, asked and not answered:** species that are never recorded above zero (Fish Transects: `AHEX`, `HSTE`, `PANINT`, plus `NO_ORG`) stay flagged as possible placeholders, and there is no way to dismiss one that really is a species. Doing that needs a persisted "this is a species" list on the v2 config (`packages/api/migrations/current.sql` only — do not `db:commit`). The prompt already says to leave a real species as it is. `distinctWarnings` drops the "never recorded" warning when every such code is also a placeholder candidate.
  - Checks that are green before committing:
    - `npm test --workspace=data-tables-handler` (`114/114`, including preview vs compile parity).
    - From `packages/client`: `npx react-scripts test --watchAll=false src/admin/data/overlayDataTables/DataTableConfigModal/` (`22/22`), `npx eslint` clean on all modified client files, and `npx tsc --noEmit` with zero errors in non-test client source files.
    - Client GraphQL must stay in `.graphql` files (no `import type` in client code); readable strings go through `t()` / `Trans` with namespace `admin:data`.
- **Next step:** Commit the current working tree, pull on the office machine, live-test the lookup CSV **"Classify taxa"** workflow, Save/cancel/recovery flows, and side-by-side `V1` vs `V2` map behavior on local California, and resolve the open never-observed-species dismissal question before starting Phase 7.
- **Picking up on the office machine (with local California DB/R2 clone):**
  1. `git checkout data-tables-refactor && git pull`
  2. `npm ci && npm run build`, then `npm run dev` from the repo root. Client is `http://localhost:3000`, API `3857`, data-tables worker `3006`. Logs: `npm run logs -- client` / `npm run logs -- data-tables`.
  3. Apply `packages/api/migrations/current.sql` if the local DB predates it (`cd packages/api && npx graphile-migrate watch --once`, and `IN_TESTS=1 npx graphile-migrate watch --once --shadow` for tests). Do **not** run `db:commit` or edit `packages/api/migrations/committed/`.
  4. Quick sanity checks: `npm test --workspace=@seasketch/data-tables && npm test --workspace=data-tables-handler`, and from `packages/client`: `CI=true npm test -- --watchAll=false src/admin/data/overlayDataTables`.

## Core Rollout Strategy

- **Parallel v1 / v2 via `derived_product_version` (`integer DEFAULT 0 NOT NULL`):**
  - `0` — uploaded, unconfigured, no derived products built. Hidden from end users.
  - `1` — legacy v1 flat `data.parquet`, served by existing `{tablePath}/query` and legacy admin editors.
  - `2` — split v2 products under an immutable revisioned prefix (`v2/{revision}/`: `events.parquet`, `observations.parquet`, `surveyed.bin`, `column-stats.json`, `diagnostics.json`, organism sidecars), tracked via `derived_product_revision` + `derived_product_remote` and served by `{tablePath}/v2/{rev}/query` and the new unified config modal. Writing to `v2/{rev}/` gives atomic swaps (no torn reads), isolates Draft vs Published rows sharing `stable_id`, and preserves `immutable` CDN + Worker isolate caching; unreferenced old revisions are pruned after compile succeeds.
- **Greenfield v2 components, clean teardown later:** The v2 query engine (`packages/pmtiles-server/src/dataTablesV2/`), shared package (`packages/data-tables`), DuckDB compiler (`packages/data-tables-handler/src/v2/`), and unified admin modal (`DataTableConfigModal/`) are built cleanly alongside v1 without carrying legacy workarounds. Legacy v1 code and columns are removed in Phase 8 once all production rows are on `2` and the soak period passes.
- **Concurrent production demos & PI edits (non-interference rules):**
  - **v1 remains the live production workflow through Phase 6.** While the lab is demoing and editing California configs with monitoring PIs, all production uploads, CSV replacements, temporal/nodata/organism reprocesses, and legacy modals stay 100% functional on `derived_product_version = 1`.
  - **No stale one-time config backfill:** While a row is at `derived_product_version = 1`, its v1 columns remain authoritative. Translation from v1 → v2 (`within_replicate_op`, `zero_population_mode`, `sentinel_rules`, `exclusion_rules`) happens **fresh at upgrade/migration time** (in `migrateDataTableToV2` and when opening a v1 table in the v2 modal), so PI config edits made between Phase 2 and Phase 7 are never overwritten or lost.
  - **Hard write-guard once upgraded:** Legacy v1 edit mutations (`set_overlay_data_table_visualization_settings`, v1 `create_overlay_data_table_reprocess`, v1 coverage uploads) must reject rows with `derived_product_version >= 2`, and legacy v1 `complete_overlay_data_table_upload` must explicitly set `derived_product_version = 1` (never falling back to column default `0` and hiding a replaced table from the map).
  - **Feature-flagged admin UI iteration (`featureFlags.dataTablesV2Admin`):** The new unified admin modal and v2-default (`derived_product_version = 0`) upload flow are gated behind `projects.feature_flags.dataTablesV2Admin` (enabled on localhost / test project first, never on production California until the UI has been personally reviewed, iterated on, and signed off).
  - **Selective publishing only during migration:** Phase 7 uses `publish_table_of_contents_items` (per-layer selective publish) and optimistic concurrency (`updated_at` check) — never full-project `publish_table_of_contents` — so unrelated draft changes the lab is working on are never accidentally published.
- **Primary-source oracle rule (do not trust v1 blindly):** The existing v1 query engine may contain calculation bugs. Whenever v1 and v2 disagree on a query result during parity testing or migration, **do not assume v2 is wrong**. Compute the ground-truth answer directly from `source.parquet` / `original.csv` using an independent DuckDB oracle query, document which engine is right, and ask the user if the domain semantics are ambiguous.
- **Smoke-test artifacts branch:** Any non-codebase artifacts retained for smoke testing or parity checks (baseline JSON snapshots, California diagnostic exports, large fixture manifests, ad-hoc verification scripts) must be committed and pushed to a separate branch (`data-tables-v2-smoke-artifacts`) so they never pollute `master` or feature branches.
- **Schema conventions:**
  - Use proper Postgres `ENUM` types (`overlay_data_table_within_replicate_op`, `overlay_data_table_zero_population_mode`) rather than `text` + `CHECK`, so PostGraphile exports real GraphQL and TypeScript enums.
  - Add `COMMENT ON TYPE` and `COMMENT ON COLUMN` on every new/updated type and column so descriptions flow through PostGraphile into `generated-schema.gql` and TypeScript IntelliSense.
  - Keep all in-progress SQL in `packages/api/migrations/current.sql`; never run `db:commit` or touch `packages/api/migrations/committed/` until explicitly instructed immediately before merging.

---

## Phase 0 — Baseline Oracle & Artifacts Branch (Localhost California)

*Goal: establish an independent ground-truth test harness against our local 32-table California replica before modifying production systems.*

1. **Create and push the smoke-artifacts branch (`data-tables-v2-smoke-artifacts`):**
   - Store a repeatable verification script and baseline outputs across representative California tables:
     - **Fish Transects v2** (15.2M rows, zero-populated, `filtered_subjects_only`, `NO_ORG` zero-sentinel, detail columns `fish_tl`/`sex`)
     - **Benthic Swath** & **Benthic Point Contact** (real 3-state `>0 / 0 / NULL` zero-populated, `filtered_subjects_only`)
     - **Kelp Invertebrate Size** (`within_replicate_op = 'mean'`)
     - **Estuary Fish Abundances (Seine)** & **Fish Length (Seine)** (nodata `-88`, `"Not recorded"` sentinel, case-variant exclusions `"pa"`/`"PA"`)
     - **Fishing Effort** (multi-value `CPUE`/`BPUE` with differing `NULL`/`0` states)
     - **Human Use** & **Bull Kelp Algal Habitat** (summary tables, no `subject_column`)
     - **Reef Check Fish** (`NA` sentinel, `within = sum`)
   - Capture **both** current v1 `/query` responses **and** independent DuckDB primary-source oracle results from each table's `source.parquet` so any pre-existing v1 discrepancy is known up front.
2. **Capture taxon source manifest:**
   - Record which California tables require an uploaded taxon CSV (e.g. `MLPA_kelpforest_taxon_table.10.csv` for Kelp Forest tables) versus those that can seed `taxon/taxon-source.parquet` from existing `organism-catalog.parquet` or observation columns. Store the manifest on `data-tables-v2-smoke-artifacts`.

### Manual Smoke Test — Phase 0
- Verify the branch `data-tables-v2-smoke-artifacts` exists on the remote and `master` / working branch has no stray fixture files (`git status`).
- Run the DuckDB primary-source oracle script against local California's `source.parquet` files for Fish Transects v2 (`SPUL`, `SPUL + sex=MALE`, `All rockfish`, `All fish`), Benthic Swath (`STRPURAD`), and Kelp Invertebrate Size; confirm it completes cleanly and logs any known v1 vs primary-source deltas.

---

## Phase 1 — Shared Workspace Package (`packages/data-tables`)

*Goal: isolate Data-Tables-only types, validators, binary codecs, and pure helpers from `@seasketch/geostats-types`.*

1. **Create `packages/data-tables` (`@seasketch/data-tables`)** built with `tsc -b` (configured in root `tsconfig.json` and workspaces; avoid `import type` syntax in any code parsed by client GraphQL codegen):
   - **Configuration & rule contracts + defensive `unknown` type guards** (with unit tests covering `null`, `undefined`, non-objects, malformed inputs, and valid examples):
     - `ExclusionCondition`, `ExclusionRule`
     - `SentinelRule` (`effect: "zero" | "null"`)
     - `WithinReplicateOp` (`"sum" | "mean"`)
     - `ZeroPopulationMode` (`"any_missing_subjects" | "filtered_subjects_only"`)
     - `DataTableV2Config`
   - **Preview & diagnostics contract:**
     - `AuthoringCoverageRequest`, `AuthoringCoverageSummary` (`funnel`, `timeline`, `siteMatrix`, `replicates`, `coverage`, `sentinels`, `warnings`), `DiagnosticsReport`.
   - **Binary & wire codecs:**
     - `surveyed.bin` (`SSSV`) encoder and decoder (dense bitset + roaring header, `_any_subject` slice, partial range-slice reader helper).
     - `{tablePath}/v2/{rev}/query` parameter parser and serializer.
   - **Pure authoring helpers:**
     - `computeSiteOrientation(sites)`: cosine-corrected `latSpanKm >= lonSpanKm ? "north-south" : "west-east"` plus deterministic site sorting (`lat DESC` for N–S, `lon ASC` for W–E).
     - `chooseTimelineResolution(minIso, maxIso, preferredResolution, maxColumns)` and dense calendar-grid period generator (`day | week | month | quarter | year`) with explicit zero-count gaps.
2. **Keep `@seasketch/geostats-types` scoped to geostats & shared overlay-layer types:**
   - Leave common temporal types (`TemporalPrecision`, intervals, availability) in `@seasketch/geostats-types`; `@seasketch/data-tables` imports and re-uses them.

### Manual Smoke Test — Phase 1
- Run `npm run build` from repo root and confirm `@seasketch/data-tables` builds cleanly via TypeScript project references and is importable by `api`, `client`, `data-tables-handler`, and `pmtiles-server`.
- Run `@seasketch/data-tables` unit tests: verify `surveyed.bin` round-trip (single subject, multi-subject OR, `_any_subject`, empty/no-subject), `computeSiteOrientation` on California coastal bounds (`north-south`) vs Gulf Coast bounds (`west-east`), calendar-grid generation (verifying empty months/days are preserved and never collapsed), and all `unknown` type guards.
- Confirm `packages/client` GraphQL codegen (`npm run logs -- client-codegen`) reports zero babel parse errors.

---

## Phase 2 — Additive, Backwards-Compatible Database Schema (`packages/api/migrations/current.sql`)

*Goal: introduce v2 enums, columns, comments, and GraphQL mutations alongside v1 with zero disruption to live v1 tables.*

1. **Postgres `ENUM` types with comments:**
   - `CREATE TYPE public.overlay_data_table_within_replicate_op AS ENUM ('sum', 'mean');` + `COMMENT ON TYPE`
   - `CREATE TYPE public.overlay_data_table_zero_population_mode AS ENUM ('any_missing_subjects', 'filtered_subjects_only');` + `COMMENT ON TYPE`
2. **Additive columns on `overlay_data_tables` (do NOT drop v1 columns yet), each with `COMMENT ON COLUMN`:**
   - `derived_product_version integer DEFAULT 0 NOT NULL CHECK (derived_product_version >= 0)`
   - `derived_product_revision integer DEFAULT 0 NOT NULL CHECK (derived_product_revision >= 0)`
   - `derived_product_remote text` (R2 directory prefix for the active `v2/{rev}` artifact set)
   - `taxon_source_remote text`
   - `within_replicate_op public.overlay_data_table_within_replicate_op DEFAULT 'sum' NOT NULL`
   - `zero_population_mode public.overlay_data_table_zero_population_mode DEFAULT 'any_missing_subjects' NOT NULL`
   - `sentinel_rules jsonb DEFAULT '[]'::jsonb NOT NULL`
   - `exclusion_rules jsonb DEFAULT '[]'::jsonb NOT NULL`
   - Ensure `source_csv_filename` has a clear `COMMENT ON COLUMN` documenting its role as the download filename for sibling `original.csv` beside `source_parquet_remote` (null for legacy uploads without a stored CSV).
3. **Version tagging for existing rows (no stale v2 config backfill):**
   - Set `derived_product_version = 1` where `parquet_remote IS NOT NULL` (otherwise `0`).
   - Do **not** rely on a one-time Phase 2 backfill of `within_replicate_op`, `zero_population_mode`, `sentinel_rules`, or `exclusion_rules` as authoritative for `derived_product_version = 1` rows — the lab will keep editing v1 configs on production through Phase 6. Those fields stay at defaults on v1 rows and are translated **fresh from the live v1 columns** at upgrade/migration time (Phase 6/7).
4. **Update all four hard-coded copy/publish/diff SQL functions** (`CREATE OR REPLACE`) + v1 coexistence guards:
   - `public._publish_copy_draft_toc_item`
   - `public.copy_table_of_contents_item_recursive`
   - `public._publishable_data_tables`
   - `public.complete_overlay_data_table_upload`: **explicitly set `derived_product_version = 1` for legacy v1 uploads / CSV replacements / temporal & nodata reprocesses** (so they never inherit column default `0` and vanish from live maps!). New v2 uploads pass `0` explicitly when `featureFlags.dataTablesV2Admin` is enabled.
   - Add a guard in legacy v1 edit mutations (`set_overlay_data_table_visualization_settings`, v1 `create_overlay_data_table_reprocess`, `create_overlay_data_table_coverage_upload`, `update_overlay_data_table_*`) rejecting rows with `derived_product_version >= 2` so v1 UIs can never silently write stale columns on a v2 table.
   - Keep `rollback_overlay_data_table_version` working cleanly on `derived_product_version = 1` rows.
5. **Add v2 GraphQL API surface (coexisting with v1) & update `overlayDataTablePlugin.ts`:**
   - Update `packages/api/src/plugins/overlayDataTablePlugin.ts` so that when `derived_product_version >= 2`, `queryV2Url` (`{prefix}/query`), `columnStatsUrl` (`{prefix}/column-stats.json`), `diagnosticsUrl` (`{prefix}/diagnostics.json`), `orgQueryUrl` (`/orgQuery?tables={prefix}`), `organismCatalogUrl`, and `organismPreviewUrl` all derive from `derived_product_remote` (never depending on legacy `parquet_url` or current `data_sources.uuid`). When `derived_product_version === 1`, keep deriving from `parquet_url` unchanged.
   - Add `originalCsvUrl` derived from `source_parquet_remote` (sibling `original.csv` with `?download=<source_csv_filename>`, or `null` when `source_csv_filename` is null on legacy uploads).
   - Mutations:
     - `saveOverlayDataTableV2Config`: validates and saves all v2 settings in one transaction, queues one `compileV2` background job (updates same row; does not increment `version` or set `replaced_by_id`).
     - `uploadOverlayDataTableTaxonSource` / `clearOverlayDataTableTaxonSource`: manages `taxon/taxon-source.parquet` independently.
     - `previewOverlayDataTableCoverage` (PostGraphile plugin resolver): verifies admin access, loads `source_parquet_remote` and overlay feature index metadata, invokes `DataTablesHandler` synchronously (`RequestResponse`) with `action: "authoringCoverage"` and the unsaved form config. Writes nothing to DB or R2.
   - Gate end-user `overlayDataTables` exposure on `derived_product_version > 0` while allowing project admins to see `derived_product_version = 0` rows in the editor.
6. **Run `graphql:codegen`** and verify `npm run db:drift` is clean.

### Manual Smoke Test — Phase 2
- Run `npm run db:migrate` / `db:watch` and confirm `npm run db:drift` passes.
- Inspect `packages/api/generated-schema.gql` and `packages/client/src/generated/graphql.tsx`:
  - Verify `OverlayDataTableWithinReplicateOp` and `OverlayDataTableZeroPopulationMode` appear as GraphQL & TS enums with their `COMMENT ON` descriptions attached.
  - Verify `derivedProductVersion: number` is non-nullable and has its description comment.
- Query Postgres on local California: verify all 32 existing tables have `derived_product_version = 1`.
- Test **live v1 workflows** locally after migration: upload a new CSV, replace an existing CSV, run a v1 temporal/nodata reprocess, run a v1 organism reprocess, edit v1 visualization settings, and rollback a version — confirm every replacement row keeps `derived_product_version = 1` and remains visible on the map.
- Test the write guard: temporarily set a scratch table to `derived_product_version = 2` and verify legacy v1 edit mutations reject it cleanly.
- Test TOC duplicate and TOC publish (`publish_table_of_contents_items`) on a data-table-enabled draft layer locally: verify `_publish_copy_draft_toc_item`, `copy_table_of_contents_item_recursive`, and `_publishable_data_tables` preserve every new column without false pending-publish diffs.
- Open an existing v1 California layer in the browser and verify map queries and legacy admin modals still work unchanged.

---

## Phase 3 — DuckDB Compiler & Authoring Coverage Service (`packages/data-tables-handler`)

*Goal: implement the single DuckDB CTE pipeline powering both synchronous authoring coverage and async `v2/` compilation.*

1. **Canonical source storage & original CSV download:**
   - Persist raw uploads at `dataTables/{stableId}/sources/{uploadId}/original.csv` (versioned per upload so CSV replacement never overwrites Published or rollback sources) with R2 `ContentDisposition: attachment; filename="<sanitized source_csv_filename>"` and sibling `source.parquet`, keeping `source_csv_filename` on the DB row so download URLs also pass `?download=<source_csv_filename>` dynamically.
   - Persist `source.parquet` (1:1 lossless CSV→parquet) on both v1 and v2 uploads so any new table added by the lab during Phases 3–6 is immediately ready for v2 migration later.
   - Keep legacy v1 uploads writing `derived_product_version = 1` until a project enables `featureFlags.dataTablesV2Admin`; only v2 uploads start at `derived_product_version = 0` until the admin saves configuration.
2. **Overlay feature index extraction:**
   - Extract `{ joinKey, label?, lon, lat }[]` from the parent overlay layer's `FlatGeobuf`/`GeoJSON` in `data_upload_outputs` (`r2://ssn-tiles/...`, already accessible to `DataTablesHandler`) and cache it (in `/tmp` or beside the table's sources). Used for exact unknown join-feature reporting (>500 features) and automatic N–S / W–E site sorting.
3. **Persisted normalized taxon DB (`taxon/taxon-source.parquet`):**
   - Save normalized taxon columns (`code`, `scientificName`, `commonName`, `genus`, `species`, `wormsAphiaId`, `description`, `classJoinColumn`) to `dataTables/{stableId}/taxon/taxon-source.parquet`.
   - Automatically re-enrich observations against `taxon-source.parquet` on every `compileV2` without requiring re-upload or re-mapping.
4. **Shared DuckDB CTE source pipeline (`src/v2/sourcePipeline.ts`):**
   - Stages: `exclusion_rules` → `nodata_values` → non-throwing `TRY_CAST`/`TRY_STRPTIME` `_when_start`/`_when_end` → column role partitioning (`events` vs `observations`, keyed strictly by `event_id`, single-column `subject_column`, retaining all `value !== 0 && value !== null` including negative values) → `sentinel_rules` (`zero` vs `null`; `null` excludes aborted event from `events.parquet` and logs it in `diagnostics.json`) → `any_missing_subjects` vs `filtered_subjects_only` survey eligibility → event/replicate keying.
   - **Identical zero+null and zero-only semantics (`filtered_subjects_only`):** Both explicit `value IS NULL` rows *and* absent `(event, subject)` rows produce `surveyed[subject][event] = 0` (no-data), and `zero`-sentinels (`NO_ORG`) register the event + `_any_subject = 1` without fabricating `surveyed = 1` for absent/null subjects. Thus zero-populated + null-populated datasets (e.g. Benthic Swath UCSB) and zero-populated-only datasets (e.g. Benthic Swath UCSC/VRG, Fish Transects v2) behave identically. In `any_missing_subjects` mode, events with only `NULL`/nodata rows and no `zero`-sentinel stay `surveyed = 0`.
5. **Two entrypoints sharing `sourcePipeline.ts`:**
   - **`action: "authoringCoverage"` (sync `RequestResponse`):** Downloads/reuses `/tmp/{stableId}-{etag}.parquet`, runs the shared CTEs + summary SQL, returns `AuthoringCoverageSummary` (`funnel` with exclusions, nodata, unknown taxa, unknown join-features, unparseable dates; shared dense calendar-grid `timeline.periods`; N–S/W–E sparse `siteMatrix` + optional dimension; `replicates` quantiles/spot-checks; `coverage` sanity checks including per-subject checklist distribution `universalSubjectCount`, `subjectCoverageQuantiles`, `neverObservedSubjectCount`, and `subjectSummaries` with surveyed-vs-observed event/site counts and geographic `surveyedSpan`/`observedSpan` along `siteMatrix.orientation`; `sentinels` hits & candidates; and plain-language `warnings` including `UNIFORM_SUBJECT_CHECKLIST` when all subjects are marked surveyed in 100% of events under `filtered_subjects_only` and `SUBJECTS_NEVER_OBSERVED` when surveyed subjects have 0 non-zero observations). Writes nothing to R2 or Postgres.
   - **`action: "compileV2"` (async background job):** Runs the exact same CTEs to write a fresh immutable `v2/{nextRev}/` directory (`events.parquet`, `observations.parquet`, `surveyed.bin` via `@seasketch/data-tables` including `_any_subject`, `column-stats.json`, `diagnostics.json`, and organism sidecars), then atomically updates `derived_product_version = 2`, `derived_product_revision = nextRev`, and `derived_product_remote`. Deletes the previous revision directory from R2 only if no other active row (e.g. published copy sharing `stable_id`) still references it. On failure, previous revision columns and files remain untouched.

### Manual Smoke Test — Phase 3
- Invoke `action: "authoringCoverage"` synchronously against local California's **Fish Transects v2** (15.2M rows), **Benthic Swath**, **Estuary Fish Abundances**, and **Human Use**:
  - Verify warm Fish Transects response completes in ~0.7–1.5 s (cold <3 s) with zero files written to `v2/` and zero rows added to `project_background_jobs`.
  - Verify `siteMatrix.orientation === "north-south"`, `sites` ordered north→south, `timeline.periods` has no missing calendar gaps, `funnel` reports exclusion/nodata/unknown-join/unknown-subject counts accurately, and `sentinels.candidates` flags `NO_ORG` with sample notes.
  - Verify **checklist-anomaly diagnostics**:
    - On **Fish Transects v2**, confirm `coverage.universalSubjectCount === 155` (`subjectCoverageQuantiles` all `1.0`), `coverage.neverObservedSubjectCount === 4` (`NO_ORG`, `HSTE`, `AHEX`, `PANINT`), `warnings` includes both `UNIFORM_SUBJECT_CHECKLIST` and `SUBJECTS_NEVER_OBSERVED`, and regional species like `SUMB` show a statewide `surveyedSpan` alongside a narrow Southern CA `observedSpan`.
    - On **Benthic Swath**, confirm `coverage.universalSubjectCount === 25` (out of 188), `UNIFORM_SUBJECT_CHECKLIST` is **not** emitted, and `siteMatrix` cells show distinct per-campus `surveyedSubjectCount` bands (`97–124`).
  - Test a non-`year` time step (e.g. `month` and `day` over a multi-year table) and verify `timeline.periods` uses clean calendar boundaries with explicit zero-count gaps.
- Invoke `action: "compileV2"` on local Fish Transects v2 and Benthic Swath:
  - Verify all expected files exist under `dataTables/{stableId}/v2/1/` and sizes match target (~5–6 MB total for Fish v2, ~3 MB for Benthic Swath), and `observations.parquet` omits `replicate_id`.
  - Run a second `compileV2` on Draft while a Published copy still references `v2/1/`: verify Draft advances to `v2/2/`, Published's `v2/1/` is preserved, and after publishing Draft + recompiling to `v2/3/`, unreferenced `v2/1/` is pruned.
  - Verify forcing a compile error leaves `derived_product_version`, `derived_product_revision`, and `derived_product_remote` unchanged.
- Download `original.csv` via `originalCsvUrl` and confirm `Content-Disposition` serves the original uploaded filename; confirm legacy rows with `source_csv_filename IS NULL` return `originalCsvUrl = null`.
- Re-run `compileV2` after uploading a taxon CSV once and confirm organism sidecars re-enrich automatically from `taxon/taxon-source.parquet` without re-uploading the taxon CSV.

---

## Phase 4 — Greenfield Minimal v2 Query Engine (`packages/pmtiles-server`)

*Goal: build a small, transparent, fast `{tablePath}/v2/{rev}/query` engine in an isolated directory while leaving `{tablePath}/query` untouched for v1.*

1. **New isolated directory `packages/pmtiles-server/src/dataTablesV2/`** (no imports from v1 `replicates.ts` or v1 `execute.ts`):
   - `params.ts`: minimal v2 contract (`groupBy`, `column`, `when.*`, `q.*`, `v.*`, `within`, `raw`/`explain`), imported from `@seasketch/data-tables`.
   - `surveyedReader.ts`: range-reads single/multi subject slices or `_any_subject` from `v2/{rev}/surveyed.bin` via `@seasketch/data-tables`.
   - `executeV2.ts`: 4-step typed-array engine (`events.parquet` reading `event_id`, `replicate_id`, join column, `_when_start`, `_when_end`, active `q.*` → builds `eventToRep: Int32Array(E)` → `surveyed.bin` bitmask → pruned `observations.parquet` keyed by `event_id` → `Float64Array`/`Uint32Array` across-replicate `mean`, treating `repSurveyed === 1 && repHasVal === 0` as `0` for `within = sum` and `noValue` for `within = mean`).
   - `rawV2.ts`: QA/QC "Rows behind this value" (`raw` / `explain=1`) sharing the exact same event-filter + surveyed-mask + observation-filter code path, surfacing `repSurveyed === 1 && repHasVal === 0` as `"surveyed — 0 observed"`.
2. **Gateway & Worker routing:**
   - Route `{tablePath}/v2/{rev}/query` → `executeV2` (keep `Cache-Control: immutable` because every revision prefix is immutable). Keep `{tablePath}/query` serving v1 parquets.
   - Verify `/orgQuery?tables={v2RevPath}` (`packages/pmtiles-server/src/dataTables/orgQuery.ts`) reads `organism-search.json` / `organism-catalog.parquet` cleanly from the `v2/{rev}` prefix under the same parent-layer auth rules.
   - Ensure `{sourceDir}/original.csv?download=<filename>` sets `Content-Disposition: attachment; filename="…"` with existing auth rules.
3. **Tests & primary-source parity:**
   - Add `rawAggConsistencyV2.test.ts` verifying aggregated results match independent recomputation from `rawV2` across all filter combinations (`q.*`, `v.*`, `when.*` including interval `_when_end` overlaps, `within = sum|mean`, `any_missing_subjects` & `filtered_subjects_only` — explicitly testing parity between zero-populated + null-populated and zero-populated-only inputs with `NO_ORG` sentinels, negative values, detail filters like `v.classcode=SPUL&v.sex=MALE`).
   - Cross-check `{tablePath}/v2/{rev}/query` outputs against the Phase 0 DuckDB primary-source oracle on Fish Transects v2, Benthic Swath (including `MEGSPP` across CPH/UCSB/UCSC/VRG verifying absent and explicit-`NULL` campuses both yield no-data), Benthic Point Contact, Kelp Invertebrate Size, and Human Use. Investigate any discrepancy against primary sources — never blindly conform to v1.

### Manual Smoke Test — Phase 4
- Run `npm test` in `packages/pmtiles-server` (`rawAggConsistencyV2.test.ts` + oracle tests).
- Hit `{tablePath}/v2/{rev}/query` on the deployed/local Worker for local Fish Transects v2:
  - Single species (`v.classcode=SPUL`): verify cold latency <150 ms and exact match vs DuckDB primary-source oracle.
  - Detail filter on `filtered_subjects_only` (`v.classcode=SPUL&v.sex=MALE`): verify events where `SPUL` was surveyed (even with only females or `count = 0`) resolve to `0`, while unsurveyed events stay `notSurveyed`.
  - Multi-species (`All rockfish`, 31 taxa) and unfiltered (`All fish`, all 155 taxa): verify cold latency <250 ms (previously timed out).
  - `raw` / `explain=1` for a single site: verify aggregated mean matches manual recomputation from returned raw rows + `"surveyed — 0 observed"` replicates.
- Hit `/orgQuery?tables={v2RevPath}` on a v2 table with organism config and verify taxonomy search/tree results match.
- Hit legacy `{tablePath}/query` on a `derived_product_version = 1` table and verify it is completely unaffected.

---

## Phase 5 — Client End-User Routing & UI Simplification (`packages/client/src/dataLayers/`)

*Goal: route map queries by `derived_product_version` and simplify end-user controls for v2 tables.*

1. **Readiness gate & versioned routing (`DataTableQueryManager.ts`, `dataTableQueryApi.ts`, `ActivatedDataTableButton.tsx`):**
   - Hide tables with `derivedProductVersion === 0` from end-user menus, legend, and popups.
   - Route `derivedProductVersion === 1` → legacy `queryUrl` (`{tablePath}/query`) unchanged.
   - Route `derivedProductVersion === 2` → `queryV2Url` (`{tablePath}/v2/{rev}/query`) with minimal v2 parameters (`within` from table metadata; omit `coverageMode`, `effortMarkers`, `excludedValues`, `replicateBy`, `calculationMode`), and use `orgQueryUrl` / `columnStatsUrl` pointing at `v2/{rev}/`.
2. **Simplify v2 visualization controls (`DataTableVisualizationControls.tsx`):**
   - Remove the across-replicate op switcher for v2 tables (always `mean` across replicates; display clear replicate context using `withinReplicateOp` + `replicateLabel`).
3. **Update QA/QC modal (`DataTableCalculationRowsModal.tsx`):**
   - Render `"surveyed — 0 observed"` rows cleanly for v2 tables, still derived strictly from `deriveDataTableCalculationRowsQuery` using the live map's `DataTableQuerySettings`.

### Manual Smoke Test — Phase 5
- Run `packages/client` unit tests for `DataTableQueryManager`, `dataTableQueryApi`, `DataTableVisualizationControls`, and `dataTableCalculationRows`, plus `npm run lint`.
- In the browser on local California:
  - Confirm a table with `derived_product_version = 0` does **not** appear in end-user map menus.
  - Activate a `derived_product_version = 1` layer and confirm map visualization and QA/QC modal work identically via `/query` (check Network tab).
  - Activate a `derived_product_version = 2` layer (Fish Transects v2): confirm Network tab calls `/v2/{rev}/query` with minimal params and `/orgQuery` against the `v2/{rev}` path, no across-replicate switcher is shown, "All fish" and "All rockfish" render quickly, `SPUL + sex=MALE` works, and "Show rows in calculation" displays observed rows plus `"surveyed — 0 observed"` replicates whose mean matches the map tooltip.

---

## Phase 6 — Unified Admin Configuration Modal & Preview Tab (`packages/client/src/admin/data/overlayDataTables/`)

*Goal: consolidate all data-table settings into one modal with immediate, informative preview visualizations (all #1145 UI goals), with dedicated human review and iteration cycles before exposing it to the lab on production.*

**Isolation & feature flag:** Gate the entire new modal and v2-default (`derived_product_version = 0`) upload flow behind `projects.feature_flags.dataTablesV2Admin`. Production California keeps `dataTablesV2Admin` **off** during Phase 6 so the lab's v1 admin workflow is completely untouched while you iterate on the UI against the local 32-table California replica.

The scientist-facing labels in the table below were the original draft. The current shipped copy and tab structure are listed under **Current Status & Handoff**; use that, not this table, when editing the modal.

#### Writing & UX Principle — Monitoring Science Language, Not System Architecture
The primary users of this modal are marine ecologists and monitoring data managers, **not** SeaSketch engineers. Every label, tooltip, badge, empty state, and warning must use familiar field-monitoring terminology and explain *analytical meaning* (effort, species checklists, true zeros vs. not-looked-for, replicate units), never exposing internal implementation jargon (`surveyed.bin`, bitsets, `ALL_ONES`, `filtered_subjects_only`, `any_missing_subjects`, `withinReplicateOp`, `events.parquet` vs `observations.parquet`, etc.):

| Internal Concept | Scientist-Facing UI Label & Plain-Language Explanation |
|---|---|
| `zero_population_mode = "filtered_subjects_only"` | **"Explicit zeros in file"** — *"A species is only counted as `0` on a survey if it appears in the table for that survey (for example, as a `0` row). If a species is omitted or left blank on a survey, it is treated as not looked for (excluded from the average)."* |
| `zero_population_mode = "any_missing_subjects"` | **"Absence means zero"** — *"Every species in the table is assumed to have been looked for on every survey. If a species isn't listed on a survey, it counts as `0`."* |
| `sentinel_rules` (`zero` vs `null`) | **"Empty & invalid survey codes"** — *"Empty survey (looked, saw nothing — counts as `0`)"* vs. *"Aborted or invalid survey (exclude from effort)"* |
| `replicates` / `replicate_label` | Use the dataset's own unit everywhere (e.g. **Transects**, **Quadrats**, **Hauls**, **Surveys**) rather than generic *"events"* |
| `within_replicate_op` (`sum` / `mean`) | **"Combining multiple rows within a [transect]"** — *"Add values together (e.g., counts or biomass split by size class or sex)"* vs. *"Average values (e.g., individual fish lengths or sub-sample measurements)"* |
| `surveyedSubjectCount` (Site × Time matrix) | **"Checklist size"** / **"Species surveyed"** — number of species counted as looked-for at that site and time period |
| `foldedZeroRows` / `observations` | **"Explicit zero rows"** / **"Non-zero observations"** — never mention zero-folding or binary bitsets |
| `withinEventVaryingSurveyColumns` | **"Columns that vary within a single [transect]"** — helps authors distinguish missing sampling-unit IDs (e.g. `level`, `day`) from per-observation attributes (e.g. `fish_tl`, `sex`) |

Break Phase 6 into three explicit review-gated sub-milestones:

### Phase 6a — Preview Tab First (Human Review Gate 1)
Build and iterate on the Preview tab first against real local California data (Fish Transects v2, Benthic Swath, Estuaries, Rocky Intertidal, Human Use) driven by live `previewOverlayDataTableCoverage` calls:
- **Data-drop funnel strip (Priority 1):** source rows → excluded rows (expandable per rule) → converted no-data cells → sites not found on map (with top unmatched names) → unrecognized species/subject codes → unreadable dates → retained rows, plus plain-language blocking errors vs. data-quality advisories (`UNIFORM_SUBJECT_CHECKLIST`, `SUBJECTS_NEVER_OBSERVED`, `ZERO_POPULATION_MODE_MISMATCH`, `UNCONFIGURED_SENTINEL_CANDIDATES`).
- **All-sites timeline histogram (Priority 3):** aligned directly above the site matrix on the shared `timeline.periods` calendar axis, with metric switcher (`[Replicate Label]` / `Observations` / `Active Sites`) and bin-resolution selector (`year / quarter / month / week / day`).
- **Site × Time block diagram (Priority 2 — centerpiece, largest screen real estate):** canvas/SVG heatmap aligned 1:1 with the histogram columns; rows ordered automatically N–S or W–E (zero-data map sites included; sites missing from the map separated at bottom). Includes:
  - **Cell metric toggle:** `[Replicate Label]` (sampling effort, default) | `Observations` | **`Checklist size`** (`surveyedSubjectCount`, shown when a subject column is configured). Switching to **Checklist size** lets a scientist immediately see regional protocol bands (e.g. Benthic Swath's 97–124 species per monitoring group) vs. an unintended global zero-fill (e.g. Fish Transects rendering as a uniform solid `155` from Oregon to Mexico).
  - **Group-by / color-by-dimension dropdown** (e.g. `campus`, `method`) and rich hover tooltip showing `(site, period, [replicates], observations, checklist size)` in plain monitoring terms.
- **Species / Subject Checklists QA panel (visible when `subject_column` is set):** Designed specifically to catch upstream R/Python zero-filling and export mistakes before they skew map averages:
  - **Checklist health callouts:** plain-language banners for `UNIFORM_SUBJECT_CHECKLIST` (*"All 155 species are recorded as looked-for in 100% of surveys across every site and year. If different monitoring groups, regions, or years use different species lists, check whether zeros were filled across the whole dataset instead of per group."*) and `SUBJECTS_NEVER_OBSERVED` (*"4 codes (`NO_ORG`, `HSTE`, `AHEX`, `PANINT`) appear only as zeros and are never observed with a non-zero value. Check whether any are 'no organisms seen' effort markers or leftover codes from zero-filling."*).
  - **Quick-filter pills:** `Never observed` (with one-click *"Mark as empty-survey code"* or *"Exclude code"* actions) | `Surveyed widely, seen locally` (surfaces regional species whose `surveyedSpan` spans much more of the study area than their `observedSpan`, e.g. a Southern CA fish zero-filled into Northern CA transects) | `All`.
  - **Sortable checklist table** backed by `coverage.subjectSummaries`: columns for **Species / Subject**, **Looked for in** (`surveyedEvents` / `%` & `surveyedSites`), **Seen in** (`observedEvents` & `observedSites`), and a compact **Geographic Range Bar** along the N–S (or W–E) axis drawing the full *surveyed* lat/lon range as a muted track with the *actually observed* range overlaid as a solid bar — making statewide zero-fill of regional taxa instantly legible without reading numbers.
- **Secondary diagnostics drawer:** replicate shape quantiles, concrete spot-check examples using the table's `[replicate_label]` comparing *"Add rows together"* vs *"Average rows"*, and *"Columns that vary within a single [transect]"* (flagging potential missing replicate identifiers like `level` or `day`).
- **Review gate:** Personally review layout, legibility at 393 sites × 28+ periods, non-`year` histogram behavior, Checklist size heatmap contrast (Fish Transects vs. Benthic Swath), Species Checklists range bars, plain-language copy, and interactions with the agent across multiple California tables before proceeding to 6b.

### Phase 6b — Unified Configuration Form (Human Review Gate 2)
Wire the full single-modal editing experience (`DataTableConfigModal/`) with one unsaved draft state feeding live into the Preview tab (debounced / on-demand refresh; Save stages `pendingConfig` on a single `compileV2` background job and commits atomically on completion so the live table always matches its active R2 artifacts), adhering strictly to the monitoring-science language table above:
- **Save, Progress & Failure Recovery UX:**
  - **Staged atomic commit:** `saveOverlayDataTableV2Config` stages the validated draft in `overlay_data_table_uploads.processing_options.pendingConfig` without overwriting `overlay_data_tables` until `compileV2` succeeds. While compiling, the draft map continues serving the last good revision (or v1 product during upgrade) cleanly.
  - **Inline progress by default, always dismissible:** Clicking Save transitions the modal into a clear progress state (watching the background job) and does **not** auto-close while compiling, but remains dismissible if the admin wants to keep working elsewhere. On completion while open, show *"Saved & ready"* (or close cleanly).
  - **Persistent processing banner when closed:** While a `compile_v2` job is running in the background, the table row in the Data Tables list displays the existing *"Processing / Reprocessing…"* status banner (and prevents conflicting edits until finished).
  - **Zero lost work on failure:** If `compileV2` fails while the modal is open, keep the admin's unsaved form state intact with an inline error banner and a **"Retry Save"** button. If the modal was dismissed and reopened later after a failure, detect the latest failed `compile_v2` job on that table and offer a one-click **"Restore last failed draft"** banner (loading `processing_options.pendingConfig`).
- **Basics & Display:** name, description, measurement columns, filter visibility/labels/required filters, original CSV download button (using `source_csv_filename`).
- **Time (`temporal`):** column mapping, format, view resolutions (fed by the unified preview — no `/temporal-preview`).
- **Data Cleaning:**
  - **Rows to exclude (`exclusion_rules`):** structured predicate builder (`in`, `notIn`, `<`, `<=`, `>`, `>=`, `between`, `isNull`, `notNull`, case-insensitive toggle, compound AND conditions, live per-rule matched-row badges).
  - **Missing-value / No-data codes (`nodata_values`):** token list with inline per-column impact table from `funnel.nodata` (showing min/mean before vs. after and warning if a code matches a site or replicate ID).
- **Sampling Units & Aggregation:** unified replicate model (`additional_replicate_identifiers`, `replicate_label`, table-level *"Combining multiple rows within a [transect]"* `within_replicate_op`: add vs. average).
- **Species, Zeros & Empty-Survey Codes:** `subject_column`, per-observation detail columns (`observation_detail_columns`), **"How missing species are treated"** (`zero_population_mode`: *"Explicit zeros in file"* vs. *"Absence means zero"*, with plain-language mismatch guidance), and **"Empty & invalid survey codes"** (`sentinel_rules`: empty survey = `0` vs. aborted/invalid survey = exclude, plus auto-flagged candidates with sample `notes` and one-click classification).
- **Taxonomy (`taxon/taxon-source.parquet`):** status of persisted species lookup table, upload/remap taxonomy CSV, or clear independently of observation reprocessing.
- **Live v1→v2 upgrade loader:** Opening a `derived_product_version = 1` table in `DataTableConfigModal` translates its current live v1 columns into draft v2 settings on open, so the admin can preview and tweak before clicking Save to compile `v2/`.
- **Review gate:** Personally test authoring edits across all table archetypes (zero-populated fish/benthic, sparse, size-based `within=mean`, summary/no-subject, nodata, sentinels, taxonomy) locally and iterate until satisfied.

### Phase 6c — Upload Gating & Opt-In Production Preview (Human Review Gate 3)
- When `featureFlags.dataTablesV2Admin` is enabled on a project:
  - Newly uploaded tables start at `derived_product_version = 0` with a clear *"Needs configuration — hidden from map users"* badge and open directly into `DataTableConfigModal`.
  - Existing `derived_product_version = 1` tables offer *"Upgrade / Configure (v2)"* into `DataTableConfigModal`.
  - Admin *"Download original CSV"* uses `originalCsvUrl` from `overlayDataTablePlugin.ts` (hidden/disabled when `source_csv_filename` is null on legacy tables that predate CSV retention).
- Enable `dataTablesV2Admin` on a scratch/staging production project first (leaving California's flag **off** until Phase 7 cut-over) to verify production Lambda cold starts, `/tmp` caching, and UI responsiveness with real R2 latency.

### Manual Smoke Test — Phase 6
- Run `npm run lint` in `packages/client` and check zero untranslated i18n strings.
- Confirm with `dataTablesV2Admin` **disabled**: the Tables tab, upload flow, and legacy v1 modals behave 100% identically to before (no interference with lab demos).
- In the browser on local California (`http://localhost:3000/california/admin/data`) with `dataTablesV2Admin` **enabled**:
  - Upload a fresh CSV: verify it lands with `derived_product_version = 0`, shows the *"Needs configuration"* badge, is hidden on the map, and downloading the original CSV yields the exact uploaded filename.
  - Open `DataTableConfigModal` on **Fish Transects v2** and **Benthic Swath**:
    - Confirm the Preview tab renders the drop funnel, the all-sites timeline histogram, and the N–S Site × Time block diagram aligned on the same x-axis.
    - Switch the Site × Time matrix to **Checklist size**: confirm **Benthic Swath** displays clear north-to-south program bands (`97–124` species) while **Fish Transects v2** displays a flat uniform `155` alongside the plain-language `UNIFORM_SUBJECT_CHECKLIST` and `SUBJECTS_NEVER_OBSERVED` advisories.
    - Open the **Species / Subject Checklists** panel on **Fish Transects v2**: confirm `NO_ORG`, `HSTE`, `AHEX`, and `PANINT` appear under *"Never observed"* and regional taxa like `SUMB` visually show statewide surveyed range vs. Southern CA observed range on the geographic range bar, with zero internal SeaSketch jargon visible in the UI.
    - Toggle an exclusion rule (e.g. `campus = 'UCSB'`) and confirm the preview updates in ~1–2 s showing the rule's matched-row drop and updated block diagram without creating a background job or writing to `v2/`.
    - Switch timeline resolution (e.g. `year` → `month`) and confirm empty months appear as explicit gaps rather than collapsing.
    - Check empty-survey code candidates (`NO_ORG` with sample notes), add/edit a rule, and click Save: confirm one background job runs, compiles `v2/`, and transitions the table to `derived_product_version = 2` (visible on the map).
  - Test uploading a taxon CSV, then editing an exclusion rule and clicking Save: confirm organism enrichment persists from `taxon-source.parquet` without re-uploading the taxon CSV, and clearing the taxon DB works cleanly.

---

## Phase 7 — California Migration & Production Rollout

*Prerequisite: Phase 6c personally signed off, so the lab can immediately edit any migrated table in the new unified modal.*

*Goal: migrate all 32 California tables (localhost first, then production) with fresh v1→v2 translation, primary-source verification, and zero disruption to ongoing lab demos.*

1. **Automated migration job (`migrateDataTableToV2` in `graphile-worker`):**
   - Selects target rows with `derived_product_version = 1` (skipping `0` and `2`).
   - **Fresh v1 → v2 translation at run time:** reads the row's *current* live v1 columns (`coverage_mode`, `effort_marker_values`, `excluded_values`, `within_replicate_operations`, `temporal`, `nodata_values`, `organism`, `source_parquet_remote`) and records `updated_at` for optimistic concurrency — if a lab member saves a v1 edit while the job is compiling, the job aborts cleanly instead of clobbering their change.
   - Seeds `taxon/taxon-source.parquet` for tables with organism configs (using the Phase 0 taxon manifest for class-CSV tables like Kelp Forest, or existing `organism-catalog.parquet` / observation columns).
   - Runs `compileV2`, verifies `v2/{rev}/diagnostics.json` has zero blocking errors, and atomically writes the translated v2 config + `derived_product_version = 2`, `derived_product_revision = 1`, and `derived_product_remote`.
2. **Pre-cutover lab / PI review & local dry-run (all 32 tables):**
   - Run `migrateDataTableToV2` across all 32 local tables.
   - Run the Phase 0 parity script comparing `{tablePath}/v2/{rev}/query` against the DuckDB primary-source oracle (investigating every v1 vs v2 diff against `source.parquet` per the primary-source rule).
   - Confirm zero active California tables change across-replicate semantics (all 32 active tables already evaluate to `mean` today; the leftover `sum`/`max` values in `visualization_ops` on `replicates`-mode tables and `across_replicate_operations` on `simple`-mode Reef Check Fish are currently ignored by `resolveDataTableVisualizationSettings`).
   - Agent-assisted QA audit across all 32 `v2/{rev}/diagnostics.json` files: check flagged sentinel candidates, unmatched join keys, unknown taxa, and Site × Time matrices.
3. **Production rollout (`https://www.seasketch.org/california`):**
   - Coordinate a brief migration window with the lab (no concurrent edits to the target layers during the window) and enable `featureFlags.dataTablesV2Admin` on California so the lab immediately has the new unified modal to edit migrated tables.
   - **Canary batch (selective publish only):** Migrate **Fish Transects v2**, **Benthic Swath**, and **Benthic Point Contact** on draft → inspect Preview tab & `diagnostics.json` → verify map queries ("All fish", "All rockfish", `SPUL + sex=MALE`, `STRPURAD`, QA/QC modal) → publish **only those layers** via `publish_table_of_contents_items` (never full-project `publish_table_of_contents`, so any unrelated draft work by the lab is untouched).
   - **Remaining batch (selective publish only):** Run `migrateDataTableToV2` on the remaining 29 California tables (plus any newly uploaded tables added by the lab since Phase 0) → run agent-assisted `diagnostics.json` QA pass on draft → publish migrated layers selectively via `publish_table_of_contents_items`.
   - **Soak period (1–2 weeks):** Monitor Cloudflare Worker latency/errors and Lambda logs. Any single table can roll back instantly (`UPDATE overlay_data_tables SET derived_product_version = 1 WHERE id = …`) while v1 artifacts remain in place.

### California Production Configuration Updates (Post-Audit Rollout Notes)

During local California verification (see [independent-oracle-audit.md](independent-oracle-audit.md)), we applied and verified the following v2 configuration corrections across the California monitoring tables. **Apply these same config updates on production (`https://www.seasketch.org/california`) when migrating/publishing to v2** (via `DataTableConfigModal` or a scripted `save_overlay_data_table_v2_config` pass):

| # | Monitoring Layer / Table | Exact Config Changes to Apply in Production | Reason / Verified Impact |
|---|---|---|---|
| **#2** | Bull Kelp — Observed Species | Add `"Presence"` to `observation_detail_columns`. | Keeps per-species presence flag off `events.parquet` (`3,973 → 2,880` events). |
| **#5** | Estuaries — Fish Length (Seine) | Remove `"replicate"` from `additional_replicate_identifiers` and add `"replicate"` to `observation_detail_columns`; set `zero_population_mode = "filtered_subjects_only"`. | `replicate` is the individual fish index (`1..36` + 961 `-88` nodata rows), not the seine haul (`netreplicate` is the haul). Eliminates `NODATA_MATCHED_KEY_COLUMN` on `replicate` and collapses `events` from `7,812 → 1,011` hauls. |
| **#6** | Estuaries — Sediment Chemistry | Add `"qualifier"` to `observation_detail_columns`. | Keeps per-analyte lab flag off `events.parquet` (`376 → 283` events). |
| **#7** | Estuaries — Vegetative Cover | Add `"percentcovercode"` and `"daubenmiremidpoint"` to `observation_detail_columns` (with `"live_dead"`); add `"live_dead"` to `required_filter_columns` (`["scientificname", "live_dead"]`). Recompile with fixed numeric exclusion (`estimatedcover IN ("-88")`). | Drops all `1,533` `-88.0` rows (`CC-MCS` *Salicornia pacifica* fixed `4.32% → 34.14%`), shrinks events `9,233 → 2,854`, and prevents summing `Live + Dead > 100%`. |
| **#8** | Hook-and-Line (Individual Sites) — Fishing Effort | Set `additional_replicate_identifiers = ["ID_Cell_per_Trip"]`; set `zero_population_mode = "filtered_subjects_only"`. | `ID_Cell_per_Trip` is CCFRP's unique trip key. Prevents summing two CPUE rates on `BH26` (`2023-09-12`, +33% bug) and `PC10` (`2018-10-09`) and aligns with `#9`. |
| **#9** | Hook-and-Line (MPA & Reference) — Fishing Effort | Set `additional_replicate_identifiers = ["Grid_Cell_ID", "ID_Cell_per_Trip"]`. | Fixes the +33% rate-summing bug on `BH26` (`1.495 → 1.121`, `n = 4`, matching `#8`). |
| **#11** | Kelp Forest — Benthic Point Contact | Add exclusion rule: `classcode IN ("DELETE")`. | Removes `4,165` VRG zero-only QA artifact rows from species list. |
| **#12** | Kelp Forest — Benthic Swath | Add exclusion rule: `classcode IN ("DELETE")`. | Removes `4,166` VRG zero-only QA artifact rows from species list. |
| **#13** | Kelp Forest — Fish Transects | Change `temporal.mapping.sourceColumns` from `year` → `survey_year` (`{ kind: "instant", column: "survey_year", format: "year" }`); add `sentinel_rules`: `classcode = "NO_ORG"` (`effect: "zero"`). **Leave `level` and `required_filter_columns` unchanged** (one transect can have multiple divers across levels). | Separates 156 early-year completion dives belonging to the prior `survey_year` (`40,795 → 40,943` true annual transects; fixes up to 2.0× inflation, e.g. `SCAI_LOVERS_COVE` `SPUL` `6.667 → 3.333`) and hides `NO_ORG` from species pickers. |
| **#14** | Kelp Forest — Fish Transects (old) | Change `temporal` from `(year, month, day)` → `survey_year` (`{ kind: "instant", column: "survey_year", format: "year" }`, `nativeResolution: "year"`). **Leave `level` and `required_filter_columns` unchanged.** | Stops splitting 1,860 multi-day `CAN`/`BOT` passes of the same `survey_year` into separate zero-filled transects (`40,726 → 38,882` annual transects). |
| **#15** | Kelp Forest — Invertebrate Size | Add `"disease"` to `observation_detail_columns`. | Keeps per-individual disease attribute off `events.parquet` (`3,685 → 3,630` events). |
| **#18** | Reef Check — Fish | Set `visualization_columns = ["MeanDens60m"]` (drop missing `"Amount"`); `additional_replicate_identifiers = []` (drop missing `"Transect"`); `observation_detail_columns = ["Transect_n"]` (drop missing `"Sex_Age"`, `"Size_category"`, `"Size_max_cm"`, `"Size_min_cm"`); `zero_population_mode = "filtered_subjects_only"`; remove `"Transect"` from `hidden_filter_columns`. | Eliminates 82 bogus OR/WA zero sites for `Black Perch` (`Macklyn Cove` `0.0417 → 0.0625`, restoring 100% Phase 0 baseline parity), stops fabricating 1,699 Southern/Central CA zeros for `Yelloweye Rockfish`, and resolves all `MISSING_CONFIGURED_COLUMNS` warnings (`2,133 → 1,961` visits). |
| **#19** | Reef Check — Invertebrates | Set `additional_replicate_identifiers = []` (drop missing `"Transect"`); `observation_detail_columns = []` (drop missing `"Size"`); `zero_population_mode = "filtered_subjects_only"`; remove `"Transect"` from `hidden_filter_columns`. | Respects regional checklists (`23–33` of 50 species/visit) and clears `MISSING_CONFIGURED_COLUMNS`. |
| **#20** | Reef Check — Kelp | Set `subject_column = "Classcode"`; `zero_population_mode = "filtered_subjects_only"`. | Restores species-level replicate aggregation with regional checklists (`5–13` of 19 species/visit). |
| **#21** | Reef Check — Uniform Point Contact | Set `visualization_columns = ["Mean_percent"]` (drop missing `"Amount"`); `additional_replicate_identifiers = []` (drop missing `"Transect"`); `observation_detail_columns = ["Transect_n"]`; `zero_population_mode = "filtered_subjects_only"`; remove `"Transect"` from `hidden_filter_columns`. | Respects regional checklists (`17–30` of 33 species/visit), fixes 2 split visits (`1,968 → 1,966`), and clears `MISSING_CONFIGURED_COLUMNS`. |
| **#22** | Reef Check — Urchin Size | Set `required_filter_columns = ["Classcode", "Size_cm"]` (replace missing `"Size_bin_cm"`); `observation_detail_columns = ["Size_cm"]`. | Fixes broken required filter, keeps `events.parquet` at `509` site-date visits (down from `5,324`), and restores `Crystal Cove` Red Urchin (`20.48 → 256.0`). |
| **#26** | Rocky Intertidal LTM — Percent Cover | Set `required_filter_columns = ["species_code", "target_assemblage"]` (keep `zero_population_mode = "filtered_subjects_only"` and `additional_replicate_identifiers = ["target_assemblage"]`). | Matches MARINe's official interactive tool (`marinedb.ucsc.edu`) on **417 / 417** tested seasons to `< 0.01%` (e.g. `HOP` `mytilus`/`MYTCAL` = `85.24%`, `BML` = `93.60%`), preventing the 3×–6.7× unfiltered dilution across non-target plot types. |
| **#28** | Sandy Beach — Birds | Change `temporal.mapping.sourceColumns.year` from `"survey_year"` → `"year"`. | Aligns year column with calendar `month_num` (and compiler fixes collapse `events`/`replicates` from `4,717 → 648`, restoring `Read` `WeGu` `9.18 → 68.33`). |
| **#29** | Sandy Beach — Kelp | Confirm `exclusion_rules = []` (already removed in production on 2026-12-11; synced locally). | Compiler fixes collapse `events`/`replicates` from `1,246 → 769`, restoring `Asil` `luetkeana` (`219.44 → 456.44`, `n = 25`). |
| **#32** | Sandy Beach — Fish (Seine) | Set `exclusion_rules = []` (remove copy-pasted `month IN ("Aug","Dec","Feb","Jan")` on `BIGINT` column — August is the #1 peak sampling month); switch `subject_column = "species_code"`, `required_filter_columns = ["species_code"]`, swap `"species_code"` ↔ `"scientificname_accepted"` in `hidden_filter_columns`, update `organism.column = "species_code"` (`valueKind = "code"`), and add `sentinel_rules`: `species_code = "NOSP"` (`effect: "zero"`). | Clears `EXCLUSION_TYPE_MISMATCH`, classifies all `637` `NOSP` empty-haul rows (including 7 erroneous `count=1` rows) as zero sentinels, and makes 99 previously `NULL`-scientific-name real fish observations filterable. |
| **#16, #27, #31** | Mid-Depth Biomass, LTM Sea Stars, Sandy Beach BRUVs | No config change required — **recompile under updated v2 compiler**. | Compiler fixes collapse `#16` (`1,813 → 158` events/reps), `#27` (`2,186 → 2,104` reps, fixing pooled queries while keeping MARINe-exact `ESP` `PISOCH = 112.46`), and `#31` (`5,311 → 1,543` events). |

**Open protocol / source-data items to confirm with PIs (not altered automatically):**
- **#15 Kelp Forest — Invertebrate Size:** Size-frequency table (`count > 1` on 36.9% of rows); unweighted `AVG(size)` biases ochre sea star (`PISOCH`) by `+4.80 cm` (`+22.5%`). Needs either count-expanded ingest or a `weightColumn` feature before publishing mean sizes.
- **#7 Estuaries — Vegetative Cover:** `345 / 3,077` plots (`11.2%`, all `within_elevation`) recorded only Daubenmire classes (`estimatedcover = -88`, `daubenmiremidpoint` 100% populated). Confirm with CalEMP leads whether to expose `daubenmiremidpoint` alongside or instead of `estimatedcover`.
- **#28 / #29 / #30 Sandy Beach:** Production removed the `Aug/Dec/Feb/Jan` month exclusion on `#29 Kelp` (Dec 11) while keeping it on `#28 Birds` and `#30 Visitors`; confirm whether all three should match.
- **#1 / #2 / #3 Bull Kelp & #4 Estuaries Fish & #16 Mid-Depth Biomass & #27 LTM Sea Stars:** Review `'L'`/`'R'` split-half weighting and `HABITAT`/`Substrate` omissions (`#1`/`#3`), post-2017 `WS1` & 2022 duplicates (`#2`), `stationno = -88` (`#4`/`#5`), 9 typo-duplicated biomass rows (`#16`), and MARINe's cross-site comparability disclaimer (`#27`).

### Manual Smoke Test — Phase 7
- Local dry-run: confirm `SELECT derived_product_version, count(*) FROM overlay_data_tables WHERE project_id = 4 AND deleted_at IS NULL GROUP BY 1` shows all 32 active tables at `2`, and parity harness passes against primary-source DuckDB oracles with zero unexplained discrepancies.
- Production canary (`https://www.seasketch.org/california`):
  - Verify Fish Transects v2 "All fish" and "All rockfish" load in <500 ms end-to-end (no timeouts), Benthic Swath `STRPURAD` and Fish Transects `SPUL + sex=MALE` match primary-source oracle values, and QA/QC "Rows behind this value" matches map tooltips.
  - Spot-check 5+ additional migrated tables across different monitoring protocols (Estuaries, Rocky Intertidal, Hook-and-Line, Human Activities, Reef Check) in both the map UI and the admin Preview tab.
  - Confirm `SELECT count(*) FROM overlay_data_tables WHERE deleted_at IS NULL AND derived_product_version = 1` is `0` across production before scheduling Phase 8.

---

## Phase 8 — Legacy v1 Cleanup & Teardown

*Prerequisite: `0` active tables at `derived_product_version = 1` in production and soak period complete with no rollbacks.*

1. **Database cleanup (`packages/api/migrations/current.sql`):**
   - Drop legacy v1 columns from `overlay_data_tables` (`calculation_mode`, `visualization_ops`, `within_replicate_operations`, `across_replicate_operations`, `coverage_mode`, `coverage_remote`, `effort_marker_values`, `excluded_values`, `parquet_remote`, `parquet_url`, `column_stats_remote`).
   - Drop legacy v1 SQL functions (`set_overlay_data_table_visualization_settings`, `create_overlay_data_table_coverage_upload`, `complete_overlay_data_table_coverage`, legacy v1 `create_overlay_data_table_reprocess` overloads, superseded single-purpose update functions).
   - Update `_publish_copy_draft_toc_item`, `copy_table_of_contents_item_recursive`, `_publishable_data_tables`, and `complete_overlay_data_table_upload` to remove dropped columns.
   - Update `derived_product_version` constraint if desired (`CHECK (derived_product_version = 0 OR derived_product_version >= 2)`).
2. **Cloudflare Worker (`packages/pmtiles-server`):**
   - Delete legacy `{tablePath}/query`, `/temporal-preview`, `/nodata-preview`, `/coverage-preview`, `dataTables/engine/replicates.ts`, `dataTables/coverageCache.ts`, and v1 flat-parquet `execute.ts` + v1 tests.
   - Keep `{tablePath}/v2/{rev}/query` as the canonical path (so a future `{tablePath}/v3/{rev}/query` adds cleanly without renaming).
3. **Lambda handler (`packages/data-tables-handler`):**
   - Remove legacy v1 flat `data.parquet` clustering, nodata, and coverage reprocess code paths.
4. **Client & shared packages (`packages/client`, `packages/geostats-types`, `packages/data-tables`):**
   - Delete legacy v1 modals (`DataTableTemporalEditor`, `DataTableNodataEditor`, `DataTableCalculationMode`, `DataTableSubjectSettings`, old organism modal), v1 branching in `DataTableQueryManager` / `dataTableQueryApi`, `sourceCsvUrlFromParquetUrl` (replaced by `originalCsvUrl`), the temporary `featureFlags.dataTablesV2Admin` gate, and legacy GraphQL fragments/mutations.
   - Move remaining Data-Tables-only modules (`nodata.ts`, `organism.ts`) from `@seasketch/geostats-types` into `@seasketch/data-tables` and remove `dataTableCoverage.ts` + `dataTableCoverage.schema.json`.
5. **R2 garbage collection:**
   - Run a one-time cleanup script to delete unreferenced legacy `dataTables/{uploadId}/data.parquet` and `coverage.json` objects from R2 (preserving `source.parquet`, `original.csv`, `taxon/taxon-source.parquet`, and active `v2/{rev}/` prefixes).

### Manual Smoke Test — Phase 8
- Run `npm run build`, `npm run db:drift`, `packages/pmtiles-server` tests, `packages/data-tables-handler` tests, `@seasketch/data-tables` tests, and `packages/client` tests + lint; confirm all pass with zero references to deleted v1 columns/routes.
- Verify legacy `{tablePath}/query`, `/temporal-preview`, `/nodata-preview`, and `/coverage-preview` return 404 while `{tablePath}/v2/{rev}/query` and `/orgQuery` serve all California layers normally.
- On production (and local), open 3+ monitoring layers on the map, run filter + timeslider + QA/QC modal checks, open the unified admin config modal, trigger a preview and a Save recompile, publish a draft change, and download an original CSV to confirm the entire lifecycle works cleanly post-teardown.
- Archive or delete the temporary `data-tables-v2-smoke-artifacts` branch once no longer needed.
