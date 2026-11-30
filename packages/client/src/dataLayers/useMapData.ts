import { useState, useEffect, useMemo, useCallback } from "react";
import { useParams } from "react-router-dom";
import {
  BasemapDetailsFragment,
  DataLayerDetailsFragment,
  DataSourceDetailsFragment,
  OverlayFragment,
  useGetBasemapsQuery,
  useLayersAndSourcesForItemsQuery,
  usePublishedTableOfContentsQuery,
  useDraftTableOfContentsQuery,
} from "../generated/graphql";

export interface UseMapDataOptions {
  /** When true, use draft table of contents (for admin preview). Default: false (published). */
  draft?: boolean;
}

/**
 * Pure data-fetching hook. Returns basemaps, table of contents items,
 * data layers, data sources, and loading/error status for the current project.
 */
export default function useMapData(options?: UseMapDataOptions) {
  const { draft = false } = options ?? {};
  const { slug } = useParams<{ slug: string }>();
  const scopeKey = `${slug || ""}:${draft ? "draft" : "published"}`;
  const [basemaps, setBasemaps] = useState<
    BasemapDetailsFragment[] | undefined
  >(undefined);
  const [tableOfContentsItems, setTableOfContentsItems] = useState<
    OverlayFragment[]
  >([]);
  const [dataLayers, setDataLayers] = useState<DataLayerDetailsFragment[]>([]);
  const [dataSources, setDataSources] = useState<DataSourceDetailsFragment[]>(
    []
  );
  const [loadedScopeKey, setLoadedScopeKey] = useState<string | null>(null);

  const publishedTocQuery = usePublishedTableOfContentsQuery({
    variables: { slug },
    skip: draft,
    notifyOnNetworkStatusChange: true,
  });
  const draftTocQuery = useDraftTableOfContentsQuery({
    variables: { slug },
    skip: !draft,
    notifyOnNetworkStatusChange: true,
  });
  const tocQuery = draft ? draftTocQuery : publishedTocQuery;
  const tocItems = draft
    ? draftTocQuery.data?.projectBySlug?.draftTableOfContentsItems
    : publishedTocQuery.data?.projectBySlug?.tableOfContentsItems;

  const layerTocItemIds = useMemo(
    () =>
      tocItems
        ? tocItems
            .filter((t: { dataLayerId?: number | null }) => t.dataLayerId != null)
            .map((t: { id: number }) => t.id)
        : [],
    [tocItems]
  );
  const hasLayerTocItems = layerTocItemIds.length > 0;

  const layersAndSourcesQuery = useLayersAndSourcesForItemsQuery({
    variables: {
      slug,
      tableOfContentsItemIds: layerTocItemIds,
    },
    skip: !tocItems || !hasLayerTocItems,
    notifyOnNetworkStatusChange: true,
  });
  const basemapsQuery = useGetBasemapsQuery({
    variables: {
      slug,
    },
  });

  useEffect(() => {
    setTableOfContentsItems([]);
    setDataLayers([]);
    setDataSources([]);
    setLoadedScopeKey(null);
  }, [scopeKey]);

  useEffect(() => {
    if (basemapsQuery.data?.projectBySlug?.basemaps) {
      setBasemaps(
        basemapsQuery.data.projectBySlug.basemaps as BasemapDetailsFragment[]
      );
    }
  }, [basemapsQuery.data]);

  useEffect(() => {
    if (tocItems) {
      setTableOfContentsItems(tocItems);
      if (!hasLayerTocItems) {
        setDataLayers([]);
        setDataSources([]);
        setLoadedScopeKey(scopeKey);
      }
    }
  }, [tocItems, hasLayerTocItems, scopeKey]);

  useEffect(() => {
    if (
      hasLayerTocItems &&
      layersAndSourcesQuery.data?.projectBySlug?.dataLayersForItems &&
      layersAndSourcesQuery.data?.projectBySlug?.dataSourcesForItems
    ) {
      setDataLayers(
        layersAndSourcesQuery.data.projectBySlug.dataLayersForItems
      );
      setDataSources(
        layersAndSourcesQuery.data.projectBySlug.dataSourcesForItems
      );
      setLoadedScopeKey(scopeKey);
    }
  }, [hasLayerTocItems, layersAndSourcesQuery.data, scopeKey]);

  const layersAndSourcesError =
    !tocItems && !tocQuery.loading && tocQuery.error
      ? tocQuery.error
      : hasLayerTocItems &&
        !layersAndSourcesQuery.loading &&
        layersAndSourcesQuery.error
      ? layersAndSourcesQuery.error
      : undefined;

  const layersAndSourcesLoaded =
    loadedScopeKey === scopeKey && !layersAndSourcesError;

  const retryLayersAndSources = useCallback(async () => {
    if (!tocItems) {
      await (draft ? draftTocQuery.refetch() : publishedTocQuery.refetch());
      return;
    }
    if (hasLayerTocItems) {
      await layersAndSourcesQuery.refetch();
    }
  }, [
    tocItems,
    draft,
    draftTocQuery,
    publishedTocQuery,
    hasLayerTocItems,
    layersAndSourcesQuery,
  ]);

  return {
    basemaps,
    tableOfContentsItems,
    dataSources,
    dataLayers,
    layersAndSourcesLoaded,
    layersAndSourcesError,
    retryLayersAndSources,
  };
}
