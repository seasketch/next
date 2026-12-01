import {
  bookmarkLayerCatalogFromToc,
  missingBookmarkLayerIds,
  overlayCatalogReadyForBookmarkErrors,
} from "./bookmarkLayerIds";

const loaded = {
  loaded: true,
  stableIds: ["eez"],
  aliases: ["ref-eez", "42", "static-eez", "toc-row-1"],
};

describe("missingBookmarkLayerIds", () => {
  it("does not treat an unloaded catalog as missing layers", () => {
    expect(
      missingBookmarkLayerIds(["eez", "ref-eez"], {
        loaded: false,
        stableIds: [],
        aliases: [],
      })
    ).toEqual([]);
  });

  it("keeps stable ids and the ids older bookmarks stored", () => {
    expect(
      missingBookmarkLayerIds(
        ["eez", "ref-eez", "42", "static-eez", "toc-row-1"],
        loaded
      )
    ).toEqual([]);
  });

  it("reports an id that matches nothing in the project", () => {
    expect(missingBookmarkLayerIds(["eez", "gone", ""], loaded)).toEqual([
      "gone",
    ]);
  });

  it("returns nothing when the bookmark has no layers", () => {
    expect(missingBookmarkLayerIds([], loaded)).toEqual([]);
    expect(missingBookmarkLayerIds([""], loaded)).toEqual([]);
  });
});

describe("overlayCatalogReadyForBookmarkErrors", () => {
  it("is not ready before the table of contents arrives", () => {
    expect(
      overlayCatalogReadyForBookmarkErrors({
        tocItemCount: 0,
        dataLayerRecordCount: 0,
        tocExpectsDataLayers: false,
      })
    ).toBe(false);
  });

  it("is not ready when the table of contents arrived without its data layers", () => {
    expect(
      overlayCatalogReadyForBookmarkErrors({
        tocItemCount: 770,
        dataLayerRecordCount: 0,
        tocExpectsDataLayers: true,
      })
    ).toBe(false);
  });

  it("is ready once data-layer records have been applied", () => {
    expect(
      overlayCatalogReadyForBookmarkErrors({
        tocItemCount: 770,
        dataLayerRecordCount: 681,
        tocExpectsDataLayers: true,
      })
    ).toBe(true);
  });

  it("is ready for a table of contents that has no data layers", () => {
    expect(
      overlayCatalogReadyForBookmarkErrors({
        tocItemCount: 3,
        dataLayerRecordCount: 0,
        tocExpectsDataLayers: false,
      })
    ).toBe(true);
  });
});

describe("bookmarkLayerCatalogFromToc", () => {
  const toc = [{ stableId: "mapp-region", id: 1894023, dataLayerId: 1621001 }];

  it("does not report a public layer as missing before its data layer record joins", () => {
    const catalog = bookmarkLayerCatalogFromToc({
      tocItems: toc,
      joinedStableIds: [],
      dataLayerRecordCount: 0,
    });
    expect(missingBookmarkLayerIds(["mapp-region"], catalog)).toEqual([]);
    expect(missingBookmarkLayerIds(["1621001"], catalog)).toEqual([]);
  });

  it("keeps a layer that is still in the table of contents", () => {
    const catalog = bookmarkLayerCatalogFromToc({
      tocItems: toc,
      joinedStableIds: ["mapp-region"],
      dataLayerRecordCount: 1,
    });
    expect(missingBookmarkLayerIds(["mapp-region"], catalog)).toEqual([]);
    expect(missingBookmarkLayerIds(["1894023"], catalog)).toEqual([]);
  });

  it("reports a layer that is not in the project once data layers have loaded", () => {
    const catalog = bookmarkLayerCatalogFromToc({
      tocItems: toc,
      joinedStableIds: ["mapp-region"],
      dataLayerRecordCount: 1,
      aliases: ["static-mapp"],
    });
    expect(
      missingBookmarkLayerIds(["mapp-region", "gone", "static-mapp"], catalog)
    ).toEqual(["gone"]);
  });
});
