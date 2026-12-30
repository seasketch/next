import {
  AuthoringCoordinateSpan,
  AuthoringSiteEntry,
  SiteOrientation,
  siteOccupancyBit,
  siteOccupancyIndex,
} from "@seasketch/data-tables";

/**
 * Where along the study area a species was looked for (light bar) and where
 * it was recorded above zero (dark bar).
 *
 * Occupancy is indexed by join key. This component assembles the current
 * north-south or west-east display order from site coordinates and looks up
 * each site, so unoccupied stretches stay visible as gaps.
 */
export default function GeographicRangeBar({
  studySpan,
  sites,
  occupancyKeys,
  surveyedOccupancy,
  observedOccupancy,
  surveyedSpan,
  observedSpan,
  orientation,
  label,
  assumed = false,
}: {
  studySpan: { min: number; max: number; span: number };
  sites?: readonly AuthoringSiteEntry[];
  occupancyKeys?: readonly string[];
  surveyedOccupancy?: string | null;
  observedOccupancy?: string | null;
  surveyedSpan?: AuthoringCoordinateSpan | null;
  observedSpan?: AuthoringCoordinateSpan | null;
  orientation: SiteOrientation;
  /** Text alternative describing the two ranges. */
  label: string;
  /**
   * When true, the background range represents dynamically assumed zeros rather
   * than empirical survey effort recorded in the source file.
   */
  assumed?: boolean;
}) {
  const slots = occupancySlots({
    studySpan,
    sites,
    occupancyKeys,
    surveyedOccupancy,
    observedOccupancy,
    orientation,
  });
  const surveyedSegments = slots
    ? mergeOccupancySegments(slots, "surveyed")
    : null;
  const observedSegments = slots
    ? mergeOccupancySegments(slots, "observed")
    : null;

  return (
    <div
      role="img"
      aria-label={label}
      title={label}
      className="relative h-4 w-full overflow-hidden rounded bg-gray-100"
    >
      {surveyedSegments && observedSegments ? (
        <>
          {surveyedSegments.map((segment) => (
            <span
              key={`surveyed-${segment.key}`}
              style={
                assumed
                  ? {
                      left: `${segment.left}%`,
                      width: `${segment.width}%`,
                      minWidth: 1,
                      backgroundImage:
                        "repeating-linear-gradient(-45deg, transparent, transparent 3px, rgba(148, 163, 184, 0.35) 3px, rgba(148, 163, 184, 0.35) 5px)",
                    }
                  : {
                      left: `${segment.left}%`,
                      width: `${segment.width}%`,
                      minWidth: 1,
                    }
              }
              className={
                assumed
                  ? "absolute bottom-0.5 top-0.5 border border-dashed border-gray-300 bg-gray-50"
                  : "absolute bottom-0.5 top-0.5 bg-blue-200"
              }
            />
          ))}
          {observedSegments.map((segment) => (
            <span
              key={`observed-${segment.key}`}
              style={{
                left: `${segment.left}%`,
                width: `${segment.width}%`,
                minWidth: 1,
              }}
              className="absolute bottom-0.5 top-0.5 bg-blue-600"
            />
          ))}
        </>
      ) : (
        <EnvelopeFallback
          studySpan={studySpan}
          surveyedSpan={surveyedSpan}
          observedSpan={observedSpan}
          orientation={orientation}
          assumed={assumed}
        />
      )}
    </div>
  );
}

export function orderSitesForRange(
  sites: readonly AuthoringSiteEntry[],
  orientation: SiteOrientation
): AuthoringSiteEntry[] {
  return sites
    .filter((site) => {
      const coord = orientation === "north-south" ? site.lat : site.lon;
      return (
        site.matchedInOverlay &&
        typeof coord === "number" &&
        Number.isFinite(coord)
      );
    })
    .slice()
    .sort((a, b) => {
      const aLat = a.lat ?? 0;
      const bLat = b.lat ?? 0;
      const aLon = a.lon ?? 0;
      const bLon = b.lon ?? 0;
      if (orientation === "north-south") {
        if (bLat !== aLat) return bLat - aLat;
        if (aLon !== bLon) return aLon - bLon;
      } else {
        if (aLon !== bLon) return aLon - bLon;
        if (bLat !== aLat) return bLat - aLat;
      }
      return a.joinKey < b.joinKey ? -1 : a.joinKey > b.joinKey ? 1 : 0;
    });
}

interface OccupancySlot {
  key: string;
  left: number;
  width: number;
  surveyed: boolean;
  observed: boolean;
}

interface OccupancySegment {
  key: string;
  left: number;
  width: number;
}

const TOUCH_EPSILON = 0.05;

/** Join touching site slots so a continuous occupied stretch draws as one bar. */
export function mergeOccupancySegments(
  slots: readonly OccupancySlot[],
  kind: "surveyed" | "observed"
): OccupancySegment[] {
  const selected = slots
    .filter((slot) => slot[kind])
    .slice()
    .sort((a, b) => a.left - b.left || a.key.localeCompare(b.key));
  const merged: OccupancySegment[] = [];
  for (const slot of selected) {
    const last = merged[merged.length - 1];
    const slotRight = slot.left + slot.width;
    if (last && slot.left <= last.left + last.width + TOUCH_EPSILON) {
      last.width = Math.max(last.left + last.width, slotRight) - last.left;
    } else {
      merged.push({ key: slot.key, left: slot.left, width: slot.width });
    }
  }
  return merged;
}

export function occupancySlots({
  studySpan,
  sites,
  occupancyKeys,
  surveyedOccupancy,
  observedOccupancy,
  orientation,
}: {
  studySpan: { min: number; max: number; span: number };
  sites?: readonly AuthoringSiteEntry[];
  occupancyKeys?: readonly string[];
  surveyedOccupancy?: string | null;
  observedOccupancy?: string | null;
  orientation: SiteOrientation;
}): OccupancySlot[] | null {
  if (
    !sites?.length ||
    !occupancyKeys?.length ||
    (!surveyedOccupancy && !observedOccupancy) ||
    !(studySpan.span > 0)
  ) {
    return null;
  }
  const ordered = orderSitesForRange(sites, orientation);
  if (!ordered.length) return null;
  const index = siteOccupancyIndex(occupancyKeys);
  const placed = ordered.flatMap((site) => {
    const coord = orientation === "north-south" ? site.lat : site.lon;
    const occupancyIndex = index.get(site.joinKey);
    if (typeof coord !== "number" || occupancyIndex === undefined) return [];
    return [
      {
        key: site.joinKey,
        coord,
        surveyed: surveyedOccupancy
          ? siteOccupancyBit(surveyedOccupancy, occupancyIndex)
          : false,
        observed: observedOccupancy
          ? siteOccupancyBit(observedOccupancy, occupancyIndex)
          : false,
      },
    ];
  });
  if (!placed.length) return null;

  const toPercent = (coord: number) =>
    orientation === "north-south"
      ? ((studySpan.max - coord) / studySpan.span) * 100
      : ((coord - studySpan.min) / studySpan.span) * 100;
  const highEnd = orientation === "north-south" ? studySpan.max : studySpan.min;
  const lowEnd = orientation === "north-south" ? studySpan.min : studySpan.max;

  return placed.flatMap((site, i) => {
    if (!site.surveyed && !site.observed) return [];
    const prev = placed[i - 1]?.coord ?? highEnd;
    const next = placed[i + 1]?.coord ?? lowEnd;
    const start = (site.coord + prev) / 2;
    const end = (site.coord + next) / 2;
    const left = Math.max(0, Math.min(100, toPercent(start)));
    const right = Math.max(0, Math.min(100, toPercent(end)));
    return [
      {
        key: site.key,
        left: Math.min(left, right),
        width: Math.max(0, Math.abs(right - left)),
        surveyed: site.surveyed,
        observed: site.observed,
      },
    ];
  });
}

function EnvelopeFallback({
  studySpan,
  surveyedSpan,
  observedSpan,
  orientation,
  assumed,
}: {
  studySpan: { min: number; max: number; span: number };
  surveyedSpan?: AuthoringCoordinateSpan | null;
  observedSpan?: AuthoringCoordinateSpan | null;
  orientation: SiteOrientation;
  assumed: boolean;
}) {
  const toPercent = (span: AuthoringCoordinateSpan) => {
    const left =
      orientation === "north-south"
        ? ((studySpan.max - span.max) / studySpan.span) * 100
        : ((span.min - studySpan.min) / studySpan.span) * 100;
    const right =
      orientation === "north-south"
        ? ((studySpan.max - span.min) / studySpan.span) * 100
        : ((span.max - studySpan.min) / studySpan.span) * 100;
    return {
      left: Math.max(0, Math.min(100, left)),
      width: Math.max(2, Math.min(100, right - left)),
    };
  };
  const surveyed = surveyedSpan ? toPercent(surveyedSpan) : null;
  const observed = observedSpan ? toPercent(observedSpan) : null;
  return (
    <>
      {surveyed && (
        <span
          style={
            assumed
              ? {
                  left: `${surveyed.left}%`,
                  width: `${surveyed.width}%`,
                  backgroundImage:
                    "repeating-linear-gradient(-45deg, transparent, transparent 3px, rgba(148, 163, 184, 0.35) 3px, rgba(148, 163, 184, 0.35) 5px)",
                }
              : { left: `${surveyed.left}%`, width: `${surveyed.width}%` }
          }
          className={
            assumed
              ? "absolute bottom-0.5 top-0.5 rounded-sm border border-dashed border-gray-300 bg-gray-50"
              : "absolute bottom-0.5 top-0.5 rounded-sm bg-blue-200"
          }
        />
      )}
      {observed && (
        <span
          style={{ left: `${observed.left}%`, width: `${observed.width}%` }}
          className="absolute bottom-0.5 top-0.5 rounded-sm bg-blue-600"
        />
      )}
    </>
  );
}
