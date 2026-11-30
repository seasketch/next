import {
  BOOKMARK_LOCK_THRESHOLD,
  classifyBookmarkAccess,
} from "./bookmarkAccess";

test("returns open when no layers are restricted and image is not restricted", () => {
  expect(
    classifyBookmarkAccess({
      totalLayers: 4,
      restrictedCount: 0,
      missingCount: 0,
      imageRestricted: false,
    })
  ).toEqual({
    mode: "open",
    accessibleCount: 4,
    unavailableCount: 0,
  });

  expect(
    classifyBookmarkAccess({
      totalLayers: 4,
      restrictedCount: 0,
      missingCount: 2,
      imageRestricted: false,
    })
  ).toEqual({
    mode: "open",
    accessibleCount: 2,
    unavailableCount: 2,
  });
});

test("returns partial when a small subset of layers is restricted", () => {
  expect(
    classifyBookmarkAccess({
      totalLayers: 4,
      restrictedCount: 1,
      missingCount: 0,
      imageRestricted: true,
    })
  ).toEqual({
    mode: "partial",
    accessibleCount: 3,
    unavailableCount: 1,
  });

  expect(
    classifyBookmarkAccess({
      totalLayers: 4,
      restrictedCount: 2,
      missingCount: 0,
      imageRestricted: true,
    })
  ).toEqual({
    mode: "partial",
    accessibleCount: 2,
    unavailableCount: 2,
  });
});

test("returns locked when all layers or a vast proportion are restricted", () => {
  expect(BOOKMARK_LOCK_THRESHOLD).toBe(0.75);

  expect(
    classifyBookmarkAccess({
      totalLayers: 4,
      restrictedCount: 3,
      missingCount: 0,
      imageRestricted: true,
    })
  ).toEqual({
    mode: "locked",
    accessibleCount: 1,
    unavailableCount: 3,
  });

  expect(
    classifyBookmarkAccess({
      totalLayers: 4,
      restrictedCount: 4,
      missingCount: 0,
      imageRestricted: true,
    })
  ).toEqual({
    mode: "locked",
    accessibleCount: 0,
    unavailableCount: 4,
  });

  // 2 restricted + 1 deleted out of 3 => 0 accessible => locked
  expect(
    classifyBookmarkAccess({
      totalLayers: 3,
      restrictedCount: 2,
      missingCount: 1,
      imageRestricted: true,
    })
  ).toEqual({
    mode: "locked",
    accessibleCount: 0,
    unavailableCount: 3,
  });
});

test("returns locked when 0 layers exist but bookmark image is restricted", () => {
  expect(
    classifyBookmarkAccess({
      totalLayers: 0,
      restrictedCount: 0,
      missingCount: 0,
      imageRestricted: true,
    })
  ).toEqual({
    mode: "locked",
    accessibleCount: 0,
    unavailableCount: 0,
  });
});
