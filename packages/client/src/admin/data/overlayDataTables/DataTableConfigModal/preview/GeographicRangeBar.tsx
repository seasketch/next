import { AuthoringCoordinateSpan, SiteOrientation } from "@seasketch/data-tables";

/**
 * Where along the study area a species was looked for (light bar) and where
 * it was recorded above zero (dark bar).
 */
export default function GeographicRangeBar({
  studySpan,
  surveyedSpan,
  observedSpan,
  orientation,
  label,
}: {
  studySpan: { min: number; max: number; span: number };
  surveyedSpan?: AuthoringCoordinateSpan | null;
  observedSpan?: AuthoringCoordinateSpan | null;
  orientation: SiteOrientation;
  /** Text alternative describing the two ranges. */
  label: string;
}) {
  const toPercent = (span: AuthoringCoordinateSpan) => {
    // North-south layouts put north (highest latitude) on the left.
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
    <div
      role="img"
      aria-label={label}
      title={label}
      className="relative h-4 w-full min-w-[8rem] overflow-hidden rounded bg-gray-100"
    >
      {surveyed && (
        <div
          style={{ left: `${surveyed.left}%`, width: `${surveyed.width}%` }}
          className="absolute bottom-0.5 top-0.5 rounded-sm bg-blue-200"
        />
      )}
      {observed && (
        <div
          style={{ left: `${observed.left}%`, width: `${observed.width}%` }}
          className="absolute bottom-0.5 top-0.5 rounded-sm bg-blue-600"
        />
      )}
    </div>
  );
}
