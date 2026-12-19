---
name: review-data-tables
description: >
  Conduct an independent Principal Investigator (PI) pre-publication scientific
  and statistical review of one or more SeaSketch overlay data tables from any
  SeaSketch project URL (localhost, staging, or production). Use when auditing
  overlay data table configurations, verifying proportional symbol map and
  time-series query outputs against raw source Parquet files via DuckDB
  oracles, checking upstream metadata/taxonomy freshness, or generating PI
  review Canvases and a Master Review Canvas.
---

# Reviewing SeaSketch Overlay Data Tables

Audit any subset of SeaSketch overlay data tables—from a single table to an entire monitoring portal—from **localhost, staging, or production**, verifying both query-engine fidelity and scientific protocol compliance, and synthesizing findings into interactive Canvases.

All run artifacts (configs, Parquet copies, upstream metadata, rendered prompts, summary JSONs) MUST be stored inside the gitignored directory `.data-table-reviews/<run-slug>/` so raw monitoring data and external PI names are never committed to the repository.

## Supporting Files

- Editable generic reviewer prompt template: [pi-prompt-template.md](pi-prompt-template.md)
- Empirical failure modes, DuckDB oracle patterns, and read-only data access: [lessons-and-checklist.md](lessons-and-checklist.md)

Read both files before running a review.

---

## Non-Negotiable Guardrails

1. **Read-only audit only.** This workflow only inspects, queries, analyzes, and summarizes findings. Do not modify SeaSketch data, configs, taxonomy tables, or source files as part of a review.
2. **Human-readable names everywhere — never raw IDs.** Never use numeric database IDs (`dt-102`, `dt=84`, `toc=89`) in Canvas filenames, table columns, headings, or prose. Always identify tables as `<Parent Layer> — <Table Name>` (include the parent layer whenever multiple layers share a table name like `Percent Cover` or `Fishing Effort`). Name Canvases `pi-review-<layer-slug>-<table-slug>.canvas.tsx`.
3. **Keep review artifacts out of git.** Store every downloaded dataset, EML XML, PDF, rendered prompt, and JSON summary under `.data-table-reviews/<run-slug>/`. Never write specific PI names into tracked repository files.

---

## End-to-End Workflow

### Step 1: Parse Scope & Target Environment

Determine from the user's request:
- **Target environment & project slug:**
  - Localhost URL (e.g., `http://localhost:3000/<slug>/...`) → GraphQL `http://localhost:3857/graphql`, local data-tables worker `http://localhost:8788`, local DB `postgres://postgres:password@localhost:54321/seasketch` (read-only inspection only).
  - Production / staging URL (e.g., `https://seasketch.org/<slug>/...`) → use the remote GraphQL endpoint (`https://api.seasketch.org/graphql` or environment equivalent) and remote public/signed R2 URLs. For draft/private layers, read the Auth0 bearer token from the signed-in browser tab's `localStorage` (`@@auth0spajs@@` entry with `body.access_token` set) and send `Authorization: Bearer <token>` + `x-ss-slug: <slug>`. Never print or write tokens to disk.
- **Scope (`1` to `N` tables):** a single table, a specific layer/folder, or every overlay data table in a project (draft or published—ask or default to draft when reviewing an admin URL, published when reviewing a public URL).
- **Run directory:** create `.data-table-reviews/<project-slug>-<YYYY-MM-DD>/` with subfolders `<program-or-layer-slug>/tables/<layer-slug>-<table-slug>/` and `prompts/`.

### Step 2: Inventory Tables & Gather Local Artifacts

For each target table, collect into its table folder:
1. **`seasketch-config.json`:** full `overlayDataTable` config (`name`, `description`, `visualizationColumns`, `subjectColumn`, `observationDetailColumns`, `additionalReplicateIdentifiers`, `replicateLabel`, `replicateLabelCustom`, `withinReplicateOp`, `zeroPopulationMode`, `sentinelRules`, `exclusionRules`, `nodataValues`, `temporal`, `hiddenFilterColumns`, `requiredFilterColumns`, `filterColumnLabels`, `organism`, `taxonSourceFilename`, `derivedProductRevision`, `taxonProductRevision`, plus parent layer title, attribution, metadata, and overlay feature count/coordinates).
2. **Compiled table artifacts** (from local R2 or remote public/signed URLs):
   - `column-stats.json`
   - `diagnostics.json`
   - `source.parquet` (required for independent DuckDB oracle queries)
   - Base **live query URL** for the table's compiled revision, for spot-checking proportional symbol maps, time series, and `explain=1` row traces.
3. **Authoritative external context** (stored in `<program-or-layer-slug>/`):
   - Follow DOI / data-repository links from layer metadata (DataONE EML XML, EDI, OBIS, agency portals).
   - **Check upstream freshness FIRST** before reviewing: inspect obsolescence chains / version history and latest taxonomy lookup tables so reviewers know immediately whether the table is current or lagging upstream (and don't report already-resolved upstream issues as current).
   - Download or note key technical reports / published summary benchmarks if referenced by the layer metadata or user.
   - Check overlay site geometry sanity (coordinate bounding boxes, distance from coastline/expected region, matched vs. unmatched join keys).

### Step 3: Render Editable PI Prompts & Run Reviews

1. Read [pi-prompt-template.md](pi-prompt-template.md) and render one prompt per table into `.data-table-reviews/<run-slug>/prompts/<layer-slug>-<table-slug>.md`, filling all `{{PLACEHOLDER}}` variables:
   - Infer the domain specialist persona from the dataset's metadata/institution (either the named lead scientist/program if reviewing real external monitoring data, or a generic domain-expert PI role if unpublished/internal).
   - Include exact paths to the local `seasketch-config.json`, `column-stats.json`, `diagnostics.json`, `source.parquet`, upstream metadata summaries, and the live `/query` URL.
2. **Scale execution to table count:**
   - **1–3 tables:** execute thoroughly inline or with parallel `generalPurpose` subagents; produce one PI Review Canvas per table (`pi-review-<layer-slug>-<table-slug>.canvas.tsx`) + `pi-review-summary.json`.
   - **4+ tables:** spawn parallel `generalPurpose` subagents (batch 4–6 at a time to keep local services responsive). Require every subagent to return:
     - `pi-review-summary.json` (conforming to the schema in [pi-prompt-template.md](pi-prompt-template.md)),
     - Individual PI Review Canvas at `/Users/<user>/.cursor/projects/<workspace>/canvases/pi-review-<layer-slug>-<table-slug>.canvas.tsx` (passing Canvas TypeScript check with 0 errors).
3. Every single table audit MUST perform the **Dual-Oracle Verification** documented in [lessons-and-checklist.md](lessons-and-checklist.md):
   - **Config Oracle (DuckDB vs. live `/query`):** proves whether SeaSketch's query engine matches its compiled config to floating-point precision (`<= 1e-12`).
   - **Protocol Oracle (DuckDB vs. live `/query`):** measures the real scientific distortion caused by config or source-data issues (exact % bias, ranking flips, false zeros, inflated replicate counts).

### Step 4: Synthesize Master Review (When Reviewing 2+ Tables)

1. Aggregate all `pi-review-summary.json` files into `.data-table-reviews/<run-slug>/master-review-summary.json`.
2. Author a flat, clean Master Review Canvas (`/Users/<user>/.cursor/projects/<workspace>/canvases/<project-slug>-master-review.canvas.tsx`) following the Cursor Canvas skill:
   - Verdict & severity rollup (Blocked / Needs Configuration Fixes / Ready with Minor Fixes / Ready; Critical / High / Medium / Low).
   - Upstream freshness & taxonomy coverage status.
   - **Systemic cross-cutting themes** (clustering repeated defects across tables so reviewers can see broader patterns).
   - Filterable **Master Scorecard** (leading with **Layer / Data Table** — never numeric IDs — with `Open Canvas` links to every individual PI Canvas).
   - Complete **Critical Issues** pre-publication blockers table.
   - **Benchmark Reconciliation** table (comparing live query outputs against any published reports/portals).
   - **Prioritized Summary of Recommendations** grouped by severity and impact.
3. Type-check every generated `.canvas.tsx` file against the Canvas SDK and confirm 0 TypeScript errors.
