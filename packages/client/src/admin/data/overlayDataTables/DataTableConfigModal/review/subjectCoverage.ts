import {
  AuthoringCoverageSummary,
  AuthoringSiteMatrix,
} from "@seasketch/data-tables";
import { OrganismCatalogRow } from "@seasketch/geostats-types";
import { organismPreviewSearchText } from "../../dataTableOrganismForm";

/** Only sites with retained events belong on the common geographic axis. */
export function subjectStudySpan({ sites, orientation }: AuthoringSiteMatrix) {
  let min = Infinity;
  let max = -Infinity;
  for (const site of sites) {
    if (!site.matchedInOverlay || !site.totalEvents) continue;
    const coord = orientation === "north-south" ? site.lat : site.lon;
    if (typeof coord !== "number" || !Number.isFinite(coord)) continue;
    min = Math.min(min, coord);
    max = Math.max(max, coord);
  }
  if (max <= min) return null;
  // Leave space at either end for the bar's 2% minimum-width point marker.
  const pad = (max - min) * 0.025;
  return { min: min - pad, max: max + pad, span: max - min + 2 * pad };
}

export function subjectCoverage(
  { coverage, funnel }: Pick<AuthoringCoverageSummary, "coverage" | "funnel">,
  catalog?: ReadonlyMap<string, OrganismCatalogRow>
) {
  const dynamic = coverage.zeroPopulationMode === "any_missing_subjects";
  const calcEntries = coverage.columnCalculations
    ? Object.values(coverage.columnCalculations)
    : [];
  const mean =
    calcEntries.length > 0
      ? calcEntries.every((c) => c.withinReplicateOp === "mean")
      : coverage.withinReplicateOp === "mean";
  // sourcePipeline counts events in _v2_observations. Means retain explicit
  // zeros; sums also retain rows mixing zero and NULL across value columns.
  const nonzeroOnly = coverage.explicitZeroRowCount === funnel.foldedZeroRows;
  // Without assumed or folded zeros, the file and eligible counts are
  // identical. Show sample coverage instead of a column of 100% shares.
  const showBreakdown = dynamic || funnel.foldedZeroRows > 0;
  const rows = (coverage.subjectSummaries ?? []).map((entry) => {
    const { surveyedEvents: eligible, observedEvents: recorded } = entry;
    const denominator = showBreakdown ? eligible : funnel.events;
    // Coverage and editing always use the exact file value, even when two
    // different codes resolve to the same species.
    const taxon = catalog?.get(entry.subject);
    const common = taxon?.common_name || taxon?.supplied_common_name;
    const scientific =
      taxon?.scientific_name || taxon?.supplied_scientific_name;
    const label = common || scientific || entry.subject;
    return {
      subject: entry.subject,
      taxon,
      label,
      scientific,
      searchText: taxon
        ? organismPreviewSearchText(taxon)
        : entry.subject.toLowerCase(),
      eligible,
      excluded: funnel.events - eligible,
      recorded,
      share: denominator ? recorded / denominator : null,
      // In dynamic mode this may combine folded zeros AND missing rows.
      remainder: eligible - recorded,
      sites: entry.observedSites,
      span: entry.observedSpan,
      observedOccupancy: entry.observedOccupancy ?? null,
      // In dynamic mode the server supplies *global* site statistics, even
      // for subjects with excluded blank pairs. Never use these as evidence.
      fileSites: dynamic ? null : entry.surveyedSites,
      fileSpan: dynamic ? null : entry.surveyedSpan,
      surveyedOccupancy: dynamic ? null : entry.surveyedOccupancy ?? null,
    };
  });
  return { dynamic, mean, nonzeroOnly, showBreakdown, rows };
}

export type SubjectRow = ReturnType<typeof subjectCoverage>["rows"][number];
export type SubjectSort =
  | "subject"
  | "eligible"
  | "excluded"
  | "recorded"
  | "remainder"
  | "sites"
  | "share";

const byCode = new Intl.Collator(undefined, { numeric: true });

export function compareSubjects(
  a: SubjectRow,
  b: SubjectRow,
  field: SubjectSort,
  ascending: boolean
) {
  const byName =
    byCode.compare(a.label, b.label) || byCode.compare(a.subject, b.subject);
  if (field === "share" && (a.share === null || b.share === null)) {
    return Number(a.share === null) - Number(b.share === null) || byName;
  }
  const delta =
    field === "subject" ? byName : (a[field] ?? 0) - (b[field] ?? 0);
  return (ascending ? delta : -delta) || byName;
}
