import { useTranslation } from "react-i18next";
import {
  EXCLUSION_OPS,
  ExclusionCondition,
  ExclusionOp,
} from "@seasketch/data-tables";
import { Cross2Icon } from "@radix-ui/react-icons";
import TokenInput from "../components/TokenInput";
import {
  checkboxClassName,
  iconButtonClassName,
  inputClassName,
  selectClassName,
} from "../components/fieldStyles";

/** One "column / comparison / value" condition inside a row-exclusion rule. */
export default function ExclusionConditionRow({
  condition,
  columns,
  showAnd,
  canRemove,
  onChange,
  onRemove,
}: {
  condition: ExclusionCondition;
  columns: string[];
  /** True for every condition after the first in a rule. */
  showAnd: boolean;
  canRemove: boolean;
  onChange: (next: ExclusionCondition) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation("admin:data");

  const opLabels: Record<ExclusionOp, string> = {
    in: t("is one of"),
    notIn: t("is not one of"),
    lt: t("is less than"),
    lte: t("is at most"),
    gt: t("is greater than"),
    gte: t("is at least"),
    between: t("is between"),
    isNull: t("is blank"),
    notNull: t("is not blank"),
  };

  const isListOp = condition.op === "in" || condition.op === "notIn";
  const isThresholdOp =
    condition.op === "lt" ||
    condition.op === "lte" ||
    condition.op === "gt" ||
    condition.op === "gte";
  const isBetween = condition.op === "between";

  const changeOp = (op: ExclusionOp) => {
    const next: ExclusionCondition = { column: condition.column, op };
    if (op === "in" || op === "notIn") {
      next.values = condition.values ?? [];
      next.caseInsensitive = condition.caseInsensitive;
    } else if (op === "between") {
      next.min = condition.min ?? 0;
      next.max = condition.max ?? 0;
    } else if (op !== "isNull" && op !== "notNull") {
      next.value = condition.value ?? 0;
    }
    onChange(next);
  };

  return (
    <div className="flex flex-wrap items-start gap-2">
      <span className="flex h-[38px] w-10 shrink-0 items-center text-sm font-medium text-gray-500">
        {showAnd ? t("and") : t("If")}
      </span>
      <select
        aria-label={t("Column")}
        value={condition.column}
        onChange={(e) => onChange({ ...condition, column: e.target.value })}
        className={`${selectClassName} !w-auto max-w-[16rem] font-mono`}
      >
        {columns.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </select>
      <select
        aria-label={t("Comparison")}
        value={condition.op}
        onChange={(e) => changeOp(e.target.value as ExclusionOp)}
        className={`${selectClassName} !w-auto`}
      >
        {EXCLUSION_OPS.map((op) => (
          <option key={op} value={op}>
            {opLabels[op]}
          </option>
        ))}
      </select>

      {isListOp && (
        <div className="min-w-[14rem] flex-1 space-y-2">
          <TokenInput
            ariaLabel={t("Values")}
            values={(condition.values ?? []).map(String)}
            onChange={(values) => onChange({ ...condition, values })}
            placeholder={t("Type a value and press Enter")}
          />
          <label className="inline-flex items-center gap-2 text-sm text-gray-700">
            <input
              type="checkbox"
              checked={Boolean(condition.caseInsensitive)}
              onChange={(e) =>
                onChange({ ...condition, caseInsensitive: e.target.checked })
              }
              className={checkboxClassName}
            />
            <span>{t("Match upper and lower case alike")}</span>
          </label>
        </div>
      )}

      {isThresholdOp && (
        <input
          type="number"
          aria-label={t("Value")}
          value={condition.value ?? ""}
          onChange={(e) =>
            onChange({
              ...condition,
              value: e.target.value === "" ? undefined : Number(e.target.value),
            })
          }
          className={`${inputClassName} !w-32`}
        />
      )}

      {isBetween && (
        <div className="flex items-center gap-2">
          <input
            type="number"
            aria-label={t("Lowest value")}
            value={condition.min ?? ""}
            onChange={(e) =>
              onChange({
                ...condition,
                min: e.target.value === "" ? undefined : Number(e.target.value),
              })
            }
            className={`${inputClassName} !w-28`}
          />
          <span className="text-sm text-gray-500">{t("and")}</span>
          <input
            type="number"
            aria-label={t("Highest value")}
            value={condition.max ?? ""}
            onChange={(e) =>
              onChange({
                ...condition,
                max: e.target.value === "" ? undefined : Number(e.target.value),
              })
            }
            className={`${inputClassName} !w-28`}
          />
        </div>
      )}

      {canRemove && (
        <button
          type="button"
          onClick={onRemove}
          className={`${iconButtonClassName} ml-auto`}
          aria-label={t("Remove condition")}
          title={t("Remove condition")}
        >
          <Cross2Icon className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}
