import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AuthoringCoverageSummary,
  isSentinelRule,
  SentinelEffect,
  SentinelRule,
} from "@seasketch/data-tables";
import { ChevronRightIcon, TrashIcon } from "@radix-ui/react-icons";
import TokenInput from "../components/TokenInput";
import {
  emptyStateClassName,
  iconButtonClassName,
  labelClassName,
  secondaryButtonClassName,
  selectClassName,
} from "../components/fieldStyles";
import { formatCount, formatShare } from "../previewInsights";

/**
 * Placeholder codes that record survey effort rather than a species: either
 * "surveyed, nothing seen" or "survey not completed".
 */
export default function NonSpeciesCodes({
  rules,
  onChange,
  columns,
  unit,
  preview,
  onAddRule,
}: {
  rules: SentinelRule[];
  onChange: (rules: SentinelRule[]) => void;
  columns: string[];
  unit: string;
  preview: AuthoringCoverageSummary | null;
  onAddRule: (
    column?: string,
    values?: string[],
    effect?: SentinelEffect
  ) => void;
}) {
  const { t } = useTranslation("admin:data");

  const hitsByRuleId = new Map(
    (preview?.sentinels.applied ?? []).map((hit) => [hit.ruleId, hit])
  );
  const candidates = preview?.sentinels.candidates ?? [];
  const [candidatesOpen, setCandidatesOpen] = useState(false);

  const updateRule = (idx: number, next: SentinelRule) => {
    const copy = [...rules];
    copy[idx] = next;
    onChange(copy);
  };

  const candidateSummary =
    candidates.length === 1
      ? t("1 value in this file may be a sentinal codes rather than a subjects")
      : t(
          "{{n}} values in this file may be sentinal codes rather than subjects",
          { n: candidates.length }
        );

  return (
    <div className="space-y-4">
      {rules.length === 0 ? (
        <div className={emptyStateClassName}>
          {t("No codes listed. Every value is treated as a subject.")}
        </div>
      ) : (
        <ul className="space-y-3">
          {rules.map((rule, idx) => {
            const finished = isSentinelRule(rule);
            const hit = finished ? hitsByRuleId.get(rule.id) : undefined;
            // eslint-disable-next-line i18next/no-literal-string
            const columnId = `code-rule-${rule.id}-column`;
            // eslint-disable-next-line i18next/no-literal-string
            const codesId = `code-rule-${rule.id}-codes`;
            // eslint-disable-next-line i18next/no-literal-string
            const meaningId = `code-rule-${rule.id}-meaning`;
            return (
              <li
                key={rule.id}
                className="space-y-3 rounded-md border border-gray-200 bg-white p-4"
              >
                <div className="flex items-start gap-3">
                  <div className="grid min-w-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1.5fr)]">
                    <div className="space-y-1">
                      <label htmlFor={columnId} className={labelClassName}>
                        {t("Column")}
                      </label>
                      <select
                        id={columnId}
                        value={rule.column}
                        onChange={(e) =>
                          updateRule(idx, { ...rule, column: e.target.value })
                        }
                        className={`${selectClassName} font-mono`}
                      >
                        {columns.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label htmlFor={codesId} className={labelClassName}>
                        {t("Codes")}
                      </label>
                      <TokenInput
                        id={codesId}
                        values={rule.values}
                        onChange={(values) =>
                          updateRule(idx, { ...rule, values })
                        }
                        placeholder={t("Type a code and press Enter")}
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor={meaningId} className={labelClassName}>
                        {t("What it means")}
                      </label>
                      <select
                        id={meaningId}
                        value={rule.effect}
                        onChange={(e) =>
                          updateRule(idx, {
                            ...rule,
                            effect: e.target.value as SentinelEffect,
                          })
                        }
                        className={selectClassName}
                      >
                        <option value="zero">{t("Nothing was seen")}</option>
                        <option value="null">
                          {t("Survey not completed")}
                        </option>
                      </select>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onChange(rules.filter((_, i) => i !== idx))}
                    className={`${iconButtonClassName} mt-6`}
                    aria-label={t("Remove these codes")}
                    title={t("Remove these codes")}
                  >
                    <TrashIcon className="h-4 w-4" />
                  </button>
                </div>
                <p className="text-sm text-gray-500">
                  {rule.effect === "zero"
                    ? t(
                        "The {{unit}} was surveyed, so it counts as 0 for every subject.",
                        { unit }
                      )
                    : t(
                        "The {{unit}} is left out entirely, as if it had not been surveyed.",
                        { unit }
                      )}
                </p>
                <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
                  {!finished && (
                    <span className="font-medium text-amber-700">
                      {t("Add at least one code. Not applied yet.")}
                    </span>
                  )}
                  {hit &&
                    (hit.matchedRows > 0 ? (
                      <span className="text-gray-700">
                        {hit.matchedRows === 1
                          ? t("Matches 1 row in this file")
                          : t("Matches {{rows}} rows in this file", {
                              rows: formatCount(hit.matchedRows),
                            })}
                      </span>
                    ) : (
                      <span className="font-medium text-amber-700">
                        {t("Matches no rows in this file")}
                      </span>
                    ))}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {candidates.length > 0 && (
        <div className="rounded-md border border-amber-200 bg-amber-50 text-sm text-amber-900">
          <button
            type="button"
            aria-expanded={candidatesOpen}
            onClick={() => setCandidatesOpen((open) => !open)}
            className="flex w-full items-center gap-2 px-3 py-2 text-left font-medium"
          >
            <ChevronRightIcon
              className={`h-4 w-4 shrink-0 transition-transform ${
                candidatesOpen ? "rotate-90" : ""
              }`}
              aria-hidden
            />
            <span>{candidateSummary}</span>
          </button>
          {candidatesOpen && (
            <div className="space-y-3 px-3 pb-3">
              <p className="pl-6">
                {t(
                  "They never, or almost never, have a value above zero. If one is a placeholder, say what it means. If it is a species that was simply never recorded, leave it as it is and map users can still select it."
                )}
              </p>
              <ul className="divide-y divide-amber-200 rounded-md border border-amber-200 bg-white text-gray-900">
                {candidates.slice(0, 8).map((candidate) => (
                  <li
                    key={`${candidate.column}:${candidate.value}`}
                    className="flex flex-wrap items-center justify-between gap-3 px-3 py-2"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div>
                        <span className="break-all font-mono font-medium">
                          {candidate.value}
                        </span>{" "}
                        <span className="text-gray-500">
                          {t(
                            "{{rows}} rows, {{share}} of them with no value above zero",
                            {
                              rows: formatCount(candidate.rowCount),
                              share: formatShare(candidate.zeroOrNullShare),
                            }
                          )}
                        </span>
                      </div>
                      {candidate.sampleNotes.length > 0 && (
                        <div className="text-gray-500">
                          {t("Notes on these rows include")}{" "}
                          {candidate.sampleNotes.slice(0, 2).join("; ")}
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          onAddRule(candidate.column, [candidate.value], "zero")
                        }
                        className={secondaryButtonClassName}
                      >
                        {t("Nothing was seen")}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onAddRule(candidate.column, [candidate.value], "null")
                        }
                        className={secondaryButtonClassName}
                      >
                        {t("Survey not completed")}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
