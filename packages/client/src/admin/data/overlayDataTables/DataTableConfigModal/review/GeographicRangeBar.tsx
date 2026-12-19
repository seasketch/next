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
  assumed = false,
}: {
  studySpan: { min: number; max: number; span: number };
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
      className="relative h-4 w-full overflow-hidden rounded bg-gray-100"
    >
      {surveyed && (
        <div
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
        <div
          style={{ left: `${observed.left}%`, width: `${observed.width}%` }}
          className="absolute bottom-0.5 top-0.5 rounded-sm bg-blue-600"
        />
      )}
    </div>
  );
}
