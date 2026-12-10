import { useContext, useMemo } from "react";
import { useTranslation } from "react-i18next";
import VisibilityCheckboxAnimated from "../../dataLayers/tableOfContents/VisibilityCheckboxAnimated";
import { LayerTreeContext, MapManagerContext } from "../../dataLayers/MapContextManager";
import { ReportWidget } from "./reportWidgetShared";
import { ReportWidgetTooltipControls } from "../../editor/TooltipMenu";
import { LayerToggleTooltipControlsBase } from "./LayerToggleControls";
import { useOverlayLayerAvailability } from "../hooks/useOverlayLayerAvailability";
import RestrictedLayerTogglePopover from "../components/RestrictedLayerTogglePopover";

type InlineLayerToggleSettings = {
  stableId?: string;
  label?: string;
};

export const InlineLayerToggle: ReportWidget<InlineLayerToggleSettings> = ({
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

  if (!stableId || !manager) {
    return null;
  }

  const isInaccessible =
    hasCatalog && catalogReady && !isLayerAvailable(stableId);
  const isWaitingForCatalog = hasCatalog && !catalogReady;

  if (isInaccessible) {
    return (
      <RestrictedLayerTogglePopover>
        <button
          type="button"
          className="inline-flex items-center gap-1 align-middle text-gray-500 cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded"
          data-testid="inline-layer-toggle-locked"
        >
          <VisibilityCheckboxAnimated
            id={stableId}
            disabled={true}
            visibility={false}
            loading={false}
            className="flex-none opacity-60"
          />
          <span className="text-sm text-gray-500 select-none">{label}</span>
        </button>
      </RestrictedLayerTogglePopover>
    );
  }

  const handleToggle = () => {
    if (isWaitingForCatalog) return;
    if (isVisible) {
      manager?.hideTocItems?.([stableId]);
    } else {
      manager?.showTocItems?.([stableId]);
    }
  };

  return (
    <span className="inline-flex items-center gap-1 align-middle">
      <VisibilityCheckboxAnimated
        id={stableId}
        onClick={isWaitingForCatalog ? undefined : handleToggle}
        disabled={isWaitingForCatalog}
        visibility={isVisible}
        loading={isLoading}
        error={error || undefined}
        className="flex-none"
      />
      <button
        type="button"
        onClick={isWaitingForCatalog ? undefined : handleToggle}
        disabled={isWaitingForCatalog}
        className={`text-sm select-none ${
          isWaitingForCatalog
            ? "text-gray-500"
            : "text-gray-700 cursor-pointer hover:underline"
        }`}
      >
        {label}
      </button>
    </span>
  );
};

export const InlineLayerToggleTooltipControls: ReportWidgetTooltipControls = ({
  node,
  onUpdate,
}) => {
  const { t } = useTranslation("admin:reports");
  const componentSettings = node.attrs?.componentSettings || {};

  return (
    <LayerToggleTooltipControlsBase
      componentSettings={componentSettings}
      onUpdate={onUpdate}
      widgetLabel={t("Inline Layer Toggle")}
    />
  );
};
