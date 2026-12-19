import { ReactNode } from "react";
import { ArrowTopRightIcon } from "@radix-ui/react-icons";

/** One headline number on the Review tab. */
export default function ReviewStat({
  label,
  value,
  detail,
  onClick,
}: {
  label: ReactNode;
  value: ReactNode;
  detail?: ReactNode;
  onClick?: () => void;
}) {
  const Wrapper = onClick ? "button" : "div";
  return (
    <Wrapper
      type={onClick ? "button" : undefined}
      onClick={onClick}
      className={`flex min-w-0 flex-col items-start break-words bg-white px-4 py-3 text-left ${
        onClick ? "group hover:bg-blue-50 focus-visible:z-10" : ""
      }`}
    >
      <span className="flex w-full items-center justify-between gap-2 text-sm font-medium text-gray-600 group-hover:text-blue-700">
        {label}
        {onClick && (
          <ArrowTopRightIcon className="shrink-0 text-gray-400 group-hover:text-blue-600" />
        )}
      </span>
      <span className="my-1 max-w-full text-2xl font-semibold tabular-nums text-gray-900">
        {value}
      </span>
      <span className="max-w-full text-xs leading-5 text-gray-500">
        {detail}
      </span>
    </Wrapper>
  );
}
