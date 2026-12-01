import { AnimatePresence, motion } from "framer-motion";
import Spinner from "../../components/Spinner";
import { TrashIcon } from "@heroicons/react/solid";
import {
  JobFragment,
  MapBookmarkDetailsFragment,
  useGetBookmarkQuery,
  useMapBookmarkSubscription,
  WorkerJobStatus,
} from "../../generated/graphql";
import { useState, useCallback } from "react";
import { Trans, useTranslation } from "react-i18next";
import WorkerJobDetails from "../../components/WorkerJobDetails";
import { InformationCircleIcon, LockClosedIcon } from "@heroicons/react/outline";
import MapBookmarkDetailsOverlay from "../../components/MapBookmarkDetailsOverlay";
import { classifyBookmarkAccess } from "../../dataLayers/bookmarkAccess";

export default function BookmarkItem({
  bookmark,
  removeBookmark,
  onHover,
  hasErrors,
  highlighted,
  onClick,
}: {
  removeBookmark?: (id: string) => void;
  bookmark: MapBookmarkDetailsFragment;
  onHover?: (id?: string) => void;
  hasErrors: Boolean;
  highlighted?: Boolean;
  onClick: (bookmark: MapBookmarkDetailsFragment) => void;
}) {
  const imageRestricted = Boolean(bookmark.imageRestricted);
  const { data } = useGetBookmarkQuery({
    variables: {
      id: bookmark.id,
    },
    fetchPolicy:
      bookmark.screenshotJobStatus === WorkerJobStatus.Finished
        ? "cache-first"
        : "cache-and-network",
    skip:
      imageRestricted ||
      bookmark.screenshotJobStatus === WorkerJobStatus.Finished ||
      bookmark.screenshotJobStatus === WorkerJobStatus.Failed,
  });
  const [showBookmarkOverlayId, setShowBookmarkOverlayId] = useState<
    string | null
  >(null);

  useMapBookmarkSubscription({
    variables: {
      id: bookmark.id,
    },
    shouldResubscribe: true,
    skip:
      imageRestricted ||
      bookmark.screenshotJobStatus === WorkerJobStatus.Finished ||
      bookmark.screenshotJobStatus === WorkerJobStatus.Failed,
  });

  const { t } = useTranslation("mapBookmarks");
  const [jobDetailsOpen, setJobDetailsOpen] = useState(false);

  const job = data?.bookmarkById?.job || bookmark.job;

  const status =
    data?.bookmarkById?.screenshotJobStatus || bookmark.screenshotJobStatus;

  const totalLayers = (bookmark.visibleDataLayers || []).filter(
    (id): id is string => typeof id === "string" && id.length > 0
  ).length;
  const restrictedCount = (bookmark.restrictedLayerIds || []).filter(
    (id): id is string => typeof id === "string" && id.length > 0
  ).length;
  const accessState = classifyBookmarkAccess({
    totalLayers,
    restrictedCount,
    missingCount: 0,
    imageRestricted,
  });
  const fullyLocked =
    accessState.mode === "locked" && accessState.accessibleCount === 0;

  const onBookmarkClick = useCallback(
    (e) => {
      if (e.target instanceof HTMLElement && e.target.tagName === "BUTTON") {
        return;
      }
      if (fullyLocked) {
        setShowBookmarkOverlayId(bookmark.id);
        return;
      }
      onClick(bookmark);
    },
    [onClick, bookmark, fullyLocked]
  );

  const editable = Boolean(removeBookmark);
  return (
    <motion.button
      onMouseOver={onHover ? () => onHover(bookmark.id) : undefined}
      onMouseOut={onHover ? () => onHover() : undefined}
      key={bookmark.id}
      onClick={onBookmarkClick}
      initial={{ opacity: 0.2, scale: 0.25 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{
        duration: 0.2,
        type: "spring",
        stiffness: 200,
        velocity: 5,
      }}
      title={
        imageRestricted
          ? t("This map bookmark includes restricted layers")
          : hasErrors
          ? t("Bookmark refers to sketches that are no longer posted")
          : undefined
      }
      exit={{
        opacity: 0,
        scale: 0.25,
        transition: { duration: 0.2, type: "tween" },
      }}
      className={`group overflow-hidden box-content transform float-left ml-3.5 mt-2.5 rounded w-24 2xl:w-27 h-14 2xl:h-16 2xl:ml-2 2xl:mt-2 shadow-sm relative ${
        imageRestricted
          ? "bg-slate-800"
          : !bookmark.imageId
          ? "bg-gray-50"
          : ""
      } ${
        hasErrors
          ? "border-red-500 border"
          : highlighted
          ? "border-blue-500 border"
          : "border "
      }`}
    >
      {removeBookmark && (
        <button
          onClick={
            removeBookmark
              ? (e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  removeBookmark(bookmark.id);
                }
              : undefined
          }
          className="group-hover:opacity-100 opacity-0 w-5 text-red-500 h-5 absolute right-2 top-2 z-10"
        >
          <TrashIcon />
        </button>
      )}
      {imageRestricted && (
        <div className="flex h-full w-full flex-col items-center justify-center gap-0.5 px-1 text-center text-white">
          <LockClosedIcon className="h-4 w-4 text-slate-200" aria-hidden />
          <span className="text-[10px] font-medium leading-tight text-slate-200">
            <Trans ns="mapBookmarks">Restricted</Trans>
          </span>
        </div>
      )}
      {!imageRestricted && !editable && status === WorkerJobStatus.Failed && (
        <div className="text-xs text-gray-600 flex-col flex">
          <span className="font-bold">
            <Trans ns="mapBookmarks">Map Bookmark</Trans>
          </span>
          <span style={{ fontSize: 10 }}>
            <Trans ns="mapBookmarks">preview unavailable</Trans>
          </span>
        </div>
      )}
      {!imageRestricted && bookmark.clientGeneratedThumbnail && (
        <motion.img
          src={bookmark.clientGeneratedThumbnail}
          alt="Bookmark preview thumbnail"
          className="absolute top-0 left-0 w-full h-full filter saturate-0"
          style={{ objectFit: "cover" }}
          initial={{ "--tw-saturate": "saturate(0)" } as any}
          animate={{ "--tw-saturate": "saturate(1)" } as any}
          transition={{ duration: 1 }}
        />
      )}
      {jobDetailsOpen && (data?.bookmarkById?.job || bookmark.job) && (
        <WorkerJobDetails
          job={(data?.bookmarkById?.job || bookmark.job) as JobFragment}
          onRequestClose={() => setJobDetailsOpen(false)}
        />
      )}
      <button
        type="button"
        aria-label={t("Map bookmark")}
        className={`absolute ${
          imageRestricted ? "top-1 right-1" : "bottom-1 right-1"
        } flex h-5 w-5 items-center justify-center rounded-full bg-white text-slate-700 shadow ring-1 ring-black/10 hover:text-slate-900`}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setShowBookmarkOverlayId(bookmark.id);
        }}
      >
        <InformationCircleIcon className="h-3.5 w-3.5" />
      </button>
      <AnimatePresence>
        {showBookmarkOverlayId && (
          <MapBookmarkDetailsOverlay
            key={showBookmarkOverlayId}
            bookmarkId={showBookmarkOverlayId}
            onRequestClose={() => setShowBookmarkOverlayId(null)}
          />
        )}
      </AnimatePresence>
    </motion.button>
  );
}
