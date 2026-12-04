import {
  ChevronDownIcon,
  FolderIcon,
  LockClosedIcon,
} from "@heroicons/react/outline";
import {
  ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useIsPresent } from "framer-motion";
import { useHistory } from "react-router-dom";
import { Trans, useTranslation } from "react-i18next";
import Spinner from "../components/Spinner";
import {
  MapBookmarkKind,
  useEnsureLayerLinkMutation,
  useGetBookmarkQuery,
  useGetMetadataQuery,
  useLayerLinkAccessQuery,
  useLayerLinkSharingQuery,
  useMapBookmarkSubscription,
  useProjectMetadataQuery,
  usePublishedTableOfContentsQuery,
  WorkerJobStatus,
} from "../generated/graphql";
import MetadataDocumentView from "./MetadataDocumentView";
import { esriRestUrlFromMetadataItem } from "./esriRestUrl";
import EsriRestUrlFooter from "./EsriRestUrlFooter";
import getSlug from "../getSlug";
import CopyLinkField from "./CopyLinkField";
import {
  MapManagerContext,
  MapOverlayContext,
} from "./MapContextManager";
import {
  isLayerLinkSharing,
  layerLinkCreatorChoices,
  layerLinkNotices,
  layerLinkPath,
  layerLinkUrl,
  LayerLinkNotice,
  LayerLinkSharing,
} from "./layerLinkAccess";
import BookmarkCard, { BookmarkCardLockedState } from "./BookmarkCard";
import BookmarkAccessActions from "./BookmarkAccessActions";
import BookmarkDisplayError from "./BookmarkDisplayError";
import { useBookmarkDisplay } from "./useBookmarkDisplay";
import { accessSupportReason } from "../components/contactEmail";

function folderTitlesFromToc(
  items: { stableId: string; parentStableId?: string | null; title: string }[],
  stableId: string
) {
  const byStable = new Map(items.map((item) => [item.stableId, item]));
  const titles: string[] = [];
  const seen = new Set<string>();
  let current = byStable.get(stableId);
  while (current?.parentStableId && !seen.has(current.parentStableId)) {
    seen.add(current.parentStableId);
    const parent = byStable.get(current.parentStableId);
    if (!parent) {
      break;
    }
    titles.unshift(parent.title);
    current = parent;
  }
  return titles;
}

function titleFromNames(names: unknown, stableId: string | null | undefined) {
  if (!stableId || !names || typeof names !== "object" || Array.isArray(names)) {
    return null;
  }
  if (!(stableId in names)) {
    return null;
  }
  const value = (names as { [key: string]: unknown })[stableId];
  return typeof value === "string" ? value : null;
}

function NoticeCopy({
  summary,
  blocks,
}: {
  summary: LayerLinkSharing;
  blocks: LayerLinkNotice[];
}) {
  const { t } = useTranslation("mapBookmarks");
  return (
    <div className="space-y-2">
      {summary.projectAccess === "public" &&
        blocks.some((block) => block.kind !== "fullyOpen") && (
          <p>
            {t(
              "The project is public, so anyone can open this link. The layer itself is still limited."
            )}
          </p>
        )}
      {blocks.map((block, index) => {
        if (block.kind === "fullyOpen") {
          return (
            <p key={index}>
              {t(
                "Anyone with this link can open it without signing in. The map stays as they left it until they choose Display on the map."
              )}
            </p>
          );
        }
        if (block.kind === "projectInvite") {
          return (
            <p key={index}>
              {t(
                "{{projectName}} is invite-only. Someone who opens this link must sign in with an account that already has access, or request an invite. Until they do, they will not reach the map.",
                { projectName: block.projectName }
              )}
            </p>
          );
        }
        if (block.kind === "projectAdmins") {
          return (
            <p key={index}>
              {t(
                "{{projectName}} is limited to project administrators. Anyone else who opens this link is told that only administrators can enter.",
                { projectName: block.projectName }
              )}
            </p>
          );
        }
        if (block.kind === "adminsOnly") {
          return (
            <p key={index}>
              {block.isFolder
                ? t(
                    "The folder {{title}} is limited to project administrators. This layer sits inside that folder, so other participants cannot see it.",
                    { title: block.title }
                  )
                : t(
                    "This layer is limited to project administrators. Other participants who open the link are told they do not have access."
                  )}
            </p>
          );
        }
        const groups =
          block.groups.length > 0
            ? block.groups.join(", ")
            : t("a project group");
        return (
          <p key={index}>
            {block.isFolder
              ? t(
                  "The folder {{title}} is shared only with {{groups}}. People outside that list can open the project and still not see this layer.",
                  { title: block.title, groups }
                )
              : t(
                  "This layer is shared only with {{groups}}. Other people who open the link are told they do not have access to it.",
                  { groups }
                )}
          </p>
        );
      })}
    </div>
  );
}

function LayerLinkMetadata({
  itemId,
  stableId,
}: {
  itemId?: number | null;
  stableId: string | null;
}) {
  const [open, setOpen] = useState(false);
  const metadata = useGetMetadataQuery({
    variables: {
      itemId: itemId ?? undefined,
      stableId: stableId ?? undefined,
    },
    skip: !open || (!itemId && !stableId),
  });
  const item = metadata.data?.tableOfContentsItemByIdentifier;
  const esriRestUrl = useMemo(() => {
    if (!item || item.hideArcGisRestLink) {
      return null;
    }
    return esriRestUrlFromMetadataItem(item);
  }, [item]);
  const xml = item?.metadataXml;

  return (
    <div className="mt-4 border-t border-slate-100 pt-3">
      <button
        type="button"
        className="flex w-full items-center justify-between text-sm font-medium text-slate-700"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <Trans ns="mapBookmarks">Metadata</Trans>
        <ChevronDownIcon
          className={`h-4 w-4 text-slate-400 transition ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>
      {open && (
        <div className="metadata mt-3 max-h-48 overflow-y-auto rounded-lg bg-slate-50 px-3 py-2">
          {metadata.loading && (
            <div className="flex justify-center py-2">
              <Spinner mini />
            </div>
          )}
          {item?.computedMetadata && (
            <MetadataDocumentView
              document={item.computedMetadata}
              className="ProseMirror"
            />
          )}
          {xml?.url && (
            <p className="mt-2 text-sm text-slate-600">
              <a
                href={xml.url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary-600 underline"
                download={xml.filename}
              >
                <Trans ns="homepage">Download</Trans>
              </a>
            </p>
          )}
          {esriRestUrl && <EsriRestUrlFooter url={esriRestUrl} className="mt-2" />}
        </div>
      )}
    </div>
  );
}

function AdminOnlyNote() {
  const { t } = useTranslation("mapBookmarks");
  return (
    <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm leading-snug text-amber-950">
      <LockClosedIcon className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
      <span>
        {t(
          "This link requires signing in. Only project administrators can open it."
        )}
      </span>
    </p>
  );
}

function VersionSwitch({
  draftTarget,
  onChange,
}: {
  draftTarget: boolean;
  onChange: (draft: boolean) => void;
}) {
  const { t } = useTranslation("mapBookmarks");
  const option = (draft: boolean, label: string) => {
    const selected = draftTarget === draft;
    return (
      <button
        type="button"
        aria-pressed={selected}
        onClick={() => onChange(draft)}
        className={`rounded-full px-3.5 py-1 text-sm font-medium transition ${
          selected
            ? "bg-white text-slate-900 shadow-sm"
            : "text-slate-600 hover:text-slate-900"
        }`}
      >
        {label}
      </button>
    );
  };
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-sm text-slate-500">{t("Link to")}</span>
      <div
        role="group"
        aria-label={t("Which version this link opens")}
        className="flex rounded-full bg-slate-100 p-0.5 ring-1 ring-inset ring-slate-200/80"
      >
        {option(true, t("Admin"))}
        {option(false, t("Published"))}
      </div>
    </div>
  );
}

export default function LayerLinkModal({
  mode,
  place = "published",
  stableId,
  bookmarkId,
  onClose,
  replaceDraftRoute = true,
}: {
  mode: "create" | "view";
  place?: "admin" | "published";
  stableId?: string;
  bookmarkId?: string;
  onClose: () => void;
  // Opening details from the map should keep the visitor on the map. The
  // pasted-link route still sends an admin from a draft link to the admin copy.
  replaceDraftRoute?: boolean;
}) {
  const { t } = useTranslation("mapBookmarks");
  const history = useHistory();
  const slug = getSlug();
  const { manager, ready } = useContext(MapManagerContext);
  const overlay = useContext(MapOverlayContext);
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [draftTarget, setDraftTarget] = useState(true);
  const [boundsNote, setBoundsNote] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(mode === "create");
  const [pollPreview, setPollPreview] = useState(true);
  const [ensureLink] = useEnsureLayerLinkMutation();

  const activeId = mode === "view" ? bookmarkId || null : createdId;
  const bookmarkQuery = useGetBookmarkQuery({
    variables: { id: activeId || "" },
    skip: !activeId,
    fetchPolicy: "cache-and-network",
    pollInterval: activeId && pollPreview ? 2500 : 0,
  });
  const bookmark = bookmarkQuery.data?.bookmarkById;
  const status = bookmark?.screenshotJobStatus;
  const accessGate = useLayerLinkAccessQuery({
    variables: { id: bookmarkId || "" },
    skip: mode !== "view" || !bookmarkId,
  });
  const gate = accessGate.data?.layerLinkAccess;
  const isImageRestricted = Boolean(bookmark?.imageRestricted);
  const hasRestrictedLayers =
    (bookmark?.restrictedLayerIds || []).filter(Boolean).length > 0;
  const waitingForImage = Boolean(
    activeId &&
      gate !== "admins_only" &&
      gate !== "restricted" &&
      gate !== "missing" &&
      !isImageRestricted &&
      !hasRestrictedLayers &&
      !bookmark?.imageId &&
      status !== WorkerJobStatus.Failed &&
      status !== WorkerJobStatus.Error &&
      status !== WorkerJobStatus.Finished
  );
  useEffect(() => {
    setPollPreview(waitingForImage);
  }, [waitingForImage]);
  useMapBookmarkSubscription({
    variables: { id: activeId || "" },
    skip: !activeId || !waitingForImage,
  });

  const metadata = useProjectMetadataQuery({
    variables: { slug },
    skip: !slug,
  });
  const signedIn = Boolean(metadata.data?.me);
  const sessionIsAdmin = Boolean(metadata.data?.project?.sessionIsAdmin);

  const tocQuery = usePublishedTableOfContentsQuery({
    variables: { slug },
    skip: !slug || (place !== "admin" && mode !== "view"),
  });
  const publishedVersion = useMemo(() => {
    const items = tocQuery.data?.projectBySlug?.tableOfContentsItems || [];
    return items.some((item) => item.stableId === stableId && !item.isFolder);
  }, [tocQuery.data, stableId]);
  const choices = layerLinkCreatorChoices({
    place,
    publishedVersion,
    draftTarget,
    isAdmin: sessionIsAdmin,
  });
  const sharingQuery = useLayerLinkSharingQuery({
    variables: { slug, stableId: stableId || "" },
    skip:
      mode !== "create" ||
      !stableId ||
      choices.targetDraft ||
      !sessionIsAdmin,
  });
  const sharing = isLayerLinkSharing(sharingQuery.data?.layerLinkSharing)
    ? sharingQuery.data?.layerLinkSharing
    : null;
  const notices = sharing ? layerLinkNotices(sharing) : null;

  const display = useBookmarkDisplay({ bookmark, onClose });

  const isPresent = useIsPresent();

  useEffect(() => {
    if (!isPresent) {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !display.busy) {
        onClose();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, display.busy, isPresent]);

  useEffect(() => {
    if (mode !== "create" || !stableId) {
      return;
    }
    if (!manager || !ready || metadata.loading) {
      return;
    }
    let cancelled = false;
    setCreating(true);
    setCreatedId(null);
    setCreateError(null);
    (async () => {
      try {
        const draft = await manager.getLayerLinkBookmarkData(stableId);
        if (cancelled) {
          return;
        }
        setBoundsNote(!draft.boundsAvailable);
        const result = await ensureLink({
          variables: {
            slug,
            stableId,
            style: draft.style,
            selectedBasemap: draft.selectedBasemap,
            basemapOptionalLayerStates: draft.basemapOptionalLayerStates,
            cameraOptions: draft.cameraOptions,
            mapDimensions: draft.mapDimensions,
            basemapName: draft.basemapName,
            layerNames: draft.layerNames,
            draft: choices.targetDraft,
            refresh: choices.refresh,
          },
        });
        const id = result.data?.ensureLayerLink?.mapBookmark?.id;
        if (!id) {
          throw new Error("Failed to create layer link");
        }
        if (!cancelled) {
          setCreatedId(id);
          setCreating(false);
        }
      } catch (error) {
        if (!cancelled) {
          setCreating(false);
          setCreateError(
            error instanceof Error
              ? error.message
              : t("Could not create a link for this layer.")
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // ensureLink is stable enough for this capture. Switching version recaptures.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    mode,
    stableId,
    manager,
    ready,
    metadata.loading,
    slug,
    choices.targetDraft,
    choices.refresh,
  ]);

  const subjectId =
    bookmark?.subjectStableId ||
    stableId ||
    (bookmark?.visibleDataLayers && bookmark.visibleDataLayers[0]) ||
    null;
  const tocItems = useMemo(() => {
    if (place === "admin") {
      return overlay.tableOfContentsItems || [];
    }
    return (
      tocQuery.data?.projectBySlug?.tableOfContentsItems ||
      overlay.tableOfContentsItems ||
      []
    );
  }, [
    place,
    tocQuery.data?.projectBySlug?.tableOfContentsItems,
    overlay.tableOfContentsItems,
  ]);
  const subjectItem = tocItems.find((item) => item.stableId === subjectId);
  const canSeeLayer = Boolean(
    subjectId && tocItems.some((item) => item.stableId === subjectId)
  );
  const tocReady = !tocQuery.loading || tocItems.length > 0;
  const folderTitles =
    sharing?.folderTitles ||
    (subjectId ? folderTitlesFromToc(tocItems, subjectId) : []);
  const title =
    sharing?.title ||
    titleFromNames(bookmark?.layerNames, subjectId) ||
    tocItems.find((item) => item.stableId === subjectId)?.title ||
    t("Layer");
  const sourceAttribution = useMemo(() => {
    if (sharing?.attribution) {
      return sharing.attribution;
    }
    const item = tocItems.find((entry) => entry.stableId === subjectId);
    const layer = overlay.dataLayers?.find(
      (entry) => entry.id === item?.dataLayerId
    );
    const source = overlay.dataSources?.find(
      (entry) => entry.id === layer?.dataSourceId
    );
    return source?.attribution || null;
  }, [sharing?.attribution, tocItems, subjectId, overlay.dataLayers, overlay.dataSources]);

  const linkIsDraft =
    mode === "create" ? choices.targetDraft : Boolean(bookmark?.subjectIsDraft);
  const url = activeId ? layerLinkUrl(slug, activeId, linkIsDraft) : "";
  const isLayerLink =
    !bookmark || bookmark.kind === MapBookmarkKind.LayerLink || mode === "create";
  const failed =
    status === WorkerJobStatus.Failed || status === WorkerJobStatus.Error;
  useEffect(() => {
    if (
      replaceDraftRoute &&
      place === "published" &&
      bookmark?.subjectIsDraft &&
      sessionIsAdmin &&
      bookmark.id
    ) {
      history.replace(layerLinkPath(slug, bookmark.id, true));
    }
  }, [
    replaceDraftRoute,
    place,
    bookmark?.subjectIsDraft,
    bookmark?.id,
    sessionIsAdmin,
    history,
    slug,
  ]);
  const supportEmail =
    metadata.data?.project?.supportEmail ||
    metadata.data?.projectPublicDetails?.supportEmail ||
    null;
  const projectName =
    metadata.data?.project?.name ||
    metadata.data?.projectPublicDetails?.name ||
    null;

  const adminsOnlyGate =
    mode === "view" &&
    (gate === "admins_only" || (Boolean(bookmark?.subjectIsDraft) && !sessionIsAdmin));
  const restrictedGate =
    mode === "view" &&
    !adminsOnlyGate &&
    (gate === "restricted" || isImageRestricted || hasRestrictedLayers);
  const missingGate = mode === "view" && gate === "missing";
  const isLockedView = adminsOnlyGate || restrictedGate;

  const lockedBanner: BookmarkCardLockedState | null = adminsOnlyGate
    ? {
        heading: t("Admins only"),
        description: t(
          "This draft layer link is limited to project administrators."
        ),
      }
    : restrictedGate
    ? {
        heading: t("Restricted layer"),
        description: signedIn
          ? t("Not viewable with your current access settings.")
          : t("Access to this layer is limited to authorized accounts."),
      }
    : null;

  const savedLayerName = titleFromNames(bookmark?.layerNames, subjectId);
  const cardHeading =
    (adminsOnlyGate
      ? t("Administrator access required")
      : restrictedGate
      ? savedLayerName || t("Restricted layer")
      : missingGate
      ? t("Layer unavailable")
      : title) || "";

  let access: ReactNode = null;
  if (adminsOnlyGate) {
    access = (
      <div className="space-y-4">
        <p className="text-sm leading-relaxed text-slate-600">
          {signedIn
            ? t(
                "This draft layer is only viewable by project administrators. If you believe you should have access, contact the project administrators."
              )
            : t(
                "Sign in with a project administrator account to view this draft layer, or contact the project administrators."
              )}
        </p>
        <BookmarkAccessActions
          signedIn={signedIn}
          supportEmail={supportEmail}
          projectName={projectName}
          projectSlug={slug}
          reason={accessSupportReason.adminArea}
          detail={savedLayerName}
        />
      </div>
    );
  } else if (restrictedGate) {
    access = (
      <div className="space-y-4">
        <p className="text-sm leading-relaxed text-slate-600">
          {signedIn
            ? t(
                "This layer is not viewable with your access settings. If you believe you should have access, contact the project administrators."
              )
            : t(
                "Access to this layer is limited to authorized accounts. Sign in with an account that has access, or contact the project administrators."
              )}
        </p>
        <BookmarkAccessActions
          signedIn={signedIn}
          supportEmail={supportEmail}
          projectName={projectName}
          projectSlug={slug}
          reason={accessSupportReason.restrictedLayer}
          detail={savedLayerName}
        />
      </div>
    );
  } else if (mode === "view" && bookmark?.subjectIsDraft) {
    access = <AdminOnlyNote />;
  } else if (mode === "create" && choices.warnAdminsOnly) {
    access = <AdminOnlyNote />;
  } else if (
    mode === "create" &&
    notices &&
    sharing &&
    notices.tone === "restricted"
  ) {
    access = (
      <div className="rounded-lg bg-amber-50 px-3 py-2.5 text-sm leading-relaxed text-amber-950">
        <NoticeCopy summary={sharing} blocks={notices.blocks} />
      </div>
    );
  } else if (missingGate) {
    access = (
      <p className="text-sm text-slate-600">
        {t("This link is no longer available.")}
      </p>
    );
  } else if (
    mode === "view" &&
    bookmark &&
    isLayerLink &&
    tocReady &&
    !canSeeLayer
  ) {
    access = (
      <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-950">
        <p>
          {t(
            "This layer is no longer available in this project. It may have been removed or unpublished."
          )}
        </p>
        <BookmarkAccessActions
          signedIn={signedIn}
          supportEmail={supportEmail}
          projectName={projectName}
          projectSlug={slug}
          reason={accessSupportReason.restrictedLayer}
          detail={savedLayerName}
          compact
        />
      </div>
    );
  }

  const showView =
    mode === "view" &&
    bookmark &&
    !isLockedView &&
    (isLayerLink ? canSeeLayer : true);

  return (
    <BookmarkCard
      labelledBy="layer-link-title"
      imageId={isLockedView ? null : bookmark?.imageId}
      locked={lockedBanner}
      pending={
        !isLockedView &&
        !missingGate &&
        (creating || waitingForImage || (!bookmark && !createError))
      }
      failed={!isLockedView && !missingGate && failed}
      unavailable={
        <Trans ns="mapBookmarks">
          The preview image could not be created. The link still opens this
          layer.
        </Trans>
      }
      onClose={onClose}
      preventClose={display.busy}
      label={cardHeading}
      onDisplay={
        showView
          ? () => {
              void display.triggerDisplay();
            }
          : undefined
      }
      displayLoading={display.busy}
      summary={
        <span className="block truncate text-sm font-medium text-slate-900">
          {cardHeading}
        </span>
      }
    >
          {showView && display.errorKind && (
            <BookmarkDisplayError
              kind={display.errorKind}
              disabled={display.busy}
              onRetry={() => {
                void display.triggerDisplay();
              }}
            />
          )}
          {createError && (
            <p className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
              {createError}
            </p>
          )}
          {bookmark && !isLayerLink && (
            <p className="mb-3 text-sm text-slate-600">
              <Trans ns="mapBookmarks">
                This link is a saved map view, not a link to a single layer.
              </Trans>
            </p>
          )}
          <h2
            id="layer-link-title"
            className="truncate text-2xl font-semibold tracking-tight text-slate-900"
          >
            {cardHeading}
          </h2>
          {!isLockedView && folderTitles.length > 0 && (
            <p className="mt-1 flex min-w-0 items-center gap-1.5 text-sm text-slate-500">
              <FolderIcon
                className="h-3.5 w-3.5 flex-none text-slate-400"
                aria-hidden
              />
              <span className="truncate">
                {
                  // eslint-disable-next-line i18next/no-literal-string
                  folderTitles.join(" · ")
                }
              </span>
            </p>
          )}
          {!isLockedView && sourceAttribution && (
            <div
              className="mt-1 text-sm leading-snug text-slate-500 [&_a]:text-primary-600 [&_a]:underline [&_a]:decoration-primary-600/40 [&_a]:underline-offset-2"
              dangerouslySetInnerHTML={{ __html: sourceAttribution }}
            />
          )}
          {boundsNote && mode === "create" && (
            <p className="mt-3 text-sm text-slate-500">
              {t(
                "This layer has no stored extent, so the preview uses the map view that was on screen when the link was saved."
              )}
            </p>
          )}
          {mode === "create" && choices.showSwitch && (
            <div className="mt-4">
              <VersionSwitch
                draftTarget={choices.targetDraft}
                onChange={setDraftTarget}
              />
            </div>
          )}
          {access && (
            <div
              className={
                mode === "create" && choices.warnAdminsOnly ? "mt-2.5" : "mt-4"
              }
            >
              {access}
            </div>
          )}
          {!isLockedView &&
            subjectItem?.hasMetadata &&
            (subjectId || subjectItem.id) && (
              <LayerLinkMetadata
                itemId={subjectItem.id}
                stableId={subjectId}
              />
            )}
          {mode === "create" && url && (
            <div className="mt-5">
              <p className="mb-3 text-sm leading-relaxed text-slate-600">
                <Trans ns="mapBookmarks">
                  Share a link to this layer by using the URL below.
                </Trans>
              </p>
              <CopyLinkField url={url} />
            </div>
          )}
    </BookmarkCard>
  );
}
