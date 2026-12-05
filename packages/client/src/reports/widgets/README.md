# Report Widgets — Domain Conventions

## Admin Tooltip Controls

- Reuse controls from `src/reports/widgets/` (e.g., `UnitSelector.tsx`) and `src/editor/TooltipMenu.tsx` (`TooltipDropdown`, `TooltipMorePopover`) rather than inventing ad-hoc controls.
- Every widget tooltip should include a `TooltipMorePopover` that identifies the widget type (see `FeaturePresenceTable`).

## Shared Table Widgets

- Build rows with `getClassTableRows()` and resolve layer visibility from both `row.stableId` and `componentSettings.rowLinkedStableIds` via helpers in `ClassTableRows.ts`.
- Use `useCollectionSketchExpand(sketchClass, { forceAllExpanded: printing })` and `sketchContributionsForClassTableRow()` for collection breakdowns.
- Fail fast when required primary geography context is missing; never substitute a sentinel id.

## Print Mode

- `ReportUIStateContext` exposes `printing` (set on `beforeprint` and during `react-to-print` compiled/single-card print).
- Any widget hiding content behind expand/collapse, tabs, or disclosures must expand/reveal all content while `printing` is `true` so paper/PDF output is complete.

## Export Support (CSV/JSON)

- Collection-aware exporters must emit a `scope` column with at least `"collection"` (aggregate rows) and `"sketch"` (per-child-sketch rows when subject is a collection).
- **Full-stats policy**: Export all available metric payload fields even when widget UI settings hide some columns.
- Keep CSV column `key`s concise and readable; avoid leaking internal IDs unless needed for downstream joins.
- Do not add separate CSV sections per `InlineMetric`; extend the inline aggregator in `exports/exporters/inlineMetrics.export.ts`.
- CSV exports are always packaged as a zip (even for a single section).
- JSON `raw` payloads strip `__typename` and prefer friendly labels (e.g. `sourceTitle`) over internal URLs.
