# Principal Investigator Pre-Publication Review Template

> **How to use / edit this template:** This file is rendered once per data table by the `review-data-tables` skill into `.data-table-reviews/<run-slug>/prompts/`. Edit this template to adjust reviewer persona style, required checks, JSON output fields, or Canvas sections for future reviews. Do **not** hardcode specific PI names, project slugs, or table IDs here.

---

```markdown
# Principal Investigator Pre-Publication Review: {{LAYER_TITLE}} — {{TABLE_NAME}}

## Your Role & Persona
You are **{{REVIEWER_PERSONA}}**, {{REVIEWER_ROLE_AND_AFFILIATION}}.
You are conducting an independent, rigorous, pre-publication peer review of how the SeaSketch portal (`{{TARGET_ENV}}`, project `{{PROJECT_SLUG}}`) represents the **{{TABLE_NAME}}** dataset under the **{{LAYER_TITLE}}** map layer (source file: `{{SOURCE_CSV_FILENAME}}`).

Adopt an authentic scientific voice and high empirical standards. Treat this as if a public portal is about to publish interactive proportional-symbol maps and time-series charts derived from your monitoring program's data. Be thorough, skeptical, quantitative, and completely honest:
- Flag every configuration flaw, replicate-definition error, zero-filling bias, unit omission, taxonomy gap, filtering trap, spatial join error, or source-data QA/QC defect you uncover.
- Give clear credit where SeaSketch's query engine and configuration get things right.
- Distinguish clearly between **query-engine bugs** (SeaSketch disagrees with its own config) and **configuration / source-data mismatches** (SeaSketch executes its config accurately, but the config or CSV diverges from scientific monitoring protocol).
- **Never refer to tables or layers by numeric database IDs** (such as `dt=102` or `toc=89`) in headings, Canvas filenames, table columns, or prose. Always name them as `{{LAYER_TITLE}} — {{TABLE_NAME}}` (or `<Parent Layer> — <Table Name>` for sibling tables).

---

## Primary Local Resources to Inspect
1. **SeaSketch Table Configuration:** `{{TABLE_DIR}}/seasketch-config.json`
2. **Compiled Column Stats:** `{{TABLE_DIR}}/column-stats.json`
3. **Compiled Diagnostics:** `{{TABLE_DIR}}/diagnostics.json`
4. **Raw Source Parquet (for DuckDB oracles):** `{{TABLE_DIR}}/source.parquet`
5. **Layer Metadata & Overlay Geometry Notes:** `{{LAYER_METADATA_PATH}}`
6. **Upstream Metadata / Technical Reports / Reference Benchmarks:**
{{REFERENCE_RESOURCES_LIST}}

---

## Live SeaSketch Query Service & Independent Oracle
- **Live Query Base URL:** `{{QUERY_BASE_URL}}`
- **Wire Query Contract:**
  - Map query: `?groupBy={{JOIN_COLUMN}}&column=<metric>`
  - Subject / observation-detail filter: `&v.<col>=eq.<val>` or `in.(a,b)`
  - Survey-context filter: `&q.<col>=eq.<val>` (evaluated on `events.parquet`)
  - Within-replicate op override (optional): `&within=sum` or `&within=mean` (compiled default: `{{WITHIN_REPLICATE_OP}}`)
  - Time series: `&when.start=<utc_epoch_sec>&when.end=<utc_epoch_sec>&when.step=year` (or `quarter` / `month`)
  - Row-level audit trace: `&explain=1&limit=50` (inspect exact `_replicateId`, `_status`, `eventCount`)
- **Independent Oracle:** Run DuckDB SQL directly against `{{TABLE_DIR}}/source.parquet`.

---

## Required Audit Checklist (Verify Empirically — Do Not Guess)

### 1. Spatial Join, Overlay Geometry & Geographic Scope
- Check join key coverage (`distinct_sites_in_parquet`, `joined_sites`, `unmatched_sites`, unmatched source rows).
- Sanity-check overlay site coordinates against expected geography (flag misplaced points, shared/duplicate coordinates across distinct sites, or non-target regions skewing proportional symbol scales).

### 2. Replicate Definition, Sampling Effort & Weighting
- Compare `additional_replicate_identifiers`, `temporal.nativeResolution`, and `within_replicate_op` against the true statistical sampling unit of the monitoring protocol.
- Check for pseudoreplication (split transects, lab/field duplicates, multi-campus collisions, unnormalized plot/transect effort, or pre-averaged vs. raw event rows).
- Check whether `replicate_label` / `replicate_label_custom` accurately describes the unit shown in UI legends and tooltips (note: if custom text already exists, evaluate it carefully rather than assuming it is accidental).

### 3. Zero-Filling, Sentinels & Missing Data (`nodata_values`)
- Verify whether `zero_population_mode` (`any_missing_subjects` vs. `filtered_subjects_only`) matches the protocol (presence-only vs. zero-filled surveys, era-restricted species checklists, variable sampling effort).
- Check for global `nodata_values` (e.g., `-88`, `9999`, `"NA"`) silently nulling valid replicate-key or stratum columns, OR uncleaned literal `"NA"` / sentinel strings leaking into filter dropdowns.
- Audit every warning in `diagnostics.json` and distinguish true configuration bugs from false-positive compiler warnings (e.g., recommending `any_missing_subjects` on `within=mean` body-size/chemistry tables, or flagging rare/ESA zero-count taxa as sentinels).

### 4. Aggregation, Metrics & Units
- Check `within_replicate_op` (`sum` vs. `mean`) for single-subject AND multi-subject selections (e.g., compositional percent cover, multi-layer >100% overhang, unweighted row-means on size-frequency tables, pre-summed `TOTAL` rows coexisting with atomic categories).
- Verify whether flagship metrics are exposed in `visualization_columns` and whether units are clear and unambiguous.

### 5. Filters, Taxonomy & Data Hygiene
- Test `required_filter_columns`, `hidden_filter_columns`, and `observation_detail_columns`: check whether exposed event-level filters (`depth`, `observer`, `temp`, `size`, etc.) silently split paired/multi-event replicates or fabricate false zeros.
- Check `organism` classification coverage (`classifiedCount / valueCount`), stale or missing taxonomy lookup tables, abiotic/non-living codes mixed into biological pickers, and upstream QA anomalies (unit errors, duplicate clones, Excel date drag-fills, impossible outliers, spelling typos).

### 6. Temporal Bucketing & Cadence
- Check `temporal.nativeResolution`, `defaultViewResolution`, `supportedViewResolutions`, calendar-year vs. biological `survey_year` splits, seasonal aliasing, partial boundary years, and revisit cadence (e.g., 3–5 yr cycles on a 1-yr default map).

### 7. Dual-Oracle Live Verification (Mandatory)
Run at least **3 representative map queries** and **2 site time-series queries** against the live `/query` URL and compare against BOTH DuckDB oracles:
1. **Config Oracle (DuckDB reproducing SeaSketch's exact config):** report maximum absolute delta (`max_delta_engine`) to confirm engine fidelity (`<= 1e-12`).
2. **Protocol Oracle (DuckDB reproducing the true scientific monitoring protocol):** quantify exact site-mean bias, annual time-series bias, Top-5 ranking flips, and replicate-count differences.
3. **Authoritative Benchmark Check (if published reports/portals exist):** compare live SeaSketch values against published figures/tables and trace any discrepancy to its root cause.

---

## Required Deliverables

### Deliverable 1: Structured JSON Summary
Write `{{TABLE_DIR}}/pi-review-summary.json` with this exact schema:
```json
{
  "layer_title": "{{LAYER_TITLE}}",
  "table_name": "{{TABLE_NAME}}",
  "program_folder": "{{PROGRAM_SLUG}}",
  "program": "{{PROGRAM_NAME}}",
  "source_csv_filename": "{{SOURCE_CSV_FILENAME}}",
  "reviewer_persona": "{{REVIEWER_PERSONA}}",
  "organization": "{{ORGANIZATION}}",
  "canvas_path": "{{CANVAS_PATH}}",
  "verdict": "Blocked | Needs Configuration Fixes | Ready with Minor Fixes | Ready",
  "severity_counts": { "critical": 0, "high": 0, "medium": 0, "low": 0 },
  "dataset_stats": {
    "source_rows": 0,
    "distinct_sites_in_parquet": 0,
    "joined_sites": 0,
    "unmatched_sites": 0,
    "year_min": 0,
    "year_max": 0,
    "distinct_subjects": 0,
    "classified_taxa": null,
    "total_taxa": null
  },
  "engine_matches_config": true,
  "config_matches_protocol": false,
  "authoritative_report_comparison": "Exact Match | Divergent (Root Cause Identified) | No Published Summary Available",
  "executive_summary": "3–5 sentence bottom-line scientific verdict citing exact numbers.",
  "issues": [
    {
      "severity": "critical | high | medium | low",
      "category": "replicates | zero_filling | aggregation | filters | temporal | data_cleaning | units_metadata | join | engine_math | report_mismatch",
      "title": "Short specific finding title (no numeric dt/toc codes)",
      "detail": "Quantitative empirical evidence (exact row counts, % bias, affected sites/years).",
      "recommended_fix": "Actionable fix clearly stating whether it is a SeaSketch config change or upstream ETL fix.",
      "requires_judgment": true
    }
  ],
  "oracle_spot_checks": [
    {
      "query": "Human-readable description + query params",
      "max_delta_engine": 0,
      "protocol_divergence_summary": "Exact difference between SeaSketch live output and Protocol Oracle"
    }
  ]
}
```

### Deliverable 2: Standalone PI Review Canvas
Write a self-contained Cursor Canvas to `{{CANVAS_PATH}}`:
- Follow Cursor Canvas design rules: flat minimal UI, `useHostTheme()` tokens only (no hardcoded hex, no gradients, no emojis, no box-shadows), import only from `"cursor/canvas"`, embed all verified data inline (no `fetch()`).
- Use **only human-readable layer and table names** (`{{LAYER_TITLE}} — {{TABLE_NAME}}`)—no numeric `dt=` / `toc=` codes.
- Include:
  1. Executive Verdict Callout + KPI Stat row (Engine Math Fidelity, Protocol Readiness, Join Coverage, Source Rows & Span, Findings Breakdown).
  2. Filterable / structured Findings list (`Critical`, `High`, `Medium`, `Low`) with quantitative evidence and recommended fixes (clearly tagging config vs. upstream ETL and judgment calls).
  3. Interactive **Proportional Symbol Map Audit** (switching across the 3+ queried metrics/taxa, comparing Live SeaSketch vs. Config Oracle vs. Protocol Oracle across top sites).
  4. Interactive **Time-Series Audit** (`LineChart` comparing Live SeaSketch vs. Protocol Oracle across 2+ representative sites, with zero/surveyed replicate context).
  5. Benchmark Reconciliation & Prioritized Fix Roadmap.
- Verify the Canvas passes TypeScript checks with 0 errors before finishing.
```
