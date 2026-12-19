import { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import Spinner from "../../../../../components/Spinner";
import { PreviewStatus } from "../previewInsights";

/**
 * Shows what the settings on a tab do to the uploaded data, using the live
 * preview. Stays visible while a newer preview is computed so the admin can
 * see the numbers change.
 */
export default function SettingsEffect({
  status,
  hasResult,
  title,
  headerAction,
  aside,
  drawer,
  onToggle,
  children,
}: {
  status: PreviewStatus;
  /** False until the first preview has loaded. */
  hasResult: boolean;
  title?: ReactNode;
  headerAction?: ReactNode;
  /** Sits on the right, centered against the title and the result together. */
  aside?: ReactNode;
  /** Optional expanded panel rendered below a divider, inside the same card. */
  drawer?: ReactNode;
  /** When set and a result is shown, clicking the summary header toggles the drawer. */
  onToggle?: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation("admin:data");
  const interactive = Boolean(hasResult && onToggle);
  return (
    <div
      aria-live="polite"
      aria-busy={status.pending}
      className="overflow-hidden rounded-md border border-gray-200 bg-gray-50"
    >
      <div
        onClick={interactive ? onToggle : undefined}
        className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 ${
          interactive
            ? "cursor-pointer transition-colors hover:bg-gray-100/70"
            : ""
        }`}
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm font-medium text-gray-900">
              {title ?? t("With these settings")}
            </div>
            {(headerAction || (status.pending && hasResult)) && (
              <div className="flex items-center gap-3">
                {status.pending && hasResult && (
                  <div className="flex items-center gap-2 text-sm text-gray-500">
                    <Spinner mini />
                    <span>{t("Updating…")}</span>
                  </div>
                )}
                {hasResult && headerAction}
              </div>
            )}
          </div>
          {!hasResult && status.pending && (
            <div className="mt-2 flex items-center gap-2 text-sm text-gray-500">
              <Spinner mini />
              <span>{t("Analyzing the uploaded file…")}</span>
            </div>
          )}
          {!hasResult && !status.pending && (
            <div className="mt-2 text-sm text-gray-500">
              {status.error
                ? t("The uploaded file could not be analyzed. {{error}}", {
                    error: status.error,
                  })
                : t("No results yet.")}
            </div>
          )}
          {hasResult && (
            <div
              className={`${
                aside ? "mt-1" : "mt-2"
              } space-y-2 text-sm text-gray-700 transition-opacity ${
                status.pending ? "opacity-60" : "opacity-100"
              }`}
            >
              {children}
            </div>
          )}
        </div>
        {hasResult && aside ? <div className="shrink-0">{aside}</div> : null}
      </div>
      {hasResult && drawer ? (
        <div className="border-t border-gray-200 bg-white">{drawer}</div>
      ) : null}
    </div>
  );
}
