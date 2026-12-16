import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AuthoringCoverageSummary,
  isSentinelRule,
  SentinelEffect,
  SentinelRule,
} from "@seasketch/data-tables";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  PlusIcon,
  TrashIcon,
} from "@radix-ui/react-icons";
import Badge from "../../../../../components/Badge";
import TokenInput from "../components/TokenInput";
import {
  emptyStateClassName,
  iconButtonClassName,
  linkButtonClassName,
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
  preview,
  onAddRule,
}: {
  rules: SentinelRule[];
  onChange: (rules: SentinelRule[]) => void;
  columns: string[];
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
      ? t("1 value in this file may be a sentinel code rather than a subject")
      : t(
          "{{n}} values in this file may be sentinel codes rather than subjects",
          { n: candidates.length }
        );

  return (
    <div className="space-y-4">
      {rules.length === 0 ? (
        <div
          className={`${emptyStateClassName} flex flex-wrap items-center justify-center gap-x-2 gap-y-1`}
        >
          <span>
            {t("No codes listed. Every value is treated as a subject.")}
          </span>
          <button
            type="button"
            onClick={() => onAddRule()}
            className={linkButtonClassName}
          >
            {t("Add sentinel codes")}
          </button>
        </div>
      ) : (
        <div className="space-y-2.5">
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
                  className="overflow-hidden rounded-md border border-gray-200 bg-white shadow-sm"
                >
                  <div className="flex items-end gap-2.5 p-3.5">
                    <div className="grid min-w-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-[minmax(0,11.5rem)_minmax(0,1fr)_minmax(0,13.5rem)]">
                      <div className="space-y-1">
                        <label
                          htmlFor={columnId}
                          className="block text-xs font-medium text-gray-600"
                        >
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
                        <label
                          htmlFor={codesId}
                          className="block text-xs font-medium text-gray-600"
                        >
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
                        <label
                          htmlFor={meaningId}
                          className="block text-xs font-medium text-gray-600"
                        >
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
                      className={`${iconButtonClassName} h-[38px]`}
                      aria-label={t("Remove these codes")}
                      title={t("Remove these codes")}
                    >
                      <TrashIcon className="h-4 w-4" />
                    </button>
                  </div>
                  {(!finished || hit) && (
                    <div className="flex items-center border-t border-gray-100 bg-gray-50/75 px-3.5 py-2 text-xs">
                      {!finished && (
                        <Badge variant="warning">
                          {t("Add at least one code")}
                        </Badge>
                      )}
                      {hit &&
                        (hit.matchedRows > 0 ? (
                          <span className="font-medium tabular-nums text-gray-600">
                            {hit.matchedRows === 1
                              ? t("Matches 1 row")
                              : t("Matches {{rows}} rows", {
                                  rows: formatCount(hit.matchedRows),
                                })}
                          </span>
                        ) : (
                          <Badge variant="warning">
                            {t("Matches no rows")}
                          </Badge>
                        ))}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          <div>
            <button
              type="button"
              onClick={() => onAddRule()}
              className={`inline-flex items-center gap-1 ${linkButtonClassName}`}
            >
              <PlusIcon className="h-3.5 w-3.5" />
              <span>{t("Add another rule")}</span>
            </button>
          </div>
        </div>
      )}

      {candidates.length > 0 && (
        <div className="overflow-hidden rounded-md border border-amber-200 bg-amber-50/80 text-sm text-amber-900">
          <button
            type="button"
            aria-expanded={candidatesOpen}
            onClick={() => setCandidatesOpen((open) => !open)}
            className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left font-medium transition-colors hover:bg-amber-100/50"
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
                    <DropdownMenu.Root>
                      <DropdownMenu.Trigger asChild>
                        <button
                          type="button"
                          className="inline-flex shrink-0 items-center gap-1.5 rounded border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 shadow-sm hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:ring-offset-1"
                        >
                          <span>{t("Add sentinel code")}</span>
                          <ChevronDownIcon className="h-3.5 w-3.5 text-gray-500" />
                        </button>
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.Content
                          align="end"
                          sideOffset={4}
                          onCloseAutoFocus={(e) => e.preventDefault()}
                          className="z-[60] w-72 rounded-md border border-black/10 bg-white p-1 shadow-lg"
                        >
                          <DropdownMenu.Item
                            onSelect={() =>
                              onAddRule(
                                candidate.column,
                                [candidate.value],
                                "zero"
                              )
                            }
                            className="cursor-pointer select-none rounded px-2.5 py-2 outline-none data-[highlighted]:bg-gray-100"
                          >
                            <div className="text-sm font-medium text-gray-900">
                              {t("Nothing was seen")}
                            </div>
                            <div className="mt-0.5 text-xs text-gray-500">
                              {t(
                                "Survey was completed but no subjects were observed"
                              )}
                            </div>
                          </DropdownMenu.Item>
                          <DropdownMenu.Item
                            onSelect={() =>
                              onAddRule(
                                candidate.column,
                                [candidate.value],
                                "null"
                              )
                            }
                            className="cursor-pointer select-none rounded px-2.5 py-2 outline-none data-[highlighted]:bg-gray-100"
                          >
                            <div className="text-sm font-medium text-gray-900">
                              {t("Survey not completed")}
                            </div>
                            <div className="mt-0.5 text-xs text-gray-500">
                              {t("Row counts as null, rather than a zero")}
                            </div>
                          </DropdownMenu.Item>
                        </DropdownMenu.Content>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Root>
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
