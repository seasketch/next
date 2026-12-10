import { useCallback, useContext, useMemo } from "react";
import { LayerTreeContext } from "../../dataLayers/MapContextManager";

/**
 * Checks whether a layer stableId is present in the current user's overlay
 * table of contents so map visibility toggles in reports can be hidden or
 * locked when the user does not have access to visualize the layer on the map.
 *
 * When mounted outside a map (e.g. the Admin Report Editor), `tableOfContentsItems`
 * is undefined and `hasCatalog` is false, so toggles remain visible as previews.
 */
export function useOverlayLayerAvailability() {
  const mapContext = useContext(LayerTreeContext);
  const tableOfContentsItems = mapContext?.tableOfContentsItems;
  const layersAndSourcesLoaded = mapContext?.layersAndSourcesLoaded;

  const hasCatalog = tableOfContentsItems !== undefined;
  const catalogReady = hasCatalog && layersAndSourcesLoaded !== false;

  const availableStableIds = useMemo(() => {
    if (!tableOfContentsItems) {
      return null;
    }
    const ids = new Set<string>();
    for (const item of tableOfContentsItems) {
      if (item.isFolder || item.dataLayerId == null) {
        continue;
      }
      if (item.stableId) {
        ids.add(item.stableId);
      }
      if (item.geoprocessingReferenceId) {
        ids.add(item.geoprocessingReferenceId);
      }
    }
    return ids;
  }, [tableOfContentsItems]);

  const isLayerAvailable = useCallback(
    (stableId: string | null | undefined): boolean => {
      if (!stableId) {
        return false;
      }
      if (!hasCatalog) {
        return true;
      }
      return availableStableIds ? availableStableIds.has(stableId) : false;
    },
    [hasCatalog, availableStableIds]
  );

  return {
    hasCatalog,
    catalogReady,
    isLayerAvailable,
  };
}
