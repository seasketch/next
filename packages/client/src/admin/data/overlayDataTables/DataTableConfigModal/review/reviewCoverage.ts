import { AuthoringCoverageSummary } from "@seasketch/data-tables";
import { summarizeSurveyPeriod } from "../previewInsights";

/** A layer feature is not a sample. An event with only zeroes still is. */
export function reviewCoverage({
  siteMatrix,
  timeline,
}: Pick<AuthoringCoverageSummary, "siteMatrix" | "timeline">) {
  const layer = siteMatrix.sites.filter((site) => site.matchedInOverlay);
  // With no overlay the pipeline treats all file keys as matched.
  const hasLayer =
    layer.length < siteMatrix.sites.length ||
    layer.some((s) => s.lat != null || s.lon != null || !s.totalEvents);
  const active = layer.filter((site) => site.totalEvents > 0);
  const period = summarizeSurveyPeriod(timeline.periods);
  const siteYears = new Map<number, Set<string>>();
  const annualSites = new Map<string, number>();
  // A split matrix can have several cells for the same site in one period.
  // Weeks can straddle two years, so don't infer calendar years from them.
  if (period && timeline.resolution !== "week") {
    for (const bin of timeline.periods) {
      if (
        bin.startIso >= period.first.startIso &&
        bin.startIso <= period.last.startIso
      ) {
        annualSites.set(bin.startIso.slice(0, 4), 0);
      }
    }
    for (const [site, index, , events] of siteMatrix.cells) {
      const bin = timeline.periods[index];
      if (
        !events ||
        !bin?.startIso ||
        !siteMatrix.sites[site]?.matchedInOverlay
      )
        continue;
      const year = bin.startIso.slice(0, 4);
      if (!siteYears.has(site)) siteYears.set(site, new Set());
      const seen = siteYears.get(site);
      if (seen && !seen.has(year)) {
        seen.add(year);
        annualSites.set(year, (annualSites.get(year) ?? 0) + 1);
      }
    }
  }
  const counts = Array.from(siteYears.values(), (values) => values.size);
  const years = Array.from(annualSites.values()).filter(Boolean).length;
  return {
    hasLayer,
    totalSites: layer.length,
    activeSites: active.length,
    period,
    annualSites: Array.from(annualSites, ([year, sites]) => ({ year, sites })),
    years,
    datedSites: counts.length,
    repeated: counts.filter((count) => count > 1).length,
    consistent: counts.filter((count) => count === years).length,
  };
}
