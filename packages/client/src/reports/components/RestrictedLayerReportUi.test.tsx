/* eslint-disable i18next/no-literal-string */
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import * as Tooltip from "@radix-ui/react-tooltip";
import ReportTaskLineItem from "./ReportTaskLineItem";
import ReportLayerVisibilityCheckbox from "./ReportLayerVisibilityCheckbox";
import MapLayerVisibilityControl from "./MapLayerVisibilityControl";
import { BlockLayerToggle } from "../widgets/BlockLayerToggle";
import { InlineLayerToggle } from "../widgets/InlineLayerToggle";
import {
  LayerTreeContext,
  MapManagerContext,
} from "../../dataLayers/MapContextManager";
import { SpatialMetricState } from "../../generated/graphql";

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) =>
      opts?.defaultValue ?? key,
  }),
  Trans: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

jest.mock("../../useCurrentProjectMetadata", () => ({
  __esModule: true,
  default: () => ({ data: { project: { mapAccessToken: "tok" } } }),
}));

jest.mock("../../components/JsonPreview", () => ({
  __esModule: true,
  default: ({ value }: { value: unknown }) => (
    <pre data-testid="json-preview">{JSON.stringify(value)}</pre>
  ),
}));

jest.mock("framer-motion", () => {
  const makeMotion =
    (Tag: any) =>
    ({ children, animate, initial, exit, transition, variants, ...rest }: any) =>
      <Tag {...rest}>{children}</Tag>;
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => (
      <>{children}</>
    ),
    motion: new Proxy(
      {},
      {
        get: (_target, prop) => makeMotion(prop),
      }
    ),
  };
});

jest.mock("@radix-ui/react-tooltip", () => ({
  Provider: ({ children }: any) => <>{children}</>,
  Root: ({ children }: any) => <div>{children}</div>,
  Trigger: ({ children }: any) => <>{children}</>,
  Portal: ({ children }: any) => <>{children}</>,
  Content: ({ children }: any) => <div role="tooltip">{children}</div>,
  Arrow: () => null,
}));

if (typeof (global as any).ResizeObserver === "undefined") {
  (global as any).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const mockManager = {
  showTocItems: jest.fn(),
  hideTocItems: jest.fn(),
} as any;

const publicTocItem = {
  id: 1,
  stableId: "public-layer",
  dataLayerId: 10,
  isFolder: false,
  title: "Public Layer",
} as any;

function wrapWithMapContext(
  ui: React.ReactElement,
  options?: {
    tableOfContentsItems?: any[];
    layersAndSourcesLoaded?: boolean;
    withManager?: boolean;
  }
) {
  const withManager = options?.withManager ?? true;
  return (
    <MapManagerContext.Provider
      value={{
        manager: withManager ? mockManager : undefined,
        ready: withManager,
        containerPortal: null,
      }}
    >
      <LayerTreeContext.Provider
        value={{
          layerStatesByTocStaticId: {},
          styleHash: "",
          tableOfContentsItems: options?.tableOfContentsItems,
          layersAndSourcesLoaded: options?.layersAndSourcesLoaded,
        }}
      >
        {ui}
      </LayerTreeContext.Provider>
    </MapManagerContext.Provider>
  );
}

describe("Restricted layer UI in reports", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("ReportTaskLineItem restricted mode", () => {
    test("hides source URL, output size, parameters, and metric value behind a locked blur overlay for non-admins", () => {
      render(
        <Tooltip.Provider>
          <ul>
            <ReportTaskLineItem
              title="Norway EEZ"
              state={SpatialMetricState.Complete}
              restricted={true}
              isAdmin={false}
              metricType="overlay_area"
              outputSize="4096"
              outputUrl="https://uploads.seasket.ch/secret-nests.fgb"
              parameters={{ groupBy: "secret_species_col" }}
              value={{ secret_species: 42 }}
              completedAt="2026-12-10T00:00:00Z"
              durationSeconds={1.5}
            />
          </ul>
        </Tooltip.Provider>
      );

      const tooltip = screen.getByRole("tooltip");
      expect(tooltip).toHaveTextContent("Hidden by access controls");
      expect(screen.getByTestId("restricted-details-overlay")).toBeInTheDocument();
      expect(tooltip).not.toHaveTextContent("secret-nests.fgb");
      expect(tooltip).not.toHaveTextContent("secret_species_col");
      expect(tooltip).not.toHaveTextContent("secret_species");
      expect(tooltip).not.toHaveTextContent("42");
      expect(tooltip).not.toHaveTextContent("4KB");
    });

    test("sanitizes error messages on restricted layers for non-admins", () => {
      render(
        <Tooltip.Provider>
          <ul>
            <ReportTaskLineItem
              title="Norway EEZ"
              state={SpatialMetricState.Error}
              restricted={true}
              isAdmin={false}
              errorMessage="Failed reading https://uploads.seasket.ch/secret.fgb"
            />
          </ul>
        </Tooltip.Provider>
      );

      const tooltip = screen.getByRole("tooltip");
      expect(tooltip).toHaveTextContent(
        "Calculation failed on a layer with restricted access"
      );
      expect(tooltip).not.toHaveTextContent("secret.fgb");
    });

    test("keeps full details visible for admins even if restricted flag is passed", () => {
      render(
        <Tooltip.Provider>
          <ul>
            <ReportTaskLineItem
              title="Norway EEZ"
              state={SpatialMetricState.Complete}
              restricted={true}
              isAdmin={true}
              metricType="overlay_area"
              outputSize="4096"
              outputUrl="https://uploads.seasket.ch/secret-nests.fgb"
              parameters={{ groupBy: "secret_species_col" }}
              value={{ secret_species: 42 }}
            />
          </ul>
        </Tooltip.Provider>
      );

      const tooltip = screen.getByRole("tooltip");
      expect(screen.queryByTestId("restricted-details-overlay")).toBeNull();
      expect(tooltip).toHaveTextContent("secret_species_col");
      expect(tooltip).toHaveTextContent("secret_species");
    });
  });

  describe("Ancillary layer toggles show disabled checkbox + popover when layer is inaccessible", () => {
    test("ReportLayerVisibilityCheckbox renders disabled checkbox with explanatory popover for inaccessible layer and remains interactive for accessible layer", () => {
      render(
        wrapWithMapContext(
          <ReportLayerVisibilityCheckbox stableId="admin-only-layer" />,
          {
            tableOfContentsItems: [publicTocItem],
            layersAndSourcesLoaded: true,
          }
        )
      );

      const trigger = screen.getByTestId("restricted-layer-checkbox-trigger");
      expect(trigger).toBeInTheDocument();
      expect(
        screen.queryByTestId("restricted-layer-toggle-popover")
      ).toBeNull();

      fireEvent.click(trigger);
      expect(mockManager.showTocItems).not.toHaveBeenCalled();
      const popover = screen.getByTestId("restricted-layer-toggle-popover");
      expect(popover).toHaveTextContent(
        "Access controls prevent viewing this layer on the map."
      );
      expect(popover.querySelector("svg")).not.toBeNull();
    });

    test("ReportLayerVisibilityCheckbox toggles normally when layer is accessible", () => {
      render(
        wrapWithMapContext(
          <ReportLayerVisibilityCheckbox stableId="public-layer" />,
          {
            tableOfContentsItems: [publicTocItem],
            layersAndSourcesLoaded: true,
          }
        )
      );

      expect(
        screen.queryByTestId("restricted-layer-checkbox-trigger")
      ).toBeNull();
      const checkbox = screen.getByRole("checkbox");
      fireEvent.click(checkbox);
      expect(mockManager.showTocItems).toHaveBeenCalledWith(["public-layer"]);
    });

    test("InlineLayerToggle renders disabled checkbox + label and opens explanatory popover on click", () => {
      render(
        wrapWithMapContext(
          <InlineLayerToggle
            componentSettings={{ stableId: "admin-only-layer", label: "Nests" }}
            sources={[]}
            metrics={[]}
            geographies={[]}
            loading={false}
            errors={{}}
            dependencies={[]}
          />,
          {
            tableOfContentsItems: [publicTocItem],
            layersAndSourcesLoaded: true,
          }
        )
      );

      const trigger = screen.getByTestId("inline-layer-toggle-locked");
      expect(trigger).toHaveTextContent("Nests");
      fireEvent.click(trigger);
      expect(mockManager.showTocItems).not.toHaveBeenCalled();
      expect(
        screen.getByTestId("restricted-layer-toggle-popover")
      ).toHaveTextContent(
        "Access controls prevent viewing this layer on the map."
      );
    });

    test("MapLayerVisibilityControl renders disabled locked control and opens explanatory popover on click", () => {
      render(
        wrapWithMapContext(
          <MapLayerVisibilityControl stableId="admin-only-layer" />,
          {
            tableOfContentsItems: [publicTocItem],
            layersAndSourcesLoaded: true,
          }
        )
      );

      const trigger = screen.getByTestId(
        "map-layer-visibility-control-locked"
      );
      expect(trigger).toHaveTextContent("Show this layer on the map");
      fireEvent.click(trigger);
      expect(mockManager.showTocItems).not.toHaveBeenCalled();
      expect(
        screen.getByTestId("restricted-layer-toggle-popover")
      ).toHaveTextContent(
        "Access controls prevent viewing this layer on the map."
      );
    });
  });

  describe("BlockLayerToggle locked state for inaccessible layers", () => {
    test("renders a lock icon, disabled checkbox, and explanation when layer is inaccessible", () => {
      render(
        wrapWithMapContext(
          <BlockLayerToggle
            componentSettings={{
              stableId: "admin-only-layer",
              label: "Seabird Nests",
            }}
            sources={[]}
            metrics={[]}
            geographies={[]}
            loading={false}
            errors={{}}
            dependencies={[]}
          />,
          {
            tableOfContentsItems: [publicTocItem],
            layersAndSourcesLoaded: true,
          }
        )
      );

      expect(
        screen.getByTestId("block-layer-toggle-locked")
      ).toBeInTheDocument();
      expect(screen.getByText("Seabird Nests")).toBeInTheDocument();
      expect(
        screen.getByText(
          "This layer cannot be toggled because you do not have access to visualize it due to access control settings."
        )
      ).toBeInTheDocument();

      const checkbox = screen.getByRole("checkbox");
      expect(checkbox.className).toContain("pointer-events-none");
      fireEvent.click(checkbox);
      expect(mockManager.showTocItems).not.toHaveBeenCalled();
    });

    test("remains interactive when layer is in user overlay list", () => {
      render(
        wrapWithMapContext(
          <BlockLayerToggle
            componentSettings={{
              stableId: "public-layer",
              label: "Public Layer",
            }}
            sources={[]}
            metrics={[]}
            geographies={[]}
            loading={false}
            errors={{}}
            dependencies={[]}
          />,
          {
            tableOfContentsItems: [publicTocItem],
            layersAndSourcesLoaded: true,
          }
        )
      );

      expect(screen.queryByTestId("block-layer-toggle-locked")).toBeNull();
      const checkbox = screen.getByRole("checkbox");
      fireEvent.click(checkbox);
      expect(mockManager.showTocItems).toHaveBeenCalledWith(["public-layer"]);
    });
  });
});
