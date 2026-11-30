import {
  ApolloClient,
  NormalizedCacheObject,
  useApolloClient,
} from "@apollo/client";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { MapBookmarkDetailsFragment } from "../generated/graphql";
import { MapManagerContext, MapOverlayContext } from "./MapContextManager";

export type BookmarkDisplayErrorKind = "load_failed" | "display_failed";

export interface UseBookmarkDisplayOptions {
  bookmark: MapBookmarkDetailsFragment | null | undefined;
  onClose: () => void;
}

export interface UseBookmarkDisplayResult {
  /**
   * True after the user clicks Display while waiting for layer/source data
   * or map readiness, or while applying the bookmark to the map.
   */
  busy: boolean;
  errorKind: BookmarkDisplayErrorKind | null;
  errorMessage: string | null;
  triggerDisplay: () => Promise<void>;
}

/**
 * Coordinates clicking "Display on the map" with layersAndSourcesForItems
 * readiness and map initialization.
 *
 * If the user clicks Display before data or map readiness arrives, `busy`
 * stays true (disabling the button, showing a spinner, and preventing the
 * modal from closing) until the data arrives, then applies the bookmark and
 * closes the modal. If the query fails, `busy` clears so the modal can be
 * closed and an error with retry is surfaced.
 */
export function useBookmarkDisplay({
  bookmark,
  onClose,
}: UseBookmarkDisplayOptions): UseBookmarkDisplayResult {
  const client = useApolloClient() as ApolloClient<NormalizedCacheObject>;
  const { manager, ready } = useContext(MapManagerContext);
  const {
    layersAndSourcesLoaded,
    layersAndSourcesError,
    retryLayersAndSources,
  } = useContext(MapOverlayContext);

  const [waitingForData, setWaitingForData] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [applying, setApplying] = useState(false);
  const [actionError, setActionError] = useState<{
    kind: BookmarkDisplayErrorKind;
    message: string;
  } | null>(null);

  const mountedRef = useRef(true);
  const applyingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const bookmarkId = bookmark?.id ?? null;
  useEffect(() => {
    setWaitingForData(false);
    setActionError(null);
  }, [bookmarkId]);

  useEffect(() => {
    if (layersAndSourcesLoaded === true && !layersAndSourcesError) {
      setActionError((prev) => (prev?.kind === "load_failed" ? null : prev));
    }
  }, [layersAndSourcesLoaded, layersAndSourcesError]);

  const dataReady = layersAndSourcesLoaded !== false && !layersAndSourcesError;
  const canShowNow = Boolean(bookmark && manager && ready && dataReady);

  const applyBookmark = useCallback(async () => {
    if (!bookmark || !manager || applyingRef.current) {
      return;
    }
    applyingRef.current = true;
    setApplying(true);
    setActionError(null);
    try {
      await manager.showMapBookmark(bookmark, true, client);
      if (mountedRef.current) {
        setWaitingForData(false);
        setApplying(false);
        onClose();
      }
    } catch (err) {
      if (mountedRef.current) {
        setWaitingForData(false);
        setApplying(false);
        setActionError({
          kind: "display_failed",
          message: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      applyingRef.current = false;
    }
  }, [bookmark, manager, client, onClose]);

  useEffect(() => {
    if (!waitingForData || retrying) {
      return;
    }
    if (layersAndSourcesError) {
      setWaitingForData(false);
      setActionError({
        kind: "load_failed",
        message: layersAndSourcesError.message,
      });
      return;
    }
    if (canShowNow) {
      void applyBookmark();
    }
  }, [
    waitingForData,
    retrying,
    layersAndSourcesError,
    canShowNow,
    applyBookmark,
  ]);

  const triggerDisplay = useCallback(async () => {
    if (!bookmark || applyingRef.current || retrying) {
      return;
    }
    setActionError(null);

    if (canShowNow) {
      await applyBookmark();
      return;
    }

    if (layersAndSourcesError) {
      if (!retryLayersAndSources) {
        setActionError({
          kind: "load_failed",
          message: layersAndSourcesError.message,
        });
        return;
      }
      setWaitingForData(true);
      setRetrying(true);
      try {
        await retryLayersAndSources();
      } catch (err) {
        if (mountedRef.current) {
          setWaitingForData(false);
          setActionError({
            kind: "load_failed",
            message: err instanceof Error ? err.message : String(err),
          });
        }
      } finally {
        if (mountedRef.current) {
          setRetrying(false);
        }
      }
      return;
    }

    setWaitingForData(true);
  }, [
    bookmark,
    retrying,
    canShowNow,
    applyBookmark,
    layersAndSourcesError,
    retryLayersAndSources,
  ]);

  const busy = waitingForData || retrying || applying;
  const effectiveError = busy
    ? null
    : actionError ??
      (layersAndSourcesError
        ? {
            kind: "load_failed" as BookmarkDisplayErrorKind,
            message: layersAndSourcesError.message,
          }
        : null);

  return {
    busy,
    errorKind: effectiveError?.kind ?? null,
    errorMessage: effectiveError?.message ?? null,
    triggerDisplay,
  };
}
