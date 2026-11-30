import { ExclamationCircleIcon } from "@heroicons/react/outline";
import { useTranslation } from "react-i18next";
import { BookmarkDisplayErrorKind } from "./useBookmarkDisplay";

export default function BookmarkDisplayError({
  kind,
  onRetry,
  disabled,
}: {
  kind: BookmarkDisplayErrorKind;
  onRetry?: () => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation("mapBookmarks");
  const message =
    kind === "load_failed"
      ? t(
          "Could not load map layer data. Check your connection and try again to display this on the map."
        )
      : t("Could not display this view on the map. Please try again.");

  return (
    <div
      role="alert"
      className="mb-3 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800"
    >
      <ExclamationCircleIcon
        className="mt-0.5 h-4 w-4 shrink-0 text-red-600"
        aria-hidden
      />
      <div className="min-w-0 flex-1 space-y-1.5">
        <p className="leading-snug">{message}</p>
        {onRetry && (
          <button
            type="button"
            disabled={disabled}
            onClick={onRetry}
            className="text-xs font-semibold text-red-800 underline decoration-red-400 underline-offset-2 hover:text-red-950 disabled:opacity-50"
          >
            {t("Try again")}
          </button>
        )}
      </div>
    </div>
  );
}
