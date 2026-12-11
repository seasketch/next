import { describe, expect, it } from "@jest/globals";
import {
  OverlayDataTableDetailsFragment,
  OverlayDataTableWithinReplicateOp,
  OverlayDataTableZeroPopulationMode,
} from "../../../../generated/graphql";
import {
  draftToAuthoringConfig,
  draftToSaveInput,
  extractPendingDraftFromJob,
  initDraftFromTable,
  pluralUnitLabel,
  shortPluralUnitLabel,
  shortSingularUnitLabel,
  singularUnitLabel,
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
    withinReplicateOp: OverlayDataTableWithinReplicateOp.Sum,
    zeroPopulationMode: OverlayDataTableZeroPopulationMode.AnyMissingSubjects,
    sentinelRules: [],
    exclusionRules: [],
    columnStatsUrl: null,
    queryUrl: null,
    queryV2Url: null,
    orgQueryUrl: null,
    diagnosticsUrl: null,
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

  it("serializes draft to SaveOverlayDataTableV2ConfigInput and AuthoringConfig", () => {
    const table = baseTable({ derivedProductVersion: 1 });
    const draft = initDraftFromTable(table);
    draft.withinReplicateOp = "mean";
    const saveInput = draftToSaveInput(draft, 42);
    expect(saveInput.tableId).toBe(42);
    expect(saveInput.withinReplicateOp).toBe(
      OverlayDataTableWithinReplicateOp.Mean
    );
    expect(saveInput.zeroPopulationMode).toBe(
      OverlayDataTableZeroPopulationMode.FilteredSubjectsOnly
    );

    const authoring = draftToAuthoringConfig(draft, table);
    expect(authoring.joinColumn).toBe("site");
    expect(authoring.withinReplicateOp).toBe("mean");
    expect(authoring.zeroPopulationMode).toBe("filtered_subjects_only");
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
          zeroPopulationMode: "any_missing_subjects",
        },
      },
      fallback
    );
    expect(restored?.name).toBe("Edited Fish");
    expect(restored?.withinReplicateOp).toBe("mean");
    expect(restored?.zeroPopulationMode).toBe("any_missing_subjects");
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
});
