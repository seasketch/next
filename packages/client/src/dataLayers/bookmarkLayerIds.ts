export type BookmarkLayerCatalog = {
  /**
   * False until saved layer ids can be checked against the project.
   * An empty catalog, or a table of contents that has not yet been joined to
   * its data-layer records, is not evidence that saved layers are gone.
   */
  loaded: boolean;
  stableIds: readonly string[];
  /** Older bookmarks stored geoprocessing reference ids, data-layer ids, static ids, or table-of-contents row ids. */
  aliases: readonly string[];
};

export type OverlayCatalogReadiness = {
  tocItemCount: number;
  /**
   * Data-layer records supplied with the latest catalog reset.
   * Zero while that query is still in flight.
   */
  dataLayerRecordCount: number;
  /** True when at least one table-of-contents row points at a data layer. */
  tocExpectsDataLayers: boolean;
};

/**
 * The table of contents often arrives before data-layer records. Until those
 * records are applied, a saved id that is not yet joined is not evidence the
 * layer left the project.
 */
export function overlayCatalogReadyForBookmarkErrors(
  catalog: OverlayCatalogReadiness
): boolean {
  if (catalog.tocItemCount === 0 && catalog.dataLayerRecordCount === 0) {
    return false;
  }
  if (catalog.tocExpectsDataLayers && catalog.dataLayerRecordCount === 0) {
    return false;
  }
  return true;
}

/**
 * Build the catalog used to decide which bookmark layers are still in the
 * project. Table-of-contents stable ids and row ids count as soon as the
 * contents themselves have loaded.
 */
export function bookmarkLayerCatalogFromToc(input: {
  tocItems: readonly {
    stableId: string;
    id?: number | null;
    dataLayerId?: number | null;
  }[];
  joinedStableIds: readonly string[];
  dataLayerRecordCount: number;
  aliases?: readonly string[];
}): BookmarkLayerCatalog {
  const tocAliases: string[] = [];
  for (const item of input.tocItems) {
    if (item.id != null) {
      tocAliases.push(String(item.id));
    }
  }
  return {
    loaded: overlayCatalogReadyForBookmarkErrors({
      tocItemCount: input.tocItems.length,
      dataLayerRecordCount: input.dataLayerRecordCount,
      tocExpectsDataLayers: input.tocItems.some((item) =>
        Boolean(item.dataLayerId)
      ),
    }),
    stableIds: [
      ...input.joinedStableIds,
      ...input.tocItems.map((item) => item.stableId),
    ],
    aliases: [...(input.aliases || []), ...tocAliases],
  };
}

/**
 * Layer ids from a bookmark that are not in the current project.
 * Saved ids that match any current identifier are kept. A catalog that has
 * not loaded yet reports nothing missing.
 */
export function missingBookmarkLayerIds(
  layerIds: readonly string[],
  catalog: BookmarkLayerCatalog
): string[] {
  const ids = layerIds.filter((id) => id.length > 0);
  if (!catalog.loaded) {
    return [];
  }
  const known = new Set<string>([...catalog.stableIds, ...catalog.aliases]);
  return ids.filter((id) => !known.has(id));
}
