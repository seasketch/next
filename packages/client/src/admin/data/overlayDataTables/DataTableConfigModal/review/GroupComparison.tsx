import { useTranslation } from "react-i18next";
import { ChevronRightIcon } from "@radix-ui/react-icons";
import { CoverageGroup } from "./siteMatrix";
import { formatCount } from "../previewInsights";

export function groupLabel(value: string, missing: string, blank: string) {
  return value === "(null)" ? missing : value.trim() || blank;
}

export default function GroupComparison({
  groups,
  labels,
  units,
  column,
  periodLabel,
  onSelect,
}: {
  groups: CoverageGroup[];
  labels: string[];
  units: string;
  column: string;
  periodLabel: string;
  onSelect: (group: CoverageGroup) => void;
}) {
  const { t } = useTranslation("admin:data");
  const dated = labels.length > 1;
  const sites = new Set<number>();
  const sharedSites = new Set<number>();
  for (const group of groups) {
    group.sites.forEach((site) => {
      if (sites.has(site)) sharedSites.add(site);
      sites.add(site);
    });
  }
  const peak = Math.max(
    1,
    ...groups.map((group) => Math.max(...group.sitesByPeriod.values()))
  );
  const layout = dated
    ? "grid-cols-[minmax(7rem,1fr)_4rem_6rem_9rem_minmax(14rem,2fr)_1rem]"
    : "grid-cols-[1fr_6rem_8rem_1rem]";
  const line = "grid items-center gap-3 px-3 py-2 text-right " + layout;
  return (
    <section className="flex min-h-0 flex-col gap-2 md:flex-1">
      <p className="text-sm text-gray-600">
        {sharedSites.size
          ? t("{{shared}} of {{total}} sites appear in multiple groups.", {
              shared: formatCount(sharedSites.size),
              total: formatCount(sites.size),
            })
          : t("Each site appears in only one group.")}{" "}
        {t("Select a group to explore its sites.")}
      </p>
      <div className="min-h-0 max-h-[55vh] overflow-auto overscroll-contain rounded-md border border-gray-200 text-sm tabular-nums md:max-h-none md:flex-1">
        <div className={dated ? "min-w-[680px]" : "min-w-[360px]"}>
          <div
            className={`${line} sticky top-0 z-[1] border-b border-gray-200 bg-gray-50 text-xs font-medium text-gray-600`}
          >
            <span className="break-words text-left">{column}</span>
            <span>{t("Sites")}</span>
            <span className="break-words">{units}</span>
            {dated && (
              <>
                <span>{periodLabel}</span>
                <div className="ml-3 flex flex-wrap justify-between gap-1">
                  <span>{labels[0]}</span>
                  <span>{t("Sites per period")}</span>
                  <span>{labels[labels.length - 1]}</span>
                </div>
              </>
            )}
          </div>
          {groups.map((group) => {
            const bins = Array.from(group.sitesByPeriod.keys());
            const first = labels[Math.min(...bins)];
            const last = labels[Math.max(...bins)];
            const value = groupLabel(group.value, t("Missing"), t("Blank"));
            return (
              <button
                type="button"
                key={group.index}
                onClick={() => onSelect(group)}
                className={`${line} w-full border-b border-gray-100 text-gray-800 last:border-0 hover:bg-blue-50 focus-visible:bg-blue-50`}
              >
                <span className="break-words text-left font-medium text-blue-700">
                  {value}
                </span>
                <span>{formatCount(group.sites.size)}</span>
                <span>{formatCount(group.units)}</span>
                {dated && (
                  <>
                    <span className="text-xs">
                      <span className="font-medium text-gray-900">
                        {formatCount(bins.length)}
                      </span>{" "}
                      <span className="text-gray-500">
                        (
                        {first === last
                          ? first
                          : t("{{first}}–{{last}}", { first, last })}
                        )
                      </span>
                    </span>
                    <span className="ml-3 flex h-9 items-end gap-px border-b border-gray-200">
                      {labels.map((label, index) => {
                        const n = group.sitesByPeriod.get(index) ?? 0;
                        return (
                          <span
                            key={index}
                            className="flex h-full min-w-0 flex-1 items-end justify-center hover:bg-gray-100"
                            title={t("{{period}} · {{n}} sites with records", {
                              period: label,
                              n: formatCount(n),
                            })}
                          >
                            <span
                              className="w-full max-w-[32px] rounded-t-sm bg-teal-600"
                              style={{
                                height: `${
                                  n ? Math.max(5, (100 * n) / peak) : 0
                                }%`,
                              }}
                            />
                          </span>
                        );
                      })}
                    </span>
                  </>
                )}
                <ChevronRightIcon
                  aria-hidden="true"
                  className="text-gray-400"
                />
              </button>
            );
          })}
        </div>
      </div>
      {dated && (
        <p className="text-xs text-gray-500">
          {t(
            "All charts use the same scale, from 0 to {{n}} sites. Gaps indicate periods without records.",
            { n: formatCount(peak) }
          )}
        </p>
      )}
      {sharedSites.size > 0 && (
        <p className="text-xs text-gray-500">
          {t(
            "A sampling unit that appears in several groups counts once in each. Group totals may overlap."
          )}
        </p>
      )}
    </section>
  );
}
