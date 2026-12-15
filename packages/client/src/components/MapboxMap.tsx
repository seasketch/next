import mapboxgl, { Map, MapboxOptions } from "mapbox-gl";
import ReactDOM, { createPortal } from "react-dom";
import React, {
  useEffect,
  useLayoutEffect,
  useState,
  useRef,
  useContext,
  ReactNode,
  useMemo,
} from "react";
import { MapManagerContext } from "../dataLayers/MapContextManager";
import { MapTemporalEnabledContext } from "../dataLayers/MapTemporalStateContext";
import { BasemapContext } from "../dataLayers/BasemapContext";
import { MapUIStateContext } from "../dataLayers/MapUIContext";
import { motion, AnimatePresence } from "framer-motion";
import Spinner from "./Spinner";
import { Trans } from "react-i18next";
import { currentSidebarState } from "../projects/ProjectAppSidebar";
import {
  timeSliderLeadingInset,
  useHomepageFlyoutState,
} from "../projects/HomepageFlyoutContext";
import MapBookmarkDetailsOverlay from "./MapBookmarkDetailsOverlay";
import LayerLinkModal from "../dataLayers/LayerLinkModal";
import { MapBookmarkKind } from "../generated/graphql";
import { CogIcon } from "@heroicons/react/outline";
import { MeasurementToolsOverlay } from "../MeasureControl";
import SidebarPopup from "../dataLayers/SidebarPopup";
import DataTablesPopupFooter from "../dataLayers/DataTablesPopupFooter";
import TimeSlider from "../dataLayers/TimeSlider";
import DataTableValueTooltip from "../dataLayers/DataTableValueTooltip";
import { placeMapTooltip } from "./placeMapTooltip";
import clsx from "clsx";
import * as Popover from "@radix-ui/react-popover";
import { Cross2Icon } from "@radix-ui/react-icons";
import INaturalistProjectCallToAction from "../admin/data/INaturalistProjectCallToAction";
import useDialog from "./useDialog";
import { mapLoadFailureKind } from "../useMapboxStyle";

export interface OverlayMapProps {
  onLoad?: (map: Map) => void;
  className?: string;
  bounds?: [number, number, number, number];
  initOptions?: Partial<MapboxOptions>;
  hideDrawControls?: boolean;
  showNavigationControls?: boolean;
  /** Defaults to true */
  interactive?: boolean;
  onClickNonInteractive?: () => void;
  lazyLoadReady?: boolean;
  navigationControlsLocation?:
    | "top-right"
    | "top-left"
    | "bottom-right"
    | "bottom-left";
  mapSettingsPopupActions?: ReactNode;
  onRequestSidebarClose?: () => void;
}

mapboxgl.prewarm();

export default React.memo(function MapboxMap(props: OverlayMapProps) {
  const [map, setMap] = useState<Map>();
  const mapContainer = useRef<HTMLDivElement>(null);
  const uiState = useContext(MapUIStateContext);
  const basemapState = useContext(BasemapContext);
  const { manager, ready, styleError } = useContext(MapManagerContext);
  const temporalEnabled = useContext(MapTemporalEnabledContext);
  const [showSpinner, setShowSpinner] = useState(true);
  const [mapLoadError, setMapLoadError] = useState<
    "missing-token" | "unavailable" | null
  >(null);
  const [bookmarkDetails, setBookmarkDetails] = useState<{
    id: string;
    kind?: MapBookmarkKind;
  } | null>(null);
  const [hiddenInatCtas, setHiddenInatCtas] = useState<Set<string>>(
    () => new Set()
  );
  const { alert } = useDialog();

  const interactive =
    props.interactive === undefined ? true : props.interactive;

  const sidebar = currentSidebarState();
  const flyout = useHomepageFlyoutState();
  // The homepage flyout and the app sidebar are drawn over the map. Shift the
  // message into the part of the pane that is still visible.
  const mapLoadErrorInset = sidebar.open
    ? sidebar.width
    : timeSliderLeadingInset({
        overlayOpen: false,
        overlayWidth: 0,
        flyoutOpen: flyout.open,
        flyoutWidth: flyout.width,
      });
  // const sidebar = {
  //   open: false,
  //   width: 0,
  //   height: 0,
  //   position: "left",
  //   toggle: () => {},
  //   expand: () => {},
  //   collapse: () => {},
  //   close: () => {},
  // };
  const visibleInatCtas = useMemo(() => {
    if (!uiState.inaturalistCallToActions) {
      return [];
    }
    return uiState.inaturalistCallToActions.filter(
      (cta) => !hiddenInatCtas.has(cta.projectId)
    );
  }, [uiState.inaturalistCallToActions, hiddenInatCtas]);

  useEffect(() => {
    if (mapContainer.current) {
      const clickHandler = (e: MouseEvent) => {
        // If it is a click on an anchor tag, nested under .mapboxgl-popup-content, don't do anything
        const link = (e.target as HTMLElement)?.closest(
          ".mapboxgl-popup-content a"
        );
        if (link) {
          const href = link.getAttribute("href");
          if (href) {
            e.preventDefault();
            e.stopImmediatePropagation();
            window.open(href, "_blank");
            return;
          }
        }
      };
      const container = mapContainer.current;
      container.addEventListener("click", clickHandler);
      return () => {
        container.removeEventListener("click", clickHandler);
      };
    }
  }, [mapContainer]);

  useEffect(() => {
    const selectedBasemap = basemapState.getSelectedBasemap();
    if (
      !map &&
      mapContainer.current &&
      manager &&
      ready &&
      selectedBasemap?.url &&
      (props.lazyLoadReady === undefined || props.lazyLoadReady === true)
    ) {
      let cancelled = false;
      const container = mapContainer.current;
      manager
        .createMap(
          mapContainer.current,
          props.bounds,
          props.initOptions,
          basemapState
        )
        .then((map) => {
          if (!cancelled && map) {
            setMap(map);
            if (props.showNavigationControls) {
              map.addControl(
                new mapboxgl.NavigationControl(),
                props.navigationControlsLocation || "top-left"
              );
            }
            map.on("load", () => {
              setShowSpinner(false);
              if (!cancelled) {
                map.resize();
                if (props.onLoad) {
                  props.onLoad(map);
                }
              }
            });
          }
        })
        .catch((e: unknown) => {
          console.error(e);
          if (cancelled) {
            return;
          }
          setShowSpinner(false);
          const failure = mapLoadFailureKind(e);
          if (failure === "webgl") {
            alert("Failed to initialize WebGL", {
              description: (
                // eslint-disable-next-line i18next/no-literal-string
                <span>
                  <Trans ns="map">
                    Your browser reported that it is unable to initialize WebGL.
                    Please visit the following link to troubleshoot the issue.{" "}
                    <a
                      className="text-primary-500 underline"
                      href="https://webglreport.com/?v=2"
                      target="_blank"
                    >
                      https://webglreport.com/?v=2
                    </a>
                  </Trans>
                </span>
              ),
            });
          } else {
            setMapLoadError(failure);
          }
        });
      return () => {
        if (container !== mapContainer.current) {
          cancelled = true;
        }
      };
    }
  }, [map, manager, basemapState.selectedBasemap, mapContainer.current, ready, props.lazyLoadReady]);

  useEffect(() => {
    if (!map || !mapContainer.current) {
      return;
    }
    const container = mapContainer.current;
    const observer = new ResizeObserver(() => {
      map.resize();
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [map]);

  let measurementToolsPlacement:
    | "top-right"
    | "top-left"
    | "bottom-right"
    | "bottom-left"
    | "top-right-homepage" = props.navigationControlsLocation || "top-right";
  if (
    !/surveys/.test(window.location.pathname) &&
    measurementToolsPlacement === "top-right"
  ) {
    measurementToolsPlacement = "bottom-right";
  }
  return (
    <div
      className={`timeslider-map-root relative min-h-0 flex-1 ${
        props.className ?? ""
      }`}
    >
      <div
        className={`absolute inset-0 bg-gray-300 ${
          props.hideDrawControls ? "hide-draw-controls" : ""
        } ${!interactive ? "non-interactive" : ""}`}
        ref={mapContainer}
        onClick={!interactive ? props.onClickNonInteractive : undefined}
      >
        {createPortal(
          <SidebarPopup
            onClose={() => {
              uiState.interactivityManager?.clearSidebarPopup();
            }}
            content={uiState.sidebarPopupContent}
            title={uiState.sidebarPopupTitle}
            footer={
              uiState.sidebarPopupTocStableId ? (
                <DataTablesPopupFooter
                  tocStableId={uiState.sidebarPopupTocStableId}
                  variant="sidebar"
                />
              ) : undefined
            }
          />,
          document.body
        )}

        {/* Data Tables call-to-action rendered into the open map popup */}
        {uiState.dataTablesPopupTarget &&
          createPortal(
            <DataTablesPopupFooter
              tocStableId={uiState.dataTablesPopupTarget.tocStableId}
              featureProperties={
                uiState.dataTablesPopupTarget.featureProperties
              }
            />,
            uiState.dataTablesPopupTarget.element
          )}

        {props.mapSettingsPopupActions && (
          <Popover.Root>
            <Popover.Trigger asChild>
              <button
                className={clsx(
                  "absolute bg-white ring-2 ring-black/10 rounded top-28 z-[1] p-[5px]",
                  props.navigationControlsLocation === "top-right"
                    ? "right-2.5"
                    : "left-2.5"
                )}
                aria-label="Map settings"
              >
                <CogIcon className="w-5 h-5" />
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                className="w-[260px] rounded bg-white p-2 shadow-[0_10px_38px_-10px_hsla(206,22%,7%,.35),0_10px_20px_-15px_hsla(206,22%,7%,.2)] will-change-[transform,opacity] focus:shadow-[0_10px_38px_-10px_hsla(206,22%,7%,.35),0_10px_20px_-15px_hsla(206,22%,7%,.2),0_0_0_2px_theme(colors.violet7)] data-[state=open]:data-[side=bottom]:animate-slideUpAndFade data-[state=open]:data-[side=left]:animate-slideRightAndFade data-[state=open]:data-[side=right]:animate-slideLeftAndFade data-[state=open]:data-[side=top]:animate-slideDownAndFade"
                sideOffset={5}
                style={{ zIndex: 99999999 }}
              >
                <div className="flex flex-col gap-2.5">
                  {props.mapSettingsPopupActions}
                </div>
                <Popover.Close
                  className="absolute right-[-5px] top-[5px] inline-flex size-[25px] cursor-default items-center justify-center rounded-full text-white/0 outline-none hover:bg-violet4 focus:shadow-[0_0_0_2px] focus:shadow-violet7"
                  aria-label="Close"
                >
                  <Cross2Icon />
                </Popover.Close>
                <Popover.Arrow className="fill-white" />
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        )}
        <MeasurementToolsOverlay placement={measurementToolsPlacement} />

        <div
          className={`w-full h-full absolute top-0 left-0  z-10 pointer-events-none duration-500 transition-opacity flex items-center justify-center ${
            uiState.showLoadingOverlay ? "opacity-100" : "opacity-0"
          }`}
          style={
            uiState.showLoadingOverlay
              ? { backdropFilter: "blur(12px)" }
              : undefined
          }
        >
          {!ready && (
            <div className="bg-gray-100 bg-opacity-30 text-blue-800 border-blue-800 border-opacity-20 shadow-inner border text-base p-4 rounded-full flex items-center">
              <span>{uiState.loadingOverlay}</span>
              <Spinner color="white" className="ml-2" />
            </div>
          )}
        </div>
        {mapLoadError && (
          <div
            className="absolute inset-0 z-10 flex items-center justify-center p-6"
            style={
              mapLoadErrorInset > 0
                ? { paddingLeft: mapLoadErrorInset }
                : undefined
            }
          >
            <p className="max-w-sm rounded bg-white px-4 py-3 text-center text-sm text-gray-800 shadow">
              {mapLoadError === "missing-token" ? (
                <Trans ns="map">
                  The map could not be loaded because the Mapbox access token is not configured.
                </Trans>
              ) : (
                <Trans ns="map">The map could not be loaded.</Trans>
              )}
            </p>
          </div>
        )}
        {showSpinner && !mapLoadError && (
          <Spinner className="absolute top-1/2 left-1/2 -ml-5 -mt-5" large />
        )}
        <div className="w-full absolute top-0 z-10 items-center justify-center">
          <AnimatePresence>
            {uiState.offlineTileSimulatorActive ? (
              <motion.div
                initial={{ opacity: 0, translateY: -40 }}
                animate={{ opacity: 1, translateY: 0 }}
                exit={{ opacity: 0, translateY: -40 }}
                transition={{ duration: 0.2 }}
                className="text-lg p-0.5 px-4 py-2"
                style={{
                  backgroundColor: "orange",
                }}
              >
                <Trans ns="admin:offline">Offline Tile Simulator Active</Trans>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
        <div className="timeslider-map-bottom-overlay pointer-events-none absolute bottom-4 left-0 z-10 flex w-full justify-center">
          {visibleInatCtas.length > 0 && (
            <div
              className="relative"
              style={{
                minHeight: 80 + Math.max(0, (visibleInatCtas.length - 1) * 10),
                width: 400,
              }}
            >
              {visibleInatCtas.map((cta, idx) => {
                const offset = idx * 10;
                const scale = Math.max(0.8, 1 - idx * 0.05);
                return (
                  <div
                    key={cta.projectId}
                    className="pointer-events-auto absolute left-1/2 -translate-x-1/2"
                    style={{
                      bottom: offset,
                      transform: `translate(-50%, ${-offset}px) scale(${scale})`,
                      transformOrigin: "bottom center",
                      zIndex: 1000 - idx,
                      transition: "transform 180ms ease, bottom 180ms ease",
                    }}
                  >
                    <INaturalistProjectCallToAction
                      projectId={cta.projectId}
                      onHide={(id) =>
                        setHiddenInatCtas((prev) => {
                          const next = new Set(prev);
                          next.add(id);
                          return next;
                        })
                      }
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <div className="flex justify-center absolute top-0 right-1/2 text-xs z-10 pointer-events-none">
          <AnimatePresence>
            {uiState.bannerMessages?.length ? (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.5 }}
                className="text-sm p-0.5 w-full px-4 "
                style={{
                  backgroundColor: "rgba(255,255,255,0.5)",
                  // backgroundImage:
                  //   "linear-gradient(to right, rgba(255,255,255,0.5), rgba(255,255,255,0.5), rgba(255,255,255,0))",
                }}
                dangerouslySetInnerHTML={{
                  __html: uiState.bannerMessages.join(","),
                }}
              />
            ) : null}
          </AnimatePresence>
        </div>
        <div
          className="flex justify-center items-center absolute top-0 left-0 text-xs z-10 pointer-events-none w-full"
          style={
            sidebar.open
              ? {
                  paddingLeft: sidebar.width + "px",
                }
              : {}
          }
        >
          <AnimatePresence>
            {uiState.displayedMapBookmark ? (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.5 }}
                className="pointer-events-auto mt-3 flex max-w-lg items-center gap-3 rounded-full border border-slate-200/80 bg-white/95 px-3 py-1.5 text-sm text-slate-800 shadow-lg ring-1 ring-black/5 backdrop-blur"
                onMouseEnter={() => {
                  manager?.cancelBookmarkBannerHiding();
                }}
                onMouseLeave={() => {
                  manager?.hideBookmarkBanner(1000);
                }}
              >
                <span className="min-w-0 pl-1.5 leading-snug">
                  {uiState.displayedMapBookmark.errors.missingBasemap ||
                  uiState.displayedMapBookmark.errors.missingLayers.length >
                    0 ? (
                    <Trans ns="map">
                      Some layers in this bookmark are no longer in the
                      project.
                    </Trans>
                  ) : (
                    <Trans ns="map">Map bookmark shown</Trans>
                  )}
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    className="rounded-full px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100"
                    onClick={() => {
                      manager?.undoMapBookmark();
                    }}
                  >
                    <Trans ns="map">Undo</Trans>
                  </button>
                  <button
                    type="button"
                    className="rounded-full bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800"
                    onClick={() => {
                      const shown = uiState.displayedMapBookmark;
                      if (!shown?.id) {
                        return;
                      }
                      setBookmarkDetails({ id: shown.id, kind: shown.kind });
                    }}
                  >
                    <Trans ns="map">Details</Trans>
                  </button>
                </span>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
        <AnimatePresence>
          {bookmarkDetails?.kind === MapBookmarkKind.LayerLink ? (
            <LayerLinkModal
              key={`layer-link-${bookmarkDetails.id}`}
              mode="view"
              bookmarkId={bookmarkDetails.id}
              replaceDraftRoute={false}
              onClose={() => setBookmarkDetails(null)}
            />
          ) : bookmarkDetails ? (
            <MapBookmarkDetailsOverlay
              key={`bookmark-${bookmarkDetails.id}`}
              bookmarkId={bookmarkDetails.id}
              onRequestClose={() => setBookmarkDetails(null)}
            />
          ) : null}
        </AnimatePresence>
        {styleError && !mapLoadError && (
          <div className="flex w-full absolute top-1 place-content-center z-10 text-center">
            <div className=" bg-red-900 text-white p-1 text-sm">
              {
                //eslint-disable-next-line
              }
              Basemap Error: {styleError.message}
            </div>
          </div>
        )}

        <AnimatePresence>
          <Tooltip
            visible={!!uiState.tooltip}
            x={uiState.tooltip?.x}
            y={uiState.tooltip?.y}
            padded={!uiState.tooltip?.dataTable}
            content={
              uiState.tooltip?.dataTable ? (
                <DataTableValueTooltip content={uiState.tooltip.dataTable} />
              ) : uiState.tooltip ? (
                <div
                  dangerouslySetInnerHTML={{
                    __html: uiState.tooltip?.messages.join(",") || "",
                  }}
                ></div>
              ) : undefined
            }
          ></Tooltip>
        </AnimatePresence>
      </div>
      {temporalEnabled ? <TimeSlider /> : null}
    </div>
  );
});

// Kept mounted so Framer Motion can animate entry/exit. Position is applied
// instantly (cursor-follow should not lag); scale/opacity use transformOrigin
// from placeMapTooltip so flips grow away from the pointer.
function Tooltip({
  x,
  y,
  visible,
  content,
  padded = true,
}: {
  x?: number;
  y?: number;
  content?: React.ReactNode;
  visible: boolean;
  padded?: boolean;
}) {
  const nodeRef = useRef<HTMLDivElement>(null);
  const [heldContent, setHeldContent] = useState<React.ReactNode>("");
  const [placed, setPlaced] = useState({
    left: 0,
    top: 0,
    origin: "top left",
  });
  const cursorX = x || 0;
  const cursorY = y || 0;
  const children = visible ? content : heldContent;

  useLayoutEffect(() => {
    if (visible && content) {
      setHeldContent(content);
    }
  }, [visible, content]);

  useLayoutEffect(() => {
    const node = nodeRef.current;
    if (!node || !cursorX || !cursorY) {
      return;
    }
    setPlaced(
      placeMapTooltip({
        cursorX,
        cursorY,
        width: node.offsetWidth,
        height: node.offsetHeight,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      })
    );
  }, [cursorX, cursorY, children, visible]);

  // Data-table tooltips are large; a spring scale-in overshoots and covers
  // the cursor. Fade only for those, and never capture pointer events.
  const scaleIn = padded;

  return ReactDOM.createPortal(
    <motion.div
      ref={nodeRef}
      transition={{
        scale: { type: "spring", stiffness: 200 },
        default: { duration: 0.1 },
      }}
      className={clsx(
        "pointer-events-none absolute z-50 bg-white shadow-lg rounded text-sm",
        padded ? "p-1 px-2" : "px-3 py-2.5"
      )}
      style={{
        left: placed.left,
        top: placed.top,
        transformOrigin: placed.origin,
      }}
      animate={visible ? "visible" : "hidden"}
      variants={{
        hidden: {
          scale: scaleIn ? 0.8 : 1,
          opacity: 0,
          transition: {
            type: "easeOut",
            duration: 0.1,
          },
        },
        visible: {
          scale: 1,
          opacity: 1,
          transition: scaleIn
            ? {
                type: "spring",
                stiffness: 300,
                duration: 0.1,
              }
            : {
                duration: 0.1,
              },
        },
      }}
    >
      {children}
    </motion.div>,
    document.getElementById("tooltip-container")!
  );
}
