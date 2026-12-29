import { ApolloClient, NormalizedCacheObject, useApolloClient } from "@apollo/client";
import { useIsPresent } from "framer-motion";
import { useContext, useEffect, useMemo, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import getSlug from "../getSlug";
import BookmarkCard, { BookmarkCardLockedState } from "../dataLayers/BookmarkCard";
import BookmarkAccessActions from "../dataLayers/BookmarkAccessActions";
import BookmarkDisplayError from "../dataLayers/BookmarkDisplayError";
import { classifyBookmarkAccess } from "../dataLayers/bookmarkAccess";
import {
  MapManagerContext,
  MapOverlayContext,
} from "../dataLayers/MapContextManager";
import { useBookmarkDisplay } from "../dataLayers/useBookmarkDisplay";
import Spinner from "./Spinner";
import {
  MapBookmarkKind,
  useGetBookmarkQuery,
  useLayerLinkAccessQuery,
  useMapBookmarkSubscription,
  useProjectMetadataQuery,
  WorkerJobStatus,
} from "../generated/graphql";
import LayerLinkModal from "../dataLayers/LayerLinkModal";
import CopyLinkField from "../dataLayers/CopyLinkField";
import { mapBookmarkUrl } from "../dataLayers/mapViewBookmark";
import MapViewBookmarkBody from "../dataLayers/MapViewBookmarkBody";
import { useGlobalErrorHandler } from "./GlobalErrorHandler";
import { accessSupportReason } from "./contactEmail";
import {
  bookmarkDimensions,
  bookmarkName,
  bookmarkView,
  firstText,
} from "./bookmarkCardFacts";

export default function MapBookmarkDetailsOverlay({
  bookmarkId,
  onRequestClose,
}: {
  bookmarkId: string;
  onRequestClose: () => void;
}) {
  const onError = useGlobalErrorHandler();
  const { t } = useTranslation("mapBookmarks");
  const slug = getSlug();
  const client = useApolloClient() as ApolloClient<NormalizedCacheObject>;
  const { manager, ready } = useContext(MapManagerContext);
  const overlay = useContext(MapOverlayContext);
  const { data, loading } = useGetBookmarkQuery({
    variables: { id: bookmarkId },
    onError,
    fetchPolicy: "cache-and-network",
  });
  const bookmark = data?.bookmarkById;
  const accessGate = useLayerLinkAccessQuery({
    variables: { id: bookmarkId },
    skip: loading || Boolean(bookmark),
  });
  const gate = accessGate.data?.layerLinkAccess;
  const metadata = useProjectMetadataQuery({
    variables: { slug },
    skip: !slug,
  });
  const signedIn = Boolean(metadata.data?.me);
  const supportEmail =
    metadata.data?.project?.supportEmail ||
    metadata.data?.projectPublicDetails?.supportEmail ||
    null;
  const projectName =
    metadata.data?.project?.name ||
    metadata.data?.projectPublicDetails?.name ||
    null;

  const imageRestricted = Boolean(bookmark?.imageRestricted);
  const status = bookmark?.screenshotJobStatus;
  const failed =
    !imageRestricted &&
    (status === WorkerJobStatus.Failed || status === WorkerJobStatus.Error);
  const adminsOnlyMissing = !loading && !bookmark && gate === "admins_only";
  const missingBookmark = !loading && !bookmark && gate === "missing";
  const waiting =
    !failed &&
    !imageRestricted &&
    !adminsOnlyMissing &&
    !missingBookmark &&
    !bookmark?.imageId &&
    (loading ||
      status === WorkerJobStatus.Queued ||
      status === WorkerJobStatus.Started ||
      !bookmark);
  useMapBookmarkSubscription({
    variables: { id: bookmarkId },
    skip:
      Boolean(bookmark?.imageId) ||
      failed ||
      imageRestricted ||
      adminsOnlyMissing ||
      missingBookmark,
  });

  const display = useBookmarkDisplay({
    bookmark,
    onClose: onRequestClose,
  });

  const isPresent = useIsPresent();

  useEffect(() => {
    if (!isPresent) {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !display.busy) {
        onRequestClose();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onRequestClose, display.busy, isPresent]);

  // A cold visit opens this card before the table of contents arrives. An empty
  // catalog would mark every saved layer as missing, so wait until it has rows.
  const [catalogSize, setCatalogSize] = useState(0);
  useEffect(() => {
    if (!manager) {
      return;
    }
    let stopped = false;
    let tries = 0;
    let timer = 0;
    const look = () => {
      if (stopped) {
        return;
      }
      tries += 1;
      const size = manager.overlayCatalogSize();
      if (size > 0 || tries > 40) {
        setCatalogSize(size > 0 ? size : -1);
        return;
      }
      timer = window.setTimeout(look, 300);
    };
    look();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [manager]);

  const errors = useMemo(() => {
    if (!bookmark || !manager || !ready) {
      return null;
    }
    const savedLayers = (bookmark.visibleDataLayers || []).filter(
      (id) => typeof id === "string" && id.length > 0
    );
    if (savedLayers.length > 0 && catalogSize === 0 && overlay.layersAndSourcesLoaded !== true) {
      return null;
    }
    return manager.getErrorsForBookmark(bookmark, client);
  }, [bookmark, manager, client, ready, catalogSize, overlay.layersAndSourcesLoaded]);

  const view = bookmarkView(bookmark?.cameraOptions);
  const dimensions = bookmarkDimensions(bookmark?.mapDimensions);
  const authorName = firstText(
    [bookmark?.creator?.fullname, bookmark?.creator?.nickname],
    t("Someone")
  );
  const layers = (bookmark?.visibleDataLayers || []).filter(
    (id): id is string => typeof id === "string" && id.length > 0
  );
  const restrictedIds = useMemo(
    () =>
      new Set(
        (bookmark?.restrictedLayerIds || []).filter(
          (id): id is string => typeof id === "string" && id.length > 0
        )
      ),
    [bookmark?.restrictedLayerIds]
  );
  const restrictedLayers = layers.filter((id) => restrictedIds.has(id));
  const missingLayers = (errors?.missingLayers || []).filter(
    (id) => !restrictedIds.has(id)
  );
  const missingSketches = errors?.missingSketches || [];
  const hasMissingErrors = Boolean(
    errors?.missingBasemap || missingLayers.length || missingSketches.length
  );

  const accessState = useMemo(
    () =>
      classifyBookmarkAccess({
        totalLayers: layers.length,
        restrictedCount: restrictedLayers.length,
        missingCount: missingLayers.length,
        imageRestricted,
      }),
    [layers.length, restrictedLayers.length, missingLayers.length, imageRestricted]
  );

  const sketches = (bookmark?.visibleSketches || []).filter(
    (id): id is number => typeof id === "number"
  );
  const topic = bookmark?.forumTopic?.title
    ? {
        title: bookmark.forumTopic.title,
        // eslint-disable-next-line i18next/no-literal-string
        to: `/${getSlug()}/app/forums/${bookmark.forumTopic.forumId}/${bookmark.forumTopic.topicId}`,
      }
    : null;
  const sketchRows = sketches.map((id) => ({
    id: String(id),
    name: bookmarkName(bookmark?.sketchNames, String(id)) || String(id),
    missing: missingSketches.indexOf(id) !== -1,
  }));

  if (bookmark?.kind === MapBookmarkKind.LayerLink) {
    return (
      <LayerLinkModal
        mode="view"
        bookmarkId={bookmarkId}
        replaceDraftRoute={false}
        onClose={onRequestClose}
      />
    );
  }

  const restrictedLayerNames = restrictedLayers
    .map((id) => bookmarkName(bookmark?.layerNames, id) || id)
    .join(", ");

  let lockedBanner: BookmarkCardLockedState | null = null;
  if (adminsOnlyMissing) {
    lockedBanner = {
      heading: t("Admins only"),
      description: t("This link is limited to project administrators."),
    };
  } else if (bookmark && accessState.mode === "locked") {
    lockedBanner = {
      heading: t("Restricted map bookmark"),
      description: signedIn
        ? t("Not viewable with your current access settings.")
        : t("Access to the layers in this view is limited to authorized accounts."),
    };
  } else if (bookmark && accessState.mode === "partial") {
    lockedBanner = {
      subtle: true,
      heading: t("Preview image hidden"),
      description:
        restrictedLayers.length === 1
          ? t("1 of {{total}} layers in this view requires additional access.", {
              total: layers.length,
            })
          : t(
              "{{restricted}} of {{total}} layers in this view require additional access.",
              {
                restricted: restrictedLayers.length,
                total: layers.length,
              }
            ),
    };
  }

  const showPrimaryDisplay = Boolean(bookmark) && accessState.mode !== "locked";
  const showImage = Boolean(bookmark) && !lockedBanner && !imageRestricted;

  let notice: JSX.Element | null = null;
  if (bookmark && accessState.mode === "locked") {
    notice = (
      <div className="mt-4 space-y-3 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-3 text-sm text-slate-700">
        <p className="leading-relaxed">
          {signedIn
            ? t(
                "This map bookmark is not viewable with your access settings. If you believe you should have access, contact the project administrators."
              )
            : t(
                "Most or all of the layers in this map bookmark require an authorized account. Sign in to view them, or contact the project administrators."
              )}
        </p>
        <BookmarkAccessActions
          signedIn={signedIn}
          supportEmail={supportEmail}
          projectName={projectName}
          projectSlug={slug}
          reason={accessSupportReason.restrictedBookmark}
          detail={restrictedLayerNames || undefined}
        />
        {accessState.accessibleCount > 0 && (
          <div className="pt-1">
            <button
              type="button"
              disabled={display.busy}
              aria-busy={display.busy || undefined}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-primary-600 underline decoration-primary-600/40 underline-offset-2 hover:text-primary-700 disabled:cursor-not-allowed disabled:opacity-60"
              onClick={() => {
                void display.triggerDisplay();
              }}
            >
              {display.busy && <Spinner mini className="inline-flex opacity-100" />}
              {accessState.accessibleCount === 1
                ? t("Display the 1 available layer on the map")
                : t("Display the {{count}} available layers on the map", {
                    count: accessState.accessibleCount,
                  })}
            </button>
          </div>
        )}
      </div>
    );
  } else if (bookmark && accessState.mode === "partial") {
    notice = (
      <div className="mt-4 space-y-3 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-3 text-sm leading-snug text-amber-950">
        <p>
          {signedIn
            ? t(
                "Some layers in this view are not available with your access settings and will not be shown on the map."
              )
            : t(
                "Some layers in this view require signing in with an authorized account. Displaying on the map will only show the layers available to you."
              )}
        </p>
        {hasMissingErrors && (
          <p className="text-xs text-amber-900">
            <Trans ns="mapBookmarks">
              Other layers in this view are no longer in the project.
            </Trans>
          </p>
        )}
        <BookmarkAccessActions
          signedIn={signedIn}
          supportEmail={supportEmail}
          projectName={projectName}
          projectSlug={slug}
          reason={accessSupportReason.restrictedBookmark}
          detail={restrictedLayerNames || undefined}
          compact
        />
      </div>
    );
  } else if (hasMissingErrors) {
    notice = (
      <p className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm leading-snug text-amber-950">
        <Trans ns="mapBookmarks">
          Some layers in this view are no longer in the project. The preview is
          the map as it was saved.
        </Trans>
      </p>
    );
  }

  return (
    <BookmarkCard
      labelledBy="map-bookmark-title"
      imageId={showImage ? bookmark?.imageId : null}
      standIn={showImage ? bookmark?.clientGeneratedThumbnail : null}
      locked={lockedBanner}
      pending={waiting}
      failed={failed}
      onClose={onRequestClose}
      preventClose={display.busy}
      onDownload={
        showImage && bookmark?.imageId
          ? () =>
              downloadImage(
                // eslint-disable-next-line i18next/no-literal-string
                `${process.env.REACT_APP_CLOUDFLARE_IMAGES_ENDPOINT || ""}${bookmark.imageId}/public`,
                "map-image.png"
              )
          : undefined
      }
      label={t("Map bookmark")}
      footer={
        slug ? (
          <div>
            <p className="mb-2 text-xs leading-relaxed text-slate-500">
              <Trans ns="mapBookmarks">
                Anyone with this link can open this map view.
              </Trans>
            </p>
            <CopyLinkField url={mapBookmarkUrl(slug, bookmarkId)} />
          </div>
        ) : undefined
      }
      onDisplay={
        showPrimaryDisplay
          ? () => {
              void display.triggerDisplay();
            }
          : undefined
      }
      displayLoading={display.busy}
      summary={
        <span className="block truncate text-sm font-medium text-slate-900">
          {authorName}
        </span>
      }
    >
      {(showPrimaryDisplay || accessState.accessibleCount > 0) &&
        display.errorKind && (
          <BookmarkDisplayError
            kind={display.errorKind}
            disabled={display.busy}
            onRetry={() => {
              void display.triggerDisplay();
            }}
          />
        )}
      {bookmark ? (
        <MapViewBookmarkBody
          labelledBy="map-bookmark-title"
          name={authorName}
          picture={bookmark.creator?.picture}
          createdAt={bookmark.createdAt}
          explainSharing={false}
          topic={topic}
          onTopicClick={() => {
            if (!display.busy) {
              onRequestClose();
            }
          }}
          defaultLayersOpen={
            restrictedLayers.length > 0 || missingLayers.length > 0
          }
          layers={layers.map((id) => ({
            id,
            name: bookmarkName(bookmark.layerNames, id) || id,
            restricted: restrictedIds.has(id),
            missing: missingLayers.indexOf(id) !== -1,
          }))}
          sketches={sketchRows}
          basemapName={bookmark.basemapName}
          camera={view}
          dimensions={dimensions}
          notice={notice}
        />
      ) : adminsOnlyMissing ? (
        <div className="space-y-4">
          <h2
            id="map-bookmark-title"
            className="text-xl font-semibold tracking-tight text-slate-900"
          >
            <Trans ns="mapBookmarks">Administrator access required</Trans>
          </h2>
          <p className="text-sm leading-relaxed text-slate-600">
            {signedIn
              ? t(
                  "This link is only viewable by project administrators. If you believe you should have access, contact the project administrators."
                )
              : t(
                  "Sign in with a project administrator account to open this link, or contact the project administrators."
                )}
          </p>
          <BookmarkAccessActions
            signedIn={signedIn}
            supportEmail={supportEmail}
            projectName={projectName}
            projectSlug={slug}
            reason={accessSupportReason.adminArea}
          />
        </div>
      ) : missingBookmark ? (
        <div className="space-y-2">
          <h2
            id="map-bookmark-title"
            className="text-xl font-semibold tracking-tight text-slate-900"
          >
            <Trans ns="mapBookmarks">Bookmark unavailable</Trans>
          </h2>
          <p className="text-sm text-slate-600">
            <Trans ns="mapBookmarks">This link is no longer available.</Trans>
          </p>
        </div>
      ) : (
        <h2
          id="map-bookmark-title"
          className="text-2xl font-semibold tracking-tight text-slate-900"
        >
          <Trans ns="mapBookmarks">Map bookmark</Trans>
        </h2>
      )}
    </BookmarkCard>
  );
}

function downloadImage(url: string, filename: string) {
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.target = "_blank";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}
