export type BookmarkAccessMode = "open" | "partial" | "locked";

/**
 * Proportion of restricted layers at or above which a multi-layer map bookmark
 * switches from per-layer warnings to a locked card.
 */
export const BOOKMARK_LOCK_THRESHOLD = 0.75;

/**
 * Decide whether a multi-layer map bookmark should render normally ("open"),
 * with per-layer restriction notices ("partial"), or as a locked card
 * ("locked").
 */
export function classifyBookmarkAccess(input: {
  totalLayers: number;
  restrictedCount: number;
  missingCount: number;
  imageRestricted: boolean;
}): {
  mode: BookmarkAccessMode;
  accessibleCount: number;
  unavailableCount: number;
} {
  const totalLayers = Math.max(0, input.totalLayers);
  const restrictedCount = Math.min(Math.max(0, input.restrictedCount), totalLayers);
  const missingCount = Math.min(
    Math.max(0, input.missingCount),
    Math.max(0, totalLayers - restrictedCount)
  );
  const unavailableCount = restrictedCount + missingCount;
  const accessibleCount = Math.max(0, totalLayers - unavailableCount);

  if (!input.imageRestricted && restrictedCount === 0) {
    return { mode: "open", accessibleCount, unavailableCount };
  }

  if (totalLayers === 0) {
    return {
      mode: input.imageRestricted ? "locked" : "open",
      accessibleCount: 0,
      unavailableCount: 0,
    };
  }

  if (
    restrictedCount > 0 &&
    (accessibleCount === 0 ||
      restrictedCount / totalLayers >= BOOKMARK_LOCK_THRESHOLD)
  ) {
    return { mode: "locked", accessibleCount, unavailableCount };
  }

  return { mode: "partial", accessibleCount, unavailableCount };
}
