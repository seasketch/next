import {
  DynamicRenderingSupportOptions,
  LegendItem as LegendSymbolItem,
} from "@seasketch/mapbox-gl-esri-sources";
import { GLLegendPanel, LegendForGLLayers } from "./legends/LegendDataModel";
import * as Accordion from "@radix-ui/react-accordion";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CaretDownIcon,
  DotsHorizontalIcon,
  EyeClosedIcon,
  EyeOpenIcon,
  HeightIcon,
} from "@radix-ui/react-icons";
import { ClockIcon } from "@heroicons/react/outline";
import { Trans, useTranslation } from "react-i18next";
import Spinner from "../components/Spinner";
import SimpleSymbol from "./legends/SimpleSymbol";
import { Map } from "mapbox-gl";
import LegendBubblePanel from "./legends/LegendBubblePanel";
import LegendGradientPanel from "./legends/LegendGradientPanel";
import LegendHeatmapPanel from "./legends/LegendHeatmapPanel";
import LegendListPanel from "./legends/LegendListPanel";
import LegendMarkerSizePanel from "./legends/LegendMarkerSizePanel";
import LegendStepPanel from "./legends/LegendStepPanel";
import LegendSimpleSymbolPanel from "./legends/LegendSimpleSymbolPanel";
import { useLocalForage } from "../useLocalForage";
import { ErrorBoundary } from "@sentry/react";
import { memo, useContext, useEffect, useMemo, useState } from "react";
import {
  TableOfContentsItemMenu,
  TocMenuItemType,
} from "../admin/data/TableOfContentsItemMenu";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { LayerEditingContext } from "../admin/data/LayerEditingContext";
import clsx from "clsx";
import {
  MenuBarContentClasses,
  MenuBarItemClasses,
} from "../components/Menubar";
import {
  SketchClassItemMenu,
  SketchClassMenuItemType,
} from "./SketchClassItemMenu";
import InaturalistLegendPanel from "./legends/INaturalistLegend";
import ActivatedDataTableButton from "./ActivatedDataTableButton";
import DataTableLegendPanel from "./legends/DataTableLegendPanel";
import { ClientOverlayDataTableFragment } from "../generated/graphql";
import { DataTableAggregation } from "./dataTableQueryApi";
import useCurrentProjectMetadata from "../useCurrentProjectMetadata";
import { useTranslatedProps } from "../components/TranslatedPropControl";
import { MapOverlayContext } from "./MapContextManager";
import { localizedLegendLabel } from "./legendItemLabel";

export interface LegendFocusRequest {
  layerId: string;
  requestId: number;
}

require("../admin/data/arcgis/Accordion.css");

interface BaseLegendItem {
  id: string;
  label: string;
  tableOfContentsItemDetails?: TocMenuItemType;
  isSketchClass?: boolean;
  /** Data tables available for use in a thematic map or other visualization of this layer */
  overlayDataTables?: ClientOverlayDataTableFragment[];
}

interface CustomGLSourceSymbolLegend extends BaseLegendItem {
  type: "CustomGLSourceSymbolLegend";
  supportsDynamicRendering: DynamicRenderingSupportOptions;
  symbols: LegendSymbolItem[];
}

interface GLStyleLegendItem extends BaseLegendItem {
  type: "GLStyleLegendItem";
  /** Table of contents item id */
  legend?: LegendForGLLayers;
}

export type InaturalistLegendItem = BaseLegendItem & {
  type: "InaturalistLegendItem";
  modes:
    | { kind: "single"; layerType: "grid" | "points" | "heatmap" }
    | {
        kind: "split";
        below: "grid" | "heatmap";
        above: "points";
        cutoff: number;
      };
};

export type DataTableLegendItem = BaseLegendItem & {
  type: "DataTableLegendItem";
  tableStableId: string;
  tableName: string;
  column?: string;
  op: DataTableAggregation;
  min: number;
  max: number;
  hasZero?: boolean;
  showValueScale?: boolean;
  /** Query in flight for circle values / bubble scale extents. */
  loading?: boolean;
  /** Failed to load circle values / bubble scale extents. */
  error?: string;
};

export type LegendItem =
  | GLStyleLegendItem
  | CustomGLSourceSymbolLegend
  | InaturalistLegendItem
  | DataTableLegendItem;

const PANEL_WIDTH = 180;

export type LegendProps = {
  backdropBlur?: boolean;
  items: LegendItem[];
  zOrder: { [id: string]: number };
  opacity: { [id: string]: number };
  hiddenItems: string[];
  /** TOC stableIds paint-hidden by the map clock. Distinct from hiddenItems. */
  clockHiddenItems?: string[];
  onHiddenItemsChange?: (id: string, hidden: boolean) => void;
  className?: string;
  loading?: boolean;
  map?: Map;
  maxHeight?: number;
  persistedStateKey?: string;
  editable?: boolean;
  /** Default visibility state of the legend. Only used if no persisted state exists. Defaults to true (hidden) */
  defaultToHidden?: boolean;
  legendFocusRequest?: LegendFocusRequest | null;
  onLegendFocusComplete?: () => void;
  onDataTableActivated?: (layerId: string) => void;
};

export default function Legend({
  className,
  items,
  loading,
  hiddenItems,
  clockHiddenItems,
  onHiddenItemsChange,
  map,
  maxHeight,
  backdropBlur: blur,
  persistedStateKey,
  editable,
  defaultToHidden = true,
  legendFocusRequest,
  onLegendFocusComplete,
  onDataTableActivated,
}: LegendProps) {
  const { t } = useTranslation("homepage");
  const clockHiddenItemSet = useMemo(
    () => new Set(clockHiddenItems || []),
    [clockHiddenItems]
  );
  maxHeight = maxHeight || undefined;
  const [hidden, setHidden, legendRestored] = useLocalForage<boolean>(
    persistedStateKey || "legend",
    defaultToHidden,
    true
  );

  useEffect(() => {
    if (!legendFocusRequest) {
      return;
    }
    setHidden(false);
    const frame = window.requestAnimationFrame(() => {
      const element = document.getElementById(
        `legend-item-${legendFocusRequest.layerId}`
      );
      if (element) {
        element.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
      onLegendFocusComplete?.();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [legendFocusRequest, onLegendFocusComplete, setHidden]);

  const layerEditingContext = useContext(LayerEditingContext);
  return (
    <div
      style={
        blur
          ? {
              backdropFilter: "blur(10px)",
            }
          : {}
      }
      data-testid="map-legend"
      data-legend-restored={legendRestored ? "true" : "false"}
      data-legend-collapsed={hidden ? "true" : "false"}
      className={`${className || ""} rounded ${
        hidden ? "bg-white" : "bg-white/90"
      } ${
        hidden ? "w-auto ring-2 ring-black/10" : "w-64 shadow"
      } text-sm flex flex-col overflow-hidden`}
    >
      <Accordion.Root type="single" value={hidden ? "" : "legend"}>
        <Accordion.Item value="legend">
          <Accordion.Header
            onClick={(e) => {
              setHidden((prev) => !prev);
            }}
            className="flex-none flex p-2 py-1.5 shadow"
          >
            <Accordion.Trigger className="flex w-full AccordionTrigger">
              <span className="flex-1 text-left flex items-center">
                <span>{t("Legend")}</span>
                {loading && !hidden && (
                  <Spinner className="scale-75 transform ml-1" />
                )}
              </span>
              <CaretDownIcon
                className={`w-5 h-5 AccordionChevron ${
                  hidden ? "text-black" : "text-gray-500"
                }`}
                aria-hidden
              />
            </Accordion.Trigger>
          </Accordion.Header>
          <Accordion.Content className="flex-1 max-h-full overflow-y-auto overscroll-contain border-t border-black border-opacity-10">
            <ul
              className="list-none overflow-y-auto pr-1"
              style={{ maxHeight }}
            >
              {items.map((item, i) => {
                if (
                  layerEditingContext?.recentlyDeletedStableIds?.includes(
                    item.id
                  )
                ) {
                  return null;
                }
                return (
                  <LegendListItem
                    editable={editable}
                    onHiddenItemsChange={onHiddenItemsChange}
                    key={item.id}
                    item={item}
                    visible={!hiddenItems || !hiddenItems.includes(item.id)}
                    clockHidden={clockHiddenItemSet.has(item.id)}
                    map={map}
                    skipTopBorder={i === 0}
                    top={i === 0}
                    bottom={i === items.length - 1}
                    onDataTableActivated={onDataTableActivated}
                  />
                );
              })}
            </ul>
          </Accordion.Content>
        </Accordion.Item>
      </Accordion.Root>
    </div>
  );
}

const LegendListItem = memo(function LegendListItem({
  item,
  visible,
  clockHidden,
  map,
  onHiddenItemsChange,
  skipTopBorder,
  editable,
  top,
  bottom,
  onDataTableActivated,
}: {
  item: LegendItem;
  visible: boolean;
  clockHidden?: boolean;
  map?: Map;
  onHiddenItemsChange?: (id: string, hidden: boolean) => void;
  skipTopBorder?: boolean;
  editable?: boolean;
  top?: boolean;
  bottom?: boolean;
  onDataTableActivated?: (layerId: string) => void;
}) {
  const [contextMenuIsOpen, setContextMenuIsOpen] = useState(false);
  const { data: projectMeta } = useCurrentProjectMetadata();
  const { tableOfContentsItems } = useContext(MapOverlayContext);
  const getTranslatedProp = useTranslatedProps();
  const dataTablesFeatureEnabled = Boolean(
    projectMeta?.project?.featureFlags?.dataTables
  );
  const tocItem = item.isSketchClass
    ? undefined
    : tableOfContentsItems?.find((toc) => toc.stableId === item.id);
  const sketchClassId = item.isSketchClass
    ? parseInt(item.id.split("sketch-class-")[1], 10)
    : NaN;
  const sketchClass = Number.isFinite(sketchClassId)
    ? projectMeta?.project?.sketchClasses?.find((sc) => sc.id === sketchClassId)
    : undefined;
  const label = item.isSketchClass
    ? localizedLegendLabel(item.label, sketchClass, "name", getTranslatedProp)
    : localizedLegendLabel(item.label, tocItem, "title", getTranslatedProp);
  const isSingleSymbol =
    item.type !== "DataTableLegendItem" &&
    ((item.type === "GLStyleLegendItem" &&
      item.legend?.type === "SimpleGLLegend" &&
      item.legend.symbol) ||
      (item.type === "CustomGLSourceSymbolLegend" && item.symbols.length <= 1));

  const inatLegendType = useInaturalistLegendType(item, map);
  const { t } = useTranslation("homepage");
  return (
    <ErrorBoundary>
      <li
        id={`legend-item-${item.id}`}
        className={`group ${
          skipTopBorder ? "" : "border-t border-black border-opacity-5"
        } p-2 max-w-full ${
          !visible || clockHidden ? "opacity-50" : "opacity-100"
        }`}
      >
        <div className="flex items-center space-x-2">
          {/* If single-symbol, show inline image */}
          {isSingleSymbol && (
            <div className="items-center justify-center bg-transparent flex-none">
              {item.type === "GLStyleLegendItem" &&
                map &&
                item.legend?.type === "SimpleGLLegend" && (
                  <SimpleSymbol map={map} data={item.legend.symbol} />
                )}
              {item.type === "CustomGLSourceSymbolLegend" &&
                item.symbols.length === 1 && (
                  <LegendImage item={item.symbols[0]} />
                )}
            </div>
          )}
          {/* Title */}
          <span title={label} className="truncate flex-1">
            {label}
          </span>
          {/* Buttons */}
          <div
            className={`${
              contextMenuIsOpen
                ? "opacity-50"
                : "opacity-10 group-hover:opacity-50 focus:opacity-100 focus-visible:opacity-100"
            } flex-none group pl-1 flex items-center space-x-1 `}
          >
            {item.tableOfContentsItemDetails && (
              <DropdownMenu.Root
                onOpenChange={(open) => setContextMenuIsOpen(open)}
              >
                <DropdownMenu.Portal>
                  <TableOfContentsItemMenu
                    items={[item.tableOfContentsItemDetails]}
                    type={DropdownMenu}
                    editable={editable}
                    top={top}
                    bottom={bottom}
                  />
                </DropdownMenu.Portal>
                <DropdownMenu.Trigger asChild>
                  <button
                    aria-label="Open context menu"
                    className={clsx(
                      contextMenuIsOpen
                        ? "opacity-100"
                        : "opacity-80 group-hover:opacity-100 focus:opacity-100"
                    )}
                  >
                    <DotsHorizontalIcon
                      className={`w-5 h-5 text-black  cursor-pointer ${
                        contextMenuIsOpen
                          ? "inline-block bg-gray-200 border border-black border-opacity-20 rounded-full"
                          : "inline-block"
                      } `}
                    />
                  </button>
                </DropdownMenu.Trigger>
              </DropdownMenu.Root>
            )}
            {item.isSketchClass && (
              <DropdownMenu.Root
                onOpenChange={(open) => setContextMenuIsOpen(open)}
              >
                <DropdownMenu.Portal>
                  <SketchClassItemMenu
                    item={item}
                    sketchClassId={parseInt(item.id.split("sketch-class-")[1])}
                    type={DropdownMenu}
                    top={top}
                    bottom={bottom}
                  />
                </DropdownMenu.Portal>
                <DropdownMenu.Trigger asChild>
                  <button
                    aria-label="Open context menu"
                    className={clsx(
                      contextMenuIsOpen
                        ? "opacity-100"
                        : "opacity-80 group-hover:opacity-100 focus:opacity-100"
                    )}
                  >
                    <DotsHorizontalIcon
                      className={`w-5 h-5 text-black  cursor-pointer ${
                        contextMenuIsOpen
                          ? "inline-block bg-gray-200 border border-black border-opacity-20 rounded-full"
                          : "inline-block"
                      } `}
                    />
                  </button>
                </DropdownMenu.Trigger>
              </DropdownMenu.Root>
            )}
            {dataTablesFeatureEnabled &&
              item.overlayDataTables &&
              item.overlayDataTables.length > 0 && (
                <ActivatedDataTableButton
                  layerId={item.id}
                  tocItemId={item.tableOfContentsItemDetails?.id}
                  tables={item.overlayDataTables}
                  onDataTableActivated={onDataTableActivated}
                />
              )}
            <Toggle
              className={`inline-block`}
              onChange={() => {
                if (onHiddenItemsChange) {
                  onHiddenItemsChange(item.id, visible);
                }
              }}
              visible={visible}
            />
          </div>
        </div>
        {clockHidden && (
          <div className="mt-1 flex items-center gap-1 text-xs text-gray-600">
            <ClockIcon className="h-3.5 w-3.5 flex-none" aria-hidden />
            <span>{t("Hidden by time slider")}</span>
          </div>
        )}
        {item.type === "DataTableLegendItem" &&
          item.overlayDataTables &&
          item.overlayDataTables.length > 0 && (
            <DataTableLegendPanel
              key={item.tableStableId}
              layerId={item.id}
              tableStableId={item.tableStableId}
              tableName={item.tableName}
              column={item.column}
              op={item.op}
              min={item.min}
              max={item.max}
              hasZero={item.hasZero}
              showValueScale={item.showValueScale}
              loading={item.loading}
              error={item.error}
              tables={item.overlayDataTables}
              tocItemId={item.tableOfContentsItemDetails?.id}
            />
          )}
        {!isSingleSymbol && item.type !== "DataTableLegendItem" && (
          <ul className="text-sm p-1">
            {item.type === "GLStyleLegendItem" &&
              item.legend?.type === "MultipleSymbolGLLegend" &&
              item.legend.panels.map((panel) => (
                <PanelFactory key={panel.id} map={map} panel={panel} />
              ))}
            {item.type === "CustomGLSourceSymbolLegend" &&
              item.symbols.length > 1 &&
              item.symbols.map((symbol) => {
                return (
                  <li className="flex items-center space-x-2" key={symbol.id}>
                    <LegendImage item={symbol} />
                    <span className="truncate">{symbol.label}</span>
                  </li>
                );
              })}
            {item.type === "InaturalistLegendItem" && inatLegendType && (
              <li>
                <InaturalistLegendPanel type={inatLegendType} />
              </li>
            )}
          </ul>
        )}
      </li>
    </ErrorBoundary>
  );
});

function PanelFactory({ panel, map }: { panel: GLLegendPanel; map?: Map }) {
  return (
    <div>
      {(() => {
        switch (panel.type) {
          case "GLLegendHeatmapPanel":
            return <LegendHeatmapPanel panel={panel} />;
          case "GLLegendGradientPanel":
            return <LegendGradientPanel panel={panel} />;
          case "GLLegendBubblePanel":
            return <LegendBubblePanel panelWidth={PANEL_WIDTH} panel={panel} />;
          case "GLLegendListPanel":
            return <LegendListPanel map={map} panel={panel} />;
          case "GLMarkerSizePanel":
            return <LegendMarkerSizePanel map={map} panel={panel} />;
          case "GLLegendStepPanel":
            return <LegendStepPanel panel={panel} map={map} />;
          case "GLLegendSimpleSymbolPanel":
            return <LegendSimpleSymbolPanel map={map} panel={panel} />;
          case "GLLegendFilterPanel":
            return (
              <div key={panel.id} className="">
                <h3 className="text-xs mt-2 font-mono">{panel.label}</h3>
                <ul className="p-1">
                  {panel.children.map((child) => (
                    <PanelFactory key={child.id} panel={child} map={map} />
                  ))}
                </ul>
              </div>
            );
          default:
            // eslint-disable-next-line i18next/no-literal-string
            return <div>not implemented</div>;
        }
      })()}
    </div>
  );
}

function useInaturalistLegendType(
  item: LegendItem,
  map?: Map
): "grid" | "points" | "heatmap" | null {
  const [currentZoom, setCurrentZoom] = useState<number | null>(null);

  useEffect(() => {
    if (item.type !== "InaturalistLegendItem" || !map) {
      return;
    }
    const handler = () => {
      setCurrentZoom(map.getZoom());
    };
    handler();
    map.on("move", handler);
    return () => {
      map.off("move", handler);
    };
  }, [item, map]);

  return useMemo(() => {
    if (item.type !== "InaturalistLegendItem") {
      return null;
    }
    if (item.modes.kind === "single") {
      return item.modes.layerType;
    }
    const zoom = currentZoom ?? item.modes.cutoff;
    return zoom < item.modes.cutoff ? item.modes.below : item.modes.above;
  }, [item, currentZoom]);
}

function Toggle({
  visible,
  onChange,
  className,
}: {
  visible: boolean;
  onChange?: () => void;
  className?: string;
}) {
  return (
    <button
      aria-label="Hide layer"
      onClick={onChange}
      className={`${className} text-black`}
    >
      {visible ? <EyeOpenIcon /> : <EyeClosedIcon />}
    </button>
  );
}

function LegendImage({
  item,
  className,
}: {
  item: LegendSymbolItem;
  className?: string;
}) {
  return (
    <img
      className={`${className}`}
      alt={item.label}
      src={item.imageUrl}
      width={
        (item.imageWidth || 20) /
        (window.devicePixelRatio > 1 ? window.devicePixelRatio / 1.5 : 1)
      }
      height={
        (item.imageHeight || 20) /
        (window.devicePixelRatio > 1 ? window.devicePixelRatio / 1.5 : 1)
      }
    />
  );
}
