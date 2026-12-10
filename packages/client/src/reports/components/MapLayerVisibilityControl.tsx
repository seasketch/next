import { useContext, useMemo, useCallback } from "react";
import { LayerTreeContext, MapManagerContext } from "../../dataLayers/MapContextManager";
import { useTranslation } from "react-i18next";
import VisibilityCheckboxAnimated from "../../dataLayers/tableOfContents/VisibilityCheckboxAnimated";
import { LayersIcon, LockClosedIcon } from "@radix-ui/react-icons";
import { useOverlayLayerAvailability } from "../hooks/useOverlayLayerAvailability";
import RestrictedLayerTogglePopover from "./RestrictedLayerTogglePopover";

interface MapLayerVisibilityControlProps {
  stableId: string | null | undefined;
}

export default function MapLayerVisibilityControl({
  stableId,
}: MapLayerVisibilityControlProps) {
  const mapContext = useContext(LayerTreeContext);
  const { manager } = useContext(MapManagerContext);
  const { hasCatalog, catalogReady, isLayerAvailable } =
    useOverlayLayerAvailability();
  const { t } = useTranslation("reports");

  // Get layer state and compute visibility, loading, and error
  const { isVisible, isLoading, error } = useMemo(() => {
    if (!stableId || !mapContext?.layerStatesByTocStaticId) {
      return { isVisible: false, isLoading: false, error: null };
    }
    const layerState = mapContext.layerStatesByTocStaticId[stableId];
    if (!layerState) {
      return { isVisible: false, isLoading: false, error: null };
    }

    // Layer is visible if visible=true and hidden is not true
    const visible = layerState.visible === true && layerState.hidden !== true;
    const loading = layerState.loading || false;
    // Convert Error object to string if needed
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

  // Don't render if MapContext is not available or stableId is missing
  if (!manager || !stableId) {
    return null;
  }

  const label = t("Show this layer on the map", {
    defaultValue: "Show this layer on the map",
  });

  if (isInaccessible) {
    return (
      <div className="px-4 py-2 mt-2 -mx-4">
        <RestrictedLayerTogglePopover>
          <button
            type="button"
            className="flex items-center space-x-2 text-gray-500 cursor-not-allowed text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded"
            data-testid="map-layer-visibility-control-locked"
          >
            <LockClosedIcon
              className="w-4 h-4 text-gray-400 flex-shrink-0"
              aria-hidden
            />
            <VisibilityCheckboxAnimated
              id={stableId}
              disabled={true}
              visibility={false}
              loading={false}
              className="flex-none opacity-60"
            />
            <span className="text-sm text-gray-500 select-none flex-1">
              {label}
            </span>
          </button>
        </RestrictedLayerTogglePopover>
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
}
