# Data Tables v2 — Smoke-Test & Oracle Artifacts

This branch (`data-tables-v2-smoke-artifacts`) holds non-codebase verification artifacts for the Data Tables v2 refactor ([seasketch/next#1145](https://github.com/seasketch/next/issues/1145)) so large baselines and ad-hoc verification harnesses never pollute `master` or feature branches.

## Contents

- `california-taxon-manifest.json` — Inventory of all 32 California monitoring tables, their organism configuration, whether they used an uploaded taxon CSV (`classJoinColumn`), and whether `organism-catalog.parquet` is available for seeding `taxon/taxon-source.parquet` in Phase 7.
- `scripts/generate-taxon-manifest.mjs` — Regenerates `california-taxon-manifest.json` from the local California replica (`project_id = 4`).
- `scripts/run-oracle-baseline.ts` — Repeatable primary-source oracle + v1 comparison harness across 15 queries spanning 10 representative California table archetypes. Computes ground-truth values directly from each table's `source.parquet` using DuckDB and compares them side-by-side against `packages/pmtiles-server`'s live v1 query engine on `data.parquet`.
- `baselines/california-oracle-baselines.json` — Machine-readable ground-truth DuckDB oracle results and v1 outputs for parity checking against v2 in Phases 4 and 7.
- `baselines/v1-vs-oracle-report.md` — Human-readable summary of v1 latencies and every pre-existing v1 vs primary-source discrepancy discovered in Phase 0.

## Running Against Local California

From the `@seasketch/next` workspace root (with `seasketch_db` running and `.data/wrangler` populated):

```bash
node /path/to/worktree/scripts/generate-taxon-manifest.mjs
npx --workspace @seasketch/pmtiles-server tsx /path/to/worktree/scripts/run-oracle-baseline.ts
```

## Primary-Source Oracle Rule

Whenever v1 and v2 disagree during parity testing, **never assume v1 is right**. Check the DuckDB primary-source oracle output in `baselines/california-oracle-baselines.json` (derived directly from `source.parquet`), verify the domain semantics, and escalate any genuine ambiguity.
