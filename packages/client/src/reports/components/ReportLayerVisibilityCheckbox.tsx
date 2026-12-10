import { useContext, useMemo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import {
  LayerTreeContext,
  MapManagerContext,
} from "../../dataLayers/MapContextManager";
import VisibilityCheckboxAnimated from "../../dataLayers/tableOfContents/VisibilityCheckboxAnimated";
import { useOverlayLayerAvailability } from "../hooks/useOverlayLayerAvailability";
import RestrictedLayerTogglePopover from "./RestrictedLayerTogglePopover";

interface ReportLayerVisibilityCheckboxProps {
  stableId: string;
  className?: string;
}

/**
 * A self-contained layer visibility checkbox for report widgets. Pulls in map
 * context internally so that parent components (e.g. table widgets) don't need
 * to subscribe to layer state updates. When layer visibility changes, only this
 * small component re-renders—not the entire table.
 */
export default function ReportLayerVisibilityCheckbox({
  stableId,
  className,
}: ReportLayerVisibilityCheckboxProps) {
  const mapContext = useContext(LayerTreeContext);
  const { manager } = useContext(MapManagerContext);
  const { hasCatalog, catalogReady, isLayerAvailable } =
    useOverlayLayerAvailability();
  const { t } = useTranslation("reports");

  const { isVisible, isLoading, error } = useMemo(() => {
    if (!mapContext?.layerStatesByTocStaticId) {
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
    if (!manager || isInaccessible || isWaitingForCatalog) return;
    if (isVisible) {
      manager.hideTocItems?.([stableId]);
    } else {
      manager.showTocItems?.([stableId]);
    }
  }, [manager, stableId, isVisible, isInaccessible, isWaitingForCatalog]);

  if (isInaccessible) {
    return (
      <RestrictedLayerTogglePopover>
        <button
          type="button"
          aria-label={t("Layer restricted by access controls")}
          className="inline-flex items-center justify-center rounded cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          data-testid="restricted-layer-checkbox-trigger"
        >
          <VisibilityCheckboxAnimated
            id={stableId}
            disabled={true}
            visibility={false}
            loading={false}
            className={`${className || ""} opacity-60`.trim()}
          />
        </button>
      </RestrictedLayerTogglePopover>
    );
  }

  return (
    <VisibilityCheckboxAnimated
      id={stableId}
      onClick={isWaitingForCatalog ? undefined : handleToggle}
      disabled={!manager || isWaitingForCatalog}
      visibility={isVisible}
      loading={isLoading}
      error={error || undefined}
      className={className}
    />
  );
}
