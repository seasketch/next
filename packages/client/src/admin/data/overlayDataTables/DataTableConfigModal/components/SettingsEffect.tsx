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
  children,
}: {
  status: PreviewStatus;
  /** False until the first preview has loaded. */
  hasResult: boolean;
  title?: ReactNode;
  headerAction?: ReactNode;
  children?: ReactNode;
}) {
  const { t } = useTranslation("admin:data");
  return (
    <div
      aria-live="polite"
      aria-busy={status.pending}
      className="rounded-md border border-gray-200 bg-gray-50 px-4 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm font-medium text-gray-900">
          {title ?? t("With these settings")}
        </div>
        <div className="flex items-center gap-3">
          {status.pending && hasResult && (
            <div className="flex items-center gap-2 text-sm text-gray-500">
              <Spinner mini />
              <span>{t("Updating…")}</span>
            </div>
          )}
          {hasResult && headerAction}
        </div>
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
          className={`mt-2 space-y-2 text-sm text-gray-700 transition-opacity ${
            status.pending ? "opacity-60" : "opacity-100"
          }`}
        >
          {children}
        </div>
      )}
    </div>
  );
}
