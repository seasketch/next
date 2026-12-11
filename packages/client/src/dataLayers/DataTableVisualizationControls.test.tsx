/* eslint-disable i18next/no-literal-string */
import { describe, expect, it } from "@jest/globals";
import { render, screen } from "@testing-library/react";
import DataTableVisualizationControls from "./DataTableVisualizationControls";
import { resolveDataTableUnitLabel } from "./dataTableQueryApi";
import { MapOverlayContext } from "./MapContextManager";

const identityT = (key: string) => key;

describe("resolveDataTableUnitLabel", () => {
  it("returns null in simple mode when unset, default 'replicate', or blank custom", () => {
    expect(resolveDataTableUnitLabel(identityT, {})).toBeNull();
    expect(
      resolveDataTableUnitLabel(identityT, {
        calculationMode: "simple",
        replicateLabel: "replicate",
      })
    ).toBeNull();
    expect(
      resolveDataTableUnitLabel(identityT, {
        calculationMode: "simple",
        replicateLabel: "custom",
        replicateLabelCustom: "   ",
      })
    ).toBeNull();
  });

  it("returns preset or trimmed custom label in simple mode when configured", () => {
    expect(
      resolveDataTableUnitLabel(identityT, {
        calculationMode: "simple",
        replicateLabel: "custom",
        replicateLabelCustom: "  survey mile  ",
      })
    ).toBe("survey mile");
    expect(
      resolveDataTableUnitLabel(identityT, {
        calculationMode: "simple",
        replicateLabel: "custom",
        replicateLabelCustom: "replicate",
      })
    ).toBe("replicate");
    expect(
      resolveDataTableUnitLabel(identityT, {
        calculationMode: "simple",
        replicateLabel: "transect",
      })
    ).toBe("transect");
  });

  it("always resolves a unit in replicates mode, falling back to replicate", () => {
    expect(
      resolveDataTableUnitLabel(identityT, {
        calculationMode: "replicates",
        replicateLabel: "replicate",
      })
    ).toBe("replicate");
    expect(
      resolveDataTableUnitLabel(identityT, {
        calculationMode: "replicates",
        replicateLabel: "custom",
        replicateLabelCustom: "  ",
      })
    ).toBe("replicate");
    expect(
      resolveDataTableUnitLabel(identityT, {
        calculationMode: "replicates",
        replicateLabel: "custom",
        replicateLabelCustom: "quadrat drop",
      })
    ).toBe("quadrat drop");
    expect(
      resolveDataTableUnitLabel(identityT, {
        calculationMode: "replicates",
        replicateLabel: "station",
      })
    ).toBe("station");
  });
});

describe("DataTableVisualizationControls labels", () => {
  it("shows the custom label on the column trigger", () => {
    render(
      <MapOverlayContext.Provider
        value={{
          layerStatesByTocStaticId: {
            sites: {
              dataTable: {
                stableId: "effort",
                column: "CPUE_catch_per_angler_hour",
                op: "mean",
              },
            },
          },
          styleHash: "",
        }}
      >
        <DataTableVisualizationControls
          layerId="sites"
          metadata={{
            visualizationColumns: [
              "CPUE_catch_per_angler_hour",
              "BPUE_biomass(kg)_per_angler_hour",
            ],
            visualizationOps: ["mean"],
            filterColumnLabels: {
              CPUE_catch_per_angler_hour: "CPUE",
            },
          }}
        />
      </MapOverlayContext.Provider>
    );
    expect(screen.getByLabelText("Value column")).toHaveTextContent("CPUE");
    expect(
      screen.queryByLabelText("Value column")?.textContent
    ).not.toMatch(/CPUE_catch_per_angler_hour/);
  });

  it("labels the admin-allowed column when layer state still has a stale pick", () => {
    render(
      <MapOverlayContext.Provider
        value={{
          layerStatesByTocStaticId: {
            sites: {
              dataTable: {
                stableId: "catch",
                column: "Latitude",
                op: "mean",
              },
            },
          },
          styleHash: "",
        }}
      >
        <DataTableVisualizationControls
          layerId="sites"
          metadata={{
            visualizationColumns: ["Amount"],
            visualizationOps: ["mean"],
          }}
        />
      </MapOverlayContext.Provider>
    );
    expect(screen.getByText("Amount")).toBeTruthy();
    expect(screen.queryByText("Latitude")).toBeNull();
  });

  it("omits 'per' in simple mode when replicateLabel is the default 'replicate'", () => {
    render(
      <MapOverlayContext.Provider
        value={{
          layerStatesByTocStaticId: {
            sites: {
              visible: true,
              loading: false,
              dataTable: {
                stableId: "human_use",
                column: "all_activity",
                op: "mean",
              },
            },
          },
          styleHash: "",
        }}
      >
        <DataTableVisualizationControls
          layerId="sites"
          metadata={{
            calculationMode: "simple",
            replicateLabel: "replicate",
            visualizationColumns: ["all_activity"],
            visualizationOps: ["mean"],
            filterColumnLabels: { all_activity: "All Activity" },
          }}
        />
      </MapOverlayContext.Provider>
    );
    expect(screen.getByText("All Activity")).toBeTruthy();
    expect(screen.queryByText("per")).toBeNull();
    expect(screen.queryByText("replicate")).toBeNull();
  });

  it("shows 'per <custom>' in simple mode when a custom label is set", () => {
    render(
      <MapOverlayContext.Provider
        value={{
          layerStatesByTocStaticId: {
            sites: {
              visible: true,
              loading: false,
              dataTable: {
                stableId: "human_use",
                column: "all_activity",
                op: "mean",
              },
            },
          },
          styleHash: "",
        }}
      >
        <DataTableVisualizationControls
          layerId="sites"
          metadata={{
            calculationMode: "simple",
            replicateLabel: "custom",
            replicateLabelCustom: "survey mile",
            visualizationColumns: ["all_activity"],
            visualizationOps: ["mean"],
            filterColumnLabels: { all_activity: "All Activity" },
          }}
        />
      </MapOverlayContext.Provider>
    );
    expect(screen.getByText("mean")).toBeTruthy();
    expect(screen.getByText("All Activity")).toBeTruthy();
    expect(screen.getByText("per")).toBeTruthy();
    expect(screen.getByText("survey mile")).toBeTruthy();
  });

  it("shows 'per <preset>' in simple mode when a preset label is set", () => {
    render(
      <MapOverlayContext.Provider
        value={{
          layerStatesByTocStaticId: {
            sites: {
              visible: true,
              loading: false,
              dataTable: {
                stableId: "human_use",
                column: "all_activity",
                op: "mean",
              },
            },
          },
          styleHash: "",
        }}
      >
        <DataTableVisualizationControls
          layerId="sites"
          metadata={{
            calculationMode: "simple",
            replicateLabel: "transect",
            visualizationColumns: ["all_activity"],
            visualizationOps: ["mean"],
            filterColumnLabels: { all_activity: "All Activity" },
          }}
        />
      </MapOverlayContext.Provider>
    );
    expect(screen.getByText("per")).toBeTruthy();
    expect(screen.getByText("transect")).toBeTruthy();
  });

  it("shows 'per <unit>' in replicates mode as before", () => {
    render(
      <MapOverlayContext.Provider
        value={{
          layerStatesByTocStaticId: {
            sites: {
              visible: true,
              loading: false,
              dataTable: {
                stableId: "fish",
                column: "count",
                op: "mean",
              },
            },
          },
          styleHash: "",
        }}
      >
        <DataTableVisualizationControls
          layerId="sites"
          metadata={{
            calculationMode: "replicates",
            replicateLabel: "quadrat",
            visualizationColumns: ["count"],
            acrossReplicateOperations: { count: ["mean"] },
          }}
        />
      </MapOverlayContext.Provider>
    );
    expect(screen.getByText("per")).toBeTruthy();
    expect(screen.getByText("quadrat")).toBeTruthy();
  });

  it("hides the across-replicate op switcher for v2 tables and displays replicate context", () => {
    render(
      <MapOverlayContext.Provider
        value={{
          layerStatesByTocStaticId: {
            sites: {
              visible: true,
              loading: false,
              dataTable: {
                stableId: "fish-v2",
                column: "count",
                op: "sum",
              },
            },
          },
          styleHash: "",
        }}
      >
        <DataTableVisualizationControls
          layerId="sites"
          metadata={{
            derivedProductVersion: 2,
            withinReplicateOp: "SUM",
            replicateLabel: "transect",
            visualizationColumns: ["count", "row_biomass_kgt"],
            visualizationOps: ["mean", "sum", "max"],
          }}
        />
      </MapOverlayContext.Provider>
    );
    // Across-replicate op selector must not render for v2 tables; always "mean".
    expect(screen.queryByLabelText("Calculation")).toBeNull();
    expect(screen.getByText("mean")).toBeTruthy();
    // Column selector still renders when multiple visualizationColumns exist.
    expect(screen.getByLabelText("Value column")).toBeTruthy();
    expect(screen.getByText("per")).toBeTruthy();
    expect(screen.getByText("transect")).toBeTruthy();
  });
});
