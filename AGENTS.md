# SeaSketch Next

- Put branch DB schema changes in `packages/api/migrations/current.sql`. Never run `db:commit` or edit `packages/api/migrations/committed/` unless explicitly asked immediately before merging to `master`.
- Never hand-edit generated files: `packages/api/schema.sql`, `packages/client/src/generated/*`, `packages/client/src/lang/*`.
- Run `npm run check:invariants` after schema, report widget, type-guard, client GraphQL, data-table, or subdivision-worker changes.
- Data Tables UI terminology: `packages/client/src/dataLayers/DATA_TABLES_GLOSSARY.md`.
- Local dev stack: `npm run bootstrap`, `npm run build`, `npm run setup`, `npm run dev` (leave `E2E_TEST_MODE` unset).
