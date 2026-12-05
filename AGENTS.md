# SeaSketch Next

## Workflow guardrails

- Put branch schema changes in `packages/api/migrations/current.sql`. Never run `db:commit` or edit `packages/api/migrations/committed/` unless explicitly asked immediately before merging to `master`.
- Never hand-edit generated files: `packages/api/schema.sql`, `packages/client/src/generated/*`, `packages/client/src/lang/*`.
- Run `npm run check:invariants` after schema, report widget, type-guard, client GraphQL, data-table, or subdivision-worker changes.
- Local dev stack: `npm run bootstrap`, `npm run build`, `npm run setup`, `npm run dev` (leave `E2E_TEST_MODE` unset). Logs: `npm run logs -- <service>`; status: `npm run status`.
- E2E suites: `npm run e2e:smoke`, `npm run e2e:enduser`, `npm run e2e:admin`.

## Domain references (open only when relevant)

- Report widgets (print mode, export contracts, tooltip UX): `packages/client/src/reports/widgets/README.md`
- Data tables UI/copy vocabulary: `packages/client/src/dataLayers/DATA_TABLES_GLOSSARY.md`
- Replicating production project data locally: `.agents/skills/replicate-production-data/SKILL.md`
- Golden snapshot fixtures: `.agents/skills/golden-snapshot/SKILL.md`
- Data library template IDs: `.agents/skills/data-library/SKILL.md`
- GraphQL/DB schema drift triage: `.agents/skills/db-drift/SKILL.md`
