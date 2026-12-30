import { describe, expect, it } from "@jest/globals";
import {
  OverlayDataTableDetailsFragment,
  OverlayDataTableWithinReplicateOp,
  OverlayDataTableZeroPopulationMode,
} from "../../../../generated/graphql";
import { emptyDataTableTemporalForm } from "../dataTableTemporalForm";
import {
  draftToPreviewConfig,
  draftToSaveInput,
  extractPendingDraftFromJob,
  hasDraftChanges,
  initDraftFromTable,
  pluralUnitLabel,
  shortPluralUnitLabel,
  shortSingularUnitLabel,
  singularUnitLabel,
  temporalFromForm,
  unfinishedRules,
} from "./draftState";

function baseTable(
  overrides: Partial<OverlayDataTableDetailsFragment> = {}
): OverlayDataTableDetailsFragment {
  return {
    id: 42,
    stableId: "11111111-1111-1111-1111-111111111111",
    name: "Fish Transects",
    description: null,
    version: 1,
    joinColumn: "site",
    overlayJoinColumn: "site",
    rowCount: 1000,
    parquetRemote: "r2://bucket/data.parquet",
    columnStatsRemote: "r2://bucket/column-stats.json",
    parquetUrl: "https://uploads.seasketch.org/projects/ca/public/x/dataTables/y/data.parquet",
    sourceCsvFilename: "fish.csv",
    originalCsvUrl: "https://uploads.seasketch.org/projects/ca/public/x/sources/z/original.csv?download=fish.csv",
    derivedProductVersion: 1,
    derivedProductRevision: 0,
    derivedProductRemote: null,
    taxonSourceRemote: null,
    taxonSourceFilename: null,
    taxonSourceCsvUrl: null,
    taxonProductRevision: 0,
    taxonProductRemote: null,
    withinReplicateOp: OverlayDataTableWithinReplicateOp.Sum,
    zeroPopulationMode: OverlayDataTableZeroPopulationMode.AnyMissingSubjects,
    columnCalculations: {},
    sentinelRules: [],
    exclusionRules: [],
    columnStatsUrl: null,
    queryUrl: null,
    queryV2Url: null,
    orgQueryUrl: null,
    diagnosticsUrl: null,
    sourceRowsUrl: null,
    deletedAt: null,
    replacedById: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    visualizationColumns: ["count"],
    visualizationOps: ["mean"],
    calculationMode: "replicates",
    additionalReplicateIdentifiers: ["transect", "zone"],
    replicateLabel: "transect",
    replicateLabelCustom: null,
    withinReplicateOperations: { count: "sum" },
    acrossReplicateOperations: {},
    subjectColumn: "classcode",
    observationDetailColumns: ["fish_tl", "sex"],
    coverageMode: "rows_only",
    coverageRemote: null,
    effortMarkerValues: ["NO_ORG"],
    excludedValues: { method: ["pa", "PA"] },
    requiredFilterColumns: [],
    hiddenFilterColumns: [],
    filterColumnLabels: {},
    temporal: null,
    organism: null,
    nodataValues: [-88],
    organismCatalogUrl: null,
    organismPreviewUrl: null,
    ...overrides,
  };
}

describe("DataTableConfigModal draftState", () => {
  it("translates a live v1 table fresh into a v2 draft", () => {
    const draft = initDraftFromTable(baseTable({ derivedProductVersion: 1 }));
    expect(draft.zeroPopulationMode).toBe("filtered_subjects_only");
    expect(draft.withinReplicateOp).toBe("sum");
    expect(draft.sentinelRules).toHaveLength(1);
    expect(draft.sentinelRules[0].values).toEqual(["NO_ORG"]);
    expect(draft.exclusionRules).toHaveLength(1);
    expect(draft.exclusionRules[0].conditions[0].column).toBe("method");
    expect(draft.nodataValues).toEqual([-88]);
  });

  it("loads v2 columns directly when derivedProductVersion === 2", () => {
    const draft = initDraftFromTable(
      baseTable({
        derivedProductVersion: 2,
        withinReplicateOp: OverlayDataTableWithinReplicateOp.Mean,
        zeroPopulationMode:
          OverlayDataTableZeroPopulationMode.FilteredSubjectsOnly,
        sentinelRules: [
          {
            id: "s1",
            column: "classcode",
            values: ["NO_ORG"],
            effect: "zero",
          },
        ],
        exclusionRules: [],
        coverageMode: "all_surveyed", // ignored on v2
      })
    );
    expect(draft.withinReplicateOp).toBe("mean");
    expect(draft.zeroPopulationMode).toBe("filtered_subjects_only");
    expect(draft.sentinelRules).toHaveLength(1);
    expect(draft.exclusionRules).toHaveLength(0);
  });

  it("serializes a draft to the save input and the preview config", () => {
    const table = baseTable({ derivedProductVersion: 1 });
    const draft = initDraftFromTable(table);
    draft.withinReplicateOp = "mean";
    draft.columnCalculations = { count: { withinReplicateOp: "mean" } };
    const saveInput = draftToSaveInput(draft, 42);
    expect(saveInput.tableId).toBe(42);
    expect(saveInput.withinReplicateOp).toBe(
      OverlayDataTableWithinReplicateOp.Mean
    );
    expect(saveInput.columnCalculations).toEqual({
      count: { withinReplicateOp: "mean" },
    });
    expect(saveInput.zeroPopulationMode).toBe(
      OverlayDataTableZeroPopulationMode.FilteredSubjectsOnly
    );

    const previewConfig = draftToPreviewConfig(draft, table);
    expect(previewConfig.joinColumn).toBe("site");
    expect(previewConfig.withinReplicateOp).toBe("mean");
    expect(previewConfig.columnCalculations).toEqual({
      count: { withinReplicateOp: "mean" },
    });
    expect(previewConfig.zeroPopulationMode).toBe("filtered_subjects_only");
  });

  it("keeps the preview config unchanged by presentation-only edits", () => {
    const table = baseTable({ derivedProductVersion: 1 });
    const draft = initDraftFromTable(table);
    const before = JSON.stringify(draftToPreviewConfig(draft, table));

    const relabelled = {
      ...draft,
      name: "Renamed",
      description: "New description",
      replicateLabel: "custom",
      replicateLabelCustom: "dive",
      hiddenFilterColumns: ["zone"],
      requiredFilterColumns: ["sex"],
      filterColumnLabels: { sex: "Sex of fish" },
      sentinelRules: draft.sentinelRules.map((rule) => ({
        ...rule,
        label: "Renamed code rule",
      })),
      exclusionRules: draft.exclusionRules.map((rule) => ({
        ...rule,
        label: "Renamed exclusion rule",
      })),
    };
    expect(JSON.stringify(draftToPreviewConfig(relabelled, table))).toBe(
      before
    );

    // A change to what is counted does change it.
    const recounted = {
      ...draft,
      withinReplicateOp: "mean" as const,
      columnCalculations: { count: { withinReplicateOp: "mean" as const } },
    };
    expect(JSON.stringify(draftToPreviewConfig(recounted, table))).not.toBe(
      before
    );
  });

  it("leaves unfinished rules out of the preview config and reports them", () => {
    const table = baseTable({ derivedProductVersion: 1 });
    const draft = initDraftFromTable(table);
    const before = JSON.stringify(draftToPreviewConfig(draft, table));
    expect(unfinishedRules(draft)).toEqual({
      exclusionRuleIds: [],
      sentinelRuleIds: [],
    });

    // A rule as it looks right after "Add rule": a column, but no values yet.
    const halfTyped = {
      ...draft,
      exclusionRules: [
        ...draft.exclusionRules,
        {
          id: "new-exclusion",
          label: "",
          conditions: [{ column: "campus", op: "in" as const, values: [] }],
        },
      ],
      sentinelRules: [
        ...draft.sentinelRules,
        {
          id: "new-codes",
          column: "classcode",
          values: [],
          effect: "zero" as const,
        },
      ],
    };
    expect(unfinishedRules(halfTyped)).toEqual({
      exclusionRuleIds: ["new-exclusion"],
      sentinelRuleIds: ["new-codes"],
    });
    expect(JSON.stringify(draftToPreviewConfig(halfTyped, table))).toBe(
      before
    );

    // Once it has a value it is sent.
    const finished = {
      ...halfTyped,
      exclusionRules: halfTyped.exclusionRules.map((rule) =>
        rule.id === "new-exclusion"
          ? {
              ...rule,
              conditions: [
                { column: "campus", op: "in" as const, values: ["VRG"] },
              ],
            }
          : rule
      ),
    };
    expect(unfinishedRules(finished).exclusionRuleIds).toEqual([]);
    expect(
      draftToPreviewConfig(finished, table).exclusionRules.map((r) => r.id)
    ).toContain("new-exclusion");
  });

  it("builds temporal settings only once the date form is complete", () => {
    const empty = emptyDataTableTemporalForm();
    expect(temporalFromForm(empty, null)).toBeNull();

    // A layout chosen without a column is not yet usable.
    expect(temporalFromForm({ ...empty, mode: "instant" }, null)).toBeNull();
    expect(temporalFromForm({ ...empty, mode: "components" }, null)).toBeNull();
    expect(
      temporalFromForm(
        { ...empty, mode: "span", spanStartColumn: "start_date" },
        null
      )
    ).toBeNull();

    const temporal = temporalFromForm(
      {
        ...empty,
        mode: "components",
        yearColumn: "year",
        monthColumn: "month",
        defaultViewResolution: "year",
        supportedViewResolutions: ["year", "month"],
      },
      null
    );
    expect(temporal?.granularity).toBe("row");
    expect(temporal?.nativeResolution).toBe("month");
    expect(temporal?.defaultViewResolution).toBe("year");
    expect(temporal?.mapping).toEqual({
      type: "row",
      startColumn: "_when_start",
      endColumn: "_when_end",
      sourceColumns: { kind: "components", year: "year", month: "month" },
    });
  });

  it("extracts pending draft from a failed compile_v2 job defensively", () => {
    const fallback = initDraftFromTable(baseTable());
    expect(extractPendingDraftFromJob(null, fallback)).toBeNull();
    expect(extractPendingDraftFromJob({ kind: "upload" }, fallback)).toBeNull();
    const restored = extractPendingDraftFromJob(
      {
        kind: "compile_v2",
        pendingConfig: {
          name: "Edited Fish",
          withinReplicateOp: "mean",
          columnCalculations: { count: { withinReplicateOp: "mean" } },
          zeroPopulationMode: "any_missing_subjects",
        },
      },
      fallback
    );
    expect(restored?.name).toBe("Edited Fish");
    expect(restored?.withinReplicateOp).toBe("mean");
    expect(restored?.columnCalculations).toEqual({
      count: { withinReplicateOp: "mean" },
    });
    expect(restored?.zeroPopulationMode).toBe("any_missing_subjects");

    const weightedRestored = extractPendingDraftFromJob(
      {
        kind: "compile_v2",
        pendingConfig: {
          visualizationColumns: ["count", "fish_tl"],
          columnCalculations: {
            count: { withinReplicateOp: "sum" },
            fish_tl: {
              withinReplicateOp: "mean",
              weightColumn: "count",
              acrossReplicateWeighting: "weighted",
            },
          },
        },
      },
      fallback
    );
    expect(weightedRestored?.withinReplicateOp).toBe("sum");
    expect(weightedRestored?.columnCalculations).toEqual({
      count: { withinReplicateOp: "sum" },
      fish_tl: {
        withinReplicateOp: "mean",
        weightColumn: "count",
        acrossReplicateWeighting: "weighted",
      },
    });
  });

  it("loads, serializes, and normalizes per-column columnCalculations", () => {
    const draft = initDraftFromTable(
      baseTable({
        derivedProductVersion: 2,
        visualizationColumns: ["count", "size_cm"],
        withinReplicateOp: OverlayDataTableWithinReplicateOp.Sum,
        zeroPopulationMode:
          OverlayDataTableZeroPopulationMode.FilteredSubjectsOnly,
        columnCalculations: {
          count: { withinReplicateOp: "sum" },
          size_cm: {
            withinReplicateOp: "mean",
            weightColumn: "count",
            acrossReplicateWeighting: "weighted",
          },
        },
      })
    );
    expect(draft.columnCalculations).toEqual({
      count: { withinReplicateOp: "sum" },
      size_cm: {
        withinReplicateOp: "mean",
        weightColumn: "count",
        acrossReplicateWeighting: "weighted",
      },
    });

    const saveInput = draftToSaveInput(draft, 42);
    expect(saveInput.withinReplicateOp).toBe(
      OverlayDataTableWithinReplicateOp.Sum
    );
    expect(saveInput.columnCalculations).toEqual({
      count: { withinReplicateOp: "sum" },
      size_cm: {
        withinReplicateOp: "mean",
        weightColumn: "count",
        acrossReplicateWeighting: "weighted",
      },
    });

    const preview = draftToPreviewConfig(draft, {
      joinColumn: "site",
      overlayJoinColumn: "site",
    });
    expect(preview.withinReplicateOp).toBe("sum");
    expect(preview.columnCalculations).toEqual({
      count: { withinReplicateOp: "sum" },
      size_cm: {
        withinReplicateOp: "mean",
        weightColumn: "count",
        acrossReplicateWeighting: "weighted",
      },
    });

    // Switching size_cm to sum strips its weightColumn cleanly
    const switchedToSum = draftToSaveInput(
      {
        ...draft,
        columnCalculations: {
          count: { withinReplicateOp: "sum" },
          size_cm: {
            withinReplicateOp: "sum",
            weightColumn: "count",
            acrossReplicateWeighting: "weighted",
          },
        },
      },
      42
    );
    expect(switchedToSum.columnCalculations).toEqual({
      count: { withinReplicateOp: "sum" },
      size_cm: { withinReplicateOp: "sum" },
    });

    // Self-weighting is scrubbed cleanly, while weighting by another value column is preserved
    const selfWeighted = draftToSaveInput(
      {
        ...draft,
        columnCalculations: {
          count: { withinReplicateOp: "sum" },
          size_cm: {
            withinReplicateOp: "mean",
            weightColumn: "size_cm",
          },
        },
      },
      42
    );
    expect(selfWeighted.columnCalculations).toEqual({
      count: { withinReplicateOp: "sum" },
      size_cm: { withinReplicateOp: "mean" },
    });

    // allowAsFilter is preserved on Measurement columns, stripped on Quantity,
    // allowed in requiredFilterColumns when another value column exists, and
    // omitted from draftToPreviewConfig so toggling it doesn't re-run previews.
    const filterableMeasurement = {
      ...draft,
      visualizationColumns: ["count", "size_cm"],
      columnCalculations: {
        count: { withinReplicateOp: "sum" as const, allowAsFilter: true },
        size_cm: {
          withinReplicateOp: "mean" as const,
          weightColumn: "count",
          allowAsFilter: true,
        },
      },
      requiredFilterColumns: ["species", "size_cm", "count"],
    };
    const filterableSave = draftToSaveInput(filterableMeasurement, 42);
    expect(filterableSave.columnCalculations).toEqual({
      count: { withinReplicateOp: "sum" },
      size_cm: {
        withinReplicateOp: "mean",
        weightColumn: "count",
        acrossReplicateWeighting: "weighted",
        allowAsFilter: true,
      },
    });
    expect(filterableSave.requiredFilterColumns).toEqual([
      "species",
      "size_cm",
    ]);
    const filterablePreview = draftToPreviewConfig(
      filterableMeasurement,
      baseTable()
    );
    expect(filterablePreview.columnCalculations).toEqual({
      count: { withinReplicateOp: "sum" },
      size_cm: {
        withinReplicateOp: "mean",
        weightColumn: "count",
        acrossReplicateWeighting: "weighted",
      },
    });
  });

  it("scrubs columns promoted into visualizationColumns from conflicting role lists", () => {
    const table = baseTable({
      derivedProductVersion: 2,
      visualizationColumns: ["count"],
      observationDetailColumns: ["fish_tl", "sex"],
      additionalReplicateIdentifiers: ["transect", "zone"],
      hiddenFilterColumns: ["fish_tl", "zone"],
      requiredFilterColumns: ["fish_tl", "zone", "sex"],
    });
    const draft = initDraftFromTable(table);
    // Promote `fish_tl` (was observation detail, hidden, and required) into visualizationColumns
    const promoted = {
      ...draft,
      visualizationColumns: ["fish_tl"],
    };

    const preview = draftToPreviewConfig(promoted, table);
    expect(preview.visualizationColumns).toEqual(["fish_tl"]);
    expect(preview.observationDetailColumns).toEqual(["sex"]);
    expect(preview.additionalReplicateIdentifiers).toEqual([
      "transect",
      "zone",
    ]);

    const saveInput = draftToSaveInput(promoted, 42);
    expect(saveInput.visualizationColumns).toEqual(["fish_tl"]);
    expect(saveInput.observationDetailColumns).toEqual(["sex"]);
    expect(saveInput.hiddenFilterColumns).toEqual(["zone"]);
    // Both `fish_tl` (now a visualization column) and `zone` (hidden) are scrubbed from requiredFilterColumns
    expect(saveInput.requiredFilterColumns).toEqual(["sex"]);
  });

  it("formats scientist-friendly sampling unit labels", () => {
    expect(singularUnitLabel("replicate")).toBe("survey");
    expect(pluralUnitLabel("replicate")).toBe("surveys");
    expect(pluralUnitLabel("transect")).toBe("transects");
    expect(pluralUnitLabel("custom", "haul")).toBe("hauls");
    expect(pluralUnitLabel("custom", "survey")).toBe("surveys");
    expect(pluralUnitLabel("custom", "transect (60m² bottom area)")).toBe(
      "transects (60m² bottom area)"
    );
    expect(
      shortSingularUnitLabel("custom", "transect (60m² bottom area)")
    ).toBe("transect");
    expect(
      shortPluralUnitLabel("custom", "transect (60m² bottom area)")
    ).toBe("transects");
  });

  it("detects unsaved draft changes while ignoring equivalent formatting and computed temporal metadata", () => {
    const baseline = initDraftFromTable(baseTable());
    expect(hasDraftChanges(baseline, baseline)).toBe(false);

    // Formatting differences that save identically are not dirty.
    expect(
      hasDraftChanges(
        {
          ...baseline,
          name: `  ${baseline.name}  `,
          description: "   ",
          filterColumnLabels: {
            zone: "Zone",
            depth: "depth",
            ...baseline.filterColumnLabels,
          },
        },
        {
          ...baseline,
          filterColumnLabels: {
            ...baseline.filterColumnLabels,
            zone: "Zone",
          },
        }
      )
    ).toBe(false);

    // Meaningful edits mark the draft dirty.
    expect(
      hasDraftChanges({ ...baseline, name: "Renamed Fish" }, baseline)
    ).toBe(true);
    expect(
      hasDraftChanges(
        {
          ...baseline,
          columnCalculations: { count: { withinReplicateOp: "mean" } },
        },
        baseline
      )
    ).toBe(true);
    expect(
      hasDraftChanges(
        { ...baseline, nodataValues: [...baseline.nodataValues, -999] },
        baseline
      )
    ).toBe(true);
    expect(
      hasDraftChanges(
        {
          ...baseline,
          columnCalculations: {
            count: {
              withinReplicateOp: "mean",
              weightColumn: "tally",
              acrossReplicateWeighting: "weighted",
            },
          },
        },
        baseline
      )
    ).toBe(true);

    // Reverting dates back to the same source columns ignores recomputed
    // coverage and authoredBy metadata.
    const originalTemporal = temporalFromForm(
      {
        ...emptyDataTableTemporalForm(),
        mode: "components",
        yearColumn: "year",
        monthColumn: "month",
        defaultViewResolution: "year",
        supportedViewResolutions: ["year", "month"],
      },
      null
    );
    const baselineWithDates = {
      ...baseline,
      temporal: originalTemporal
        ? {
            ...originalTemporal,
            coverage: {
              kind: "interval" as const,
              start: "1999-01",
              end: "2024-12",
              precision: "month" as const,
            },
            authoredBy: "heuristic" as const,
          }
        : null,
    };
    expect(
      hasDraftChanges(
        { ...baseline, temporal: originalTemporal },
        baselineWithDates
      )
    ).toBe(false);

    // Half-finished date mode switch (temporal still null) is detected.
    expect(
      hasDraftChanges(
        { ...baseline, temporal: null },
        { ...baseline, temporal: null },
        { currentTemporalMode: "components", baselineTemporalMode: "none" }
      )
    ).toBe(true);

    // Unsaved taxonomy form edits mark the modal dirty.
    expect(
      hasDraftChanges(baseline, baseline, { taxonomyDirty: true })
    ).toBe(true);
  });
});
