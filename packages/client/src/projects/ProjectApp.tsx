import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import bytes from "bytes";
import { BookmarkIcon } from "@heroicons/react/outline";
import * as Popover from "@radix-ui/react-popover";
import React, {
  Suspense,
  useState,
  useMemo,
  useCallback,
  useContext,
  useEffect,
} from "react";
import { Route, useHistory, useParams, useRouteMatch } from "react-router-dom";
import MapboxMap from "../components/MapboxMap";
import {
  MapManagerContext,
  MapOverlayContext,
} from "../dataLayers/MapContextManager";
import BasemapContextProvider from "../dataLayers/BasemapContext";
import MapManagerContextProvider from "../dataLayers/MapManagerContextProvider";
import MapUIProvider from "../dataLayers/MapUIContext";
import {
  ParticipationStatus,
  TableOfContentsItem,
  useProjectMetadataQuery,
} from "../generated/graphql";
import Toolbar from "./Toolbar";
import { Trans, useTranslation } from "react-i18next";
import ProjectAppSidebar from "./ProjectAppSidebar";
import { AnimatePresence, motion } from "framer-motion";
import BasemapControl from "../dataLayers/BasemapControl";
import useMapData from "../dataLayers/useMapData";
import Spinner from "../components/Spinner";
import OfflineToastNotification from "../offline/OfflineToastNotification";
import OfflineResponsesToastNotification from "../offline/OfflineResponsesToastNotification";
import UserProfileModal from "./UserProfileModal";
import SketchUIStateContextProvider from "./Sketches/SketchUIStateContextProvider";
import {
  Measure,
  ResetToProjectBounds,
  ShowCoordinates,
  ShowFPSMeter,
  ShowScaleBar,
} from "../draw/MapSettingsPopup";
import { MeasureControlContextProvider } from "../MeasureControl";
import ProjectMapLegend from "./ProjectMapLegend";
import { TableOfContentsMetadataModalProvider } from "../dataLayers/TableOfContentsMetadataModal";
import { DataDownloadModalProvider } from "../dataLayers/DataDownloadModal";
import AboutPage from "./AboutPage";
import getSlug from "../getSlug";
import ReportPublishedDataPrefetch from "./ReportPublishedDataPrefetch";
import { HomepageFlyoutProvider } from "./HomepageFlyoutContext";
import LayerLinkProvider from "../dataLayers/LayerLinkProvider";
import MapViewBookmarkModal from "../dataLayers/MapViewBookmarkModal";
import BookmarkLinkRoute from "./BookmarkLinkRoute";

const LazyOverlays = React.lazy(
  () => import(/* webpackChunkName: "Overlays" */ "./OverlayLayers")
);
const LazySketchingTools = React.lazy(
  () => import(/* webpackChunkName: "Sketching" */ "./Sketches/SketchingTools")
);
const LazyForums = React.lazy(
  () => import(/* webpackChunkName: "Forums" */ "./Forums/Forums")
);
const LazyCacheSettingsPage = React.lazy(
  () =>
    import(
      /* webpackChunkName: "CacheSettingsPage" */ "../auth/CacheSettingsPage"
    )
);

/**
 * Small component that reads MapContext to provide map settings actions.
 * Isolated so that map context state changes only re-render this subtree
 * rather than the entire ProjectApp.
 */
function MapSettingsActions({
  onCreateBookmark,
}: {
  onCreateBookmark: () => void;
}) {
  const { manager } = useContext(MapManagerContext);
  const { t } = useTranslation("mapBookmarks");
  return (
    <>
      <ResetToProjectBounds mapContextManager={manager} />
      <Popover.Close asChild>
        <button
          type="button"
          className="flex w-full cursor-pointer items-center rounded px-3 py-2 text-left outline-0 hover:bg-gray-100 focus-visible:ring-2 dark:hover:bg-gray-700 dark:hover:bg-opacity-50"
          onClick={onCreateBookmark}
        >
          <h4 className="flex-1">{t("Create Map Bookmark")}</h4>
          <BookmarkIcon className="h-5 w-5" />
        </button>
      </Popover.Close>
      <ShowScaleBar />
      <ShowCoordinates />
      <Measure />
      <ShowFPSMeter />
    </>
  );
}

export default function ProjectApp() {
  const [mapContainerPortal, setMapContainerPortal] =
    useState<null | HTMLDivElement>(null);
  const slug = getSlug();
  const history = useHistory();
  const { location } = history;
  const { slug: routeSlug } = useParams<{ slug: string }>();
  const showSidebar = useRouteMatch<{ sidebar: string }>(
    // eslint-disable-next-line
    `/${routeSlug}/app/:sidebar`
  );

  const { data } = useProjectMetadataQuery({
    variables: { slug },
    skip: !slug,
  });

  // Sign-in from a project returns to this url with ?pj. Send a signed-in
  // person who has not shared a profile to the join page.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (!params.has("pj") || !data?.me) {
      return;
    }
    const participation = data.project?.sessionParticipationStatus;
    if (!participation) {
      return;
    }
    if (participation === ParticipationStatus.ParticipantSharedProfile) {
      history.replace(location.pathname);
      return;
    }
    history.replace(
      `/${routeSlug}/join?redirectUrl=${encodeURIComponent(location.pathname)}`
    );
  }, [
    data?.me,
    data?.project?.sessionParticipationStatus,
    history,
    location.pathname,
    location.search,
    routeSlug,
  ]);

  const {
    basemaps,
    dataLayers,
    dataSources,
    tableOfContentsItems,
    layersAndSourcesLoaded,
    layersAndSourcesError,
    retryLayersAndSources,
  } = useMapData();

  const [expandSidebar, setExpandSidebar] = useState(!showSidebar);

  const { t } = useTranslation("sidebar");
  const sidebarTitles: { [key: string]: string } = {
    maps: t("Maps"),
    overlays: t("Overlay Layers"),
    sketches: t("Sketching Tools"),
    forums: t("Discussion Forums"),
    settings: t("Cache Settings"),
    about: t("About this Project"),
    accessibility: t("Accessibility"),
  };
  const onExpandSidebar = useCallback(() => {
    setExpandSidebar((prev) => !prev);
    history.replace(`/${routeSlug}/app`);
  }, [setExpandSidebar, history, routeSlug]);

  const dark = true;
  const [mapBookmarkOpen, setMapBookmarkOpen] = useState(false);
  const mapSettingsActions = useMemo(
    () => (
      <MapSettingsActions onCreateBookmark={() => setMapBookmarkOpen(true)} />
    ),
    []
  );

  const onRequestSidebarClose = useCallback(() => {
    setExpandSidebar(false);
  }, [setExpandSidebar]);

  return (
    <div
      className="h-screen overflow-hidden flex flex-col ml-14"
      style={{ width: "calc(100vw - 3.5rem)" }}
    >
      <ReportPublishedDataPrefetch
        sketchClasses={data?.project?.sketchClasses}
      />
      <DndProvider backend={HTML5Backend}>
        <BasemapContextProvider
          basemaps={basemaps}
          preferencesKey={`${slug}-homepage-basemap`}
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
              preferencesKey={`${slug}-homepage`}
              cacheSize={bytes("200mb")}
              containerPortal={mapContainerPortal}
              enableTemporal
            >
              <LayerLinkProvider>
              <BookmarkLinkRoute />
              <MapUIProvider
                preferencesKey={`${slug}-homepage-ui`}
                defaultShowScale={data?.project?.showScalebarByDefault || false}
              >
                <MeasureControlContextProvider>
                  <SketchUIStateContextProvider
                    preferencesKey={`${slug}-homepage-sketches`}
                  >
                    <DataDownloadModalProvider>
                      <TableOfContentsMetadataModalProvider>
                        <HomepageFlyoutProvider>
                        <Toolbar
                          dark={dark}
                          onExpand={onExpandSidebar}
                          expanded={expandSidebar}
                        />
                        <Route path={`/${routeSlug}/profile`}>
                          <UserProfileModal
                            onRequestClose={() =>
                              history.push(`/${routeSlug}/app`)
                            }
                          />
                        </Route>
                        <AnimatePresence initial={false}>
                          <ProjectAppSidebar
                            title={
                              sidebarTitles[
                                showSidebar?.params["sidebar"] || ""
                              ]
                            }
                            onClose={() => history.replace(`/${routeSlug}/app`)}
                            dark={dark}
                            hidden={
                              Boolean(!showSidebar) ||
                              showSidebar?.params["sidebar"] === "embed"
                            }
                            noPadding={
                              /sketches/.test(history.location.pathname) ||
                              /forums/.test(history.location.pathname) ||
                              /overlays/.test(history.location.pathname)
                            }
                          >
                            <Suspense
                              fallback={
                                <div className="flex mt-10 items-center justify-center self-center place-items-center justify-items-center">
                                  <Spinner />
                                </div>
                              }
                            >
                              <motion.div
                                initial={{ opacity: 0 }}
                                animate={{ opacity: 1 }}
                                exit={{ opacity: 0 }}
                                transition={{ duration: 0.2 }}
                                className={`flex flex-col ${
                                  /app\/forums\//.test(location.pathname)
                                    ? "max-h-full overflow-hidden fffff"
                                    : ""
                                }`}
                              >
                                <Route path={`/${routeSlug}/app/about`}>
                                  <AboutPage />
                                </Route>
                                <Route path={`/${routeSlug}/app/maps`}>
                                  <BasemapControl />
                                </Route>
                                <Route path={`/${routeSlug}/app/overlays`}>
                                  <LazyOverlays
                                    layers={dataLayers || []}
                                    sources={dataSources || []}
                                    items={
                                      (tableOfContentsItems ||
                                        []) as TableOfContentsItem[]
                                    }
                                  />
                                </Route>
                                <Route
                                  children={(match) => {
                                    return (
                                      <LazyForums
                                        hidden={!Boolean(match.match?.url)}
                                        forumId={
                                          match.match &&
                                          match.match.params &&
                                          "id" in match.match.params
                                            ? parseInt(match.match.params.id)
                                            : undefined
                                        }
                                        topicId={
                                          match.match &&
                                          match.match.params &&
                                          "topicId" in match.match.params
                                            ? parseInt(
                                                match.match.params.topicId
                                              )
                                            : undefined
                                        }
                                        postNewTopic={Boolean(
                                          match.match?.path &&
                                            /new-post/.test(match.match.path)
                                        )}
                                      />
                                    );
                                  }}
                                  path={[
                                    `/${routeSlug}/app/forums/:id/new-post`,
                                    `/${routeSlug}/app/forums/:id/:topicId`,
                                    `/${routeSlug}/app/forums/:id`,
                                    `/${routeSlug}/app/forums`,
                                  ]}
                                />
                                <Route
                                  children={(match) => (
                                    <LazySketchingTools
                                      hidden={!Boolean(match.match)}
                                    />
                                  )}
                                  path={`/${routeSlug}/app/sketches`}
                                />
                                <Route path={`/${routeSlug}/app/settings`}>
                                  <LazyCacheSettingsPage />
                                </Route>
                                <Route path={`/${routeSlug}/app/accessibility`}>
                                  <div className="space-y-2 mt-2">
                                    <p className="text-sm">
                                      <Trans ns="accessibility">
                                        Our team is committed to making
                                        SeaSketch accessible to all users,
                                        including those with disabilities. We
                                        strive to follow the Web Content
                                        Accessibility Guidelines (WCAG) to
                                        ensure a seamless experience,
                                        particularly around keyboard navigation
                                        and overall usability. While we
                                        continually work to improve
                                        accessibility, we welcome feedback from
                                        our users. If you encounter any issues
                                        or have suggestions, please contact us
                                        at{" "}
                                        <a
                                          className="text-primary-500"
                                          href="mailto:accessibility@seasketch.org"
                                        >
                                          accessibility@seasketch.org
                                        </a>
                                        .
                                      </Trans>
                                    </p>
                                    <h3 className="pt-5">
                                      <Trans ns="accessibility">
                                        Recent Updates
                                      </Trans>
                                    </h3>
                                    <div>
                                      <h4 className="text-sm font-bold text-gray-700">
                                        {new Date(
                                          "Jan 29 2025"
                                        ).toLocaleDateString()}
                                      </h4>
                                      <p className="text-sm">
                                        <Trans ns="accessibility">
                                          We conducted a comprehensive review of
                                          the SeaSketch interface to improve
                                          accessibility. Users can now fully
                                          navigate basemaps, overlay layers, and
                                          discussion forums using only keyboard
                                          input. Additionally, we have
                                          implemented numerous ARIA attributes
                                          to enhance compatibility with screen
                                          readers and other assistive
                                          technologies, ensuring a more
                                          inclusive experience for all users.
                                        </Trans>
                                      </p>
                                    </div>
                                  </div>
                                </Route>
                              </motion.div>
                            </Suspense>
                          </ProjectAppSidebar>
                        </AnimatePresence>
                        <div className="flex flex-grow w-full h-full">
                          <ProjectMapLegend
                            showByDefault={
                              data?.project?.showLegendByDefault || false
                            }
                            toolbarExpanded={expandSidebar}
                            sidebarOpen={Boolean(showSidebar)}
                          />
                          <MapboxMap
                            className="ml-2"
                            showNavigationControls
                            navigationControlsLocation="top-right"
                            onRequestSidebarClose={onRequestSidebarClose}
                            mapSettingsPopupActions={mapSettingsActions}
                          />
                          <AnimatePresence>
                            {mapBookmarkOpen && (
                              <MapViewBookmarkModal
                                key="map-view-bookmark-modal"
                                onClose={() => setMapBookmarkOpen(false)}
                              />
                            )}
                          </AnimatePresence>
                          <div
                            className="absolute flex items-center justify-center h-full pointer-events-none"
                            style={{ width: "calc(100vw - 3.5rem)" }}
                            ref={setMapContainerPortal}
                          ></div>
                        </div>
                        <OfflineToastNotification />
                        <OfflineResponsesToastNotification />
                        </HomepageFlyoutProvider>
                      </TableOfContentsMetadataModalProvider>
                    </DataDownloadModalProvider>
                  </SketchUIStateContextProvider>
                </MeasureControlContextProvider>
              </MapUIProvider>
              </LayerLinkProvider>
            </MapManagerContextProvider>
          </MapOverlayContext.Provider>
        </BasemapContextProvider>
      </DndProvider>
    </div>
  );
}
