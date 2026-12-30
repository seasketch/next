/* eslint-disable i18next/no-literal-string */
import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";
import DataTableVisualizationControls from "./DataTableVisualizationControls";
import { resolveDataTableUnitLabel } from "./dataTableQueryApi";
import { MapManagerContext, MapOverlayContext } from "./MapContextManager";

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

  it("strips filters on a filterable Measurement when switching to visualize it, and ensures required filters when switching away", () => {
    const setLayerDataTable = jest.fn();
    let currentState = {
      stableId: "fish-v2",
      column: "count",
      op: "mean" as const,
      filters: [
        { column: "classcode", op: "eq" as const, value: "CPUN" },
        { column: "fish_tl", op: "gte" as const, value: "15" },
      ],
    };
    const mockManager = {
      getLayerDataTable: () => currentState,
      setLayerDataTable: (layerId: string, next: typeof currentState) => {
        setLayerDataTable(layerId, next);
        currentState = next;
      },
    } as any;

    const columnStatsState = {
      loading: false,
      columnStats: {
        table: "fish.csv",
        rowCount: 100,
        columns: [
          {
            attribute: "classcode",
            type: "string" as const,
            count: 100,
            values: { CPUN: 100 },
          },
          {
            attribute: "count",
            type: "number" as const,
            count: 100,
            min: 0,
            max: 50,
            values: {},
            stats: {},
          },
          {
            attribute: "fish_tl",
            type: "number" as const,
            count: 100,
            min: 2,
            max: 40,
            values: {},
            stats: {},
          },
        ],
        join: {
          column: "site",
          overlayAttribute: "site",
          matchRate: 1,
          matchedRows: 100,
          unmatchedRows: 0,
          unmatchedOverlayValues: 0,
        },
      },
    };

    const metadata = {
      derivedProductVersion: 2,
      withinReplicateOp: "SUM",
      replicateLabel: "transect",
      visualizationColumns: ["count", "fish_tl"],
      requiredFilterColumns: ["classcode", "fish_tl"],
      columnCalculations: {
        count: { withinReplicateOp: "sum" },
        fish_tl: {
          withinReplicateOp: "mean",
          weightColumn: "count",
          allowAsFilter: true,
        },
      },
    };

    const { rerender } = render(
      <MapManagerContext.Provider
        value={{ manager: mockManager, ready: true, containerPortal: null }}
      >
        <MapOverlayContext.Provider
          value={{
            layerStatesByTocStaticId: {
              sites: { visible: true, loading: false, dataTable: currentState },
            },
            styleHash: "",
          }}
        >
          <DataTableVisualizationControls
            layerId="sites"
            metadata={metadata}
            columnStatsState={columnStatsState}
          />
        </MapOverlayContext.Provider>
      </MapManagerContext.Provider>
    );

    // Switch from `count` to `fish_tl`: the active `fish_tl` filter must be removed.
    fireEvent.keyDown(screen.getByLabelText("Value column"), {
      key: "ArrowDown",
    });
    const fishTlOption = screen.getByRole("option", { name: "fish_tl" });
    fireEvent.keyDown(fishTlOption, { key: "Enter" });
    expect(setLayerDataTable).toHaveBeenLastCalledWith("sites", {
      stableId: "fish-v2",
      column: "fish_tl",
      op: "mean",
      filters: [{ column: "classcode", op: "eq", value: "CPUN" }],
    });

    // Rerender with `fish_tl` active, then switch back to `count`:
    // since `fish_tl` is a required filter, it must be re-added automatically.
    rerender(
      <MapManagerContext.Provider
        value={{ manager: mockManager, ready: true, containerPortal: null }}
      >
        <MapOverlayContext.Provider
          value={{
            layerStatesByTocStaticId: {
              sites: { visible: true, loading: false, dataTable: currentState },
            },
            styleHash: "",
          }}
        >
          <DataTableVisualizationControls
            layerId="sites"
            metadata={metadata}
            columnStatsState={columnStatsState}
          />
        </MapOverlayContext.Provider>
      </MapManagerContext.Provider>
    );

    fireEvent.keyDown(screen.getByLabelText("Value column"), {
      key: "ArrowDown",
    });
    const countOption = screen.getByRole("option", { name: "count" });
    fireEvent.keyDown(countOption, { key: "Enter" });
    const lastCall =
      setLayerDataTable.mock.calls[setLayerDataTable.mock.calls.length - 1];
    expect(lastCall[0]).toBe("sites");
    const lastPayload = lastCall[1] as typeof currentState;
    expect(lastPayload.column).toBe("count");
    expect(lastPayload.filters.some((f) => f.column === "classcode")).toBe(
      true
    );
    expect(lastPayload.filters.some((f) => f.column === "fish_tl")).toBe(true);
  });
});
