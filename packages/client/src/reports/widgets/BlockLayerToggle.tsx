import { useContext, useMemo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { LayersIcon, LockClosedIcon } from "@radix-ui/react-icons";
import VisibilityCheckboxAnimated from "../../dataLayers/tableOfContents/VisibilityCheckboxAnimated";
import {
  LayerTreeContext,
  MapManagerContext,
} from "../../dataLayers/MapContextManager";
import { ReportWidget } from "./reportWidgetShared";
import { ReportWidgetTooltipControls } from "../../editor/TooltipMenu";
import { LayerToggleTooltipControlsBase } from "./LayerToggleControls";
import { useOverlayLayerAvailability } from "../hooks/useOverlayLayerAvailability";

type BlockLayerToggleSettings = {
  stableId?: string;
  label?: string;
};

export const BlockLayerToggle: ReportWidget<BlockLayerToggleSettings> = ({
  componentSettings,
  sources,
}) => {
  const mapContext = useContext(LayerTreeContext);
  const { manager } = useContext(MapManagerContext);
  const { hasCatalog, catalogReady, isLayerAvailable } =
    useOverlayLayerAvailability();
  const { t } = useTranslation("reports");
  const stableId = componentSettings?.stableId;

  const overlayTitle = useMemo(() => {
    const match = sources.find(
      (s) => s.tableOfContentsItem?.stableId === stableId
    );
    return match?.tableOfContentsItem?.title;
  }, [sources, stableId]);

  const label =
    componentSettings?.label || overlayTitle || t("Show this layer on the map");

  const { isVisible, isLoading, error } = useMemo(() => {
    if (!stableId || !mapContext?.layerStatesByTocStaticId) {
      return { isVisible: false, isLoading: false, error: null };
    }
    const layerState = mapContext.layerStatesByTocStaticId[stableId];
    if (!layerState) {
      return { isVisible: false, isLoading: false, error: null };
    }
    const visible = layerState.visible === true && layerState.hidden !== true;
    const loading = layerState.loading || false;
    const errorString = layerState.error
      ? layerState.error instanceof Error
        ? layerState.error.message
        : String(layerState.error)
      : null;
    return { isVisible: visible, isLoading: loading, error: errorString };
  }, [stableId, mapContext?.layerStatesByTocStaticId]);

  const isInaccessible =
    hasCatalog && catalogReady && !isLayerAvailable(stableId);
  const isWaitingForCatalog = hasCatalog && !catalogReady;

  const handleToggle = useCallback(() => {
    if (!manager || !stableId || isInaccessible || isWaitingForCatalog) return;
    if (isVisible) {
      manager.hideTocItems([stableId]);
    } else {
      manager.showTocItems([stableId]);
    }
  }, [manager, stableId, isVisible, isInaccessible, isWaitingForCatalog]);

  if (!stableId) {
    return null;
  }

  if (isInaccessible) {
    return (
      <div
        className="flex items-start space-x-2 px-4 py-2 mt-2 -mx-4 text-gray-500"
        data-testid="block-layer-toggle-locked"
      >
        <LockClosedIcon
          className="w-4 h-4 text-gray-400 flex-shrink-0 mt-0.5"
          aria-hidden
        />
        <VisibilityCheckboxAnimated
          id={stableId}
          disabled={true}
          visibility={false}
          loading={false}
          className="flex-none mt-0.5 opacity-60"
        />
        <div className="flex-1 min-w-0 select-none">
          <div className="text-sm text-gray-500">{label}</div>
          <div className="text-xs text-gray-500 mt-0.5">
            {t(
              "This layer cannot be toggled because you do not have access to visualize it due to access control settings."
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center space-x-2 px-4 py-2 mt-2 -mx-4">
      <LayersIcon className="w-4 h-4 text-gray-600 flex-shrink-0" />
      <VisibilityCheckboxAnimated
        id={stableId}
        onClick={isWaitingForCatalog ? undefined : handleToggle}
        disabled={isWaitingForCatalog}
        visibility={isVisible}
        loading={isLoading}
        error={error || undefined}
        className="flex-none"
      />
      <label
        className={`text-sm select-none flex-1 ${
          isWaitingForCatalog
            ? "text-gray-500"
            : "text-gray-700 cursor-pointer"
        }`}
        onClick={isWaitingForCatalog ? undefined : handleToggle}
      >
        {label}
      </label>
    </div>
  );
};

export const BlockLayerToggleTooltipControls: ReportWidgetTooltipControls = ({
  node,
  onUpdate,
}) => {
  const { t } = useTranslation("admin:reports");
  const componentSettings = node.attrs?.componentSettings || {};
  return (
    <LayerToggleTooltipControlsBase
      componentSettings={componentSettings}
      onUpdate={onUpdate}
      widgetLabel={t("Block Layer Toggle")}
    />
  );
};
