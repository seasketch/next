import { Route, Switch, useRouteMatch } from "react-router-dom";
import getSlug from "../../getSlug";
import MapboxMap from "../../components/MapboxMap";
import LayerAdminSidebar from "./LayerAdminSidebar";
import { useProjectRegionQuery } from "../../generated/graphql";
import bbox from "@turf/bbox";
import {
  LegendsContext,
  MapManagerContext,
  MapOverlayContext,
} from "../../dataLayers/MapContextManager";
import BasemapContextProvider from "../../dataLayers/BasemapContext";
import MapManagerContextProvider from "../../dataLayers/MapManagerContextProvider";
import MapUIProvider from "../../dataLayers/MapUIContext";
import useMapData from "../../dataLayers/useMapData";
import DataUploadDropzone from "../uploads/ProjectBackgroundJobContext";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import Legend, { LegendFocusRequest } from "../../dataLayers/Legend";
import useCommonLegendProps from "../../dataLayers/useCommonLegendProps";
import { TableOfContentsMetadataModalProvider } from "../../dataLayers/TableOfContentsMetadataModal";
import { LayerEditingContextProvider } from "./LayerEditingContext";
import { DataDownloadModalProvider } from "../../dataLayers/DataDownloadModal";
import { useCallback, useContext, useState } from "react";
import useDataTableActivationFeedback from "../../dataLayers/useDataTableActivationFeedback";
import { ToastViewport } from "../../components/Toast";
import LayerLinkProvider from "../../dataLayers/LayerLinkProvider";

/**
 * Reads legend state from context so it stays in sync with the manager.
 */
function DataSettingsLegend() {
  const { manager } = useContext(MapManagerContext);
  const overlayState = useContext(MapOverlayContext);
  const legendsState = useContext(LegendsContext);
  const [legendFocusRequest, setLegendFocusRequest] =
    useState<LegendFocusRequest | null>(null);
  const legendProps = useCommonLegendProps(
    {
      layerStatesByTocStaticId: overlayState.layerStatesByTocStaticId,
      legends: legendsState.legends,
    },
    manager,
    {}
  );

  const onDataTableActivated = useCallback((layerId: string) => {
    setLegendFocusRequest({ layerId, requestId: Date.now() });
  }, []);
  const onLegendFocusComplete = useCallback(() => {
    setLegendFocusRequest(null);
  }, []);
  useDataTableActivationFeedback(onDataTableActivated);

  if (legendProps.items.length === 0) return null;
  return (
    <div className="absolute ml-5 top-5 z-10">
      <Legend
        editable
        backdropBlur
        maxHeight={800}
        opacity={{}}
        zOrder={{}}
        map={manager?.map}
        {...legendProps}
        legendFocusRequest={legendFocusRequest}
        onLegendFocusComplete={onLegendFocusComplete}
        onDataTableActivated={onDataTableActivated}
      />
      <ToastViewport className="pointer-events-none absolute left-full top-0 ml-2 z-20" />
    </div>
  );
}

export default function DataSettings() {
  const { path } = useRouteMatch();
  const slug = getSlug();
  const {
    basemaps,
    dataLayers,
    dataSources,
    tableOfContentsItems,
    layersAndSourcesLoaded,
    layersAndSourcesError,
    retryLayersAndSources,
  } = useMapData({ draft: true });
  const { data } = useProjectRegionQuery({
    variables: { slug },
  });

  const bounds = data?.projectBySlug
    ? (bbox(data.projectBySlug.region.geojson) as [
        number,
        number,
        number,
        number
      ])
    : undefined;

  return (
    <DndProvider backend={HTML5Backend}>
      <BasemapContextProvider
        basemaps={basemaps}
        preferencesKey={`${slug}-data-settings-basemap`}
      >
        <MapOverlayContext.Provider
          value={{
            layerStatesByTocStaticId: {},
            styleHash: "",
            dataLayers,
            dataSources,
            tableOfContentsItems,
            layersAndSourcesLoaded,
            layersAndSourcesError,
            retryLayersAndSources,
          }}
        >
          <MapManagerContextProvider
            preferencesKey={`${slug}-data-settings`}
            enableTemporal
          >
            <MapUIProvider preferencesKey={`${slug}-data-settings-ui`}>
              <LayerLinkProvider place="admin">
                <TableOfContentsMetadataModalProvider>
                  <LayerEditingContextProvider>
                    <DataDownloadModalProvider>
                      <Switch>
                        <Route path={`${path}`}>
                          <DataUploadDropzone
                            slug={slug}
                            className="flex flex-row h-screen"
                          >
                            <div className="h-full w-128">
                              <LayerAdminSidebar />
                            </div>
                            <div className="flex-1 h-full">
                              <DataSettingsLegend />
                              {data?.projectBySlug && (
                                <MapboxMap bounds={bounds} className="h-full" />
                              )}
                            </div>
                          </DataUploadDropzone>
                        </Route>
                      </Switch>
                    </DataDownloadModalProvider>
                  </LayerEditingContextProvider>
                </TableOfContentsMetadataModalProvider>
              </LayerLinkProvider>
            </MapUIProvider>
          </MapManagerContextProvider>
        </MapOverlayContext.Provider>
      </BasemapContextProvider>
    </DndProvider>
  );
}
