import {
  ArrowsExpandIcon,
  ChevronUpIcon,
  DownloadIcon,
  LockClosedIcon,
  MapIcon,
  XIcon,
} from "@heroicons/react/outline";
import { motion, useIsPresent } from "framer-motion";
import { ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Trans, useTranslation } from "react-i18next";
import Spinner from "../components/Spinner";
import { fitImageSize } from "../components/bookmarkCardFacts";

const FULL_SIZE_BAR = 64;
const loadedPreviewUrls = new Set<string>();

function imageSrc(imageId?: string | null) {
  if (!imageId) {
    return null;
  }
  return (
    // eslint-disable-next-line i18next/no-literal-string
    `${process.env.REACT_APP_CLOUDFLARE_IMAGES_ENDPOINT || ""}${imageId}/public`
  );
}

function PreviewThumbnail({
  imageId,
  standIn,
  pending,
  failed,
  unavailable,
}: {
  imageId?: string | null;
  standIn?: string | null;
  pending: boolean;
  failed: boolean;
  unavailable?: ReactNode;
}) {
  const src = imageSrc(imageId);
  const alreadyLoaded = Boolean(src && loadedPreviewUrls.has(src));
  const [loaded, setLoaded] = useState(alreadyLoaded);
  const [broken, setBroken] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);
  useEffect(() => {
    const isCached = Boolean(
      src &&
        (loadedPreviewUrls.has(src) ||
          (imgRef.current &&
            imgRef.current.complete &&
            imgRef.current.naturalWidth > 0))
    );
    if (isCached && src) {
      loadedPreviewUrls.add(src);
    }
    setLoaded(isCached);
    setBroken(false);
  }, [src]);
  // `pending` means the screenshot service has not produced an image yet.
  // Once that image exists, the card is only waiting for the browser to
  // download it, which is a spinner and not another render.
  const rendering = !failed && !broken && pending && !src;
  const fetching = !failed && !broken && Boolean(src) && !loaded;
  const showUnavailable = (failed && !src) || (broken && !standIn);
  return (
    <div className="relative aspect-[3/2] w-full overflow-hidden bg-primary-700">
      <div className="absolute inset-0 bg-gradient-to-br from-primary-700 via-primary-500 to-sky-300" />
      {standIn && !loaded && (
        <img
          alt=""
          src={standIn}
          className={
            rendering
              ? "absolute inset-x-0 top-0 h-[116%] w-full origin-center scale-105 object-cover object-top blur-xl transition-[filter,transform] duration-700"
              : "absolute inset-x-0 top-0 h-[107%] w-full object-cover object-top"
          }
        />
      )}
      {rendering && (
        <>
          {standIn && <div className="absolute inset-0 bg-slate-950/45" />}
          <motion.div
            className="absolute inset-y-0 w-1/2 bg-gradient-to-r from-transparent via-white/30 to-transparent"
            initial={{ x: "-130%" }}
            animate={{ x: "240%" }}
            transition={{ duration: 1.8, repeat: Infinity, ease: "easeInOut" }}
          />
          <div className="relative flex h-full flex-col items-center justify-center gap-3 text-white">
            <Spinner color="white" large />
            <span className="text-sm font-medium tracking-wide text-white/90">
              <Trans ns="mapBookmarks">Rendering map image…</Trans>
            </span>
          </div>
        </>
      )}
      {fetching && (
        <div className="relative flex h-full items-center justify-center">
          <Spinner color="white" large />
        </div>
      )}
      {src && !broken && (
        <motion.img
          ref={imgRef}
          alt=""
          src={src}
          className="absolute inset-x-0 top-0 h-[107%] w-full object-cover object-top"
          initial={alreadyLoaded ? false : { opacity: 0 }}
          animate={{ opacity: loaded ? 1 : 0 }}
          transition={{ duration: alreadyLoaded ? 0 : 0.25 }}
          onLoad={() => {
            loadedPreviewUrls.add(src);
            setLoaded(true);
          }}
          onError={() => setBroken(true)}
        />
      )}
      {showUnavailable && (
        <div className="relative flex h-full items-center justify-center px-8 text-center text-sm leading-relaxed text-white/90">
          {unavailable || (
            <Trans ns="mapBookmarks">The preview could not be created.</Trans>
          )}
        </div>
      )}
    </div>
  );
}

export type BookmarkCardLockedState = {
  heading: string;
  description?: string;
  subtle?: boolean;
};

function LockedBanner({
  heading,
  description,
  subtle,
  hasDisplayButton,
}: BookmarkCardLockedState & { hasDisplayButton: boolean }) {
  if (subtle) {
    return (
      <div
        className={`relative flex w-full flex-col items-center justify-center border-b border-slate-200 bg-gradient-to-br from-slate-100 via-slate-50 to-slate-200/70 px-6 text-center ${
          hasDisplayButton ? "pb-14 pt-8" : "py-9"
        }`}
      >
        <div className="flex h-11 w-11 items-center justify-center rounded-full bg-white text-slate-600 shadow-sm ring-1 ring-slate-200">
          <LockClosedIcon className="h-5 w-5" aria-hidden />
        </div>
        <p className="mt-3 text-sm font-semibold text-slate-800">{heading}</p>
        {description && (
          <p className="mt-1 max-w-sm text-xs leading-relaxed text-slate-600">
            {description}
          </p>
        )}
      </div>
    );
  }
  return (
    <div className="relative flex w-full flex-col items-center justify-center overflow-hidden bg-gradient-to-br from-slate-900 via-slate-800 to-slate-700 px-8 py-10 text-center">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top,rgba(255,255,255,0.09),transparent_65%)]" />
      <div className="relative flex h-12 w-12 items-center justify-center rounded-full bg-white/10 text-white ring-1 ring-white/20">
        <LockClosedIcon className="h-6 w-6" aria-hidden />
      </div>
      <p className="relative mt-3.5 text-base font-semibold tracking-tight text-white">
        {heading}
      </p>
      {description && (
        <p className="relative mt-1 max-w-sm text-sm leading-relaxed text-slate-300">
          {description}
        </p>
      )}
    </div>
  );
}

export default function BookmarkCard({
  labelledBy,
  imageId,
  standIn,
  pending,
  failed,
  unavailable,
  locked,
  onClose,
  children,
  pinned,
  footer,
  summary,
  label,
  onDownload,
  onDisplay,
  displayDisabled,
  displayLoading,
  preventClose,
}: {
  labelledBy: string;
  imageId?: string | null;
  standIn?: string | null;
  pending: boolean;
  failed: boolean;
  unavailable?: ReactNode;
  locked?: BookmarkCardLockedState | null;
  onClose: () => void;
  children: ReactNode;
  pinned?: ReactNode;
  footer?: ReactNode;
  summary?: ReactNode;
  label?: string;
  onDownload?: () => void;
  onDisplay?: () => void;
  displayDisabled?: boolean;
  displayLoading?: boolean;
  preventClose?: boolean;
}) {
  const { t } = useTranslation("mapBookmarks");
  const isPresent = useIsPresent();
  const [expanded, setExpanded] = useState(false);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(
    null
  );
  const [bounds, setBounds] = useState({
    width: typeof window === "undefined" ? 1280 : window.innerWidth,
    height: typeof window === "undefined" ? 800 : window.innerHeight,
  });
  const src = locked ? null : imageSrc(imageId);
  const effectiveStandIn = locked ? null : standIn;
  const canExpand = !locked && Boolean(src || effectiveStandIn);

  useEffect(() => {
    setNatural(null);
  }, [src, effectiveStandIn]);

  useEffect(() => {
    if (!expanded) {
      return;
    }
    const update = () => {
      setBounds({ width: window.innerWidth, height: window.innerHeight });
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [expanded]);

  useEffect(() => {
    if (!expanded) {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      event.stopImmediatePropagation();
      event.preventDefault();
      setExpanded(false);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [expanded]);

  const fitted = natural
    ? fitImageSize(natural, {
        width: bounds.width,
        height: Math.max(bounds.height - FULL_SIZE_BAR, 1),
      })
    : null;

  const fullImage = (
    <img
      alt=""
      src={src || standIn || undefined}
      style={
        fitted
          ? { width: fitted.width, height: fitted.height }
          : undefined
      }
      className={fitted ? "block" : "max-h-full max-w-full object-contain"}
      onLoad={(event) => {
        const img = event.currentTarget;
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
          setNatural({ width: img.naturalWidth, height: img.naturalHeight });
        }
      }}
    />
  );

  if (expanded && canExpand) {
    return createPortal(
      <motion.div
        id="overlay-body"
        role="dialog"
        aria-modal="true"
        aria-label={label}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.16, ease: "easeOut" }}
        className={`fixed inset-0 z-[70] flex flex-col bg-slate-950${
          isPresent ? "" : " pointer-events-none"
        }`}
      >
        <div
          className="flex min-h-0 flex-1 items-center justify-center"
          onMouseDown={(event) => {
            if (isPresent && event.target === event.currentTarget) {
              setExpanded(false);
            }
          }}
        >
          {fullImage}
        </div>
        <button
          type="button"
          disabled={preventClose}
          className="absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-full bg-white text-slate-700 shadow-md ring-1 ring-black/10 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
          onClick={() => {
            if (isPresent && !preventClose) {
              onClose();
            }
          }}
          aria-label={t("Close")}
        >
          <XIcon className="h-4 w-4" />
        </button>
        <button
          type="button"
          className="flex h-16 w-full flex-none items-center gap-4 border-t border-white/10 bg-white px-5 text-left hover:bg-slate-50"
          onClick={() => setExpanded(false)}
        >
          <div className="min-w-0 flex-1">{summary}</div>
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1.5 text-sm font-medium text-slate-700">
            <ChevronUpIcon className="h-4 w-4" />
            <Trans ns="mapBookmarks">Show card</Trans>
          </span>
        </button>
      </motion.div>,
      document.body
    );
  }

  return createPortal(
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.16, ease: "easeOut" }}
      className={`fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/45 p-4${
        isPresent ? "" : " pointer-events-none"
      }`}
      onMouseDown={(event) => {
        if (isPresent && !preventClose && event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <motion.div
        id="overlay-body"
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        initial={{ y: 8, scale: 0.985 }}
        animate={{ y: 0, scale: 1 }}
        exit={{ y: 6, scale: 0.985 }}
        transition={{ duration: 0.16, ease: "easeOut" }}
        className="relative flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl bg-white text-slate-900 shadow-2xl ring-1 ring-black/5"
      >
        <div className="relative flex-none">
          {locked ? (
            <LockedBanner
              heading={locked.heading}
              description={locked.description}
              subtle={locked.subtle}
              hasDisplayButton={Boolean(onDisplay)}
            />
          ) : (
            <PreviewThumbnail
              imageId={imageId}
              standIn={effectiveStandIn}
              pending={pending}
              failed={failed}
              unavailable={unavailable}
            />
          )}
          {!locked && (canExpand || onDownload) && (
            <div className="absolute bottom-2.5 left-2.5 flex items-center gap-1.5">
              {canExpand && (
                <button
                  type="button"
                  className="flex h-7 w-7 items-center justify-center rounded-md bg-slate-950/30 text-white/85 backdrop-blur-[2px] hover:bg-slate-950/50 hover:text-white"
                  onClick={() => setExpanded(true)}
                  aria-label={t("View full size")}
                >
                  <ArrowsExpandIcon className="h-4 w-4" />
                </button>
              )}
              {onDownload && (
                <button
                  type="button"
                  className="flex h-7 w-7 items-center justify-center rounded-md bg-slate-950/30 text-white/85 backdrop-blur-[2px] hover:bg-slate-950/50 hover:text-white"
                  onClick={onDownload}
                  aria-label={t("Download image")}
                >
                  <DownloadIcon className="h-4 w-4" />
                </button>
              )}
            </div>
          )}
          {onDisplay && (
            <button
              type="button"
              disabled={displayDisabled || displayLoading}
              aria-busy={displayLoading || undefined}
              className="absolute bottom-3 right-3 inline-flex items-center gap-2 rounded-full bg-white px-4 py-2.5 text-sm font-semibold text-slate-900 shadow-xl ring-1 ring-black/10 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-75"
              onClick={onDisplay}
            >
              {displayLoading ? (
                <Spinner mini className="inline-flex opacity-100" />
              ) : (
                <MapIcon className="h-4 w-4 text-primary-600" />
              )}
              <Trans ns="mapBookmarks">Display on the map</Trans>
            </button>
          )}
          <button
            type="button"
            disabled={preventClose}
            className="absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-full bg-white text-slate-700 shadow-md ring-1 ring-black/10 hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
            onClick={() => {
              if (isPresent && !preventClose) {
                onClose();
              }
            }}
            aria-label={t("Close")}
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>
        <div className={`overflow-y-auto px-6 pt-5 ${footer ? "pb-4" : "pb-6"}`}>
          {children}
        </div>
        {footer && (
          <div className="flex-none border-t border-slate-100 px-6 py-4">
            {footer}
          </div>
        )}
        {pinned}
      </motion.div>
    </motion.div>,
    document.body
  );
}
